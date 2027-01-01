// The shortage engine (plan 5.4 step 1, PUR-020..PUR-026): for each job line,
//   to order = required − covered units − already on a purchase request or unplaced order − free stock
// where free stock is Inventory stock outside project folders minus what other jobs were promised
// (server/inventory/availability.ts, SPN-060). Lines already covered by stock or delivered (Inventory, Locker,
// NextFab, Van, Onsite), client-supplied, returned or dropped lines need nothing. Each shortage becomes an
// open purchase request ("shortage" source) routed to its vendor; the order-by dates come from the business
// rules' order timing (T-14 standard, T-4 courier, T-2 recheck).
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { isActiveLot } from '@shared/fulfillment';
import { isClientSupplied, isCoveredEquipmentStatus, isDeliveryStatus } from '@shared/projects/equipment-status';
import { isDroppedItem } from '@shared/projects/item-visibility';
import { purchaseOrderEvents,purchaseOrderLines,purchaseOrders,purchaseRequests, type PurchaseRequest } from '@shared/schema';
import type { BusinessRules } from '@shared/business-rules';
import type { Db } from '../db';
import { visitSchedule } from '../lifecycle/visit-schedule';
import { accountedFor, credited, hasStockConflict, itemTimings, matchedStock, matchesStock, roomRecords, stockDue, type Room } from './fulfillment-data';
import { addDays, daysBetween, purchasingDirectory, todayLocal, type JobContext } from './context';
import { routeLine, type RouteResult } from './vendors';
import { openProductChecks } from './product-check-data';

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
type Row = Record<string, unknown>;

/** Orders not placed yet: their quantities still count as "on order" here. */
export const UNPLACED_ORDER_STATUSES = ['prepared', 'needs_approval', 'approved', 'claimed','failed'] as const;

export interface JobLine {
  id: string;
  itemName: string;
  room?: string | null;
  brand: string | null;
  partNumber: string | null;
  category: string | null;
  system: string | null;
  group: string | null;
  itemType: string | null;
  vendor: string | null;
  whoSupplies: string | null;
  qtyRequired: number;
  qtyOrdered: number;
  qtyFromLocker: number;
  counted: number;
  placed: number;
  status: string;
  unitCostCents: number | null;
  isSundry: boolean;
}

export async function jobLines(db: Db, projectId: string): Promise<JobLine[]> {
  const rows = (await db.execute(sql`select id, item_name, location, brand, model_part_sku, category, system, "group", item_type, vendor, who_supplies_item,
      qty_required, qty_ordered, qty_from_locker, qty_staged, qty_installed, in_bin_ready, last_updated_status_1,
      cost_per_unit, installed, placed.quantity as placed, placed.received
    from projects.items i left join (
      select l.project_item_id, sum(greatest(coalesce(l.placed_quantity, l.quantity), l.received_quantity)) as quantity,
        sum(l.received_quantity) as received
      from purchasing.order_lines l join purchasing.orders o on o.id = l.order_id
      where o.project_id = ${projectId} and o.status in ('placed','shipped','partial','received')
      group by l.project_item_id
    ) placed on placed.project_item_id = i.id
    where i.project_id = ${projectId} order by "group" nulls last, item_name, i.id`)).rows as Row[];
  return rows
    .filter((r) => norm(r.installed) !== 'yes' && !isDroppedItem({ qtyRequired: r.qty_required as number | null, qtyOrdered: r.qty_ordered as number | null, qtyFromLocker: r.qty_from_locker as number | null, lastUpdatedStatus1: r.last_updated_status_1 as string | null, installed: r.installed as string | null }))
    .map((r) => {
      const cost = r.cost_per_unit == null ? null : Math.round(Number(r.cost_per_unit) * 100);
      const required = Number(r.qty_required ?? 0);
      // Only a null count permits the legacy all-units checkmark. An installed
      // line is already excluded above, even if old partial counts remain.
      const staged = Number(r.qty_staged ?? (norm(r.in_bin_ready) === 'yes' ? required : 0));
      return {
        id: String(r.id),
        room: (r.location as string | null) ?? null,
        itemName: String(r.item_name ?? '').trim() || String(r.model_part_sku ?? 'Item'),
        brand: (r.brand as string | null) ?? null,
        partNumber: (r.model_part_sku as string | null) ?? null,
        category: (r.category as string | null) ?? null,
        system: (r.system as string | null) ?? null,
        group: (r.group as string | null) ?? null,
        itemType: (r.item_type as string | null) ?? null,
        vendor: (r.vendor as string | null) ?? null,
        whoSupplies: (r.who_supplies_item as string | null) ?? null,
        qtyRequired: required,
        counted: Math.max(0, staged, Number(r.qty_installed ?? 0), Number(r.received ?? 0)),
        placed: Number(r.placed ?? 0),
        qtyOrdered: Number(r.qty_ordered ?? 0),
        qtyFromLocker: Number(r.qty_from_locker ?? 0),
        status: String(r.last_updated_status_1 ?? 'Not Ordered'),
        unitCostCents: cost && cost > 0 ? cost : null,
        isSundry: /sundr/i.test(`${r.item_type ?? ''} ${r.group ?? ''}`),
      };
    });
}

