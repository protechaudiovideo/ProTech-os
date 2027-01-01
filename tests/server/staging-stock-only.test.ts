import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import type { WarehouseBoard } from '@shared/fulfillment';
import { apiTokens, projects as jobs, purchaseRequests } from '@shared/schema';
import { custody, requirements } from '@shared/schema/fulfillment';
import { items as inventory, folders, locations } from '@shared/schema/inventory';
import { featureSettings, items, projects } from '@shared/schema/projects';
import { sha256 } from '../../server/lib/crypto';
import { loadJobs } from '../../server/purchasing/context';
import { computeShortages } from '../../server/purchasing/shortage';
import { getBusinessRules } from '../../server/rules/store';
import { estimatedStock, warehouseToday } from '../../server/purchasing/fulfillment';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
});

const due = '2032-10-30';
async function list(name: string, dtoolsStage = 'Deposit Paid', status = 'Active') {
  const [job] = await db.insert(jobs).values({ name, dtoolsStage }).returning();
  const [project] = await db
    .insert(projects)
    .values({ name, status, coreProjectId: job!.id, projectDate: due })
    .returning();
  return { projectId: project!.id, jobId: job!.id };
}
const panel = (projectId: string) => ({
  projectId,
  itemName: 'Custom 1U panel',
  lastUpdatedStatus1: 'Inventory',
  location: 'Rack',
  brand: 'Elite Core',
  modelPartSku: 'RP1U-BLANK-CE',
  qtyRequired: 1,
  costPerUnit: '417.83',
});
async function stock(name: string, quantity: number, barcode?: string) {
  const [location] = await db.insert(locations).values({ name: 'Warehouse' }).returning();
  const [folder] = await db.insert(folders).values({ locationId: location!.id, name: 'Rack parts' }).returning();
  const [row] = await db
    .insert(inventory)
    .values({ folderId: folder!.id, name, quantity, barcode, category: 'equipment' })
    .returning();
  return row!.id;
}
async function caller(scopes: string[]) {
  const tech = await createUser({ role: 'technician', email: randomUUID() + '@example.test' });
  const token = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({
    userId: tech.id,
    name: 'Warehouse',
    tokenHash: sha256(token),
    tokenPrefix: token.slice(0, 12),
    scopes,
  });
  return (name: string, input: object = {}) =>
    request(app)
      .post('/api/agent/tools/' + name)
      .set('Authorization', 'Bearer ' + token)
      .send(input);
}

it('surfaces two unassigned panel lists through staging and Today without treating similar stock as a match', async () => {
  const a = await list('Cinema');
  const b = await list('Studio');
  const [one, two] = await db
    .insert(items)
    .values([panel(a.projectId), { ...panel(b.projectId), modelPartSku: null }])
    .returning();
  await stock('Rack panel 1U', 3);
  const read = await caller(['inventory:read', 'projects:read', 'core:read']);
  const response = await read('inventory_staging').expect(200);
  const board: WarehouseBoard = response.body.result;
  expect(board.tasks).toHaveLength(2);
  const today = (await read('core_today', { cards: ['warehouse-work'] }).expect(200)).body.result.cards[0];
  expect(today.count).toBe(2);
  for (const item of [one!, two!]) {
    const href = '/inventory/staging?projectId=' + item.projectId + '&itemId=' + item.id;
    const task = board.tasks.find((t) => t.itemId === item.id);
    expect(task).toMatchObject({
      href,
      due,
      room: 'Rack',
      stockCheck: { status: 'no_match', needed: 1, available: 0 },
      action: expect.stringMatching(/exact part/i),
    });
    const detail = (await read('inventory_staging', { projectId: item.projectId }).expect(200)).body.result;
    expect(detail.items).toMatchObject([
      { itemId: item.id, inventoryOnly: true, stock: [], stockCheck: task!.stockCheck },
    ]);
    expect(today.items).toContainEqual(
      expect.objectContaining({ href, subtitle: expect.stringContaining(task!.action) }),
    );
    expect(JSON.stringify(detail)).not.toMatch(/417\.83|[cC]ents|costPerUnit|unitCost/);
  }
  expect(await db.select().from(purchaseRequests)).toHaveLength(0);
  expect(await db.select().from(requirements)).toHaveLength(0);
  expect(await db.select().from(custody)).toHaveLength(0);
  const narrow = await caller(['inventory:read']);
  await narrow('inventory_staging').expect(403);
  await db.update(featureSettings).set({ enabled: false }).where(eq(featureSettings.id, 'inventory_app'));
  expect((await read('inventory_staging').expect(200)).body.result).toMatchObject({
    connected: false,
    tasks: [],
    items: [],
  });
});

