import type { Request } from 'express';
import { and, desc, eq, ilike, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { PlanDoc } from '@shared/layout/types';
import { atLeast } from '@shared/modules';
import { customers, projects, users } from '@shared/schema';
import { mediaBoxes as boxes, mediaBoxVersions as snapshots } from '@shared/schema/rackbuilder';
import { assessMediaBox, mediaBoxDocSchema, type MediaBoxDoc } from '@shared/media-box';
import type { MediaBoxHistory, MediaBoxSummary, MediaBoxView } from '@shared/media-box-api';
import { currentPrincipal, hasScope } from '../../access/middleware';
import type { Principal } from '../../access/permissions';
import type { Db } from '../../db';
import { projectSearch, projectSiteAddress } from '../../crm/project-search';
import { audit } from '../../core/audit';
import { badRequest, conflict, forbidden, notFound } from '../../lib/http';
import { assignedUnits, validateBoxAssignments, validateIssuedUnits } from './media-box-library';

// Revisions are immutable. A floor plan explicitly pins the version it depicts,
// so future saves, changes of lock state and restores cannot change an issued drawing.
export async function validateMediaBoxes(db: Db, jobId: string | null, doc: PlanDoc, p: Principal, previous?: PlanDoc, issuing = false) {
  const refs = doc.devices.filter(d => d.mediaBoxId || d.mediaBoxVersion != null);
  if (!refs.length) return;
  if (refs.some(d => d.type !== 'media_box' || !d.mediaBoxId || !Number.isInteger(d.mediaBoxVersion)))
    throw badRequest('Link a media box and its saved version to a media box marker.');
  const old = new Map(previous?.devices.map(d => [d.id, d]));
  const added = refs.some(d => d.mediaBoxId !== old.get(d.id)?.mediaBoxId || d.mediaBoxVersion !== old.get(d.id)?.mediaBoxVersion);
  if ((added || issuing) && (p.via === 'device' || !atLeast(p.access.rackbuilder ?? 'none', 'view') || !hasScope(p, 'rackbuilder', 'view')))
    throw forbidden('Open Rack Builder with view access to link a media box.');
  if (!jobId) throw badRequest('This floor plan needs a job before linking a media box.');
  const linked = await db.select({ id: boxes.id, version: boxes.version }).from(boxes)
    .where(and(eq(boxes.jobId, jobId), inArray(boxes.id, [...new Set(refs.map(d => d.mediaBoxId!))])));
  const latest = new Map(linked.map(row => [row.id, row.version]));
  // Versions are contiguous from 1, written in the same transaction as the head.
  if (refs.some(d => d.mediaBoxVersion! < 1 || d.mediaBoxVersion! > (latest.get(d.mediaBoxId!) ?? 0)))
    throw badRequest('Choose an existing media box version from this job.');
  if (!issuing) return;

  // Inspect the pinned drawings, even if a newer draft has changed assignments.
  // Multiple references to one snapshot are a single physical enclosure.
  const versions = new Map<string, { id: string; version: number; markers: Set<string> }>();
  for (const marker of refs) {
    const id = marker.mediaBoxId!, version = marker.mediaBoxVersion!;
    const key = id + ':' + version;
    const entry = versions.get(key) ?? { id, version, markers: new Set<string>() };
    entry.markers.add(marker.id);
    versions.set(key, entry);
  }
  const keys = [...versions.values()].map(v => sql`(${v.id}::uuid, ${v.version}::integer)`);
  const pinned = await db.select({ id: snapshots.boxId, version: snapshots.version, doc: snapshots.doc }).from(snapshots)
    .where(sql`(${snapshots.boxId}, ${snapshots.version}) in (${sql.join(keys, sql`, `)})`);
  if (pinned.length !== versions.size) throw conflict('Check the selected media box versions before issue.');
  const planUnits = new Map(doc.devices.flatMap(d => (d.equipment ?? []).map(link => [JSON.stringify([link.itemId, link.unit]), d.id] as const)));
  const claimed = new Map<string, { line: string; unit: number }>();
  for (const snap of pinned) {
    const pins = versions.get(snap.id + ':' + snap.version)!.markers;
    for (const [key, unit] of assignedUnits(snap.doc)) {
      if (claimed.has(key)) throw conflict('Two pinned media boxes claim the same project unit. Review the linked versions.');
      const marker = planUnits.get(key);
      if (marker && !pins.has(marker)) throw conflict('A unit inside a media box is assigned to another marker on this plan.');
      claimed.set(key, unit);
    }
  }
  await validateIssuedUnits(db, p, jobId, [...claimed.values()]);
}

const locker = alias(users, 'locker');
const summaryFields = {
  id: boxes.id, jobId: boxes.jobId, version: boxes.version, name: snapshots.name,
  boxModel: sql<string>`coalesce(nullif(${snapshots.doc}->'box'->>'model',''), ${snapshots.doc}->'box'->>'name')`,
  itemCount: sql<number>`jsonb_array_length(${snapshots.doc}->'items')`,
  updatedBy: users.name, updatedAt: boxes.updatedAt, lockedBy: locker.name,
  job: { id: projects.id, name: projects.name, number: projects.number, status: projects.status,
    customerId: projects.customerId, customerName: customers.displayName, address: projectSiteAddress },
};
const joinCurrent = and(eq(snapshots.boxId, boxes.id), eq(snapshots.version, boxes.version));
function summaries(db: Db) {
  return db.select(summaryFields).from(boxes).innerJoin(snapshots, joinCurrent)
    .innerJoin(projects, eq(projects.id, boxes.jobId)).leftJoin(customers, eq(customers.id, projects.customerId))
    .innerJoin(users, eq(users.id, snapshots.createdBy)).leftJoin(locker, eq(locker.id, boxes.lockedBy));
}
function asSummary(row: Awaited<ReturnType<typeof summaries>>[number]): MediaBoxSummary {
  return { ...row, locked: row.lockedBy !== null, updatedAt: row.updatedAt.toISOString() };
}
export async function listMediaBoxes(db: Db, jobId?: string, q?: string) {
  const rows = await summaries(db).where(and(jobId ? eq(boxes.jobId, jobId) : undefined,
    q ? or(ilike(snapshots.name, '%' + q + '%'), projectSearch(q).match) : undefined))
    .orderBy(desc(boxes.updatedAt), boxes.id);
  return rows.map(asSummary);
}
async function versionOf(db: Db, id: string, version: number) {
  const [row] = await db.select({ doc: snapshots.doc, name: snapshots.name, version: snapshots.version,
    createdAt: snapshots.createdAt, createdBy: users.name, action: snapshots.action })
    .from(snapshots).innerJoin(users, eq(users.id, snapshots.createdBy))
    .where(and(eq(snapshots.boxId, id), eq(snapshots.version, version)));
  if (!row) throw notFound('Media box version not found.');
  return row;
}
export async function getMediaBox(db: Db, id: string, version?: number): Promise<MediaBoxView> {
  const [row] = await summaries(db).where(eq(boxes.id, id));
  if (!row) throw notFound('Media box not found.');
  if (version && version > row.version) throw notFound('Media box version not found.');
  const snap = await versionOf(db, id, version ?? row.version);
  return { ...asSummary(row), name: snap.name, doc: snap.doc, viewingVersion: snap.version,
    viewingLockedBy: snap.action === 'lock' ? snap.createdBy : null,
    viewingCreatedBy: snap.createdBy, viewingCreatedAt: snap.createdAt.toISOString(),
    boxModel: snap.doc.box.model || snap.doc.box.name, itemCount: snap.doc.items.length };
}
export async function mediaBoxHistory(db: Db, id: string): Promise<MediaBoxHistory[]> {
  const rows = await db.select({ version: snapshots.version, action: snapshots.action, createdAt: snapshots.createdAt, createdBy: users.name })
    .from(snapshots).innerJoin(users, eq(users.id, snapshots.createdBy))
    .where(eq(snapshots.boxId, id)).orderBy(desc(snapshots.version));
  if (!rows.length) throw notFound('Media box not found.');
  return rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString(), lockedBy: row.action === 'lock' ? row.createdBy : null }));
}

