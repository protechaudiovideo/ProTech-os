import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { projects, purchaseOrders, purchaseRequests } from '@shared/schema';
import { projects as lists } from '@shared/schema/projects';
import { routeLine, VENDORS } from '../../server/purchasing/vendors';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const api = '/api/purchasing/';
const tools = '/api/agent/tools/purchasing_';
const snap = 'Snap One Partner Store';
const stock = /stock|inventory/i;
const routes = DEFAULT_BUSINESS_RULES.vendorRouting.routes;

afterEach(() => vi.unstubAllEnvs());

async function fixture() {
  await resetDb();
  const admin = await createUser({ email: 'owner@example.test', name: 'Owner', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.test', name: 'Manager', role: 'project_manager' });
  vi.stubEnv('PROTECH_OWNER_USER_ID', admin.id);
  const owner = await loggedIn(admin.email);
  const manager = await loggedIn(pm.email);
  const [job] = await db.insert(projects).values({ name: 'Theater', dtoolsStage: 'Accepted' }).returning();
  const [list] = await db.insert(lists).values({ name: 'Materials', coreProjectId: job!.id }).returning();
  await owner.post(api + 'jobs/' + list!.id + '/flags')
    .send({ depositCleared: true, expectedCoreProjectId: job!.id, expectedCustomerId: null })
    .expect(200);

  const add = async (itemName: string, vendor: string | null, projectId: string | null, unitCost = 45, partNumber = 'PX-2') =>
    (await manager.post(api + 'requests')
      .send({ itemName, vendor, projectId, unitCost, quantity: 1, partNumber, isSundry: false })
      .expect(201)).body;
  const prepare = (requestIds: string[]) => manager.post(api + 'orders/prepare').send({ requestIds });
  const approve = (id: string) => owner.post(api + 'orders/' + id + '/approve').send({ note: 'Reviewed' });
  const claim = (orderId: string) => owner.post(tools + 'order_claim').send({ orderId });
  const ready = async () => {
    const { body } = await owner.post(tools + 'orders_ready').send({}).expect(200);
    return body.result.orders.map((order: { orderId: string }) => order.orderId);
  };
  const restrict = () => owner.put('/api/business-rules/vendorRouting').send({
    routes: [...routes, { items: 'Fixtureworks', steps: ['Inventory only'], note: 'Use shop stock' }],
  }).expect(200);
  return { owner, manager, admin, listId: list!.id, add, prepare, approve, ready, claim, restrict };
}

function expectHold(res: request.Response) {
  expect.soft(res.status).toBe(409);
  if (res.status === 409) expect.soft(res.body.error).toMatch(stock);
}

it('keeps inventory-only panels out of every vendor route, even when an earlier rule matches the selected vendor', () => {
  const vendors = [...VENDORS.map(v => v.name), 'Another dealer'];
  const bypass = vendors.filter(vendor => {
    const route = routeLine({ itemName: 'Elite Core Panel', vendor }, DEFAULT_BUSINESS_RULES);
    return !route.inventoryOnly || route.vendor || route.fallbacks.length;
  });
  expect(bypass).toEqual([]);
});

it('preserves ordinary routing and distinguishes a vendor stock condition from inventory only', () => {
  expect(routeLine({ itemName: 'Araknis switch' }, DEFAULT_BUSINESS_RULES)).toMatchObject({ vendor: snap, inventoryOnly: false });
  expect(routeLine({ itemName: 'UniFi U7 Pro' }, DEFAULT_BUSINESS_RULES)).toMatchObject({
    vendor: 'Tri-State', fallbacks: ['B&H', 'UniFi Store'], inventoryOnly: false,
  });
});

it.each(['business', 'job'])('retains a manual %s request but rejects the entire mixed selection at preview and preparation', async kind => {
  const f = await fixture();
  const projectId = kind === 'job' ? f.listId : null;
  const panel = await f.add('Elite Core Panel', projectId ? snap : null, projectId);
  expect(panel).toMatchObject({ source: 'manual', projectId, projectItemId: null, status: 'open' });
  if (!projectId) await f.manager.patch(api + 'requests/' + panel.id).send({
    vendor: 'B&H', expectedVendor: panel.vendor, expectedRequestVersion: panel.requestVersion,
  }).expect(200);
  const shelf = await f.add('Rack shelf', 'Aurora', projectId, 25, 'SH-4');
  const requestIds = [shelf.id, panel.id];

  const token = await f.owner.post('/api/admin/tokens').send({
    name: 'Preview', userId: f.admin.id, scopes: ['purchasing:read'],
  }).expect(201);
  const preview = async (ids: string[]) => {
    const { body } = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token.body.token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name: 'purchasing_preview_orders', arguments: { requestIds: ids },
      } }).expect(200);
    return body.result;
  };
  const valid = await preview([shelf.id]);
  expect(JSON.parse(valid.content[0].text)).toMatchObject([{ projectId, vendor: 'Aurora' }]);
  const held = await preview(requestIds);
  expect.soft(held.isError).toBe(true);
  if (held.isError) expect(held.content[0].text).toMatch(stock);
  expectHold(await f.manager.post(tools + 'preview_orders').send({ requestIds }));
  expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  expectHold(await f.prepare(requestIds));
  expect.soft(await db.select({ id: purchaseOrders.id }).from(purchaseOrders)).toHaveLength(0);
  expect.soft(await db.select({ status: purchaseRequests.status }).from(purchaseRequests))
    .toEqual([{ status: 'open' }, { status: 'open' }]);
});