it('uses the live visit and counted balance, then replaces the stock task as rooms and reservations take over', async () => {
  const a = await list('Office');
  const b = await list('Loft');
  const [one, two] = await db
    .insert(items)
    .values([{ ...panel(a.projectId), id: 'one' }, { ...panel(b.projectId), id: 'two', qtyRequired: 3, qtyStaged: 1 }])
    .returning();
  const inventoryId = await stock('Blank rack panel', 1, 'RP1U-BLANK-CE');
  await db.execute(sql`insert into core.field_visits(job_id,room_key,room,phase,visit_date,plan,fingerprint)
    values(${a.jobId},'rack','Rack','install','2032-10-25',${JSON.stringify({ materials: [{ itemId: one!.id }] })}::jsonb,'visit')`);
  expect(await warehouseToday(db)).toMatchObject([
    { itemId: one!.id, due: '2032-10-25', stockCheck: { status: 'available', available: 1, needed: 1 } },
    { itemId: two!.id, due, stockCheck: { status: 'unavailable', available: 0, needed: 2 } },
  ]);
  const tech = await createUser({ role: 'technician', email: 'warehouse@example.test' });
  const agent = await loggedIn(tech.email);
  const change = (change: object) =>
    agent.post('/api/inventory/staging').send({ eventId: randomUUID(), change }).expect(200);
  await change({
    action: 'plan',
    itemId: one!.id,
    room: 'Rack',
    quantity: 1,
    phase: 'install',
    benchRequired: false,
    leadDays: 0,
    shippingDays: 0,
    testDays: 0,
    stagingDays: 0,
    returnDays: null,
    eta: null,
    courier: null,
  });
  const room = (await db.select().from(requirements))[0]!;
  expect((await warehouseToday(db)).filter((t) => t.itemId === one!.id)).toHaveLength(1);
  await change({ action: 'reserve', requirementId: room.id, revision: room.revision, quantity: 1, inventoryId });
  const after = await warehouseToday(db);
  expect(after).toHaveLength(2);
  expect(after.find((t) => t.itemId === one!.id)?.action).toBe('Pull reserved stock');
  expect(after.find((t) => t.itemId === two!.id)?.stockCheck).toEqual({
    status: 'unavailable',
    needed: 2,
    available: 0,
  });
  const board: WarehouseBoard = (
    await agent.get('/api/inventory/staging').query({ projectId: a.projectId }).expect(200)
  ).body;
  expect(board.items[0]!.stockCheck).toBeUndefined();
});

it('prioritizes nonbinding Purchasing estimates by visit without creating reservation tasks', async () => {
  const job = await list('Office');
  const other = await list('Studio');
  await db.update(projects).set({ projectDate: '2032-10-27' }).where(eq(projects.id, other.projectId));
  const [late, early, middle] = await db.insert(items).values([
    { ...panel(job.projectId), group: 'A', lastUpdatedStatus1: null },
    { ...panel(job.projectId), group: 'B', lastUpdatedStatus1: null },
    { ...panel(other.projectId), lastUpdatedStatus1: null },
  ]).returning();
  await stock('Blank rack panel', 1, 'RP1U-BLANK-CE');
  await db.execute(sql`insert into core.field_visits(job_id,room_key,room,phase,visit_date,plan,fingerprint)
    values(${job.jobId},'rack','Rack','install','2032-10-25',${JSON.stringify({ materials: [{ itemId: early!.id }] })}::jsonb,'visit')`);
  const preview = async () => {
    const estimate = await estimatedStock(db, await getBusinessRules(db));
    return [early!, middle!, late!].map(line => estimate(line.id, 1));
  };
  expect(await preview()).toEqual([1, 0, 0]);
  expect(await warehouseToday(db)).toEqual([]);
  const [context] = await loadJobs(db, [job.projectId]);
  const demand = await computeShortages(db, context!, await getBusinessRules(db));
  expect(demand.find((line) => line.line.id === early!.id)?.freeStock).toBe(1);
  await db.execute(sql`update core.field_visits set cancelled_at=now() where job_id=${job.jobId}`);
  expect(await preview()).toEqual([0, 1, 0]);
  expect(await warehouseToday(db)).toEqual([]);
});

