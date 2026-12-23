import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { DEFAULT_BUSINESS_RULES as rules } from '@shared/business-rules';
import { runTimingReminders } from '../../server/automations/timing';
import { addDays } from '../../server/lifecycle/store';
import {
  inboxItems,
  jobLifecycle,
  jobFlags,
  projects as jobs,
  purchaseOrders,
  purchaseRequests,
} from '@shared/schema';
import { folders, items as inventory, locations } from '@shared/schema/inventory';
import { featureSettings, items, projects } from '@shared/schema/projects';
import { loadJob } from '../../server/purchasing/context';
import { syncShortageRequests } from '../../server/purchasing/shortage';
import { createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
});

const label = 'Custom wall keypad';
const model = 'K-6-WH';

async function fixture(sku: string | null = null, quantity = 1, type = 'Equipment') {
  const owner = await createUser({ role: 'admin', email: 'order-review@example.test' });
  const user = await loggedIn(owner.email);
  const [job] = await db.insert(jobs).values({ name: 'North addition', dtoolsStage: 'Accepted' }).returning();
  const [p] = await db
    .insert(projects)
    .values({ name: 'Keypads', coreProjectId: job!.id, projectDate: '2032-10-30' })
    .returning();
  const projectId = p!.id;
  await db.insert(jobFlags).values({ projectId, coreProjectId: job!.id, depositClearedAt: new Date() });
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
  const [m] = await db
    .insert(items)
    .values({
      projectId,
      location: 'Hall',
      itemName: label,
      itemType: type,
      modelPartSku: sku,
      vendor: 'B&H',
      costPerUnit: '40.00',
      qtyRequired: quantity,
    })
    .returning();
  const [warehouse] = await db.insert(locations).values({ name: 'Warehouse' }).returning();
  const [bin] = await db.insert(folders).values({ name: 'Keypads', locationId: warehouse!.id }).returning();
  const stock = async (barcode: string | null, quantity = 1) => {
    const [unit] = await db
      .insert(inventory)
      .values({ folderId: bin!.id, name: label, barcode, quantity, category: 'equipment' })
      .returning();
    return unit!.id;
  };
  const tool = (name: string, body: object = {}) =>
    user.post('/api/agent/tools/purchasing_' + name).send(body);
  const queue = async () => (await tool('queue', { projectId }).expect(200)).body.result.items[0];
  const sync = async () => {
    const job = (await loadJob(db, projectId))!;
    await syncShortageRequests(db, job, rules);
    return db.select().from(purchaseRequests);
  };
  const prepare = (id: string) => user.post('/api/purchasing/orders/prepare').send({ requestIds: [id] });
  const approve = (id: string) => user.post('/api/purchasing/orders/' + id + '/approve').send({});
  const stage = async () =>
    (await user.post('/api/agent/tools/inventory_staging').send({ projectId }).expect(200)).body.result
      .items[0];
  return { user, tool, stock, queue, sync, prepare, approve, stage, projectId, id: m!.id };
}

it('routes a named custom equipment line for an explicit decision and preserves the approved choice', async () => {
  const f = await fixture();
  const [row] = await f.sync();
  const selection = { requestIds: [row!.id] };
  expect((await f.queue()).requests).toMatchObject([{ id: row!.id, modelReviewRequired: true }]);
  const preview = (await f.tool('preview_orders', selection).expect(200)).body.result;
  expect(preview[0].requests).toMatchObject([{ id: row!.id, modelReviewRequired: true }]);
  expect((await f.tool('review_requests', selection).expect(200)).body.result.requests).toMatchObject([
    { modelReviewRequired: true },
  ]);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
  const [order] = (await f.prepare(row!.id).expect(201)).body.orders;
  expect(order.status).toBe('needs_approval');
  expect(order.approvalReasons.join(' ')).toMatch(/model or part number/i);
  const cart = { orderId: order.id };
  expect((await f.tool('orders_ready').expect(200)).body.result.orders).toEqual([]);
  await f.tool('order_claim', cart).expect(409);
  const mike = await createUser({ role: 'project_manager', email: 'manager@example.test' });
  const pm = await loggedIn(mike.email);
  await pm
    .post('/api/purchasing/orders/' + order.id + '/approve')
    .send({})
    .expect(403);
  await f.approve(order.id).expect(200);
  expect((await f.tool('orders_ready').expect(200)).body.result.orders).toMatchObject([cart]);
  expect(await db.select().from(purchaseOrders)).toMatchObject([{ approvedAuto: false, placedAt: null }]);
});

