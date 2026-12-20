import { Readable } from 'node:stream';
import { and, eq } from 'drizzle-orm';
import type { Response as HttpResponse } from 'express';
import { z } from 'zod';
import { files } from '@shared/schema';
import type { Db } from '../../db';
import { dtools, DToolsError } from '../../integrations/dtools';
import { sha256 } from '../../lib/crypto';
import { notFound, uuidParam } from '../../lib/http';
import { getStorage, MAX_UPLOAD_BYTES } from '../../platform/files';

// Deliberately a private namespace, like native_return_label. Generic module
// download/delete must not bypass the history link and publication checks.
const namespace = 'proposals-history';
const entity = 'dtools-file';
const binary = 'application/octet-stream';
const maxBytes = 128 * 1024 * 1024; // private storage API buffers each object
const metadata = z.object({ id: z.guid(), name: z.string().nullish(), url: z.string().nullish() });
type FileInfo = z.infer<typeof metadata>;
type Capture = { fileId: string | null; reason?: string };
const skipped = (reason: string): Capture => ({ fileId: null, reason });

function filename(name?: string | null) {
  if (!name || name.includes('://')) return 'attachment';
  return name.split(/[?#]/)[0]!.replace(/[\\/<>:"|\u0000-\u001f\u007f\u202a-\u202e]/g, '_')
    .trim().replace(/^\.+/, '').slice(0, 200) || 'attachment';
}

async function download(url: URL, name: string): Promise<Buffer | string> {
  // SAS query strings can be required. Never copy one into a message or send
  // the D-Tools API credentials to storage, even on a redirect.
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return 'Invalid file URL';
  if (!['dtcloudprodstorage.blob.core.windows.net', 'files.d-tools.com'].includes(url.hostname)) {
    return 'Unrecognized storage host ' + url.hostname;
  }
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(45_000) });
  const length = Number(response.headers.get('content-length'));
  if (response.status !== 200 || !response.body || length > maxBytes || /text\/html/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    if (length > maxBytes) return 'File exceeds 128 MiB';
    return response.status === 200 ? 'Unexpected storage response' : 'File unavailable (HTTP ' + response.status + ')';
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) return 'File exceeds 128 MiB';
      parts.push(value);
    }
  } finally {
    await reader.cancel();
  }
  if (!size || (length && !response.headers.has('content-encoding') && length !== size)) return 'Empty or incomplete file';
  const data = Buffer.concat(parts);
  if (/\.pdf$/i.test(name) && !data.subarray(0, 1024).includes('%PDF-')) return 'Invalid PDF';
  return data;
}

/** Called only with a D-Tools file reference from the reviewed source snapshot. */
export async function captureFile(db: Db, id: string, info: FileInfo): Promise<Capture> {
  if (!z.guid().safeParse(id).success || id.toLowerCase() !== info.id.toLowerCase()) return skipped('Invalid file reference');
  const source = id.toLowerCase();
  const key = namespace + '/' + source;
  const lookup = async () => (await db.select().from(files).where(and(
    eq(files.module, namespace), eq(files.entity, entity), eq(files.entityId, source), eq(files.storageKey, key),
  )))[0];
  const store = getStorage();
  const existing = await lookup();
  if (existing) {
    const saved = await store.get(key);
    if (saved) return sha256(saved) === existing.sha256 ? { fileId: existing.id } : skipped('Stored file checksum mismatch');
  }

  let data: Buffer;
  let name: string;
  try {
    const detail = metadata.safeParse(await dtools.file(source).catch(err => {
      // Some plan views only have a file link on the source quote or job.
      if (err instanceof DToolsError && err.status === 404 && info.url) return info;
      throw err;
    }));
    if (!detail.success || detail.data.id.toLowerCase() !== source) return skipped('D-Tools returned a different file reference');
    const raw = detail.data.url || info.url;
    if (!raw) return skipped('Missing file location');
    name = filename(detail.data.name || info.name);
    const result = await download(new URL(raw), name);
    if (typeof result === 'string') return skipped(result);
    data = result;
  } catch (err) {
    return skipped(err instanceof DToolsError ? 'D-Tools file lookup failed (' + err.status + ')' : 'File download failed');
  }

  const digest = sha256(data);
  if (existing && existing.sha256 !== digest) return skipped('Original file has changed');
  // Storage rejects overwrites. A concurrent attempt or a database rollback
  // can leave the bytes in place already. Reuse only on a full digest match.
  try { await store.put(key, data, binary); } catch { /* verify below */ }
  const saved = await store.get(key);
  if (!saved || sha256(saved) !== digest) return skipped('Private storage verification failed');
  await db.insert(files).values({
    storageKey: key, filename: name, contentType: binary, size: data.length, sha256: digest,
    module: namespace, entity, entityId: source,
  }).onConflictDoNothing({ target: files.storageKey });
  const row = await lookup();
  return row?.sha256 === digest ? { fileId: row.id } : skipped('Conflicting file record');
}

/** Caller must first authorize the session and resolve fileId through a published history link. */
export async function sendHistoryFile(db: Db, fileId: string, res: HttpResponse): Promise<void> {
  const [row] = await db.select().from(files).where(and(
    eq(files.id, uuidParam.parse(fileId)), eq(files.module, namespace), eq(files.entity, entity),
  ));
  if (!row || row.storageKey !== namespace + '/' + row.entityId) throw notFound();
  const data = await getStorage().get(row.storageKey);
  if (!data || sha256(data) !== row.sha256) throw notFound();
  res.attachment(filename(row.filename)).set({
    'Content-Type': binary, 'Cache-Control': 'private, no-store', 'Content-Length': String(data.length),
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  if (data.length > MAX_UPLOAD_BYTES) {
    Readable.from((function* () {
      for (let i = 0; i < data.length; i += 256 * 1024) yield data.subarray(i, i + 256 * 1024);
    })()).pipe(res);
  } else res.end(data);
}
