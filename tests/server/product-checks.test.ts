import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { projects as jobs, auditLog, purchaseOrders, purchaseRequests } from '@shared/schema';
import { productChecks } from '@shared/schema/product-checks';
import { featureSettings, projects, items } from '@shared/schema/projects';
import { loadJob } from '../../server/purchasing/context';
import { loadMaterials } from '../../server/purchasing/fulfillment-data';
import { checkFields, latestProductChecks, openProductChecks } from '../../server/purchasing/product-check-data';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const path = '/api/inventory/staging/check';
const tool = '/api/agent/tools/inventory_flag_product';
type Agent = Awaited<ReturnType<typeof loggedIn>>;
let admin: Agent, manager: Agent, worker: Agent;
let userId: string, itemId: string, projectId: string;
const current = async () => {
  const list = (await loadJob(db, projectId))!;
  const [item] = await loadMaterials(db, { itemIds: [itemId] });
  return checkFields(list, item!, (await latestProductChecks(db, [itemId])).get(itemId));
};
const flag = async () => ({
  action: 'flag',
  eventId: randomUUID(),
  projectId,
  itemId,
  version: (await current()).checkVersion,
  kind: 'finish',
  expected: 'Soft white',
  observed: 'Black',
  proof: 'Client selection and carton label',
  dueOn: '2032-10-23',
});
const verify = async (checkId: string) => ({
  action: 'verify',
  eventId: randomUUID(),
  itemId,
  projectId,
  version: (await current()).checkVersion,
  checkId,
  confirmed: 'soft  WHITE',
  proof: 'Confirmed label on replacement matches approved choice',
});
const bearer = async (scopes: string[]) =>
  'Bearer ' +
  (await admin.post('/api/admin/tokens').send({ userId, name: 'Review fixture', scopes }).expect(201)).body.token;
