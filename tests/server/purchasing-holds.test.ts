import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { DEFAULT_BUSINESS_RULES as rules } from '@shared/business-rules';
import { runTimingReminders } from '../../server/automations/timing';
import { addDays, localDate } from '../../server/lifecycle/store';
import { jobFlags, jobLifecycle, notifications, projects as jobs, purchaseOrderEvents, purchaseOrders, purchaseRequests } from '@shared/schema';
import { featureSettings, items, projects } from '@shared/schema/projects';
import type { WarehouseBoard } from '@shared/fulfillment';
import { blockingGates, loadJob, loadJobs } from '../../server/purchasing/context';
import { fulfillmentDeposit } from '../../server/purchasing/fulfillment';
import { computeShortages, syncShortageRequests } from '../../server/purchasing/shortage';
import { refreshAllShortages } from '../../server/purchasing/watch';
import { createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
});

const message = /on hold/i;
const line = { name: 'Test speaker', partNumber: 'TEST-3', quantity: 1, unitPriceCents: 10000 };
const path = '/api/purchasing';

async function fixture(cleared = true) {
  const admin = await createUser({ role: 'admin', email: 'buyer@example.test' });
  const buyer = await loggedIn(admin.email);
  const [job] = await db.insert(jobs).values({ name: 'Test job', dtoolsStage: 'Accepted' }).returning();
  const jobId = job!.id;
  const [list] = await db
    .insert(projects)
    .values({ name: 'Den', coreProjectId: jobId, projectDate: '2032-10-30' })
    .returning();
  const projectId = list!.id;
  await db
    .insert(jobFlags)
    .values({ projectId, coreProjectId: jobId, depositClearedAt: cleared ? new Date() : null });
  const [item] = await db
    .insert(items)
    .values({
      projectId,
      location: 'Den',
      itemName: line.name,
      modelPartSku: line.partNumber,
      vendor: 'B&H',
      qtyRequired: line.quantity,
      costPerUnit: '100.00',
    })
    .returning();
  const tool = (name: string, args: object = {}) => buyer.post('/api/agent/tools/purchasing_' + name).send(args);
  const status = (status: string) =>
    buyer
      .patch('/api/projects/projects/' + projectId)
      .send({ status })
      .expect(200);
  const context = async () => (await loadJob(db, projectId))!;
  const request = async () => {
    await syncShortageRequests(db, await context(), rules);
    const [row] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.projectId, projectId));
    return { requestIds: [row!.id] };
  };
  const prepare = async () => {
    const res = await buyer
      .post(path + '/orders/prepare')
      .send(await request())
      .expect(201);
    expect(res.body.orders[0].status).toBe('approved');
    return { orderId: res.body.orders[0].id as string };
  };
  return { buyer, jobId, projectId, itemId: item!.id, tool, status, context, request, prepare };
}

it('skips held demand in daily refresh and bulk lists while keeping the deposit and other lists in safety checks', async () => {
  const f = await fixture(false);
  const [other] = await db.insert(projects).values({ name: 'Other room', coreProjectId: f.jobId }).returning();
  await db.insert(jobFlags).values({ projectId: other!.id, coreProjectId: f.jobId, depositClearedAt: new Date() });
  await f.status('On Hold');
  expect((await loadJobs(db)).map((j) => j.projectId)).toEqual([other!.id]);
  const held = await f.context();
  expect(held).toMatchObject({ active: false, accepted: true, depositCleared: false });
  expect(blockingGates(held).join(' ')).toMatch(message);
  expect(await computeShortages(db, held, rules)).toEqual([]);
  expect(await refreshAllShortages(db)).toBe(0);
  expect(await db.select().from(purchaseRequests)).toEqual([]);
  expect(await fulfillmentDeposit(db, f.jobId)).toBe(false);
  expect((await f.tool('queue').expect(200)).body.result.items).toMatchObject([{ projectId: other!.id }]);
  expect((await f.buyer.get(path + '/jobs').expect(200)).body).toMatchObject([{ projectId: other!.id }]);
  await f.buyer.get(path + '/to-order/' + f.projectId).expect(404);
  await f.buyer
    .post(path + '/requests')
    .send({ projectId: f.projectId, itemName: 'Mount', quantity: 1 })
    .expect(400);
  await f.status('Active');
  expect(await refreshAllShortages(db)).toBe(1);
});

