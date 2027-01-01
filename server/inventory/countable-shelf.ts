import { sql } from "drizzle-orm";

/** A warehouse row suitable for a quantity deduction or its reversal.
 * Use with inventory.items as it and inventory.locations as loc.
 */
export const countableShelf = sql`(
  loc.type='warehouse' and lower(trim(loc.name)) <> 'projects'
  and it.is_ordered is not true and it.source_item_id is null
  and (it.project_status is null or it.project_status='inventory')
  and it.category <> 'wire' and it.wire_length_ft is null and it.low_stock_length_ft is null
  and (it.category <> 'consumable' or it.sundry_tracking_mode='quantity')
)`;