it('keeps unrelated approved purchases available when a stock-only rule changes', async () => {
  const f = await fixture();
  const r = await f.add('Rack shelf', snap, f.listId);
  const [order] = (await f.prepare([r.id]).expect(201)).body.orders;
  await f.restrict();
  expect(await f.ready()).toContain(order.id);
  const claimed = await f.claim(order.id).expect(200);
  expect(claimed.body.result).toMatchObject({ status: 'claimed', vendor: snap });
});

it('refuses owner approval after a stock-only rule takes effect', async () => {
  const f = await fixture();
  const r = await f.add('Fixtureworks remote', 'B&H', null, 525);
  const [order] = (await f.prepare([r.id]).expect(201)).body.orders;
  expect(order.status).toBe('needs_approval');
  await f.manager.post(api + 'orders/' + order.id + '/approve').send({}).expect(403);
  await f.restrict();
  expectHold(await f.approve(order.id));
  expect((await db.select({ status: purchaseOrders.status }).from(purchaseOrders))[0]?.status).toBe('needs_approval');
});

it.each([45, 525])('removes a previously approved $%i purchase from ready orders and refuses its claim', async price => {
  const f = await fixture();
  const r = await f.add('Fixtureworks remote', snap, f.listId, price);
  const [order] = (await f.prepare([r.id]).expect(201)).body.orders;
  const approved = price === 45 ? order : (await f.approve(order.id).expect(200)).body;
  expect(approved).toMatchObject({ approvedAuto: price === 45, status: 'approved' });
  expect(await f.ready()).toContain(order.id);
  await f.restrict();
  expect.soft(await f.ready()).not.toContain(order.id);
  const review = await f.owner.post(tools + 'order_holds').send({ orderId: order.id }).expect(200);
  expect.soft(review.body.result.holds).toContainEqual(expect.stringMatching(stock));
  expectHold(await f.claim(order.id));
  expect(await db.select({ status: purchaseOrders.status }).from(purchaseOrders)).toEqual([{ status: 'approved' }]);
});

it('allows a matching checkout, then withdraws it when an already claimed line becomes inventory only', async () => {
  const f = await fixture();
  const name = 'Fixtureworks remote';
  const r = await f.add(name, 'B&H', null);
  const [order] = (await f.prepare([r.id]).expect(201)).body.orders;
  await f.claim(order.id).expect(200);
  const cart = {
    orderId: order.id, vendor: 'B&H', shipMethod: 'Ground', taxCents: 0, shippingCents: 0, totalCents: 4500,
    lines: [{ lineId: order.lines[0].id, name, partNumber: 'PX-2', quantity: 1, unitPriceCents: 4500 }],
  };
  const check = async () => (await f.owner.post(tools + 'order_check_checkout').send(cart).expect(200)).body.result;
  expect(await check()).toMatchObject({ matches: true, holds: [] });
  await f.restrict();
  expect(await check()).toMatchObject({
    matches: false, paymentNote: null, holds: expect.arrayContaining([expect.stringMatching(stock)]),
  });
});
