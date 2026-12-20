import type { Request } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { customers, photos, projects } from '@shared/schema';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { badRequest, conflict, forbidden, notFound, uuidParam } from '../lib/http';
import { assertTake, canEditPhoto, filterConditions, photoProjects, type PhotoProject, type PhotoFilters } from './service';

export function parseFolderKey(key: string) {
  const archive = /^archive-([a-zA-Z0-9_-]{1,100})$/.exec(key);
  if (archive) return { kind: 'archive' as const, id: archive[1]! };
  if (key === 'none') return { kind: 'none' as const, id: null };
  const m = /^(job|customer)-([0-9a-f-]{36})$/i.exec(key);
  if (!m || !uuidParam.safeParse(m[2]).success) throw notFound('That folder was not found.');
  return { kind: m[1]!.toLowerCase() as 'job' | 'customer', id: m[2]! };
}

export async function resolveFolder(db: Db, p: Principal, key: string) {
  const { projects: results } = await photoProjects(db, p, { only: parseFolderKey(key), limit: 2 });
  if (results.length !== 1) throw notFound('That folder changed. Please choose a destination again.');
  return results[0]!;
}

export function folderFilters(folder: PhotoProject): PhotoFilters {
  if (folder.kind === 'job') return { jobId: folder.id! };
  return {
    noJob: true, folderOnly: true,
    ...(folder.customerId ? { customerId: folder.customerId } : { noCustomer: true }),
    ...(folder.kind === 'archive' ? { originalProjectId: folder.id! } : {}),
  };
}

const ids = z.array(z.string().uuid()).min(1).max(500);
export const moveBody = z.union([
  z.object({ ids, folderKey: z.string().max(108) }).strict(),
  z.object({ ids, jobId: z.string().uuid().nullable(), customerId: z.string().uuid().nullable().optional() }).strict(),
]);

export async function movePhotos(db: Db, p: Principal, req: Request, body: z.infer<typeof moveBody>, sourceKey?: string) {
  assertTake(p);
  return db.transaction(async tx => {
    const rows = await tx.select().from(photos).where(inArray(photos.id, body.ids)).orderBy(photos.id).for('update');
    if (rows.length !== new Set(body.ids).size) throw notFound('A photo was not found.');
    if (rows.some(x => !canEditPhoto(p, x))) throw forbidden('You can only move your own photos.');
    let destination: PhotoProject | undefined;
    let jobId: string | null = null;
    let customerId: string | null = null;
    let folderOverride: NonNullable<typeof photos.$inferSelect.folderOverride> = { archiveId: null };
    if ('folderKey' in body) {
      const target = await resolveFolder(tx, p, body.folderKey);
      destination = target;
      jobId = target.jobId;
      customerId = target.customerId;
      if (target.kind === 'archive') folderOverride = { archiveId: target.id, name: target.name };
    } else if (body.jobId) {
      const [job] = await tx.select({ customerId: projects.customerId }).from(projects).where(eq(projects.id, body.jobId));
      if (!job) throw notFound('That job was not found.');
      jobId = body.jobId;
      customerId = job.customerId;
    } else {
      if (!body.customerId) throw badRequest('Choose a folder.');
      const [owner] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, body.customerId));
      if (!owner) throw notFound('That customer was not found.');
      customerId = owner.id;
    }
    if (sourceKey) {
      // Check the locked selection, never the whole folder. A retry after a successful
      // move is a no-op, but a partial move or an intervening third folder is stale.
      if (!('folderKey' in body) || body.folderKey === sourceKey) throw badRequest('Choose a different destination.');
      const matches = async (folder: PhotoProject) => (await tx.select({ id: photos.id }).from(photos)
        .where(and(...filterConditions({ ...folderFilters(folder), ids: body.ids })))).length;
      if (!destination) throw badRequest('Choose a folder.');
      const alreadyThere = await matches(destination);
      if (alreadyThere === rows.length) return 0;
      if (alreadyThere || await matches(await resolveFolder(tx, p, sourceKey)) !== rows.length)
        throw conflict('The selected photos changed folders. Refresh and select again.');
    }
    await tx.update(photos).set({ jobId, customerId, folderOverride, updatedAt: new Date(), updatedById: p.userId })
      .where(inArray(photos.id, body.ids));
    await audit(tx, req, { module: 'photos', action: 'photo.moved',
      after: { ids: body.ids, jobId, customerId, archiveId: folderOverride.archiveId },
      before: rows.map(x => ({ id: x.id, jobId: x.jobId, customerId: x.customerId, folderOverride: x.folderOverride })) });
    return rows.length;
  }, { isolationLevel: 'serializable' });
}
