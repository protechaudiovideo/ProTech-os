import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request, { type Response } from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { productCheckHold } from '@shared/product-checks';
import { jobFlags, projects as jobs, purchaseOrders, purchaseRequests } from '@shared/schema';
import { folders, items as inventory, locations } from '@shared/schema/inventory';
import { productChecks } from '@shared/schema/product-checks';
import { featureSettings, items, projects } from '@shared/schema/projects';
import type { Db } from '../../server/db';
import { loadJob } from '../../server/purchasing/context';
import { compareReport, type ReportedLine } from '../../server/purchasing/orders';
import { loadMaterials, lockItem } from '../../server/purchasing/fulfillment-data';
import { productScope } from '../../server/purchasing/product-check-data';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); });

const api = '/api/purchasing/';
const dueOn = '2032-07-01';
const label = 'Wall control';
const sku = 'KEY-6';
const hold = { purchaseHold: productCheckHold, productCheckDueOn: dueOn };

async function fixture(quantity = 1) {
  const owner = await createUser({ role: 'admin', email: 'owner@example.test' });
  const user = await loggedIn(owner.email);
  const [job] = await db.insert(jobs).values({ name: 'Control upgrade', dtoolsStage: 'Accepted' }).returning();
  const [list] = await db.insert(projects).values({ name: 'Materials', coreProjectId: job!.id }).returning();
  const projectId = list!.id;
  await db.insert(jobFlags).values({ projectId, coreProjectId: job!.id, depositClearedAt: new Date() });
  const add = async (group: string) => {
    const [row] = await db.insert(items).values({
      projectId, group, itemName: label, modelPartSku: sku, itemType: 'Equipment',
      location: group, qtyRequired: quantity, costPerUnit: '45.00', vendor: 'B&H',
    }).returning();
    return row!.id;
  };
  const itemId = await add('A');
  const flag = async (tx: Db = db) => {
    const [material] = await loadMaterials(tx, { itemIds: [itemId] });
    const id = randomUUID();
    await tx.insert(productChecks).values({
      id, projectId, itemId, scope: productScope((await loadJob(tx, projectId))!, material!), kind: 'finish',
      proof: 'Private source sheet', expected: 'Bone', observed: 'Ivory', actorId: owner.id, dueOn, inputHash: id,
    });
    return async () => {
      await db.update(productChecks).set({
        resolutionId: randomUUID(), resolutionHash: randomUUID(), resolution: 'verify', confirmed: 'Bone',
        evidence: 'Reviewed sample', resolvedAt: new Date(), resolvedBy: owner.id,
      }).where(eq(productChecks.id, id));
    };
  };
  const tool = (key: string, data: object = {}) => user.post('/api/agent/tools/purchasing_' + key).send(data);
  const queue = async () => (await tool('queue', { projectId }).expect(200)).body.result.items[0];
  const board = async () => (await user.get(api + 'to-order/' + projectId).expect(200)).body;
  const prepare = (id: string) => user.post(api + 'orders/prepare').send({ requestIds: [id] });
  const records = () => db.select().from(purchaseRequests);
  return { user, projectId, itemId, add, flag, tool, queue, board, prepare, records };
}

it('keeps one existing request on hold and leaves matching free stock for a different line', async () => {
  const f = await fixture();
  const [saved] = (await f.board()).requests;
  const resolve = await f.flag();
  const other = await f.add('B');
  const [warehouse] = await db.insert(locations).values({ name: 'Warehouse' }).returning();
  const [folder] = await db.insert(folders).values({ name: 'Controls', locationId: warehouse!.id }).returning();
  await db.insert(inventory).values({ folderId: folder!.id, name: label, barcode: sku, quantity: 1, category: 'equipment' });
  const queue = await f.queue();
  expect(queue.demand).toMatchObject([
    { projectItemId: f.itemId, ...hold, freeStock: 0, toOrder: 0 },
    { projectItemId: other, freeStock: 1, toOrder: 0 },
  ]);
  expect(queue.requests).toMatchObject([{ id: saved.id, ...hold }]);
  expect(JSON.stringify(queue)).not.toMatch(/Private source|Bone|Ivory|unitCost|price|proof/);
  expect((await f.board()).requests).toMatchObject([{ id: saved.id, ...hold }]);
  const all = await f.user.get(api + 'to-order').expect(200);
  expect(all.body.jobs[0].requests).toMatchObject([{ id: saved.id, ...hold }]);
  expect(await f.records()).toMatchObject([{ id: saved.id, status: 'open' }]);
  await resolve();
  expect((await f.queue()).requests[0].purchaseHold).toBeUndefined();
});

