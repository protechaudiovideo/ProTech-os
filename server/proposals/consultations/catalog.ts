// The drafter's view of the catalog (CNS-041). One search over the ProTech OS catalog (core.products: the product
// list D-Tools filled and ProTech OS now owns; spine SPN-021) plus the priced products of Proposals' own price list
// that are not already in it, so a product Ben priced in either place can be found. Every result carries the price a
// proposal line gets under the pricing rules (UniFi at MSRP + markup, otherwise the catalog's sell price, else MSRP).
// Products without any price cannot be added: the drafter must ask instead.
import { and, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { products, type Product } from '@shared/schema';
import type { BusinessRules } from '@shared/business-rules';
import { isUnifiLine, unifiPrice } from '@shared/proposals/pricing-rules';
import type { Product as PriceListProduct } from '@shared/proposals/schemas';
import type { Db } from '../../db';
import { catalogProduct } from '../../spine/catalog';
import { proposalsContext, proposalsTenant } from '../index';
import { getProducts } from '../services/repo';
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
const key = (m: string | null | undefined, model: string | null | undefined) => `${(m ?? '').trim().toLowerCase()}|${(model ?? '').trim().toLowerCase().replace(/\s+/g, '')}`;

function sellPrice(p: { brand: string; name: string; model: string; sku: string; unitPriceCents: number | null; msrpCents: number | null }, rules: BusinessRules): number | null {
  const pp = rules.proposalPricing;
  const msrp = p.msrpCents && p.msrpCents > 0 ? p.msrpCents : null;
  if (isUnifiLine({ kind: 'equipment', manufacturer: p.brand, name: p.name, sku: p.sku, model: p.model }, pp.unifiBrands)) {
    const base = msrp ?? (p.unitPriceCents && p.unitPriceCents > 0 ? p.unitPriceCents : null);
    return base === null ? null : unifiPrice(base, pp.unifiMarkupPercent);
  }
  if (p.unitPriceCents && p.unitPriceCents > 0) return p.unitPriceCents;
  return msrp;
}

function fromCatalog(p: Product, rules: BusinessRules, laborHours: number): CatalogHit {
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
    sellPriceCents: sellPrice({ brand: p.brand ?? '', name: p.name, model: p.model ?? '', sku: p.partNumber ?? '', unitPriceCents: p.unitPriceCents, msrpCents: p.msrpCents }, rules),
    msrpCents: p.msrpCents && p.msrpCents > 0 ? p.msrpCents : null,
    costCents: p.unitCostCents ?? 0,
    laborHoursPerUnit: laborHours,
    taxable: p.isTaxable ?? true,
    imageUrl: '',
    discontinued: Boolean(p.isDiscontinued),
    rack: c.rack.rackUnits || c.rack.depthIn || c.rack.watts || c.rack.poeBudgetW || c.rack.networkPorts
      ? { rackUnits: c.rack.rackUnits, depthIn: c.rack.depthIn, watts: c.rack.watts, poeBudgetW: c.rack.poeBudgetW, networkPorts: c.rack.networkPorts }
      : null,
  };
}

function fromPriceList(p: PriceListProduct, rules: BusinessRules): CatalogHit {
  const priced = p.pricingStatus !== 'needs_price' && p.priceCents > 0;
  const unifi = isUnifiLine({ kind: 'equipment', manufacturer: p.manufacturer, name: p.name, sku: p.sku, model: p.model }, rules.proposalPricing.unifiBrands);
  return {
    productId: p.id,
    source: 'pricelist',
    name: p.name,
    manufacturer: p.manufacturer,
    model: p.model,
    sku: p.sku,
    category: p.category,
    description: p.description.slice(0, 300),
    sellPriceCents: priced ? (unifi ? unifiPrice(p.priceCents, rules.proposalPricing.unifiMarkupPercent) : p.priceCents) : null,
    msrpCents: priced && unifi ? p.priceCents : null,
    costCents: p.costCents,
    laborHoursPerUnit: p.laborHours,
    taxable: p.taxable,
    imageUrl: p.imageUrl,
    discontinued: false,
    rack: null,
  };
}

/** Labor hours Proposals' price list has for the same manufacturer + model (the catalog itself has none). */
async function priceListLabor(keys: string[]): Promise<Map<string, number>> {
  if (!keys.length) return new Map();
  const ctx = proposalsContext();
  const tenantId = await proposalsTenant();
  const rows = (await ctx.db.prepare('SELECT manufacturer, model, labor_hours FROM products WHERE tenant_id = ? AND labor_hours > 0').all(tenantId)) as Array<{ manufacturer: string; model: string; labor_hours: number }>;
  const want = new Set(keys);
  const out = new Map<string, number>();
  for (const r of rows) {
    const k = key(r.manufacturer, r.model);
    if (want.has(k) && !out.has(k)) out.set(k, Number(r.labor_hours));
  }
  return out;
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
  const labor = await priceListLabor(rows.map((r) => key(r.brand, r.model)));
  const hits = rows.map((r) => fromCatalog(r, rules, labor.get(key(r.brand, r.model)) ?? 0));
  if (hits.length < limit && words.length) {
    const ctx = proposalsContext();
    const tenantId = await proposalsTenant();
    const page = await searchPriceList(ctx.db, tenantId, { q: words.join(' '), category: undefined, limit: limit - hits.length + 5, pricedOnly: true });
    const seen = new Set(hits.map((h) => key(h.manufacturer, h.model)));
    for (const p of page.products) {
      if (hits.length >= limit) break;
      if (p.model && seen.has(key(p.manufacturer, p.model))) continue;
      hits.push(fromPriceList(p, rules));
    }
  }
  return hits;
}

/** One product by the id search_catalog returned (catalog uuid or price-list id), or null when it does not exist. */
export async function draftProduct(db: Db, rules: BusinessRules, productId: string): Promise<CatalogHit | null> {
  if (UUID.test(productId)) {
    const [p] = await db.select().from(products).where(and(eq(products.id, productId), eq(products.isActive, true)));
    if (!p) return null;
    const labor = await priceListLabor([key(p.brand, p.model)]);
    return fromCatalog(p, rules, labor.get(key(p.brand, p.model)) ?? 0);
  }
  if (!/^[A-Za-z0-9_\-:.]{1,100}$/.test(productId)) return null;
  const ctx = proposalsContext();
  const tenantId = await proposalsTenant();
  const found = await getProducts(ctx.db, tenantId, [productId]);
  const p = found.get(productId);
  return p ? fromPriceList(p, rules) : null;
}
