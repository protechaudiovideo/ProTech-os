import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FieldBoard } from '@shared/field-visits';
import type { WarehouseBoard } from '@shared/fulfillment';
import { productCheckHold } from '@shared/product-checks';
import { projects as jobs } from '@shared/schema';
import { custody, custodyEvents } from '@shared/schema/fulfillment';
import { folders, items as inventory, locations } from '@shared/schema/inventory';
import { productChecks } from '@shared/schema/product-checks';
import { featureSettings, items, projects } from '@shared/schema/projects';
import { loadPrincipal } from '../../server/access/permissions';
import * as kickoff from '../../server/lifecycle/kickoff';
import { computeReadiness } from '../../server/lifecycle/readiness';
import { localDate } from '../../server/lifecycle/store';
import { loadJob } from '../../server/purchasing/context';
import { warehouseBoard, warehouseToday } from '../../server/purchasing/fulfillment';
import { loadMaterials, roomRecords } from '../../server/purchasing/fulfillment-data';
import { productScope } from '../../server/purchasing/product-check-data';
import { createUser, db, loggedIn, resetDb } from './helpers';

const path = '/api/inventory/staging';
const dueOn = '2031-04-12';
const proof = 'Use finish card 204';
const label = 'Outdoor speaker';
beforeEach(async () => {
  await resetDb();
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
});
afterEach(() => { vi.restoreAllMocks(); });

async function fixture() {
  const admin = await createUser({ role: 'admin', email: 'warehouse@example.test' });
  const user = await loggedIn(admin.email);
  const [job] = await db.insert(jobs).values({ name: 'Room audio', dtoolsStage: 'Deposit Paid' }).returning();
  const jobId = job!.id;
  const [project] = await db.insert(projects).values({ name: 'Room audio', coreProjectId: jobId }).returning();
  const projectId = project!.id;
  async function line(location: string, values: Partial<typeof items.$inferInsert> = {}) {
    const [item] = await db.insert(items).values({
      projectId, location, itemName: label, modelPartSku: 'SP60', qtyRequired: 1, ...values,
    }).returning();
    return item!.id;
  }
  async function flag(itemId: string) {
    const [material] = await loadMaterials(db, { itemIds: [itemId] });
    const scope = productScope((await loadJob(db, projectId))!, material!);
    await db.insert(productChecks).values({
      id: randomUUID(), projectId, itemId, scope, kind: 'finish', expected: 'SP60W', observed: 'SP60B',
      proof, dueOn, inputHash: 'a'.repeat(64), actorId: admin.id,
    });
    return () => db.update(productChecks).set({
      resolutionId: randomUUID(), resolutionHash: 'b'.repeat(64), resolution: 'verify', confirmed: 'SP60W',
      evidence: 'Verified label', resolvedBy: admin.id, resolvedAt: new Date(),
    }).where(eq(productChecks.itemId, itemId));
  }
  const board = async (who = user): Promise<WarehouseBoard> => (await who.get(path).query({ projectId }).expect(200)).body;
  async function record(change: object, status = 200) {
    const response = await user.post(path).send({ eventId: randomUUID(), change });
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    if (status === 409) expect(response.body).toMatchObject({ code: 'product_check', error: productCheckHold });
    return response.body;
  }
  const plan = async (itemId: string, room: string, quantity = 1) => (await record({
    action: 'plan', itemId, room, quantity, phase: 'install', benchRequired: false,
    leadDays: 10, shippingDays: 1, testDays: 0, stagingDays: 1, returnDays: 30, eta: null, courier: null,
  })).requirementId as string;
  return { user, admin, jobId, projectId, line, flag, board, record, plan };
}

async function shelf(quantity: number) {
  const [location] = await db.insert(locations).values({ name: 'Shop' }).returning();
  const [folder] = await db.insert(folders).values({ locationId: location!.id, name: 'Sound' }).returning();
  const [row] = await db.insert(inventory).values({
    folderId: folder!.id, name: label, barcode: 'SP60', quantity, category: 'equipment',
  }).returning();
  return row!.id;
}