it('avoids a new request during a product check and restores the ordinary shortage once on resolution', async () => {
  const f = await fixture();
  const resolve = await f.flag();
  expect((await f.board()).requests).toEqual([]);
  expect(await f.records()).toEqual([]);
  await resolve();
  const [saved] = (await f.board()).requests;
  expect((await f.board()).requests).toMatchObject([{ id: saved.id, projectItemId: f.itemId, quantity: 1 }]);
  expect(await f.records()).toHaveLength(1);
});

it('gives a read-only agent a generic stop and lets the buyer order an identical item for another room', async () => {
  const f = await fixture();
  const other = await f.add('B');
  const [a, b] = (await f.board()).requests;
  const saved = a.projectItemId === f.itemId ? a : b;
  const clear = a.projectItemId === other ? a : b;
  await f.flag();
  const pm = await createUser({ role: 'project_manager', email: 'buyer@example.test' });
  const token = await f.user.post('/api/admin/tokens').send({
    name: 'Buyer preview', userId: pm.id, scopes: ['purchasing:read'],
  }).expect(201);
  const read = async (name: string, args: object) => {
    const response = await request(app).post('/mcp')
      .set('Authorization', 'Bearer ' + token.body.token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } }).expect(200);
    return response.body.result;
  };
  const queue = (await read('purchasing_queue', { projectId: f.projectId })).content[0].text;
  expect(queue).not.toMatch(/Private source|Bone|Ivory|unitCost|price|proof/);
  expect(JSON.parse(queue).items[0].requests).toContainEqual(expect.objectContaining({ id: saved.id, ...hold }));
  const mixed = { requestIds: [clear.id, saved.id] };
  const rejected = await read('purchasing_preview_orders', mixed);
  expect(rejected.isError).toBe(true);
  expect(rejected.content[0].text).toBe(productCheckHold);
  await f.user.post(api + 'orders/prepare').send(mixed).expect(409);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
  const [order] = (await f.prepare(clear.id).expect(201)).body.orders;
  expect(order).toMatchObject({ status: 'approved', lines: [{ projectItemId: other }] });
  expect((await f.tool('orders_ready').expect(200)).body.result.orders).toMatchObject([{ orderId: order.id }]);
  expect((await f.board()).requests).toMatchObject([{ id: saved.id, ...hold }]);
});

it('blocks a corrected request by item ID after the shortage disappears, including an old early grant', async () => {
  const f = await fixture(2);
  const [saved] = (await f.board()).requests;
  const selection = { requestIds: [saved.id] };
  const corrected = await f.user.patch(api + 'requests/' + saved.id).send({ quantity: 1 }).expect(200);
  expect(corrected.body).toMatchObject({ source: 'manual', projectItemId: f.itemId });
  const { scope } = (await f.tool('review_requests', selection).expect(200)).body.result;
  const resolve = await f.flag();
  await db.update(items).set({ qtyStaged: 2 }).where(eq(items.id, f.itemId));
  expect((await f.queue()).requests).toMatchObject([{ id: saved.id, ...hold }]);
  expect((await f.tool('review_requests', selection).expect(200)).body.result)
    .toMatchObject({ scope: null, purchaseHold: productCheckHold });
  for (const result of [await f.tool('preview_orders', selection), await f.prepare(saved.id)]) {
    expect(result.status).toBe(409);
    expect(result.body.error).toBe(productCheckHold);
  }
  await db.update(jobFlags).set({ depositClearedAt: null }).where(eq(jobFlags.projectId, f.projectId));
  const grant = () => f.user.post(api + 'review/early').send({
    ...selection, projectId: f.projectId, scope, confirmEarly: true, evidence: 'Previously checked',
  });
  expect((await grant().expect(409)).body.error).toBe(productCheckHold);
  await resolve();
  await db.update(items).set({ qtyStaged: 0 }).where(eq(items.id, f.itemId));
  await grant().expect(409);
  expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  expect(await f.records()).toMatchObject([{ id: saved.id, status: 'open', quantity: 1 }]);
});

