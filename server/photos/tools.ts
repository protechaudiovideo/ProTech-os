// Only authenticated OS paths are returned. Never expose raw import metadata.
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { photos } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import { audit } from '../core/audit';
import { listPhotos, loadVisible, photoProjects, loadEditable, photoWithNames } from './service';

import { badRequest } from '../lib/http';
import { folderFilters, movePhotos, resolveFolder } from './move';

const folderKey = z.string().trim().min(1).max(108).describe('Exact key returned by photos_folders, never a display name');
const page = {
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).max(2147483647).optional(),
};
const next = (offset: number, size: number, total: number) => size && offset + size < total ? offset + size : null;

registerTool({
  name: 'photos_folders', module: 'photos', access: 'read', strictInput: true,
  description: 'Search nonempty Photos folders by name, address, client or number. Compare keys and addresses before selecting. Follow nextOffset until null.',
  input: {
    ...page, q: z.string().trim().max(100).optional(),
    sort: z.enum(['recent', 'name', 'count']).optional(),
    scope: z.enum(['all', 'worked', 'consultations', 'company', 'clients']).optional(),
  },
  async handler(args, { db, principal }) {
    const { projects, ...info } = await photoProjects(db, principal, args);
    return { ...info, folders: projects, nextOffset: next(args.offset ?? 0, projects.length, info.total) };
  },
});

registerTool({
  name: 'photos_folder', module: 'photos', access: 'read', strictInput: true,
  description: 'Verify one existing Photos folder by key, including client, address and count. Missing, empty or ambiguous keys require a fresh search.',
  input: { folderKey },
  handler: ({ folderKey }, { db, principal }) => resolveFolder(db, principal, folderKey),
});

registerTool({
  name: 'photos_get', module: 'photos', access: 'read', strictInput: true,
  description: 'Inspect one visible photo by ID, including annotation, original and display paths requiring authentication.',
  input: { photoId: z.string().uuid() },
  async handler({ photoId }, { db, principal }) {
    return photoWithNames(db, principal, await loadVisible(db, principal, photoId));
  },
});

registerTool({
  name: 'photos_move', module: 'photos', access: 'write', strictInput: true,
  description: 'Move only selected editable IDs between two verified Photos folder keys, atomically. Collect IDs before moving. Retry returns moved=0 if all are already there. Verify with photos_list using folderKey and ids.',
  input: { sourceKey: folderKey, folderKey: folderKey.describe('Destination key'), ids: z.array(z.string().uuid().toLowerCase()).min(1).max(500) },
  async handler({ sourceKey, folderKey, ids }, { db, principal, req }) {
    if (new Set(ids).size !== ids.length) throw badRequest('Select each photo only once.');
    const moved = await movePhotos(db, principal, req, { ids, folderKey }, sourceKey);
    return { moved, folderKey, ids };
  },
});

registerTool({
  name: 'photos_list', module: 'photos', access: 'read', strictInput: true,
  description: 'Page through photos newest first by exact folderKey, CRM job or customer. Filter by selected IDs, caption/tag search or local dates. Follow nextOffset until null.',
  input: {
    ...page, folderKey: folderKey.optional(),
    jobId: z.string().uuid().optional(), customerId: z.string().uuid().optional(),
    ids: z.array(z.string().uuid()).min(1).max(500).optional(),
    q: z.string().trim().max(100).optional(), tag: z.string().trim().max(80).optional(),
    takenById: z.string().uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional(),
  },
  async handler({ folderKey, jobId, customerId, limit = 50, offset = 0, tag, ...filters }, { db, principal }) {
    if (folderKey ? jobId || customerId : !jobId && !customerId) throw badRequest('Give a folderKey or CRM job/customer filters.');
    const scope = folderKey ? folderFilters(await resolveFolder(db, principal, folderKey)) : { jobId, customerId };
    const out = await listPhotos(db, principal, { ...scope, ...filters, tag: tag?.toLowerCase() }, { limit, offset });
    return {
      total: out.total, nextOffset: next(offset, out.photos.length, out.total),
      photos: out.photos.map((p) => ({
        id: p.id, jobId: p.jobId, customerId: p.customerId, canEdit: p.canEdit,
        job: p.jobName, customer: p.customerName, takenAt: p.takenAt, takenBy: p.takenByName, caption: p.caption, tags: p.tags,
        markedUp: p.hasMarkup, lat: p.lat, lng: p.lng, source: p.source, image: p.urls.annotated ?? p.urls.display,
      })),
    };
  },
});

registerTool({
  name: 'photos_add_caption', module: 'photos', access: 'write',
  description: 'Set or extend a photo’s caption (for example from a call summary: "Rack location before drywall"). append=true adds the text on a new line instead of replacing it.',
  input: {
    photoId: z.string().uuid(),
    caption: z.string().trim().min(1).max(2000),
    append: z.boolean().optional(),
  },
  async handler(args, { db, principal, req }) {
    const row = await loadEditable(db, principal, args.photoId);
    const caption = args.append && row.caption ? `${row.caption}\n${args.caption}`.slice(0, 2000) : args.caption;
    const [updated] = await db.update(photos).set({ caption, updatedAt: new Date(), updatedById: principal.userId }).where(eq(photos.id, row.id)).returning();
    await audit(db, req, { module: 'photos', action: 'photo.updated', entity: 'photo', entityId: row.id, before: { caption: row.caption }, after: { caption } });
    const view = await photoWithNames(db, principal, updated!);
    return { id: view.id, caption: view.caption, job: view.jobName };
  },
});
