import { defaultCatalogHours } from '@shared/proposals/device-labor';
// The drafter's view of the catalog (CNS-041). One search over the ProTech OS catalog (core.products: the product
// list D-Tools filled and ProTech OS now owns; spine SPN-021) plus the priced products of Proposals' own price list
// that are not already in it, so a product Ben priced in either place can be found. Every result carries the price a
// proposal line gets under the pricing rules (UniFi at cost + markup, otherwise the catalog's sell price, else MSRP).
// Products without any price cannot be added: the drafter must ask instead.
import { and, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { products, type Product } from '@shared/schema';
import type { BusinessRules } from '@shared/business-rules';
import { isClientSupplied } from '@shared/proposals/catalogPricing';
import { isUnifiLine, productLinePrice, unifiPrice } from '@shared/proposals/pricing-rules';
import type { Product as PriceListProduct } from '@shared/proposals/schemas';
import type { Db } from '../../db';
import { catalogProduct } from '../../spine/catalog';
import { proposalsContext, proposalsTenant } from '../index';
import { catalogIdentity, normalizePart, partKey } from '@shared/proposals/catalogIdentity';
import { isExcluded } from '../services/catalogExclusions';
import { productImage } from '../services/product-image';
import { mapProduct, type ProductRow } from '../services/repo';
import { searchCatalog as searchPriceList } from '../services/catalog';

export interface CatalogHit {
  productId: string;
  source: 'catalog' | 'pricelist';
  name: string;
  manufacturer: string;
  model: string;
  sku: string;
  category: string;
  description: string;
  /** What one unit sells for on a proposal (cents); null = no price yet, cannot be added. */
  sellPriceCents: number | null;
  msrpCents: number | null;
  costCents: number;
  laborHoursPerUnit: number;
  taxable: boolean;
  imageUrl: string;
  discontinued: boolean;
  rack: { rackUnits: number | null; depthIn: number | null; watts: number | null; poeBudgetW: number | null; networkPorts: number | null } | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
function sellPrice(p: { brand: string; name: string; model: string; sku: string; unitPriceCents: number | null; unitCostCents: number | null; msrpCents: number | null }, rules: BusinessRules): number | null {
  const pp = rules.proposalPricing;
  const msrp = p.msrpCents && p.msrpCents > 0 ? p.msrpCents : null;
  if (isUnifiLine({ kind: 'equipment', manufacturer: p.brand, name: p.name, sku: p.sku, model: p.model }, pp.unifiBrands)) {
    return unifiPrice(p.unitCostCents, pp.unifiMarkupPercent);
  }
  if (p.unitPriceCents && p.unitPriceCents > 0) return p.unitPriceCents;
  return msrp;
}

function fromCatalog(p: Product, rules: BusinessRules): CatalogHit {
  const c = catalogProduct(p);
  return {
    productId: p.id,
    source: 'catalog',
    name: p.name,
    manufacturer: p.brand ?? '',
    model: p.model ?? '',
    sku: p.partNumber ?? p.model ?? '',
    category: p.category ?? '',
    description: (p.shortDescription ?? p.description ?? '').slice(0, 300),
    sellPriceCents: sellPrice({ brand: p.brand ?? '', name: p.name, model: p.model ?? '', sku: p.partNumber ?? '', unitPriceCents: p.unitPriceCents, unitCostCents: p.unitCostCents, msrpCents: p.msrpCents }, rules),
    msrpCents: p.msrpCents && p.msrpCents > 0 ? p.msrpCents : null,
    costCents: p.unitCostCents ?? 0,
    laborHoursPerUnit: defaultCatalogHours({
      id: p.id, name: p.name, manufacturer: p.brand ?? '', model: p.model ?? '', sku: p.partNumber ?? p.model ?? '',
    }, p.laborHours ?? 0),
    taxable: p.isTaxable ?? true,
    imageUrl: productImage(undefined, p.imageUrl),
    discontinued: Boolean(p.isDiscontinued),
    rack: c.rack.rackUnits || c.rack.depthIn || c.rack.watts || c.rack.poeBudgetW || c.rack.networkPorts
      ? { rackUnits: c.rack.rackUnits, depthIn: c.rack.depthIn, watts: c.rack.watts, poeBudgetW: c.rack.poeBudgetW, networkPorts: c.rack.networkPorts }
      : null,
  };
}

function fromPriceList(p: PriceListProduct, rules: BusinessRules, coreImage?: string | null): CatalogHit {
  const priced = p.pricingStatus !== 'needs_price' && (p.priceCents > 0 || isClientSupplied(p));
  return {
    productId: p.id,
    source: 'pricelist',
    name: p.name,
    manufacturer: p.manufacturer,
    model: p.model,
    sku: p.sku,
    category: p.category,
    description: p.description.slice(0, 300),
    sellPriceCents: priced ? productLinePrice(p, rules.proposalPricing) : null,
    msrpCents: null, // Price-list products have no separate MSRP.
    costCents: p.costCents,
    laborHoursPerUnit: defaultCatalogHours(p, p.laborHours),
    taxable: p.taxable,
    imageUrl: productImage(p.imageUrl, coreImage),
    discontinued: false,
    rack: null,
  };
}

/** Prefer Proposals' curated listing, even when a search matched an old core SKU. */
async function resolveCore(rows: Product[], rules: BusinessRules): Promise<CatalogHit[]> {
  if (!rows.length) return [];
  const ctx = proposalsContext();
  const tenantId = await proposalsTenant();
  const entries = rows.map(p => ({ p, identity: catalogIdentity(p.brand ?? '', p.partNumber || p.model || p.name) }));
  const matches = await ctx.db.prepare(
    'SELECT * FROM products WHERE tenant_id = ? AND (core_product_id = ANY(?) OR sku_norm = ANY(?))',
  ).all<ProductRow & { core_product_id?: string }>(tenantId, rows.map(r => r.id), entries.map(r => normalizePart(r.identity.sku)));
  const hits: CatalogHit[] = [];
  for (const { p, identity } of entries) {
    const core = fromCatalog(p, rules);
    const linked = matches.find(r => r.core_product_id === p.id);
    const exact = matches.filter(r => partKey(r.manufacturer, r.sku) === partKey(identity.manufacturer, identity.sku));
    const chosen = linked ?? (exact.length === 1 ? exact[0] : null);
    if (chosen && !chosen.is_active) continue;
    if (chosen) hits.push({ ...fromPriceList(mapProduct(chosen), rules, linked ? core.imageUrl : undefined), rack: core.rack, discontinued: core.discontinued });
    else if (!exact.length && !identity.retired && !isExcluded(identity.manufacturer, identity.sku)) hits.push(core);
  }
  return hits;
}

/** Every word must appear in the name, brand, model, part number or category. */
export async function searchDraftCatalog(db: Db, rules: BusinessRules, input: { query: string; category?: string | null; limit?: number | null }): Promise<CatalogHit[]> {
  const limit = Math.min(Math.max(input.limit ?? 10, 1), 25);
  const words = input.query.trim().split(/\s+/).filter(Boolean).slice(0, 8);
  const conds: SQL[] = [eq(products.isActive, true)];
  for (const w of words) {
    conds.push(or(ilike(products.name, like(w)), ilike(products.brand, like(w)), ilike(products.model, like(w)), ilike(products.partNumber, like(w)), ilike(products.category, like(w)))!);
  }
  if (input.category?.trim()) conds.push(ilike(products.category, like(input.category.trim())));
  const rows = words.length || input.category
    ? await db.select().from(products).where(and(...conds))
      .orderBy(sql`case when lower(${products.model}) = lower(${input.query.trim()}) or lower(${products.partNumber}) = lower(${input.query.trim()}) then 0 else 1 end`, products.isDiscontinued, sql`lower(coalesce(${products.brand}, '') || ' ' || ${products.name})`)
      .limit(limit)
    : [];
  const hits: CatalogHit[] = [];
  const seen = new Set<string>();
  const add = (hit: CatalogHit) => {
    const key = partKey(hit.manufacturer, hit.sku || hit.model || hit.productId);
    if (seen.has(key) || hits.length >= limit) return;
    seen.add(key);
    hits.push(hit);
  };
  for (const hit of await resolveCore(rows, rules)) add(hit);
  if (hits.length < limit && (words.length || input.category?.trim())) {
    const ctx = proposalsContext();
    const tenantId = await proposalsTenant();
    const page = await searchPriceList(ctx.db, tenantId, { q: words.join(' '), category: input.category?.trim() || undefined, limit: limit * 2, pricedOnly: true });
    for (const p of page.products) add(fromPriceList(p, rules));
  }
  return hits;
}

/** One product by the id search_catalog returned (catalog uuid or price-list id), or null when it does not exist. */
export async function draftProduct(db: Db, rules: BusinessRules, productId: string): Promise<CatalogHit | null> {
  if (UUID.test(productId)) {
    const [p] = await db.select().from(products).where(and(eq(products.id, productId), eq(products.isActive, true)));
    if (!p) return null;
    return (await resolveCore([p], rules))[0] ?? null;
  }
  if (!/^[A-Za-z0-9_\-:.]{1,100}$/.test(productId)) return null;
  const ctx = proposalsContext();
  const tenantId = await proposalsTenant();
  // add_line re-reads by the returned price-list id before materializing the quote.
  const p = await ctx.db.prepare(`
    SELECT p.*, c.image_url AS core_image FROM products p
    LEFT JOIN core.products c ON c.id = p.core_product_id AND c.is_active
    WHERE p.tenant_id = ? AND p.id = ? AND p.is_active
  `).get<ProductRow & { core_image: string | null }>(tenantId, productId);
  return p ? fromPriceList(mapProduct(p), rules, p.core_image) : null;
}
