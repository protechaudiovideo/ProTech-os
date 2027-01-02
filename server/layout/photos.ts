import { isDeepStrictEqual } from 'node:util';
import { Router } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isVideoType, type PhotoView } from '@shared/photos';
import { auditLog, files, photos, type PhotoRow } from '@shared/schema';
import type { LayoutPlan } from '@shared/schema/layout';
import { planPhotos } from '@shared/schema/plan-photos';
import { parsePlanDoc } from '@shared/layout/doc';
import type { PlanDoc } from '@shared/layout/types';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { currentPrincipal, hasScope, requireModule } from '../access/middleware';
import { badRequest, conflict, forbidden, notFound, uuidParam } from '../lib/http';
import { canSeePhotos as canSeeLibrary, photoView } from '../photos/service';
import { getStorage } from '../platform/files';
import { registerTool } from '../platform/mcp';
import { livePlan, savePlan } from './service';

export const canSeePhotos = (p: Principal) => canSeeLibrary(p) && hasScope(p, 'crm', 'view');
const assertView = (p: Principal) => { if (!canSeePhotos(p)) throw forbidden('Photos and Customers access required.'); };
const unique = (ids: string[]) => [...new Set(ids)];
const marker = z.string().regex(/^[\w-]{1,64}$/);
const selection = z.array(uuidParam).max(12).refine(ids => unique(ids).length === ids.length, 'Choose each photo once.');

function changes(plan: LayoutPlan, doc: PlanDoc) {
  const before = new Map(plan.doc.devices.map(d => [d.id, d.photoIds ?? []]));
  const after = new Map(doc.devices.map(d => [d.id, d.photoIds ?? []]));
  return unique([...before.keys(), ...after.keys()]).flatMap(deviceId => {
    const oldIds = before.get(deviceId) ?? [], newIds = after.get(deviceId) ?? [];
    return isDeepStrictEqual(oldIds, newIds) ? [] : [{ deviceId, oldIds, newIds }];
  });
}

// Lock in ID order during save and issue. A concurrent edit or move must wait
// until the reference has been saved and the original markup pinned.
async function jobPhotos(db: Db, plan: LayoutPlan, ids: string[], lock: boolean) {
  if (!ids.length) return [];
  const q = db.select().from(photos).where(and(eq(photos.jobId, plan.coreProjectId), isNull(photos.deletedAt),
    sql`${photos.id} = any(${sql.param(ids)}::uuid[])`)).orderBy(photos.id);
  const rows = await (lock ? q.for('share') : q);
  return rows.filter(row => !isVideoType(row.extra?.videoType));
}

export async function validatePlanPhotos(db: Db, p: Principal, plan: LayoutPlan, doc: PlanDoc) {
  if (!canSeePhotos(p)) {
    // Hidden links are omitted on read. Preserve them when a user without
    // photo access changes a label or repositions an existing device.
    const prior = new Map(plan.doc.devices.map(d => [d.id, d.photoIds]));
    for (const device of doc.devices) {
      const ids = prior.get(device.id);
      if (device.photoIds === undefined && ids?.length) device.photoIds = [...ids];
    }
  }
  const delta = changes(plan, doc);
  if (!delta.length) return;
  assertView(p);
  // Existing unavailable links are removable, and do not block unrelated edits.
  const added = unique(delta.flatMap(d => d.newIds.filter(id => !d.oldIds.includes(id))));
  if ((await jobPhotos(db, plan, added, true)).length !== added.length)
    throw badRequest('Choose available photos from this exact project.', 'invalid_plan_photo');
}

export async function auditPlanPhotos(db: Db, p: Principal, plan: LayoutPlan, doc: PlanDoc) {
  const delta = changes(plan, doc);
  if (!delta.length) return;
  const actor = p.via === 'token' ? 'bot' : 'user';
  await db.insert(auditLog).values({
    actorUserId: p.userId, actorKind: actor, actorLabel: p.name, module: 'layout',
    action: 'layout.device_photos_changed', entity: 'layout_plan', entityId: plan.id,
    before: delta.map(d => ({ deviceId: d.deviceId, photoIds: d.oldIds })),
    after: delta.map(d => ({ deviceId: d.deviceId, photoIds: d.newIds })),
  });
}

export async function freezePlanPhotos(db: Db, p: Principal, plan: LayoutPlan, status: 'current' | 'previous') {
  const ids = unique(plan.doc.devices.flatMap(d => d.photoIds ?? []));
  if (!ids.length || (plan.issued && status === 'previous')) return 0;
  // Rolling back must honor both today's job access and the original pins.
  // A corrected replacement may retire a sheet with unavailable photos. Pin
  // only available references there and never substitute a live image later.
  const rows = await resolve(db, p, plan, ids, true);
  const unavailable = ids.length - rows.length;
  if (status === 'current' && unavailable)
    throw conflict('A linked photo is unavailable. Remove or replace that link in a draft before issuing.', 'unavailable_photo');
  if (plan.issued) return 0;
  // One immutable version per photo, even if shared by multiple devices.
  for (let i = 0; i < rows.length; i += 500) {
    await db.insert(planPhotos).values(rows.slice(i, i + 500).map(row => ({
      planId: plan.id, photoId: row.id, originalFileId: row.originalFileId, annotatedFileId: row.annotatedFileId,
    })));
  }
  return unavailable;
}

