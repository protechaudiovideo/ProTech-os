import { and, eq, getTableColumns, inArray, isNull, sql } from 'drizzle-orm';
import { isClientSupplied } from '@shared/projects/equipment-status';
import { isActiveLot, type StockOption } from '@shared/fulfillment';
import { custody, requirements, type Requirement } from '@shared/schema/fulfillment';
import type { BusinessRules } from '@shared/business-rules';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { estimateDay } from '../protrack/delivery-day';
import { promisedStock, type HoldCredits } from '../inventory/availability';
import { kickoffProof } from '../lifecycle/kickoff';
import { visitSchedule } from '../lifecycle/visit-schedule';
import { addDays } from './context';

export const norm = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
export type Review = Awaited<ReturnType<typeof kickoffProof>>;
export type Visits = Awaited<ReturnType<typeof visitSchedule>>;
export type Material = {
  itemId: string;
  projectId: string;
  jobId: string | null;
  item: string;
  model: string | null;
  brand: string | null;
  system: string | null;
  room: string | null;
  quantity: number;
  ordered: number;
  locker: number;
  status: string;
  supplier: string | null;
  installed: string | null;
  installedUnits?: number;
  stagedUnits?: number;
  group?: string | null;
  eta: string | null;
};
export function inventorySource(m: Pick<Material, 'status' | 'supplier' | 'group'>) {
  return norm(m.status) === 'inventory' && !isClientSupplied(m.status, m.supplier) && !/^returns?$/.test(norm(m.group));
}
export function fullyInstalled(m: Material) {
  return norm(m.installed) === 'yes' || m.status === 'installed' || (m.quantity > 0 && (m.installedUnits ?? 0) >= m.quantity);
}

export async function connected(db: Db) {
  return !!(await db.execute(sql`select 1 from projects.feature_settings where id='inventory_app' and enabled`)).rows
    .length;
}
export async function loadMaterials(db: Db, by: { itemIds: string[] } | { projectId: string }, lock = false) {
  if ('itemIds' in by && !by.itemIds.length) return [];
  const filter =
    'itemIds' in by
      ? sql`i.id in (${sql.join(
          by.itemIds.map((id) => sql`${id}`),
          sql`,`,
        )})`
      : sql`p.id=${by.projectId}`;
  const { rows } = await db.execute<Material>(sql`
    select i.id as "itemId",p.id as "projectId",p.core_project_id as "jobId",
      coalesce(nullif(btrim(i.item_name),''),i.model_part_sku,'Item') as item,
      i.model_part_sku as model,i.brand,i.system,i.location as room,
      coalesce(i.qty_required,0) as quantity,coalesce(i.qty_ordered,0) as ordered,coalesce(i.qty_from_locker,0) as locker,
      lower(trim(coalesce(i.last_updated_status_1,''))) as status,i.who_supplies_item as supplier,i.installed,coalesce(i.qty_installed,0) as "installedUnits",
      i."group",coalesce(i.qty_staged,case when lower(trim(i.in_bin_ready)) in ('yes','taken') then i.qty_required else 0 end) as "stagedUnits",
      i.estimated_arrival_date::text as eta
    from projects.items i join projects.projects p on p.id=i.project_id where ${filter}
    order by i.id ${lock ? sql`for update of i` : sql``}`);
  return rows;
}