it('shows one dated check for an imported ordered line without a PO or room and limits sign-off to authorized sessions', async () => {
  const { admin, line, flag, board, jobId, projectId } = await fixture();
  const id = await line('Patio', { qtyOrdered: 1, lastUpdatedStatus1: 'Ordered' });
  const close = await flag(id);
  const tasks = await warehouseToday(db);
  expect(tasks).toMatchObject([{
    itemId: id, due: dueOn, action: productCheckHold, href: '/inventory/staging?projectId=' + projectId + '&itemId=' + id,
  }]);
  const readiness = await computeReadiness(db, jobId);
  expect(readiness.lines).toMatchObject([{ id, hold: productCheckHold, inTransit: 1, ready: false }]);
  expect(JSON.stringify([tasks, readiness])).not.toMatch(/SP60[WB]|finish card|actorId|inputHash/);
  const detail = await board();
  expect(detail).toMatchObject({ canVerifyCheck: true, canDismissCheck: true, items: [{
    hold: productCheckHold, checkVersion: expect.stringMatching(/^[a-f0-9]{64}$/),
    productCheck: { proof, expected: 'SP60W', observed: 'SP60B', resolution: null, scopeChanged: false },
  }] });
  for (const role of ['project_manager', 'technician']) {
    const person = await createUser({ role, email: role + '@example.test' });
    expect(await board(await loggedIn(person.email))).toMatchObject({ canVerifyCheck: role === 'project_manager', canDismissCheck: false });
  }
  const token = (await loadPrincipal(db, admin.id, 'token'))!;
  token.scopes = ['inventory:write', 'projects:write', 'purchasing:write'];
  expect(await warehouseBoard(db, token, projectId)).toMatchObject({
    connected: true, canEdit: true, canVerifyCheck: false, canDismissCheck: false,
  });
  await close();
  const released = (await board()).items[0]!;
  expect(released).toMatchObject({ hold: null, productCheck: { resolution: 'verify', confirmed: 'SP60W' } });
  expect(released.checkVersion).not.toBe(detail.items[0]!.checkVersion);
  expect(await warehouseToday(db)).toEqual([]);
  expect((await computeReadiness(db, jobId)).lines[0]).toMatchObject({ hold: null, inTransit: 1, ready: false });
});

it('keeps a conflicting carton on hold until a linked replacement is received and reviewed from a fresh view', async () => {
  const { user, projectId, line, board, plan, record } = await fixture();
  const pm = await createUser({ role: 'project_manager', email: 'manager@example.test' });
  const manager = await loggedIn(pm.email);
  const itemId = await line('Patio', { modelPartSku: 'SP60B', qtyOrdered: 1 });
  const requirementId = await plan(itemId, 'Patio');
  const current = async () => (await board(manager)).items[0]!;
  const receive = async (replacesId?: string) => (await record({
    action: replacesId ? 'pickup' : 'receive', requirementId, revision: (await current()).rooms[0]!.revision,
    serial: replacesId ? 'NEW' : 'OLD', quantity: 1, holder: 'Warehouse', proof, keepBox: true, replacesId,
  })).custodyId as string;
  const step = async (custodyId: string, action: string, fields: object = {}, status = 200) => {
    const lot = (await current()).rooms[0]!.lots.find(l => l.id === custodyId)!;
    return record({ action, custodyId, revision: lot.revision, proof, ...fields }, status);
  };
  const original = await receive();
  const checkId = randomUUID();
  const endpoint = path + '/check';
  await user.post(endpoint).send({
    action: 'flag', eventId: checkId, itemId, projectId, version: (await current()).checkVersion,
    kind: 'finish', expected: 'SP60W', observed: 'SP60B', proof, dueOn,
  }).expect(200);
  const review = async () => ({
    action: 'verify', checkId, eventId: randomUUID(), itemId, projectId, version: (await current()).checkVersion,
    confirmed: 'SP60W', proof: 'Verified replacement label',
  });
  const before = await review();
  await manager.post(endpoint).send(before).expect(409);
  await step(original, 'return');
  await manager.post(endpoint).send(await review()).expect(409);
  const replacement = await receive(original);
  await manager.post(endpoint).send(await review()).expect(409);
  await step(replacement, 'checkin', { holder: 'Warehouse' });
  await step(replacement, 'inspect', { keepBox: true }, 409);
  const after = await review();
  expect(after.version).not.toBe(before.version);
  expect((await manager.post(endpoint).send(before).expect(409)).body.code).toBe('stale');
  await manager.post(endpoint).send(after).expect(200);
  await step(replacement, 'inspect', { keepBox: true });
  expect((await current()).rooms[0]!.lots).toMatchObject([
    { state: 'returned', serial: 'OLD', creditPending: true },
    { state: 'usable', serial: 'NEW', replacesId: original },
  ]);
  expect((await current()).productCheck).toMatchObject({
    observed: 'SP60B', expected: 'SP60W', confirmed: 'SP60W', resolution: 'verify',
  });
});

