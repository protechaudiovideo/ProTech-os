import { withPortReview } from '../../catalog-specs/ports';
import { itemPower } from '@shared/rack-power';
import { catalogAliases, catalogBrand, catalogIdentity, normalizePart } from '@shared/proposals/catalogIdentity';
import { LIMITS, type PricingStatus } from '@shared/proposals/constants';
import { CLIENT_SUPPLIED, PER_QUOTE } from '@shared/proposals/catalogPricing';
import { catalogLabor } from '@shared/proposals/crew-plan';
import { productLinePrice } from '@shared/proposals/pricing-rules';
import { rackArtwork } from '@shared/rack-art';
import { isSafeHttpsUrl, productInputSchema, type Product, type ProductInput } from '@shared/proposals/schemas';
import type { DB } from '../db';
import { conflict, fromZod, invalid, notFound } from '../http/errors';
import { newId } from '../ids';
import { mapProduct, type ProductRow } from './repo';

/**
 * Core catalog store: SQL-backed, tenant-scoped, paginated. Search escapes LIKE
 * metacharacters so "%" or "_" in a query match literally.
 */

export const normalizeKey = normalizePart;

// Derive the same per-unit amounts a new quote would copy. Keep the original
// laborHours editable and round-trippable without baking in today's defaults.
export function quoteLabor(p: Product) {
  const line = catalogLabor(p, p.laborHours);
  return { laborHoursPerUnit: line.laborHours, deviceLabor: line.deviceLabor };
}

// This check runs against the current registry for every product, regardless of whether it was
// entered by staff, the estimator, an import or a library addition. Price approval is separate.
type ArtIdentity = Pick<Product, 'name' | 'manufacturer' | 'model' | 'sku' | 'category'>;
export function proposalArtwork(p: Partial<ArtIdentity> & { sourceUrl?: string }) {
  return rackArtwork({ name: p.name, manufacturer: p.manufacturer, model: p.model, sku: p.sku,
    category: p.category, productUrl: p.sourceUrl && isSafeHttpsUrl(p.sourceUrl) ? p.sourceUrl : null });
}

export function equipmentInfo(p: Partial<ArtIdentity> & { sourceUrl?: string; manufacturerSpecs?: Product['manufacturerSpecs'] }) {
  const rackArtwork = proposalArtwork(p);
  return { rackArtwork, power: itemPower(p, rackArtwork.status), manufacturerSpecs: withPortReview(p.manufacturerSpecs) ?? null };
}

export function catalogReadout(p: Product) {
  return { ...p, ...quoteLabor(p), ...equipmentInfo(p) };
}

