import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import {
  projects as jobs,
  jobFlags,
  purchaseOrders,
  purchaseRequests,
  purchaseOrderLines,
  purchaseOrderEvents,
  vendorEmails,
  notifications,
  invoiceMilestones,
  auditLog,
} from '@shared/schema';
import { items, projects, featureSettings } from '@shared/schema/projects';
import { custody, custodyEvents } from '@shared/schema/fulfillment';
import { folders, locations, auditLogs, items as inventory } from '@shared/schema/inventory';
import { DEFAULT_BUSINESS_RULES as rules } from '@shared/business-rules';
import { type WarehouseBoard } from '@shared/fulfillment';
import { fulfillmentEvidence, warehouseToday } from '../../server/purchasing/fulfillment';

import { saveFile } from '../../server/platform/files';
import { paymentNoteFor } from '../../server/purchasing/vendors';
import {
  claimOrder,
  readyOrders,
  reportPlaced,
  reportFailed,
  cancelOrder,
  receiveOrder,
} from '../../server/purchasing/orders';
import { computeShortages, syncShortageRequests } from '../../server/purchasing/shortage';
import { loadJob } from '../../server/purchasing/context';
import { createPurchaseRequest } from '../../server/purchasing/requests';
import { promisedStock } from '../../server/inventory/availability';
import { updateItemWithDeduction } from '../../server/projects/inventory-deduction';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

type Agent = Awaited<ReturnType<typeof loggedIn>>;
let owner: Agent, pm: Agent, ownerId: string;
const path = '/api/inventory/staging';
const event = (change: object) => ({ eventId: randomUUID(), change });
const record = async (change: object) => (await owner.post(path).send(event(change)).expect(200)).body;
const board = async (projectId: string) =>
  (await owner.get(path).query({ projectId }).expect(200)).body as WarehouseBoard;
const room = async (projectId: string, index = 0) => (await board(projectId)).items[0]!.rooms[index]!;
async function job(name = 'Studio', quantity = 1, cleared = true) {
  const [core] = await db.insert(jobs).values({ name, dtoolsStage: 'Accepted' }).returning();
  const [list] = await db
    .insert(projects)
    .values({ name, coreProjectId: core!.id, projectDate: '2032-10-30' })
    .returning();
  const [line] = await db
    .insert(items)
    .values({
      projectId: list!.id,
      itemName: 'Panel speaker',
      modelPartSku: 'S-11',
      vendor: 'B&H',
      location: 'Kitchen',
      qtyRequired: quantity,
      costPerUnit: '100.00',
    })
    .returning();
  await db
    .insert(jobFlags)
    .values({ projectId: list!.id, coreProjectId: core!.id, depositClearedAt: cleared ? new Date() : null });
  const context = (await loadJob(db, list!.id))!;
  return { projectId: list!.id, jobId: core!.id, itemId: line!.id, context };
}
async function fromInventory(itemId: string) {
  await db.update(items).set({ lastUpdatedStatus1: 'Inventory' }).where(eq(items.id, itemId));
}
async function stock(quantity = 1) {
  const [loc] = await db.insert(locations).values({ name: 'Warehouse' }).returning();
  const [f] = await db.insert(folders).values({ locationId: loc!.id, name: 'Audio' }).returning();
  const [row] = await db
    .insert(inventory)
    .values({ folderId: f!.id, name: 'Panel speaker', barcode: 'S-11', category: 'equipment', quantity })
    .returning();
  return row!.id;
}
const plan = (itemId: string, quantity = 1, room = 'Kitchen', benchRequired = false) => ({
  action: 'plan',
  itemId,
  room,
  quantity,
  phase: 'install',
  benchRequired,
  leadDays: 16,
  shippingDays: 3,
  testDays: 2,
  stagingDays: 1,
  returnDays: 2,
  eta: null,
  courier: null,
});
const target = (room: { id: string; revision: string }) => ({ requirementId: room.id, revision: room.revision });
const lot = (l: { id: string; revision: string }) => ({ custodyId: l.id, revision: l.revision });
async function prepare(project: Awaited<ReturnType<typeof job>>) {
  await syncShortageRequests(db, project.context, rules);
  const [r] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.projectId, project.projectId));
  const result = await owner
    .post('/api/purchasing/orders/prepare')
    .send({ requestIds: [r!.id] })
    .expect(201);
  return result.body.orders[0];
}
const claimant = { key: 'fixture', name: 'Synthetic buyer' };
const proof = {
  vendorOrderNumber: 'fixture-vendor-1',
  totalCents: 10000,
  shipMethod: 'Ground',
  lines: [{ name: 'Panel speaker', partNumber: 'S-11', quantity: 1, unitPriceCents: 10000 }],
  confirmationText: 'Verified supplier receipt',
};