async function resolve(db: Db, p: Principal, plan: LayoutPlan, ids: string[], lock = false) {
  assertView(p);
  const rows = await jobPhotos(db, plan, ids, lock);
  if (!plan.issued || !rows.length) return rows;
  const pins = await db.select().from(planPhotos).where(and(eq(planPhotos.planId, plan.id),
    sql`${planPhotos.photoId} = any(${sql.param(ids)}::uuid[])`));
  const byId = new Map(pins.map(pin => [pin.photoId, pin]));
  return rows.flatMap(row => {
    const pin = byId.get(row.id);
    // Never fall back to the current markup on an issued plan.
    return pin ? [{ ...row, originalFileId: pin.originalFileId, annotatedFileId: pin.annotatedFileId }] : [];
  });
}

function planView(p: Principal, plan: LayoutPlan, row: PhotoRow): PhotoView {
  const photo = photoView(p, row, null, null);
  const base = '/api/layout/plans/' + plan.id + '/photos/' + row.id + '/';
  return { ...photo, canEdit: !plan.issued && photo.canEdit, urls: {
    original: base + 'original', display: base + 'display', thumb: base + 'thumb',
    annotated: row.annotatedFileId ? base + 'annotated?v=' + row.annotatedFileId.slice(0, 8) : null,
  } };
}

export function planPhotosRouter(db: Db) {
  const r = Router();
  r.use('/plans/:id/photos', requireModule('layout', 'view'));
  // @mcp layout_device_photos
  r.get('/plans/:id/photos', async (req, res) => {
    const p = currentPrincipal(req);
    assertView(p);
    const plan = await livePlan(db, uuidParam.parse(req.params.id));
    // Draft links also preview before autosave, including undo and redo.
    const ids = selection.parse(req.query.ids ? String(req.query.ids).split(',') : []);
    const rows = await resolve(db, p, plan, ids);
    res.set('Cache-Control', 'private, no-store').json({
      jobId: plan.coreProjectId, issued: plan.issued, photos: rows.map(row => planView(p, plan, row)),
    });
  });
  // @mcp layout_device_photos
  r.get('/plans/:id/photos/:photoId/:variant', async (req, res) => {
    const p = currentPrincipal(req);
    assertView(p);
    const plan = await livePlan(db, uuidParam.parse(req.params.id));
    const [row] = await resolve(db, p, plan, [uuidParam.parse(req.params.photoId)]);
    if (!row) throw notFound();
    const variant = z.enum(['annotated', 'original', 'thumb', 'display']).parse(req.params.variant);
    const id = variant === 'annotated' ? row.annotatedFileId : variant === 'original' || plan.issued
      ? row.originalFileId : (variant === 'thumb' && row.thumbFileId) || row.displayFileId || row.originalFileId;
    if (!id) throw notFound();
    const [file] = await db.select().from(files).where(and(eq(files.id, id), eq(files.module, 'photos'),
      eq(files.entity, 'photo'), eq(files.entityId, row.id)));
    if (!file || !/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.contentType)) throw notFound();
    const bytes = await getStorage().get(file.storageKey);
    if (!bytes) throw notFound();
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Type': file.contentType }).send(bytes);
  });
  return r;
}

registerTool({
  name: 'layout_device_photos', module: 'layout', access: 'read', permitted: canSeePhotos, strictInput: true,
  description: 'Read one device’s job photo links and authenticated preview paths. Issued plans use frozen renders. Missing media is unavailable. Requires Photos and CRM read.',
  input: { planId: uuidParam, deviceId: marker },
  async handler({ planId, deviceId }, { db, principal }) {
    const plan = await livePlan(db, planId);
    const device = plan.doc.devices.find(d => d.id === deviceId);
    if (!device) throw notFound();
    const ids = device.photoIds ?? [];
    const rows = await resolve(db, principal, plan, ids);
    return { planId, deviceId, version: plan.version, jobId: plan.coreProjectId, issued: plan.issued, photos: ids.map(id => {
      const row = rows.find(r => r.id === id);
      if (!row) return { id, unavailable: true };
      const { urls, hasMarkup } = planView(principal, plan, row);
      return { id, hasMarkup, preview: urls.annotated ?? urls.display, original: urls.original };
    }) };
  },
});

registerTool({
  name: 'layout_set_device_photos', module: 'layout', access: 'write', permitted: canSeePhotos, strictInput: true,
  description: 'Replace one editable marker’s links with the complete ordered list of up to 12 existing photos from the same job. Read layout_device_photos first. [] unlinks all. Never deletes a photo or edits its markup. Verify by reading again.',
  input: { planId: uuidParam, deviceId: marker, expectedVersion: z.number().int().positive(), expectedCoreProjectId: uuidParam, photoIds: selection },
  async handler({ planId, deviceId, expectedVersion, expectedCoreProjectId, photoIds }, { db, principal }) {
    const plan = await livePlan(db, planId);
    if (plan.version !== expectedVersion || plan.coreProjectId !== expectedCoreProjectId || plan.issued)
      throw conflict('Check the current plan version, issue status and job.', 'stale');
    const doc = parsePlanDoc(plan.doc);
    if (!isDeepStrictEqual(doc, plan.doc)) throw conflict('Review this drawing in the editor before editing it.');
    const device = doc.devices.find(d => d.id === deviceId);
    if (!device) throw notFound();
    if (photoIds.length) device.photoIds = photoIds;
    else delete device.photoIds;
    const saved = await savePlan(db, principal, planId, expectedVersion, doc);
    return { planId, deviceId, photoIds, version: saved.version };
  },
});
