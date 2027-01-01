// Only authenticated OS paths are returned. Never expose raw import metadata.
import { editMetadata, metadata, restorePhoto, trashPhotos } from './actions';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { customers, photoWorkConfirmations } from '@shared/schema';
import { visibleCustomer } from '../crm/visible';
import { checkImports, importCheck, importSite, importTarget } from './import-site';
import { canCreateClient, canSearchClients, createProjectClient, projectClient, projectMatches, projectSearch } from './project-client';
import { audit } from '../core/audit';
import { registerTool } from '../platform/mcp';
import { listPhotos, loadVisible, photoProjects, canSeePhotos, canTakePhotos, canDeletePhotos, assertSee, countPhotos, facets, pickerJobs, photoWithNames } from './service';

import { badRequest, conflict, notFound } from '../lib/http';
import { folderFilters, movePhotos, resolveFolder } from './move';

const folderKey = z.string().trim().min(1).max(108).describe('Exact key returned by photos_folders, never a display name');
const page = {
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).max(2147483647).optional(),
};
const next = (offset: number, size: number, total: number) => size && offset + size < total ? offset + size : null;

registerTool({
  name: 'photos_folders', module: 'photos', access: 'read', strictInput: true, permitted: canSeePhotos,
  description: 'Search nonempty Photos folders by name, address, client or number. Compare keys and addresses before selecting. Follow nextOffset until null.',
  input: {
    ...page, q: z.string().trim().max(100).optional(),
    sort: z.enum(['recent', 'name', 'count']).optional(),
    scope: z.enum(['all', 'worked', 'consultations', 'company', 'clients']).optional()
      .describe('Defaults to all. The Photos home opens on worked (D-Tools project, QuickBooks invoice or confirmed work). Consultations have no such evidence on file.'),
  },
  async handler(args, { db, principal }) {
    const { projects, ...info } = await photoProjects(db, principal, args);
    return { ...info, folders: projects, nextOffset: next(args.offset ?? 0, projects.length, info.total) };
  },
});

registerTool({
  name: 'photos_folder', module: 'photos', access: 'read', strictInput: true, permitted: canSeePhotos,
  description: 'Verify one existing Photos folder by key, including client, address and count. Missing, empty or ambiguous keys require a fresh search.',
  input: { folderKey },
  handler: ({ folderKey }, { db, principal }) => resolveFolder(db, principal, folderKey),
});

registerTool({
  name: 'photos_get', module: 'photos', access: 'read', strictInput: true, permitted: canSeePhotos,
  description: 'Inspect one visible photo by ID, including annotation, original and display paths requiring authentication. For matched camera-roll imports, urls.original is the full-resolution source and urls.appOriginal retains the app upload.',
  input: { photoId: z.string().uuid() },
  async handler({ photoId }, { db, principal }) {
    const row = await loadVisible(db, principal, photoId);
    return { ...await photoWithNames(db, principal, row), updatedAt: row.updatedAt };
  },
});

registerTool({
  name: 'photos_confirm_work', module: 'photos', access: 'write', strictInput: true,
  permitted: p => p.isAdmin && canTakePhotos(p),
  description: 'Admin only. Record confirmed work for every Photos folder of one verified client. Use confirmed for explicit owner confirmation or invoice_review for a verified QuickBooks invoice with corroborating client details. Never infer work from photos or a name alone. Clear removes only this confirmation. Verify with photos_folders scope worked.',
  input: {
    folderKey, customerId: z.uuid(), basis: z.enum(['confirmed', 'invoice_review', 'clear']),
  },
  async handler({ folderKey, customerId, basis }, { db, principal, req }) {
    return db.transaction(async tx => {
      const [client] = await tx.select({ id: customers.id }).from(customers)
        .where(and(eq(customers.id, customerId), visibleCustomer())).for('update');
      if (!client || (await resolveFolder(tx, principal, folderKey)).customerId !== customerId) {
        throw conflict('Client or folder changed. Check the folder again.');
      }
      const matches = eq(photoWorkConfirmations.customerId, customerId);
      const [prior] = await tx.select().from(photoWorkConfirmations).where(matches);
      const before = prior?.basis ?? null;
      const after = basis === 'clear' ? null : basis;
      if (before !== after) {
        if (after) {
          const record = { basis: after, confirmedBy: principal.userId, confirmedAt: new Date() };
          await tx.insert(photoWorkConfirmations).values({ customerId, ...record })
            .onConflictDoUpdate({ target: photoWorkConfirmations.customerId, set: record });
        } else {
          await tx.delete(photoWorkConfirmations).where(matches);
        }
        await audit(tx, req, { module: 'photos', action: 'photos.work_confirmation', entity: 'customer',
          entityId: customerId, before: { basis: before }, after: { basis: after, folderKey } });
      }
      return { customerId, basis: after, changed: before !== after };
    });
  },
});