it('rechecks an old automatic cart with a blank model even when the recorded request and cart agree', async () => {
  const f = await fixture();
  const [request] = await f.sync();
  const [order] = (await f.prepare(request!.id).expect(201)).body.orders;
  // An older version could mark this same pair of blank fields approved automatically.
  await db
    .update(purchaseOrders)
    .set({ status: 'approved', approvedAuto: true, approvedAt: new Date(), approvalReasons: [] })
    .where(eq(purchaseOrders.id, order.id));
  const cart = { orderId: order.id };
  expect((await f.tool('orders_ready').expect(200)).body.result.orders).toEqual([]);
  expect((await f.tool('order_get', cart).expect(200)).body.result.checkoutHeld).toBe(true);
  expect((await f.tool('order_claim', cart).expect(409)).text).toMatch(/model or part number/i);
});

it('does not require a manufactured part number for a named sundry', async () => {
  const f = await fixture(null, 1, 'Sundries');
  const [row] = await f.sync();
  expect((await f.queue()).requests[0].modelReviewRequired).toBeUndefined();
  expect((await f.prepare(row!.id).expect(201)).body.orders).toMatchObject([
    { status: 'approved', approvedAuto: true },
  ]);
});

it('accepts a fresh queue vendor edit after a schedule change without writing the projected deadline', async () => {
  const f = await fixture(model);
  const [saved] = await f.sync();
  await db.update(projects).set({ projectDate: '2032-11-20' }).where(eq(projects.id, f.projectId));
  const moved = await f.queue();
  const [item] = moved.requests;
  expect(item.neededBy).toBe(moved.timing.orderBy);
  expect(item.neededBy).not.toBe(saved!.neededBy);
  const selection = {
    requestId: item.id,
    expectedVendor: item.vendor,
    expectedRequestVersion: item.requestVersion,
    vendor: 'Custom Shop',
  };
  const changed = (await f.tool('request_vendor', selection).expect(200)).body.result;
  expect(changed).toMatchObject({ changed: true, vendor: selection.vendor });
  expect((await f.queue()).requests).toMatchObject([
    { id: saved!.id, requestVersion: changed.requestVersion, neededBy: item.neededBy, vendor: selection.vendor },
  ]);
  await f.tool('request_vendor', { ...selection, vendor: 'Aurora' }).expect(409);
  expect(await db.select().from(purchaseRequests)).toMatchObject([
    { id: saved!.id, neededBy: saved!.neededBy, vendor: selection.vendor, source: 'shortage' },
  ]);
});

