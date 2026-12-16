// The file move's import side (docs/datamove.md "Files"). A person runs the export script in a Replit app's
// Shell; it calls these endpoints with that app's one-time import code (Authorization: Bearer ptfi_...).
// No session, no cookies: the code is the only key, it opens only its own app's file folders, and it ends
// after 24 hours, when revoked, or when the export reports it is done.
//
//   GET  /api/import-files/script/<code>  the reviewed export script with the app, this address and the code filled in
//   POST /api/import-files/start          { files: [{ path, size }], notMoved }  what the export found
//   POST /api/import-files/check          { path, size, sha256 }  → have | need (so a rerun skips files already here)
//   POST /api/import-files/upload         one file (or one 3 MB piece of a larger one) as the body, with
//                                         X-File-Path, X-File-Size, X-File-Sha256, X-Chunk-Index, X-Chunk-Count
//   POST /api/import-files/finish         the export's summary; the code is used up
//
// The storage key always comes from the server's rules for the app (apps.ts), never from the client. Nothing
// already stored is overwritten or deleted: the same path with the same SHA-256 is skipped, a different file
// under a known path is refused and listed.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import express, { Router, type Request } from 'express';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { datamoveFileChunks, datamoveFileCodes, datamoveFiles, type DatamoveFileCode } from '@shared/schema';
import type { Db } from '../../db';
import { randomToken, sha256 } from '../../lib/crypto';
import { HttpError, badRequest, conflict, forbidden, parseBody, unauthorized } from '../../lib/http';
import { getStorage } from '../../platform/files';
import { audit } from '../../core/audit';
import { datamoveBlocked, environmentName } from '../runner';
import { getFileApp, refusePath, type FileApp } from './apps';

export const CODE_PREFIX = 'ptfi_';
export const CODE_TTL_MS = 24 * 60 * 60 * 1000;
/** One request carries at most this much of a file (Vercel caps request bodies at about 4.5 MB). */
export const CHUNK_BYTES = 3 * 1024 * 1024;
const MAX_MANIFEST = 100_000;
const SHA = /^[0-9a-f]{64}$/;

const gone = (message: string, code: string) => new HttpError(410, message, code);

/** Makes a code for one app. Older open codes for that app are revoked. Returns the code once; only its hash is kept. */
export async function createImportCode(db: Db, app: FileApp, userId: string | null) {
  const blocked = datamoveBlocked();
  if (blocked) throw forbidden(blocked);
  const code = `${CODE_PREFIX}${randomToken(24)}`;
  const now = new Date();
  return db.transaction(async (tx) => {
    await tx
      .update(datamoveFileCodes)
      .set({ revokedAt: now, revokedById: userId })
      .where(and(eq(datamoveFileCodes.app, app.key), isNull(datamoveFileCodes.revokedAt), isNull(datamoveFileCodes.finishedAt), gt(datamoveFileCodes.expiresAt, now)));
    const [row] = await tx
      .insert(datamoveFileCodes)
      .values({ app: app.key, codeHash: sha256(code), hint: code.slice(-4), environment: environmentName(), createdById: userId, createdAt: now, expiresAt: new Date(now.getTime() + CODE_TTL_MS) })
      .returning();
    return { code, row: row! };
  });
}

/** This deployment's address as the person reaching it sees it (the code only works here). */
export function baseUrl(req: Request): string {
  return `${req.protocol}://${req.get('host')}`;
}

export function exportCommand(scriptUrl: string): string {
  return `curl -fsS '${scriptUrl}' | node -`;
}

/** The open code for a raw code string, or an error that says why not. */
export async function openCode(db: Db, raw: string | undefined): Promise<DatamoveFileCode> {
  if (!raw) throw unauthorized('An import code is needed.');
  if (!raw.startsWith(CODE_PREFIX) || raw.length > 100) throw unauthorized('This import code is not valid.');
  const [c] = await db.select().from(datamoveFileCodes).where(eq(datamoveFileCodes.codeHash, sha256(raw)));
  if (!c) throw unauthorized('This import code is not valid.');
  if (c.revokedAt) throw gone('This import code was revoked. Create a new one in Admin → Data move → Files.', 'code_revoked');
  if (c.finishedAt) throw gone('This import code was already used for a finished export. Create a new one to run it again.', 'code_used');
  if (c.expiresAt.getTime() <= Date.now()) throw gone('This import code has expired (codes last 24 hours). Create a new one.', 'code_expired');
  const blocked = datamoveBlocked();
  if (blocked) throw forbidden(blocked);
  return c;
}