// Shared by the demand scan and the live checkout guard. A room plan or a
// reservation alone cannot establish how many units reached an old location.
// An existing vendor receipt still counts after a list quantity is edited.
export function purchaseNeed(line: JobLine, rooms: Room[]) {
  if (line.placed > line.qtyOrdered)
    return { needed: 0, hold: 'Reconcile existing vendor orders with the project quantity before ordering more.' };
  const ordered = Math.max(0, line.qtyOrdered);
  const locker = Math.max(0, line.qtyFromLocker);
  const delivered = rooms.some((r) => r.lots.some((l) =>
    isActiveLot(l.state) && l.state !== 'reserved' && l.state !== 'picked_up'));
  if (isDeliveryStatus(line.status) && !ordered)
    return { needed: 0, hold: 'Confirm the existing shipment quantity before ordering more.' };
  // Ordering a unit does not prove how many reached a recorded location.
  // Even a zero staged count leaves that location unexplained.
  const hold = isCoveredEquipmentStatus(line.status) && !line.counted && !locker && !delivered
    ? 'Confirm the quantity at the recorded location or correct the shipment status before ordering more.' : null;
  // One unit can be ordered, checked in, staged and installed. A separate
  // stock allocation is additive only within the confirmed supply totals.
  const covered = Math.max(line.counted, accountedFor({ ordered, locker }, rooms));
  return { needed: Math.max(0, line.qtyRequired - covered), hold };
}

/** Units of each line already asked for: open requests plus lines on orders that are not placed yet. */
export async function pendingByLine(db: Db, itemIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!itemIds.length) return out;
  const list = sql.join(itemIds.map((i) => sql`${i}`), sql`, `);
  const reqs = (await db.execute(sql`select project_item_id, sum(quantity)::int as n from purchasing.requests
    where project_item_id in (${list}) and status = 'open' group by project_item_id`)).rows as Row[];
  const lines = (await db.execute(sql`select l.project_item_id, sum(l.quantity)::int as n from purchasing.order_lines l join purchasing.orders o on o.id = l.order_id
    where l.project_item_id in (${list}) and o.status in ('prepared', 'needs_approval', 'approved', 'claimed','failed') group by l.project_item_id`)).rows as Row[];
  for (const r of [...reqs, ...lines]) out.set(String(r.project_item_id), (out.get(String(r.project_item_id)) ?? 0) + Number(r.n ?? 0));
  return out;
}

/** Free stock by item name and part number (barcode): stock outside project folders minus what jobs were promised. */
export async function freeStock(db: Db, keys: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for(const stock of await matchedStock(db,keys)) {
    for(const key of new Set([norm(stock.name),norm(stock.barcode)].filter(Boolean)))
      out.set(key,(out.get(key)??0)+stock.available);
  }
  return out;
}

export type TimingState = 'no_date' | 'later' | 'due_soon' | 'due' | 'courier' | 'late';

export interface Timing {
  installDate: string | null;
  orderBy: string | null;
  courierBy: string | null;
  recheckOn: string | null;
  state: TimingState;
  /** Plain-language line for the screen. */
  label: string;
  /** The standard ordering window is gone: courier to the site. */
  courier: boolean;
}

/** Order-by dates from the business rules' order timing (T-14 standard, T-4 courier, T-2 recheck). */
export function timingFor(installDate: string | null, rules: Pick<BusinessRules, 'orderTiming'>, today = todayLocal()): Timing {
  const t = rules.orderTiming;
  if (!installDate) return { installDate: null, orderBy: null, courierBy: null, recheckOn: null, state: 'no_date', label: 'No install date yet', courier: false };
  const orderBy = addDays(installDate, -t.standardDaysBefore);
  const courierBy = addDays(installDate, -t.courierDaysBefore);
  const recheckOn = addDays(installDate, -t.recheckDaysBefore);
  const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const base = { installDate, orderBy, courierBy, recheckOn };
  if (today > courierBy) return { ...base, state: 'late', label: `Late: install ${fmt(installDate)}. Courier as soon as possible.`, courier: true };
  if (today > orderBy) return { ...base, state: 'courier', label: `Standard window passed: courier to the site by ${fmt(courierBy)}`, courier: true };
  if (today === orderBy) return { ...base, state: 'due', label: `Order today (install ${fmt(installDate)})`, courier: false };
  if (daysBetween(today, orderBy) <= 7) return { ...base, state: 'due_soon', label: `Order by ${fmt(orderBy)}`, courier: false };
  return { ...base, state: 'later', label: `Order by ${fmt(orderBy)}`, courier: false };
}