it('does not clear a returned pair on evidence of only one linked replacement', async () => {
  const { user, projectId, line, board, plan, record, flag } = await fixture();
  const itemId = await line('Patio', { qtyRequired: 2, qtyOrdered: 2 });
  const requirementId = await plan(itemId, 'Patio', 2);
  const current = async () => (await board()).items[0]!;
  const receive = async (quantity: number, replacesId?: string) => (await record({
    action: 'receive', requirementId, revision: (await current()).rooms[0]!.revision,
    quantity, holder: 'Warehouse', proof, keepBox: true, replacesId,
  })).custodyId as string;
  const original = await receive(2);
  await flag(itemId);
  const verify = async (status: number) => {
    const now = await current();
    await user.post(path + '/check').send({
      action: 'verify', checkId: now.productCheck!.id, eventId: randomUUID(), itemId, projectId,
      version: now.checkVersion, confirmed: 'SP60W', proof: 'Reviewed replacement cartons',
    }).expect(status);
  };
  await record({
    action: 'return', custodyId: original, revision: (await current()).rooms[0]!.lots[0]!.revision, proof,
  });
  await receive(1, original);
  await verify(409);
  await receive(1, original);
  await verify(200);
});

it('keeps the held line out of shelf previews and pulls without suppressing the same product in another room', async () => {
  const { line, flag, board, jobId } = await fixture();
  const held = await line('Patio', { group: 'A', createdAt: new Date('2020-01-01') });
  const other = await line('Deck', { group: 'B', lastUpdatedStatus1: 'Inventory' });
  const legacy = await line('Hall', { qtyStaged: 1, lastUpdatedStatus1: 'Locker' });
  await shelf(1);
  await flag(held);
  await flag(legacy);
  const detail = await board();
  expect(detail.items.find(i => i.itemId === held)).toMatchObject({ hold: productCheckHold, inventorySource: false, stock: [] });
  expect(detail.items.find(i => i.itemId === other)).toMatchObject({ hold: null, stockCheck: { status: 'available' } });
  const tasks = await warehouseToday(db);
  expect(tasks.filter(t => t.itemId === held)).toMatchObject([{ action: productCheckHold }]);
  expect(tasks.find(t => t.itemId === other)?.action).toMatch(/Reserve/);
  const readiness = await computeReadiness(db, jobId);
  expect(readiness.lines.find(l => l.id === legacy)).toMatchObject({ onHand: 1, staged: true, hold: productCheckHold, ready: false });
  expect(readiness.pullList.flatMap(g => g.items.map(i => i.id))).not.toContain(legacy);
  // An explicitly marked line still holds its units through a product review.
  await db.update(items).set({ lastUpdatedStatus1: 'Inventory' }).where(eq(items.id, held));
  expect((await board()).items.find(i => i.itemId === other)?.stock[0]?.available).toBe(0);
});

it('stops existing units and new reservations while allowing plans, incoming goods, corrections and release', async () => {
  const { line, flag, board, plan, record } = await fixture();
  const itemId = await line('Patio', { qtyRequired: 8, lastUpdatedStatus1: 'Inventory' });
  const inventoryId = await shelf(2);
  const requirementId = await plan(itemId, 'Patio', 7);
  const target = async () => ({ requirementId, revision: (await roomRecords(db, [itemId]))[0]!.revision });
  const reserve = async (status = 200) => record({ action: 'reserve', ...await target(), quantity: 1, inventoryId }, status);
  const reserved = (await reserve()).custodyId as string;
  const [usable, staged, loaded] = await db.insert(custody).values([
    { requirementId, quantity: 1, state: 'usable' },
    { requirementId, quantity: 1, state: 'staged', bin: 'A' },
    { requirementId, quantity: 1, state: 'loaded', bin: 'B', van: 'Van' },
  ]).returning();
  const step = async (custodyId: string, action: string, fields: object, status = 200) => {
    const [unit] = await db.select().from(custody).where(eq(custody.id, custodyId));
    return record({ action, custodyId, revision: unit!.revision, ...fields }, status);
  };
  const close = await flag(itemId);
  await plan(itemId, 'Garden');
  await reserve(409);
  await step(reserved, 'pull', { proof, holder: 'Cart' }, 409);
  await step(usable!.id, 'bench', { proof, passed: true }, 409);
  await step(usable!.id, 'stage', { holder: 'Cart', bin: 'C' }, 409);
  await step(staged!.id, 'load', { holder: 'Crew', van: 'Van' }, 409);
  await step(loaded!.id, 'install', { proof }, 409);
  const receive = async (action: string) => (await record({
    action, ...await target(), quantity: 1, holder: 'Cart', proof, keepBox: true,
  })).custodyId as string;
  const received = await receive('receive');
  await step(received, 'inspect', { proof, keepBox: true }, 409);
  expect((await db.select().from(custodyEvents)).map(e => e.action).sort()).toEqual(['plan', 'plan', 'receive', 'reserve']);
  expect((await board()).items[0]!.rooms[0]!.lots.find(l => l.id === reserved)?.pullHold).toBe(productCheckHold);
  expect(await warehouseToday(db)).toMatchObject([{ itemId, action: productCheckHold }]);
  const picked = await receive('pickup');
  expect((await warehouseToday(db)).map(t => t.action)).toContain('Check pickup into warehouse or site');
  await step(picked, 'checkin', { holder: 'Counter', proof });
  await step(picked, 'transfer', { holder: 'Quarantine', proof });
  await step(picked, 'damage', { holder: 'Quarantine', proof });
  expect((await warehouseToday(db)).map(t => t.action)).toContain('Arrange return or replacement');
  await step(picked, 'return', { proof });
  await step(reserved, 'release', { proof });
  await close();
  await step(received, 'inspect', { proof, keepBox: true });
  await step(loaded!.id, 'install', { proof });
});

