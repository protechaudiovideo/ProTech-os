import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { isUsable, type Courier, type WarehouseBoard, type WarehouseTask } from '@shared/fulfillment';
import { custodyEvents, type Lot } from '@shared/schema/fulfillment';
import { projects } from '@shared/schema/projects';
import type { Principal } from '../access/permissions';
import { hasScope } from '../access/middleware';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { notFound } from '../lib/http';
import { getBusinessRules } from '../rules/store';
import { loadJobs, type JobContext } from './context';
import {
  availableFor,
  connected,
  getContext,
  loadMaterials,
  matchedStock,
  matchesStock,
  materialBasis,
  norm,
  roomRecords,
  roomTiming,
  roomSchedule,
  suppliers,
  type Room,
  type Visits,
  type Review,
  type Material,
} from './fulfillment-data';
import { isAllowance } from './shortage';

function projectLabel(job: JobContext) {
  const client = job.clientName;
  return client && norm(client) !== norm(job.name) ? client + ' · ' + job.name : job.name;
}

interface Counts {
  required: number;
  reserved: number;
  received: number;
  usable: number;
  staged: number;
  loaded: number;
  installed: number;
  damaged: number;
  pendingTest: number;
  benchPassed: number;
  eta: string | null;
  courier: Courier | null;
  supplierStatus: string | null;
  hold: string | null;
}
export interface Evidence extends Counts {
  inTransit: number;
  rooms: Array<
    Counts & {
      room: string;
      phase: string;
      visitId: string | null;
      installVersion: string | null;
      unitVersion: string | null;
    }
  >;
}
const sum = (lots: Lot[], when: (l: Lot) => boolean) => lots.filter(when).reduce((n, l) => n + l.quantity, 0);
function counts(lots: Lot[], test: (l: Lot) => boolean) {
  return {
    reserved: sum(lots, (l) => l.state === 'reserved'),
    received: sum(lots, (l) => isUsable(l.state) || l.state === 'received' || l.state === 'damaged'),
    usable: sum(lots, (l) => isUsable(l.state) && !test(l)),
    staged: sum(lots, (l) => ['staged', 'loaded', 'installed'].includes(l.state) && !test(l)),
    loaded: sum(lots, (l) => ['loaded', 'installed'].includes(l.state) && !test(l)),
    installed: sum(lots, (l) => l.state === 'installed' && !test(l)),
    damaged: sum(lots, (l) => l.state === 'damaged'),
    pendingTest: sum(lots, (l) => isUsable(l.state) && test(l)),
    benchPassed: sum(lots, (l) => isUsable(l.state) && l.benchPassed === true),
  };
}
const waitingTest = (r: Room, l: Lot) => l.benchPassed === false || (r.benchRequired && !l.benchPassed);

// A bin or van transfer preserves the tested configuration. A replacement
// or a changed bench result requires the assembled rack to be checked again.
function unitVersion(r: Room, installedOnly: boolean) {
  const lots = r.lots
    .filter((l) => (installedOnly ? l.state === 'installed' : isUsable(l.state)))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (!lots.length) return null;
  return sha256(JSON.stringify([r.basis, lots.map((l) => [l.id, l.serial, l.quantity, l.benchPassed])]));
}
function roomHold(m: Material, r: Room, review: Review, visits: Visits) {
  const basis = materialBasis(m, review);
  if (basis.hold) return basis.hold;
  if (m.projectId !== r.projectId || r.basis !== basis.fingerprint)
    return 'The equipment or plan changed. Recheck this room.';
  if (roomSchedule(r, visits).missing) return 'Confirm the current visit for this room.';
  if (r.lots.some((l) => isUsable(l.state) && waitingTest(r, l))) return 'Finish the bench test for these units.';
  return null;
}

/** Operational facts only. A purchase receipt proves a delivery, never condition,
 * a passed bench test, a bin transfer or a completed installation. */
