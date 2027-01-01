import { inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { catalogIdentity, partKey } from '@shared/proposals/catalogIdentity';
import { products, type Product } from '@shared/schema';
import { upsertProduct } from '../crm/dtools-sync';
import type { Db } from '../db';
import { unseal } from '../lib/seal';
import { isExcluded } from '../proposals/services/catalogExclusions';

type Result = 'created' | 'updated' | 'unchanged' | 'review';
const text = z.string().refine(s => !s.includes('\0')).nullish();
const price = z.number().refine(n => Number.isSafeInteger(Math.round(n * 100))).nullish();
const product = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  name: text, brand: text, model: text, partNumber: text, upcBarcode: text,
  category: text, supplier: text, system: text, sellUnit: text, shortDescription: text, description: text,
  unitPrice: price, unitCost: price, msrp: price,
  isActive: z.boolean().nullable().optional(), isTaxable: z.boolean().nullable().optional(),
  isClientSupplied: z.boolean().nullable().optional(), isStockItem: z.boolean().nullable().optional(),
  isDiscontinued: z.boolean().nullable().optional(),
  modifiedDate: text.refine(s => !s || Number.isFinite(Date.parse(s))),
  images: z.array(z.object({ url: text, isDefault: z.boolean().nullish() })).nullish(),
  laborItems: z.array(z.object({ time: z.number().nonnegative().nullish() })).nullish(),
});
type Source = z.infer<typeof product>;
type Identity = Pick<Source, 'brand' | 'model' | 'partNumber' | 'upcBarcode' | 'name'>;

// Similar SKUs are a reason to pause, never authority to link two IDs.
function keys(p: Identity) {
  const result = new Set<string>();
  const upc = p.upcBarcode?.trim();
  if (upc && /^\d{8,}$/.test(upc) && !/^0+$/.test(upc)) result.add('upc:' + upc);
  for (const s of [p.partNumber, p.model]) {
    if (!s?.trim()) continue;
    const { manufacturer, sku } = catalogIdentity(p.brand ?? '', s);
    result.add('part:' + partKey(manufacturer, sku).replace(/[ -]/g, ''));
  }
  if (p.name?.trim()) result.add('name:' + partKey(p.brand ?? '', p.name));
  return result;
}

function aliasMatches(sealed: string, incoming: Source) {
  try {
    const old = product.safeParse(unseal(sealed, null));
    if (!old.success || old.data.id !== incoming.id) return false;
    const previous = keys(old.data);
    return [...keys(incoming)].some(k => previous.has(k));
  } catch {
    return false;
  }
}

function dollars(value: number | null | undefined) {
  return value == null ? null : value / 100;
}

