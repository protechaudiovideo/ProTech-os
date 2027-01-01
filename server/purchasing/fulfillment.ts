import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { BusinessRules } from '@shared/business-rules';
import { isClientSupplied, isCoveredEquipmentStatus, isDeliveryStatus } from '@shared/projects/equipment-status';
import { atLeast } from '@shared/modules';
import { productCheckHold } from '@shared/product-checks';
import {
  isUsable,
  type Courier,
  type StockCheck,
  type WarehouseBoard,
  type WarehouseTask,
} from '@shared/fulfillment';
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
  accountedFor,
  availableFor,
  connected,
  credited,
  getContext,
  fullyInstalled,
  hasStockConflict,
  inventorySource,
  isOriginalStock,
  loadMaterials,
  matchedStock,
  matchesStock,
  materialBasis,
  norm,
  roomRecords,
  roomTiming,
  roomSchedule,
  stockDue,
  suppliers,
  type Room,
  type Visits,
  type Review,
  type Material,
  type Stock,
} from './fulfillment-data';
import { isAllowance } from './shortage';
import { purchaseOwner } from './owner';
import { checkFields, latestProductChecks, openProductChecks } from './product-check-data';
import { parseStep, routeKeywords, routeLine, type RoutableLine } from './vendors';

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
  /** A check alone supplies no physical count to supersede legacy quantities. */
  checkOnly?: boolean;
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
  return (await fulfillmentSnapshot(db, itemIds)).evidence;
}

// Keep planning windows, source quantities and physical counts on the same read.
export async function fulfillmentSnapshot(db: Db, itemIds: string[]) {
  const out = new Map<string, Evidence>();
  const contexts = new Map<string, Awaited<ReturnType<typeof getContext>>>();
  if (!itemIds.length) return { evidence: out, rooms: [], orders: [], contexts };
  const [rooms, orders] = await Promise.all([roomRecords(db, itemIds), suppliers(db, itemIds)]);
  // Visit writes share one transaction connection. Read current holds after the counts.
  const checks = await openProductChecks(db, itemIds);
  const tracked = [...new Set([...rooms.map((r) => r.itemId), ...orders.map((o) => o.itemId), ...checks.keys()])];
  const materials = await loadMaterials(db, { itemIds: tracked });
  for (const m of materials) {
    const groups = rooms.filter((r) => r.itemId === m.itemId && r.projectId === m.projectId);
    const lines = orders.filter((o) => o.itemId === m.itemId);
    const check = checks.has(m.itemId) ? productCheckHold : null;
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
      hold: check ?? roomHold(m, r, review, visits),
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
      ...(check && !groups.length && !lines.length ? { checkOnly: true } : {}),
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
      hold: check ?? hold,
      rooms: details,
    });
  }
  return { evidence: out, rooms, orders, contexts };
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

export const canVerifyProduct = (p: Principal) =>
  attestInstallation(p) && (p.isAdmin || p.roleKey === 'project_manager');

// Recheck the reserved shelf row itself. The hold already reduced free
// quantity, so a zero free count does not prevent pulling a verified unit.
function pullHold(m: Material, lot: Lot, stock: Stock[]) {
  if (lot.state === 'reserved' && fullyInstalled(m)) return 'Review the existing installation before pulling stock.';
  if (lot.state === 'reserved' && !inventorySource(m)) return 'Mark Inventory in Projects or release this reservation.';
  if (lot.state === 'reserved' && !stock.some((row) => row.id === lot.inventoryId && matchesStock(m, row)))
    return 'Stock details changed. Check the exact part and model or release this reservation.';
}

function actionFor(room: Room, m: Material, stock: Stock[], held: boolean) {
  const has = (status: Lot['state']) => room.lots.some((l) => l.state === status);
  if (has('damaged')) return 'Arrange return or replacement';
  if (has('picked_up')) return 'Check pickup into warehouse or site';
  if (!held) {
    if (has('received')) return 'Inspect delivery';
    if (has('reserved') && fullyInstalled(m)) return 'Review installed quantity and outstanding reservation';
    if (has('reserved')) return room.lots.some((lot) => pullHold(m, lot, stock))
      ? 'Check the reserved part or release the reservation' : 'Pull reserved stock';
    if (room.lots.some((l) => isUsable(l.state) && waitingTest(room, l))) return 'Complete bench test';
    if (has('usable')) return 'Label and stage bin';
    if (has('staged')) return 'Check out to van';
  }
  if (room.remaining && (room.courier || !held)) return room.courier ? 'Confirm site delivery' : 'Check missing units';
  if (room.lots.some((l) => l.creditPending)) return 'Follow up on vendor credit';
  if (room.lots.some((l) => ['installed', 'returned', 'restocked'].includes(l.state) && !l.cleanupDone))
    return 'Confirm cleanup';
  return null;
}
type StockCandidate = { counted: number; inventoryOnly: boolean; priority: number };