it('omits covered, held, inactive, unreleased and customer-supplied needs, retaining only an eligible route', async () => {
  expect(await warehouseToday(db)).toEqual([]);
  for (const [name, stage, status] of [
    ['No deposit', 'Accepted', 'Active'],
    ['Not accepted', 'Discovery', 'Active'],
    ['Paused', 'Deposit Paid', 'On Hold'],
    ['Closed', 'Deposit Paid', 'Completed'],
  ]) {
    const p = await list(name!, stage, status);
    await db.insert(items).values(panel(p.projectId));
  }
  const open = await list('Open');
  const base = panel(open.projectId);
  await db.insert(items).values([
    { ...base, itemName: 'Extra Parts & Materials' },
    { ...base, itemName: '[Add equipment]' },
    { ...base, whoSuppliesItem: 'Customer' },
    { ...base, lastUpdatedStatus1: 'Client Supplied' },
    { ...base, qtyRequired: 0 },
    { ...base, qtyOrdered: 1 },
    { ...base, qtyInstalled: 1 },
    { ...base, qtyStaged: 1 },
    { ...base, qtyFromLocker: 1 },
    { ...base, installed: 'Yes' },
    { ...base, inBinReady: 'Yes' },
    { ...base, lastUpdatedStatus1: 'Returned' },
    { ...base, lastUpdatedStatus1: 'Onsite' },
    { ...base, brand: 'Generic', itemName: 'Vented panel' },
  ]);
  expect(await warehouseToday(db)).toEqual([]);
  const [line] = await db
    .insert(items)
    .values({ ...base, brand: null, category: 'Elite Core panels' })
    .returning();
  await db.update(projects).set({ projectDate: null }).where(eq(projects.id, open.projectId));
  expect(await warehouseToday(db)).toMatchObject([{ itemId: line!.id, due: null }]);
  await db.update(jobs).set({ status: 'On Hold' }).where(eq(jobs.id, open.jobId));
  expect(await warehouseToday(db)).toEqual([]);
});

it('uses configured stock-only routes and counts an exact name and barcode once per physical row', async () => {
  const p = await list('Study');
  const [line] = await db
    .insert(items)
    .values({
      projectId: p.projectId,
      itemName: 'Flush blank',
      modelPartSku: 'FB-X1',
      vendor: 'Shop parts',
      qtyRequired: 2,
    })
    .returning();
  await stock('Flush blank', 1, 'FB-X1');
  expect(await warehouseToday(db)).toEqual([]);
  await db.execute(sql`insert into core.business_rules(key,value) values
    ('vendorRouting','{"routes":[{"items":"Shop parts","steps":["Inventory only"],"note":""}]}'::jsonb)`);
  expect(await warehouseToday(db)).toEqual([]);
  await db.update(items).set({ lastUpdatedStatus1: 'Inventory' }).where(eq(items.id, line!.id));
  expect(await warehouseToday(db)).toMatchObject([
    { itemId: line!.id, stockCheck: { status: 'partial', needed: 2, available: 1 } },
  ]);
});