it.each(['stock_conflict', 'stock_only'])('keeps %s on a linked request after staff correct its quantity', async code => {
  const f = await fixture(model, 2);
  const [saved] = await f.sync();
  const edit = await f.user.patch('/api/purchasing/requests/' + saved!.id).send({ quantity: 1 }).expect(200);
  expect(edit.body).toMatchObject({ source: 'manual', projectItemId: f.id, quantity: 1 });
  const selection = { requestIds: [saved!.id] };
  await f.tool('preview_orders', selection).expect(200);
  const { scope } = (await f.user.post('/api/purchasing/review/requests').send(selection).expect(200)).body;
  expect(scope).toMatch(/^[a-f0-9]{64}$/);
  if (code === 'stock_conflict') {
    await f.stock('K-8-BK');
    await f.stock(null);
  } else {
    // Category is on the current job line only. The request name and vendor have not changed.
    await db.update(items).set({ category: 'Elite Core panels' }).where(eq(items.id, f.id));
  }
  const [held] = (await f.queue()).requests;
  expect(held.purchaseHold).toMatch(/inventory|stock/i);
  const reselected = await f.tool('request_vendor', {
    requestId: held.id, expectedVendor: held.vendor, expectedRequestVersion: held.requestVersion, vendor: held.vendor,
  }).expect(200);
  expect(reselected.body.result).toMatchObject({ changed: false, purchaseHold: held.purchaseHold });
  const review = (await f.tool('review_requests', selection).expect(200)).body.result;
  expect(review).toMatchObject({ purchaseHold: held.purchaseHold, scope: null });
  for (const response of [await f.tool('preview_orders', selection), await f.prepare(saved!.id)]) {
    expect(response.status).toBe(409);
    expect(response.body.code).toBe(code);
  }
  await db.update(jobFlags).set({ depositClearedAt: null }).where(eq(jobFlags.projectId, f.projectId));
  const early = await f.user.post('/api/purchasing/review/early').send({
    ...selection, projectId: f.projectId, scope, confirmEarly: true, evidence: 'Before the stock check',
  }).expect(409);
  expect(early.body.code).toBe(code);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
  expect(await db.select().from(purchaseRequests)).toMatchObject([
    { id: saved!.id, status: 'open', orderId: null, quantity: 1 },
  ]);
});

it('allows a separately requested extra through owner review without linking it to an unrelated stock hold', async () => {
  const f = await fixture(model);
  await f.stock('K-8-BK');
  await f.stock(null);
  expect((await f.queue()).demand).toMatchObject([{ stockConflict: true }]);
  const extra = await f.user.post('/api/purchasing/requests').send({
    projectId: f.projectId, itemName: 'Additional receiver', partNumber: 'RX-5', vendor: 'B&H',
    quantity: 1, unitCost: 525, isSundry: false,
  }).expect(201);
  expect(extra.body.projectItemId).toBeNull();
  const [order] = (await f.prepare(extra.body.id).expect(201)).body.orders;
  expect(order.status).toBe('needs_approval');
  await f.approve(order.id).expect(200);
  expect((await f.tool('orders_ready').expect(200)).body.result.orders).toMatchObject([{ orderId: order.id }]);
});

it('keeps a single request on hold when two coded stock units share its name and no model was specified', async () => {
  const f = await fixture();
  const [saved] = await f.sync();
  await f.stock(model);
  await f.stock('K-8-BK');
  const held = await f.queue();
  expect(held.demand).toMatchObject([{ freeStock: 0, stockConflict: true, toOrder: 0 }]);
  expect(held.requests).toMatchObject([{ id: saved!.id, stockConflict: true }]);
  expect(await f.sync()).toMatchObject([{ id: saved!.id, status: 'open' }]);
  expect(await f.sync()).toMatchObject([{ id: saved!.id, status: 'open' }]);
  expect((await f.tool('preview_orders', { requestIds: [saved!.id] }).expect(409)).text).toMatch(
    /stock|model/i,
  );
  expect((await f.prepare(saved!.id).expect(409)).text).toMatch(/stock|model/i);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
  expect((await f.stage()).stock).toEqual([]);
  await db.update(items).set({ modelPartSku: model }).where(eq(items.id, f.id));
  expect((await f.queue()).demand).toMatchObject([{ freeStock: 1, toOrder: 0 }]);
  expect(await f.sync()).toMatchObject([{ id: saved!.id, status: 'cancelled' }]);
  expect((await f.stage()).stock).toMatchObject([{ available: 1 }]);
});

