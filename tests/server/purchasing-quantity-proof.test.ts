import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { DEFAULT_BUSINESS_RULES as rules } from '@shared/business-rules';
import { jobFlags, projects as jobs, purchaseOrders, purchaseRequests } from '@shared/schema';
import { featureSettings, items, projects } from '@shared/schema/projects';
import { folders, locations, items as inventory } from '@shared/schema/inventory';
import type { WarehouseBoard } from '@shared/fulfillment';
import { loadJob } from '../../server/purchasing/context';
import { computeShortages, syncShortageRequests } from '../../server/purchasing/shortage';
import { createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
});

async function fixture() {
  const admin = await createUser({ role: 'admin', email: 'test-purchasing@example.test' });
  const buyer = await loggedIn(admin.email);
  const [job] = await db.insert(jobs).values({ name: 'Test home', dtoolsStage: 'Accepted' }).returning();
  const [project] = await db
    .insert(projects)
    .values({ name: 'Room quantities', coreProjectId: job!.id, projectDate: '2032-10-30' })
    .returning();
  const projectId = project!.id;
  await db.insert(jobFlags).values({ projectId, coreProjectId: job!.id, depositClearedAt: new Date() });
  const [item] = await db
    .insert(items)
    .values({
      projectId,
      location: 'Den',
      itemName: 'Fixture speaker',
      modelPartSku: 'FX-10',
      vendor: 'B&H',
      costPerUnit: '100.00',
      qtyRequired: 4,
    })
    .returning();
  const itemId = item!.id;
  const jobContext = (await loadJob(db, projectId))!;
  const set = (fields: Partial<typeof items.$inferInsert>) =>
    db.update(items).set(fields).where(eq(items.id, itemId));
  const patch = (fields: object) =>
    buyer
      .patch('/api/projects/items/' + itemId)
      .send(fields)
      .expect(200);
  const demand = () => computeShortages(db, jobContext, rules);
  const sync = async () => {
    await syncShortageRequests(db, jobContext, rules);
    return db.select().from(purchaseRequests).where(eq(purchaseRequests.status, 'open'));
  };
  const prepare = async () => {
    const [request] = await sync();
    const response = await buyer
      .post('/api/purchasing/orders/prepare')
      .send({ requestIds: [request!.id] })
      .expect(201);
    expect(response.body.orders[0].status).toBe('approved');
    return { orderId: response.body.orders[0].id as string };
  };
  const tool = (name: string, args: object = {}) => buyer.post('/api/agent/tools/purchasing_' + name).send(args);
  const staging = '/api/inventory/staging';
  const record = (change: object) => buyer.post(staging).send({ eventId: randomUUID(), change }).expect(200);
  const plan = async () => {
    await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true })
      .onConflictDoUpdate({ target: featureSettings.id, set: { enabled: true } });
    await record({
      action: 'plan',
      itemId,
      room: 'Den',
      phase: 'install',
      quantity: 4,
      benchRequired: false,
      leadDays: 10,
      shippingDays: 1,
      testDays: 0,
      stagingDays: 1,
      returnDays: 30,
      eta: null,
      courier: null,
    });
  };
  const target = async () => {
    const board = (await buyer.get(staging).query({ projectId }).expect(200)).body as WarehouseBoard;
    const room = board.items[0]!.rooms[0]!;
    return { requirementId: room.id, revision: room.revision };
  };
  return { buyer, projectId, itemId, demand, set, patch, sync, prepare, tool, record, plan, target };
}

it('holds a stale approval when a location or count changes, preserving the approval and its review history', async () => {
  const f = await fixture();
  const cart = await f.prepare();
  const ready = async () => (await f.tool('orders_ready').expect(200)).body.result.orders;
  expect(await ready()).toMatchObject([cart]);
  const [original] = await db.select().from(purchaseOrders);
  await f.patch({ lastUpdatedStatus1: 'NextFab' });
  expect(await f.demand()).toEqual([]);
  expect(await ready()).toEqual([]);
  expect((await f.tool('order_get', cart).expect(200)).body.result).toMatchObject({
    status: 'approved',
    checkoutHeld: true,
  });
  const holds = (await f.tool('order_holds', cart).expect(200)).body.result.holds;
  expect(holds.join(' ')).toMatch(/confirm|reconcile/i);
  await f.tool('order_claim', cart).expect(409);
  await f.patch({ lastUpdatedStatus1: 'Not Ordered', qtyStaged: 1 });
  expect(await ready()).toEqual([]);
  await f.tool('order_claim', cart).expect(409);
  await f.patch({ qtyStaged: null, inBinReady: 'Yes' });
  await f.tool('order_claim', cart).expect(409);
  expect(await db.select().from(purchaseOrders)).toEqual([original]);
  await f.patch({ inBinReady: 'No' });
  await f.set({ lastUpdatedStatus1: 'Client-Supplied' });
  await f.tool('order_claim', cart).expect(409);
  await f.set({ lastUpdatedStatus1: 'Not Ordered', whoSuppliesItem: 'Client' });
  await f.tool('order_claim', cart).expect(409);
  await f.set({ whoSuppliesItem: null });
  expect(await ready()).toMatchObject([cart]);
});