// A fully covered or ambiguous item can have no purchase request. Look at
// possible stock keys and the special routes that never allow a purchase.
// matchedStock() still controls eligibility, existing reservations and identity.
async function stockCandidates(db: Db, rules: BusinessRules, forStaging: boolean) {
  const words = rules.vendorRouting.routes
    .filter((route) => route.steps.some((step) => parseStep(step).inventoryOnly))
    .flatMap((route) => routeKeywords(route.items));
  const counts = new Map<string, StockCandidate>();
  const patterns = [...new Set(words)].map((word) => sql`${'%' + word.replace(/[\\\s]+/g, '%') + '%'}`);
  type Candidate = Required<RoutableLine> & {
    id: string;
    itemName: string;
    status: string | null;
    supplier: string | null;
    counted: number;
  };
  const { rows } = await db.execute<Candidate>(sql`
    with shelf as (
      select unnest(array[
        lower(trim(regexp_replace(s.name,'[[:space:]]+',' ','g'))),
        lower(trim(regexp_replace(s.barcode,'[[:space:]]+',' ','g')))
      ]) as key from inventory.items s where s.source_item_id is null and s.quantity>=0
    )
    select i.id, coalesce(nullif(btrim(i.item_name),''),i.model_part_sku,'Item') as "itemName",
      i.brand, i.category, i.vendor, i.system, i.model_part_sku as "partNumber",
      i.last_updated_status_1 as status, i.who_supplies_item as supplier,
      greatest(coalesce(i.qty_staged, case when lower(trim(i.in_bin_ready))='yes' then i.qty_required else 0 end),
        coalesce(i.qty_installed,0)) as counted
    from projects.items i join projects.projects p on p.id=i.project_id
    where lower(trim(coalesce(p.status,''))) not in ('archived','completed','complete')
      ${forStaging ? sql`and lower(trim(i.last_updated_status_1))='inventory'` : sql``}
      and i.qty_required > greatest(0, i.qty_ordered, i.qty_installed, i.qty_staged)
      and coalesce(i.qty_from_locker,0)=0 and lower(trim(coalesce(i.installed,''))) <> 'yes'
      and lower(trim(coalesce(i."group",''))) not in ('return','returns')
      and (
        lower(trim(regexp_replace(i.item_name,'[[:space:]]+',' ','g'))) in (select key from shelf where key<>'')
        or lower(trim(regexp_replace(i.model_part_sku,'[[:space:]]+',' ','g'))) in (select key from shelf where key<>'')
        or lower(concat_ws(' ', i.item_name,i.brand,i.category,i.vendor,i.system,i.model_part_sku))
          like any(array[${sql.join(patterns, sql`,`)}]::text[])
      )
      and not exists (select 1 from inventory.items s where s.source_item_id=i.id)
      and not exists (select 1 from inventory.project_inventory_deductions d
        where d.project_item_id=i.id and d.result='applied' and d.restored_at is null)
      and not exists (select 1 from purchasing.order_lines l join purchasing.orders o on o.id=l.order_id
        where l.project_item_id=i.id and o.project_id=p.id and o.status in ('claimed','placed','shipped','partial','received'))
    order by i.project_id, i."group" nulls last, i.item_name, i.id`);
  for (const line of rows) {
    const status = norm(line.status);
    if (
      line.itemName.startsWith('[Add ') ||
      isAllowance(line.itemName, rules) ||
      isClientSupplied(status, line.supplier) ||
      status === 'returned' ||
      isDeliveryStatus(status) ||
      (status !== 'inventory' && isCoveredEquipmentStatus(status))
    )
      continue;
    counts.set(line.id, { counted: line.counted, inventoryOnly: routeLine(line, rules).inventoryOnly, priority: counts.size });
  }
  return counts;
}