export interface ShortageLine {
  line: JobLine;
  needed: number;
  pending: number;
  freeStock: number;
  toOrder: number;
  stockConflict?: boolean;
  productCheckDueOn?: string;
  route: RouteResult;
  openRequestId: string | null;
}

export const stockConflictHold = 'Check the model in Projects against the stock labels in Inventory. Different parts share a name.';

// Proposal allowance, never a physical part. Keep named sundries like wire ties.
export function isAllowance(name: string, rules: BusinessRules) {
  return norm(name) === norm(rules.proposalPricing.extraPartsLabel) || /^extra parts(?:\s*(?:&|and|\/)\s*materials?)?\.?$/i.test(norm(name));
}

// The To Order screen shows each available unit once. Checkout, approval
// and request sizing must use actual reservations, never a preview.
type Estimate = ReturnType<typeof import('./fulfillment').estimatedStock>;
const previews = new WeakMap<JobContext[], Estimate>();
export async function computeShortages(db: Db, job: JobContext, rules: BusinessRules): Promise<ShortageLine[]> {
  const lines = await physicalShortages(db, job, rules);
  if (!lines.some(s => s.freeStock > 0)) return lines;
  const directory = purchasingDirectory(job);
  const { estimatedStock } = await import('./fulfillment');
  let preview = directory && previews.get(directory);
  if (!preview) {
    preview = estimatedStock(db, rules, directory);
    if (directory) previews.set(directory, preview);
  }
  const estimate = await preview;
  return lines.map(s => {
    const projected = estimate(s.line.id, s.freeStock);
    // An optional full pull is only offered if the whole balance is free.
    // The staging board and stock-only lines retain partial availability.
    const freeStock = !s.route.inventoryOnly && !s.toOrder && projected < s.needed - s.pending ? 0 : projected;
    if (freeStock === s.freeStock) return s;
    return { ...s, freeStock, route: { ...s.route, note: s.stockConflict ? s.route.note :
      'Stock is also needed on another project. Confirm the reservation before ordering.' } };
  });
}

/** Local demand including only physical counts and real commitments. */
export async function physicalShortages(db: Db, job: JobContext, rules: BusinessRules): Promise<ShortageLine[]> {
  if (job.purchaseHold) return [];
  const all = await jobLines(db,job.projectId);
  const rooms=await roomRecords(db,all.map(l=>l.id));
  const lines = all.filter((l) =>
    !isAllowance(l.itemName, rules) && !isClientSupplied(l.status, l.whoSupplies) &&
    !['installed', 'returned'].includes(norm(l.status)) && !/^returns?$/i.test(l.group ?? ''));
  const pending = await pendingByLine(db, lines.map((l) => l.id));
  const checks = await openProductChecks(db, lines.map(l => l.id));
  const stock = await matchedStock(db, lines.flatMap((l) => [l.itemName, l.partNumber ?? '']));
  const open = lines.length ? await db.select({ id: purchaseRequests.id, projectItemId: purchaseRequests.projectItemId }).from(purchaseRequests)
    .where(and(inArray(purchaseRequests.projectItemId, lines.map((l) => l.id)), inArray(purchaseRequests.status, ['open', 'flagged']))) : [];
  // Use the same live visit order as Staging for competing lines within
  // this job. The global preview never authorizes a purchase on another job.
  if (job.coreProjectId && lines.length > 1 && stock.length) {
    const visits = await visitSchedule(db, job.coreProjectId);
    if (visits.length) {
      const dates = new Map(lines.map(l => [l.id, stockDue({ itemId: l.id, room: l.room ?? null },
        visits, job.installDate, rooms.filter(r => r.itemId === l.id)) ?? '9999']));
      lines.sort((a, b) => dates.get(a.id)!.localeCompare(dates.get(b.id)!));
    }
  }
  const out: ShortageLine[] = [];
  for (const l of lines) {
    const assigned = rooms.filter(r => r.itemId === l.id);
    const { needed, hold } = purchaseNeed(l, assigned);
    const productCheckDueOn = checks.get(l.id);
    if (productCheckDueOn) {
      // Leave this request visible. Until the product is confirmed neither a
      // vendor order nor a warehouse pull can consume the available units.
      out.push({
        line: l, needed, pending: pending.get(l.id) ?? 0, freeStock: 0, toOrder: 0, productCheckDueOn,
        route: { vendor: null, fallbacks: [], routeItems: null, note: null, inventoryOnly: false },
        openRequestId: open.find(o => o.projectItemId === l.id)?.id ?? null,
      });
      continue;
    }
    if (needed <= 0) continue;
    const p = pending.get(l.id) ?? 0;
    const own = stock.filter(row=>matchesStock({item:l.itemName,model:l.partNumber},row))
      .reduce((n,row)=>n+credited(row,l.id),0);
    // A partially converted Inventory promise still has units set aside for
    // this job. Show those units only if they cover the balance in full.
    if (hold && (!assigned.length || own < needed)) continue;
    let free=Math.min(needed,own);
    for (const row of stock) {
      if (!matchesStock({item:l.itemName,model:l.partNumber},row)) continue;
      const take=Math.min(row.available,needed-free);
      free+=take;
      row.available-=take;
      if (free>=needed) break;
    }
    const route = routeLine(l, rules);
    // Keep uncertain units out of both available stock and new purchases.
    // Unlike toOrder, the conflict must survive the line's own open request.
    const stockConflict = free < needed && hasStockConflict({ item: l.itemName, model: l.partNumber }, stock);
    const toOrder = route.inventoryOnly || stockConflict ? 0 : Math.max(0, needed - p - free);
    if (stockConflict) route.note = stockConflictHold;
    out.push({
      line: l, needed, pending: p, freeStock: free, toOrder, route,
      ...(stockConflict ? { stockConflict } : {}),
      openRequestId: open.find((o) => o.projectItemId === l.id)?.id ?? null,
    });
  }
  return out;
}