it('distinguishes explicit overlapping counts from unconfirmed labels and never buys client-supplied units', async () => {
  const f = await fixture();
  await f.patch({ inBinReady: 'Yes' });
  expect(await f.demand()).toEqual([]);
  await f.patch({ qtyStaged: 1, qtyInstalled: 2 });
  expect(await f.demand()).toMatchObject([{ needed: 2, toOrder: 2 }]);
  await f.patch({ qtyOrdered: 2, qtyFromLocker: 1 });
  expect(await f.demand()).toMatchObject([{ needed: 1, toOrder: 1 }]);
  await f.patch({ qtyOrdered: 0, qtyFromLocker: 0, qtyStaged: 0, qtyInstalled: 0 });
  expect(await f.demand()).toMatchObject([{ needed: 4, toOrder: 4 }]);
  await f.patch({ inBinReady: 'No', qtyStaged: null, qtyInstalled: null });
  for (const status of [
    'Next Fab',
    'On-site',
    'Onsite',
    'Inventory',
    'Locker',
    'Van',
    'Client-Supplied',
    'In transit',
    'Couriered',
    'Ordered',
  ]) {
    await f.set({ lastUpdatedStatus1: status });
    expect(await f.demand(), status).toEqual([]);
  }
  await f.set({ lastUpdatedStatus1: 'Not Ordered', whoSuppliesItem: 'Client' });
  expect(await f.sync()).toEqual([]);
});

it('blocks stale saved demand at preview and preparation without writing a cart or mutating a read', async () => {
  const f = await fixture();
  const [open] = await f.sync();
  const selection = { requestIds: [open!.id] };
  await f.tool('preview_orders', selection).expect(200);
  await f.patch({ qtyStaged: 1 });
  const partial = (await f.tool('queue', { projectId: f.projectId }).expect(200)).body.result.items[0];
  expect(partial).toMatchObject({
    requests: [{ quantity: 4, quantityReviewRequired: true }],
    demand: [{ needed: 3, toOrder: 0 }],
  });
  await f.tool('preview_orders', selection).expect(409);
  await f.buyer.post('/api/purchasing/orders/prepare').send(selection).expect(409);
  await f.patch({ lastUpdatedStatus1: 'NextFab' });
  expect(await f.demand()).toMatchObject([{ needed: 3 }]);
  await f.patch({ qtyStaged: null });
  const queue = (await f.tool('queue', { projectId: f.projectId }).expect(200)).body.result;
  expect(queue.items[0]).toMatchObject({ demand: [], requests: [] });
  await f.buyer.post('/api/purchasing/orders/prepare').send(selection).expect(409);
  expect(await db.select().from(purchaseRequests)).toEqual([open]);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
  expect(await f.sync()).toEqual([]);
});

