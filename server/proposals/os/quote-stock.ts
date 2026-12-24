import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { LIMITS } from '@shared/proposals/constants';
import { idSchema } from '@shared/proposals/schemas';
import { canRead } from '../../crm/hub';
import { registerTool } from '../../platform/mcp';
import { matchedStock, norm } from '../../purchasing/fulfillment-data';
import { PROTECH_TENANT } from '../services/tenants';

// The editor and assistants use the same read via the existing tools endpoint.
// Return a shared warehouse balance per product, never allocations per quote row.
registerTool({
  name: 'proposals_quote_stock',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  description:
    'Read current sell units for Proposals catalog product IDs. Optional available counts require Inventory read and an exact, unique SKU matching counted warehouse stock. Counts exclude promises and are shared across rows. Omitted means unknown, not zero. Does not reserve stock.',
  input: {
    productIds: z.array(idSchema).min(1).max(LIMITS.quoteLines),
    includeInventory: z.boolean().default(false),
  },
  async handler({ productIds, includeInventory }, { db, principal }) {
    const stock = includeInventory && canRead(principal, 'inventory');
    // The D-Tools mirror defaults unit to ea even for products with an explicit core sell unit.
    const { rows } = await db.execute<{
      productId: string;
      sku: string;
      manufacturer: string;
      model: string;
      unit: string;
      uniqueSku: boolean;
    }>(sql`
      select p.id as "productId", p.sku, p.manufacturer, p.model,
        case when lower(trim(p.unit)) in ('ea', '') then coalesce(nullif(trim(c.sell_unit), ''), trim(p.unit))
             else trim(p.unit) end as unit,
        ${
          stock
            ? sql`not exists (select 1 from proposals.products other where other.tenant_id=p.tenant_id
                        and other.sku_norm=p.sku_norm and other.id<>p.id)`
            : sql`false`
        } as "uniqueSku"
      from proposals.products p left join core.products c on c.id=p.core_product_id
      where p.tenant_id=${PROTECH_TENANT} and p.id in (${sql.join(
        [...new Set(productIds)].map((id) => sql`${id}`),
        sql`,`,
      )})
      order by p.id`);
    // Inventory counts individual devices. Don't convert pairs, reels or measured wire into pieces.
    const counted = (p: (typeof rows)[number]) => p.uniqueSku && /^(ea\.?|each|each \(1 unit\)|pc|piece|unit)$/i.test(p.unit);
    const codes = new Set(
      rows
        .filter(counted)
        .map((p) => norm(p.sku))
        .filter(Boolean),
    );
    const balances = new Map<string, { label: string; quantity: number }>();
    const conflicts = new Set<string>();
    if (codes.size) {
      for (const item of await matchedStock(db, [...codes])) {
        const code = norm(item.barcode);
        if (!codes.has(code)) continue;
        const prior = balances.get(code);
        if (prior && prior.label !== norm(item.name)) conflicts.add(code);
        balances.set(code, { label: norm(item.name), quantity: (prior?.quantity ?? 0) + item.available });
      }
    }
    return rows.map(({ uniqueSku, ...product }) => {
      const code = norm(product.sku);
      const available = uniqueSku && !conflicts.has(code) ? balances.get(code)?.quantity : undefined;
      return available == null ? product : { ...product, available };
    });
  },
});
