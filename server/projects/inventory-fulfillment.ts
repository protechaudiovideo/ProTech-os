import { sql } from 'drizzle-orm';
import { isClientSupplied } from '@shared/projects/equipment-status';
import type { Item } from '@shared/schema/projects';
import type { Db } from '../db';

// This is purchasing coverage only. Replacing the delivery status would release
// Inventory's promise and interfere with the later physical stock deduction.
export async function inventoryFulfillment(db: Db, items: Item[]) {
  const fulfilled = new Set<string>();
  const candidates: Item[] = [];
  for (const item of items) {
    if ((item.qtyRequired ?? 0) <= 0 || (item.qtyOrdered ?? 0) !== 0) continue;
    const status = (item.lastUpdatedStatus1 ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!isClientSupplied(status, item.whoSuppliesItem) &&
        ['', '-', '- -', 'not ordered', 'inventory', 'from inventory', 'in stock', 'locker', 'from locker'].includes(status)) {
      candidates.push(item);
    }
  }
  if (!candidates.length) return fulfilled;

  // Read all lines together. A request or a PO can precede the Projects
  // quantity update. Never expose purchasing, cost or other job details.
  const { rows } = await db.execute<{ id: string; room: number; folder: number; staged: number }>(sql`
    with connection as (select exists (
      select 1 from projects.feature_settings where id='inventory_app' and enabled
    ) as connected)
    select i.id,
      coalesce((select max(d.requested_qty) from inventory.project_inventory_deductions d
        where d.project_item_id=i.id and d.project_id=i.project_id and d.result='applied'
          and d.to_status='Staged' and d.restored_at is null),0)::int as staged,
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
  for (const item of candidates) {
    const row = coverage.get(item.id);
    if (!row) continue;
    // On an Inventory line qtyFromLocker is the requested pull quantity.
    // Other legacy lines can record an actual locker transfer. The same units
    // can appear in more than one source, so never add the quantities together.
    const locker = item.lastUpdatedStatus1?.trim().toLowerCase() === 'inventory' ? 0 : item.qtyFromLocker ?? 0;
    if (Math.max(locker, row.room, row.folder, row.staged) >= item.qtyRequired!) {
      fulfilled.add(item.id);
    }
  }
  return fulfilled;
}
