import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { isProjectsLocation } from '@shared/inventory/reserved-items';
import type { TestEquipment, TestOrder } from '@shared/engineering-tests';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { promisedStock } from '../inventory/availability';
import { actorFrom, postInboxItem, registerInboxHandler, settleInboxByKey } from '../inbox/store';
import { badRequest, conflict, forbidden } from '../lib/http';
import { testOrderHold, type PurchasePolicy } from './bench-purchases';
import { availability, type Task } from './bench-sync';

const text = z.string().trim().min(1).max(500);
const qty = z.number().int().positive().max(10000);
const id = z.string().uuid();
export const sourcing = [
  z
    .object({
      action: z.literal('reserve'),
      lineId: text,
      quantity: qty,
      reference: text,
      source: z.enum(['stock', 'loaner']),
    })
    .strict(),
  z
    .object({
      action: z.literal('request'),
      lineId: text,
      quantity: qty,
      vendor: text,
      purpose: text,
      totalCents: z.number().int().positive().max(100000000),
      terms: text,
      returnBy: z.string().date(),
    })
    .strict(),
  z
    .object({
      action: z.literal('order'),
      orderId: id,
      decision: z.enum(['approve', 'decline', 'claim', 'placed', 'received']),
      reference: text.optional(),
      quantity: qty.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('dispose'),
      unitId: id,
      disposition: z.enum(['returned', 'stock', 'allocated']),
      destination: text,
    })
    .strict(),
] as const;
export const link = (id: string) => '/proposals/quotes/' + encodeURIComponent(id) + '?tab=engineering';
const inboxKey = (id: string) => 'engineering.purchase:' + id;
const ownerRequired = 'Only the signed-in company owner can approve or decline this cart in Equipment tests.';
registerInboxHandler('engineering.purchase', async () => {
  throw forbidden(ownerRequired);
});

const norm = (s: string) => s.trim().toLowerCase();
export async function inventory(db: Db, items: TestEquipment[], lock = false) {
  const names = [...new Set(items.flatMap((e) => [e.name, e.model, e.sku].map(norm)).filter(Boolean))];
  if (!names.length) return (_e: TestEquipment) => [];
  const search = sql.join(
    names.map((v) => sql`${v}`),
    sql`,`,
  );
  const { rows } = await db.execute<{
    id: string;
    name: string;
    barcode: string;
    location: string;
    folder: string;
    quantity: number;
  }>(sql`
 select i.id,i.name,coalesce(i.barcode,'') as barcode,l.name as location,f.name as folder,i.quantity
 from inventory.items i join inventory.folders f on f.id=i.folder_id join inventory.locations l on l.id=f.location_id
 where i.source_item_id is null and (i.project_status is null or i.project_status='inventory') and i.is_ordered is not true
 and (lower(trim(i.name)) in (${search}) or lower(trim(i.barcode)) in (${search})) order by i.id
 ${lock ? sql`for update of i` : sql``}`);
  const promised = rows.length ? await promisedStock(db as never) : new Map();
  return (e: TestEquipment) =>
    rows
      .filter(
        (i) =>
          !isProjectsLocation(i.location) &&
          ([e.model, e.sku]
            .map(norm)
            .filter(Boolean)
            .some((v) => v === norm(i.barcode) || v === norm(i.name)) ||
            (norm(e.name) === norm(i.name) && (!i.barcode || (!e.model && !e.sku)))),
      )
      .map((i) => ({
        id: i.id,
        name: [i.name, i.barcode, i.location, i.folder].filter(Boolean).join(' · '),
        free: Math.max(0, i.quantity - (promised.get(i.id)?.promisedQuantity ?? 0)),
      }));
}

