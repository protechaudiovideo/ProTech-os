// One-time deployment step. No automatic invocation, ongoing synchronization or source writes.
import { createHash } from 'node:crypto';
import type pg from 'pg';
import type * as schema from '../shared/schema';

type Env = Record<string, string | undefined>;
type BlobApi = Pick<typeof import('@vercel/blob'), 'list' | 'get' | 'put' | 'head'>;
type Meta = { pathname: string; size: number; etag: string; url: string };

async function references(connectionString: string): Promise<Set<string>> {
  const { default: postgres } = await import('pg');
  const { drizzle } = await import('drizzle-orm/node-postgres');
  const { FILE_APPS } = await import('../server/datamove/files/apps');
  const client = new postgres.Client({ connectionString });
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const db = drizzle<typeof schema, pg.Client>(client);
    const keys = new Set<string>();
    // Existing application-specific mappings handle document paths, manuals, package photos,
    // Inventory, rack assets, Sign agreements, signature fields and template references.
    for (const app of FILE_APPS) {
      const refs = await app.references(db);
      for (const key of refs.keys.keys()) keys.add(key);
    }
    const { rows } = await client.query<{ key: string | null }>(`
      select storage_key as key from core.files
      union all select storage_key from core.drive_items where status = 'ready'
      union all select storage_key from layout.plan_files where status = 'ready'
      union all select storage_key from datamove.files
      union all select storage_key from sign.uploads
      union all select 'proposals/' || storage_key from proposals.assets
      union all select audio_file_key from proposals.consultations
      union all select diagnostic->>'screenshotKey' from balances.runs
    `);
    for (const { key } of rows) if (key) keys.add(key);
    await client.query('COMMIT');
    return keys;
  } finally {
    await client.end();
  }
}

function storeId(token: string) {
  // Same token segment used by the Blob SDK to construct a private pathname URL.
  const id = /^vercel_blob_rw_([a-z0-9-]+)_\S+$/i.exec(token)?.[1];
  if (!id) throw new Error('Invalid private store configuration.');
  return id.toLowerCase();
}

function checkPrivate(blob: Meta, token: string, key: string) {
  if (blob.pathname !== key || new URL(blob.url).origin !== `https://${storeId(token)}.private.blob.vercel-storage.com`) {
    throw new Error('Unexpected private storage location.');
  }
}

