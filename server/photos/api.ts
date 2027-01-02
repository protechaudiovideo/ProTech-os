// The Photos storage contract (docs/features/photos.md, PHO-001..004). The app's upload route and the CompanyCam
// importer (server/datamove/companycam) both store photos through savePhoto. It never resizes an image: callers
// pass the copies they already have (the browser makes them; CompanyCam supplies its own sizes).
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, notExists, or } from 'drizzle-orm';
import { planPhotos } from '@shared/schema/plan-photos';
import { files, photos, projects, users } from '@shared/schema';
import { isVideoType, type Markup } from '@shared/photos';
import type { Db } from '../db';
import { getStorage, saveFile } from '../platform/files';

export interface PhotoBlob { data: Buffer; contentType: string }
export interface PhotoInput {
  jobId: string | null; customerId: string | null;
  takenAt: Date; takenByUserId?: string | null; takenByName?: string | null;
  caption?: string | null; tags?: string[]; lat?: number | null; lng?: number | null;
  source: 'app' | 'companycam'; sourceRef?: string | null;          // e.g. 'companycam:photo:<id>'
  original: PhotoBlob;                                               // the full photo
  display?: PhotoBlob | null; thumbnail?: PhotoBlob | null;          // smaller copies if the caller already has them
  annotated?: PhotoBlob | null;                                      // a marked-up render, if any
  markup?: Markup;                                                   // editable marks for an in-app capture
  extra?: Record<string, unknown>;                                   // anything else worth keeping (comments, original URLs)
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm' };
export const mediaExtension = (type: string) => EXT[type] ?? 'bin';

/** Whether a photo with this (source, sourceRef) is already stored. */
export async function photoExists(db: Db, source: 'app' | 'companycam', sourceRef: string): Promise<boolean> {
  return !!(await findBySource(db, source, sourceRef));
}

async function findBySource(db: Db, source: string, sourceRef: string) {
  const [row] = await db.select({ id: photos.id }).from(photos).where(and(eq(photos.source, source), eq(photos.sourceRef, sourceRef)));
  return row ?? null;
}

/** Stores the photo's files and row. Idempotent on (source, sourceRef): a second call returns the same photo. */
export async function savePhoto(db: Db, input: PhotoInput): Promise<{ photoId: string; created: boolean }> {
  if (input.source !== 'app' && input.source !== 'companycam') throw new Error(`Unknown photo source ${String(input.source)}`);
  if (!(input.takenAt instanceof Date) || Number.isNaN(input.takenAt.getTime())) throw new Error('takenAt must be a valid date');
  if (!input.original?.data?.length) throw new Error('The photo is empty');
  const sourceRef = input.sourceRef?.trim() || null;
  if (sourceRef) {
    const existing = await findBySource(db, input.source, sourceRef);
    if (existing) return { photoId: existing.id, created: false };
  }

  // A job's photo always carries the job's customer, so the customer page shows it too.
  let customerId = input.customerId;
  if (input.jobId) {
    const [job] = await db.select({ customerId: projects.customerId }).from(projects).where(eq(projects.id, input.jobId));
    if (!job) throw new Error('That job was not found');
    customerId = customerId ?? job.customerId;
  }
  let takenByName = input.takenByName?.trim() || null;
  if (!takenByName && input.takenByUserId) {
    const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, input.takenByUserId));
    takenByName = u?.name ?? null;
  }

  const photoId = randomUUID();
  const stored: string[] = [];
  const store = async (blob: PhotoBlob | null | undefined, kind: string) => {
    if (!blob?.data?.length) return null;
    const type = blob.contentType.split(';')[0]!.trim().toLowerCase() || 'image/jpeg';
    const row = await saveFile(db, { module: 'photos', filename: `${photoId}-${kind}.${mediaExtension(type)}`, contentType: type, data: blob.data, entity: 'photo', entityId: photoId, uploadedById: input.takenByUserId ?? undefined });
    stored.push(row.id);
    return row.id;
  };
  try {
    const originalFileId = (await store(input.original, 'original'))!;
    const displayFileId = await store(input.display, 'display');
    const thumbFileId = await store(input.thumbnail, 'thumb');
    const annotatedFileId = await store(input.annotated, 'annotated');
    const size = imageSize(isVideoType(input.original.contentType) && input.display ? input.display.data : input.original.data);
    const inserted = await db.insert(photos).values({
      id: photoId, jobId: input.jobId, customerId, takenAt: input.takenAt, takenById: input.takenByUserId ?? null, takenByName,
      caption: input.caption?.trim() || null, tags: cleanTags(input.tags ?? []), lat: finite(input.lat), lng: finite(input.lng),
      source: input.source, sourceRef, extra: input.extra ?? {},
      ...(input.markup && { markup: input.markup, markupUpdatedAt: new Date(), markupById: input.takenByUserId }),
      originalFileId, displayFileId, thumbFileId, annotatedFileId, width: size?.width ?? null, height: size?.height ?? null,
    }).onConflictDoNothing({ target: [photos.source, photos.sourceRef] }).returning({ id: photos.id });
    if (inserted.length) return { photoId, created: true };
    // Another call stored the same (source, sourceRef) at the same moment: keep theirs, drop our copies.
    await removeFiles(db, stored);
    const existing = await findBySource(db, input.source, sourceRef!);
    return { photoId: existing!.id, created: false };
  } catch (err) {
    await removeFiles(db, stored).catch(() => {});
    throw err;
  }
}

/** Deletes stored files (storage and core.files rows). */
export async function removeFiles(db: Db, ids: Array<string | null | undefined>) {
  const list = ids.filter((x): x is string => !!x);
  if (!list.length) return;
  // Issue holds the source photo row until its references are committed.
  // Delete only unpinned file rows before removing their private bytes.
  const pinned = db.select({ id: planPhotos.planId }).from(planPhotos)
    .where(or(eq(planPhotos.annotatedFileId, files.id), eq(planPhotos.originalFileId, files.id)));
  const rows = await db.delete(files).where(and(inArray(files.id, list), notExists(pinned))).returning();
  for (const r of rows) await getStorage().delete(r.storageKey).catch(() => {});
}

const finite = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function cleanTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 30);
}

/** Reads the pixel size from a JPEG or PNG header (no decoding). */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  } catch { /* not an image we can read */ }
  return null;
}
