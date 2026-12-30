import { sql } from 'drizzle-orm';
import { isClientSupplied } from '@shared/projects/equipment-status';
import type { Item } from '@shared/schema/projects';
import type { Db } from '../db';
import { credited, matchedStock, matchesStock, norm } from '../purchasing/fulfillment-data';

// This is purchasing coverage only. Replacing the delivery status would release
// Inventory's promise and interfere with the later physical stock deduction.
export async function inventoryFulfillment(db: Db, items: Item[]) {
  const fulfilled = new Set<string>();
  const candidates = items.filter(i =>
    (i.qtyRequired ?? 0) > 0 && (i.qtyOrdered ?? 0) === 0 &&
    !isClientSupplied(i.lastUpdatedStatus1, i.whoSuppliesItem) &&
    ['', '-', '- -', 'not ordered', 'inventory', 'from inventory', 'in stock', 'locker', 'from locker'].includes(norm(i.lastUpdatedStatus1)));
  if (!candidates.length) return fulfilled;

  // Read all lines together. A request or a PO can precede the Projects
  // quantity update. Never expose purchasing, cost or other job details.
  const { rows } = await db.execute<{ id: string; room: number; folder: number; connected: boolean }>(sql`
    with connection as (select exists (
      select 1 from projects.feature_settings where id='inventory_app' and enabled
    ) as connected)
    select i.id, connected,
      coalesce((select sum(c.quantity) from purchasing.room_requirements r
        join purchasing.custody c on c.requirement_id=r.id
        where r.item_id=i.id and r.project_id=i.project_id and r.archived_at is null
          and c.inventory_id is not null and c.order_line_id is null
          and c.state in ('reserved','picked_up','received','usable','staged','loaded','installed')),0)::int as room,
      coalesce((select s.quantity from inventory.items s
        join inventory.folders f on f.id=s.folder_id
        join inventory.locations l on l.id=f.location_id
        join inventory.folders origin on origin.id=s.origin_folder_id
        where connected and s.source_item_id=i.id and lower(trim(l.name))='projects'
          and s.is_ordered is not true and (s.project_status is null or s.project_status='inventory')
          and (nullif(trim(i.model_part_sku),'') is null or nullif(trim(s.barcode),'') is null
            or lower(trim(i.model_part_sku))=lower(trim(s.barcode)))),0) as folder
    from projects.items i cross join connection
    where i.id in (${sql.join(candidates.map(i => sql`${i.id}`), sql`,`)})
      and not exists (select 1 from purchasing.requests r where r.project_item_id=i.id and r.status in ('open','flagged','on_order'))
      and not exists (select 1 from purchasing.order_lines ol join purchasing.orders o on o.id=ol.order_id
        where ol.project_item_id=i.id and o.status not in ('declined','cancelled'))
      and not exists (select 1 from purchasing.product_checks p where p.item_id=i.id and p.resolved_at is null)
      and not exists (select 1 from inventory.project_deduction_flags d where d.project_item_id=i.id and d.resolved_at is null)
  `);
  const coverage = new Map(rows.map(r => [r.id, r]));
  const promises: Item[] = [];
  for (const item of candidates) {
    const row = coverage.get(item.id);
    if (!row) continue;
    // The manual From Inventory count and allocations can refer to the same units.
    if (Math.max(item.qtyFromLocker ?? 0, row.room, row.folder) >= item.qtyRequired!) {
      fulfilled.add(item.id);
    } else if (row.connected && norm(item.lastUpdatedStatus1) === 'inventory') {
      promises.push(item);
    }
  }

  // Inventory without a count is a promise. Only credit matched shelf units
  // held for this exact line after room reservations and competing job holds.
  if (promises.length) {
    const stock = await matchedStock(db, promises.flatMap(i => [i.itemName ?? '', i.modelPartSku ?? '']));
    for (const item of promises) {
      const need = { item: item.itemName ?? '', model: item.modelPartSku };
      const held = stock.reduce((sum, s) => sum + (matchesStock(need, s) ? credited(s, item.id) : 0), 0);
      if (coverage.get(item.id)!.room + held >= item.qtyRequired!) fulfilled.add(item.id);
    }
  }
  return fulfilled;
}