// The shared writer expects a full product. Missing source fields must not
// erase a price, flip an inactive SKU on, or discard an image on a partial read.
function fields(row: Source, before?: Product) {
  const image = row.images?.find(i => i.isDefault)?.url ?? row.images?.[0]?.url;
  return {
    id: row.id, modifiedDate: row.modifiedDate, laborItems: row.laborItems,
    brand: row.brand?.trim() || before?.brand, model: row.model?.trim() || before?.model,
    name: row.name?.trim() || before?.name, partNumber: row.partNumber?.trim() || before?.partNumber,
    category: row.category ?? before?.category, supplier: row.supplier ?? before?.supplier,
    system: row.system ?? before?.system, sellUnit: row.sellUnit ?? before?.sellUnit,
    shortDescription: row.shortDescription ?? before?.shortDescription, description: row.description ?? before?.description,
    upcBarcode: row.upcBarcode ?? before?.upc,
    unitPrice: row.unitPrice ?? dollars(before?.unitPriceCents), msrp: row.msrp ?? dollars(before?.msrpCents),
    unitCost: row.unitCost ?? dollars(before?.unitCostCents),
    isActive: row.isActive ?? before?.isActive, isTaxable: row.isTaxable ?? before?.isTaxable ?? undefined,
    isStockItem: row.isStockItem ?? before?.isStockItem ?? undefined,
    isClientSupplied: row.isClientSupplied ?? before?.isClientSupplied ?? undefined,
    isDiscontinued: row.isDiscontinued ?? before?.isDiscontinued ?? undefined,
    images: [{ url: image && /^https:\/\//i.test(image) ? image : before?.imageUrl }],
  };
}

/** One validated directory page. The sync's separate sealed mirror retains every
 * source payload, including conflicts. Never edit proposal lines or rack fields. */
export async function applyProducts(db: Db, rows: Record<string, unknown>[]): Promise<Result[]> {
  if (!rows.length) return [];
  const input = rows.map(raw => product.safeParse(raw).data);
  const ids = input.flatMap(p => p ? [p.id] : []);
  if (!ids.length) return rows.map(() => 'review');
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of rows) {
    if (typeof id !== 'string') continue;
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }

  // A typical run is mostly unchanged pages. Read their stamps in one
  // statement without taking the catalog write lock or pulling full details.
  if (!duplicates.size && input.every(p => p?.modifiedDate)) {
    const current = await db.select({ id: products.dtoolsId, modified: products.dtoolsModifiedAt })
      .from(products).where(sql`${inArray(products.dtoolsId, ids)} and not exists (
        select 1 from core.dtools_product_sources a where a.source_id = ${products.dtoolsId}
      )`);
    const stamps = new Map(current.map(p => [p.id, p.modified?.getTime()]));
    if (input.every(p => p?.modifiedDate && stamps.get(p.id) === Date.parse(p.modifiedDate)
      && [p.name, p.model, p.partNumber].some(s => s?.trim()))) return rows.map(() => 'unchanged');
  }

  return db.transaction(async tx => {
    // Serialize the identity check and write with catalog edits and approved
    // alias linking. No external calls or waits for source pages under this lock.
    await tx.execute(sql`lock table core.products, core.dtools_product_sources in share row exclusive mode`);
    const linked = await tx.select({
      id: products.dtoolsId, modified: products.dtoolsModifiedAt, edited: products.editedAt,
    }).from(products).where(inArray(products.dtoolsId, ids));
    const direct = new Map(linked.map(p => [p.id, p]));
    const aliases = new Map((await tx.execute<{ source_id: string; sealed: string }>(
      sql`select source_id,sealed from core.dtools_product_sources where source_id = any(${sql.param(ids)}::text[])`,
    )).rows.map(a => [a.source_id, a.sealed]));

    const results: Result[] = rows.map(() => 'review');
    const pending = new Map<number, Source>();
    input.forEach((p, i) => {
      if (!p || duplicates.has(p.id) || ![p.name, p.model, p.partNumber].some(s => s?.trim())) return;
      const existing = direct.get(p.id);
      const alias = aliases.get(p.id);
      if (alias !== undefined) {
        if (!existing && aliasMatches(alias, p)) results[i] = 'unchanged';
        return;
      }
      if (existing) {
        if (!p.modifiedDate) {
          if (!existing.modified && !existing.edited) pending.set(i, p);
          return;
        }
        const stamp = Date.parse(p.modifiedDate);
        if (existing.modified?.getTime() === stamp) { results[i] = 'unchanged'; return; }
        if (existing.edited || (existing.modified && existing.modified.getTime() > stamp)) return;
      }
      if ([p.model, p.partNumber, p.name].some(s => s && (
        isExcluded(p.brand ?? '', s) || catalogIdentity(p.brand ?? '', s).retired
      ))) return;
      pending.set(i, p);
    });
    if (!pending.size) return results;

    const identities = new Map<string, Set<string | null>>();
    const track = (item: Identity, id: string | null) => {
      for (const k of keys(item)) {
        if (!identities.has(k)) identities.set(k, new Set());
        identities.get(k)!.add(id);
      }
    };
    const catalog = await tx.select({
      id: products.dtoolsId, name: products.name, brand: products.brand, model: products.model,
      partNumber: products.partNumber, upcBarcode: products.upc,
    }).from(products);
    for (const p of catalog) track(p, p.id);
    for (const p of pending.values()) track(p, p.id);

    const changed = [...pending.values()].filter(p => direct.has(p.id)).map(p => p.id);
    const existing = new Map((changed.length ? await tx.select().from(products)
      .where(inArray(products.dtoolsId, changed)) : []).map(p => [p.dtoolsId, p]));
    for (const [index, p] of pending) {
      const prev = existing.get(p.id);
      const values = fields(p, prev);
      // Without a source clock a repeat may verify an exact match, but
      // must never replace stored values with potentially older data.
      if (prev && !p.modifiedDate) {
        const { id, laborItems, images, modifiedDate, upcBarcode, msrp, unitCost, unitPrice, ...metadata } = p;
        const seconds = laborItems?.reduce((n, l) => n + (l.time ?? 0), 0) ?? 0;
        const samePrice = (n?: number | null, cents?: number | null) => n == null || Math.round(n * 100) === cents;
        if (Object.entries(metadata).every(([key, value]) => value == null ||
          (typeof value === 'string' ? value.trim() || null : value) === prev[key as keyof Product])
          && (upcBarcode == null || upcBarcode.trim() === prev.upc)
          && samePrice(msrp, prev.msrpCents) && samePrice(unitCost, prev.unitCostCents)
          && samePrice(unitPrice, prev.unitPriceCents) && values.images[0].url === prev.imageUrl
          && (!seconds || Math.round(seconds / 36) / 100 === prev.laborHours)) results[index] = 'unchanged';
        continue;
      }
      const previous = prev && keys({ ...prev, upcBarcode: prev.upc });
      if ([...keys(values)].some(k => !previous?.has(k) &&
        [...(identities.get(k) ?? [])].some(id => id !== p.id))) continue;
      const counts = { productsCreated: 0, productsUpdated: 0 };
      if (await upsertProduct(tx, values, counts) === 'review') continue;
      results[index] = counts.productsCreated ? 'created' : counts.productsUpdated ? 'updated' : 'unchanged';
    }
    return results;
  });
}
