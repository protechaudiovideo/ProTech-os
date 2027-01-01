import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { purchaseOrderLines, purchaseOrders, purchaseRequests } from '@shared/schema';
import { custody, requirements } from '@shared/schema/fulfillment';
import { folders, items as inventory, locations } from '@shared/schema/inventory';
import { featureSettings, inventoryDeductionOutbox, itemActivityLog, items, projects } from '@shared/schema/projects';
import { resetProjectsApp } from '../../../server/projects';
import { loadMaterials, materialBasis } from '../../../server/purchasing/fulfillment-data';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { botTokens, callTool } from './bot-tools';

async function fixture() {
  await resetDb();
  resetProjectsApp();
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
  const pm = await loggedIn((await createUser({ role: 'project_manager', email: 'pm@example.test' })).email);
  const [project] = await db.insert(projects).values({ name: 'Media room' }).returning();
  const projectId = project!.id;
  const line = { projectId, itemName: 'Speaker', modelPartSku: 'SP-2', location: 'Den', qtyRequired: 2, qtyOrdered: 0 };
  const get = async (id: string) => (await pm.get('/api/projects/items/' + id).expect(200)).body;
  const list = async () => (await pm.get('/api/projects/projects/' + projectId + '/items').expect(200)).body;
  return { pm, projectId, line, get, list };
}

async function stock(quantity: number) {
  const [location] = await db.insert(locations).values({ name: 'Warehouse' }).returning();
  const [folder] = await db.insert(folders).values({ name: 'Audio', locationId: location!.id }).returning();
  const [row] = await db.insert(inventory).values({
    folderId: folder!.id, name: 'Speaker', barcode: 'SP-2', category: 'equipment', quantity,
  }).returning();
  return row!;
}

it('returns the same derived coverage from Projects and MCP without recording an order or physical progress', async () => {
  const { line, projectId, get, list } = await fixture();
  const full = { ...line, qtyFromLocker: 2 };
  const rows = await db.insert(items).values([
    { ...full, lastUpdatedStatus1: 'Not Ordered' },
    { ...full, lastUpdatedStatus1: 'Inventory', qtyFromLocker: 3 },
    { ...full, qtyFromLocker: 1 },
    { ...full, qtyRequired: 0 },
    { ...full, lastUpdatedStatus1: 'Client Supplied' },
    { ...full, lastUpdatedStatus1: 'Returned' },
    { ...full, qtyOrdered: 1 },
  ]).returning();
  const expected = rows.map(({ id, lastUpdatedStatus1, qtyOrdered }, index) =>
    expect.objectContaining({ id, lastUpdatedStatus1, qtyOrdered, fulfilledFromInventory: index === 0 }));
  const reader = await (await botTokens()).mint(['projects:read']);
  const id = rows[0]!.id;
  expect(await list()).toEqual(expect.arrayContaining(expected));
  expect(await get(id)).toEqual(expected[0]);
  expect((await callTool(reader, 'list_project_items', { projectId })).json.data).toEqual(expect.arrayContaining(expected));
  expect((await callTool(reader, 'get_item', { id })).json).toEqual(expected[0]);
  expect(await db.select().from(items)).toEqual(expect.arrayContaining(rows));
  expect(await db.select().from(itemActivityLog)).toHaveLength(0);
  expect(await db.select().from(inventoryDeductionOutbox)).toHaveLength(0);
});

it('rechecks fulfillment when the required or ordered count changes or Purchasing has a pending request', async () => {
  const { line, pm, projectId, get } = await fixture();
  const [row] = await db.insert(items).values({ ...line, qtyFromLocker: 2 }).returning();
  const id = row!.id;
  for (const [change, expected] of [
    [{ qtyOrdered: 1 }, false], [{ qtyOrdered: 0 }, true], [{ qtyRequired: 3 }, false], [{ qtyRequired: 2 }, true],
  ] as const) {
    await pm.patch('/api/projects/items/' + id).send(change).expect(200);
    expect(await get(id)).toMatchObject({ ...change, fulfilledFromInventory: expected });
  }
  await db.insert(purchaseRequests).values({
    projectId, projectItemId: id, itemName: line.itemName, quantity: 1, source: 'manual', status: 'open',
  });
  expect((await get(id)).fulfilledFromInventory).toBe(false);
  await db.update(purchaseRequests).set({ status: 'cancelled' }).where(eq(purchaseRequests.projectItemId, id));
  expect((await get(id)).fulfilledFromInventory).toBe(true);
});