// Narrow each lookup to the matching keys before applying the exact stock
// policy. An item matching both name and barcode still counts only once.
function stockLookup(rows: Stock[]) {
  const index = new Map<string, Stock[]>();
  for (const row of rows) {
    for (const key of new Set([norm(row.name), norm(row.barcode)])) {
      if (!key) continue;
      const bucket = index.get(key) ?? [];
      bucket.push(row);
      index.set(key, bucket);
    }
  }
  return (m: Material) => [...new Set([...(index.get(norm(m.item)) ?? []), ...(index.get(norm(m.model)) ?? [])])];
}

// Spend one shelf balance by the actual date each line is needed. Keep the
// existing job and materials-list ordering as deterministic tie-breakers.
// Never turn a preview into a reservation, an order or a stock movement.
type StockPlan = { options: Stock[]; check?: StockCheck; countedElsewhere: number; available: number };
type StockDemand = { m: Material; candidate: StockCandidate; needed: number; due: string | null; jobOrder: number };
function stockPreview(demand: StockDemand[], lookup: ReturnType<typeof stockLookup>) {
  const remaining = new Map<string, number>();
  const plans = new Map<string, StockPlan>();
  demand.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') ||
    a.jobOrder - b.jobOrder || a.candidate.priority - b.candidate.priority);
  for (const { m, candidate, needed } of demand) {
    const source = lookup(m);
    let countedElsewhere = 0;
    const options = source.map((row) => {
      if (!remaining.has(row.id) || !matchesStock(m, row)) return row;
      const available = remaining.get(row.id)!;
      countedElsewhere += row.available - available;
      return { ...row, available };
    });
    const exact = options.filter((row) => matchesStock(m, row)).sort((a, b) => a.id.localeCompare(b.id));
    const available = exact.reduce((total, row) => total + availableFor(row, m.itemId), 0);
    let neededFromShelf = needed - exact.reduce((total, row) => total + credited(row, m.itemId), 0);
    for (const row of exact) {
      if (neededFromShelf <= 0) break;
      const take = Math.min(neededFromShelf, row.available);
      remaining.set(row.id, row.available - take);
      neededFromShelf -= take;
    }
    let status: StockCheck['status'] | undefined;
    if (available >= needed) status = 'available';
    else if (hasStockConflict(m, source)) status = 'conflict';
    // An ordinary partial shortage stays in Purchasing.
    else if (candidate.inventoryOnly) status = !exact.length ? 'no_match' : available ? 'partial' : 'unavailable';
    plans.set(m.itemId, { options, countedElsewhere, available, check: status && { needed, available, status } });
  }
  return plans;
}

function stockAction(check: StockCheck) {
  switch (check.status) {
    case 'no_match':
      return 'Check the exact part · No matching stock';
    case 'conflict':
      return 'Check the exact part · Stock details conflict';
    case 'unavailable':
      return 'Check stock · None available';
    case 'partial':
      return `Check stock · ${check.available} of ${check.needed} available`;
    case 'available':
      return `Reserve ${check.needed} from stock`;
  }
}

export async function warehouseToday(db: Db): Promise<WarehouseTask[]> {
  return (await connected(db)) ? warehouseTasks(db) : [];
}