it('allows the exact unit but suppresses a new order for a balance that may already be on the shelf', async () => {
  const f = await fixture(model, 2);
  await f.stock('K-8-BK');
  const known = await f.stock(model);
  const unknown = await f.stock(null);
  expect((await f.queue()).demand).toMatchObject([{ freeStock: 1, toOrder: 0, stockConflict: true }]);
  expect((await f.stage()).stock).toMatchObject([{ id: known, available: 1 }]);
  expect(await f.sync()).toEqual([]);
  // The warehouse verifies that the unidentified unit is a different model.
  await db.update(inventory).set({ barcode: 'K-8-BK' }).where(eq(inventory.id, unknown));
  expect((await f.queue()).demand).toMatchObject([{ freeStock: 1, toOrder: 1 }]);
  expect(await f.sync()).toMatchObject([{ status: 'open', quantity: 1, partNumber: model }]);
});

it('blocks an approved cart when currently ambiguous stock may cover the shortage, even after a prior check', async () => {
  const f = await fixture(model);
  const [saved] = await f.sync();
  const [order] = (await f.prepare(saved!.id).expect(201)).body.orders;
  const cart = { orderId: order.id };
  expect((await f.tool('orders_ready').expect(200)).body.result.orders).toMatchObject([cart]);
  await f.stock('K-8-BK');
  const unknown = await f.stock(null);
  expect((await f.tool('orders_ready').expect(200)).body.result.orders).toEqual([]);
  expect((await f.tool('order_holds', cart).expect(200)).body.result.holds.join(' ')).toMatch(/stock|model/i);
  await f.tool('order_claim', cart).expect(409);
  await db.update(inventory).set({ barcode: 'K-8-BK' }).where(eq(inventory.id, unknown));
  await f.tool('order_claim', cart).expect(200);
  expect(await db.select().from(purchaseOrders)).toMatchObject([{ status: 'claimed', placedAt: null }]);
});

it('sends a single verification reminder, never a courier order, for inventory-only or ambiguous stock', async () => {
  const f = await fixture();
  const [list] = await db.select().from(projects).where(eq(projects.id, f.projectId));
  const install = '2032-10-30';
  await db.insert(jobLifecycle).values({ jobId: list!.coreProjectId!, installStart: install });
  await f.stock('K-8-BK');
  await f.stock(model);
  await db
    .insert(items)
    .values({ projectId: f.projectId, itemName: 'Elite Core Panel', qtyRequired: 1, location: 'Hall' });
  const run = async (days: number) => (await runTimingReminders(db, addDays(install, -days))).fired;
  expect((await run(4)).courier_check).toBe(0);
  expect((await run(1)).missing_tomorrow).toBe(1);
  expect((await run(1)).missing_tomorrow).toBe(0);
  const [message] = await db.select().from(inboxItems);
  expect(message!.body).toContain('Elite Core Panel');
  expect(message!.body).toContain(label);
  expect(message!.body).not.toMatch(/order|courier/i);
  expect(await f.sync()).toEqual([]);
  const board = (await f.user.post('/api/agent/tools/inventory_staging').send({}).expect(200)).body.result;
  expect(board.tasks).toHaveLength(2);
  expect(board.tasks.find((x: { itemId: string }) => x.itemId === f.id)).toMatchObject({
    stockCheck: { status: 'conflict', needed: 1, available: 0 },
  });
  expect((await f.stage()).stockCheck?.status).toBeDefined();
});

it('keeps a fully covered stock action visible when no new vendor request is needed', async () => {
  const f = await fixture(model);
  await f.stock(model, 2);
  expect(await f.sync()).toEqual([]);
  const daily = (await f.user.post('/api/agent/tools/inventory_staging').send({}).expect(200)).body.result;
  expect(daily.tasks).toMatchObject([
    { itemId: f.id, stockCheck: { status: 'available', needed: 1, available: 2 } },
  ]);
  expect((await f.stage()).stockCheck).toEqual({ status: 'available', needed: 1, available: 2 });
  expect(await db.select().from(purchaseOrders)).toEqual([]);
});