it.each(['approved', 'needs_approval'])('rechecks the existing cart after verification (initial status %s)', async status => {
  const f = await fixture(2);
  const [saved] = (await f.board()).requests;
  if (status === 'needs_approval') await f.user.patch(api + 'requests/' + saved.id).send({ quantity: 1 }).expect(200);
  const [order] = (await f.prepare(saved.id).expect(201)).body.orders;
  expect(order.status).toBe(status);
  const id = { orderId: order.id };
  const approve = () => f.user.post(api + 'orders/' + order.id + '/approve').send({});
  const recheck = () => f.user.post(api + 'review/orders/' + order.id + '/recheck').send({});
  const ready = async () => (await f.tool('orders_ready').expect(200)).body.result.orders;
  const resolve = await f.flag();
  expect((await f.tool('order_holds', id).expect(200)).body.result.holds).toContain(productCheckHold);
  expect((await f.tool('order_get', id).expect(200)).body.result.checkoutHeld).toBe(true);
  expect(await ready()).toEqual([]);
  await f.tool('order_claim', id).expect(409);
  await recheck().expect(409);
  if (status === 'needs_approval') expect((await approve().expect(409)).text).toContain(productCheckHold);
  await resolve();
  expect(await ready()).toEqual([]);
  await f.tool('order_claim', id).expect(409);
  if (status === 'needs_approval') await approve().expect(409);
  expect((await recheck().expect(200)).body.status).toBe('needs_approval');
  await approve().expect(200);
  expect(await ready()).toMatchObject([id]);
  await f.tool('order_claim', id).expect(200);
  expect(await db.select().from(purchaseOrders)).toMatchObject([{ id: order.id, approvedAuto: false, status: 'claimed' }]);
});

it.each(['direct', 'uncertain'])('holds checkout after claim but records the receipt once (%s)', async flow => {
  const f = await fixture();
  const [saved] = (await f.board()).requests;
  const [order] = (await f.prepare(saved.id).expect(201)).body.orders;
  const id = { orderId: order.id };
  await f.tool('order_claim', id).expect(200);
  const line = { name: label, partNumber: sku, quantity: 1, unitPriceCents: 4500 };
  const check = async () => (await f.tool('order_check_checkout', {
    ...id, vendor: 'B&H', shipMethod: 'Ground', taxCents: 0, shippingCents: 0, totalCents: 4500,
    lines: [{ ...line, lineId: order.lines[0].id }],
  }).expect(200)).body.result;
  expect(await check()).toMatchObject({ matches: true });
  await f.flag();
  expect(await check()).toMatchObject({
    matches: false, paymentNote: null, holds: expect.arrayContaining([productCheckHold]),
  });
  const receipt = { vendorOrderNumber: 'TEST-24', shipMethod: 'Ground', confirmationText: 'Existing test record' };
  if (flow === 'uncertain') {
    await f.tool('order_report_failed', { ...id, reason: 'No vendor response', uncertain: true }).expect(200);
    await f.user.post(api + 'orders/' + order.id + '/retry').send({}).expect(409);
    await f.user.post(api + 'review/orders/' + order.id + '/receipt').send({
      ...receipt, totalCents: 4500, lines: [line], confirmedPurchased: true,
    }).expect(200);
  } else {
    await f.tool('order_report_placed', {
      ...id, ...receipt, total: 45, lines: [{ name: label, partNumber: sku, quantity: 1, unitPrice: 45 }],
    }).expect(200);
  }
  await f.board();
  expect(await db.select().from(purchaseOrders)).toMatchObject([
    { id: order.id, status: 'placed', mismatchStatus: 'open', vendorOrderNumber: receipt.vendorOrderNumber },
  ]);
  expect(await f.records()).toMatchObject([{ id: saved.id, orderId: order.id, status: 'on_order' }]);
});