export async function fulfillmentEvidence(db: Db, itemIds: string[]): Promise<Map<string, Evidence>> {
  const out = new Map<string, Evidence>();
  if (!itemIds.length) return out;
  const [rooms, orders] = await Promise.all([roomRecords(db, itemIds), suppliers(db, itemIds)]);
  const tracked = [...new Set([...rooms.map((r) => r.itemId), ...orders.map((o) => o.itemId)])];
  const materials = await loadMaterials(db, { itemIds: tracked });
  const contexts = new Map<string, Awaited<ReturnType<typeof getContext>>>();
  for (const m of materials) {
    const groups = rooms.filter((r) => r.itemId === m.itemId && r.projectId === m.projectId);
    const lines = orders.filter((o) => o.itemId === m.itemId);
    if (groups.length && m.jobId && !contexts.has(m.jobId)) contexts.set(m.jobId, await getContext(db, m.jobId));
    const { review, visits } = contexts.get(m.jobId ?? '') ?? { review: null, visits: [] };
    const status = lines[0]?.status ?? (m.status || null);
    const eta =
      lines
        .map((l) => l.eta?.slice(0, 10))
        .filter((d): d is string => !!d)
        .sort()
        .at(-1) ?? m.eta;
    const details = groups.map((r) => ({
      required: r.quantity,
      room: r.room,
      phase: r.phase,
      visitId: r.visitId,
      installVersion: unitVersion(r, true),
      unitVersion: unitVersion(r, false),
      ...counts(r.lots, (l) => waitingTest(r, l)),
      eta: r.courier?.eta ?? r.eta ?? eta,
      courier: r.courier,
      supplierStatus: status,
      hold: roomHold(m, r, review, visits),
    }));
    const totals = counts(
      groups.flatMap((r) => r.lots),
      (l) => waitingTest(groups.find((r) => r.id === l.requirementId)!, l),
    );
    const unchecked = lines.reduce((n, l) => n + Math.max(0, l.received - l.checked), 0);
    const pickups = sum(
      groups.flatMap((r) => r.lots),
      (l) => l.state === 'picked_up',
    );
    const inTransit = lines.length
      ? pickups + lines.reduce((n, l) => n + Math.max(0, l.placed - Math.max(l.received, l.checked)), 0)
      : Math.max(pickups, m.ordered - totals.received);
    const hold =
      details.find((r) => r.hold)?.hold ??
      (groups.length && groups.reduce((n, r) => n + r.quantity, 0) !== m.quantity
        ? 'Assign the full quantity to rooms.'
        : null);
    out.set(m.itemId, {
      ...totals,
      received: totals.received + unchecked,
      inTransit,
      required: m.quantity,
      courier: details.find((r) => r.courier)?.courier ?? null,
      eta:
        details
          .map((r) => r.eta)
          .filter((x): x is string => !!x)
          .sort()
          .at(-1) ?? eta,
      supplierStatus: status,
      hold,
      rooms: details,
    });
  }
  return out;
}

export async function fulfillmentDeposit(db: Db, jobId: string): Promise<boolean | null> {
  const lists = await db.select({ id: projects.id }).from(projects).where(eq(projects.coreProjectId, jobId));
  const active = (
    await loadJobs(
      db,
      lists.map((l) => l.id),
    )
  ).filter((j) => j.open);
  return active.length ? active.every((j) => j.depositCleared) : null;
}
export const projectAccess = (p: Principal) =>
  p.via !== 'device' && atLeast(p.access.projects ?? 'none', 'view') && hasScope(p, 'projects', 'view');
export const warehouseEdit = (p: Principal) =>
  projectAccess(p) && atLeast(p.access.inventory ?? 'none', 'edit') && hasScope(p, 'inventory', 'edit');

export const attestInstallation = (p: Principal) =>
  p.via === 'session' && warehouseEdit(p) && atLeast(p.access.projects ?? 'none', 'edit');