export async function roomRecords(db: Db, itemIds: string[]) {
  const rooms = itemIds.length
    ? await db
        .select({
          ...getTableColumns(requirements),
          // An explicit manual plan takes ownership, even after a visit created the room.
          autoAssigned: sql<boolean>`coalesce((select bool_and(e.action='visit_plan')
            from purchasing.custody_events e where e.item_id=room_requirements.item_id
            and e.requirement_id=room_requirements.id and e.action in ('visit_plan','plan')),false)`,
        })
        .from(requirements)
        .where(and(inArray(requirements.itemId, itemIds), isNull(requirements.archivedAt)))
        .orderBy(requirements.createdAt, requirements.id)
    : [];
  const lots = rooms.length
    ? await db
        .select()
        .from(custody)
        .where(
          inArray(
            custody.requirementId,
            rooms.map((r) => r.id),
          ),
        )
        .orderBy(custody.createdAt, custody.id)
    : [];
  return rooms.map((r) => {
    const units = lots.filter((l) => l.requirementId === r.id);
    const held = units.filter((l) => isActiveLot(l.state)).reduce((n, l) => n + l.quantity, 0);
    return { ...r, lots: units, remaining: Math.max(0, r.quantity - held) };
  });
}
export type Room = Awaited<ReturnType<typeof roomRecords>>[number];
export async function getContext(db: Db, jobId: string | null) {
  const [review, visits] = jobId ? await Promise.all([kickoffProof(db, jobId), visitSchedule(db, jobId)]) : [null, []];
  return { review, visits };
}
export function materialBasis(m: Material, review: Review) {
  // No customer, pricing or evidence text leaves the source modules.
  const matched = review?.rooms.filter((r) => r.itemIds.includes(m.itemId)) ?? [];
  const fingerprint = sha256(
    JSON.stringify([
      m.jobId,
      m.projectId,
      m.itemId,
      m.item,
      m.model,
      m.brand,
      m.room,
      m.system,
      m.supplier,
      m.quantity,
      matched.map((r) => r.fingerprint).sort(),
    ]),
  );
  const hold = !review
    ? null
    : matched.length !== 1
      ? 'Match this item to one accepted room in the reviewed plan.'
      : !matched[0]!.accepted || matched[0]!.blockers.length
        ? 'Review this room’s kickoff package before proceeding.'
        : null;
  return { fingerprint, hold };
}
type RoomReference = Pick<Requirement, 'itemId' | 'visitId' | 'room' | 'phase'> & { autoAssigned?: boolean; quantity?: number };
export function roomSchedule(r: RoomReference, visits: Visits) {
  if (r.autoAssigned) {
    const active = visits.filter(v => !v.cancelled && v.itemIds.includes(r.itemId));
    if (active.length !== 1 || active[0]!.materials.find(l => l.itemId === r.itemId)?.quantity !== r.quantity)
      return { visit: undefined, missing: true };
  }
  const scope = visits.filter(
    (v) => v.itemIds.includes(r.itemId) && norm(v.room) === norm(r.room) && v.phase === r.phase,
  );
  const matches = scope.filter(v => !v.cancelled);
  const visit = r.visitId
    ? matches.find((v) => v.visitId === r.visitId)
    : matches.sort((a, b) => a.visitDate.localeCompare(b.visitDate))[0];
  // A cancelled room appointment cannot silently fall back to a broader
  // job date, even if the allocation matched its visit by room and phase.
  return { visit, missing: !visit && (!!r.visitId || scope.some(v => v.cancelled)) };
}
export function roomVisit(r: RoomReference, visits: Visits) {
  return roomSchedule(r, visits).visit;
}
// Only open room requirements compete for shelf stock. An explicitly
// assigned visit overrides a broader item or job date.
export function stockDue(m: Pick<Material, 'itemId' | 'room'>, visits: Visits, fallback: string | null, assigned: Room[] = []) {
  const open = assigned.filter((r) => r.remaining > 0);
  if (open.length) {
    const dates = open.map((r) => {
      const { visit, missing } = roomSchedule(r, visits);
      return visit?.visitDate ?? (missing ? null : fallback);
    });
    return dates.filter((date): date is string => !!date).sort()[0] ?? null;
  }
  const scope = visits.filter((v) => v.itemIds.includes(m.itemId) && (!m.room || norm(m.room) === norm(v.room)));
  return scope.length ? (scope.find((v) => !v.cancelled)?.visitDate ?? null) : fallback;
}
export function roomTiming(
  r: Requirement,
  visits: Visits,
  fallback: string | null,
  rules: Pick<BusinessRules, 'orderTiming'>,
) {
  const { visit, missing } = roomSchedule(r, visits);
  const installDate = visit?.visitDate ?? (missing ? null : fallback);
  const prep = r.testDays + r.stagingDays;
  const days = Math.max(rules.orderTiming.standardDaysBefore, r.leadDays + r.shippingDays + prep);
  const orderBy = installDate ? addDays(installDate, -days) : null;
  const expected = r.courier?.eta ?? r.eta ?? (orderBy ? addDays(orderBy, r.leadDays + r.shippingDays) : null);
  const returnRisk = !!(r.returnDays && expected && installDate && addDays(expected, r.returnDays) < installDate);
  return {
    installDate,
    orderBy,
    returnRisk,
    hold: missing ? 'This visit moved or changed scope. Choose the current visit.' : null,
  };
}
export async function itemTimings(
  db: Db,
  itemIds: string[],
  jobId: string | null,
  fallback: string | null,
  rules: Pick<BusinessRules, 'orderTiming'>,
) {
  const rooms = await roomRecords(db, itemIds);
  const result = new Map<string, ReturnType<typeof roomTiming>>();
  if (!rooms.length) return result;
  const visits = jobId ? await visitSchedule(db, jobId) : [];
  for (const room of rooms) {
    if (!room.remaining) continue;
    const current = roomTiming(room, visits, fallback, rules);
    const prior = result.get(room.itemId);
    const earliest = prior && (prior.orderBy ?? '9999') < (current.orderBy ?? '9999') ? prior : current;
    result.set(room.itemId, {
      ...earliest,
      returnRisk: current.returnRisk || !!prior?.returnRisk,
      hold: prior?.hold ?? current.hold,
    });
  }
  return result;
}

export interface Stock extends StockOption {
  barcode: string | null;
  quantity: number;
  credits: HoldCredits;
  /** Distinct nonblank codes on eligible warehouse rows with this exact normalized display name. */
  nameCodes: ReadonlySet<string>;
}
export function credited(stock: Stock, itemId: string) {
  return stock.credits.get(itemId)?.get(stock.id) ?? 0;
}
export function availableFor(stock: Stock, itemId: string) {
  return stock.available + credited(stock, itemId);
}
type StockNeed = Pick<Material, 'item' | 'model'>;

