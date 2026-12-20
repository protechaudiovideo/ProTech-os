import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { PHOTO_TYPES, VIDEO_MAX_BYTES, VIDEO_PART_BYTES, VIDEO_SECONDS, VIDEO_TYPES, isVideoType } from '@shared/photos';
import { photos } from '@shared/schema';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { MAX_UPLOAD_BYTES } from '../platform/files';
import { registerTool } from '../platform/mcp';
import type { Request } from 'express';
import { assertTake, canEditPhoto, canTakePhotos, loadEditable } from './service';
import { removeFiles } from './api';
import { removeVideoParts, videoParts } from './video';

export const videoRef = (userId: string, clientId: string) => `app:video:${userId}:${clientId}`;
export async function finishedUpload(db: Db, userId: string, clientId: string, video: boolean) {
  const source = video ? videoRef(userId, clientId) : 'app:upload:' + clientId;
  const [row] = await db.select().from(photos).where(and(eq(photos.source, 'app'),
    eq(photos.sourceRef, source), eq(photos.takenById, userId)));
  if (row?.deletedAt) throw notFound('That upload was deleted.');
  return row;
}

const frame = {
  contentType: 'application/octet-stream', maxBytes: MAX_UPLOAD_BYTES,
  format: '4-byte big-endian UTF-8 JSON byte length, then the JSON (max 64000 bytes), then bytes in parts order. Each part is {name,type,size} with MIME type and byte size.',
};

registerTool({
  name: 'photos_upload_status', module: 'photos', access: 'read', permitted: canTakePhotos, strictInput: true,
  description: 'Check your upload by client UUID before retrying. For new uploads choose a fresh UUID. Returns private transfer instructions and received video indexes. Use the same token only against this OS origin. Never put file bytes in tool arguments.',
  input: { clientId: z.string().uuid(), media: z.enum(['photo', 'video']) },
  async handler({ clientId, media }, { db, principal }) {
    assertTake(principal);
    const video = media === 'video';
    const row = await finishedUpload(db, principal.userId, clientId, video);
    if (row) return { completed: true, photoId: row.id };
    const parts = video ? await videoParts(db, principal.userId, clientId) : [];
    return {
      completed: false, clientId, received: parts.map(part => Number(part.filename)).sort((a,b) => a-b),
      upload: { ...frame, method: 'POST', path: '/api/photos/upload', types: video ? VIDEO_TYPES : PHOTO_TYPES,
        fields: 'clientId, jobId, customerId, takenAt, parts. Set unused target and unknown timestamp to null. Optional caption and tags.',
        copies: video ? 'Include durationMs and JPEG display and thumbnail. For multipart omit original and include video: {type,size}.'
          : 'Include original. Optional display and thumbnail.' },
      ...(video && { multipart: { method: 'PUT', path: '/api/photos/video/' + clientId + '/{index}', firstIndex: 0,
        partBytes: VIDEO_PART_BYTES, maxBytes: VIDEO_MAX_BYTES, maxSeconds: VIDEO_SECONDS, contentType: frame.contentType } }),
    };
  },
});

export async function cancelVideo(db: Db, req: Request, clientId: string) {
  const p = currentPrincipal(req);
  assertTake(p);
  const parts = await videoParts(db, p.userId, clientId);
  if (parts.length) {
    await audit(db, req, { module: 'photos', action: 'video.cancel_requested', entity: 'upload', entityId: clientId, before: { count: parts.length } });
    await removeVideoParts(db, parts);
  }
  return { remaining: (await videoParts(db, p.userId, clientId)).length };
}

registerTool({
  name: 'photos_cancel_video_upload', module: 'photos', access: 'write', permitted: canTakePhotos, strictInput: true,
  description: 'Discard only your staged parts for an explicitly cancelled video. Never deletes the completed recording. Recheck photos_upload_status if remaining is nonzero.',
  input: { clientId: z.string().uuid() },
  handler: ({ clientId }, { db, req }) => cancelVideo(db, req, clientId),
});

registerTool({
  name: 'photos_markup_target', module: 'photos', access: 'read', permitted: canTakePhotos, strictInput: true,
  description: 'Validate edit access and get the private markup upload path. A rendered JPEG and corresponding drawing are required. Use photos_get to verify the saved annotation.',
  input: { photoId: z.string().uuid() },
  async handler({ photoId }, { db, principal }) {
    const row = await loadEditable(db, principal, photoId);
    if (isVideoType(row.extra?.videoType)) throw badRequest('Videos cannot be marked up.');
    return { ...frame, method: 'PUT', path: '/api/photos/' + row.id + '/markup', updatedAt: row.updatedAt,
      fields: 'markup (shared Photos drawing), parts (one annotated JPEG). Requires same-origin authorization.' };
  },
});

export async function clearMarkup(db: Db, req: Request, id: string, expectedUpdatedAt?: string) {
  const p = currentPrincipal(req);
  assertTake(p);
  const result = await db.transaction(async tx => {
    const [row] = await tx.select().from(photos).where(eq(photos.id, id)).for('update');
    if (!row || row.deletedAt) throw notFound('That photo was not found.');
    if (!canEditPhoto(p, row)) throw forbidden();
    if (isVideoType(row.extra?.videoType)) throw badRequest('Videos cannot be marked up.', 'invalid_body');
    if (!row.annotatedFileId && !row.markup) return { row, obsolete: null };
    if (expectedUpdatedAt && Date.parse(expectedUpdatedAt) !== row.updatedAt.getTime()) throw conflict('The photo changed. Inspect it again.');
    const now = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
    const [updated] = await tx.update(photos).set({ markup: null, annotatedFileId: null, markupUpdatedAt: now, markupById: p.userId,
      updatedAt: now, updatedById: p.userId }).where(eq(photos.id, id)).returning();
    await audit(tx, req, { module: 'photos', action: 'photo.markup_cleared', entity: 'photo', entityId: id });
    return { row: updated!, obsolete: row.annotatedFileId };
  });
  if (result.obsolete && ![result.row.originalFileId, result.row.displayFileId, result.row.thumbFileId].includes(result.obsolete))
    await removeFiles(db, [result.obsolete]);
  return result.row;
}

registerTool({
  name: 'photos_clear_markup', module: 'photos', access: 'write', permitted: canTakePhotos, strictInput: true,
  description: 'Remove the drawing and its rendered copy only when explicitly requested. Use updatedAt from photos_get. Keeps the original image. Verify with photos_get.',
  input: { photoId: z.string().uuid(), expectedUpdatedAt: z.iso.datetime() },
  async handler({ photoId, expectedUpdatedAt }, { db, req }) {
    const row = await clearMarkup(db, req, photoId, expectedUpdatedAt);
    return { id: row.id, hasMarkup: !!row.annotatedFileId, updatedAt: row.updatedAt };
  },
});