// Only read object metadata during pagination. Never read or copy unreferenced object bodies.
async function inventory(api: BlobApi, token: string, keys: Set<string>) {
  const found = new Map<string, Meta>();
  let cursor: string | undefined;
  do {
    const page = await api.list({ token, cursor, limit: 1000 });
    for (const blob of page.blobs) {
      checkPrivate(blob, token, blob.pathname);
      if (keys.has(blob.pathname)) found.set(blob.pathname, blob);
    }
    if (page.hasMore && (!page.cursor || page.cursor === cursor)) throw new Error('Incomplete file listing.');
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return found;
}

async function read(api: BlobApi, token: string, key: string) {
  const data = await api.get(key, { token, access: 'private', useCache: false });
  if (data?.statusCode !== 200) throw new Error('File unavailable during verification.');
  checkPrivate(data.blob, token, key);
  return data;
}

async function digest(api: BlobApi, token: string, file: Meta) {
  const { stream } = await read(api, token, file.pathname);
  const hash = createHash('sha256');
  let size = 0;
  await stream.pipeTo(new WritableStream({
    write(chunk) {
      size += chunk.byteLength;
      hash.update(chunk);
    },
  }));
  if (size !== file.size) throw new Error('Incomplete file.');
  return hash.digest('hex');
}

async function verify(api: BlobApi, source: string, target: string, original: Meta, copy: Meta) {
  checkPrivate(copy, target, original.pathname);
  if (original.size !== copy.size) throw new Error('File size mismatch.');
  if (original.etag && original.etag === copy.etag) return;
  // A different multipart layout can produce a different ETag for identical bytes.
  if (await digest(api, source, original) !== await digest(api, target, copy)) {
    throw new Error('File checksum mismatch.');
  }
}

async function transfer(api: BlobApi, keys: Set<string>, source: string, target: string) {
  if (!keys.size || [...keys].some(k => !k.includes('/') || /[\\:?#\x00-\x1f]|%2e|%2f/i.test(k) ||
      k.split('/').some(p => !p || p === '.' || p === '..'))) {
    throw new Error('Invalid reference set.');
  }
  const originals = await inventory(api, source, keys);
  const existing = await inventory(api, target, keys);
  const counts = { referenced: keys.size, missingSource: keys.size - originals.size, copied: 0, resumed: 0, verifiedBytes: 0 };
  console.log('Private file inventory', { referenced: counts.referenced, missingSource: counts.missingSource });
  // Report only known module names, never paths, names or credentials.
  const category = (k: string) => /^(core|drive|layout|photos|sign|projects|proposals|inventory|rackbuilder|protrack|balances|consultations)\//.exec(k)?.[1] ?? 'other';
  const missing: Record<string, number> = {};
  for (const key of keys) if (!originals.has(key)) missing[category(key)] = (missing[category(key)] ?? 0) + 1;
  console.log('Missing source by app', missing);
  if (!originals.size) throw new Error('No source files found.');
  const queue = originals.values();
  let failed = 0;
  async function worker() {
    while (failed < 10) {
      const file = queue.next().value;
      if (!file) return;
      const key = file.pathname;
      const prior = existing.get(key);
      let uploaded = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        let stage = 'check destination';
        try {
          // A previous write can have succeeded even when the response was lost.
          let copy = prior;
          if (!copy && (attempt || uploaded)) {
            try { copy = await api.head(key, { token: target }); }
            catch (error) {
              if (uploaded || !(error instanceof (await import('@vercel/blob')).BlobNotFoundError)) throw error;
            }
          }
          if (!copy) {
            stage = 'read source';
            const data = await read(api, source, key);
            stage = 'write private copy';
            await api.put(key, data.stream, {
              token: target, access: 'private', contentType: data.blob.contentType,
              addRandomSuffix: false, allowOverwrite: false, multipart: file.size > 16 * 1024 * 1024,
            });
            uploaded = true;
          }
          stage = 'verify';
          await verify(api, source, target, file, copy ?? await api.head(key, { token: target }));
          if (prior) counts.resumed++;
          else counts.copied++;
          counts.verifiedBytes += file.size;
          if ((counts.copied + counts.resumed) % 1000 === 0) console.log('Private file progress', counts);
          break;
        } catch (error) {
          const reason = error instanceof Error ? error.message : '';
          const problem = ['File size mismatch.', 'File checksum mismatch.', 'Unexpected private storage location.', 'Incomplete file.'].includes(reason)
            ? reason : null;
          if (!problem && attempt < 2) {
            await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
            continue;
          }
          const type = error instanceof Error && /^(?:Blob|Type|Range|Abort|Timeout)[a-zA-Z]*Error$/.test(error.name) ? error.name : 'Error';
          console.error('Unverified private object', { app: category(key), bytes: file.size, stage, problem: problem ?? type });
          failed++;
          break;
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, originals.size) }, worker));
  console.log('Private file counts', counts);
  if (failed || counts.copied + counts.resumed !== originals.size) throw new Error('Unverified private files.');
  return counts;
}

/** Only called by the explicitly opted-in production schema deployment. Dependencies for isolated tests. */
export async function copyLiveFiles(e: Env = process.env, deps?: { api: BlobApi; references: typeof references }) {
  const url = e.LIVE_DATABASE_URL?.trim();
  const source = e.BLOB_READ_WRITE_TOKEN?.trim();
  const target = e.LIVE_BLOB_READ_WRITE_TOKEN?.trim();
  if (e.VERCEL_ENV !== 'production' || e.COPY_LIVE_FILES !== 'true' || !url || !source || !target ||
      e.REHEARSAL_DATABASE_URL || storeId(source) === storeId(target)) {
    throw new Error('Private file copy requires an approved production snapshot and separate stores.');
  }
  try {
    const endpoint = (s: string) => new URL(s).hostname.replace(/-pooler\./, '.');
    if (!/^postgres(ql)?:\/\//.test(url) || (e.DATABASE_URL && endpoint(url) === endpoint(e.DATABASE_URL))) {
      throw new Error('Invalid snapshot target.');
    }
    const keys = await (deps?.references ?? references)(url);
    return await transfer(deps?.api ?? await import('@vercel/blob'), keys, source, target);
  } catch {
    // SDK and database errors may include file paths, signed URLs or credentials.
    throw new Error('Production private file copy incomplete. Verify configuration and counts before resuming.');
  }
}