function actionFor(room: Room) {
  const has = (status: Lot['state']) => room.lots.some((l) => l.state === status);
  if (has('damaged')) return 'Arrange return or replacement';
  if (has('picked_up')) return 'Check pickup into warehouse or site';
  if (has('received')) return 'Inspect delivery';
  if (has('reserved')) return 'Pull reserved stock';
  if (room.lots.some((l) => isUsable(l.state) && waitingTest(room, l))) return 'Complete bench test';
  if (has('usable')) return 'Label and stage bin';
  if (has('staged')) return 'Check out to van';
  if (room.remaining) return room.courier ? 'Confirm site delivery' : 'Check missing units';
  if (room.lots.some((l) => l.creditPending)) return 'Follow up on vendor credit';
  if (room.lots.some((l) => ['installed', 'returned', 'restocked'].includes(l.state) && !l.cleanupDone))
    return 'Confirm cleanup';
  return null;
}
export async function warehouseToday(db: Db): Promise<WarehouseTask[]> {
  if (!(await connected(db))) return [];
  const ids = (
    await db.execute<{ id: string }>(sql`
    select item_id as id from purchasing.room_requirements where archived_at is null
    union
    select l.project_item_id as id from purchasing.order_lines l
    join purchasing.orders o on o.id=l.order_id
    join projects.items i on i.id=l.project_item_id and i.project_id=o.project_id
    where o.status in ('placed','shipped','partial','received')
      and lower(coalesce(i.installed,''))<>'yes' and coalesce(l.placed_quantity,l.quantity)>0
      and lower(coalesce(i.last_updated_status_1,''))<>'returned'`)
  ).rows;
  if (!ids.length) return [];
  const itemIds = ids.map((r) => r.id);
  const [rooms, materials, rules, orders] = await Promise.all([
    roomRecords(db, itemIds),
    loadMaterials(db, { itemIds }),
    getBusinessRules(db),
    suppliers(db, itemIds),
  ]);
  const jobs = await loadJobs(db, [...new Set(materials.map((m) => m.projectId))]);
  const tasks: WarehouseTask[] = [];
  for (const job of jobs.filter((j) => j.open && j.accepted)) {
    const { visits, review } = await getContext(db, job.coreProjectId);
    for (const m of materials.filter(
      (m) => m.projectId === job.projectId && m.quantity > 0 && !isAllowance(m.item, rules),
    )) {
      const assigned = rooms
        .filter((r) => r.itemId === m.itemId && r.projectId === m.projectId)
        .reduce((n, r) => n + r.quantity, 0);
      const outstanding = orders.filter((o) => o.itemId === m.itemId && o.placed > o.checked);
      if (assigned >= m.quantity || (!outstanding.length && !assigned)) continue;
      const arrived = outstanding.some((o) => o.received > o.checked);
      tasks.push({
        projectId: job.projectId,
        jobId: job.coreProjectId,
        project: projectLabel(job),
        room: m.room ?? 'Assign room',
        item: m.item,
        itemId: m.itemId,
        action: arrived ? 'Assign received equipment to a room' : 'Assign remaining units to rooms',
        due:
          outstanding
            .map((o) => o.eta?.slice(0, 10))
            .filter((d): d is string => !!d)
            .sort()[0] ??
          m.eta ??
          job.installDate,
        href:
          '/inventory/staging?projectId=' +
          encodeURIComponent(job.projectId) +
          '&itemId=' +
          encodeURIComponent(m.itemId),
      });
    }
    for (const r of rooms.filter((r) => r.projectId === job.projectId)) {
      const m = materials.find((m) => m.itemId === r.itemId && m.projectId === r.projectId);
      if (!m) continue;
      const action = roomHold(m, r, review, visits) ?? actionFor(r);
      if (!action) continue;
      const window = roomTiming(r, visits, job.installDate, rules);
      tasks.push({
        projectId: r.projectId,
        jobId: job.coreProjectId,
        project: projectLabel(job),
        room: r.room,
        item: m.item,
        itemId: m.itemId,
        action,
        due: r.remaining ? (r.courier?.eta ?? r.eta ?? window.orderBy) : window.installDate,
        href:
          '/inventory/staging?projectId=' + encodeURIComponent(r.projectId) + '&itemId=' + encodeURIComponent(m.itemId),
      });
    }
  }
  return tasks.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.project.localeCompare(b.project));
}

