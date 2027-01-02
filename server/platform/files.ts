// Files: private Vercel Blob in production, a local folder in development and tests.
// Every download goes through the server and is checked against the file's module permission
// (audit A-INV-05, A-TRK-03: no public file URLs).
import { Router, raw } from 'express';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { files, purchaseOrderLines } from '@shared/schema';
import { isModuleKey } from '@shared/modules';
import type { Db } from '../db';
import { env } from '../env';
import { randomToken, sha256 } from '../lib/crypto';
import { badRequest, forbidden, notFound, uuidParam } from '../lib/http';
import { currentPrincipal, hasScope } from '../access/middleware';
import { atLeast } from '@shared/modules';
import { audit } from '../core/audit';

export interface FileStorage {
  kind: 'blob' | 'local';
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  /** Whether a key is stored, without downloading it (optional: falls back to get()). */
  exists?(key: string): Promise<boolean>;
  /** Size of a stored object without downloading it; null when it is not stored (optional: falls back to get()). */
  size?(key: string): Promise<number | null>;
  /** Every stored key that starts with `prefix` (optional: callers fall back to exists() per key). */
  list?(prefix: string): Promise<string[]>;
  /**
   * Blob only: a short-lived token the browser uses to send one object straight to private storage under `key`
   * (Vercel requests stop at about 4.5 MB, so bigger files never pass through the server).
   */
  grantUpload?(key: string, opts: { maxBytes: number; validForMs: number }): Promise<string>;
  /** Blob only: a short-lived URL that reads one private object directly (for files too big to pass through). */
  signedReadUrl?(key: string, validForMs: number): Promise<string>;
}

/** Size of a stored object (uses size() when the storage has it). */
export async function storedSize(s: FileStorage, key: string): Promise<number | null> {
  if (s.size) return s.size(key);
  const data = await s.get(key);
  return data ? data.length : null;
}

/** Whether a key is stored (uses exists() when the storage has it). */
export async function storageHas(s: FileStorage, key: string): Promise<boolean> {
  return s.exists ? s.exists(key) : (await s.get(key)) !== null;
}

/** Vercel functions accept request bodies up to about 4.5 MB; bigger files will use direct client uploads. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

const ALLOWED_TYPES = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/gif', 'text/plain', 'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/rtf',
]);

let storage: FileStorage | undefined;

export function getStorage(): FileStorage {
  if (storage) return storage;
  const token = env().BLOB_READ_WRITE_TOKEN;
  if (token) {
    storage = {
      kind: 'blob',
      async put(key, data, contentType) {
        const { put } = await import('@vercel/blob');
        await put(key, data, { access: 'private', contentType, token, addRandomSuffix: false, allowOverwrite: false });
      },
      async get(key) {
        const { get } = await import('@vercel/blob');
        const result = await get(key, { access: 'private', token });
        if (!result || result.statusCode !== 200) return null;
        return Buffer.from(await new Response(result.stream).arrayBuffer());
      },
      async delete(key) {
        const { del } = await import('@vercel/blob');
        await del(key, { token });
      },
      async exists(key) {
        const { head, BlobNotFoundError } = await import('@vercel/blob');
        try {
          await head(key, { token });
          return true;
        } catch (err) {
          if (err instanceof BlobNotFoundError) return false;
          throw err;
        }
      },
      async size(key) {
        const { head, BlobNotFoundError } = await import('@vercel/blob');
        try {
          return (await head(key, { token })).size;
        } catch (err) {
          if (err instanceof BlobNotFoundError) return null;
          throw err;
        }
      },
      async list(prefix) {
        const { list } = await import('@vercel/blob');
        const keys: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await list({ prefix, cursor, limit: 1000, token });
          for (const blob of page.blobs) keys.push(blob.pathname);
          cursor = page.hasMore ? page.cursor : undefined;
        } while (cursor);
        return keys;
      },
      // Files (docs/features/files.md): big files go from the browser straight to private Blob with a token that
      // allows one pathname, one size limit and a short time; downloads of big files get a signed URL that expires.
      async grantUpload(key, opts) {
        const { generateClientTokenFromReadWriteToken } = await import('@vercel/blob/client');
        return generateClientTokenFromReadWriteToken({
          token, pathname: key, maximumSizeInBytes: opts.maxBytes, validUntil: Date.now() + opts.validForMs,
          addRandomSuffix: false, allowOverwrite: false,
        });
      },
      async signedReadUrl(key, validForMs) {
        const { issueSignedToken, presignUrl } = await import('@vercel/blob');
        const validUntil = Date.now() + validForMs;
        const signed = await issueSignedToken({ token, pathname: key, operations: ['get'], validUntil });
        return (await presignUrl(signed, { access: 'private', operation: 'get', pathname: key, validUntil, useCache: false })).presignedUrl;
      },
    };
  } else {
    if (env().VERCEL_ENV) throw new Error('BLOB_READ_WRITE_TOKEN must be set on Vercel.');
    const root = path.resolve(env().LOCAL_FILES_DIR);
    const full = (key: string) => {
      const p = path.resolve(root, key);
      if (!p.startsWith(root + path.sep)) throw new Error('Bad storage key');
      return p;
    };
    storage = {
      kind: 'local',
      async put(key, data) {
        await mkdir(path.dirname(full(key)), { recursive: true });
        await writeFile(full(key), data, { flag: 'wx' });
      },
      async get(key) {
        try {
          return await readFile(full(key));
        } catch {
          return null;
        }
      },
      async delete(key) {
        await rm(full(key), { force: true });
      },
      async exists(key) {
        try {
          return (await stat(full(key))).isFile();
        } catch {
          return false;
        }
      },
      async size(key) {
        try {
          const s = await stat(full(key));
          return s.isFile() ? s.size : null;
        } catch {
          return null;
        }
      },
      async list(prefix) {
        const dir = path.dirname(full(`${prefix}x`));
        const base = path.relative(root, dir).split(path.sep).join('/');
        try {
          const names = await readdir(dir, { recursive: true, withFileTypes: true });
          return names
            .filter((e) => e.isFile())
            .map((e) => [base, path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')].filter(Boolean).join('/'))
            .filter((key) => key.startsWith(prefix));
        } catch {
          return [];
        }
      },
    };
  }
  return storage;
}

/** For tests. */
export function setStorage(s: FileStorage | undefined) {
  storage = s;
}