it('holds only the affected visit after dispatch and includes the whole room for commissioning', async () => {
  const { line, flag, user, jobId, plan } = await fixture();
  const pm = await createUser({ role: 'project_manager', email: 'pm@example.test' });
  const manager = await loggedIn(pm.email);
  const patio = await line('Patio');
  const deck = await line('Deck');
  const room = (key: string, itemId: string) => ({
    key, room: key, itemIds: [itemId], accepted: true, fingerprint: key, pmUserId: pm.id,
    blockers: [], lineIds: [], tests: ['Play a source'], drawings: [], instructions: [], promises: [],
  });
  vi.spyOn(kickoff, 'kickoffProof').mockResolvedValue({
    pmUserId: pm.id, version: 'current', accepted: true, blockers: [], rooms: [room('Patio', patio), room('Deck', deck)],
  });
  const base = '/api/lifecycle/jobs/' + jobId + '/visits';
  const views = async (): Promise<FieldBoard> => (await manager.get(base).expect(200)).body;
  const visit = async (id: string) => (await views()).visits.find(v => v.id === id)!;
  async function check(visitId: string, checkId: string, status = 200) {
    return manager.post(base + '/check').send({
      requestId: randomUUID(), visitId, expectedVersion: (await visit(visitId)).version,
      checkId, outcome: 'passed', note: 'Checked in room.',
    }).expect(status);
  }
  async function schedule(key: string, itemId?: string) {
    const source = (await views()).rooms.find(r => r.key === key)!;
    const response = await manager.post(base + '/plan').send({
      requestId: randomUUID(), roomKey: key, fingerprint: source.fingerprint,
      phase: itemId ? 'install' : 'commissioning', visitDate: localDate(), crewUserIds: [pm.id],
      goal: 'Finish room', leaveWhen: 'Clear tools', materials: itemId ? [{ itemId, quantity: 1 }] : [],
    }).expect(200);
    return response.body.visitId as string;
  }
  async function dispatch(key: string, itemId: string) {
    const requirementId = await plan(itemId, key);
    await db.insert(custody).values({ requirementId, quantity: 1, state: 'loaded', bin: key, van: 'Van' });
    const id = await schedule(key, itemId);
    for (const step of ['site', 'crew', 'dispatch']) await check(id, step);
    expect((await visit(id)).dispatched).toBe(true);
    return id;
  }
  const held = await dispatch('Patio', patio);
  const other = await dispatch('Deck', deck);
  const commissioning = await schedule('Patio');
  const close = await flag(patio);
  const affected = await visit(held);
  expect(affected).toMatchObject({ dispatched: false, canDispatch: false, materials: [{ id: patio, loaded: 1, hold: productCheckHold }] });
  expect(affected.blockers).toContain(label + ' · ' + productCheckHold);
  expect((await visit(commissioning)).materials[0]?.hold).toBe(productCheckHold);
  expect(await visit(other)).toMatchObject({ dispatched: true, materials: [{ id: deck, hold: null }] });
  expect(JSON.stringify((await user.get(base).expect(200)).body)).not.toMatch(/SP60[WB]|finish card|actorId|inputHash/);
  const rejected = await check(held, 'work', 409);
  expect(rejected.body.error).toContain(productCheckHold);
  await check(other, 'work');
  await close();
  expect((await visit(held)).dispatched).toBe(true);
  await check(held, 'work');
});