registerTool({
  name: 'photos_move', module: 'photos', access: 'write', strictInput: true, permitted: canTakePhotos,
  description: 'Move only selected editable IDs between two verified Photos folder keys, atomically. Collect IDs before moving. Retry returns moved=0 if all are already there. Verify with photos_list using folderKey and ids.',
  input: { sourceKey: folderKey, folderKey: folderKey.describe('Destination key'), ids: z.array(z.string().uuid().toLowerCase()).min(1).max(500) },
  async handler({ sourceKey, folderKey, ids }, { db, principal, req }) {
    if (new Set(ids).size !== ids.length) throw badRequest('Select each photo only once.');
    const moved = await movePhotos(db, principal, req, { ids, folderKey }, sourceKey);
    return { moved, folderKey, ids };
  },
});

registerTool({
  name: 'photos_list', module: 'photos', access: 'read', strictInput: true, permitted: canSeePhotos,
  description: 'Page through photos newest first by exact folderKey, CRM job or customer. customerId alone includes all client photos across jobs and unfiled client photos. jobId restricts to that job. Filter by selected IDs, caption/tag search or local dates. Follow nextOffset until null.',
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
  name: 'photos_add_caption', module: 'photos', access: 'write', strictInput: true, permitted: canTakePhotos,
  description: 'Set or extend a photo’s caption (for example from a call summary: "Rack location before drywall"). Use expectedUpdatedAt from photos_get for safe retries, especially when append=true adds a line.',
  input: {
    photoId: z.string().uuid(),
    caption: z.string().trim().min(1).max(2000),
    append: z.boolean().optional(), expectedUpdatedAt: z.iso.datetime().optional(),
  },
  async handler(args, { db, principal, req }) {
    const updated = await editMetadata(db, req, args.photoId, { caption: args.caption }, args.expectedUpdatedAt, args.append);
    const view = await photoWithNames(db, principal, updated);
    return { id: view.id, caption: view.caption, job: view.jobName };
  },
});

registerTool({
  name: 'photos_edit_metadata', module: 'photos', access: 'write', strictInput: true, permitted: canTakePhotos,
  description: 'Replace caption and/or tags using updatedAt from photos_get. Null clears the caption, [] clears tags. Omitted fields stay unchanged. Read back before retrying.',
  input: { photoId: z.string().uuid(), expectedUpdatedAt: z.iso.datetime(), ...metadata },
  async handler({ photoId, expectedUpdatedAt, ...patch }, { db, req }) {
    if (!Object.keys(patch).length) throw badRequest('Supply tags or caption.');
    const row = await editMetadata(db, req, photoId, patch, expectedUpdatedAt);
    return { id: row.id, updatedAt: row.updatedAt, caption: row.caption, tags: row.tags };
  },
});

const crm = { jobId: z.string().uuid().optional(), customerId: z.string().uuid().optional() };
registerTool({
  name: 'photos_count', module: 'photos', access: 'read', strictInput: true, permitted: canSeePhotos,
  description: 'Count active photos. Compare jobId alone (only this job) with customerId alone (all client photos including other jobs). Zero on a job does not mean the client has no photos.',
  input: crm,
  async handler(args, { db, principal }) {
    assertSee(principal);
    return { count: await countPhotos(db, args) };
  },
});

registerTool({
  name: 'photos_facets', module: 'photos', access: 'read', strictInput: true, permitted: canSeePhotos,
  description: 'List photographers and tags. Supply customerId for all client photos and job counts, jobId for one job, or folderKey for one exact folder.',
  input: { folderKey: folderKey.optional(), ...crm },
  async handler({ folderKey, customerId, jobId }, { db, principal }) {
    assertSee(principal);
    if (folderKey && (customerId || jobId)) throw badRequest('Give a folderKey or CRM job/customer filters.');
    const scope = folderKey ? folderFilters(await resolveFolder(db, principal, folderKey)) : { customerId, jobId };
    const { tags, people, jobs } = await facets(db, principal, scope);
    return { tags, people, ...(customerId || jobId ? { jobs } : {}) };
  },
});

registerTool({
  name: 'photos_project_matches', module: 'photos', access: 'read', strictInput: true, permitted: canSearchClients,
  description: 'Before starting a Photos consultation, check Clients for an existing client using their name, street, phone or email. Returns up to 12 matches, strongest first. Confirm the client and address with a person before using an ID. Location alone is insufficient. canCreate reports permission only.',
  input: projectSearch.shape,
  handler: (args, { db, principal }) => projectMatches(db, principal, args),
});