// A filtered project view must see the same balance as Today and the full
// warehouse board. Load contexts once per contributing job in this request.
async function sharedStock(
  db: Db, rules: BusinessRules, directory?: JobContext[], extraIds?: string[], detail?: string,
) {
  // Purchasing can estimate an unmarked item's shortage. Only an explicit
  // Inventory selection may create a warehouse reservation task.
  const [candidates, checks] = await Promise.all([stockCandidates(db, rules, !!extraIds), openProductChecks(db)]);
  const held = new Set(checks.keys());
  const tasks = extraIds && !detail;
  const itemIds = [...new Set([...(extraIds ?? []), ...candidates.keys(), ...(tasks ? checks.keys() : [])])];
  const [rooms, materials] = await Promise.all([roomRecords(db, itemIds), loadMaterials(db, { itemIds })]);
  const byProject = new Map<string, Material[]>();
  for (const m of materials) {
    const group = byProject.get(m.projectId) ?? [];
    group.push(m);
    byProject.set(m.projectId, group);
  }
  const reserved = new Set(rooms.filter((r) => r.lots.some((l) => l.state === 'reserved')).map((r) => r.itemId));
  const [jobs, stock] = await Promise.all([
    directory ?? loadJobs(db, [...byProject.keys()]),
    matchedStock(
      db,
      materials.flatMap((m) => (m.projectId === detail || candidates.has(m.itemId) || reserved.has(m.itemId) ? [m.item, m.model ?? ''] : [])),
    ),
  ]);
  const lookup = stockLookup(stock);
  const demand: StockDemand[] = [];
  const contexts = new Map<string, Awaited<ReturnType<typeof getContext>>>();
  for (const [jobOrder, job] of jobs.entries()) {
    const lines = byProject.get(job.projectId);
    if (!lines || !job.open || !job.accepted) continue;
    const context = await getContext(db, job.coreProjectId);
    contexts.set(job.projectId, context);
    if (!job.active || !job.depositCleared) continue;
    const { visits, review } = context;
    for (const m of lines) {
      const candidate = candidates.get(m.itemId);
      if (!candidate || (extraIds && !inventorySource(m)) || held.has(m.itemId) || materialBasis(m, review).hold) continue;
      const assigned = rooms.filter((r) => r.projectId === m.projectId && r.itemId === m.itemId);
      if (assigned.some((r) => roomHold(m, r, review, visits))) continue;
      const needed = m.quantity - Math.max(candidate.counted, accountedFor(m, assigned));
      if (needed <= 0) continue;
      demand.push({ m, candidate, needed, jobOrder, due: stockDue(m, visits, job.installDate, assigned) });
    }
  }
  const plans = stockPreview(demand, lookup);
  return { plans, candidates, checks, held, rooms, byProject, jobs, contexts, lookup };
}

// Show the shared estimate in Purchasing without using a hypothetical
// allocation as evidence to increase an order or cancel an existing request.
export async function estimatedStock(db: Db, rules: BusinessRules, jobs?: JobContext[]) {
  const { plans } = await sharedStock(db, rules, jobs);
  return (itemId: string, freeStock: number) => Math.min(plans.get(itemId)?.available ?? freeStock, freeStock);
}

