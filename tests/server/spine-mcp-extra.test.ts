import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, matchReviews, products } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); });
const call = (token: string, name: string, args: object) => request(app).post('/api/agent/tools/crm_' + name)
  .set('Authorization', 'Bearer ' + token).send(args);

it('limits catalog edits, preserves costs, enforces versions and scopes link reviews to a permitted source', async () => {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const session = await loggedIn(admin.email);
  const token = async (...scopes: string[]) => (await session.post('/api/admin/tokens')
    .send({ userId: admin.id, name: 'Job tools', scopes }).expect(201)).body.token as string;
  const ro = await token('crm:read', 'projects:read');
  const rw = await token('crm:write', 'projects:read');
  const narrow = await token('crm:write');
  const input = { requestId: randomUUID(), product: { name: 'Amp', brand: 'Example' } };
  await call(ro, 'create_catalog_product', input).expect(403);
  await call(rw, 'create_catalog_product', { ...input, product: { ...input.product, unitCostCents: 100 } }).expect(400);
  const created = (await call(rw, 'create_catalog_product', input).expect(200)).body.result;
  const productId = created.id;
  expect((await call(rw, 'create_catalog_product', input).expect(200)).body.result).toMatchObject({ id: productId, replayed: true });
  await call(rw, 'create_catalog_product', { ...input, product: { name: 'Other' } }).expect(409);
  await db.update(products).set({ unitCostCents: 100 }).where(eq(products.id, productId));
  const read = (await call(ro, 'catalog_product', { productId }).expect(200)).body.result;
  expect(read).not.toHaveProperty('unitCostCents');
  const changes = { supplier: 'SnapAV', productUrl: 'https://example.org/amp' };
  const source = { productId, expectedVersion: read.version, changes };
  await call(ro, 'update_catalog_product', source).expect(403);
  await call(rw, 'update_catalog_product', { ...source, changes: { productUrl: 'javascript:void(0)' } }).expect(400);
  const sourced = (await call(rw, 'update_catalog_product', source).expect(200)).body.result;
  expect(sourced).toMatchObject(changes);
  expect((await call(ro, 'search_catalog', { query: 'SnapAV' }).expect(200)).body.result.items[0]).toMatchObject(changes);
  const edit = { productId, expectedVersion: sourced.version, changes: { model: 'A' } };
  const changed = (await call(rw, 'update_catalog_product', edit).expect(200)).body.result;
  await call(rw, 'update_catalog_product', edit).expect(409);
  await call(rw, 'update_catalog_rack', { productId, expectedVersion: changed.version, changes: { rackUnits: 2 } }).expect(200);
  expect((await call(ro, 'catalog_product', { productId }).expect(200)).body.result).toMatchObject({ brand: 'Example', model: 'A', rack: { rackUnits: 2 } });
  expect((await db.select().from(products).where(eq(products.id, productId)))[0]?.unitCostCents).toBe(100);

  const beforeRetire = (await call(ro, 'catalog_product', { productId }).expect(200)).body.result;
  const retire = { productId, expectedVersion: beforeRetire.version, changes: { isActive: false } };
  await call(ro, 'update_catalog_product', retire).expect(403);
  const retired = (await call(rw, 'update_catalog_product', retire).expect(200)).body.result;
  expect(retired).toMatchObject({ isActive: false, ...changes });
  expect((await call(ro, 'search_catalog', { query: 'SnapAV' }).expect(200)).body.result.items).toEqual([]);
  await call(rw, 'update_catalog_product', { ...retire, expectedVersion: retired.version, changes: { isActive: true } }).expect(200);

  const [review] = await db.insert(matchReviews).values({ source: 'job-link:projects', sourceRef: randomUUID(), label: 'Job', reason: 'no_match',
    details: { candidateIds: [randomUUID()], privateNote: 'private' } }).returning();
  const module = 'projects';
  await call(ro, 'link_reviews', { module }).expect(403);
  await call(narrow, 'link_reviews', { module }).expect(403);
  await call(rw, 'job_link', { module: 'origin', recordId: '1' }).expect(403);
  await call(ro, 'job_link', { module, recordId: review!.sourceRef }).expect(404);
  const list = await call(rw, 'link_reviews', { module, reviewId: review!.id }).expect(200);
  expect(list.text).not.toContain('private');
  const dismiss = { module, reviewId: review!.id, expectedVersion: list.body.result.items[0].version };
  await call(rw, 'dismiss_link_review', { ...dismiss, expectedVersion: '0'.repeat(64) }).expect(409);
  await call(rw, 'dismiss_link_review', dismiss).expect(200);
  await call(rw, 'dismiss_link_review', dismiss).expect(404);
  expect((await call(rw, 'link_reviews', { module, status: 'dismissed', reviewId: review!.id }).expect(200)).body.result.items[0].outcome).toBe('not_a_job');
  const logs = await db.select().from(auditLog).where(eq(auditLog.module, 'crm'));
  expect(logs.filter(l => l.action === 'product.created')).toHaveLength(1);
  expect(logs.map(l => l.action)).toEqual(expect.arrayContaining(['product.updated', 'product.rack_fields', 'job_links.dismissed', 'tool.crm_dismiss_link_review']));
});