// The pending count includes this open request. Reuse the same limit for
// synchronization and preparation of saved request IDs, even without a refresh.
export function remainingRequest(s: ShortageLine, currentQuantity: number) {
  const elsewhere = Math.max(0, s.pending - currentQuantity);
  return s.productCheckDueOn || s.route.inventoryOnly || s.stockConflict ? 0 : Math.max(0, s.needed - elsewhere - s.freeStock);
}

// Recompute only the open orders that actually contain a changed line. A
// move changes delivery planning and approval, never the committed quantity.
export async function refreshOrderWindows(
  db: Db, job: Pick<JobContext, 'projectId' | 'coreProjectId' | 'installDate'>, rules: BusinessRules, moveNote?: string,
) {
  const lines=await db.select({id:purchaseOrders.id,item:purchaseOrderLines.projectItemId,
    installDate:purchaseOrders.installDate,orderBy:purchaseOrders.orderBy})
    .from(purchaseOrders).leftJoin(purchaseOrderLines,eq(purchaseOrderLines.orderId,purchaseOrders.id))
    .where(and(eq(purchaseOrders.projectId,job.projectId),
      moveNote && job.coreProjectId ? eq(purchaseOrders.coreProjectId,job.coreProjectId) : isNotNull(purchaseOrders.reviewBasis),
      inArray(purchaseOrders.status,[...UNPLACED_ORDER_STATUSES,'placed','shipped','partial'])));
  const changedIds: string[] = [];
  if (!lines.length) return changedIds;
  const ids=lines.flatMap(l=>l.item?[l.item]:[]);
  const windows=await itemTimings(db,ids,job.coreProjectId,job.installDate,rules);
  const base=timingFor(job.installDate,rules);
  for (const orderId of new Set(lines.map(l=>l.id))) {
    const mine=lines.filter(l=>l.id===orderId);
    const previous=mine[0]!;
    const next=mine.map(l=>l.item ? windows.get(l.item)??base : base)
      .sort((a,b)=>(a.orderBy??'9999').localeCompare(b.orderBy??'9999'))[0]!;
    if (previous.installDate===next.installDate && previous.orderBy===next.orderBy) continue;
    const summary = [moveNote, `Recheck delivery for ${next.installDate??'an unconfirmed visit'}. ${next.orderBy?'Order by '+next.orderBy+'.':'Choose a new date.'}`].filter(Boolean).join(' ');
    await db.transaction(async tx=>{
      const changed=await tx.update(purchaseOrders).set({orderBy:next.orderBy,installDate:next.installDate,
        dateMovedAt:new Date(),dateMovedNote:summary,updatedAt:new Date()}).where(and(eq(purchaseOrders.id,orderId),
        inArray(purchaseOrders.status,[...UNPLACED_ORDER_STATUSES,'placed','shipped','partial']),
        sql`${purchaseOrders.installDate} is not distinct from ${previous.installDate}::date`,
        sql`${purchaseOrders.orderBy} is not distinct from ${previous.orderBy}::date`)).returning({id:purchaseOrders.id});
      if (changed.length) {
        await tx.insert(purchaseOrderEvents).values({orderId,kind:'window_changed',
          actorKind:'system',actorName:'Delivery planning',summary,data:{before:previous,after:{installDate:next.installDate,orderBy:next.orderBy}}});
        changedIds.push(orderId);
      }
    });
  }
  return changedIds;
}

