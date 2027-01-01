import { withPortReview } from '../catalog-specs/ports';
import { itemPower, powerFields } from '@shared/rack-power';
// One product catalog (plan 5.1, SPN-020..023): the D-Tools product list (core.products) carries the rack
// fields Rack Builder needs (rack units, depth, width, watts, weight, PoE, ports, outlets, heat), so Rack
// Builder, Inventory and Proposals share one list. The D-Tools sync never writes these fields.
//   GET   /api/catalog/products?q=&rack=1&page=   search (any of Customers, Rack Builder, Inventory, Proposals view)
//   GET   /api/catalog/products/:id
//   PATCH /api/catalog/products/:id/rack           edit the rack fields (Customers or Rack Builder manage)
//   POST  /api/catalog/rack-prefill                fill empty rack fields from Rack Builder's devices
//   POST  /api/catalog/products                    add a product made in ProTech OS (D-43: the catalog's master after D-Tools)
//   PATCH /api/catalog/products/:id                edit a product's details, prices and labor hours
import { Router, type Request } from 'express';
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { rackArtwork } from '@shared/rack-art';
import { httpsUrlSchema, isSafeHttpsUrl } from '@shared/proposals/schemas';
import { atLeast } from '@shared/modules';
import { products, type Product } from '@shared/schema';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';

export const RACK_FIELDS = ['rackUnits', 'depthIn', 'rackWidth', 'watts', 'weightLb', 'poeBudgetW', 'poeDrawW', 'networkPorts', 'outletCount', 'btuOverride', 'rackMountable'] as const;
export type RackFieldKey = (typeof RACK_FIELDS)[number];

const num = (max: number) => z.number().min(0).max(max).nullable().optional();
const int = (max: number) => z.number().int().min(0).max(max).nullable().optional();
export const rackFieldsInput = z.object({
  rackUnits: num(60),
  depthIn: num(100),
  rackWidth: z.enum(['full', 'half']).nullable().optional(),
  watts: num(100_000),
  weightLb: num(2_000),
  poeBudgetW: num(10_000),
  poeDrawW: num(1_000),
  networkPorts: int(1_000),
  outletCount: int(200),
  btuOverride: num(1_000_000),
  rackMountable: z.boolean().nullable().optional(),
}).strict();

const CATALOG_MODULES = ['crm', 'rackbuilder', 'inventory', 'proposals'] as const;
function canReadCatalog(p: Principal) {
  return CATALOG_MODULES.some((m) => atLeast(p.access[m] ?? 'none', 'view'));
}
export function canEditRackFields(p: Principal) {
  return p.access.crm === 'manage' || p.access.rackbuilder === 'manage';
}
/** Adding and editing products, prices and dealer cost (D-43, DTM-041): Customers or Proposals manage (admins have both). */
export function canEditCatalog(p: Principal) {
  return p.isAdmin || p.access.crm === 'manage' || p.access.proposals === 'manage';
}

