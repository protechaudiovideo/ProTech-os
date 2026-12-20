import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog, contacts, customers, properties, userPermissionOverrides } from '@shared/schema';
import { app, db, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeEach(async () => { await resetDb(); });

const call = (token: string, name: string, args: object) =>
  request(app).post('/api/agent/tools/crm_' + name).set('Authorization', 'Bearer ' + token).send(args);

it('restricts property and contact writes to scoped editors and rejects private or unrelated fields', async () => {
  const { bot, mint } = await botTokens('CRM fixture', 'virtual_assistant');
  const writer = await mint(['crm:write']);
  const reader = await mint(['crm:read']);
  const names = ['crm_create_property', 'crm_update_property', 'crm_create_contact', 'crm_update_contact'];
  const writes = async (token: string) => (await listTools(token)).map(t => t.name).filter(n => names.includes(n));
  expect(await writes(writer)).toEqual(expect.arrayContaining(names));
  expect(await writes(reader)).toEqual([]);
  const keys = { customerId: randomUUID(), requestId: randomUUID() };
  const body = { ...keys, contact: { name: 'Fixture' } };
  await call(reader, 'create_contact', body).expect(403);
  await call(writer, 'create_contact', { ...body, actor: bot.id }).expect(400);
  await call(writer, 'create_contact', { ...keys, contact: { name: 'Fixture', notes: 'private' } }).expect(400);
  await call(writer, 'create_property', { ...keys, property: { address1: 'Test', isBilling: true } }).expect(400);
  await call(writer, 'update_contact', { customerId: keys.customerId, contactId: randomUUID(), expectedUpdatedAt: new Date().toISOString(), changes: {} }).expect(400);
  await db.insert(userPermissionOverrides).values({ userId: bot.id, module: 'crm', level: 'view' });
  expect(await writes(writer)).toEqual([]);
  await call(writer, 'create_contact', body).expect(403);
  expect(await db.select().from(contacts)).toEqual([]);
  expect(await db.select().from(properties)).toEqual([]);
});

it('creates, finds and corrects records once, scoped to a visible customer and the last read version', async () => {
  const { bot, mint } = await botTokens('CRM fixture', 'virtual_assistant');
  const token = await mint(['crm:read', 'crm:write']);
  const [customer, other, hidden] = await db.insert(customers).values([
    { displayName: 'Main' }, { displayName: 'Other' }, { displayName: 'Removed', removedAt: new Date() },
  ]).returning();
  const customerId = customer.id;
  const detail = async () => (await call(token, 'get_customer', { customerId }).expect(200)).body.result;
  const property = { customerId, requestId: randomUUID(), property: { address1: '123 Test Rd', city: 'Philadelphia' } };
  const contact = { customerId, requestId: randomUUID(), contact: { name: 'Test Contact', email: 'EXAMPLE@example.test', role: 'Builder' } };
  await call(token, 'create_property', { ...property, customerId: hidden.id }).expect(404);
  for (const [name, args] of [['create_property', property], ['create_contact', contact]] as const) {
    const a = (await call(token, name, args).expect(200)).body.result;
    expect(a).toEqual({ id: args.requestId, customerId, updatedAt: expect.any(String) });
    expect((await call(token, name, args).expect(200)).body.result).toEqual(a);
  }
  await call(token, 'create_contact', { ...contact, contact: { name: 'Different' } }).expect(409);
  for (const query of ['Philadelphia', 'example@example.test', 'Test Contact']) {
    expect((await call(token, 'search_customers', { query }).expect(200)).body.result).toMatchObject([{ id: customerId }]);
  }
  const data = await detail();
  expect(data.properties).toHaveLength(1);
  expect(data.contacts).toHaveLength(1);
  const edit = { customerId, contactId: contact.requestId, expectedUpdatedAt: data.contacts[0].updatedAt, changes: { role: 'Owner' } };
  await call(token, 'update_contact', { ...edit, customerId: other.id }).expect(404);
  await call(token, 'update_contact', edit).expect(200);
  await call(token, 'update_contact', edit).expect(409);
  await call(token, 'update_property', {
    customerId, propertyId: property.requestId, expectedUpdatedAt: data.properties[0].updatedAt, changes: { label: 'Office' },
  }).expect(200);
  const updated = await detail();
  expect(updated.contacts).toMatchObject([{ id: contact.requestId, email: 'example@example.test', role: 'Owner' }]);
  expect(updated.properties).toMatchObject([{ id: property.requestId, address1: '123 Test Rd', label: 'Office', city: 'Philadelphia' }]);
  const actions = await db.select().from(auditLog).where(eq(auditLog.actorUserId, bot.id));
  expect(actions.filter(a => a.action === 'contact.created')).toHaveLength(1);
  expect(actions).toContainEqual(expect.objectContaining({ action: 'property.updated', actorKind: 'bot', entityId: property.requestId }));
  expect(actions).toContainEqual(expect.objectContaining({ action: 'tool.crm_update_contact', actorKind: 'bot' }));
});

it('creates a customer once, edits selected fields and verifies the activity through scoped tools', async () => {
  const { mint } = await botTokens('CRM fixture', 'virtual_assistant');
  const rw = await mint(['crm:write']), ro = await mint(['crm:read']);
  const customerId = randomUUID();
  const data = { requestId: customerId, customer: { displayName: 'Fixture', kind: 'commercial', email: 'test@example.com' } };
  await call(ro, 'create_customer', data).expect(403);
  await call(rw, 'create_customer', { ...data, customer: { ...data.customer, notes: 'private' } }).expect(400);
  const { updatedAt } = (await call(rw, 'create_customer', data).expect(200)).body.result;
  await call(rw, 'create_customer', data).expect(409);
  const change = { customerId, changes: { displayName: 'Fixture revised' }, expectedUpdatedAt: updatedAt };
  await call(ro, 'update_customer', change).expect(403);
  await call(rw, 'update_customer', change).expect(200);
  await call(rw, 'update_customer', change).expect(409);
  const saved = (await call(ro, 'get_customer', { customerId }).expect(200)).body.result.customer;
  expect(saved).toMatchObject({ ...data.customer, displayName: 'Fixture revised' });
  expect((await call(ro, 'timeline', { customerId }).expect(200)).body.result.items).toHaveLength(1);
  expect((await call(ro, 'summary', {}).expect(200)).body.result.customers).toBe(1);
  expect((await call(ro, 'projects', { customerId }).expect(200)).body.result.items).toEqual([]);
  expect((await call(ro, 'products', { id: randomUUID() }).expect(200)).body.result.items).toEqual([]);
  expect((await call(ro, 'assignees', {}).expect(200)).body.result.length).toBeGreaterThan(0);
  expect((await db.select().from(auditLog).where(eq(auditLog.entityId, customerId))).map(r => r.action).sort())
    .toEqual(['customer.created', 'customer.updated']);
});