registerTool({
  name: 'photos_project_client', module: 'photos', access: 'write', strictInput: true, permitted: canCreateClient,
  description: 'Only after confirming a new client, create the client and service address for Photos. Check photos_project_matches first. If any match is blocking, stop. Supply reviewedIds for possible matches only after a person rules each one out. Use a new requestId UUID and reuse on retries. Verify the returned id with photos_import_site as customerId. Creates no job and uploads no photos. The folder appears after the first upload.',
  input: projectClient.shape,
  handler: (args, { db, req }) => createProjectClient(db, req, args),
});

registerTool({
  name: 'photos_import_site', module: 'photos', access: 'read', strictInput: true, permitted: canTakePhotos,
  description: 'Get the upload destination and saved addresses (address, isBilling) for one jobId or customerId, including empty folders. Jobs default to a linked property or unique service address. Only direct client folders can suggest an unlinked sole billing address. Confirm billing addresses and ask the user to choose if the default is null. Only the iPhone app can search the camera roll.',
  input: importTarget.shape,
  handler: (args, { db, principal }) => importSite(db, principal, args),
});

registerTool({
  name: 'photos_import_check', module: 'photos', access: 'read', strictInput: true, permitted: canTakePhotos,
  description: 'Check up to 500 client upload UUIDs for exactly one jobId or direct customerId. Returns only your active matches in that destination. A missing match can also mean a moved or deleted upload.',
  input: importCheck.shape,
  handler: (args, { db, principal }) => checkImports(db, principal, args),
});

registerTool({
  name: 'photos_jobs', module: 'photos', access: 'read', strictInput: true, permitted: canTakePhotos,
  description: 'Find recent or matching CRM jobs for uploads, including empty jobs. Requires photo capture permission. Use photos_folders for move destinations.',
  input: { q: z.string().trim().max(100).optional(), customerId: crm.customerId },
  async handler({ q, customerId }, { db, principal }) {
    if (q && customerId) throw badRequest('Use a search term or customer ID.');
    return pickerJobs(db, principal, q, customerId);
  },
});

registerTool({
  name: 'photos_export', module: 'photos', access: 'read', strictInput: true, permitted: canSeePhotos,
  description: 'Prepare an authenticated ZIP download path for selected active photos, including the highest-resolution reviewed original and annotated copies. Fetch with the same token against the OS origin. Never a public link.',
  input: { ids: z.array(z.string().uuid().toLowerCase()).min(1).max(100) },
  async handler({ ids }, { db, principal }) {
    const unique = [...new Set(ids)];
    const { total } = await listPhotos(db, principal, { ids: unique }, { offset: 0, limit: 1 });
    if (total !== unique.length) throw notFound('A selected photo is unavailable.');
    return { count: total, path: '/api/photos/zip?ids=' + unique.join(',') };
  },
});

registerTool({
  name: 'photos_list_trash', module: 'photos', access: 'read', strictInput: true, permitted: canDeletePhotos,
  description: 'Admin only. Page through deleted photos and retrieve deletion timestamps for recovery. Requires Photos write scope.',
  input: { ...page, ...crm, q: z.string().trim().max(100).optional() },
  async handler({ limit = 50, offset = 0, ...filters }, { db, principal }) {
    const out = await listPhotos(db, principal, { ...filters, deleted: true }, { limit, offset });
    return { total: out.total, nextOffset: next(offset, out.photos.length, out.total),
      photos: out.photos.map(({ id, caption, jobName, customerName, takenAt, deletedAt }) => ({ id, caption, jobName, customerName, takenAt, deletedAt })) };
  },
});

registerTool({
  name: 'photos_trash', module: 'photos', access: 'write', strictInput: true, permitted: canDeletePhotos,
  description: 'Admin only. Soft-delete explicitly selected photos together. Inspect each with photos_get for its updatedAt first. A stale selection rejects the entire batch. Verify in photos_list_trash.',
  input: { selections: z.array(z.strictObject({ id: z.string().uuid().toLowerCase(), updatedAt: z.iso.datetime() })).min(1).max(100) },
  async handler({ selections }, { db, req }) {
    const versions = new Map(selections.map(s => [s.id, s.updatedAt]));
    if (versions.size !== selections.length) throw badRequest('Select each photo only once.');
    return trashPhotos(db, req, [...versions.keys()], versions);
  },
});

registerTool({
  name: 'photos_restore', module: 'photos', access: 'write', strictInput: true, permitted: canDeletePhotos,
  description: 'Admin only. Restore a soft-deleted photo using its exact deletedAt from photos_list_trash. Verify with photos_get.',
  input: { photoId: z.string().uuid(), deletedAt: z.iso.datetime() },
  async handler({ photoId, deletedAt }, { db, req }) {
    const row = await restorePhoto(db, req, photoId, deletedAt);
    return { id: row.id, deletedAt: row.deletedAt, updatedAt: row.updatedAt };
  },
});