export function searchTextFor(p: Pick<Product, 'name' | 'sku' | 'manufacturer' | 'model' | 'category' | 'supplier' | 'supplierSku' | 'description'>): string {
  return normalizeKey([p.name, p.sku, p.manufacturer, p.model, p.category, p.supplier, p.supplierSku, p.description.slice(0, 400), ...catalogAliases(p.manufacturer, p.sku)].join(' \u0001 '));
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export interface CatalogQuery {
  q?: string;
  category?: string;
  offset?: number;
  limit?: number;
  /** Exclude needs_price products (agent and AI candidate searches). */
  pricedOnly?: boolean;
  artworkPendingOnly?: boolean;
  specStatus?: 'pending' | 'review' | 'ready';
  pricingStatus?: PricingStatus;
}

export interface CatalogPage {
  products: Product[];
  total: number;
  offset: number;
  limit: number;
  categories?: string[];
}

export async function searchCatalog(db: DB, tenantId: string, query: CatalogQuery): Promise<CatalogPage> {
  const limit = Math.min(Math.max(query.limit ?? LIMITS.catalogPageSize, 1), 200);
  const offset = Math.max(query.offset ?? 0, 0);
  const where: string[] = ['tenant_id = ?', 'is_active'];
  const params: unknown[] = [tenantId];
  const tokens = normalizeKey(query.q ?? '').replace(/\b(?:ubiquiti(?: networks)?|ubiquity|ubnt)\b/g, 'unifi')
    .split(' ')
    .filter(Boolean)
    .slice(0, 12);
  for (const t of tokens) {
    where.push("search_text LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(t)}%`);
  }
  if (query.category) {
    where.push('category = ?');
    params.push(query.category);
  }
  if (query.specStatus) {
    where.push("manufacturer_specs->>'status' = ?");
    params.push(query.specStatus);
  }
  if (query.pricedOnly) where.push("pricing_status != 'needs_price'");
  if (query.pricingStatus) {
    where.push('pricing_status = ?');
    params.push(query.pricingStatus);
  }
  const w = where.join(' AND ');
  if (query.artworkPendingOnly) {
    // The artwork registry cannot be filtered in SQL. Read identities only, then fetch this
    // page inside the original tenant and active-product restrictions.
    const candidates = await db.prepare(
      `SELECT id, name, manufacturer, model, sku, category, source_url AS "sourceUrl" FROM products WHERE ${w} ORDER BY lower(manufacturer), lower(name), id`,
    ).all<ArtIdentity & { id: string; sourceUrl: string }>(...params);
    const pending = candidates.filter(p => proposalArtwork(p).status === 'pending');
    const ids = pending.slice(offset, offset + limit).map(p => p.id);
    const rows = ids.length ? await db.prepare(
      `SELECT * FROM products WHERE ${w} AND id = ANY(?) ORDER BY lower(manufacturer), lower(name), id`,
    ).all<ProductRow>(...params, ids) : [];
    return { products: rows.map(mapProduct), total: pending.length, offset, limit };
  }
  const total = (await db.prepare(`SELECT COUNT(*) AS n FROM products WHERE ${w}`).get(...params) as { n: number }).n;
  const rows = await db
    .prepare(`SELECT * FROM products WHERE ${w} ORDER BY lower(manufacturer), lower(name), id LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as ProductRow[];
  return { products: rows.map(mapProduct), total, offset, limit };
}

export async function catalogCategories(db: DB, tenantId: string): Promise<string[]> {
  return (await db.prepare("SELECT category FROM products WHERE tenant_id = ? AND is_active AND category != '' GROUP BY category ORDER BY lower(category)").all(tenantId) as { category: string }[]).map(
    (r) => r.category,
  );
}

export async function countProducts(db: DB, tenantId: string): Promise<number> {
  return (await db.prepare('SELECT COUNT(*) AS n FROM products WHERE tenant_id = ? AND is_active').get(tenantId) as { n: number }).n;
}

/** Finds an existing product by explicit owned ID, normalized manufacturer+SKU, or an unambiguous unique SKU. */
export async function findExisting(db: DB, tenantId: string, input: { id?: string; manufacturer?: string; sku: string }): Promise<ProductRow | null | 'ambiguous'> {
  if (input.id) {
    const r = await db.prepare('SELECT * FROM products WHERE tenant_id = ? AND id = ?').get(tenantId, input.id) as ProductRow | undefined;
    if (!r) throw notFound(`Product ${input.id}`);
    return r;
  }
  const match = catalogIdentity(input.manufacturer, input.sku);
  const skuNorm = normalizeKey(match.sku);
  const mfrNorm = normalizeKey(match.manufacturer);
  if (mfrNorm === 'unifi') {
    const rows = await db.prepare("SELECT * FROM products WHERE tenant_id = ? AND manufacturer_norm IN ('unifi','ubiquiti','ubiquiti networks','ubiquity','ubnt') AND sku_norm = ? LIMIT 2")
      .all<ProductRow>(tenantId, skuNorm);
    return rows.length > 1 ? 'ambiguous' : rows[0] ?? null;
  }
  if (mfrNorm) {
    return (await db.prepare('SELECT * FROM products WHERE tenant_id = ? AND manufacturer_norm = ? AND sku_norm = ?').get(tenantId, mfrNorm, skuNorm) as ProductRow | undefined) ?? null;
  }
  const rows = await db.prepare('SELECT * FROM products WHERE tenant_id = ? AND sku_norm = ? LIMIT 2').all(tenantId, skuNorm) as ProductRow[];
  if (rows.length === 1) return rows[0];
  if (rows.length > 1) return 'ambiguous';
  return null;
}

async function writeProduct(db: DB, tenantId: string, p: Product, isNew: boolean): Promise<void> {
  const params = {
    id: p.id,
    tenant: tenantId,
    name: p.name,
    sku: p.sku,
    sku_norm: normalizeKey(p.sku),
    manufacturer: p.manufacturer,
    manufacturer_norm: normalizeKey(p.manufacturer),
    model: p.model,
    category: p.category,
    cost: p.costCents,
    price: p.priceCents,
    hours: p.laborHours,
    taxable: p.taxable ? 1 : 0,
    description: p.description,
    image: p.imageUrl,
    source: p.sourceUrl,
    supplier: p.supplier,
    supplier_sku: p.supplierSku,
    unit: p.unit,
    status: p.pricingStatus,
    search: searchTextFor(p),
    created: p.createdAt,
    updated: p.updatedAt,
  };
  try {
    if (isNew) {
      const row = await db.prepare(
        `INSERT INTO products (id, tenant_id, name, sku, sku_norm, manufacturer, manufacturer_norm, model, category, cost_cents, price_cents, labor_hours,
          taxable, description, image_url, source_url, supplier, supplier_sku, unit, pricing_status, search_text, created_at, updated_at)
         VALUES (@id, @tenant, @name, @sku, @sku_norm, @manufacturer, @manufacturer_norm, @model, @category, @cost, @price, @hours,
          @taxable, @description, @image, @source, @supplier, @supplier_sku, @unit, @status, @search, @created, @updated) RETURNING manufacturer_specs`,
      ).get<ProductRow>(params);
      p.manufacturerSpecs = row?.manufacturer_specs;
    } else {
      const row = await db.prepare(
        `UPDATE products SET name=@name, sku=@sku, sku_norm=@sku_norm, manufacturer=@manufacturer, manufacturer_norm=@manufacturer_norm, model=@model,
          category=@category, cost_cents=@cost, price_cents=@price, labor_hours=@hours, taxable=@taxable, description=@description, image_url=@image,
          source_url=@source, supplier=@supplier, supplier_sku=@supplier_sku, unit=@unit, pricing_status=@status, search_text=@search, updated_at=@updated
         WHERE tenant_id=@tenant AND id=@id RETURNING manufacturer_specs`,
      ).get<ProductRow>(params);
      p.manufacturerSpecs = row?.manufacturer_specs;
    }
  } catch (e) {
    // ProTech OS runs on Postgres: a unique violation is code 23505 (SQLite said "UNIQUE constraint failed").
    const pg = e as { code?: string; constraint?: string };
    if ((e instanceof Error && /UNIQUE constraint failed: products/.test(e.message)) || (pg?.code === '23505' && /products/.test(String(pg.constraint ?? '')))) {
      throw conflict(`Another product already uses manufacturer "${p.manufacturer || '(none)'}" and SKU "${p.sku}".`, 'duplicate_product');
    }
    throw e;
  }
}

// A quoted UniFi sell price always starts from unit cost. Preserve review flags on imports.
export function pricedInput(raw: Record<string, unknown>): ProductInput {
  const parsed = productInputSchema.safeParse(raw);
  if (!parsed.success) throw fromZod(parsed.error, 'The product has invalid fields.');
  const product = parsed.data;
  product.manufacturer = catalogBrand(product.manufacturer);
  if (product.supplier === CLIENT_SUPPLIED) {
    if (product.costCents || product.priceCents || product.unit === PER_QUOTE) throw invalid('Client-supplied products require zero cost and selling price.');
    return product;
  }
  if (product.unit === PER_QUOTE) {
    if (product.priceCents) throw invalid('Per-quote products must have a blank catalog price.');
    return { ...product, pricingStatus: 'needs_price' };
  }
  const price = productLinePrice(product);
  if (price === null) return { ...product, pricingStatus: 'needs_price' };
  if (price > LIMITS.unitCentsMax) throw invalid('Selling price exceeds the limit after markup.');
  return { ...product, priceCents: price };
}

/**
 * Upserts one product. `present` lists the fields the caller actually supplied:
 * when updating, omitted fields keep their existing values (an explicit 0 is a
 * value; an omitted/blank field is not). New products without a selling price
 * become needs_price rather than approved free devices.
 */
export async function upsertProduct(
  db: DB,
  tenantId: string,
  raw: Partial<ProductInput> & { sku: string; name?: string },
  present: ReadonlySet<string>,
  now: string,
  insertOnly = false,
): Promise<{ product: Product; added: boolean }> {
  const existing = await findExisting(db, tenantId, { id: raw.id, manufacturer: present.has('manufacturer') ? raw.manufacturer : undefined, sku: raw.sku });
  if (existing === 'ambiguous') throw invalid(`SKU "${raw.sku}" matches several products from different manufacturers. Add the manufacturer to update the right one.`);
  if (!raw.id && catalogIdentity(raw.manufacturer, raw.sku).retired) {
    throw conflict('This listing has been consolidated. Use the current SKU.', 'duplicate_product');
  }
  if (existing && insertOnly) throw conflict('Product already exists. Preview the sheet again.', 'duplicate_product');
  if (existing) {
    const base = mapProduct(existing);
    const merged: Record<string, unknown> = { ...base };
    for (const k of present) if ((raw as Record<string, unknown>)[k] !== undefined) merged[k] = (raw as Record<string, unknown>)[k];
    // A newly supplied reviewed price marks the product verified; a partial sheet without a
    // price keeps the existing status (and therefore any existing approved price).
    if (!present.has('pricingStatus') && present.has('priceCents') && raw.priceCents !== undefined && base.pricingStatus !== 'verified') merged.pricingStatus = 'verified';
    const product: Product = { ...base, ...pricedInput(merged), id: base.id, createdAt: base.createdAt, updatedAt: now };
    await writeProduct(db, tenantId, product, false);
    return { product, added: false };
  }
  if (await countProducts(db, tenantId) >= LIMITS.catalogProducts) {
    throw invalid(`Your catalog is at its ${LIMITS.catalogProducts.toLocaleString()}-product capacity. Existing products can still be updated, but new ones cannot be added.`);
  }
  const input: Record<string, unknown> = {};
  for (const k of present) if ((raw as Record<string, unknown>)[k] !== undefined) input[k] = (raw as Record<string, unknown>)[k];
  if (!present.has('pricingStatus')) input.pricingStatus = present.has('priceCents') && raw.priceCents !== undefined ? 'verified' : 'needs_price';
  delete input.id;
  const product: Product = { ...pricedInput(input), id: newId('pr'), createdAt: now, updatedAt: now };
  await writeProduct(db, tenantId, product, true);
  return { product, added: true };
}

/** Manual product form save (all fields supplied). */
export async function saveProductForm(db: DB, tenantId: string, input: ProductInput, now: string): Promise<{ product: Product; added: boolean }> {
  const present = new Set(Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined));
  if (!input.id && await findExisting(db, tenantId, input)) {
    throw conflict('This product is already in your catalog. Edit the existing listing.', 'duplicate_product');
  }
  if (input.id) {
    const r = await db.prepare('SELECT id FROM products WHERE tenant_id = ? AND id = ?').get(tenantId, input.id);
    if (!r) throw notFound('Product');
  }
  return upsertProduct(db, tenantId, input, present, now);
}