/**
 * Keeps the job's "shortage" requests in step with its shortages: adds one per line still short, updates the
 * quantity of an open one, and cancels open ones that are no longer needed. Lines from inventory only, or fully
 * covered by free stock, get no request. Requests a person or bot added, and anything already on an order, are
 * left alone.
 */
export async function syncShortageRequests(db: Db, job: JobContext, rules: BusinessRules): Promise<{ added: number; updated: number; cancelled: number }> {
  // A list brought over by the D-Tools move-out waits for a person to reconcile it first (D-43, DTM-012).
  if (!job.active || !job.accepted || job.importedNotReconciled) return { added: 0, updated: 0, cancelled: 0 };
  await refreshOrderWindows(db,job,rules);
  const shortages = await physicalShortages(db, job, rules);
  const timing = timingFor(job.installDate, rules);
  const windows=await itemTimings(db,shortages.map(s=>s.line.id),job.coreProjectId,job.installDate,rules);
  const existing = await db.select().from(purchaseRequests).where(and(eq(purchaseRequests.projectId, job.projectId), eq(purchaseRequests.source, 'shortage'), eq(purchaseRequests.status, 'open')));
  let added = 0, updated = 0, cancelled = 0;
  const seen = new Set<string>();
  for (const s of shortages) {
    const mine = existing.find((r) => r.projectItemId === s.line.id);
    if (s.productCheckDueOn || (s.stockConflict && !s.route.inventoryOnly)) {
      // A count awaiting review cannot prove that a saved request is unnecessary.
      if (mine) seen.add(mine.id);
      continue;
    }
    const neededBy=windows.has(s.line.id) ? windows.get(s.line.id)!.orderBy : timing.orderBy;
    const want = remainingRequest(s, mine?.quantity ?? 0);
    if (want <= 0) continue;
    if (mine) {
      seen.add(mine.id);
      const changedPart=mine.itemName!==s.line.itemName || mine.brand!==s.line.brand || mine.partNumber!==s.line.partNumber;
      const changedPrice=mine.unitCostCents!==s.line.unitCostCents;
      if (mine.quantity !== want || mine.neededBy!==neededBy || changedPart || changedPrice) {
        const review=changedPart || (changedPrice && (s.line.unitCostCents??0)>(mine.unitCostCents??0));
        await db.update(purchaseRequests).set({ quantity: want, neededBy,
          itemName:s.line.itemName,brand:s.line.brand,partNumber:s.line.partNumber,unitCostCents:s.line.unitCostCents,
          ...(review ? {purpose:'substitution'} : {}),updatedAt: new Date() }).where(and(eq(purchaseRequests.id, mine.id),eq(purchaseRequests.status,'open')));
        updated++;
      }
      continue;
    }
    if (s.openRequestId) continue; // a person's request (or a technician's flag) already covers this line
    await db.insert(purchaseRequests).values({
      projectId: job.projectId, projectItemId: s.line.id, coreProjectId: job.coreProjectId, source: 'shortage', status: 'open',
      itemName: s.line.itemName, brand: s.line.brand, partNumber: s.line.partNumber, quantity: want, unitCostCents: s.line.unitCostCents,
      isSundry: s.line.isSundry, vendor: s.route.vendor, neededBy, requestedByName: 'Shortage check', requestedByRole: 'system',
    }).onConflictDoNothing();
    added++;
  }
  // An equipment status change may also remove a line from the shortage calculation.
  const held = await openProductChecks(db, existing.flatMap(r => !seen.has(r.id) && r.projectItemId ? [r.projectItemId] : []));
  for (const r of existing) {
    if (seen.has(r.id) || (r.projectItemId && held.has(r.projectItemId))) continue;
    await db.update(purchaseRequests).set({ status: 'cancelled', note: 'No longer short.', updatedAt: new Date() }).where(and(eq(purchaseRequests.id, r.id),eq(purchaseRequests.status,'open')));
    cancelled++;
  }
  return { added, updated, cancelled };
}

export type { PurchaseRequest };