const cents = z.number().int().min(0).max(100_000_000).nullable().optional();
const opt = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));
export const productInput = z.object({
  name: z.string().trim().min(1, 'Name the product').max(300),
  brand: opt(120), model: opt(120), partNumber: opt(120), category: opt(200), supplier: opt(120), sellUnit: opt(40),
  productUrl: httpsUrlSchema.nullable().optional(),
  shortDescription: opt(500), description: opt(10_000),
  msrpCents: cents, unitPriceCents: cents, unitCostCents: cents,
  laborHours: z.number().min(0).max(1_000).nullable().optional(),
  isTaxable: z.boolean().nullable().optional(), isActive: z.boolean().optional(), isDiscontinued: z.boolean().nullable().optional(),
  imageUrl: z.string().trim().max(2_000).refine((v) => v === '' || /^https:\/\//.test(v), 'Images must be https links').nullable().optional().transform((v) => (v ? v : null)),
}).strict();

/** A product with its sell price, dealer cost and labor hours, for people who may edit the catalog. */
export function catalogProductFull(p: Product) {
  return { ...catalogProduct(p), unitPriceCents: p.unitPriceCents, unitCostCents: p.unitCostCents, laborHours: p.laborHours, sellUnit: p.sellUnit, isTaxable: p.isTaxable, description: p.description, editedAt: p.editedAt };
}

// Derive from the same model registry as the rack. This includes D-Tools inserts, prefill
// and earlier products. A catalog photo, verified price or client-supplied flag cannot approve art.
const artColumns = {
  id: products.id, name: products.name, brand: products.brand, model: products.model, partNumber: products.partNumber,
  category: products.category, rackUnits: products.rackUnits, rackMountable: products.rackMountable, productUrl: products.productUrl,
};
function productArtwork(p: Pick<Product, keyof typeof artColumns>) {
  return rackArtwork({ name: p.name, brand: p.brand, model: p.model, sku: p.partNumber, category: p.category,
    rackUnits: p.rackUnits, rackMountable: p.rackMountable, productUrl: p.productUrl && isSafeHttpsUrl(p.productUrl) ? p.productUrl : null });
}

/** A catalog product for any role: no dealer cost (field users see MSRP only). */
export function catalogProduct(p: Product) {
  const rackArtwork = productArtwork(p);
  const input = { ...p, sku: p.partNumber };
  const power = itemPower(input, rackArtwork.status);
  return {
    id: p.id, name: p.name, brand: p.brand, model: p.model, partNumber: p.partNumber, category: p.category, shortDescription: p.shortDescription,
    supplier: p.supplier, productUrl: p.productUrl, msrpCents: p.msrpCents, imageUrl: p.imageUrl, isActive: p.isActive, isDiscontinued: p.isDiscontinued, dtoolsId: p.dtoolsId,
    rackArtwork, power, manufacturerSpecs: withPortReview(p.manufacturerSpecs),
    rack: {
      rackUnits: p.rackUnits, depthIn: p.depthIn, rackWidth: p.rackWidth as 'full' | 'half' | null, watts: power ? powerFields(input).watts : p.watts, weightLb: p.weightLb,
      poeBudgetW: p.poeBudgetW, poeDrawW: p.poeDrawW, networkPorts: p.networkPorts, outletCount: p.outletCount, btuOverride: p.btuOverride,
      rackMountable: p.rackMountable, source: p.rackFieldsSource, updatedAt: p.rackFieldsUpdatedAt,
    },
  };
}

const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;

export async function searchCatalog(db: Db, opts: { q?: string; rackOnly?: boolean; artworkPendingOnly?: boolean; specStatus?: 'pending' | 'review' | 'ready'; page?: number; pageSize?: number }) {
  const conds: SQL[] = [eq(products.isActive, true)];
  if (opts.q) conds.push(or(ilike(products.name, like(opts.q)), ilike(products.brand, like(opts.q)), ilike(products.model, like(opts.q)), ilike(products.partNumber, like(opts.q)), ilike(products.category, like(opts.q)), ilike(products.supplier, like(opts.q)))!);
  if (opts.specStatus) conds.push(sql`${products.manufacturerSpecs}->>'status' = ${opts.specStatus}`);
  if (opts.rackOnly) conds.push(or(eq(products.rackMountable, true), sql`${products.rackUnits} > 0`)!);
  const pageSize = opts.pageSize ?? 50;
  const page = opts.page ?? 1;
  const where = and(...conds);
  const order = asc(sql`lower(coalesce(${products.brand}, '') || ' ' || coalesce(${products.model}, '') || ' ' || ${products.name})`);
  const start = (page - 1) * pageSize;
  if (opts.artworkPendingOnly) {
    // Filter before paging, including shelf equipment without a rack height. Read the full product
    // only for visible IDs. Keep the normal search on SQL pagination.
    const candidates = await db.select(artColumns).from(products).where(where).orderBy(order, products.id);
    const pending = candidates.filter(p => productArtwork(p).status === 'pending');
    const ids = pending.slice(start, start + pageSize).map(p => p.id);
    const rows = ids.length ? await db.select().from(products).where(and(where, inArray(products.id, ids))).orderBy(order, products.id) : [];
    return { items: rows.map(catalogProduct), total: pending.length, page, pageSize };
  }
  const rows = await db.select().from(products).where(where).orderBy(order, products.id).limit(pageSize).offset(start);
  const [{ total }] = (await db.select({ total: sql<number>`count(*)::int` }).from(products).where(where)) as [{ total: number }];
  return { items: rows.map(catalogProduct), total, page, pageSize };
}

/**
 * Fills empty rack fields from Rack Builder's device list where manufacturer + model match the product's
 * brand + model (case and spacing ignored). Reads rackbuilder.devices only; never overwrites a product
 * whose rack fields were already set. Safe to run again.
 */
export async function prefillRackFieldsFromRackBuilder(db: Db): Promise<{ filled: number }> {
  const res = await db.execute(sql`
    update core.products p set
      rack_units = d.ru, depth_in = d.depth_in, rack_width = d.width, watts = d.watts, weight_lb = d.weight_lb,
      poe_budget_w = d.poe_budget_w, poe_draw_w = d.poe_draw_w, network_ports = d.network_ports, outlet_count = d.outlet_count,
      btu_override = d.btu_override, rack_mountable = d.rack_mountable, rack_fields_source = 'rackbuilder', rack_fields_updated_at = now()
    from rackbuilder.devices d
    where p.rack_fields_source is null and d.archived = false
      and p.brand is not null and p.model is not null
      and lower(btrim(regexp_replace(d.manufacturer, '\\s+', ' ', 'g'))) = lower(btrim(regexp_replace(p.brand, '\\s+', ' ', 'g')))
      and lower(btrim(regexp_replace(d.model, '\\s+', ' ', 'g'))) = lower(btrim(regexp_replace(p.model, '\\s+', ' ', 'g')))`);
  return { filled: res.rowCount ?? 0 };
}

export function versionedProduct(row: Product) {
  // An illustration release is not an edit to the product record.
  const { rackArtwork, power, manufacturerSpecs, ...product } = catalogProduct(row);
  // Derived evidence never masks a concurrent change to the saved power field.
  const saved = { ...product, rack: { ...product.rack, watts: row.watts } };
  return { ...product, rackArtwork, power, manufacturerSpecs, nameOverride: row.nameOverride, version: sha256(JSON.stringify([saved, row.updatedAt, row.editedAt])) };
}

export async function createProduct(db: Db, req: Request, body: Partial<z.infer<typeof productInput>> & { name: string }, requestId?: string) {
  const p = currentPrincipal(req);
  if (!canEditCatalog(p)) throw forbidden();
  // A per-actor key prevents duplicate inserts, even on concurrent retries.
  const h = requestId && sha256(['catalog.create', p.userId, requestId.toLowerCase()].join(':'));
  const id = h ? [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16), 'a' + h.slice(17, 20), h.slice(20, 32)].join('-') : undefined;
  return db.transaction(async tx => {
    const [row] = await tx.insert(products).values({ ...body, id, isActive: body.isActive ?? true, editedAt: new Date(), editedById: p.userId })
      .onConflictDoNothing({ target: products.id }).returning();
    if (!row) {
      if (!id) throw conflict('Product already exists.');
      const [old] = await tx.select().from(products).where(eq(products.id, id));
      if (!old || old.editedById !== p.userId || Object.entries(body).some(([k, v]) => old[k as keyof Product] !== v))
        throw conflict('This request already created a different or changed product.');
      return { row: old, replayed: true };
    }
    await audit(tx, req, { module: 'crm', action: 'product.created', entity: 'product', entityId: row.id, after: { name: row.name, brand: row.brand, model: row.model } });
    return { row, replayed: false };
  });
}