it('uses only structured receipt evidence for a model hold, even with identical names, reordered rows or a partial report', () => {
  const a = { id: 'a', partNumber: 'OS60W', quantity: 1, unitCostCents: 4500, itemName: label };
  const b = { ...a, id: 'b', partNumber: 'B-10' };
  const wrong = { name: label, partNumber: 'OS60B', quantity: 1 };
  const right = { name: label, partNumber: 'b-10', quantity: 1 };
  const compare = (lines: ReportedLine[], original = [a,b]) =>
    compareReport({ courier: false, approvedTotalCents: 9000 }, original,
      { lines, shipMethod: 'Ground', totalCents: 8000 }, 3);
  const difference = [{ lineId: 'a', expected: 'OS60W', observed: 'OS60B', quantity: 1 }];
  expect(compare([wrong], [a]).models).toEqual(difference);
  expect(compare([wrong, right]).models).toEqual(difference);
  expect(compare([right, wrong]).models).toEqual(difference);
  expect(compare([{ ...wrong, lineId: 'a' }]).models).toEqual(difference);
  expect(compare([{ ...wrong, substituteFor: 'os 60 W' }]).models).toEqual(difference);
  expect(compare([{ ...wrong, partNumber: 'os 60 w', unitPriceCents: 2500 }, right]).mismatches).toEqual([]);
  expect(compare([{ ...right, lineId: 'a' }, right]).models).toMatchObject([{ lineId: 'a', observed: 'b-10' }]);
  expect(compare([{ ...wrong, partNumber: 'OS-60W' }], [a]).models).toHaveLength(1);
  for (const rows of [[wrong], [wrong, wrong], [{ ...wrong, substituteFor: label }],
    [{ ...wrong, lineId: 'missing' }], [{ ...wrong, lineId: 'a' }, { ...wrong, lineId: 'a' }]]) {
    expect(compare(rows).models).toEqual([]);
    expect(compare(rows).mismatches.length).toBeGreaterThan(0);
  }
  expect(compare([wrong, right], [a, { ...a, id: 'b' }]).models).toEqual([]);
  expect(compare([{ ...wrong, quantity: 0 }], [a]).models).toEqual([]);
  expect(compare([{ ...wrong, partNumber: null }], [a]).models).toEqual([]);
  expect(compare([{ ...wrong, unitPriceCents: 0 }], [a]).models).toEqual([]);
  expect(compare([wrong], [{ ...a, partNumber: '' }]).models).toEqual([]);
});

it('keeps ambiguous partial receipts off both job lines and flags a missing actual model on a linked supplier line', () => {
  const a = { id: 'a', partNumber: 'OS60W', quantity: 1, unitCostCents: 4500, itemName: label };
  const receipt = { name: label, partNumber: 'OS60B', quantity: 1, unitPriceCents: 4400 };
  const compare = (lines: ReportedLine[], original = [a, { ...a, id: 'b' }]) =>
    compareReport({ courier: false, approvedTotalCents: 9000 }, original,
      { lines, shipMethod: 'Ground', totalCents: 4400 }, 3);

  for (const result of [
    compare([receipt]),
    compare([{...receipt, partNumber: a.partNumber}]),
    compare([receipt], [a, {...a, id:'b', partNumber:'OS50W'}]),
  ]) {
    expect([...result.placed.keys()]).toEqual([]);
    expect(result.models).toEqual([]);
    expect(result.mismatches.length).toBeGreaterThan(0);
  }
  const linked = compare([{...receipt, lineId: 'b'}]);
  expect([...linked.placed.keys()]).toEqual(['b']);
  expect(linked.models).toEqual([{lineId:'b', expected:'OS60W', observed:'OS60B', quantity:1}]);
  const blank = compare([{ ...receipt, lineId:'a', partNumber:null }], [a]);
  expect(blank.mismatches).toContainEqual(expect.objectContaining({kind:'other', message:expect.stringMatching(/supplier model/i)}));
  expect(blank.models).toEqual([]);
  expect(blank.placed.get('a')?.quantity).toBe(1);
});