it('holds a saved selection at preview and preparation while allowing an exact read of the original request', async () => {
  const f = await fixture();
  const selection = await f.request();
  const before = await db.select().from(purchaseRequests);
  await f.status('On Hold');
  const attempt = await f.buyer.post(path + '/orders/prepare').send(selection);
  expect(attempt.status).toBe(409);
  expect(attempt.text).toMatch(message);
  expect((await f.tool('preview_orders', selection).expect(409)).text).toMatch(message);
  expect((await f.tool('queue', { projectId: f.projectId }).expect(200)).body.result.items).toMatchObject([
    {
      purchaseHold: expect.stringMatching(message),
      depositCleared: true,
      requests: [{ id: selection.requestIds[0], status: 'open' }],
      demand: [],
    },
  ]);
  expect((await f.buyer.get(path + '/to-order').expect(200)).body.jobs).toEqual([]);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
  expect(await db.select().from(purchaseRequests)).toEqual(before);
  await f.status('Active');
  await f.buyer
    .post(path + '/orders/prepare')
    .send(selection)
    .expect(201);
});

it('cannot turn an earlier owner review into a deposit exception while the project is held', async () => {
  const f = await fixture(false);
  const selection = await f.request();
  const preview = await f.tool('review_requests', selection).expect(200);
  expect(preview.body.result.scope).toBeTruthy();
  await f.status('On Hold');
  const early = {
    ...selection,
    projectId: f.projectId,
    scope: preview.body.result.scope,
    evidence: 'Branch confirmed availability',
    confirmEarly: true,
  };
  const attempt = await f.buyer.post(path + '/review/early').send(early);
  expect(attempt.status).toBe(409);
  expect(attempt.text).toMatch(message);
  expect((await f.tool('review_requests', selection).expect(200)).body.result).toMatchObject({
    purchaseHold: expect.stringMatching(message),
    scope: null,
  });
  expect(await db.select().from(purchaseOrders)).toEqual([]);
});

it('revalidates a pending owner decision and a previously approved cart before claim without erasing approval', async () => {
  const f = await fixture();
  const cart = await f.prepare();
  const ready = async () => (await f.tool('orders_ready').expect(200)).body.result.orders;
  expect(await ready()).toMatchObject([cart]);
  const before = await db.select().from(purchaseOrders);
  await f.status('On Hold');
  expect((await f.tool('order_claim', cart).expect(409)).text).toMatch(message);
  await f.buyer
    .post(path + '/review/orders/' + cart.orderId + '/recheck')
    .send({})
    .expect(409);
  expect(await ready()).toEqual([]);
  expect((await f.tool('order_get', cart).expect(200)).body.result).toMatchObject({
    status: 'approved',
    checkoutHeld: true,
  });
  expect((await f.tool('order_holds', cart).expect(200)).body.result.holds.join(' ')).toMatch(message);
  expect(await db.select().from(purchaseOrders)).toEqual(before);
  await f.status('Active');
  await f.tool('order_claim', cart).expect(200);
  await f
    .tool('order_report_changed', { ...cart, changes: [{ kind: 'price_change', detail: 'Review vendor price' }] })
    .expect(200);
  await f.status('On Hold');
  const approve = () => f.buyer.post(path + '/orders/' + cart.orderId + '/approve').send({});
  expect((await approve().expect(409)).text).toMatch(message);
  expect(await db.select().from(purchaseOrders)).toMatchObject([{ status: 'needs_approval' }]);
  await f.status('Active');
  await approve().expect(200);
  expect(await ready()).toMatchObject([cart]);
});

