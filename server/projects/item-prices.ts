import { sql } from 'drizzle-orm';
import type { Request } from 'express4';
import type { Item, ProjectWithStats } from '@shared/schema/projects';
import { isClientSupplied } from '@shared/projects/equipment-status';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { archivedEquipmentForItem } from './archived-equipment';

// Projects "manage" is also called "admin" in the ported app. Only the OS
// administrator may see prices. The HTTP and MCP adapters set this principal.
export function canSeeProjectPrices(req: Request) {
  const principal = (req as Request & { principal?: Principal }).principal;
  return principal?.isAdmin === true && principal.via !== 'device';
}

export function visibleProject(req: Request, project: ProjectWithStats) {
  if (canSeeProjectPrices(req)) return project;
  const { totalCost, ...visible } = project;
  return visible;
}

export function visibleItem(req: Request, item: Item) {
  if (canSeeProjectPrices(req)) return item;
  const { costPerUnit, discount, extendedCost, ...visible } = item;
  return visible;
}

export function priceField(key: string) {
  return /^(cost(perunit)?(msrp)?|discount|extendedcost|totalcost|msrp(cents)?|ourcost(cents)?|unitcost(cents)?)$/i.test(key.replace(/[^a-z]/gi, ''));
}

function cents(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function dollarsToCents(value: unknown) {
  return typeof value === 'number' && value >= 0 ? cents(Math.round(value * 100)) : null;
}

// The accepted line is frozen independently of later catalog changes. Only
// bring back the two amounts and the exact product link for missing fields.
async function signedLine(db: Db, item: Item) {
  const { rows } = await db.execute<{
    msrp: unknown; cost: unknown; product: string | null;
  }>(sql`
    select line->'msrpCents' as msrp, line->'costCents' as cost, product.core_product_id as product
    from core.engineering_material_links link
    join proposals.job_handoffs h on h.quote_id = link.quote_id and h.materials_project_id = ${item.projectId}
    join projects.projects m on m.id = h.materials_project_id and m.core_project_id = h.core_project_id
    join proposals.projects p on p.id = h.project_id and p.tenant_id = h.tenant_id
      and p.quote_id = h.quote_id and p.core_project_id = h.core_project_id
    cross join lateral jsonb_array_elements(p.contract_quote::jsonb->'lines') line
    left join proposals.products product on product.tenant_id = h.tenant_id and product.id = line->>'productId'
    where link.item_id = ${item.id} and line->>'id' = link.line_id
    limit 2
  `);
  return rows.length === 1 ? rows[0] : undefined;
}

async function catalogPrices(db: Db, item: Item, coreId?: string | null, dtoolsId?: unknown) {
  const brand = item.brand?.trim().toLowerCase();
  const sku = item.modelPartSku?.trim().toLowerCase();
  const sourceId = typeof dtoolsId === 'string' ? dtoolsId.trim() : '';
  if (!coreId && !sourceId && (!brand || !sku)) return;
  const match = coreId ? sql`id = ${coreId}` : sourceId ? sql`dtools_id = ${sourceId}` : sql`
    is_active and lower(trim(brand)) = ${brand}
    and ${sku} in (lower(trim(part_number)), lower(trim(model)), lower(trim(upc)))`;
  const { rows } = await db.execute<{ msrp: string | null; cost: string | null }>(sql`
    select msrp_cents as msrp, unit_cost_cents as cost from core.products where ${match} limit 2
  `);
  return rows.length === 1 ? rows[0] : undefined;
}

// cost_per_unit on older imports sometimes holds MSRP or selling price.
// Never reuse it as a verified price, or substitute a selling price for MSRP.
export async function adminItemPrices(db: Db, item: Item) {
  const signed = await signedLine(db, item);
  const archived = signed ? undefined : await archivedEquipmentForItem(db, item);
  const msrp = signed ? cents(signed.msrp) : dollarsToCents(archived?.msrp);
  const cost = signed ? cents(signed.cost) : dollarsToCents(archived?.unitCost);
  const supplied = isClientSupplied(item.lastUpdatedStatus1, item.whoSuppliesItem);
  const product = msrp === null || (!supplied && cost === null)
    ? await catalogPrices(db, item, signed?.product, archived?.catalogId) : undefined;
  return {
    msrpCents: msrp ?? (product?.msrp == null ? null : cents(Number(product.msrp))),
    ourCostCents: supplied ? 0 : cost ?? (product?.cost == null ? null : cents(Number(product.cost))),
  };
}