it.each(['claimant', 'owner'])('holds only the linked model after receipt, independently of purchase acceptance (%s)', async flow => {
  const f = await fixture();
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
  const other = await f.add('B');
  const requestIds = (await f.board()).requests.map((r: {id: string}) => r.id);
  const [order] = (await f.user.post(api + 'orders/prepare').send({ requestIds }).expect(201)).body.orders;
  const id = { orderId: order.id };
  await f.tool('order_claim', id).expect(200);
  const line = (itemId: string) => ({
    lineId: order.lines.find((l: {projectItemId: string}) => l.projectItemId === itemId).id,
    name: label, partNumber: itemId === other ? sku : 'KEY-6B', quantity: 1,
  });
  const lines = [line(other), line(f.itemId)];
  const receipt = { vendorOrderNumber: 'TEST-MODEL', shipMethod: 'Ground', confirmationText: 'Test receipt' };
  if (flow === 'owner') {
    await f.tool('order_report_failed', { ...id, reason: 'No receipt' }).expect(200);
    const current = (await f.user.get(api + 'orders/' + order.id).expect(200)).body;
    const post = (patch: object = {}) => f.user.post(api + 'review/orders/' + order.id + '/receipt').send({
      ...receipt, confirmedPurchased: true, totalCents: 9000, expectedUpdatedAt: current.updatedAt,
      lines: lines.map(l => ({ ...l, unitPriceCents: 4500 })), ...patch,
    });
    await post({expectedUpdatedAt: new Date(0).toISOString()}).expect(409);
    for (const lineId of [randomUUID(), lines[0]!.lineId])
      await post({lines: lines.map((l,i) => ({...l, unitPriceCents: 4500, lineId: i ? lineId : l.lineId}))}).expect(409);
    expect(await db.select().from(productChecks)).toEqual([]);
    await post().expect(200);
    await post().expect(409);
  } else {
    await f.tool('order_report_placed', { ...id, ...receipt, total: 90, lines }).expect(200);
  }
  const route = api + 'orders/' + order.id;
  expect((await f.user.get(route).expect(200)).body.mismatchStatus).toBe('open');
  await f.user.post(route + '/resolve-differences').send({note: 'Reviewed purchase only'}).expect(200);
  expect(await db.select().from(productChecks)).toMatchObject([
    { itemId: f.itemId, expected: sku, observed: 'KEY-6B', kind: 'model', resolution: null },
  ]);
  const staging = '/api/inventory/staging';
  const board = (await f.user.get(staging).query({projectId:f.projectId}).expect(200)).body.items;
  const held = board.find((m: {itemId: string}) => m.itemId === f.itemId);
  expect(held.hold).toBe(productCheckHold);
  expect(board.find((m: {itemId: string}) => m.itemId === other).productCheck).toBeNull();
  await f.user.post(staging+'/check').send({
    action:'verify', eventId:randomUUID(), projectId:f.projectId, itemId:f.itemId,
    version:held.checkVersion, checkId:held.productCheck.id, confirmed:sku, proof:'Typed original model',
  }).expect(409);
  if (flow === 'owner') {
    await f.user.post(staging+'/check').send({
      action:'dismiss', eventId:randomUUID(), projectId:f.projectId, itemId:f.itemId,
      version:held.checkVersion, checkId:held.productCheck.id, proof:'Owner confirmed original label was misread',
    }).expect(200);
    expect(await db.select().from(productChecks)).toMatchObject([
      { observed:'KEY-6B', resolution:'dismiss', confirmed:null },
    ]);
  }
  expect(await db.select().from(items)).toMatchObject([{modelPartSku:sku}, {modelPartSku:sku}]);
});

