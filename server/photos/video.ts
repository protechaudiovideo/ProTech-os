// Large recordings arrive in resumable parts. Only the uploading user can see or
// finish their parts. The finished clip uses the usual private Photos file path.
import { and, eq, inArray, lt } from 'drizzle-orm';
import { VIDEO_MAX_BYTES, VIDEO_PART_BYTES } from '@shared/photos';
import { files } from '@shared/schema';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, HttpError } from '../lib/http';
import { getStorage, saveFile } from '../platform/files';

// Not an app module. Staging rows cannot be read or inserted through /api/files.
const STAGING = 'photo-video-part';
const MAX_PARTS = Math.ceil(VIDEO_MAX_BYTES / VIDEO_PART_BYTES);
const owner = (userId: string) => and(eq(files.module, STAGING), eq(files.uploadedById, userId));
const upload = (userId: string, clientId: string) => and(owner(userId), eq(files.entityId, clientId));
type Part = typeof files.$inferSelect;

export async function videoParts(db: Db, userId: string, clientId: string) {
  return db.select().from(files).where(upload(userId, clientId)).limit(MAX_PARTS * 2);
}

export async function storeVideoPart(db: Db, userId: string, clientId: string, index: number, data: Buffer) {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_PARTS || !Buffer.isBuffer(data) || !data.length ||
      data.length > VIDEO_PART_BYTES || index * VIDEO_PART_BYTES + data.length > VIDEO_MAX_BYTES) {
    throw badRequest('Invalid video part.');
  }
  // A lost acknowledgement may cause the phone to send exactly the same part twice.
  const [existing] = await db.select().from(files).where(and(upload(userId, clientId), eq(files.filename, String(index))));
  if (existing) {
    if (existing.sha256 !== sha256(data)) throw conflict('A different video part was already received.');
    return;
  }
  const pending = await db.$count(files, owner(userId));
  if (pending >= MAX_PARTS * 4) throw new HttpError(429, 'Finish pending video uploads before sending another clip.');
  await saveFile(db, { module: STAGING, entity: 'upload', entityId: clientId, uploadedById: userId,
    filename: String(index), contentType: 'application/octet-stream', data });
}

export async function assembleVideo(db: Db, parts: Part[], size: number) {
  const ordered = new Map(parts.map(part => [Number(part.filename), part]));
  if (ordered.size !== Math.ceil(size / VIDEO_PART_BYTES)) throw badRequest('The video is incomplete.');
  for (let index = 0; index < ordered.size; index++) {
    if (ordered.get(index)?.size !== Math.min(VIDEO_PART_BYTES, size - index * VIDEO_PART_BYTES)) {
      throw badRequest('The video part sizes are invalid.');
    }
  }
  // The schema caps size at 64 MiB. Read one part at a time rather than keeping
  // all the parts and a second complete video in memory.
  const video = Buffer.alloc(size);
  for (const [index, part] of ordered) {
    const data = await getStorage().get(part.storageKey);
    if (!data || data.length !== part.size || sha256(data) !== part.sha256) {
      await removeVideoParts(db, [part]);
      throw new HttpError(503, 'A video part needs to be uploaded again.');
    }
    data.copy(video, index * VIDEO_PART_BYTES);
  }
  return video;
}

// Delete the tracking row only after the storage operation succeeds. A temporary
// outage during cleanup leaves the row for the daily job to retry.
export async function removeVideoParts(db: Db, rows: Part[]) {
  for (let start = 0; start < rows.length; start += 6) {
    const ids = await Promise.all(rows.slice(start, start + 6).map(async row => {
      try { await getStorage().delete(row.storageKey); return row.id; }
      catch { return null; }
    }));
    const removed = ids.filter((id): id is string => !!id);
    if (removed.length) await db.delete(files).where(and(eq(files.module, STAGING), inArray(files.id, removed)));
  }
}

export async function purgeVideoParts(db: Db, before: Date) {
  const stale = await db.select().from(files).where(and(eq(files.module, STAGING), lt(files.createdAt, before))).limit(500);
  await removeVideoParts(db, stale);
}