type ProductEdit = { kind: 'rack'; body: z.infer<typeof rackFieldsInput> }
  | { kind: 'metadata'; body: Partial<z.infer<typeof productInput>>; preserveSourceUpdates?: boolean };

export async function editProduct(db: Db, req: Request, id: string, edit: ProductEdit, expectedVersion?: string) {
  const p = currentPrincipal(req);
  if (!(edit.kind === 'rack' ? canEditRackFields(p) : canEditCatalog(p))) throw forbidden();
  const nameOnly = edit.kind === 'metadata' && edit.preserveSourceUpdates === true;
  if (nameOnly && (!expectedVersion || !edit.body.name || Object.keys(edit.body).length !== 1)) {
    throw badRequest('preserveSourceUpdates requires an expectedVersion and only a name change.');
  }
  return db.transaction(async tx => {
    const [before] = await tx.select().from(products).where(eq(products.id, id)).for('update');
    if (!before) throw notFound();
    if (expectedVersion && versionedProduct(before).version !== expectedVersion) throw conflict('Product changed. Read it again before editing.');
    // Sourcing and opt-in title edits preserve existing ownership, including an earlier D-43 edit.
    const sourcingOnly = Object.keys(edit.body).every(key => key === 'supplier' || key === 'productUrl');
    // The rack size form sends every field. Don't turn an unchanged model
    // default into a permanent wattage override when another field changes.
    const keepDefault = edit.kind === 'rack' && before.watts == null && edit.body.watts != null
      && edit.body.watts === catalogProduct(before).rack.watts;
    const values = edit.kind === 'rack'
      ? { ...edit.body, ...(keepDefault ? { watts: null } : {}), rackFieldsSource: 'manual', rackFieldsUpdatedAt: new Date() }
      : {
          ...edit.body,
          ...(edit.body.supplier !== undefined ? { supplierOverride: true } : {}),
          ...(nameOnly ? { nameOverride: true } : {}),
          ...(sourcingOnly || nameOnly ? {} : { editedAt: new Date(), editedById: p.userId }),
          updatedAt: new Date(),
        };
    const [row] = await tx.update(products).set(values).where(eq(products.id, id)).returning();
    if (!row) throw notFound();
    if (edit.kind === 'rack') {
      await audit(tx, req, { module: 'crm', action: 'product.rack_fields', entity: 'product', entityId: id, before: catalogProduct(before).rack, after: catalogProduct(row).rack });
    } else {
      const after = nameOnly ? { name: row.name, nameOverride: row.nameOverride } : edit.body;
      await audit(tx, req, { module: 'crm', action: 'product.updated', entity: 'product', entityId: id,
        before: Object.fromEntries(Object.keys(after).map(k => [k, before[k as keyof Product]])), after });
    }
    return row;
  });
}