beforeEach(async () => {
  await resetDb();
  const p = await createUser({ role: 'admin', email: 'warehouse@example.test' });
  const q = await createUser({ role: 'project_manager', email: 'manager@example.test' });
  ownerId = p.id;
  owner = await loggedIn(p.email);
  pm = await loggedIn(q.email);
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
});
describe('Room allocations and custody', () => {
  it('serializes simultaneous reservations and returns a shortage to the other job, with exact replay and release', async () => {
    const a = await job(),
      b = await job('Loft');
    const inventoryId = await stock();
    await fromInventory(a.itemId);
    await fromInventory(b.itemId);
    await record(plan(a.itemId));
    await record(plan(b.itemId));
    const requests = await Promise.all(
      [a, b].map(async (p) =>
        event({ action: 'reserve', ...target(await room(p.projectId)), quantity: 1, inventoryId }),
      ),
    );
    const responses = await Promise.all(requests.map((body) => owner.post(path).send(body)));
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const i = responses.findIndex((r) => r.status === 200);
    const winner = [a, b][i]!,
      loser = [b, a][i]!;
    expect((await owner.post(path).send(requests[i]).expect(200)).body.replayed).toBe(true);
    expect(await db.select().from(custody)).toHaveLength(1);
    expect((await promisedStock(db as never)).get(inventoryId)?.promisedQuantity).toBe(1);
    expect((await board(loser.projectId)).items[0]!.stock[0]!.available).toBe(0);
    await expect(db.update(inventory).set({ quantity: 0 }).where(eq(inventory.id, inventoryId))).rejects.toThrow();
    const unit = (await room(winner.projectId)).lots[0]!;
    await record({ action: 'release', ...lot(unit), proof: 'Reallocated for the next visit' });
    // Releasing a room allocation leaves the explicit Projects promise in place.
    expect((await promisedStock(db)).get(inventoryId)?.promisedQuantity).toBe(1);
    expect((await db.select().from(custodyEvents)).filter((e) => e.action === 'reserve')).toHaveLength(1);
    expect((await db.select().from(auditLog)).some((a) => a.action === 'custody.reserve')).toBe(true);
  });
  it('requires an explicit Inventory source at reservation, pull and stage even for an exact match', async () => {
    const p = await job();
    const inventoryId = await stock();
    await record(plan(p.itemId));
    const reserve = { action: 'reserve', ...target(await room(p.projectId)), quantity: 1, inventoryId };
    for (const lastUpdatedStatus1 of [null, 'Not Ordered', 'Ordered', 'Van', 'Locker', 'Client Supplied']) {
      await db.update(items).set({ lastUpdatedStatus1 }).where(eq(items.id, p.itemId));
      await owner.post(path).send(event(reserve)).expect(409);
    }
    expect(await db.select().from(custody)).toHaveLength(0);
    await fromInventory(p.itemId);
    await record(reserve);
    const current = async () => lot((await room(p.projectId)).lots[0]!);
    const pull = { action: 'pull', ...(await current()), holder: 'Cart', proof: 'Count verified' };
    // Simulate a stale legacy allocation inherited from the old workflow.
    await db.update(items).set({ lastUpdatedStatus1: 'Ordered' }).where(eq(items.id, p.itemId));
    await owner.post(path).send(event(pull)).expect(409);
    await fromInventory(p.itemId);
    await record(pull);
    await record({ action: 'inspect', ...(await current()), proof: 'Passed inspection', keepBox: true });
    await db.update(items).set({ lastUpdatedStatus1: 'Van' }).where(eq(items.id, p.itemId));
    await owner.post(path).send(event({ action: 'stage', ...(await current()), holder: 'Crew', bin: 'A' })).expect(409);
    await record({ action: 'restock', ...(await current()), inventoryId, proof: 'Returned to shelf' });
    expect((await db.select().from(inventory))[0]!.quantity).toBe(1);
    expect(await db.select().from(auditLogs)).toHaveLength(0);
  });
  it('serializes Projects and room staging for the same item without a second deduction', async () => {
    const p = await job();
    const inventoryId = await stock(3);
    await db.insert(featureSettings).values({ id: 'inventory_webhook', enabled: true });
    await fromInventory(p.itemId);
    await record(plan(p.itemId));
    await record({ action: 'reserve', ...target(await room(p.projectId)), inventoryId, quantity: 1 });
    const current = async () => lot((await room(p.projectId)).lots[0]!);
    await record({ action: 'pull', ...(await current()), holder: 'Cart', proof: 'Counted' });
    await record({ action: 'inspect', ...(await current()), proof: 'Passed inspection', keepBox: true });
    const stage = { action: 'stage', ...(await current()), holder: 'Crew', bin: 'A' };
    const projectStage = () => updateItemWithDeduction(db, p.itemId, {
      inBinReady: 'Yes', qtyStaged: 1, updatedByUserId: ownerId,
    });
    await Promise.all([
      record(stage),
      expect(projectStage()).rejects.toMatchObject({ status: 409, code: 'stage_stock_review' }),
    ]);
    await expect(projectStage()).rejects.toMatchObject({ status: 409, code: 'stage_stock_review' });
    expect((await db.select().from(inventory))[0]!.quantity).toBe(2);
    expect((await db.select().from(auditLogs)).map(r => r.action)).toEqual(['room_stage']);
    expect((await db.select().from(custody))[0]).toMatchObject({ state: 'staged', stockDeducted: true });
  });
  it('rejects a legacy pull and rolls back its count while leaving supplier events unchanged', async () => {
    const p = await job();
    const inventoryId = await stock(3);
    await fromInventory(p.itemId);
    await record(plan(p.itemId));
    const requirementId = (await room(p.projectId)).id;
    const legacy = {
      id: randomUUID(), itemId: p.itemId, requirementId, action: 'pull', actorId: ownerId,
      actorName: 'Warehouse', source: 'session', inputHash: 'legacy', snapshot: { unit: { inventoryId } },
    };
    await expect(db.transaction(async tx => {
      await tx.update(inventory).set({ quantity: 2 }).where(eq(inventory.id, inventoryId));
      await tx.insert(custodyEvents).values(legacy);
    })).rejects.toMatchObject({ cause: { constraint: 'custody_stock_event_marker' } });
    expect((await db.select().from(inventory))[0]!.quantity).toBe(3);
    await db.insert(custodyEvents).values({ ...legacy, action: 'receive', snapshot: { unit: { inventoryId: null } } });
  });
  it('keeps legacy pulled stock charged when split, staged, and then returned once', async () => {
    const p = await job('Legacy', 2);
    const inventoryId = await stock(0);
    await fromInventory(p.itemId);
    await record(plan(p.itemId, 2));
    const requirementId = (await room(p.projectId)).id;
    const [legacy] = await db.insert(custody).values({
      requirementId, inventoryId, quantity: 2, state: 'usable', stockDeducted: true,
    }).returning();
    const { splitId } = await record({ action: 'split', ...lot(legacy!), quantity: 1 });
    const current = async () => (await room(p.projectId)).lots.find(l => l.id === splitId)!;
    expect(await current()).toMatchObject({ stockDeducted: true, quantity: 1 });
    await record({ action: 'stage', ...lot(await current()), holder: 'Crew', bin: 'A' });
    expect((await db.select().from(inventory))[0]!.quantity).toBe(0);
    const back = { action: 'restock', ...lot(await current()), inventoryId, proof: 'Returned to shelf' };
    await record(back);
    await owner.post(path).send(event(back)).expect(409);
    expect((await db.select().from(inventory))[0]!.quantity).toBe(1);
    expect((await db.select().from(auditLogs)).map(r => r.action)).toEqual(['room_restock']);
  });
  it('blocks a second pull for an installed line without releasing its reservation or deducting again', async () => {
    const p = await job();
    const inventoryId = await stock();
    await fromInventory(p.itemId);
    await record(plan(p.itemId));
    await record({ action: 'reserve', ...target(await room(p.projectId)), quantity: 1, inventoryId });
    await db.update(items).set({ installed: 'Yes' }).where(eq(items.id, p.itemId));
    const reserved = (await room(p.projectId)).lots[0]!;
    expect(reserved.pullHold).toMatch(/installation/);
    expect((await warehouseToday(db)).map(t => t.action)).not.toContain('Pull reserved stock');
    await owner.post(path).send(event({ action: 'pull', ...lot(reserved), holder: 'Cart', proof: 'Verify line' })).expect(409);
    expect((await db.select().from(inventory))[0]!.quantity).toBe(1);
    expect((await db.select().from(custody))[0]!.state).toBe('reserved');
  });
  it('uses physical counts, separate inspection and bench proof, labeled bins, checkout, and exactly one inventory decrement', async () => {
    const p = await job('Audio', 12),
      inventoryId = await stock(12);
    await fromInventory(p.itemId);
    await record(plan(p.itemId, 4, 'Kitchen', true));
    await record(plan(p.itemId, 8, 'Hall'));
    await owner
      .post(path)
      .send(event(plan(p.itemId, 1, 'Extra')))
      .expect(409);
    const r = await room(p.projectId);
    await record({ action: 'reserve', ...target(r), inventoryId, quantity: 4 });
    const current = async () => lot((await room(p.projectId)).lots[0]!);
    const read = async () => (await fulfillmentEvidence(db, [p.itemId])).get(p.itemId);
    const step = async (action: string, extras = {}) => record({ action, ...(await current()), ...extras });
    expect(await read()).toMatchObject({ reserved: 4, usable: 0, staged: 0, received: 0 });
    await step('pull', { holder: 'AV cart', proof: 'Counted four units' });
    expect((await db.select().from(inventory))[0]!.quantity).toBe(12);
    expect((await promisedStock(db)).get(inventoryId)?.promisedQuantity).toBe(12);
    await expect(db.update(inventory).set({ quantity: 3 }).where(eq(inventory.id, inventoryId))).rejects.toThrow();
    await step('inspect', { proof: 'No damage', keepBox: true });
    expect(await read()).toMatchObject({ received: 4, usable: 0, pendingTest: 4 });
    const stage = { holder: 'Inventory lead', bin: 'Kitchen A' };
    await owner
      .post(path)
      .send(event({ action: 'stage', ...stage, ...(await current()) }))
      .expect(409);
    await step('bench', { proof: 'Failed channel check', passed: false });
    expect((await warehouseToday(db)).some((t) => t.action.includes('bench'))).toBe(true);
    await step('bench', { proof: 'Four channels passed with source A', passed: true });
    const tested = (await read())!.rooms.find((r) => r.room === 'Kitchen')!.unitVersion;
    expect(tested).toBeTruthy();
    const request = event({ action: 'stage', ...stage, ...(await current()) });
    const updates = await Promise.all([request, request, { ...request, eventId: randomUUID() }]
      .map((body) => owner.post(path).send(body)));
    // Either event may win the race. Only the winning event can be replayed.
    expect(updates.filter(r => r.status === 200 && !r.body.replayed)).toHaveLength(1);
    expect(updates.some(r => r.status === 409)).toBe(true);
    const win = updates.findIndex(r => r.status === 200);
    const winner = { ...request, eventId: updates[win]!.body.eventId };
    expect((await owner.post(path).send(winner).expect(200)).body.replayed).toBe(true);
    expect((await db.select().from(inventory))[0]!.quantity).toBe(8);
    expect((await db.select().from(auditLogs)).map(r => r.action)).toEqual(['room_stage']);
    expect((await promisedStock(db)).get(inventoryId)?.promisedQuantity).toBe(8);
    expect(await read()).toMatchObject({ usable: 4, staged: 4, loaded: 0, benchPassed: 4 });
    await step('load', { van: 'Van 2', holder: 'Field crew' });
    expect(await read()).toMatchObject({ loaded: 4, installed: 0 });
    expect((await read())!.rooms.find((r) => r.room === 'Kitchen')!.unitVersion).toBe(tested);
    expect((await room(p.projectId)).lots[0]).toMatchObject({ bin: 'Kitchen A', van: 'Van 2', holder: 'Field crew' });
    await step('restock', { inventoryId, proof: 'Back in the original location' });
    expect((await db.select().from(inventory))[0]!.quantity).toBe(12);
    expect(await read()).toMatchObject({ usable: 0, staged: 0, loaded: 0 });
  });
  it('keeps a courier separate from physical receipt, a damaged serial from its replacement and a credit open through replacement', async () => {
    const p = await job('Amplifier', 2);
    const read = async () => (await fulfillmentEvidence(db, [p.itemId])).get(p.itemId);
    const courier = { eta: '2032-10-26', receiver: 'Site lead', fallback: 'Hold at supplier' };
    await record({ ...plan(p.itemId, 2), courier });
    expect(await read()).toMatchObject({ received: 0, usable: 0, courier });
    expect(await room(p.projectId)).toMatchObject({ courier, remaining: 2, lots: [] });
    expect(await warehouseToday(db)).toMatchObject([{ action: 'Confirm site delivery', due: courier.eta }]);
    const receive = async (serial: string, replacesId?: string) =>
      record({
        action: 'receive',
        ...target(await room(p.projectId)),
        quantity: 1,
        serial,
        holder: 'Receiving',
        proof: 'Packing slip verified',
        keepBox: true,
        replacesId,
      });
    const first = await receive('ABC-1');
    expect(await read()).toMatchObject({ usable: 0, rooms: [{ unitVersion: null }] });
    await record({
      action: 'inspect',
      ...lot((await room(p.projectId)).lots[0]!),
      keepBox: true,
      proof: 'Passed inbound inspection',
    });
    const initial = (await read())!.rooms[0]!.unitVersion;
    expect(initial).toBeTruthy();
    const damaged = (await room(p.projectId)).lots[0]!;
    await record({ action: 'damage', ...lot(damaged), holder: 'Quarantine', proof: 'Broken post' });
    await receive('ABC-2', first.custodyId);
    expect(await read()).toMatchObject({ usable: 0, damaged: 1, rooms: [{ unitVersion: null }] });
    const replacement = (await room(p.projectId)).lots[1]!;
    await record({ action: 'inspect', ...lot(replacement), keepBox: true, proof: 'Inspected replacement' });
    await db.update(items).set({ lastUpdatedStatus1: 'Onsite' }).where(eq(items.id, p.itemId));
    expect(await read()).toMatchObject({ required: 2, usable: 1, damaged: 1 });
    expect((await read())!.rooms[0]!.unitVersion).not.toBe(initial);
    expect(await computeShortages(db, p.context, rules)).toMatchObject([{ needed: 1 }]);
    const [original, second] = (await room(p.projectId)).lots;
    expect(original).toMatchObject({ serial: 'ABC-1', creditPending: true, state: 'damaged' });
    expect(second).toMatchObject({ serial: 'ABC-2', replacesId: first.custodyId, state: 'usable' });
    await record({ action: 'return', ...lot(original!), proof: 'Sent back under return permit' });
    const credit = { action: 'credit', ...lot((await room(p.projectId)).lots[0]!), proof: 'Vendor credit reconciled' };
    await pm.post(path).send(event(credit)).expect(403);
    await record(credit);
    expect((await room(p.projectId)).lots[0]!.creditPending).toBe(false);
  });
  it('honors projects read, inventory edit, the integration switch and the human delivery boundary through MCP', async () => {
    const p = await job();
    const token = async (scopes: string[]) =>
      'Bearer ' +
      (await owner.post('/api/admin/tokens').send({ userId: ownerId, name: 'Warehouse fixture', scopes }).expect(201))
        .body.token;
    const read = await token(['inventory:read', 'projects:read']);
    const write = await token(['inventory:write', 'projects:read']);
    const wrong = await token(['inventory:write']);
    const run = (name: string, bearer: string, body: object) =>
      request(app)
        .post('/api/agent/tools/inventory_' + name)
        .set('Authorization', bearer)
        .send(body);
    const body = event(plan(p.itemId));
    await run('staging', wrong, {}).expect(403);
    await run('allocate_room', read, body).expect(403);
    const a = await run('allocate_room', write, body).expect(200);
    expect(a.body.result.replayed).toBe(false);
    const list = await run('staging', read, { projectId: p.projectId }).expect(200);
    expect(list.text).not.toMatch(/unitCost|Cents|profit|depositCleared/);
    const r = list.body.result.items[0].rooms[0];
    const inventoryId = await stock();
    const reserve = event({ action: 'reserve', ...target(r), inventoryId, quantity: 1 });
    expect(list.body.result.items[0].inventorySource).toBe(false);
    await run('allocate_room', write, reserve).expect(409);
    const stage = event({ action: 'stage', custodyId: randomUUID(), revision: randomUUID(), holder: 'Crew', bin: 'B' });
    await run('allocate_room', write, stage).expect(400);
    await request(app).post(path).set('Authorization', write).send(stage).expect(403);
    const receive = event({
      action: 'receive',
      ...target(r),
      quantity: 1,
      holder: 'Desk',
      proof: 'Receipt',
      keepBox: false,
    });
    await run('allocate_room', write, receive).expect(400);
    await request(app).post(path).set('Authorization', write).send(receive).expect(403);
    await db.update(featureSettings).set({ enabled: false }).where(eq(featureSettings.id, 'inventory_app'));
    expect((await run('staging', read, {})).body.result).toMatchObject({ connected: false, items: [], tasks: [] });
    await run('allocate_room', write, body).expect(409);
  });
});
describe('Procurement controls', () => {
  it('holds even manual job purchases on a promised deposit, limits an exception to reviewed requests and cannot clear field work', async () => {
    const p = await job('Waiting', 1, false);
    await record(plan(p.itemId));
    const r = await createPurchaseRequest(db, {
      projectId: p.projectId,
      itemName: 'Cable',
      vendor: 'B&H',
      quantity: 1,
      unitCostCents: 2000,
      requestedBy: { role: 'project_manager', name: 'Manager' },
    });
    const selection = { requestIds: [r.id] };
    await pm.post('/api/purchasing/orders/prepare').send(selection).expect(409);
    const preview = await owner.post('/api/purchasing/review/requests').send(selection).expect(200);
    const early = {
      ...selection,
      scope: preview.body.scope,
      projectId: p.projectId,
      evidence: 'Owner recorded the supplier deadline',
      confirmEarly: true,
    };
    await pm.post('/api/purchasing/review/early').send(early).expect(403);
    await owner
      .post('/api/purchasing/review/early')
      .send({ ...early, scope: 'a'.repeat(64) })
      .expect(409);
    const o = (await owner.post('/api/purchasing/review/early').send(early).expect(201)).body.orders[0];
    expect(o.earlyApproval.actorId).toBe(ownerId);
    expect((await loadJob(db, p.projectId))!.depositCleared).toBe(false);
    expect((await claimOrder(db, o.id, claimant)).status).toBe('claimed');
    const inventoryId = await stock();
    await owner
      .post(path)
      .send(event({ action: 'reserve', ...target(await room(p.projectId)), inventoryId, quantity: 1 }))
      .expect(409);
  });
  it('groups two related unexpected charges across vendors and keeps an engineering test outside the order queue', async () => {
    const p = await job();
    const make = (vendor: string) =>
      createPurchaseRequest(db, {
        projectId: p.projectId,
        itemName: 'Unexpected bracket',
        vendor,
        quantity: 1,
        unitCostCents: 30000,
        issueRef: 'issue-1',
        requestedBy: { role: 'project_manager', name: 'Lead' },
      });
    const a = await make('B&H'),
      b = await make('Home Depot');
    const result = await pm
      .post('/api/purchasing/orders/prepare')
      .send({ requestIds: [a.id, b.id] })
      .expect(201);
    expect(result.body.orders).toHaveLength(2);
    expect(
      result.body.orders.every(
        (o: any) => o.status === 'needs_approval' && o.approvalReasons.join('').includes('$600.00'),
      ),
    ).toBe(true);
    const c = await make('Amazon');
    await owner
      .post('/api/purchasing/review/requests/' + c.id)
      .send({ purpose: 'test', issueRef: 'bench', ancillaryCents: 0 })
      .expect(200);
    await owner
      .post('/api/purchasing/orders/prepare')
      .send({ requestIds: [c.id] })
      .expect(409);
    expect(await readyOrders(db, claimant)).toHaveLength(0);
  });
  it('rechecks the stock, project, model and deposit and rejects duplicate preparations and claims', async () => {
    const p = await job();
    await syncShortageRequests(db, p.context, rules);
    const [r] = await db.select().from(purchaseRequests);
    const submit = () => owner.post('/api/purchasing/orders/prepare').send({ requestIds: [r!.id] });
    expect((await Promise.all([submit(), submit()])).map((r) => r.status).sort()).toEqual([201, 409]);
    const [o] = await db.select().from(purchaseOrders);
    expect(await readyOrders(db, claimant)).toHaveLength(1);
    await db.update(jobFlags).set({ depositClearedAt: null });
    await expect(claimOrder(db, o!.id, claimant)).rejects.toThrow(/deposit/);
    await db.update(jobFlags).set({ depositClearedAt: new Date() });
    await db.update(items).set({ modelPartSku: 'changed' });
    await expect(claimOrder(db, o!.id, claimant)).rejects.toThrow(/differs/);
    await db.update(items).set({ modelPartSku: 'S-11' });
    const source = await stock();
    await expect(claimOrder(db, o!.id, claimant)).rejects.toThrow(/stock/);
    await db.update(inventory).set({ quantity: 0 }).where(eq(inventory.id, source));
    const attempts = await Promise.allSettled([claimOrder(db, o!.id, claimant), claimOrder(db, o!.id, claimant)]);
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    await db.update(jobFlags).set({ depositClearedAt: null });
    const results = await Promise.allSettled([
      reportPlaced(db, o!.id, claimant, proof),
      reportPlaced(db, o!.id, claimant, proof),
    ]);
    expect(results.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    expect((await db.select().from(items))[0]!.qtyOrdered).toBe(1);
    expect((await db.select().from(purchaseOrders))[0]!.mismatchStatus).toBe('open');
  });
  it('holds a timed-out vendor submission until a person verifies absence with evidence', async () => {
    const p = await job(),
      o = await prepare(p);
    await claimOrder(db, o.id, claimant);
    await reportFailed(db, o.id, claimant, 'Vendor timed out after submit');
    await db.update(purchaseOrders).set({ claimExpiresAt: new Date(0) });
    await expect(claimOrder(db, o.id, claimant)).rejects.toThrow(/claimed/);
    await owner
      .post('/api/purchasing/orders/' + o.id + '/retry')
      .send({})
      .expect(409);
    const path = '/api/purchasing/review/orders/' + o.id + '/no-purchase';
    const data = { confirmedNoOrder: true, evidence: 'Verified vendor cart and order history' };
    await pm.post(path).send(data).expect(403);
    await owner.post(path).send(data).expect(200);
    await owner.post(path).send(data).expect(409);
    expect(
      (
        await owner
          .post('/api/purchasing/orders/' + o.id + '/retry')
          .send({})
          .expect(200)
      ).body.status,
    ).toBe('approved');
  });
  it('checks the whole vendor charge at exactly the threshold, with taxes and shipping and no split', async () => {
    const p = await job();
    await db.update(items).set({ costPerUnit: '4900.00' });
    await syncShortageRequests(db, p.context, rules);
    const [r] = await db.select().from(purchaseRequests);
    await owner
      .post('/api/purchasing/review/requests/' + r!.id)
      .send({ purpose: 'standard', issueRef: null, ancillaryCents: 10000 })
      .expect(200);
    const o = (await owner.post('/api/purchasing/orders/prepare').send({ requestIds: [r!.id] })).body.orders[0];
    expect(o.approvedTotalCents).toBe(500000);
    expect(paymentNoteFor(rules, 'B&H', 500000)).toContain('designated rewards');
    await owner.post('/api/agent/tools/purchasing_order_claim').send({ orderId: o.id }).expect(200);
    const [l] = await db.select().from(purchaseOrderLines);
    const cart = {
      orderId: o.id,
      vendor: 'B&H',
      shipMethod: 'Ground',
      taxCents: 9000,
      shippingCents: 1000,
      totalCents: 500000,
      lines: [{ lineId: l!.id, partNumber: 'S-11', name: 'Panel speaker', quantity: 1, unitPriceCents: 490000 }],
    };
    const run = async (input: object) =>
      (await owner.post('/api/agent/tools/purchasing_order_check_checkout').send(input).expect(200)).body.result;
    expect(await run(cart)).toMatchObject({ matches: true, paymentNote: expect.stringContaining('Never split') });
    expect(await run({ ...cart, taxCents: 9001, totalCents: 500001 })).toMatchObject({ matches: false });
    expect(await run({ ...cart, lines: [{ ...cart.lines[0], partNumber: 'another' }] })).toMatchObject({
      matches: false,
    });
  });
  it('moves the order date with a room visit while retaining an existing request and showing a return warning', async () => {
    const p = await job();
    await record(plan(p.itemId));
    await syncShortageRequests(db, p.context, rules);
    const [a] = await db.select().from(purchaseRequests);
    expect(a?.neededBy).toBe('2032-10-08');
    await db.update(projects).set({ projectDate: '2032-11-30' });
    await syncShortageRequests(db, (await loadJob(db, p.projectId))!, rules);
    const [b] = await db.select().from(purchaseRequests);
    expect(b).toMatchObject({ id: a!.id, neededBy: '2032-11-08' });
    expect((await room(p.projectId)).returnRisk).toBe(true);
  });
});

describe('Reconciliation and permissions', () => {
  it('converts an existing Inventory promise in parts, without borrowing or freeing the remaining units', async () => {
    const p = await job('Legacy split', 3);
    const second = await job('Other project', 3);
    const inventoryId = await stock(3);
    await db.update(items).set({ lastUpdatedStatus1: 'Inventory' }).where(eq(items.id, p.itemId));
    await record(plan(p.itemId, 3));
    expect((await board(p.projectId)).items[0]!.stock[0]!.available).toBe(3);
    expect((await board(second.projectId)).items[0]).toMatchObject({ inventorySource: false, stock: [] });
    await record({ action: 'reserve', ...target(await room(p.projectId)), inventoryId, quantity: 1 });
    expect((await promisedStock(db)).get(inventoryId)?.promisedQuantity).toBe(3);
    expect((await board(p.projectId)).items[0]!.stock[0]!.available).toBe(2);
    expect((await computeShortages(db, p.context, rules))[0]?.toOrder).toBe(0);
    const overview = (
      await owner.get('/api/inventory/reservation-overview').query({ projectId: p.projectId }).expect(200)
    ).body;
    expect(overview.roomStock[0]).toMatchObject({ projectId: p.projectId, reserved: 1, pulled: 0 });
    expect(overview.pending[0]).toMatchObject({ quantity: 2 });
    await record({
      action: 'pull',
      ...lot((await room(p.projectId)).lots[0]!),
      proof: 'Warehouse count',
      holder: 'Cart',
    });
    expect((await promisedStock(db)).get(inventoryId)?.promisedQuantity).toBe(3);
    expect((await board(second.projectId)).items[0]).toMatchObject({ inventorySource: false, stock: [] });
  });
  it('shows supplier receipts as assignments and ties commissioning evidence to the exact installed lot', async () => {
    const p = await job();
    const order = await prepare(p);
    await claimOrder(db, order.id, claimant);
    await reportPlaced(db, order.id, claimant, proof);
    const [line] = await db.select().from(purchaseOrderLines);
    await receiveOrder(db, order.id, [{ lineId: line!.id, quantity: 1 }], { kind: 'person', name: 'Warehouse' });
    expect((await warehouseToday(db))[0]).toMatchObject({ action: 'Assign received equipment to a room' });
    await record(plan(p.itemId));
    const read = async () => (await fulfillmentEvidence(db, [p.itemId])).get(p.itemId)!;
    expect(await read()).toMatchObject({ received: 1, usable: 0 });
    await record({
      action: 'receive',
      ...target(await room(p.projectId)),
      orderLineId: line!.id,
      quantity: 1,
      holder: 'Receiving',
      serial: 'EXAMPLE-01',
      keepBox: true,
      proof: 'Packing slip',
    });
    expect(await read()).toMatchObject({ received: 1, usable: 0 });
    const step = async (action: string, extras = {}) =>
      record({ action, ...lot((await room(p.projectId)).lots[0]!), ...extras });
    await step('inspect', { proof: 'Intact', keepBox: true });
    const inspected = (await read()).rooms[0]!.unitVersion;
    await stock(2);
    await step('stage', { holder: 'Inventory lead', bin: 'Kitchen 01' });
    expect((await db.select().from(inventory))[0]!.quantity).toBe(2);
    expect(await db.select().from(auditLogs)).toHaveLength(0);
    await step('load', { holder: 'Crew', van: 'Van 2' });
    await step('install', { proof: 'Mounted in Kitchen' });
    const version = (await read()).rooms[0]!.installVersion;
    expect((await read()).rooms[0]!.unitVersion).toBe(inspected);
    expect(version).toMatch(/^[0-9a-f]{64}$/);
    await step('cleanup', { proof: 'Packaging removed' });
    expect((await read()).rooms[0]!.installVersion).toBe(version);
    await step('damage', { proof: 'Removed for replacement after channel failed', holder: 'Service' });
    expect((await read()).rooms[0]).toMatchObject({ installed: 0, installVersion: null, damaged: 1 });
  });
  it('keeps quoted prices, supplier mail, owner notes and receipt proofs out of a PM order and inbox', async () => {
    const p = await job();
    const o = await prepare(p);
    const marker = 'sensitive vendor quote';
    const file = (
      await saveFile(db, {
        module: 'purchasing',
        entity: 'purchase_order',
        entityId: o.id,
        filename: 'receipt.txt',
        contentType: 'text/plain',
        data: Buffer.from(marker),
        uploadedById: ownerId,
      })
    ).id;
    await pm.get('/api/files/' + file).expect(404);
    await pm.delete('/api/files/' + file).expect(404);
    await owner.get('/api/files/' + file).expect(200);
    await db.update(purchaseOrders).set({
      paymentNote: marker,
      vendorNote: marker,
      confirmationText: marker,
      confirmationFileId: file,
      confirmationUrl: 'https://example.invalid/private',
      approvalReasons: [marker],
      uncertainReason: marker,
      decisionNote: marker,
      failureReason: marker,
    });
    await db.insert(purchaseOrderEvents).values({ orderId: o.id, kind: 'note', actorKind: 'person', summary: marker });
    await db.insert(vendorEmails).values({
      matchedOrderId: o.id,
      status: 'matched',
      subject: marker,
      bodyText: marker,
      contentHash: randomUUID(),
      notes: [marker],
    });
    const detail = '/api/purchasing/orders/' + o.id;
    expect((await owner.get(detail).expect(200)).text).toContain(marker);
    const get = '/api/agent/tools/purchasing_order_get';
    const ready = '/api/agent/tools/purchasing_orders_ready';
    expect((await owner.post(get).send({ orderId: o.id }).expect(200)).body.result).toMatchObject({
      paymentNote: marker,
      vendorNote: marker,
    });
    expect((await pm.post(get).send({ orderId: o.id }).expect(200)).body.result).toMatchObject({
      paymentNote: null,
      vendorNote: null,
      approvedTotal: null,
      lines: [{ expectedUnitPrice: null }],
    });
    expect((await pm.post(ready).send({}).expect(200)).body.result.orders).toMatchObject([
      { orderId: o.id, paymentNote: null, vendorNote: null, approvedTotal: null },
    ]);
    for (const path of [detail, '/api/purchasing/inbox?status=matched', '/api/purchasing/orders']) {
      const response = await pm.get(path).expect(200);
      expect(response.text).not.toContain(marker);
      expect(response.text).not.toContain(file);
      expect(response.text).not.toContain('example.invalid/private');
    }
    // Share the operating terms, never the credit ceiling or free-form note.
    await db
      .update(purchaseOrders)
      .set({ vendor: 'SnapAV.com', paymentNote: paymentNoteFor(rules, 'SnapAV.com', 10000) });
    const terms = (await pm.post(get).send({ orderId: o.id }).expect(200)).body.result;
    expect(terms.paymentNote).toBe('Net 30 terms.');
    expect(JSON.stringify(terms)).not.toMatch(/10,000|sensitive vendor quote/);
  });
  it('retires an early exception after the tracked payment was settled and then reversed', async () => {
    const p = await job('Waiting', 1, false);
    await db.insert(invoiceMilestones).values({
      jobId: p.jobId,
      seq: 1,
      label: 'Start',
      trigger: 'acceptance',
      amountCents: 25000,
      scheduledCents: 25000,
      percent: 25,
    });
    await syncShortageRequests(db, p.context, rules);
    const [request] = await db.select().from(purchaseRequests);
    const selection = { requestIds: [request!.id] };
    const preview = await owner.post('/api/purchasing/review/requests').send(selection).expect(200);
    const early = {
      ...selection,
      scope: preview.body.scope,
      projectId: p.projectId,
      evidence: 'Supplier release',
      confirmEarly: true,
    };
    const o = (await owner.post('/api/purchasing/review/early').send(early).expect(201)).body.orders[0];
    expect(await readyOrders(db, claimant)).toHaveLength(1);
    await db.update(invoiceMilestones).set({ paidCents: 25000, paidAt: new Date(), updatedAt: new Date() });
    await db.update(invoiceMilestones).set({ paidCents: 0, paidAt: null, updatedAt: new Date() });
    await expect(claimOrder(db, o.id, claimant)).rejects.toThrow(/deposit/);
  });
  it('updates an existing order window once and requires fresh approval when a visit moves', async () => {
    const p = await job();
    await record({ ...plan(p.itemId), returnDays: 90 });
    const o = await prepare(p);
    expect(o.status).toBe('approved');
    await db.update(projects).set({ projectDate: '2032-12-30' });
    const next = (await loadJob(db, p.projectId))!;
    await syncShortageRequests(db, next, rules);
    await syncShortageRequests(db, next, rules);
    expect(await db.select().from(purchaseOrders)).toMatchObject([
      { id: o.id, orderBy: '2032-12-08', installDate: '2032-12-30' },
    ]);
    expect(
      await db.select().from(purchaseOrderEvents).where(eq(purchaseOrderEvents.kind, 'window_changed')),
    ).toHaveLength(1);
    await expect(claimOrder(db, o.id, claimant)).rejects.toThrow(/delivery timing/);
    await owner
      .post('/api/purchasing/review/orders/' + o.id + '/recheck')
      .send({})
      .expect(200);
    expect(
      (
        await owner
          .post('/api/purchasing/orders/' + o.id + '/approve')
          .send({})
          .expect(200)
      ).body.status,
    ).toBe('approved');
  });
  it('serializes a cancellation against a live claim, retaining exactly one outcome', async () => {
    const o = await prepare(await job());
    const results = await Promise.allSettled([
      claimOrder(db, o.id, claimant),
      cancelOrder(db, o.id, { kind: 'person', name: 'Manager' }, null),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const [final] = await db.select().from(purchaseOrders);
    const [source] = await db.select().from(purchaseRequests);
    expect(
      final?.status === 'claimed'
        ? source?.status === 'on_order'
        : final?.status === 'cancelled' && source?.status === 'open',
    ).toBe(true);
  });
});

describe('Warehouse pickup and changed commitments', () => {
  it('keeps a collected unit in transit until the receiving handoff and checks serial uniqueness across jobs', async () => {
    const p = await job('Collect'),
      other = await job('Another room');
    const serial = '01234567890123';
    const read = async () => (await fulfillmentEvidence(db, [p.itemId])).get(p.itemId)!;
    await record(plan(p.itemId));
    await record(plan(other.itemId));
    const pickup = {
      action: 'pickup',
      quantity: 1,
      serial,
      holder: 'Pickup team',
      keepBox: true,
      proof: 'Will call slip A12',
    };
    await record({ ...pickup, ...target(await room(p.projectId)) });
    expect(await read()).toMatchObject({ inTransit: 1, received: 0, usable: 0 });
    await owner
      .post(path)
      .send(event({ ...pickup, ...target(await room(other.projectId)) }))
      .expect(409);
    const unit = lot((await room(p.projectId)).lots[0]!);
    await owner
      .post(path)
      .send(event({ action: 'inspect', ...unit, keepBox: true, proof: 'Not checked in' }))
      .expect(409);
    await record({ action: 'checkin', ...unit, holder: 'Warehouse receiver', proof: 'Collected from pickup team' });
    expect(await read()).toMatchObject({ inTransit: 0, received: 1, usable: 0 });
    expect((await board(p.projectId)).items[0]!.history[0]).toMatchObject({
      room: 'Kitchen',
      quantity: 1,
      holder: 'Warehouse receiver',
    });
  });
  it('keeps price increases under review after adding estimated shipping', async () => {
    const p = await job();
    await syncShortageRequests(db, p.context, rules);
    await db.update(items).set({ costPerUnit: '101.00' });
    await syncShortageRequests(db, p.context, rules);
    const [r] = await db.select().from(purchaseRequests);
    expect(r).toMatchObject({ purpose: 'substitution', unitCostCents: 10100 });
    await owner
      .post('/api/purchasing/review/requests/' + r!.id)
      .send({ purpose: 'standard', issueRef: null, ancillaryCents: 1000 })
      .expect(200);
    const o = (
      await owner
        .post('/api/purchasing/orders/prepare')
        .send({ requestIds: [r!.id] })
        .expect(201)
    ).body.orders[0];
    expect(o.status).toBe('needs_approval');
    expect(o.approvalReasons.join(' ')).toContain('price increase');
    expect(await readyOrders(db, claimant)).toHaveLength(0);
  });
});

it('records a confirmed existing receipt on an uncertain checkout exactly once without opening a new claim', async () => {
  const p = await job();
  const order = await prepare(p);
  await claimOrder(db, order.id, claimant);
  const path = '/api/purchasing/review/orders/' + order.id + '/receipt';
  const receipt = { ...proof, confirmedPurchased: true };
  await owner.post(path).send(receipt).expect(409);
  await reportFailed(db, order.id, claimant, 'No response from the vendor');
  await pm.post(path).send(receipt).expect(403);
  await owner
    .post(path)
    .send({ ...receipt, confirmationText: 'password: prohibited' })
    .expect(400);
  const saved = await owner.post(path).send(receipt).expect(200);
  expect(saved.body).toMatchObject({
    status: 'placed',
    mismatchStatus: 'open',
    vendorOrderNumber: proof.vendorOrderNumber,
  });
  await owner.post(path).send(receipt).expect(409);
  await expect(reportPlaced(db, order.id, claimant, proof)).rejects.toThrow(/Claim/);
  expect((await db.select().from(items))[0]!.qtyOrdered).toBe(1);
  expect(await readyOrders(db, claimant)).toHaveLength(0);
  expect(
    await db.select().from(purchaseOrderEvents).where(eq(purchaseOrderEvents.kind, 'verified_receipt')),
  ).toMatchObject([{ actorKind: 'person' }]);
});

it('keeps the lower bot limit for separate requests on a single vendor order', async () => {
  const p = await job('Related checks');
  const create = (issueRef: string) =>
    createPurchaseRequest(db, {
      projectId: p.projectId,
      itemName: issueRef,
      vendor: 'B&H',
      quantity: 1,
      unitCostCents: 9500,
      issueRef,
      source: 'bot',
      requestedBy: { role: 'bot', name: 'Fixture' },
    });
  const a = await create('Bracket'),
    b = await create('Tie downs');
  const result = await pm
    .post('/api/purchasing/orders/prepare')
    .send({ requestIds: [a.id, b.id] })
    .expect(201);
  expect(result.body.orders).toMatchObject([{ status: 'needs_approval' }]);
  expect(await readyOrders(db, claimant)).toHaveLength(0);
});

it('distinguishes duplicate materials labels without showing a private address to warehouse staff', async () => {
  const a = await job('Same title');
  const b = await job('Same title');
  await db.update(projects).set({ siteAddress: 'Example address behind the office' });
  const data = (await owner.get(path).expect(200)).body as WarehouseBoard;
  const names = data.projects.filter((p) => [a.projectId, b.projectId].includes(p.projectId)).map((p) => p.name);
  expect(new Set(names).size).toBe(2);
  expect(JSON.stringify(data)).not.toContain('Example address');
});

it('rechecks the earlier approval when a related vendor request arrives separately', async () => {
  const p = await job('Unexpected site work');
  const create = (vendor: string) =>
    createPurchaseRequest(db, {
      projectId: p.projectId,
      itemName: 'Extra mounting hardware',
      vendor,
      quantity: 1,
      unitCostCents: 30000,
      issueRef: 'wall reinforcement',
      requestedBy: { role: 'project_manager', name: 'Lead' },
    });
  const first = await create('B&H');
  const submit = async (id: string) =>
    (
      await pm
        .post('/api/purchasing/orders/prepare')
        .send({ requestIds: [id] })
        .expect(201)
    ).body.orders[0];
  const prepared = await submit(first.id);
  expect(await readyOrders(db, claimant)).toMatchObject([{ id: prepared.id }]);
  const second = await create('Home Depot');
  const preview = await pm
    .post('/api/agent/tools/purchasing_review_requests')
    .send({ requestIds: [second.id] })
    .expect(200);
  expect(preview.body.result.issues).toMatchObject([
    { requests: expect.arrayContaining([first.id, second.id]), totalCents: 60000 },
  ]);
  const held = await submit(second.id);
  expect(held.status).toBe('needs_approval');
  expect(await readyOrders(db, claimant)).toEqual([]);
  await expect(claimOrder(db, prepared.id, claimant)).rejects.toThrow(/600\.00/);
});

it('keeps a linked technician price out of another vendor’s unexpected cost review', async () => {
  const p = await job();
  const crew = await createUser({ role: 'technician', email: 'crew@example.test' });
  const tech = await loggedIn(crew.email);
  await tech.post('/api/purchasing/needed').send({ projectItemId: p.itemId, quantity: 1 }).expect(201);
  const [flag] = await db.select().from(purchaseRequests);
  const taken = await pm
    .post('/api/purchasing/requests/' + flag!.id + '/convert')
    .send({})
    .expect(200);
  expect(taken.body).toMatchObject({ priceHidden: true, unitCostCents: null, canReviewCosts: false });
  const extra = await createPurchaseRequest(db, {
    projectId: p.projectId,
    itemName: 'Wood blocking',
    vendor: 'Home Depot',
    quantity: 1,
    unitCostCents: 45000,
    requestedBy: { role: 'project_manager', name: 'Lead' },
  });
  const selection = { requestIds: [extra.id] };
  const review = '/api/purchasing/review/requests';
  expect((await owner.post(review).send(selection).expect(200)).body.issues[0].totalCents).toBe(55000);
  expect((await pm.post(review).send(selection).expect(200)).body.issues[0].totalCents).toBeNull();
  const prepared = await pm.post('/api/purchasing/orders/prepare').send(selection).expect(201);
  expect(prepared.body.orders).toMatchObject([{ status: 'needs_approval', approvedTotalCents: 45000 }]);
  expect(prepared.body.orders[0].approvalReasons.join(' ')).not.toMatch(/550[.,]00|55000/);
});

it('keeps free-form supplier failures in the protected order, outside staff notifications', async () => {
  const p = await job();
  const o = await prepare(p);
  const reason = 'Supplier login blocked checkout at https://example.invalid/quoted';
  await claimOrder(db, o.id, claimant);
  await reportFailed(db, o.id, claimant, reason, false, true);
  const [event] = await db.select().from(purchaseOrderEvents).where(eq(purchaseOrderEvents.kind, 'failed'));
  expect(event?.data).toMatchObject({ confirmedNotSubmitted: true });
  const detail = '/api/purchasing/orders/' + o.id;
  expect((await owner.get(detail).expect(200)).body.failureReason).toBe(reason);
  expect((await pm.get(detail).expect(200)).text).not.toContain(reason);
  const messages = await db.select().from(notifications).where(eq(notifications.kind, 'purchase_failed'));
  expect(messages.length).toBeGreaterThan(0);
  expect(JSON.stringify(messages)).not.toContain(reason);
});