const via = (token: string, data: object) => request(app).post(tool).set('Authorization', token).send(data);
beforeEach(async () => {
  await resetDb();
  const a = await createUser({ role: 'admin', email: 'check@example.test' });
  const b = await createUser({ role: 'project_manager', email: 'pm@example.test' });
  const c = await createUser({ role: 'technician', email: 'tech@example.test' });
  admin = await loggedIn(a.email);
  manager = await loggedIn(b.email);
  worker = await loggedIn(c.email);
  userId = a.id;
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
  const [j] = await db.insert(jobs).values({ name: 'Outdoor audio', dtoolsStage: 'Accepted' }).returning();
  const [p] = await db.insert(projects).values({ name: 'Outdoor audio', coreProjectId: j!.id }).returning();
  projectId = p!.id;
  const [i] = await db
    .insert(items)
    .values({
      projectId,
      location: 'Patio',
      itemName: 'Landscape speaker',
      qtyRequired: 1,
      qtyOrdered: 1,
      modelPartSku: 'LS-6',
      lastUpdatedStatus1: 'Ordered',
    })
    .returning();
  itemId = i!.id;
});
describe('Equipment review at the item and only that item', () => {
  it('preserves the order and original selection, rejects a different finish and records the PM confirmation once', async () => {
    const f = await flag();
    const first = await manager.post(path).send(f).expect(200);
    expect(first.body).toMatchObject({ checkId: f.eventId, replayed: false });
    expect((await manager.post(path).send(f).expect(200)).body.replayed).toBe(true);
    expect((await current()).productCheck).toMatchObject({
      kind: 'finish',
      expected: 'Soft white',
      resolution: null,
    });
    const v = await verify(f.eventId);
    await manager
      .post(path)
      .send({ ...v, confirmed: 'Black' })
      .expect(409);
    await worker.post(path).send(v).expect(403);
    expect((await openProductChecks(db, [itemId])).get(itemId)).toBe(f.dueOn);
    await manager.post(path).send(v).expect(200);
    expect((await manager.post(path).send(v).expect(200)).body.replayed).toBe(true);
    await manager
      .post(path)
      .send({ ...v, proof: 'Different evidence' })
      .expect(409);
    const state = await current();
    expect(state.productCheck).toMatchObject({
      resolution: 'verify',
      expected: f.expected,
      proof: f.proof,
      evidence: v.proof,
    });
    expect((await openProductChecks(db)).size).toBe(0);
    const [i] = await db.select().from(items).where(eq(items.id, itemId));
    expect(i).toMatchObject({ qtyOrdered: 1, modelPartSku: 'LS-6', lastUpdatedStatus1: 'Ordered' });
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
    expect(await db.select().from(purchaseRequests)).toHaveLength(0);
    const logs = await db.select().from(auditLog).where(eq(auditLog.entityId, f.eventId));
    expect(logs.map((x) => x.action).sort()).toEqual(['product_check.flag', 'product_check.verify']);
    expect(JSON.stringify(logs)).not.toContain(f.proof);
  });
  it('serializes two flags and two reviews, keeps a fresh hold across old retries', async () => {
    const f = await flag();
    const duplicate = { ...f, eventId: randomUUID() };
    const results = await Promise.all([f, duplicate].map((b) => admin.post(path).send(b)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const first = results.find((r) => r.status === 200)!.body.checkId;
    const v = await verify(first),
      other = { ...v, eventId: randomUUID() };
    const both = await Promise.all([v, other].map((data) => manager.post(path).send(data)));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await admin
      .post(path)
      .send({ ...f, eventId: randomUUID() })
      .expect(409);
    const next = await flag();
    await admin.post(path).send(next).expect(200);
    await manager
      .post(path)
      .send({ ...v, version: (await current()).checkVersion, eventId: randomUUID() })
      .expect(409);
    await manager
      .post(path)
      .send(both[0]!.status === 200 ? v : other)
      .expect(200);
    expect((await current()).productCheck?.id).toBe(next.eventId);
    expect((await openProductChecks(db)).size).toBe(1);
    expect(await db.select().from(productChecks)).toHaveLength(2);
  });
  it('requires a fresh site and item, protects earlier details and reserves dismissal for the owner', async () => {
    const f = await flag();
    await admin
      .post(path)
      .send({ ...f, projectId: randomUUID() })
      .expect(409);
    await admin.post(path).send(f).expect(200);
    const v = await verify(f.eventId);
    const [replacement] = await db.insert(jobs).values({ name: 'Elsewhere', dtoolsStage: 'Accepted' }).returning();
    await db.update(projects).set({ coreProjectId: replacement!.id }).where(eq(projects.id, projectId));
    const state = await current();
    expect(state.productCheck).toMatchObject({ scopeChanged: true, expected: null, proof: null, observed: null });
    await manager.post(path).send(v).expect(409);
    await admin
      .post(path)
      .send({ ...v, version: state.checkVersion })
      .expect(409);
    const dismiss = {
      action: 'dismiss',
      eventId: randomUUID(),
      projectId,
      itemId,
      version: state.checkVersion,
      proof: 'Old flag belongs to a different site',
      checkId: f.eventId,
    };
    await manager.post(path).send(dismiss).expect(403);
    await admin.post(path).send(dismiss).expect(200);
    expect((await openProductChecks(db)).size).toBe(0);
    expect((await current()).productCheck).toBeNull();
  });
  it('blocks changed product, private notes, disabled connection and mismatched item identity', async () => {
    const f = await flag();
    for (const proof of [
      'password=secret',
      'Cost 900',
      'tech@example.test',
      'https://example.test',
      '123 456 7890',
      'secret',
      'USD 600',
    ]) {
      await admin
        .post(path)
        .send({ ...f, proof })
        .expect(400);
    }
    await db.update(items).set({ modelPartSku: 'LS-6B' }).where(eq(items.id, itemId));
    await admin.post(path).send(f).expect(409);
    await db.update(featureSettings).set({ enabled: false }).where(eq(featureSettings.id, 'inventory_app'));
    await admin
      .post(path)
      .send(await flag())
      .expect(409);
    expect((await openProductChecks(db)).size).toBe(0);
  });
  it('lets a scoped agent flag a check but never certify the equipment or dismiss the hold', async () => {
    const read = await bearer(['inventory:read', 'projects:read']);
    const write = await bearer(['inventory:write', 'projects:read']);
    const bad = await bearer(['inventory:write']);
    const f = await flag();
    await via(read, f).expect(403);
    await via(bad, f).expect(403);
    await via(write, { ...f, resolution: 'verify' }).expect(400);
    expect((await via(write, f).expect(200)).body.result).toMatchObject({ checkId: f.eventId, replayed: false });
    expect((await via(write, f).expect(200)).body.result.replayed).toBe(true);
    await admin.post(path).send(f).expect(409);
    const v = await verify(f.eventId);
    await via(write, v).expect(400);
    await request(app).post(path).set('Authorization', write).send(v).expect(403);
    expect((await openProductChecks(db)).size).toBe(1);
  });
});