const name = z.string().trim().min(1).max(120);
export const version = z.number().int().positive().max(2147483647);
export const newBox = z.strictObject({ jobId: z.string().uuid(), name, doc: mediaBoxDocSchema });
export const saveBox = z.strictObject({ expectedVersion: version, name, doc: mediaBoxDocSchema });
export const restoreBox = z.strictObject({ expectedVersion: version, version });
export const copyBox = z.strictObject({ expectedVersion: version, version: version.optional(), name: name.optional() });
export const changeLock = z.strictObject({ expectedVersion: version });
type Change =
  | { action: 'create'; input: z.infer<typeof newBox> }
  | { action: 'save'; id: string; input: z.infer<typeof saveBox> }
  | { action: 'restore'; id: string; input: z.infer<typeof restoreBox> }
  | { action: 'duplicate'; id: string; input: z.infer<typeof copyBox> }
  | { action: 'lock' | 'unlock'; id: string; input: z.infer<typeof changeLock> };

function independentCopy(original: MediaBoxDoc) {
  const doc = structuredClone(original);
  if (doc.box.projectItemId || doc.box.sourceKey) doc.box.id = doc.box.catalogId ?? 'custom';
  for (const part of [doc.box, ...doc.items]) {
    if (part.projectItemId || part.sourceKey) delete part.location;
    delete part.projectItemId;
    delete part.sourceKey;
    delete part.unit;
  }
  for (const connection of doc.connections) {
    delete connection.tested;
    // Test and installation notes share one field and refer to the original physical run.
    delete connection.notes;
  }
  delete doc.finished;
  return doc;
}