it('keeps legacy coverage while planning rooms, updates open quantities, and counts reservations only once', async () => {
  const f = await fixture();
  expect(await f.sync()).toMatchObject([{ quantity: 4 }]);
  await f.patch({ qtyStaged: 1 });
  expect(await f.sync()).toMatchObject([{ quantity: 3 }]);
  await f.plan();
  expect(await f.sync()).toMatchObject([{ quantity: 3 }]);
  await f.patch({ qtyStaged: 4 });
  expect(await f.sync()).toEqual([]);
  await f.patch({ qtyStaged: null, lastUpdatedStatus1: 'NextFab' });
  expect(await f.sync()).toEqual([]);
  await f.set({ lastUpdatedStatus1: 'Ordered', qtyOrdered: 0 });
  expect(await f.demand()).toEqual([]);
  await f.patch({ lastUpdatedStatus1: 'Not Ordered', qtyStaged: 2, qtyOrdered: 1 });
  const [location] = await db.insert(locations).values({ name: 'Warehouse' }).returning();
  const [folder] = await db.insert(folders).values({ locationId: location!.id, name: 'Speakers' }).returning();
  const [stock] = await db
    .insert(inventory)
    .values({
      name: 'Fixture speaker',
      barcode: 'FX-10',
      folderId: folder!.id,
      category: 'equipment',
      quantity: 1,
    })
    .returning();
  const reserve = { action: 'reserve', ...(await f.target()), quantity: 1, inventoryId: stock!.id };
  await f.set({ lastUpdatedStatus1: 'Client-Supplied' });
  await f.buyer.post('/api/inventory/staging').send({ eventId: randomUUID(), change: reserve }).expect(409);
  await f.set({ lastUpdatedStatus1: 'Not Ordered' });
  await f.buyer.post('/api/inventory/staging').send({ eventId: randomUUID(), change: reserve }).expect(409);
  await f.patch({ lastUpdatedStatus1: 'Inventory', qtyStaged: null });
  const held = await f.record(reserve);
  await f.buyer.patch('/api/projects/items/' + f.itemId).send({ lastUpdatedStatus1: 'Onsite' }).expect(409);
  expect(await f.demand()).toEqual([]);
  await f.record({
    action: 'receive',
    ...(await f.target()),
    quantity: 1,
    holder: 'Receiving',
    proof: 'Checked delivery',
    keepBox: true,
  });
  expect(await f.demand()).toMatchObject([{ needed: 2, freeStock: 0, toOrder: 2 }]);
  await f.record({
    action: 'receive',
    ...(await f.target()),
    quantity: 1,
    holder: 'Receiving',
    proof: 'Second delivery',
    keepBox: true,
  });
  const step = async (action: string, extra: object) => {
    const board: WarehouseBoard = (await f.buyer.get('/api/inventory/staging').query({ projectId: f.projectId }).expect(200)).body;
    const lot = board.items[0]!.rooms[0]!.lots.find(l => l.id === held.body.custodyId)!;
    await f.record({ action, custodyId: lot.id, revision: lot.revision, ...extra });
  };
  await step('pull', { proof: 'Stock count', holder: 'Cart' });
  await step('inspect', { proof: 'Checked', keepBox: true });
  await step('stage', { holder: 'Crew', bin: 'A' });
  await f.patch({ lastUpdatedStatus1: 'Onsite', qtyFromLocker: 1 });
  expect(await f.demand()).toMatchObject([{ needed: 1, toOrder: 1 }]);
  const remainder = await f.prepare();
  expect((await f.tool('orders_ready').expect(200)).body.result.orders).toMatchObject([
    { ...remainder, lines: [{ quantity: 1 }] },
  ]);
});

it('rechecks claimed carts immediately before checkout and keeps evidence of an existing supplier order', async () => {
  const f = await fixture();
  const cart = await f.prepare();
  const claimed = (await f.tool('order_claim', cart).expect(200)).body.result;
  const line = claimed.lines[0];
  const checkout = () =>
    f.tool('order_check_checkout', {
      ...cart,
      vendor: claimed.vendor,
      shipMethod: 'Ground',
      taxCents: 0,
      shippingCents: 0,
      totalCents: 40000,
      lines: [
        { lineId: line.lineId, name: line.name, partNumber: line.partNumber, quantity: 4, unitPriceCents: 10000 },
      ],
    });
  expect((await checkout().expect(200)).body.result.matches).toBe(true);
  await f.patch({ qtyInstalled: 1 });
  expect((await checkout().expect(200)).body.result).toMatchObject({ matches: false, paymentNote: null });
  await f.patch({ qtyInstalled: null, lastUpdatedStatus1: 'Van' });
  expect((await checkout().expect(200)).body.result.matches).toBe(false);
  await f
    .tool('order_report_placed', {
      ...cart,
      vendorOrderNumber: 'FIXTURE-RECEIPT',
      total: 400,
      shipMethod: 'Ground',
      lines: [{ name: line.name, partNumber: line.partNumber, quantity: 4, unitPrice: 100 }],
      confirmationText: 'Existing test receipt',
    })
    .expect(200);
  expect(await db.select().from(purchaseOrders)).toMatchObject([
    { status: 'placed', mismatchStatus: 'open', vendorOrderNumber: 'FIXTURE-RECEIPT' },
  ]);
  // A manual correction to the list cannot erase confirmed vendor coverage.
  await f.patch({ qtyOrdered: 0, lastUpdatedStatus1: 'Not Ordered' });
  expect(await f.sync()).toEqual([]);
});