it('counts an explicitly promised unit only once across projects and filtered views', async () => {
  const first = await list('Cinema');
  const other = await list('Music room');
  const ordinary = { itemName: 'Round ceiling speaker', qtyRequired: 1, lastUpdatedStatus1: 'Inventory' };
  const [later, earlier, elsewhere] = await db
    .insert(items)
    .values([
      { ...ordinary, id: '2', projectId: first.projectId, group: 'B', location: 'Loft' },
      { ...ordinary, id: '1', projectId: first.projectId, group: 'A', location: 'Study' },
      { ...ordinary, id: '3', projectId: other.projectId, location: 'Loft' },
    ])
    .returning();
  const inventoryId = await stock(ordinary.itemName, 1, 'SP-11');
  const read = await caller(['inventory:read', 'projects:read']);
  const tasks = (await read('inventory_staging').expect(200)).body.result.tasks;
  expect(tasks).toHaveLength(1);
  expect(tasks).toContainEqual(expect.objectContaining({ itemId: earlier!.id, action: 'Reserve 1 from stock' }));
  const otherDetail: WarehouseBoard = (await read('inventory_staging', { projectId: other.projectId }).expect(200)).body.result;
  expect(otherDetail.items).toMatchObject([{
    itemId: elsewhere!.id, inventorySource: true, stock: [{ id: inventoryId, available: 0 }],
  }]);
  const details: WarehouseBoard = (await read('inventory_staging', { projectId: first.projectId }).expect(200))
    .body.result;
  expect(details.items.find((i) => i.itemId === earlier!.id)).toMatchObject({
    inventoryOnly: false,
    stockCheck: { status: 'available', needed: 1, available: 1 },
    stock: [{ id: inventoryId, available: 1 }],
  });
  const second = details.items.find((i) => i.itemId === later!.id)!;
  expect(second.stockCheck).toBeUndefined();
  expect(second.stock[0]!.available).toBe(0);
  expect(second.inventorySource).toBe(true);
  expect(await db.select().from(custody)).toHaveLength(0);
  expect((await db.select().from(inventory))[0]!.quantity).toBe(1);

  await db.update(items).set({ brand: 'Elite Core' }).where(eq(items.id, later!.id));
  expect((await warehouseToday(db)).find((t) => t.itemId === later!.id)?.stockCheck).toEqual({
    status: 'unavailable',
    needed: 1,
    available: 0,
  });
});

it('prioritizes earlier installations and withholds competing stock on filtered purchasing reads', async () => {
  const later = await list('A Studio');
  const soon = await list('Z Office');
  await db.update(projects).set({ projectDate: '2032-09-24' }).where(eq(projects.id, soon.projectId));
  const speaker = { itemName: 'Speaker', qtyRequired: 1 };
  const [second, first] = await db.insert(items).values([
    { ...speaker, projectId: later.projectId }, { ...speaker, projectId: soon.projectId },
  ]).returning();
  await stock('Speaker', 1);
  expect(await warehouseToday(db)).toEqual([]);
  const admin = await loggedIn((await createUser({ role: 'admin', email: 'buyer@example.test' })).email);
  const check = async (projectId: string) =>
    (await admin.get('/api/purchasing/to-order/' + projectId).expect(200)).body.fromInventory;
  expect(await check(soon.projectId)).toMatchObject([{ freeStock: 1 }]);
  expect(await check(later.projectId)).toEqual([]);
  expect(await db.select().from(purchaseRequests)).toHaveLength(0);
  await db.update(items).set({ installed: 'Yes' }).where(eq(items.id, first!.id));
  expect(await warehouseToday(db)).toEqual([]);
  await db.update(items).set({ lastUpdatedStatus1: 'Inventory' }).where(eq(items.id, second!.id));
  expect(await warehouseToday(db)).toMatchObject([{ itemId: second!.id, action: 'Reserve 1 from stock' }]);
});

it('never suggests a reservation for a matching unmarked line despite extra stock', async () => {
  const p = await list('Study');
  const line = { projectId: p.projectId, itemName: 'Round ceiling speaker', qtyRequired: 1 };
  const [marked] = await db.insert(items).values([
    { ...line, group: 'A', lastUpdatedStatus1: 'Inventory' },
    { ...line, group: 'B' },
  ]).returning();
  await stock(line.itemName, 2, 'SP-11');
  expect(await warehouseToday(db)).toMatchObject([{ itemId: marked!.id, action: 'Reserve 1 from stock' }]);
});
