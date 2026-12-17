import { sql } from 'drizzle-orm';
import { catalogManualIndex } from '@shared/projects/catalog-manuals';
import { productManuals } from '@shared/schema/projects';
import type { Db } from '../db';

// Read once per proposal, before the acceptance transaction. Match on the catalog model and SKU
// behind each product ID, never an editable quote title. Historical documents remain unchanged.
export async function findHandoffManuals(db: Db, tenantId: string, productIds: string[]) {
  const ids = [...new Set(productIds)];
  if (!ids.length) return new Map<string, { id: string }[]>();
  const products = await db.execute(sql`
    SELECT id, manufacturer, model, sku FROM proposals.products
    WHERE tenant_id = ${tenantId} AND id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})
    AND NOT EXISTS (SELECT 1 FROM projects.feature_settings WHERE id IN ('manuals', 'manual_matching') AND NOT enabled)
  `);
  if (!products.rows.length) return new Map<string, { id: string }[]>();
  const library = await db.select({
    id: productManuals.id, name: productManuals.name, matchName: productManuals.matchName,
    fileName: productManuals.fileName, fileUrl: productManuals.fileUrl,
  }).from(productManuals);
  const index = catalogManualIndex(products.rows.map(p => ({
    id: String(p.id), manufacturer: String(p.manufacturer ?? ''), model: String(p.model ?? ''), sku: String(p.sku ?? ''),
  })), library);
  if (index.size) {
    const { manualFileStatuses } = await import('./manual-files');
    const statuses = await manualFileStatuses([...new Set([...index.values()].flat())]);
    for (const [id, entries] of index) index.set(id, entries.filter(m => statuses.get(m.id) !== 'missing'));
  }
  return index;
}

// Add only exact model matches to existing project items. Never remove or reprioritize a technician's links.
export async function linkScopedGuides(db: Db) {
  const { items, itemManuals } = await import('@shared/schema/projects');
  const { scopedGuide, matchesManual } = await import('@shared/projects/catalog-manuals');
  const { manualFileStatuses } = await import('./manual-files');
  const scoped = (await db.select().from(productManuals)).filter(scopedGuide);
  if (!scoped.length) return 0;
  const statuses = await manualFileStatuses(scoped);
  const docs = scoped.filter(m => statuses.get(m.id) !== 'missing');
  return db.transaction(async t => {
    await t.execute(sql`select pg_advisory_xact_lock(724002)`);
    const links = await t.select({ item: itemManuals.itemId, doc: itemManuals.manualId }).from(itemManuals);
    const seen = new Set(links.map(x => x.item + ':' + x.doc));
    const equipment = await t.select({ id: items.id, brand: items.brand, model: items.modelPartSku })
      .from(items).where(sql`${items.brand} is not null and ${items.modelPartSku} is not null`);
    const additions = [];
    for (const item of equipment) {
      const model = item.model?.trim();
      if (!model || !item.brand) continue;
      for (const doc of docs) {
        if (!seen.has(item.id + ':' + doc.id) && matchesManual({manufacturer:item.brand, model, sku:''}, doc)) {
          additions.push({ itemId: item.id, manualId: doc.id });
        }
      }
    }
    for (let start=0; start<additions.length; start+=500) await t.insert(itemManuals).values(additions.slice(start,start+500));
    return additions.length;
  });
}