export async function warehouseBoard(db: Db, p: Principal, projectId?: string): Promise<WarehouseBoard> {
  const board: WarehouseBoard = {
    projects: [],
    tasks: [],
    visits: [],
    items: [],
    project: null,
    projectId: null,
    canEdit: warehouseEdit(p),
    canInstall: attestInstallation(p),
    canCredit: p.via === 'session' && p.isAdmin,
    connected: projectAccess(p) && (await connected(db)),
  };
  if (!board.connected) return board;
  const jobs = await loadJobs(db, undefined, { includeHeld: true });
  const labels = jobs.map(projectLabel);
  board.projects = jobs.map((j, i) => {
    const name = labels[i]!;
    const suffix = labels.indexOf(name) !== labels.lastIndexOf(name) ? ' · ' + j.projectId.slice(-8) : '';
    return { projectId: j.projectId, name: name + suffix, date: j.installDate };
  });
  if (!projectId) {
    board.tasks = await warehouseToday(db);
    return board;
  }
  const job = jobs.find((j) => j.projectId === projectId);
  if (!job) throw notFound('Choose an active, accepted materials list.');
  board.projectId = projectId;
  board.project = board.projects.find((p) => p.projectId === projectId)!.name;
  const rules = await getBusinessRules(db);
  const materials = (await loadMaterials(db, { projectId })).filter(
    (m) => m.quantity > 0 && !isAllowance(m.item, rules) && !m.item.startsWith('[Add ') && m.status !== 'returned',
  );
  const ids = materials.map((m) => m.itemId);
  const [{ visits, review }, rooms, stock, orders, events] = await Promise.all([
    getContext(db, job.coreProjectId),
    roomRecords(db, ids),
    matchedStock(
      db,
      materials.flatMap((m) => [m.item, m.model ?? '']),
    ),
    suppliers(db, ids),
    ids.length
      ? db
          .select({
            id: custodyEvents.id,
            itemId: custodyEvents.itemId,
            action: custodyEvents.action,
            actor: custodyEvents.actorName,
            createdAt: custodyEvents.createdAt,
            proof: custodyEvents.proof,
            room: sql<string>`${custodyEvents.snapshot}->'room'->>'room'`,
            quantity: sql<number>`coalesce(${custodyEvents.snapshot}->'unit'->>'quantity',${custodyEvents.snapshot}->'room'->>'quantity')::int`,
            holder: sql<string | null>`${custodyEvents.snapshot}->'unit'->>'holder'`,
          })
          .from(custodyEvents)
          .where(
            and(inArray(custodyEvents.itemId, ids), sql`${custodyEvents.snapshot}->'room'->>'projectId'=${projectId}`),
          )
          .orderBy(desc(custodyEvents.createdAt))
      : [],
  ]);
  board.visits = visits.filter((v) => !v.cancelled);
  for (const m of materials) {
    const assigned = rooms.filter((r) => r.itemId === m.itemId && r.projectId === m.projectId);
    const unassigned = m.quantity - assigned.reduce((n, r) => n + r.quantity, 0);
    const hold = materialBasis(m, review).hold;
    board.items.push({
      itemId: m.itemId,
      item: m.item,
      room: m.room,
      model: m.model,
      quantity: m.quantity,
      unassigned,
      hold:
        hold ??
        (!job.depositCleared ? 'Awaiting work release. Planning and physical receipts remain available.' : null),
      stock: stock
        .filter((s) => matchesStock(m, s))
        .map((s) => ({
          id: s.id,
          name: s.name,
          location: s.location,
          folder: s.folder,
          available: availableFor(s, m.itemId),
        })),
      rooms: assigned.map((r) => {
        const timing = roomTiming(r, visits, job.installDate, rules);
        const { basis, createdAt, updatedAt, archivedAt, projectId, ...safe } = r;
        return { ...safe, ...timing, hold: roomHold(m, r, review, visits) };
      }),
      orders: orders
        .filter((o) => o.itemId === m.itemId)
        .map((o) => ({
          id: o.id,
          number: o.number,
          pending: Math.max(0, o.placed - o.checked),
          received: Math.max(0, o.received - o.checked),
        })),
      history: events
        .filter((e) => e.itemId === m.itemId)
        .map((e) => ({
          id: e.id,
          action: e.action,
          actor: e.actor,
          at: e.createdAt.toISOString(),
          proof: e.proof,
          room: e.room,
          quantity: e.quantity,
          holder: e.holder,
        })),
    });
  }
  board.items.sort((a, b) => norm(a.room).localeCompare(norm(b.room)) || a.item.localeCompare(b.item));
  return board;
}