it('stops checkout of a held claim and preserves late receipts, check-in and room custody', async () => {
  const f = await fixture();
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
  const staging = '/api/inventory/staging';
  const record = (change: object) => f.buyer.post(staging).send({ eventId: randomUUID(), change }).expect(200);
  const board = async () =>
    (await f.buyer.get(staging).query({ projectId: f.projectId }).expect(200)).body as WarehouseBoard;
  await record({
    action: 'plan',
    itemId: f.itemId,
    room: 'Den',
    phase: 'install',
    quantity: 1,
    benchRequired: false,
    leadDays: 10,
    shippingDays: 1,
    testDays: 0,
    stagingDays: 1,
    returnDays: 30,
    eta: null,
    courier: null,
  });
  const before = (await board()).items[0]!;
  const cart = await f.prepare();
  const claim = (await f.tool('order_claim', cart).expect(200)).body.result;
  const lineId = claim.lines[0].lineId;
  const checkout = async () =>
    (
      await f
        .tool('order_check_checkout', {
          ...cart,
          vendor: claim.vendor,
          shipMethod: 'Ground',
          taxCents: 0,
          shippingCents: 0,
          totalCents: 10000,
          lines: [{ lineId, ...line }],
        })
        .expect(200)
    ).body.result;
  expect((await checkout()).matches).toBe(true);
  await f.status('On Hold');
  expect(await checkout()).toMatchObject({
    matches: false,
    paymentNote: null,
    holds: expect.arrayContaining([expect.stringMatching(message)]),
  });
  expect((await board()).items[0]!.history).toEqual(before.history);
  await f
    .tool('order_report_failed', { ...cart, reason: 'Supplier confirmation delayed', uncertain: true })
    .expect(200);
  const receipt = {
    confirmedPurchased: true,
    vendorOrderNumber: 'TEST-17',
    shipMethod: 'Ground',
    totalCents: 10000,
    confirmationText: 'Supplier receipt confirmed',
    lines: [line],
  };
  const reconcile = () => f.buyer.post(path + '/review/orders/' + cart.orderId + '/receipt').send(receipt);
  expect((await reconcile().expect(200)).body).toMatchObject({ status: 'placed', mismatchStatus: 'open' });
  await reconcile().expect(409);
  await f.buyer
    .post(path + '/orders/' + cart.orderId + '/receive')
    .send({ lines: [{ lineId, quantity: 1 }] })
    .expect(200);
  const room = (await board()).items[0]!.rooms[0]!;
  await record({
    action: 'receive',
    requirementId: room.id,
    revision: room.revision,
    orderLineId: lineId,
    quantity: 1,
    holder: 'Warehouse',
    proof: 'Counted one unit',
    keepBox: true,
  });
  expect((await board()).items[0]!.rooms[0]!.lots).toMatchObject([{ state: 'received', quantity: 1 }]);
  expect((await db.select().from(purchaseOrderEvents)).map((e) => e.kind)).toEqual(
    expect.arrayContaining(['approved', 'claimed', 'verified_receipt', 'received']),
  );
  expect(await db.select().from(purchaseOrders)).toMatchObject([
    { status: 'received', vendorOrderNumber: receipt.vendorOrderNumber },
  ]);
});

it('recognizes legacy spellings and does not expose a closed list as paused', async () => {
  const f = await fixture();
  for (const source of [{ status: 'on_hold' }, { dtoolsStage: 'On-Hold' }, { dtoolsStageGroup: ' ON  HOLD ' }]) {
    await db
      .update(jobs)
      .set({ status: 'active', dtoolsStage: 'Accepted', dtoolsStageGroup: null, ...source })
      .where(eq(jobs.id, f.jobId));
    expect(await f.context()).toMatchObject({
      active: false,
      purchaseHold: expect.stringMatching(/CRM job is on hold/i),
    });
  }
  await f.status('Archived');
  await f.tool('queue', { projectId: f.projectId }).expect(404);
});

it('keeps tracking a shipment on a paused list without recommending a courier for the remaining units', async () => {
  const f = await fixture();
  const install = addDays(localDate(), 8);
  await db.insert(jobLifecycle).values({ jobId: f.jobId, installStart: install });
  await db.update(items).set({ qtyRequired: 5, qtyOrdered: 2, lastUpdatedStatus1: 'Ordered' }).where(eq(items.id, f.itemId));
  await f.status('On Hold');
  const run = async (days: number) => (await runTimingReminders(db, addDays(install, -days))).fired;
  expect((await run(4)).courier_check).toBe(0);
  expect((await run(2)).recheck).toBe(1);
  const [notice] = await db.select().from(notifications).where(eq(notifications.kind, 'automation_recheck'));
  expect(notice?.body).toContain('2 × Test speaker');
  expect((await run(2)).recheck).toBe(0);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
  expect(await db.select().from(purchaseRequests)).toEqual([]);
});
