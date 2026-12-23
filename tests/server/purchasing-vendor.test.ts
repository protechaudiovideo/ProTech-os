import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, purchaseOrders, purchaseRequests } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
});

const name = 'purchasing_request_vendor';
const endpoint = '/api/agent/tools/' + name;
const seller = 'Custom Shop';
async function fixture() {
  const admin = await createUser({ email: 'vendor@example.test', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.test', role: 'project_manager' });
  const technician = await createUser({ email: 'field@example.test', role: 'technician' });
  const owner = await loggedIn(admin.email);
  const office = await loggedIn(pm.email);
  const field = await loggedIn(technician.email);
  const createToken = async (userId: string, scope = 'purchasing:write') =>
    'Bearer ' +
    (
      await owner
        .post('/api/admin/tokens')
        .send({ name: 'Supplier verification', userId, scopes: [scope] })
        .expect(201)
    ).body.token;
  const write = await createToken(pm.id);
  const tool = (body: object, token = write) =>
    request(app).post(endpoint).set('Authorization', token).send(body);
  const mcp = async (input: object, token = write) => {
    const result = await request(app)
      .post('/mcp')
      .set('Authorization', token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: input } })
      .expect(200);
    return result.body.result;
  };
  const initial = (
    await office
      .post('/api/purchasing/requests')
      .send({
        itemName: 'Made to order fixture',
        partNumber: 'R-1',
        quantity: 2,
        unitCost: 41,
        isSundry: false,
        note: 'Do not publish the work notes.',
      })
      .expect(201)
  ).body;
  const path = '/api/purchasing/requests/' + initial.id;
  const selection = {
    requestId: initial.id,
    expectedVendor: initial.vendor,
    expectedRequestVersion: initial.requestVersion,
    vendor: seller,
  };
  const audits = () =>
    db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, initial.id), eq(auditLog.action, 'request.updated')));
  return {
    pm,
    admin,
    technician,
    office,
    owner,
    field,
    createToken,
    write,
    tool,
    mcp,
    initial,
    path,
    selection,
    audits,
  };
}
it('saves a verified seller once across the MCP, HTTP and staff views of the original request', async () => {
  const f = await fixture();
  const read = await f.createToken(f.pm.id, 'purchasing:read');
  const queue = async () =>
    (
      await request(app)
        .post('/api/agent/tools/purchasing_queue')
        .set('Authorization', read)
        .send({ unassignedOnly: true })
        .expect(200)
    ).body.result.items;
  expect(await queue()).toMatchObject([
    { id: f.initial.id, requestVersion: f.initial.requestVersion, vendor: null },
  ]);
  const [x, y] = await Promise.all([f.mcp(f.selection), f.mcp(f.selection)]);
  for (const value of [x, y]) expect(value?.isError).not.toBe(true);
  const both = [x, y].map((t) => JSON.parse(t.content[0].text));
  expect(both.map((t) => t.changed).sort()).toEqual([false, true]);
  const [item] = await queue();
  expect(item.requestVersion).not.toBe(f.initial.requestVersion);
  expect(item.vendor).toBe(seller);
  expect(JSON.stringify(both)).not.toMatch(/(?:4100|work notes|unitCost|customer)/);
  expect((await f.tool(f.selection).expect(200)).body.result).toMatchObject({
    id: f.initial.id,
    changed: false,
    requestVersion: item.requestVersion,
  });
  expect(await f.audits()).toMatchObject([
    { actorKind: 'bot', actorUserId: f.pm.id, before: { vendor: null }, after: { vendor: seller } },
  ]);
  expect(await db.select().from(purchaseRequests)).toMatchObject([
    { id: f.initial.id, source: 'manual', quantity: 2, unitCostCents: 4100, status: 'open' },
  ]);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
  await f.office
    .patch(f.path)
    .send({ expectedVendor: item.vendor, expectedRequestVersion: item.requestVersion, vendor: null })
    .expect(200);
  expect((await queue())[0].vendor).toBeNull();
  await f.tool(f.selection).expect(409);
  expect(await f.audits()).toHaveLength(2);
});
it('rejects a stale or partial vendor edit and preserves the changed request and saved order', async () => {
  const f = await fixture();
  await f.office.patch(f.path).send({ vendor: 'B&H' }).expect(400);
  await f.tool({ ...f.selection, expectedVendor: 'B&H' }).expect(409);
  const updated = (await f.office.patch(f.path).send({ quantity: 3 }).expect(200)).body;
  expect(updated.requestVersion).not.toEqual(f.initial.requestVersion);
  await f.tool(f.selection).expect(409);
  const { requestId, ...staff } = f.selection;
  await f.office.patch(f.path).send(staff).expect(409);
  const results = await Promise.all(
    ['Local Dealer', 'B&H'].map((vendor) =>
      f.office.patch(f.path).send({ ...staff, vendor, expectedRequestVersion: updated.requestVersion }),
    ),
  );
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  const current = results.find((r) => r.status === 200)!.body;
  expect(current).toMatchObject({ id: requestId, quantity: 3, status: 'open' });
  await f.owner
    .post('/api/purchasing/orders/prepare')
    .send({ requestIds: [requestId] })
    .expect(201);
  await f
    .tool({ ...f.selection, expectedRequestVersion: current.requestVersion, expectedVendor: current.vendor })
    .expect(409);
  expect(await db.select().from(purchaseRequests)).toMatchObject([
    { id: requestId, vendor: current.vendor, status: 'on_order' },
  ]);
  expect(await db.select().from(purchaseOrders)).toHaveLength(1);
});
it('never grants vendor authority to a read token, a field role or a token for another module', async () => {
  const f = await fixture();
  for (const who of [
    await f.createToken(f.admin.id, 'purchasing:read'),
    await f.createToken(f.pm.id, 'projects:write'),
    await f.createToken(f.technician.id),
  ]) {
    await f.tool(f.selection, who).expect(403);
    const result = await request(app)
      .post('/mcp')
      .set('Authorization', who)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 9, method: 'tools/list' })
      .expect(200);
    expect(result.body.result.tools.map((t: { name: string }) => t.name)).not.toContain(name);
  }
  await f.field
    .patch(f.path)
    .send({ vendor: seller, expectedVendor: null, expectedRequestVersion: f.initial.requestVersion })
    .expect(403);
  for (const more of [
    { unitCost: 1 },
    { quantity: 4 },
    { note: 'Bypass' },
    { purpose: 'standard' },
    { partNumber: 'ABC' },
  ])
    await f.tool({ ...f.selection, ...more }).expect(400);
  expect(await f.audits()).toHaveLength(0);
});
it('does not replace a custom seller with a partial alias, accept a placeholder or save private information', async () => {
  const f = await fixture();
  for (const vendor of [
    'Other vendor',
    'Vendor   SnapAV.com Supplies',
    'N/A',
    'https://example.org',
    'seller@example.com',
    'password abc123',
    'Card 0000 0000 0000 0000',
    'x'.repeat(121),
    '  ',
    'Demo\nLogin',
  ]) {
    const bad = await f.tool({ ...f.selection, vendor }).expect(400);
    expect(bad.text).not.toContain(vendor);
  }
  expect(await f.audits()).toHaveLength(0);
  const { requestId, ...staff } = f.selection;
  const changed = (
    await f.office
      .patch(f.path)
      .send({ ...staff, vendor: '  SnapAV.com ', quantity: 1, note: 'Tested stock' })
      .expect(200)
  ).body;
  expect(changed).toMatchObject({ id: requestId, vendor: 'SnapAV.com', quantity: 1, note: 'Tested stock' });
  expect(await f.audits()).toHaveLength(1);
});