export function catalogRoutes(db: Db) {
  const r = Router();

  // @mcp crm_search_catalog
  r.get('/products', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canReadCatalog(p)) throw forbidden();
    const q = z.object({ q: z.string().trim().max(100).optional(), rack: z.enum(['0', '1']).optional(), artworkPendingOnly: z.enum(['0', '1']).optional(), page: z.coerce.number().int().min(1).default(1) }).parse(req.query);
    res.json({ ...(await searchCatalog(db, { q: q.q, rackOnly: q.rack === '1', artworkPendingOnly: q.artworkPendingOnly === '1', page: q.page })), canEditRack: canEditRackFields(p) });
  });

  // @mcp crm_catalog_product
  r.get('/products/:id', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canReadCatalog(p)) throw forbidden();
    const [row] = await db.select().from(products).where(eq(products.id, uuidParam.parse(req.params.id)));
    if (!row) throw notFound();
    res.json(catalogProduct(row));
  });

  // @mcp crm_update_catalog_rack
  r.patch('/products/:id/rack', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canEditRackFields(p)) throw forbidden('Changing rack sizes needs Customers or Rack Builder manage.');
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(rackFieldsInput, req);
    res.json(catalogProduct(await editProduct(db, req, id, { kind: 'rack', body })));
  });

  // @mcp crm_create_catalog_product
  r.post('/products', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canEditCatalog(p)) throw forbidden('Adding products needs Customers or Proposals manage.');
    const body = parseBody(productInput, req);
    res.status(201).json(catalogProductFull((await createProduct(db, req, body)).row));
  });

  // @mcp crm_update_catalog_product
  r.patch('/products/:id', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canEditCatalog(p)) throw forbidden('Changing products needs Customers or Proposals manage.');
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(productInput.partial(), req);
    res.json(catalogProductFull(await editProduct(db, req, id, { kind: 'metadata', body })));
  });

  r.post('/rack-prefill', async (req, res) => {
    const p = currentPrincipal(req);
    if (!canEditRackFields(p)) throw forbidden();
    const result = await prefillRackFieldsFromRackBuilder(db);
    await audit(db, req, { module: 'crm', action: 'product.rack_prefill', after: result });
    res.json(result);
  });

  return r;
}
