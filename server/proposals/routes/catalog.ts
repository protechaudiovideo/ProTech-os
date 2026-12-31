// Owned by the catalog slice.
// Catalog search/save/import batches, price-sheet parsing, CSV export, manufacturer library, assets upload/read.
import type { Hono } from 'hono';
import { z } from 'zod';
import { LIMITS, PRICING_STATUSES, type PricingStatus } from '@shared/proposals/constants';
import { badRequest, notFound, tooLarge, unsupportedMedia } from '../http/errors';
import { tx } from '../db';
import { readJson, requireOwner, type AppEnv, type C } from '../http/hono';
import { applyMaintenance, maintenanceBatch } from '../services/catalogMaintenance';
import { readAsset, saveAsset } from '../services/assets';
import { catalogCategories, catalogReadout, searchCatalog } from '../services/catalog';
import { exportCatalogCsv, importBatch, listImports, parsePriceSheet, templateCsv } from '../services/catalogImport';
import { addLibraryProducts, listLibrary } from '../services/library';
import { getProduct } from '../services/repo';

/** Reads a single multipart `file` field, enforcing a byte limit before buffering. */
async function readUpload(c: C, maxBytes: number): Promise<{ name: string; bytes: Uint8Array }> {
  const ct = (c.req.header('content-type') ?? '').toLowerCase();
  if (!ct.startsWith('multipart/form-data')) throw unsupportedMedia('Upload the file as multipart/form-data with a "file" field.');
  const len = Number(c.req.header('content-length') ?? '0');
  if (len && len > maxBytes + 64 * 1024) throw tooLarge(`The upload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  let body: Record<string, unknown>;
  try {
    body = await c.req.parseBody();
  } catch {
    throw badRequest('The upload could not be read.');
  }
  const file = body.file;
  if (!file || typeof file === 'string' || typeof (file as Blob).arrayBuffer !== 'function') throw badRequest('Attach the file in a "file" field.');
  const f = file as File;
  if (f.size > maxBytes) throw tooLarge(`The file exceeds ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  return { name: f.name || 'upload', bytes: new Uint8Array(await f.arrayBuffer()) };
}

export function registerCatalogRoutes(app: Hono<AppEnv>): void {
  /** GET /api/catalog?q=&category=&offset=&limit=&pricing=&pricedOnly=1 → { products, total, offset, limit, categories } */
  // @mcp proposals_catalog
  app.get('/api/catalog', async (c) => {
    const p = requireOwner(c);
    const ctx = c.get('ctx');
    const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0);
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 60) || 60));
    const pricing = c.req.query('pricing');
    const page = await searchCatalog(ctx.db, p.tenantId, {
      q: c.req.query('q') ?? '',
      category: c.req.query('category') || undefined,
      offset,
      limit,
      pricingStatus: pricing && (PRICING_STATUSES as readonly string[]).includes(pricing) ? (pricing as PricingStatus) : undefined,
      pricedOnly: c.req.query('pricedOnly') === '1',
      artworkPendingOnly: c.req.query('artworkPendingOnly') === '1',
    });
    return c.json({ ...page, products: page.products.map(catalogReadout), categories: await catalogCategories(ctx.db, p.tenantId) });
  });

  /** GET /api/catalog/products/:id → owned product (deep links). */
  // @mcp proposals_catalog_product
  app.get('/api/catalog/products/:id', async (c) => {
    const p = requireOwner(c);
    const product = await getProduct(c.get('ctx').db, p.tenantId, c.req.param('id'));
    if (!product) throw notFound('Product');
    return c.json(catalogReadout(product));
  });

  /** POST /api/catalog { products:[≤100], importName?, importId?, pricesReviewed?, final?, totalRows? } → { added, updated, products, importId } */
  // @mcp proposals_catalog_import_preview
  app.post('/api/catalog', async (c) => {
    const p = requireOwner(c);
    const body = await readJson(c, undefined, 2_000_000);
    const result = await importBatch(c.get('ctx'), p, body);
    return c.json({ ...result, products: result.products.map(catalogReadout) });
  });

  /** POST /api/catalog/parse (multipart file) → { format, sheetName?, headers, rows, rowNumbers, rowCount, headerRow } */
  // @mcp skip Bulk copy changes and external photo downloads require review in the catalog editor.
  app.post('/api/catalog/maintenance', async (c) => {
    const principal = requireOwner(c);
    const batch = await readJson(c, maintenanceBatch);
    return c.json(await applyMaintenance(c.get('ctx'), principal, batch));
  });

  // @mcp skip Multipart price sheets stay on the authenticated file endpoint.
  app.post('/api/catalog/parse', async (c) => {
    requireOwner(c);
    const { name, bytes } = await readUpload(c, LIMITS.priceSheetBytes);
    return c.json(await parsePriceSheet(name, bytes));
  });

  // @mcp proposals_catalog_export
  app.get('/api/catalog/export.csv', async (c) => {
    const p = requireOwner(c);
    const { csv, count } = await exportCatalogCsv(c.get('ctx'), p.tenantId);
    const date = c.get('ctx').clock.now().toISOString().slice(0, 10);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="fieldline-catalog-${date}.csv"`);
    c.header('X-Record-Count', String(count));
    return c.body(csv);
  });

  // @mcp proposals_catalog_imports
  app.get('/api/catalog/template.csv', (c) => {
    requireOwner(c);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="fieldline-price-sheet-template.csv"');
    return c.body(templateCsv());
  });

  // @mcp proposals_catalog_imports
  app.get('/api/catalog/imports', async (c) => {
    const p = requireOwner(c);
    return c.json({ imports: await listImports(c.get('ctx'), p.tenantId) });
  });

  // @mcp proposals_catalog_library
  app.get('/api/catalog/library', async (c) => {
    const p = requireOwner(c);
    return c.json({ entries: await listLibrary(c.get('ctx').db, p.tenantId) });
  });

  // @mcp proposals_catalog_library_add
  app.post('/api/catalog/library/add', async (c) => {
    const p = requireOwner(c);
    const ctx = c.get('ctx');
    const { ids } = await readJson(c, z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(50) }));
    const result = await tx(ctx.db, () => addLibraryProducts(ctx.db, p.tenantId, ids, ctx.clock.now().toISOString()));
    return c.json({ ...result, added: result.added.map(catalogReadout) });
  });

  // -------------------------------------------------------------------------
  // Assets (authenticated image uploads)
  // -------------------------------------------------------------------------
  // @mcp skip Keep image bytes on the authenticated multipart endpoint with size and content checks.
  app.post('/api/assets', async (c) => {
    const p = requireOwner(c);
    const { name, bytes } = await readUpload(c, LIMITS.assetBytes);
    return c.json(await saveAsset(c.get('ctx'), p, name, bytes), 201);
  });

  // @mcp proposals_assets
  app.get('/api/assets/:id', async (c) => {
    const p = requireOwner(c);
    const asset = await readAsset(c.get('ctx'), p.tenantId, c.req.param('id'));
    c.header('Content-Type', asset.contentType);
    c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    c.header('Content-Disposition', `inline; filename="${asset.filename}"`);
    c.header('Content-Length', String(asset.bytes.byteLength));
    return c.body(new Uint8Array(asset.bytes));
  });
}