async function warehouseTasks(db: Db, directory?: JobContext[]): Promise<WarehouseTask[]> {
  const rules = await getBusinessRules(db);
  const ids = await db.execute<{ id: string }>(sql`
    select item_id as id from purchasing.room_requirements where archived_at is null
    union
    select l.project_item_id as id from purchasing.order_lines l
    join purchasing.orders o on o.id=l.order_id
    join projects.items i on i.id=l.project_item_id and i.project_id=o.project_id
    where o.status in ('placed','shipped','partial','received')
      and lower(coalesce(i.installed,''))<>'yes' and coalesce(l.placed_quantity,l.quantity)>0
      and lower(coalesce(i.last_updated_status_1,''))<>'returned'`);
  const extraIds = ids.rows.map(r => r.id);
  const { plans, candidates, checks, held, rooms, byProject, jobs, contexts, lookup } =
    await sharedStock(db, rules, directory, extraIds);
  const orders = await suppliers(db, extraIds);
  const tasks: WarehouseTask[] = [];
  for (const job of jobs.filter((j) => j.open && j.accepted)) {
    const lines = byProject.get(job.projectId);
    if (!lines) continue;
    const { visits, review } = contexts.get(job.projectId)!;
    for (const m of lines) {
      if (m.quantity <= 0 || isAllowance(m.item, rules)) continue;
      const task = {
        projectId: job.projectId,
        jobId: job.coreProjectId,
        project: projectLabel(job),
        room: m.room ?? 'Assign room',
        item: m.item,
        itemId: m.itemId,
        href: '/inventory/staging?projectId=' + encodeURIComponent(job.projectId) + '&itemId=' + encodeURIComponent(m.itemId),
      };
      const due = m.status === 'returned' || m.item.startsWith('[Add ') ? undefined : checks.get(m.itemId);
      if (due) tasks.push({ ...task, action: productCheckHold, due });
      const assigned = rooms
        .filter((r) => r.itemId === m.itemId && r.projectId === m.projectId)
        .reduce((n, r) => n + r.quantity, 0);
      if (assigned >= m.quantity) continue;
      const outstanding = orders.filter((o) => o.itemId === m.itemId && o.placed > o.checked);
      const check = !assigned && !outstanding.length ? plans.get(m.itemId)?.check : undefined;
      if (!outstanding.length && !assigned && !check) continue;
      const arrived = outstanding.some((o) => o.received > o.checked);
      if (due && !arrived) continue;
      tasks.push({
        ...task,
        inventoryOnly: check && candidates.get(m.itemId)?.inventoryOnly,
        stockCheck: check,
        action: check
          ? stockAction(check)
          : arrived
            ? 'Assign received equipment to a room'
            : 'Assign remaining units to rooms',
        due: check
          ? stockDue(m, visits, job.installDate)
          : (outstanding
              .map((o) => o.eta?.slice(0, 10))
              .filter((d): d is string => !!d)
              .sort()[0] ??
            m.eta ??
            job.installDate),
      });
    }
    for (const r of rooms.filter((r) => r.projectId === job.projectId)) {
      const m = lines.find((m) => m.itemId === r.itemId);
      if (!m) continue;
      const blocked = held.has(m.itemId);
      const action = (blocked ? null : roomHold(m, r, review, visits)) ?? actionFor(r, m, lookup(m), blocked);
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
  const canVerifyCheck = canVerifyProduct(p);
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
    canVerifyCheck,
    canDismissCheck: canVerifyCheck && (await purchaseOwner(db, p)) === 'owner',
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
    board.tasks = jobs.length ? await warehouseTasks(db, jobs) : [];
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
  const [scope, orders, latest, events] = await Promise.all([
    sharedStock(db, rules, jobs, ids, projectId),
    suppliers(db, ids),
    latestProductChecks(db, ids, true),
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
  const { rooms, lookup, candidates, plans, held } = scope;
  const { visits, review } = scope.contexts.get(projectId) ?? await getContext(db, job.coreProjectId);
  board.visits = visits.filter((v) => !v.cancelled).map(({ materials, ...visit }) => visit);
  for (const m of materials) {
    const fromInventory = inventorySource(m);
    const plan = fromInventory ? plans.get(m.itemId) : undefined;
    const options = plan?.options ?? lookup(m);
    const assigned = rooms.filter((r) => r.itemId === m.itemId && r.projectId === m.projectId);
    const unassigned = m.quantity - assigned.reduce((n, r) => n + r.quantity, 0);
    const check = held.has(m.itemId) ? productCheckHold : null;
    const hold = check ?? materialBasis(m, review).hold;
    board.items.push({
      ...checkFields(job, m, latest.get(m.itemId), assigned),
      inventorySource: fromInventory,
      inventoryOnly: candidates.get(m.itemId)?.inventoryOnly,
      countedElsewhere: plan?.countedElsewhere || undefined,
      stockCheck: plan?.check,
      itemId: m.itemId,
      item: m.item,
      room: m.room,
      model: m.model,
      quantity: m.quantity,
      unassigned,
      hold:
        hold ??
        (!job.depositCleared ? 'Awaiting work release. Planning and physical receipts remain available.' : null),
      stock: options.flatMap((s) => {
        if (!fromInventory && !assigned.some(r => r.lots.some(lot => isUsable(lot.state)))) return [];
        const match = matchesStock(m, s);
        // A previously pulled unit can go back to its original shelf. That
        // does not make ambiguous stock eligible for a new reservation.
        if (!match && !assigned.some((r) => r.lots.some((lot) =>
          isUsable(lot.state) && isOriginalStock(m, s, lot.inventoryId)))) return [];
        return [{
          id: s.id, name: s.name, location: s.location, folder: s.folder,
          available: fromInventory && match && !check && !fullyInstalled(m) && !m.stagedUnits && job.active && job.depositCleared
            ? availableFor(s, m.itemId) : 0,
        }];
      }),
      rooms: assigned.map((r) => {
        const timing = roomTiming(r, visits, job.installDate, rules);
        const { basis, createdAt, updatedAt, archivedAt, projectId, ...safe } = r;
        const lots = r.lots.map((lot) => ({
          ...lot, pullHold: check && lot.state === 'reserved' ? check : pullHold(m, lot, options),
        }));
        return { ...safe, lots, ...timing, hold: check ?? roomHold(m, r, review, visits) };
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
