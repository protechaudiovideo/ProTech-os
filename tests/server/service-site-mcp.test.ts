import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, customers, properties, serviceSites, siteEquipment } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); });

async function setup() {
  await createUser({ email: 'admin@example.com', role: 'admin' });
  const admin = await loggedIn('admin@example.com');
  const manager = await createUser({ email: 'manager@example.com', role: 'project_manager' });
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  async function token(userId: string, scope = 'service:write') {
    const res = await admin.post('/api/admin/tokens').send({ name: 'Service fixture', userId, scopes: [scope] }).expect(201);
    return res.body.token as string;
  }
  const [client, other] = await db.insert(customers).values([{ displayName: 'Test client' }, { displayName: 'Other client' }]).returning();
  const [property] = await db.insert(properties).values({ customerId: other!.id, address1: 'Test Street', city: 'Philadelphia', state: 'PA', postalCode: '19103' }).returning();
  return { admin, customerId: client!.id, propertyId: property!.id, manage: await token(manager.id), edit: await token(tech.id), read: await token(manager.id, 'service:read') };
}

async function call(token: string, name: string, args: object = {}) {
  const r = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'service_' + name, arguments: args } }).expect(200);
  const result = r.body.result;
  return result && !result.isError ? JSON.parse(result.content[0].text) : null;
}

it('requires management for site changes and provides searchable, versioned site details and reports', async () => {
  const { customerId, propertyId, manage, edit, read } = await setup();
  const siteId = randomUUID();
  const body = { requestId: siteId, customerId, name: 'Fixture site' };
  expect(await call(edit, 'site_create', body)).toBeNull();
  expect(await call(read, 'site_create', body)).toBeNull();
  expect(await call(manage, 'site_create', { ...body, propertyId })).toBeNull();
  expect(await call(manage, 'site_create', { ...body, ovrcUrl: 'http://unsafe.invalid/' })).toBeNull();
  expect(await call(manage, 'site_create', body)).toMatchObject({ id: siteId });
  expect(await call(manage, 'site_create', body)).toBeNull();
  expect(await db.select().from(serviceSites)).toHaveLength(1);
  expect(await call(read, 'summary')).toMatchObject({ sites: 1, plans: 0, open: 0, freeWork: { days: 30 } });
  expect(await call(read, 'site_list', { q: 'Test client' })).toMatchObject({ sites: [{ id: siteId }], nextOffset: null });
  const detail = await call(read, 'site_get', { siteId });
  expect(detail).toMatchObject({ customerName: 'Test client', unifi: null, plan: null });
  const update = { siteId, expectedUpdatedAt: detail.site.updatedAt, name: 'Updated fixture' };
  expect(await call(edit, 'site_update', update)).toBeNull();
  expect(await call(manage, 'site_update', { ...update, propertyId })).toBeNull();
  expect(await call(manage, 'site_update', update)).toMatchObject({ name: update.name });
  expect(await call(manage, 'site_update', update)).toBeNull();
  expect((await call(read, 'site_get', { siteId })).site.name).toBe(update.name);
});

it('keeps equipment scoped to a site, rejects duplicate adds and stale updates, and audits reversible removal', async () => {
  const { customerId, edit, read } = await setup();
  const [site, other] = await db.insert(serviceSites).values([{ customerId, name: 'One' }, { customerId, name: 'Two' }]).returning();
  const siteId = site!.id;
  const equipmentId = randomUUID();
  const body = { siteId, name: 'Fixture amp', requestId: equipmentId };
  expect(await call(read, 'equipment_add', body)).toBeNull();
  expect(await call(edit, 'equipment_add', body)).toMatchObject({ id: equipmentId });
  expect(await call(edit, 'equipment_add', body)).toBeNull();
  const register = async () => (await call(read, 'site_equipment', { siteId })).equipment;
  const [item] = await register();
  const patch = { siteId, equipmentId, expectedUpdatedAt: item.updatedAt, warrantyUntil: '2028-01-24' };
  expect(await call(edit, 'equipment_update', { ...patch, siteId: other!.id })).toBeNull();
  expect(await call(edit, 'equipment_update', { ...patch, sourceItemId: 'forged' })).toBeNull();
  const saved = await call(edit, 'equipment_update', patch);
  expect(saved.warrantyUntil).toBe(patch.warrantyUntil);
  expect(await call(edit, 'equipment_update', patch)).toBeNull();
  const removed = await call(edit, 'equipment_update', { siteId, equipmentId, expectedUpdatedAt: saved.updatedAt, removed: true });
  expect(await register()).toEqual([]);
  expect(await db.select().from(siteEquipment)).toHaveLength(1);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'equipment.removed'))).toMatchObject([{ actorKind: 'bot', entityId: siteId }]);
  await call(edit, 'equipment_update', { siteId, equipmentId, expectedUpdatedAt: removed.updatedAt, removed: false });
  expect(await register()).toMatchObject([{ id: equipmentId, warrantyUntil: patch.warrantyUntil }]);
});

it('keeps a reviewed property creation unique on REST retries, including an MCP retry', async () => {
  const { admin, customerId, propertyId, manage, read } = await setup();
  const [property] = await db.insert(properties).values({ customerId, address1: 'Example Street' }).returning();
  const input = { requestId: property.id, propertyId: property.id, customerId, name: 'Example site', address: property.address1 };
  await admin.post('/api/service/sites').send({ ...input, propertyId }).expect(400);
  await admin.post('/api/service/sites').send({ ...input, requestId: 'not-a-uuid' }).expect(400);
  const results = await Promise.all([admin.post('/api/service/sites').send(input), admin.post('/api/service/sites').send(input)]);
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  const saved = results.find(r => r.status === 201)!.body;
  expect(saved).toMatchObject({ id: property.id, customerId, propertyId: property.id });
  expect(await call(manage, 'site_create', input)).toBeNull();
  expect((await call(read, 'site_get', { siteId: property.id })).site).toMatchObject({ id: property.id, customerId });
  expect(await db.select().from(serviceSites)).toHaveLength(1);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'site.created'))).toMatchObject([{ entityId: property.id }]);
  await admin.post('/api/service/sites').send({ customerId, name: 'Manual site' }).expect(201);
});
