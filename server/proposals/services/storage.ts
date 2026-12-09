import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { AppContext } from '../context';
import { getStorage } from '../../platform/files';

/**
 * Durable object storage for uploaded assets. Local disk is the baseline adapter;
 * an S3/R2 adapter can implement the same interface later. Keys are always
 * generated server-side as `<tenantId>/<assetId>.<ext>`.
 */
export interface ObjectStorage {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
}

const KEY_RE = /^[a-z0-9_]{1,100}\/[a-z0-9_]{1,100}\.(png|jpg|webp)$/;

export function assertSafeKey(key: string): void {
  if (!KEY_RE.test(key)) throw new Error('Invalid storage key');
}

export function localDiskStorage(rootDir: string): ObjectStorage {
  const root = resolve(rootDir);
  const pathFor = (key: string) => {
    assertSafeKey(key);
    const p = resolve(join(root, key));
    if (!p.startsWith(root + sep)) throw new Error('Invalid storage key');
    return p;
  };
  return {
    async put(key, bytes) {
      const p = pathFor(key);
      await mkdir(dirname(p), { recursive: true });
      const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
      await writeFile(tmp, bytes, { flag: 'wx' });
      await rename(tmp, p);
    },
    async get(key) {
      try {
        return await readFile(pathFor(key));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
    },
  };
}

/** Stores bytes in Postgres (table asset_blobs). Works on serverless hosts without a persistent disk. */
export function databaseStorage(ctx: AppContext): ObjectStorage {
  return {
    async put(key, bytes, contentType) {
      assertSafeKey(key);
      await ctx.db
        .prepare('INSERT INTO asset_blobs (storage_key, bytes, content_type, created_at) VALUES (?,?,?,?) ON CONFLICT (storage_key) DO NOTHING')
        .run(key, bytes, contentType, new Date().toISOString());
    },
    async get(key) {
      assertSafeKey(key);
      const row = (await ctx.db.prepare('SELECT bytes FROM asset_blobs WHERE storage_key = ?').get(key)) as { bytes: Uint8Array } | undefined;
      return row ? Buffer.from(row.bytes) : null;
    },
  };
}

/**
 * ProTech OS keeps uploaded files in private storage (Vercel Blob in production, local disk in development
 * and tests), write-once, under proposals/<tenant>/<asset>.<ext>. Fieldline's asset_blobs table is no longer
 * written.
 */
export function protechStorage(): ObjectStorage {
  return {
    async put(key, bytes, contentType) {
      assertSafeKey(key);
      await getStorage().put(`proposals/${key}`, bytes, contentType);
    },
    async get(key) {
      assertSafeKey(key);
      return getStorage().get(`proposals/${key}`);
    },
  };
}

const cache = new WeakMap<AppContext, ObjectStorage>();
export function storageFor(ctx: AppContext): ObjectStorage {
  let s = cache.get(ctx);
  if (!s) {
    s = protechStorage();
    cache.set(ctx, s);
  }
  return s;
}