it('keeps an Inventory selection pending until a real allocation covers the line', async () => {
  const { pm, projectId, line, get, list } = await fixture();
  const [row] = await db.insert(items).values({ ...line, lastUpdatedStatus1: 'Inventory' }).returning();
  const id = row!.id;
  const expected = { id, lastUpdatedStatus1: 'Inventory', qtyRequired: 2, qtyOrdered: 0, qtyFromLocker: 0,
    fulfilledFromInventory: false };
  expect(await get(id)).toMatchObject(expected);
  expect(await list()).toEqual([expect.objectContaining(expected)]);
  const reader = await (await botTokens()).mint(['projects:read']);
  expect((await callTool(reader, 'get_item', { id })).json).toMatchObject(expected);
  expect((await callTool(reader, 'list_project_items', { projectId })).json.data).toMatchObject([expected]);
  for (const [change, fulfilledFromInventory] of [
    [{ qtyRequired: 4 }, false], [{ qtyOrdered: 1 }, false], [{ qtyOrdered: 0 }, false],
    [{ lastUpdatedStatus1: 'Not Ordered' }, false], [{ lastUpdatedStatus1: 'Inventory' }, false],
    [{ qtyRequired: 0 }, false],
  ] as const) {
    await pm.patch('/api/projects/items/' + id).send(change).expect(200);
    expect(await get(id)).toMatchObject({ ...change, qtyFromLocker: 0, fulfilledFromInventory });
  }
  expect(await db.select().from(inventory)).toHaveLength(0);
  expect(await db.select().from(inventoryDeductionOutbox)).toHaveLength(0);
});

it('counts only current room reservations on the line, never unrelated shelf stock or released units', async () => {
  const { line, projectId, get } = await fixture();
  const [row] = await db.insert(items).values({ ...line, lastUpdatedStatus1: 'Inventory' }).returning();
  const itemId = row!.id;
  const shelf = await stock(2);
  expect((await get(itemId)).fulfilledFromInventory).toBe(false);
  const [material] = await loadMaterials(db, { itemIds: [itemId] });
  const [room] = await db.insert(requirements).values({
    projectId, itemId, room: line.location, phase: 'install', quantity: 2, basis: materialBasis(material!, null).fingerprint,
  }).returning();
  const [lot] = await db.insert(custody).values({
    requirementId: room!.id, inventoryId: shelf.id, quantity: 1, state: 'reserved',
  }).returning();
  expect((await get(itemId)).fulfilledFromInventory).toBe(false);
  await db.update(custody).set({ quantity: 2 }).where(eq(custody.id, lot!.id));
  expect((await get(itemId)).fulfilledFromInventory).toBe(true);
  await db.update(custody).set({ state: 'released' }).where(eq(custody.id, lot!.id));
  expect((await get(itemId)).fulfilledFromInventory).toBe(false);
});

it('honors From Locker and checks the linked order even if Projects still shows zero ordered', async () => {
  const { projectId, line, get } = await fixture();
  const [item] = await db.insert(items).values({ ...line, lastUpdatedStatus1: 'From Locker', qtyFromLocker: 2 }).returning();
  const id = item!.id;
  expect((await get(id)).fulfilledFromInventory).toBe(true);
  const [order] = await db.insert(purchaseOrders).values({
    projectId, vendor: 'Test', poName: 'Test', shipToLabel: 'Warehouse',
  }).returning();
  await db.insert(purchaseOrderLines).values({ orderId: order!.id, projectItemId: id, quantity: 1, itemName: line.itemName });
  for (const status of ['prepared', 'placed', 'cancelled'] as const) {
    await db.update(purchaseOrders).set({ status }).where(eq(purchaseOrders.id, order!.id));
    expect((await get(id)).fulfilledFromInventory).toBe(status === 'cancelled');
  }
});

it('checks the stock origin and part number before using a linked project folder quantity', async () => {
  const { line, get } = await fixture();
  const [item] = await db.insert(items).values({ ...line, lastUpdatedStatus1: 'Not Ordered' }).returning();
  const id = item!.id;
  const shelf = await stock(2);
  const [location] = await db.insert(locations).values({ name: 'Projects' }).returning();
  const [folder] = await db.insert(folders).values({ name: 'Media room', locationId: location!.id }).returning();
  await db.update(inventory).set({ sourceItemId: id, folderId: folder!.id }).where(eq(inventory.id, shelf.id));
  expect((await get(id)).fulfilledFromInventory).toBe(false);
  await db.update(inventory).set({ originFolderId: shelf.folderId }).where(eq(inventory.id, shelf.id));
  expect((await get(id)).fulfilledFromInventory).toBe(true);
  await db.update(inventory).set({ barcode: 'Other model' }).where(eq(inventory.id, shelf.id));
  expect((await get(id)).fulfilledFromInventory).toBe(false);
});
