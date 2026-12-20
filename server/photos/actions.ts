import type { Request } from 'express';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { tagsSchema } from '@shared/photos';
import { photos } from '@shared/schema';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { assertTake, canDeletePhotos, canEditPhoto } from './service';

export const metadata = { caption: z.string().max(2000).nullable().optional(), tags: tagsSchema.optional() };

export async function editMetadata(db: Db, req: Request, id: string,
  patch: { caption?: string | null; tags?: string[] }, expectedUpdatedAt?: string, append = false) {
  const p = currentPrincipal(req);
  assertTake(p);
  return db.transaction(async tx => {
    const [row] = await tx.select().from(photos).where(eq(photos.id, id)).for('update');
    if (!row || (row.deletedAt && !canDeletePhotos(p))) throw notFound('That photo was not found.');
    if (row.deletedAt) throw forbidden('Restore the photo first.');
    if (!canEditPhoto(p, row)) throw forbidden('You can only change your own photos.');
    if (expectedUpdatedAt && Date.parse(expectedUpdatedAt) !== row.updatedAt.getTime()) throw conflict('Read the current photo before editing.');
    const caption = patch.caption === undefined ? row.caption : patch.caption?.trim() || null;
    const next = {
      caption: append && row.caption && caption ? row.caption + '\n' + caption : caption,
      tags: patch.tags ?? row.tags,
    };
    if ((next.caption?.length ?? 0) > 2000) throw badRequest('Combined caption exceeds 2000 characters.');
    if (row.caption === next.caption && JSON.stringify(row.tags) === JSON.stringify(next.tags)) return row;
    const [updated] = await tx.update(photos).set({ ...next, updatedAt: new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)), updatedById: p.userId })
      .where(eq(photos.id, id)).returning();
    await audit(tx, req, { module: 'photos', action: 'photo.updated', entity: 'photo', entityId: id,
      before: { caption: row.caption, tags: row.tags }, after: next });
    return updated!;
  });
}

export async function trashPhotos(db: Db, req: Request, ids: string[], versions?: Map<string, string>) {
  const p = currentPrincipal(req);
  if (!canDeletePhotos(p)) throw forbidden('Only admins delete photos.');
  return db.transaction(async tx => {
    if (versions) {
      const current = await tx.select().from(photos).where(inArray(photos.id, ids)).orderBy(photos.id).for('update');
      if (current.length !== ids.length || current.some(x => x.deletedAt || x.updatedAt.getTime() !== Date.parse(versions.get(x.id) ?? '')))
        throw conflict('A selection changed. Refresh before moving to trash.');
    }
    const now = new Date();
    const rows = await tx.update(photos).set({ deletedAt: now, deletedById: p.userId, updatedAt: now })
      .where(and(inArray(photos.id, ids), isNull(photos.deletedAt))).returning({ id: photos.id });
    if (rows.length !== ids.length) throw notFound('A selected photo is no longer available. No photos were deleted.');
    await audit(tx, req, { module: 'photos', action: 'photo.deleted', after: { ids } });
    return { deleted: ids.length };
  });
}

export async function restorePhoto(db: Db, req: Request, id: string, expectedDeletedAt?: string) {
  const p = currentPrincipal(req);
  if (!canDeletePhotos(p)) throw forbidden('Only admins restore photos.');
  return db.transaction(async tx => {
    const [row] = await tx.select().from(photos).where(eq(photos.id, id)).for('update');
    if (!row) throw notFound('That photo was not found.');
    if (!row.deletedAt) return row;
    if (expectedDeletedAt && Date.parse(expectedDeletedAt) !== row.deletedAt.getTime()) throw conflict('This photo was deleted again. Refresh the trash.');
    const [updated] = await tx.update(photos).set({ deletedAt: null, deletedById: null, updatedAt: new Date() }).where(eq(photos.id, id)).returning();
    await audit(tx, req, { module: 'photos', action: 'photo.restored', entity: 'photo', entityId: id });
    return updated!;
  });
}
