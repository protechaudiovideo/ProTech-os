// The shortage engine (plan 5.4 step 1, PUR-020..PUR-026): for each job line,
//   to order = required − ordered − taken from the locker − already on a purchase request or unplaced order − free stock
// where free stock is Inventory stock outside project folders minus what other jobs were promised
// (server/inventory/availability.ts, SPN-060). Lines already covered by stock or delivered (Inventory, Locker,
// NextFab, Van, Onsite), client-supplied, returned or dropped lines need nothing. Each shortage becomes an
// open purchase request ("shortage" source) routed to its vendor; the order-by dates come from the business
// rules' order timing (T-14 standard, T-4 courier, T-2 recheck).
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { isDroppedItem } from '@shared/projects/item-visibility';
import { purchaseOrderEvents,purchaseOrderLines,purchaseOrders,purchaseRequests, type PurchaseRequest } from '@shared/schema';
import type { BusinessRules } from '@shared/business-rules';
import type { Db } from '../db';
import { accountedFor, credited, itemTimings, matchedStock, matchesStock, roomRecords } from './fulfillment-data';
import { addDays, daysBetween, todayLocal, type JobContext } from './context';
import { routeLine, type RouteResult } from './vendors';

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
type Row = Record<string, unknown>;

/** Statuses meaning the line is already covered (from stock, or it arrived). */
const COVERED_STATUSES = new Set(['installed', 'staged', 'delivered', 'received', 'inventory', 'locker', 'staples', 'nextfab', 'van', 'onsite']);
const SKIP_STATUSES = new Set(['client supplied', 'returned']);
/** On the way: covered by what was ordered (older data may say Ordered with no ordered quantity). */
const ON_THE_WAY = new Set(['ordered', 'couriered', 'in transit']);
/** Orders not placed yet: their quantities still count as "on order" here. */
export const UNPLACED_ORDER_STATUSES = ['prepared', 'needs_approval', 'approved', 'claimed','failed'] as const;

export interface JobLine {
  id: string;
  itemName: string;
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
  status: string;
  unitCostCents: number | null;
  isSundry: boolean;
}

export async function jobLines(db: Db, projectId: string): Promise<JobLine[]> {
  const rows = (await db.execute(sql`select id, item_name, brand, model_part_sku, category, system, "group", item_type, vendor, who_supplies_item,
      qty_required, qty_ordered, qty_from_locker, last_updated_status_1, cost_per_unit, installed
    from projects.items where project_id = ${projectId} order by "group" nulls last, item_name`)).rows as Row[];
  return rows
    .filter((r) => norm(r.installed) !== 'yes' && !isDroppedItem({ qtyRequired: r.qty_required as number | null, qtyOrdered: r.qty_ordered as number | null, qtyFromLocker: r.qty_from_locker as number | null, lastUpdatedStatus1: r.last_updated_status_1 as string | null, installed: r.installed as string | null }))
    .map((r) => {
      const cost = r.cost_per_unit == null ? null : Math.round(Number(r.cost_per_unit) * 100);
      return {
        id: String(r.id),
        itemName: String(r.item_name ?? '').trim() || String(r.model_part_sku ?? 'Item'),
        brand: (r.brand as string | null) ?? null,
        partNumber: (r.model_part_sku as string | null) ?? null,
        category: (r.category as string | null) ?? null,
        system: (r.system as string | null) ?? null,
        group: (r.group as string | null) ?? null,
        itemType: (r.item_type as string | null) ?? null,
        vendor: (r.vendor as string | null) ?? null,
        whoSupplies: (r.who_supplies_item as string | null) ?? null,
        qtyRequired: Number(r.qty_required ?? 0),
        qtyOrdered: Number(r.qty_ordered ?? 0),
        qtyFromLocker: Number(r.qty_from_locker ?? 0),
        status: String(r.last_updated_status_1 ?? 'Not Ordered'),
        unitCostCents: cost && cost > 0 ? cost : null,
        isSundry: /sundr/i.test(`${r.item_type ?? ''} ${r.group ?? ''}`),
      };
    });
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
  route: RouteResult;
  openRequestId: string | null;
}

