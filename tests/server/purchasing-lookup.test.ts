import { expect, it } from 'vitest';
import request from 'supertest';
import { vendorEmails, projects, purchaseOrderLines, purchaseOrders, purchaseRequests, purchaseReturns } from '@shared/schema';
import * as lists from '@shared/schema/projects';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

it('reads demand, orders and vendor returns without writing, exposing private fields or granting access to native returns', async () => {
  await resetDb();
  const owner = await createUser({ email: 'owner@example.com', role: 'admin' });
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const a = await loggedIn(owner.email);
  const token = async (userId: string, scope: string) => 'Bearer ' + (await a.post('/api/admin/tokens')
    .send({ userId, scopes: [scope], name: 'Lookup fixture' }).expect(201)).body.token;
  const adminToken = await token(owner.id, 'purchasing:write');
  const read = await token(owner.id, 'purchasing:read');
  const wrong = await token(tech.id, 'purchasing:read');
  const other = await token(owner.id, 'crm:read');
  const call = (name: string, input: object, who = read) => request(app).post('/api/agent/tools/purchasing_' + name)
    .set('Authorization', who).send(input);
  const seen = await request(app).post('/mcp').set('Authorization', read).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).expect(200);
  expect(seen.body.result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining([
    'purchasing_queue', 'purchasing_orders_list', 'purchasing_returns_list', 'purchasing_return_candidates',
  ]));
  await call('orders_list', {}, wrong).expect(403);
  await call('queue', {}, other).expect(403);
  await call('returns_list', { includeMoney: true }).expect(400);
  await request(app).get('/api/purchasing/native-returns').set('Authorization', adminToken).expect(403);
  const [mail] = await db.insert(vendorEmails).values({ contentHash: 'fixture', bodyText: 'private inbox text' }).returning();
  const id = mail!.id;
  await call('dismiss_email', { id, confirmDismiss: true }).expect(403);
  await call('dismiss_email', { id }, adminToken).expect(400);
  for (const changed of [true,false]) {
    const action = await call('dismiss_email', { id, confirmDismiss: true }, adminToken).expect(200);
    expect(action.body.result).toEqual({ id, status: 'dismissed', changed });
  }
  const after = await call('inbox', { id }).expect(200);
  expect(after.body.result.items).toMatchObject([{ id, status: 'dismissed' }]);
  expect(after.text).not.toContain('private inbox text');
  const [job] = await db.insert(projects).values({ name: 'Room', dtoolsStage: 'Accepted' }).returning();
  const [project] = await db.insert(lists.projects).values({ name: 'Room materials', coreProjectId: job!.id }).returning();
  const projectId = project!.id;
  await db.insert(lists.items).values({ projectId, itemName: 'Speaker fixture', qtyRequired: 4, costPerUnit: '150.00' });
  await db.insert(purchaseRequests).values({ source: 'manual', itemName: 'Test stand', quantity: 1, note: 'private note' });
  const before = await db.select().from(purchaseRequests);
  await call('preview_orders', { requestIds: [before[0]!.id] }).expect(400);
  const demand = (await call('queue', { projectId }, adminToken).expect(200)).body.result;
  expect(demand.items[0]).toMatchObject({ projectId, requests: [], demand: [{ item: 'Speaker fixture', needed: 4 }] });
  const unassigned = (await call('queue', { unassignedOnly: true }).expect(200)).body.result;
  expect(unassigned.items[0]).toMatchObject({ item: 'Test stand', quantity: 1 });
  expect(await db.select().from(purchaseRequests)).toEqual(before);
  const base = { projectId, vendor: 'Fixture', poName: 'Private PO', shipToLabel: 'Private site', paymentNote: 'private payment', approvedTotalCents: 12345 };
  const [order] = await db.insert(purchaseOrders).values({ ...base, status: 'partial', placedAt: new Date() }).returning();
  await db.insert(purchaseOrders).values({ ...base, status: 'cancelled' });
  const orderId = order!.id;
  const [line] = await db.insert(purchaseOrderLines).values({ orderId, itemName: 'Fixture D85', quantity: 2, unitCostCents: 900 }).returning();
  const [open] = await db.insert(purchaseReturns).values({ orderId, orderLineId: line!.id, source: 'order_line',
    itemName: 'Fixture D85', status: 'requested', notes: 'private notes', refundExpectedCents: 12500 }).returning();
  const [closed] = await db.insert(purchaseReturns).values({ orderId, itemName: 'Done', status: 'closed' }).returning();
  const orders = (await call('orders_list', { status: 'shipped', projectId }).expect(200)).body.result;
  expect(orders.items).toEqual([expect.objectContaining({ id: orderId, status: 'partial' })]);
  const first = (await call('orders_list', { limit: 1 }).expect(200)).body.result;
  const second = (await call('orders_list', { offset: first.nextOffset, limit: 1 }).expect(200)).body.result;
  expect(second.items[0].id).not.toBe(first.items[0].id);
  const returns = (await call('returns_list', { orderId }).expect(200)).body.result;
  expect(returns.items).toEqual([expect.objectContaining({ id: open!.id, hasLabel: false })]);
  expect((await call('returns_list', { returnId: closed!.id }).expect(200)).body.result.items[0].status).toBe('closed');
  const candidates = (await call('return_candidates', { query: 'D85' }).expect(200)).body.result;
  expect(candidates).toContainEqual(expect.objectContaining({ sourceId: line!.id, openReturnId: open!.id }));
  expect(JSON.stringify([demand, unassigned, orders, returns, candidates])).not.toMatch(/private|cents|paymentNote|shipTo|costPerUnit|email|approvalReasons/i);
});
