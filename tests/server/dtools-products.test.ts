import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { products } from '@shared/schema';
import { applyProducts } from '../../server/dtools/products';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { db, resetDb } from './helpers';

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

const base = {
  id: 'src1', name: 'Speaker', model: 'S5', brand: 'Test',
  unitPrice: 379.95, unitCost: 112, laborItems: [{ time: 1800 }],
  isActive: false, modifiedDate: '2026-10-01T08:00:00Z',
};
const later = '2026-11-01T08:00:00Z';

it('refreshes newer D-Tools prices without erasing missing values or rack fields, and replays without writes', async () => {
  expect(await applyProducts(db, [base])).toEqual(['created']);
  await db.update(products).set({ rackUnits: 3 });
  const current = { id: base.id, name: 'Speaker updated', unitPrice: 409.99, modifiedDate: later };
  expect(await applyProducts(db, [current])).toEqual(['updated']);
  const [row] = await db.select().from(products);
  expect(row).toMatchObject({
    name: current.name, unitPriceCents: 40999, unitCostCents: 11200, laborHours: 0.5,
    model: 'S5', isActive: false, rackUnits: 3,
  });
  expect(await applyProducts(db, [current])).toEqual(['unchanged']);
  expect(await applyProducts(db, [base])).toEqual(['review']);
  expect(await db.select().from(products)).toEqual([row]);
});

it('keeps the selected distributor and product page when D-Tools refreshes prices', async () => {
  await applyProducts(db, [{ ...base, supplier: 'WAVE Electronics' }]);
  const source = { supplier: 'SnapAV', supplierOverride: true, productUrl: 'https://example.org/s5' };
  await db.update(products).set(source);
  expect(await applyProducts(db, [{ ...base, supplier: 'WAVE Electronics', unitPrice: 415, modifiedDate: later }])).toEqual(['updated']);
  expect((await db.select().from(products))[0]).toMatchObject({ ...source, unitPriceCents: 41500, editedAt: null });
});

it('protects locally edited rows and new name, part and UPC collisions', async () => {
  await db.insert(products).values([
    { name: 'House speaker', dtoolsId: base.id, editedAt: new Date(), unitPriceCents: 55700 },
    { name: 'Receiver', brand: 'Test', partNumber: 'R-9', upc: '123456789010' },
  ]);
  const original = await db.select().from(products);
  expect(await applyProducts(db, [
    base, { id: 'src2', name: 'Receiver', brand: 'test' },
    { id: 'src3', name: 'New', brand: 'Test', model: 'R9' },
    { id: 'src4', name: 'Other', upcBarcode: '123456789010' },
    { id: 'src5', name: 'CAM', brand: 'Ring', partNumber: 'B08TG6NCTS' },
    { id: 'src6', name: 'AP', brand: 'Ubiquiti', model: 'U7PROWALLUS' },
  ])).toEqual(Array(6).fill('review'));
  expect(await db.select().from(products)).toEqual(original);
});

it('keeps approved aliases separate from catalog prices and flags broken or conflicting links', async () => {
  const [local] = await db.insert(products).values({ name: 'Original speaker', unitPriceCents: 92900 }).returning();
  await db.execute(sql`insert into core.dtools_product_sources(source_id,product_id,sealed)
    values(${base.id},${local.id},${seal(base)}), ('src2',${local.id},'invalid'), ('src3',${local.id},${seal(base)})`);
  expect(await applyProducts(db, [{ ...base, unitPrice: 1 }, { ...base, id: 'src2' }, { ...base, id: 'src3' }]))
    .toEqual(['unchanged', 'review', 'review']);
  expect(await db.select().from(products)).toEqual([local]);
  await db.update(products).set({ dtoolsId: base.id }).where(eq(products.id, local.id));
  expect(await applyProducts(db, [base])).toEqual(['review']);
});

it('flags duplicate, ambiguous and malformed records without losing valid siblings', async () => {
  expect(await applyProducts(db, [
    { id: 'bad', name: 'Invalid', unitCost: 'USD' }, { id: 'missing' },
    { ...base, id: 'repeated' }, { ...base, id: 'repeated', model: 'Other' },
    { ...base, id: 'a' }, { ...base, id: 'b' }, { id: 'valid', name: 'Blinds' },
  ])).toEqual([...Array(6).fill('review'), 'created']);
  expect(await db.select().from(products)).toMatchObject([{ dtoolsId: 'valid', name: 'Blinds' }]);
});

it('serializes overlapping page retries', async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ ...base, id: 'pr' + i, name: 'Speaker ' + i, model: 'SP' + i }));
  const statuses = await Promise.all([applyProducts(db, rows), applyProducts(db, rows)]);
  expect(statuses.flat().filter(s => s === 'created')).toHaveLength(100);
  expect(statuses.flat().filter(s => s === 'unchanged')).toHaveLength(100);
  expect(await db.select().from(products)).toHaveLength(100);
});

it('replays an undated product without trusting a later unversioned price', async () => {
  const undated = { ...base, modifiedDate: null };
  expect(await applyProducts(db, [undated])).toEqual(['created']);
  expect(await applyProducts(db, [undated])).toEqual(['unchanged']);
  expect(await applyProducts(db, [{ ...undated, unitPrice: 1 }])).toEqual(['review']);
  expect(await db.select().from(products)).toMatchObject([{ unitPriceCents: 37995 }]);
});