export async function saveFile(
  db: Db,
  input: { module: string; filename: string; contentType: string; data: Buffer; entity?: string; entityId?: string; uploadedById?: string },
) {
  const key = `${input.module}/${new Date().toISOString().slice(0, 7)}/${randomToken(16)}`;
  await getStorage().put(key, input.data, input.contentType);
  const [row] = await db
    .insert(files)
    .values({
      storageKey: key, filename: input.filename, contentType: input.contentType, size: input.data.length,
      sha256: sha256(input.data), module: input.module, entity: input.entity, entityId: input.entityId, uploadedById: input.uploadedById,
    })
    .returning();
  return row!;
}

export function fileRoutes(db: Db) {
  const r = Router();

  r.post('/', raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), async (req, res) => {
    const p = currentPrincipal(req);
    const q = z
      .object({ module: z.string(), entity: z.string().max(60).optional(), entityId: z.string().max(80).optional() })
      .parse(req.query);
    if (!isModuleKey(q.module)) throw badRequest('Unknown module.');
    if (!atLeast(p.access[q.module] ?? 'none', 'edit') || !hasScope(p, q.module, 'edit')) throw forbidden();
    const contentType = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
    if (!ALLOWED_TYPES.has(contentType)) throw badRequest('That file type is not allowed.', 'bad_type');
    const filename = decodeURIComponent(String(req.headers['x-filename'] ?? 'file')).replace(/[\\/\r\n]/g, '_').slice(0, 200);
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!data.length) throw badRequest('The file is empty.', 'empty');
    const row = await saveFile(db, { module: q.module, filename, contentType, data, entity: q.entity, entityId: q.entityId, uploadedById: p.userId });
    await audit(db, req, { module: q.module, action: 'file.uploaded', entity: 'file', entityId: row.id, after: { filename, size: row.size, entity: q.entity, entityId: q.entityId } });
    res.status(201).json(publicFile(row));
  });

  r.get('/:id', async (req, res) => {
    const row = await loadAllowed(db, req, 'view');
    const data = await getStorage().get(row.storageKey);
    if (!data) throw notFound('The file is missing from storage.');
    res.setHeader('Content-Type', row.contentType);
    res.setHeader('Content-Length', String(data.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const disposition = req.query.download === '1' || !/^(image\/|application\/pdf)/.test(row.contentType) ? 'attachment' : 'inline';
    res.setHeader('Content-Disposition', `${disposition}; filename="${row.filename.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
    res.end(data);
  });

  r.delete('/:id', async (req, res) => {
    const row = await loadAllowed(db, req, 'edit');
    await getStorage().delete(row.storageKey);
    await db.delete(files).where(eq(files.id, row.id));
    await audit(db, req, { module: row.module, action: 'file.deleted', entity: 'file', entityId: row.id, before: publicFile(row) });
    res.json({ ok: true });
  });

  return r;
}

async function loadAllowed(db: Db, req: import('express').Request, level: 'view' | 'edit') {
  const p = currentPrincipal(req);
  const id = uuidParam.parse(req.params.id);
  const [row] = await db.select().from(files).where(and(eq(files.id, id)));
  // Same answer for "missing" and "not yours", so file ids cannot be probed.
  if (!row || !atLeast(p.access[row.module] ?? 'none', level) || !hasScope(p, row.module, level)) throw notFound();
  // Photos (including issued plan renders) require job and photo checks.
  // A generic file URL must not bypass them or delete a pinned render.
  if (row.module === 'photos' && row.entity === 'photo') throw notFound();
  // The same line-level boundary applies to a confirmation downloaded directly
  // by ID. A shared return label is a different record with its own visibility.
  if (!p.isAdmin && row.module === 'purchasing' && row.entity === 'purchase_order') {
    const orderId = z.string().uuid().safeParse(row.entityId);
    if (!orderId.success) throw notFound();
    const lines = await db.select({ quoted: purchaseOrderLines.quoted, item: purchaseOrderLines.projectItemId, sundry: purchaseOrderLines.isSundry })
      .from(purchaseOrderLines).where(eq(purchaseOrderLines.orderId, orderId.data));
    if (!lines.length || lines.some(l => (l.quoted || l.item) && !l.sundry)) throw notFound();
  }
  return row;
}

export function publicFile(row: typeof files.$inferSelect) {
  return { id: row.id, filename: row.filename, contentType: row.contentType, size: row.size, sha256: row.sha256, module: row.module, entity: row.entity, entityId: row.entityId, createdAt: row.createdAt, url: `/api/files/${row.id}` };
}