it('retains an existing manual check and invalidates an older review when a conflicting report arrives', async () => {
  const f = await fixture();
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
  const [saved] = (await f.board()).requests;
  const [order] = (await f.prepare(saved.id).expect(201)).body.orders;
  await f.tool('order_claim', { orderId: order.id }).expect(200);
  await f.flag();
  const staging = '/api/inventory/staging';
  const current = async () => (await f.user.get(staging).query({projectId:f.projectId}).expect(200)).body.items[0];
  const old = await current();
  await f.tool('order_report_placed', {
    orderId: order.id, vendorOrderNumber:'TEST-DIFFERENCE', shipMethod:'Ground', total:45,
    confirmationText:'Supplier receipt', lines:[{ name:label, partNumber:'KEY-6B', quantity:1 }],
  }).expect(200);
  const fresh = await current();
  expect(fresh.checkVersion).not.toBe(old.checkVersion);
  expect(fresh.productCheck).toEqual(old.productCheck);
  const verify = (version: string) => f.user.post(staging+'/check').send({
    action:'verify', eventId:randomUUID(), projectId:f.projectId, itemId:f.itemId,
    version, checkId:old.productCheck.id, confirmed:'Bone', proof:'Reviewed finish',
  }).expect(409);
  expect((await verify(old.checkVersion)).body.code).toBe('stale');
  expect((await verify(fresh.checkVersion)).body.error).toMatch(/owner/);
  expect(await db.select().from(productChecks)).toMatchObject([{ expected:'Bone', observed:'Ivory', resolution:null }]);
});

it('requires fresh approval before retrying a failed checkout after a product correction', async () => {
  const f = await fixture();
  const [saved] = (await f.board()).requests;
  const [order] = (await f.prepare(saved.id).expect(201)).body.orders;
  const id = { orderId: order.id };
  await f.tool('order_claim', id).expect(200);
  await f.tool('order_report_failed', { ...id, reason: 'Confirmed no submission', confirmedNotSubmitted: true }).expect(200);
  const verify = await f.flag();
  await verify();
  const retry = await f.user.post(api + 'orders/' + order.id + '/retry').send({}).expect(200);
  expect(retry.body).toMatchObject({ id: order.id, status: 'needs_approval' });
  await f.tool('order_claim', id).expect(409);
  await f.user.post(api + 'orders/' + order.id + '/approve').send({}).expect(200);
  await f.tool('order_claim', id).expect(200);
});

it.each(['prepare', 'claim', 'checkout'])('waits for an in-progress product check before %s', async action => {
  const f = await fixture();
  const [saved] = (await f.board()).requests;
  const order = action === 'prepare' ? null : (await f.prepare(saved.id).expect(201)).body.orders[0];
  if (action === 'checkout') await f.tool('order_claim', { orderId: order.id }).expect(200);
  const attempt = () => {
    if (action === 'prepare') return f.prepare(saved.id);
    if (action === 'claim') return f.tool('order_claim', { orderId: order.id });
    return f.tool('order_check_checkout', {
      orderId: order.id, vendor: 'B&H', shipMethod: 'Ground', taxCents: 0, shippingCents: 0, totalCents: 4500,
      lines: [{ lineId: order.lines[0].id, name: label, partNumber: sku, quantity: 1, unitPriceCents: 4500 }],
    });
  };
  let pending!: Promise<Response>;
  await db.transaction(async tx => {
    await lockItem(tx, f.itemId);
    await loadMaterials(tx, { itemIds: [f.itemId] }, true);
    await f.flag(tx);
    pending = attempt().then(r => r);
    // Observe a real waiter for this transaction before committing the flag.
    await expect.poll(async () => (await tx.execute(sql`
      select 1 from pg_locks where not granted and locktype = 'advisory'
        and pg_backend_pid() = any(pg_blocking_pids(pid))
    `)).rows.length, { timeout: 3000 }).toBeGreaterThan(0);
  });
  const result = await pending;
  if (action === 'checkout') {
    expect(result.body.result).toMatchObject({ matches: false, paymentNote: null });
    expect(result.body.result.holds).toContain(productCheckHold);
  } else {
    expect(result.status).toBe(409);
    expect(result.body.error).toContain(productCheckHold);
  }
  expect(await db.select({ status: purchaseOrders.status }).from(purchaseOrders))
    .toEqual(order ? [{ status: action === 'claim' ? 'approved' : 'claimed' }] : []);
});