// A code resolves an individual unit. A label alone cannot disambiguate different models.
// Ignore quantities here so a hold or a previous allocation never changes identity.
function stockMatch(m: StockNeed, row: Stock) {
  const model = norm(m.model), barcode = norm(row.barcode), name = norm(row.name);
  if (model && barcode === model) return 'match';
  if (!name || (name !== model && name !== norm(m.item))) return 'other';
  if (model && barcode && name !== model) return 'other';
  if (row.nameCodes.size > 1) return 'conflict';
  if (model && !barcode && row.nameCodes.size && !row.nameCodes.has(model)) return 'conflict';
  return 'match';
}

export function matchesStock(m: StockNeed, row: Stock) {
  return stockMatch(m, row) === 'match';
}

/** Exact units can still be used. Verify an ambiguous balance before buying more. */
export function hasStockConflict(m: StockNeed, stock: readonly Stock[]) {
  return stock.some(row => stockMatch(m, row) === 'conflict');
}

/** Restock only. An existing lot records where it came from even if a second model now shares its name. */
export function isOriginalStock(m: StockNeed, row: Stock, inventoryId: string | null) {
  return inventoryId === row.id && stockMatch(m, row) !== 'other';
}
export async function matchedStock(db: Db, keys: string[], lock = false): Promise<Stock[]> {
  const names = [...new Set(keys.map(norm).filter(Boolean))];
  if (!names.length) return [];
  const list = sql.join(
    names.map((v) => sql`${v}`),
    sql`,`,
  );
  const { rows } = await db.execute<Omit<Stock, 'available' | 'credits' | 'nameCodes'>>(sql`
    select i.id,i.name,i.barcode,i.quantity,f.name as folder,l.name as location from inventory.items i
    join inventory.folders f on f.id=i.folder_id join inventory.locations l on l.id=f.location_id
    where lower(trim(l.name))<>'projects' and l.type='warehouse' and i.source_item_id is null
      and i.is_ordered is not true and (i.project_status is null or i.project_status='inventory')
      and i.quantity >= 0 and i.category<>'wire' and i.wire_length_ft is null and i.low_stock_length_ft is null
      and (i.category<>'consumable' or i.sundry_tracking_mode='quantity')
      and (lower(trim(regexp_replace(i.name, '[[:space:]]+', ' ', 'g'))) in (${list})
        or lower(trim(regexp_replace(i.barcode, '[[:space:]]+', ' ', 'g'))) in (${list}))
    order by i.id ${lock ? sql`for update of i` : sql``}`);
  const codes = new Map<string, Set<string>>();
  for (const row of rows) {
    const name = norm(row.name), barcode = norm(row.barcode);
    const group = codes.get(name) ?? new Set<string>();
    if (barcode) group.add(barcode);
    codes.set(name, group);
  }
  const credits: HoldCredits = new Map();
  const promised = rows.length ? await promisedStock(db, credits) : new Map();
  return rows.map((r) => ({
    ...r,
    credits,
    nameCodes: codes.get(norm(r.name))!,
    available: Math.max(0, r.quantity - (promised.get(r.id)?.promisedQuantity ?? 0)),
  }));
}
export async function suppliers(db: Db, ids: string[]) {
  if (!ids.length) return [];
  return (
    await db.execute<{
      id: string;
      itemId: string;
      number: number;
      status: string;
      placed: number;
      received: number;
      checked: number;
      eta: string | null;
    }>(sql`
    select l.id,l.project_item_id as "itemId",o.number,o.status,coalesce(l.placed_quantity,l.quantity) as placed,l.received_quantity as received,
      coalesce((select sum(c.quantity)::int from purchasing.custody c where c.order_line_id=l.id and c.replaces_id is null),0) as checked,
      (select to_char(max(${estimateDay(sql`s.estimated_delivery at time zone 'UTC'`)}), 'YYYY-MM-DD')
        from purchasing.shipments s where s.order_id=o.id) as eta
    from purchasing.order_lines l join purchasing.orders o on o.id=l.order_id join projects.items i on i.id=l.project_item_id
    where l.project_item_id in (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`,`,
    )}) and o.project_id=i.project_id
      and o.status in ('placed','shipped','partial','received') order by o.created_at desc`)
  ).rows;
}

// An order and its later receipt describe the same quantity. Holds/pulls from
// warehouse stock cover separate units. Keep pending damage out of auto-rebuy.
export function accountedFor(m: { ordered: number; locker: number }, rooms: Room[]) {
  const lots = rooms.flatMap((r) => r.lots);
  const stock = lots.filter((l) => l.inventoryId && isActiveLot(l.state)).reduce((n, l) => n + l.quantity, 0);
  const delivered = lots.filter((l) => !l.inventoryId && isActiveLot(l.state)).reduce((n, l) => n + l.quantity, 0);
  return Math.max(m.ordered, delivered) + Math.max(m.locker, stock);
}
export async function lockItem(db: Db, id: string) {
  // Use the same row → item lock order as Projects staging and purchase approval.
  await db.execute(sql`select id from projects.items where id=${id} for update`);
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${id})::bigint)`);
}
export async function lockOrder(db: Db, id: string) {
  await db.execute(sql`select id from purchasing.orders where id=${id} for update`);
}
