import { sql, type SQL } from 'drizzle-orm';
import { products } from '@shared/schema';
import { PROTECH_TENANT } from '../proposals/services/tenants';

// The title belongs to the linked SKU. Never join by a similar model or a stock label.
// Keep the underlying name available to the product editor and the original SKU searchable.
export function catalogTitle(core: SQL, proposalName: SQL) {
  return sql<string>`case
    when ${core}.name_override or ${core}.edited_at is not null then ${core}.name
    else coalesce(nullif(trim(${proposalName}), ''),
      case when ${core}.brand <> '' and ${core}.model <> '' and ${core}.part_number <> ''
        and lower(${core}.name) = lower(concat_ws(' ', ${core}.brand, ${core}.model, ${core}.part_number))
        then concat_ws(' ', ${core}.brand, ${core}.model)
        else ${core}.name end)
    end`;
}

export const productTitle = catalogTitle(sql`${products}`, sql`(
  select p.name from proposals.products p
  where p.core_product_id = ${products.id} and p.tenant_id = ${PROTECH_TENANT}
    and p.is_active and p.pricing_status <> 'sample'
)`);