async function checkLock(tx: Db, jobId: string, id: string, doc: MediaBoxDoc) {
  const check = assessMediaBox(doc);
  if (check.status !== 'fits' || !doc.items.length) {
    const first = check.issues.find(i => i.status !== 'warning')?.message;
    throw conflict(first ?? 'Place equipment and check the measurements before locking for install.');
  }
  const units = assignedUnits(doc);
  if (!units.size) return;
  // Two editors locking two different enclosures on one job must not both
  // reserve the same physical unit. This never writes to Projects or Inventory.
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, jobId)).for('update');
  const siblings = await tx.select({ name: snapshots.name, doc: snapshots.doc }).from(boxes).innerJoin(snapshots, joinCurrent)
    .where(and(eq(boxes.jobId, jobId), ne(boxes.id, id), isNotNull(boxes.lockedBy)));
  for (const other of siblings) {
    if ([...assignedUnits(other.doc).keys()].some(key => units.has(key)))
      throw conflict('A project unit is already locked in ' + other.name + '. Select a different unit.');
  }
}

export async function changeMediaBox(db: Db, req: Request, change: Change): Promise<MediaBoxView> {
  const p = currentPrincipal(req);
  const level = change.action === 'unlock' ? 'manage' : 'edit';
  if (p.via === 'device' || !atLeast(p.access.rackbuilder ?? 'none', level) || !hasScope(p, 'rackbuilder', level)) throw forbidden();
  return db.transaction(async tx => {
    let jobId: string;
    let doc: MediaBoxDoc;
    let title: string;
    let previous: MediaBoxDoc | undefined;
    if (change.action === 'create') {
      jobId = change.input.jobId;
      const [job] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, jobId));
      if (!job) throw notFound('Job not found.');
      doc = change.input.doc;
      title = change.input.name;
    } else {
      const [row] = await tx.select().from(boxes).where(eq(boxes.id, change.id)).for('update');
      if (!row) throw notFound('Media box not found.');
      if (row.version !== change.input.expectedVersion) throw conflict('This media box has changed. Reload the current version first.', 'stale');
      if (change.action === 'unlock' && !row.lockedBy) throw conflict('This media box is already unlocked.');
      if (row.lockedBy && change.action !== 'unlock' && change.action !== 'duplicate')
        throw conflict('This media box is locked for install.');
      jobId = row.jobId;
      previous = (await versionOf(tx, row.id, row.version)).doc;
      if (change.action === 'save') {
        doc = change.input.doc;
        title = change.input.name;
      } else {
        const target = 'version' in change.input ? change.input.version : undefined;
        const source = await versionOf(tx, row.id, target ?? row.version);
        doc = change.action === 'duplicate' ? independentCopy(source.doc) : source.doc;
        title = change.action === 'duplicate' ? change.input.name ?? source.name.slice(0, 113) + ' (copy)' : source.name;
        if (change.action === 'duplicate') previous = undefined;
      }
    }
    if (change.action !== 'unlock') await validateBoxAssignments(tx, p, jobId, doc, previous);
    if (change.action === 'lock') await checkLock(tx, jobId, change.id, doc);
    const [next] = change.action === 'create' || change.action === 'duplicate'
      ? await tx.insert(boxes).values({ jobId }).returning()
      : await tx.update(boxes).set({ version: change.input.expectedVersion + 1, updatedAt: new Date(),
        lockedBy: change.action === 'lock' ? p.userId : null }).where(eq(boxes.id, change.id)).returning();
    if (!next) throw conflict('The media box could not be saved.');
    await tx.insert(snapshots).values({ boxId: next.id, version: next.version, doc, name: title, action: change.action, createdBy: p.userId });
    await audit(tx, req, { module: 'rackbuilder', action: 'media_box.' + change.action, entity: 'media_box', entityId: next.id,
      before: change.action !== 'create' ? { boxId: change.id, version: change.input.expectedVersion } : undefined,
      after: { jobId, version: next.version, itemCount: doc.items.length, connectionCount: doc.connections.length,
        sourceVersion: 'version' in change.input ? change.input.version : undefined } });
    return getMediaBox(tx, next.id);
  });
}
