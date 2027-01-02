import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Router } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { auditLog } from '@shared/schema';
import { atLeast } from '@shared/modules';
import { items, projects } from '@shared/schema/projects';
import { layoutPlans, type LayoutPlan } from '@shared/schema/layout';
import { DEVICE_MAP } from '@shared/layout/devices';
import type { PlanDoc } from '@shared/layout/types';
import { equipmentWarning, type EquipmentLine, type EquipmentLocation } from '@shared/layout/equipment';
import { currentPrincipal, hasScope, requireModule } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { badRequest, conflict, forbidden, notFound, uuidParam } from '../lib/http';
import type { Db } from '../db';
import { livePlan } from './service';

export function canSeeEquipment(p: Principal) {
  return p.via !== 'device' && atLeast(p.access.projects ?? 'none', 'view') && hasScope(p, 'projects', 'view');
}

function assignments(doc: PlanDoc) {
  return doc.devices.flatMap(d => (d.equipment ?? []).map(link => ({ deviceId: d.id, ...link })));
}

// No D-Tools number, name, catalog or rack matches. A unit belongs to an explicit live list.
async function linesFor(db: Db, jobId: string, itemId?: string, lock = false): Promise<EquipmentLine[]> {
  const query = db.select({
    itemId: items.id, projectId: projects.id, project: projects.name, location: items.location, system: items.system,
    name: items.itemName, brand: items.brand, model: items.modelPartSku, quantity: items.qtyRequired, kind: items.itemType,
  }).from(items).innerJoin(projects, eq(items.projectId, projects.id)).where(and(
    eq(projects.coreProjectId, jobId), isNull(projects.historyOfId),
    sql`lower(coalesce(${projects.status}, '')) <> 'archived'`, itemId ? eq(items.id, itemId) : undefined,
  )).orderBy(items.location, items.itemName, items.id);
  const rows = await (lock ? query.for('share') : query);
  return rows.filter(r => !/^(labor|service|programming|fee|shipping|tax)$/i.test(r.kind?.trim() ?? '') &&
    !/^extra parts (?:&|and) materials$/i.test(r.name?.trim() ?? '')).map(({ kind, ...r }) => ({
    ...r, quantity: Math.max(0, r.quantity ?? 0), name: r.name || r.model || 'Equipment', reserved: [],
    revision: createHash('sha256').update(JSON.stringify([jobId, r.projectId, r.itemId, r.brand, r.name, r.model, r.location, r.system])).digest('hex').slice(0, 32),
  }));
}

function currentPlans(db: Db, jobId: string) {
  return db.select({ id: layoutPlans.id, name: layoutPlans.name, version: layoutPlans.version, doc: layoutPlans.doc,
    seriesId: layoutPlans.seriesId }).from(layoutPlans).where(and(eq(layoutPlans.coreProjectId, jobId),
    eq(layoutPlans.status, 'current'), isNull(layoutPlans.deletedAt)));
}

export async function equipmentForPlan(db: Db, plan: LayoutPlan, lock = false) {
  const lines = await linesFor(db, plan.coreProjectId, undefined, lock);
  const index = new Map(lines.map(line => [line.itemId, line]));
  for (const other of await currentPlans(db, plan.coreProjectId)) {
    if ((other.seriesId ?? other.id) === (plan.seriesId ?? plan.id)) continue;
    for (const link of assignments(other.doc)) index.get(link.itemId)?.reserved.push(link.unit);
  }
  return lines;
}

export async function validatePlanEquipment(db: Db, p: Principal, plan: LayoutPlan, doc: PlanDoc, issuing: boolean): Promise<void> {
  const before = assignments(plan.doc);
  const after = assignments(doc);
  if (!before.length && !after.length) return;
  if (!canSeeEquipment(p) && (issuing || !isDeepStrictEqual(before, after))) throw forbidden('Projects access is required to change equipment links.');
  const taken = new Set<string>();
  for (const device of doc.devices) {
    const primary = new Set<string>();
    for (const link of device.equipment ?? []) {
      const gang = link.gangId ?? '';
      if (gang && !device.plate?.gangs.some(g => g.id === gang)) throw badRequest('Choose a gang on this plate.');
      const key = JSON.stringify([link.itemId, link.unit]);
      if (taken.has(key)) throw badRequest('This unit is already assigned on this plan.');
      taken.add(key);
      if (link.role !== 'primary') continue;
      if (primary.has(gang)) throw badRequest('Choose only one primary unit per marker or gang.');
      primary.add(gang);
    }
  }
  // Stale references can be inspected or removed without preventing unrelated drawing edits.
  const existing = new Map(before.map(link => [JSON.stringify([link.itemId, link.unit]), link]));
  const changed = issuing ? after : after.filter(link => !isDeepStrictEqual(link, existing.get(JSON.stringify([link.itemId, link.unit]))));
  if (!isDeepStrictEqual(before, after)) {
    await db.insert(auditLog).values({
      actorUserId: p.userId, actorKind: p.via === 'token' ? 'bot' : 'user', actorLabel: p.name,
      module: 'layout', action: 'layout.equipment_changed', entity: 'layout_plan', entityId: plan.id,
      before: { count: before.length, version: plan.version }, after: { count: after.length, jobId: plan.coreProjectId },
    });
  }
  if (!changed.length) return;
  // Serialize two different plans claiming the same unit. Called inside the plan write transaction.
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'layout-equipment:' + plan.coreProjectId}, 0))`);
  const lines = new Map((await equipmentForPlan(db, plan, true)).map(l => [l.itemId, l]));
  for (const link of changed) {
    const warning = equipmentWarning(lines.get(link.itemId), link);
    if (warning) throw conflict(warning, 'equipment_changed');
  }
}

export async function equipmentLocations(db: Db, itemId: string): Promise<EquipmentLocation[]> {
  const [row] = await db.select({ jobId: projects.coreProjectId }).from(items).innerJoin(projects, eq(items.projectId, projects.id))
    .where(and(eq(items.id, itemId), isNull(projects.historyOfId)));
  if (!row?.jobId) return [];
  const [line] = await linesFor(db, row.jobId, itemId);
  if (!line) return [];
  const result: EquipmentLocation[] = [];
  for (const plan of await currentPlans(db, row.jobId)) {
    for (const d of plan.doc.devices) for (const link of d.equipment ?? []) {
      if (link.itemId !== itemId) continue;
      const gang = link.gangId ? d.plate?.gangs.findIndex(g => g.id === link.gangId) : undefined;
      result.push({ planId: plan.id, version: plan.version, name: plan.name, deviceId: d.id,
        label: d.label || DEVICE_MAP[d.type]?.name || 'Device', floor: plan.doc.floors.find(f => f.id === d.floorId)?.name ?? '',
        unit: link.unit, gang: gang === undefined || gang < 0 ? undefined : gang + 1, warning: equipmentWarning(line, link) });
    }
  }
  return result.sort((a, b) => a.unit - b.unit);
}

export function equipmentRouter(db: Db) {
  const r = Router();
  r.use('/equipment', requireModule('layout'), requireModule('projects'), (req, _res, next) => {
    if (!canSeeEquipment(currentPrincipal(req))) throw forbidden();
    next();
  });
  // @mcp layout_project_equipment
  r.get('/equipment/plans/:id', async (req, res) => {
    const id = uuidParam.safeParse(req.params.id);
    if (!id.success) throw notFound();
    res.json(await equipmentForPlan(db, await livePlan(db, id.data)));
  });
  // @mcp layout_equipment_locations
  r.get('/equipment/items/:id', async (req, res) => {
    res.json(await equipmentLocations(db, req.params.id));
  });
  return r;
}