function bearer(req: Request): string | undefined {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
}

async function reject(db: Db, code: DatamoveFileCode, filePath: string, reason: string) {
  const entry = { path: filePath.slice(0, 700), reason, at: new Date().toISOString() };
  await db
    .update(datamoveFileCodes)
    .set({
      rejected: sql`${datamoveFileCodes.rejected} + 1`,
      // Keep the latest 100.
      rejections: sql`(select coalesce(jsonb_agg(e order by n), '[]'::jsonb) from (select e, n from jsonb_array_elements(${datamoveFileCodes.rejections} || ${JSON.stringify([entry])}::jsonb) with ordinality as x(e, n) order by n desc limit 100) y)`,
    })
    .where(eq(datamoveFileCodes.id, code.id));
}

/** Refuses (and lists on the code) with the given status. */
async function refuse(db: Db, code: DatamoveFileCode, filePath: string, err: HttpError): Promise<never> {
  await reject(db, code, filePath, err.message);
  throw err;
}

const CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', csv: 'text/csv', txt: 'text/plain', rtf: 'application/rtf',
};

/** A content type for storage (the modules serve files through their own routes and set their own types). */
export function contentTypeFor(filePath: string, data: Buffer): string {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  if (CONTENT_TYPES[ext]) return CONTENT_TYPES[ext]!;
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (data.subarray(0, 4).toString('latin1') === '\x89PNG') return 'image/png';
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (data.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (data.subarray(4, 8).toString('latin1') === 'ftyp') return 'image/heic';
  return 'application/octet-stream';
}

interface FileHeaders {
  path: string;
  size: number;
  sha256: string;
}

/** Checks path, size and hash for this app; refusals are listed on the code. */
async function checkFile(db: Db, code: DatamoveFileCode, app: FileApp, input: { path: unknown; size: unknown; sha256: unknown }): Promise<FileHeaders> {
  const filePath = typeof input.path === 'string' ? input.path : '';
  const refusal = refusePath(app, input.path);
  if (refusal) await refuse(db, code, filePath, badRequest(refusal, 'path_refused'));
  const size = Number(input.size);
  if (!Number.isSafeInteger(size) || size < 0) await refuse(db, code, filePath, badRequest('The file size is missing or not a whole number.', 'bad_size'));
  if (size > app.maxBytes) {
    await refuse(db, code, filePath, new HttpError(413, `The file is ${mb(size)}; ${app.label} files may be ${mb(app.maxBytes)} at most.`, 'too_big'));
  }
  const hash = typeof input.sha256 === 'string' ? input.sha256.toLowerCase() : '';
  if (!SHA.test(hash)) await refuse(db, code, filePath, badRequest('The SHA-256 is missing or not 64 hex characters.', 'bad_sha256'));
  return { path: filePath, size, sha256: hash };
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

type Known = 'have' | 'need';

/** Whether this exact file is already here; a different file under the same path is refused. */
async function known(db: Db, code: DatamoveFileCode, app: FileApp, f: FileHeaders): Promise<Known> {
  const [row] = await db.select().from(datamoveFiles).where(and(eq(datamoveFiles.app, app.key), eq(datamoveFiles.path, f.path)));
  if (!row) return 'need';
  if (row.sha256 === f.sha256 && row.size === f.size) {
    await db.update(datamoveFiles).set({ lastSeenAt: new Date() }).where(and(eq(datamoveFiles.app, app.key), eq(datamoveFiles.path, f.path)));
    return 'have';
  }
  return refuse(db, code, f.path, conflict('A different file with this path already arrived; nothing was overwritten. Tell Ben which one is right.', 'different_file'));
}

/** Stores a complete file under the key the app's rules give, and records it. */
async function storeFile(db: Db, code: DatamoveFileCode, app: FileApp, f: FileHeaders, data: Buffer) {
  if (data.length !== f.size) await refuse(db, code, f.path, badRequest(`Received ${data.length} bytes, expected ${f.size}.`, 'size_mismatch'));
  if (sha256(data) !== f.sha256) await refuse(db, code, f.path, badRequest('The file arrived damaged (SHA-256 differs). It will be sent again on the next run.', 'sha256_mismatch'));
  const key = app.storageKey(f.path);
  const [sameKey] = await db.select().from(datamoveFiles).where(eq(datamoveFiles.storageKey, key));
  if (sameKey && sameKey.path !== f.path) {
    await refuse(db, code, f.path, conflict(`Another file (${sameKey.path}) is already stored at the same place.`, 'same_key'));
  }
  const storage = getStorage();
  try {
    await storage.put(key, data, contentTypeFor(f.path, data));
  } catch (err) {
    // Storage never overwrites. If the same bytes are already there (an earlier attempt that stopped before
    // it was recorded), record them; anything else is a different file and is left alone.
    const current = await storage.get(key);
    if (!current) throw err;
    if (sha256(current) !== f.sha256) {
      await refuse(db, code, f.path, conflict('ProTech OS already has a different file at this place; nothing was overwritten.', 'different_file'));
    }
  }
  await db
    .insert(datamoveFiles)
    .values({ app: app.key, path: f.path, size: f.size, sha256: f.sha256, storageKey: key, codeId: code.id })
    .onConflictDoNothing();
}

const startBody = z.object({
  files: z.array(z.object({ path: z.string().max(2000), size: z.number().int().min(0) })).max(MAX_MANIFEST),
  notMoved: z.record(z.string().max(200), z.number().int().min(0)).optional(),
});

const finishBody = z.object({
  stored: z.number().int().min(0),
  skipped: z.number().int().min(0),
  failed: z.number().int().min(0),
  bytes: z.number().int().min(0),
  failures: z.array(z.object({ path: z.string().max(2000), reason: z.string().max(500) })).max(1000).default([]),
});

let scriptTemplate: string | undefined;

/** The reviewed export script, as committed (server/assets/datamove/export-files.cjs). */
export async function exportScriptTemplate(): Promise<string> {
  scriptTemplate ??= await readFile(path.join(process.cwd(), 'server/assets/datamove/export-files.cjs'), 'utf8');
  return scriptTemplate;
}

export const CONFIG_PLACEHOLDER = 'const CONFIG = null; // filled in by ProTech OS when the script is fetched';

/** The script for one code: the committed text with only the CONFIG line filled in. */
export async function exportScript(config: { app: string; url: string; code: string }): Promise<string> {
  const template = await exportScriptTemplate();
  if (!template.includes(CONFIG_PLACEHOLDER)) throw new Error('The export script has no CONFIG line.');
  return template.replace(CONFIG_PLACEHOLDER, () => `const CONFIG = ${JSON.stringify(config)};`);
}

export function importRoutes(db: Db) {
  const r = Router();
  const noStore: express.RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
  r.use(noStore);

  r.get('/script/:code', async (req, res) => {
    const code = await openCode(db, String(req.params.code));
    await db.update(datamoveFileCodes).set({ scriptFetchedAt: new Date() }).where(eq(datamoveFileCodes.id, code.id));
    const script = await exportScript({ app: code.app, url: `${baseUrl(req)}/api/import-files`, code: String(req.params.code) });
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.send(script);
  });

  const json = express.json({ limit: '4mb' });

  r.post('/start', json, async (req, res) => {
    const code = await openCode(db, bearer(req));
    const app = getFileApp(code.app)!;
    const body = parseBody(startBody, req);
    const refused: Array<{ path: string; reason: string }> = [];
    for (const f of body.files) {
      const why = refusePath(app, f.path) ?? (f.size > app.maxBytes ? `The file is ${mb(f.size)}; ${app.label} files may be ${mb(app.maxBytes)} at most.` : null);
      if (why) refused.push({ path: f.path, reason: why });
    }
    await db.update(datamoveFileCodes).set({ startedAt: new Date(), manifest: body.files, notMoved: body.notMoved ?? {} }).where(eq(datamoveFileCodes.id, code.id));
    await audit(db, req, { module: 'core', action: 'datamove.files.export_started', entity: 'datamove_file_code', entityId: String(code.id), after: { app: app.key, files: body.files.length, bytes: body.files.reduce((s, f) => s + f.size, 0), refused: refused.length } });
    res.json({ app: app.key, label: app.label, maxBytes: app.maxBytes, chunkBytes: CHUNK_BYTES, refused });
  });

  r.post('/check', json, async (req, res) => {
    const code = await openCode(db, bearer(req));
    const app = getFileApp(code.app)!;
    const f = await checkFile(db, code, app, req.body ?? {});
    res.json({ status: await known(db, code, app, f) });
  });

  r.post('/upload', express.raw({ type: () => true, limit: CHUNK_BYTES + 1024 }), async (req, res) => {
    const code = await openCode(db, bearer(req));
    const app = getFileApp(code.app)!;
    let rawPath: string;
    try {
      rawPath = decodeURIComponent(String(req.headers['x-file-path'] ?? ''));
    } catch {
      throw badRequest('The file path is not readable.', 'path_refused');
    }
    const f = await checkFile(db, code, app, { path: rawPath, size: req.headers['x-file-size'], sha256: req.headers['x-file-sha256'] });
    const count = Number(req.headers['x-chunk-count'] ?? 1);
    const idx = Number(req.headers['x-chunk-index'] ?? 0);
    const expected = Math.max(1, Math.ceil(f.size / CHUNK_BYTES));
    if (count !== expected || !Number.isInteger(idx) || idx < 0 || idx >= count) {
      throw badRequest(`Send this file in ${expected} piece(s) of ${CHUNK_BYTES} bytes.`, 'bad_chunks');
    }
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if ((await known(db, code, app, f)) === 'have') {
      res.json({ status: 'skipped' });
      return;
    }
    if (count === 1) {
      await storeFile(db, code, app, f, data);
      res.json({ status: 'stored', storageKey: app.storageKey(f.path) });
      return;
    }
    const pieceSize = idx < count - 1 ? CHUNK_BYTES : f.size - CHUNK_BYTES * (count - 1);
    if (data.length !== pieceSize) throw badRequest(`Piece ${idx + 1} of ${count} should be ${pieceSize} bytes, got ${data.length}.`, 'bad_chunks');
    // Pieces of an older version of this file (it changed between runs) are dropped; then this piece is kept.
    await db.delete(datamoveFileChunks).where(and(eq(datamoveFileChunks.codeId, code.id), eq(datamoveFileChunks.path, f.path), sql`${datamoveFileChunks.sha256} <> ${f.sha256}`));
    await db
      .insert(datamoveFileChunks)
      .values({ codeId: code.id, path: f.path, idx, sha256: f.sha256, data })
      .onConflictDoUpdate({ target: [datamoveFileChunks.codeId, datamoveFileChunks.path, datamoveFileChunks.idx], set: { data, createdAt: new Date() } });
    const pieces = await db
      .select({ idx: datamoveFileChunks.idx })
      .from(datamoveFileChunks)
      .where(and(eq(datamoveFileChunks.codeId, code.id), eq(datamoveFileChunks.path, f.path)));
    if (pieces.length < count) {
      res.json({ status: 'partial', received: pieces.length, of: count });
      return;
    }
    const rows = await db
      .select({ data: datamoveFileChunks.data })
      .from(datamoveFileChunks)
      .where(and(eq(datamoveFileChunks.codeId, code.id), eq(datamoveFileChunks.path, f.path)))
      .orderBy(asc(datamoveFileChunks.idx));
    try {
      await storeFile(db, code, app, f, Buffer.concat(rows.map((x) => x.data)));
    } finally {
      // The pieces were only a holding area for this one file.
      await db.delete(datamoveFileChunks).where(and(eq(datamoveFileChunks.codeId, code.id), eq(datamoveFileChunks.path, f.path)));
    }
    res.json({ status: 'stored', storageKey: app.storageKey(f.path) });
  });

  r.post('/finish', json, async (req, res) => {
    const code = await openCode(db, bearer(req));
    const body = parseBody(finishBody, req);
    await db.update(datamoveFileCodes).set({ finishedAt: new Date(), result: body }).where(eq(datamoveFileCodes.id, code.id));
    await audit(db, req, { module: 'core', action: 'datamove.files.export_finished', entity: 'datamove_file_code', entityId: String(code.id), after: { app: code.app, stored: body.stored, skipped: body.skipped, failed: body.failed, bytes: body.bytes } });
    const [received] = await db
      .select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${datamoveFiles.size}), 0)::bigint` })
      .from(datamoveFiles)
      .where(eq(datamoveFiles.app, code.app));
    res.json({ ok: true, received: { files: received!.n, bytes: Number(received!.bytes) } });
  });

  return r;
}
