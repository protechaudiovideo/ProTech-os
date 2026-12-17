// Temporary recovery for package photos referenced by the original ProTrack import.
// The old host and object format are fixed. No URL, headers or credentials from a
// browser are forwarded. A successful copy uses the same private key as a new upload.
import { sql } from 'drizzle-orm';
import { sha256 } from '../lib/crypto';
import type { FileStorage } from '../platform/files';
import { db } from './db';
import { legacyPhotos, type PhotoPin } from './legacy-photo-manifest';

const SOURCE = 'https://protechtracker.replit.app';
const MAX_BYTES = 25 * 1024 * 1024; // Same limit as the ProTrack data move.
const PHOTO_PATH = /^\/objects\/uploads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPhotoPath(value: unknown): value is string {
  return typeof value === 'string' && PHOTO_PATH.test(value);
}

export function storageKeyFor(path: string) {
  return 'protrack' + path.toLowerCase();
}

/** The image type from the file's first bytes (the stored object has no metadata). */
export function imageType(data: Buffer): string {
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (data.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (data.subarray(4, 8).toString('latin1') === 'ftyp') return 'image/heic';
  return 'application/octet-stream';
}

async function referenced(path: string) {
  const { rows } = await db.execute(sql`
    select 1 from protrack.packages where ${path}=any(photos)
    union all
    select 1 from protrack.unassigned_photos where photo_url=${path}
    limit 1`);
  return rows.length > 0;
}

async function download(path: string, pin: PhotoPin): Promise<Buffer | null> {
  if (pin.size <= 0 || pin.size > MAX_BYTES) return null;
  const response = await fetch(SOURCE + path, {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10_000),
  });
  const size = response.headers.get('content-length');
  if (response.status !== 200 || response.redirected || !response.body ||
      (size != null && (!/^\d+$/.test(size) || Number(size) !== pin.size))) {
    await response.body?.cancel();
    return null;
  }
  const data = Buffer.alloc(pin.size);
  const reader = response.body.getReader();
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (bytes + value.byteLength > pin.size) {
      await reader.cancel();
      return null;
    }
    data.set(value, bytes);
    bytes += value.byteLength;
  }
  return bytes === pin.size && sha256(data) === pin.digest ? data : null;
}

// Only one recovery per path and three simultaneous downloads per server process.
// The immutable manifest also bounds the queue to the original set of files.
const pending = new Map<string, Promise<Buffer | null>>();
const waiting: Array<() => void> = [];
let active = 0;

async function restore(storage: FileStorage, path: string, pin: PhotoPin) {
  if (active >= 3) await new Promise<void>(resolve => waiting.push(resolve));
  else active++;
  try {
    if (!(await referenced(path))) return null;
    const data = await download(path, pin);
    if (!data) return null;
    // The snapshot contains only JPEG and PNG originals.
    const type = imageType(data);
    if (type !== 'image/jpeg' && type !== 'image/png') return null;
    const key = storageKeyFor(path);
    try {
      // Private storage creates exclusively. Another instance may have won the race.
      await storage.put(key, data, type);
      return data;
    } catch (error) {
      const saved = await storage.get(key);
      if (saved) return saved;
      throw error;
    }
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

export async function readPackagePhoto(storage: FileStorage, path: string) {
  if (!isPhotoPath(path)) return null;
  path = path.toLowerCase();
  const saved = await storage.get(storageKeyFor(path));
  if (saved) return saved;
  const pin = legacyPhotos.get(sha256(path));
  if (!pin) return null;
  const existing = pending.get(path);
  if (existing) return existing;
  const task = restore(storage, path, pin).finally(() => pending.delete(path));
  pending.set(path, task);
  return task;
}