it('holds an Onsite line with ten required and one ordered until a count or shipment correction explains it', async () => {
  const f = await fixture();
  await f.set({
    qtyRequired: 10,
    qtyOrdered: 1,
    qtyFromLocker: 0,
    qtyStaged: null,
    qtyInstalled: null,
    installed: 'No',
    lastUpdatedStatus1: 'Onsite',
  });
  expect(await f.demand()).toEqual([]);
  expect(await f.sync()).toEqual([]);
  expect(await db.select().from(purchaseRequests)).toEqual([]);
  await f.patch({ qtyStaged: 0, qtyInstalled: 0 });
  expect(await f.demand()).toEqual([]);
  await f.patch({ qtyStaged: 3 });
  expect(await f.sync()).toMatchObject([{ quantity: 7 }]);
  await f.patch({ qtyStaged: null, qtyInstalled: 4, qtyOrdered: 0 });
  expect(await f.sync()).toMatchObject([{ quantity: 6 }]);
  await f.patch({ qtyInstalled: null, qtyOrdered: 1, qtyFromLocker: 2 });
  expect(await f.sync()).toMatchObject([{ quantity: 7 }]);
  await f.patch({ qtyFromLocker: 0, lastUpdatedStatus1: 'NextFab' });
  expect(await f.sync()).toEqual([]);
  for (const status of ['Ordered', 'In Transit', 'Couriered']) {
    await f.patch({ lastUpdatedStatus1: status });
    // Changing status to Ordered prefills the entire required quantity.
    if (status === 'Ordered') await f.patch({ qtyOrdered: 1 });
    expect(await f.sync(), status).toMatchObject([{ quantity: 9 }]);
  }
});

it('rechecks a partial order against the location before claim and checkout without revoking approval', async () => {
  const f = await fixture();
  await f.patch({ qtyRequired: 10, qtyOrdered: 1, lastUpdatedStatus1: 'In Transit' });
  const cart = await f.prepare();
  const [approved] = await db.select().from(purchaseOrders);
  await f.patch({ lastUpdatedStatus1: 'Onsite', qtyStaged: 0 });
  expect((await f.tool('orders_ready').expect(200)).body.result.orders).toEqual([]);
  expect((await f.tool('order_holds', cart).expect(200)).body.result.holds.join(' ')).toMatch(/location/i);
  await f.tool('order_claim', cart).expect(409);
  expect(await db.select().from(purchaseOrders)).toEqual([approved]);
  await f.patch({ qtyStaged: 1 });
  const claimed = (await f.tool('order_claim', cart).expect(200)).body.result;
  const line = claimed.lines[0];
  expect(line.quantity).toBe(9);
  const checkout = () =>
    f.tool('order_check_checkout', {
      ...cart,
      vendor: claimed.vendor,
      shipMethod: 'Ground',
      taxCents: 0,
      shippingCents: 0,
      totalCents: 90000,
      lines: [
        { lineId: line.lineId, name: line.name, partNumber: line.partNumber, quantity: 9, unitPriceCents: 10000 },
      ],
    });
  expect((await checkout().expect(200)).body.result.matches).toBe(true);
  await f.patch({ qtyStaged: null });
  expect((await checkout().expect(200)).body.result).toMatchObject({ matches: false, paymentNote: null });
  await f.patch({ qtyInstalled: 2 });
  expect((await checkout().expect(200)).body.result.matches).toBe(false);
});

it('distinguishes a placed supplier order from a counted receipt without double counting the units', async () => {
  const f = await fixture();
  const cart = await f.prepare();
  const [line] = (await f.tool('order_claim', cart).expect(200)).body.result.lines;
  await f
    .tool('order_report_placed', {
      ...cart,
      vendorOrderNumber: 'FIXTURE-INBOUND',
      total: 400,
      shipMethod: 'Ground',
      lines: [{ name: line.name, partNumber: line.partNumber, quantity: 4, unitPrice: 100 }],
      confirmationText: 'Supplier confirms order',
    })
    .expect(200);
  await f.patch({ qtyRequired: 10, lastUpdatedStatus1: 'NextFab' });
  expect(await f.demand()).toEqual([]);
  await f.buyer
    .post('/api/purchasing/orders/' + cart.orderId + '/receive')
    .send({ lines: [{ lineId: line.lineId, quantity: 4 }] })
    .expect(200);
  expect(await f.demand()).toMatchObject([{ needed: 6, toOrder: 6 }]);
});