async function allocate(db: Db, task: Task, e: TestEquipment, quantity: number) {
  const line = (await availability(db, task.quoteId))(e);
  if (!line.itemId) throw conflict('The accepted job must have an exact materials line for this equipment.');
  const { pendingByLine } = await import('../purchasing/shortage');
  const pending = (await pendingByLine(db, [line.itemId])).get(line.itemId) ?? 0;
  const { rows } =
    await db.execute(sql`update projects.items set qty_from_locker=coalesce(qty_from_locker,0)+${quantity},
 last_updated_status_1=case when coalesce(qty_from_locker,0)+${quantity}>=qty_required then 'Locker' else last_updated_status_1 end
 where id=${line.itemId} and coalesce(qty_ordered,0)+coalesce(qty_from_locker,0)+${quantity + pending}<=qty_required
 and lower(coalesce(last_updated_status_1,'')) not in ('returned','staged','installed','inventory','nextfab','staples','onsite','van','client supplied','received')
 and exists(select from proposals.job_handoffs h where h.quote_id=${task.quoteId} and h.materials_project_id=projects.items.project_id)
 returning id`);
  if (!rows.length) throw conflict('Reconcile open purchases, stock and job quantities before allocating this unit.');
}

type Input = z.infer<(typeof sourcing)[number]>;
export async function source(
  db: Db,
  task: Task,
  p: Principal,
  rights: PurchasePolicy & { owner: boolean; inventory: boolean },
  input: Input,
  stale: boolean,
) {
  const { owner, buyer, inventory: stock } = rights;
  if (
    stale &&
    !(input.action === 'dispose' && input.disposition !== 'allocated') &&
    !(input.action === 'order' && ['decline', 'received'].includes(input.decision))
  )
    throw conflict('The design changed. Review the latest equipment.');
  if (input.action === 'reserve' || input.action === 'request') {
    const e = task.equipment.find((l) => l.id === input.lineId);
    if (!e) throw badRequest('Select equipment on this test.');
    const available = (await availability(db, task.quoteId))(e).available;
    const { rows } = await db.execute(sql`select 1 from core.engineering_tests t,jsonb_array_elements(t.orders) o
 where t.quote_id=${task.quoteId} and o->>'lineId'=${e.id} and o->>'status' in ('requested','approved','claimed','placed') limit 1`);
    if (rows.length) throw conflict('An order is already open for this line. Decline it before replacing the cart.');
    if (available + input.quantity > e.quantity)
      throw conflict('Only source the remaining quantity needed for this test.');
    if (input.action === 'reserve') {
      if (input.source === 'stock') {
        if (!stock) throw forbidden();
        const found = (await inventory(db, [e], true))(e).find((i) => i.id === input.reference);
        if (!found || found.free < input.quantity)
          throw conflict('This quantity is unavailable or reserved for another job.');
        await db.execute(
          sql`update inventory.items set quantity=quantity-${input.quantity},updated_at=now() where id=${found.id}`,
        );
      }
      task.units.push({
        id: randomUUID(),
        source: input.source,
        reference: input.reference,
        quantity: input.quantity,
        lineId: e.id,
      });
      return input.source + ' · ' + input.quantity + ' × ' + e.name + ' · ' + input.reference;
    }
    if (!buyer) throw forbidden();
    if (rights.purchaseHold) throw conflict(rights.purchaseHold);
    if (input.returnBy < new Date().toISOString().slice(0, 10)) throw badRequest('Check the return deadline.');
    const { action, ...cart } = input;
    const order: TestOrder = { ...cart, id: randomUUID(), status: 'requested' };
    task.orders.push(order);
    await postInboxItem(db, {
      type: 'decision',
      dedupeKey: inboxKey(order.id),
      title: 'Review a test equipment purchase',
      body: 'Open the proposal to check availability, vendor, terms and total. ' + ownerRequired,
      evidenceUrl: link(task.quoteId),
      createdBy: 'ProTech Engineering',
      onAnswer: 'engineering.purchase',
      notify: false,
    });
    return order.id;
  }
  if (input.action === 'order') {
    if (!buyer) throw forbidden();
    const o = task.orders.find((o) => o.id === input.orderId);
    if (!o) throw badRequest('Unknown test order.');
    const d = input.decision;
    const hold = testOrderHold(rights, o, stale);
    if (d === 'approve' || d === 'decline') {
      if (!rights.purchaseOwner) throw forbidden(rights.purchaseHold ?? ownerRequired);
      if (d === 'approve' && hold) throw conflict(hold);
      if (d === 'approve' ? o.status !== 'requested' : !['requested', 'approved', 'claimed'].includes(o.status))
        throw conflict('The order is no longer awaiting this decision.');
      if (d === 'approve') o.approvedBy = p.userId;
      o.status = d === 'approve' ? 'approved' : 'declined';
      await settleInboxByKey(db, inboxKey(o.id), o.status + ' in Engineering', actorFrom(p));
    } else if (d === 'received') {
      if (o.status !== 'placed' || !input.quantity)
        throw conflict('Record the cumulative quantity received on a placed order.');
      const prior = task.units
        .filter((u) => u.reference === o.id && u.source === 'order')
        .reduce((n, u) => n + u.quantity, 0);
      if (input.quantity <= prior || input.quantity > o.quantity)
        throw conflict('Count only new units actually received.');
      task.units.push({
        id: randomUUID(),
        source: 'order',
        reference: o.id,
        quantity: input.quantity - prior,
        lineId: o.lineId,
      });
      if (input.quantity === o.quantity) o.status = 'received';
    } else {
      if (!rights.ownerId || o.approvedBy !== rights.ownerId)
        throw forbidden(hold ?? 'The current company owner must approve this exact cart.');
      if (hold) throw conflict(hold);
      if (o.status !== (d === 'claim' ? 'approved' : 'claimed'))
        throw conflict('A current approval is required for this exact order.');
      const e = task.equipment.find((l) => l.id === o.lineId)!;
      if ((await availability(db, task.quoteId))(e).available + o.quantity > e.quantity)
        throw conflict('Recheck the approval and current quantity.');
      if (d === 'claim') o.claimedBy = p.userId;
      if (d === 'placed') {
        if (o.claimedBy !== p.userId)
          throw forbidden('Only the person who claimed this test order can record its placement.');
        if (!input.reference) throw badRequest('Enter the vendor order number.');
        o.placedRef = input.reference;
      }
      o.status = d === 'claim' ? 'claimed' : 'placed';
    }
    return o.id + ' · ' + d;
  }
  const u = task.units.find((u) => u.id === input.unitId);
  if (!u || u.disposition) throw conflict('This unit is already reconciled.');
  const e = task.equipment.find((e) => e.id === u.lineId)!;
  if (input.disposition === 'allocated') {
    if (!owner) throw forbidden();
    if (u.source === 'loaner' || task.outcome !== 'passed')
      throw conflict('Only passed, owned test units can be allocated.');
    await allocate(db, task, e, u.quantity);
  } else if (input.disposition === 'stock') {
    if (!stock || u.source === 'loaner') throw forbidden();
    const target = u.source === 'stock' ? u.reference : input.destination;
    if (!(await inventory(db, [e], true))(e).some((i) => i.id === target))
      throw conflict('Choose the matching stock record outside project folders.');
    await db.execute(
      sql`update inventory.items set quantity=coalesce(quantity,0)+${u.quantity},updated_at=now() where id=${target}`,
    );
  } else if (u.source === 'stock' || (u.source === 'order' && !buyer)) throw forbidden();
  u.disposition = input.disposition;
  u.destination = input.destination;
  const order = task.orders.find((o) => o.id === u.reference);
  if (order?.status === 'received' && task.units.filter((v) => v.reference === order.id).every((v) => v.disposition))
    order.status = 'closed';
  return u.id + ' · ' + input.disposition + ' · ' + input.destination;
}
