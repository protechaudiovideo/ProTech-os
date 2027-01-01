import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, products } from '@shared/schema';
import { applyProducts } from '../../server/dtools/products';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const source = {
  id: 'src1', name: 'Test Speaker S5 S5', model: 'S5', brand: 'Test', partNumber: 'T-S5', upcBarcode: '123456789012',
  unitPrice: 379.95, unitCost: 112, laborItems: [{ time: 1800 }], modifiedDate: '2026-10-01T08:00:00Z',
};
const refresh = { id: source.id, name: source.name, unitPrice: 399, modifiedDate: '2026-11-01T08:00:00Z' };
const changes = { name: 'Test Speaker S5' };
const call = (token: string, name: string, args: object) => request(app).post('/api/agent/tools/crm_' + name)
  .set('Authorization', 'Bearer ' + token).send(args);
const stored = async () => (await db.select().from(products).where(eq(products.dtoolsId, source.id)))[0]!;

beforeEach(async () => { await resetDb(); });

async function setup() {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const session = await loggedIn(admin.email);
  const token = async (scope: string) => (await session.post('/api/admin/tokens')
    .send({ userId: admin.id, name: 'Catalog', scopes: [scope] }).expect(201)).body.token as string;
  const read = await token('crm:read'), write = await token('crm:write');
  expect(await applyProducts(db, [source])).toEqual(['created']);
  const productId = (await stored()).id;
  const current = (await call(read, 'catalog_product', { productId }).expect(200)).body.result;
  expect(current.nameOverride).toBe(false);
  return { read, write, productId, expectedVersion: current.version };
}

it('only accepts an explicitly requested, versioned name edit and keeps a curated title through source updates', async () => {
  const { read, write, productId, expectedVersion } = await setup();
  const input = { productId, expectedVersion, preserveSourceUpdates: true, changes };
  const update = 'update_catalog_product';
  const before = await stored();
  await call(read, update, input).expect(403);
  await call(write, update, { ...input, expectedVersion: undefined }).expect(400);
  await call(write, update, { ...input, changes: { category: 'Sound' } }).expect(400);
  await call(write, update, { ...input, changes: { ...changes, supplier: 'ABC' } }).expect(400);
  await call(write, update, { ...input, changes: { ...changes, isActive: false } }).expect(400);
  expect(await stored()).toEqual(before);
  const result = (await call(write, update, input).expect(200)).body.result;
  expect(result).toMatchObject({ ...changes, nameOverride: true });
  expect(result).not.toHaveProperty('unitCostCents');
  await call(write, update, input).expect(409);
  expect(await stored()).toEqual({ ...before, ...changes, nameOverride: true, updatedAt: expect.any(Date) });
  const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'product.updated'));
  expect(audits).toMatchObject([{
    entityId: productId, before: { name: source.name, nameOverride: false }, after: { ...changes, nameOverride: true },
  }]);

  expect(await applyProducts(db, [refresh])).toEqual(['updated']);
  expect(await stored()).toMatchObject({
    ...changes, nameOverride: true, editedAt: null, editedById: null, model: 'S5', partNumber: 'T-S5',
    unitPriceCents: 39900, unitCostCents: 11200, laborHours: 0.5,
  });
  const current = (await call(read, 'catalog_product', { productId }).expect(200)).body.result;
  expect(current).toMatchObject({ ...changes, nameOverride: true });
  expect(current.version).not.toBe(result.version);
  const search = await call(read, 'search_catalog', { query: source.partNumber }).expect(200);
  expect(search.body.result.items).toMatchObject([{ id: productId, ...changes }]);
});

it('composes with a local supplier override while source pricing and availability still refresh', async () => {
  const { write, productId, expectedVersion } = await setup();
  const sourcing = (await call(write, 'update_catalog_product', {
    productId, expectedVersion, changes: { supplier: 'Local' },
  }).expect(200)).body.result;
  await call(write, 'update_catalog_product', {
    productId, expectedVersion: sourcing.version, changes, preserveSourceUpdates: true,
  }).expect(200);
  expect(await applyProducts(db, [{ ...refresh, supplier: 'Source', isActive: false }])).toEqual(['updated']);
  expect(await stored()).toMatchObject({
    ...changes, nameOverride: true, supplier: 'Local', supplierOverride: true,
    editedAt: null, unitPriceCents: 39900, isActive: false,
  });
});

it('routes a changed source identity to review instead of carrying a curated name to another model', async () => {
  const { write, productId, expectedVersion } = await setup();
  await call(write, 'update_catalog_product', { productId, expectedVersion, changes, preserveSourceUpdates: true }).expect(200);
  const before = await stored();
  for (const field of [{ model: 'S7' }, { partNumber: 'T-S7' }, { brand: 'Other' }, { upcBarcode: '123456789013' }]) {
    expect(await applyProducts(db, [{ ...refresh, ...field }])).toEqual(['review']);
    expect(await stored()).toEqual(before);
  }
});

it('a regular rename still takes ownership under D-43 and subsequent title cleanup never resets it', async () => {
  const { write, productId, expectedVersion } = await setup();
  const result = (await call(write, 'update_catalog_product', { productId, expectedVersion, changes }).expect(200)).body.result;
  const before = await stored();
  expect(before).toMatchObject({ ...changes, editedAt: expect.any(Date), editedById: expect.any(String), nameOverride: false });
  const name = 'Test S5 Speaker';
  await call(write, 'update_catalog_product', {
    productId, expectedVersion: result.version, changes: { name }, preserveSourceUpdates: true,
  }).expect(200);
  expect(await applyProducts(db, [refresh])).toEqual(['review']);
  expect(await stored()).toEqual({ ...before, name, nameOverride: true, updatedAt: expect.any(Date) });
});