// Proposal allowance, never a physical part. Keep named sundries like wire ties.
export function isAllowance(name: string, rules: BusinessRules) {
  return norm(name) === norm(rules.proposalPricing.extraPartsLabel) || /^extra parts(?:\s*(?:&|and|\/)\s*materials?)?\.?$/i.test(norm(name));
}

/** The job's shortages (no writes). */
export async function computeShortages(db: Db, job: JobContext, rules: BusinessRules): Promise<ShortageLine[]> {
  const all = await jobLines(db,job.projectId);
  const rooms=await roomRecords(db,all.map(l=>l.id));
  const tracked=new Set(rooms.map(r=>r.itemId));
  const lines = all.filter((l) => {
    const s = norm(l.status);
    if (isAllowance(l.itemName, rules) || SKIP_STATUSES.has(s) || /client/i.test(l.whoSupplies ?? '') || /^returns?$/i.test(l.group ?? '')) return false;
    // A legacy location alone can suppress a duplicate purchase, but cannot
    // fill a partial count or substitute for tracked physical custody.
    return !COVERED_STATUSES.has(s) || tracked.has(l.id) || l.qtyOrdered>0 || l.qtyFromLocker>0;
  });
  const pending = await pendingByLine(db, lines.map((l) => l.id));
  const stock = await matchedStock(db, lines.flatMap((l) => [l.itemName, l.partNumber ?? '']));
  const open = lines.length ? await db.select({ id: purchaseRequests.id, projectItemId: purchaseRequests.projectItemId }).from(purchaseRequests)
    .where(and(inArray(purchaseRequests.projectItemId, lines.map((l) => l.id)), inArray(purchaseRequests.status, ['open', 'flagged']))) : [];
  const out: ShortageLine[] = [];
  for (const l of lines) {
    const onTheWay = ON_THE_WAY.has(norm(l.status)) && l.qtyOrdered === 0 && !tracked.has(l.id) ? l.qtyRequired : 0;
    const assigned=accountedFor({ordered:l.qtyOrdered,locker:l.qtyFromLocker},rooms.filter(r=>r.itemId===l.id));
    const needed = Math.max(0, l.qtyRequired - assigned - onTheWay);
    if (needed <= 0) continue;
    const p = pending.get(l.id) ?? 0;
    const own = stock.filter(row=>matchesStock({item:l.itemName,model:l.partNumber},row))
      .reduce((n,row)=>n+credited(row,l.id),0);
    let free=Math.min(needed,own);
    for (const row of stock) {
      if (!matchesStock({item:l.itemName,model:l.partNumber},row)) continue;
      const take=Math.min(row.available,needed-free);
      free+=take;
      row.available-=take;
      if (free>=needed) break;
    }
    const afterPending = Math.max(0, needed - p);
    const toOrder = Math.max(0, afterPending - free);
    out.push({ line: l, needed, pending: p, freeStock: free, toOrder, route: routeLine(l, rules), openRequestId: open.find((o) => o.projectItemId === l.id)?.id ?? null });
  }
  return out;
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
  const shortages = await computeShortages(db, job, rules);
  const timing = timingFor(job.installDate, rules);
  const windows=await itemTimings(db,shortages.map(s=>s.line.id),job.coreProjectId,job.installDate,rules);
  const existing = await db.select().from(purchaseRequests).where(and(eq(purchaseRequests.projectId, job.projectId), eq(purchaseRequests.source, 'shortage'), eq(purchaseRequests.status, 'open')));
  let added = 0, updated = 0, cancelled = 0;
  const seen = new Set<string>();
  for (const s of shortages) {
    const mine = existing.find((r) => r.projectItemId === s.line.id);
    const neededBy=windows.has(s.line.id) ? windows.get(s.line.id)!.orderBy : timing.orderBy;
    // The quantity this request should ask for: the pending count includes the request itself.
    const want = Math.max(0, s.needed - (s.pending - (mine?.quantity ?? 0)) - s.freeStock);
    if (s.route.inventoryOnly || want <= 0) continue;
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
  for (const r of existing) {
    if (seen.has(r.id)) continue;
    await db.update(purchaseRequests).set({ status: 'cancelled', note: 'No longer short.', updatedAt: new Date() }).where(and(eq(purchaseRequests.id, r.id),eq(purchaseRequests.status,'open')));
    cancelled++;
  }
  return { added, updated, cancelled };
}

export type { PurchaseRequest };
