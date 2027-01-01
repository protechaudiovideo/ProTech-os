import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { folders, items as stock, locations, projectInventoryDeductions as deductions, projectDeductionFlags as flags } from '@shared/schema/inventory';
import { featureSettings, items, projects } from '@shared/schema/projects';
import type { ProjectStockLine } from '@shared/inventory/reservation-overview';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { botTokens } from '../projects/bot-tools';
import { tool } from './support';

const path = '/api/inventory/reservation-overview';
const line = {
  projectId: 'one', itemName: 'Speaker', modelPartSku: 'SP-2', location: 'Den', qtyRequired: 2,
  lastUpdatedStatus1: 'Inventory', pickupLocation1: 'Warehouse',
};
const record = {
  projectId: 'one', projectItemId: 'paid', inventoryItemId: 'stock', itemName: 'Speaker',
  fromStatus: 'Inventory', toStatus: 'Staged', result: 'applied' as const, requestedQty: 2, qtyBefore: 5, qtyAfter: 3,
};

beforeEach(async () => {
  await resetDb();
  await db.insert(featureSettings).values([{ id: 'inventory_app' }, { id: 'inventory_webhook' }]);
  await db.insert(projects).values([{ id: 'one', name: 'Oak' }, { id: 'two', name: 'Oak' }]);
  await db.insert(locations).values({ id: 'wh', name: 'Warehouse' });
  await db.insert(folders).values({ id: 'audio', locationId: 'wh', name: 'Audio' });
  await db.insert(stock).values({
    id: 'stock', folderId: 'audio', name: 'Speaker', barcode: 'SP-2', category: 'equipment', quantity: 3,
  });
});

async function reader() {
  const owner = await loggedIn((await createUser({ email: 'owner@example.test', role: 'admin' })).email);
  return async (projectId = 'one'): Promise<ProjectStockLine[]> =>
    (await owner.get(path).query({ projectId }).expect(200)).body.stockLines;
}

it('limits holds to explicit Inventory lines and applies other projects’ holds even in a filtered view', async () => {
  const get = await reader();
  const updatedAt = new Date('2026-12-22T02:40:33.512Z');
  await db.insert(items).values([
    { ...line, id: 'a', updatedAt, inBinReady: 'No' },
    { ...line, id: 'b', projectId: 'two' },
    { ...line, id: 'ordered', lastUpdatedStatus1: 'Ordered', qtyFromLocker: 2 },
    { ...line, id: 'client', whoSuppliesItem: 'Client' },
    { ...line, id: 'returns', group: 'RETURNS' },
    { ...line, id: 'received', lastUpdatedStatus1: 'Locker' },
  ]);
  expect(await get()).toMatchObject([{
    projectItemId: 'a', projectId: 'one', status: 'reserved', quantity: 2, inventoryItemId: 'stock',
    locationName: 'Warehouse', onHand: 3, available: 0, room: 'Den', sku: 'SP-2',
    inBinReady: 'No', pickupLocation1: 'Warehouse', updatedAt: updatedAt.toISOString(), canStage: true, canUndo: false,
  }]);
  expect(await get('two')).toMatchObject([{ projectItemId: 'b', status: 'review', canStage: false, reason: expect.stringContaining('enough') }]);
  await db.update(featureSettings).set({ enabled: false }).where(eq(featureSettings.id, 'inventory_webhook'));
  expect(await get()).toMatchObject([{ status: 'review', canStage: false, reason: expect.stringContaining('turned off') }]);
});

it('requires an active stage deduction for history, and permits undo only before handoff', async () => {
  const get = await reader();
  const stagedAt = new Date('2026-12-25T12:00:00.000Z');
  await db.insert(items).values([
    { ...line, id: 'paid', inBinReady: 'Yes', pickupLocation1: 'Locker' },
    { ...line, id: 'untouched', inBinReady: 'Yes' },
    { ...line, id: 'moved', inBinReady: 'Taken', lastUpdatedStatus1: 'Van' },
    { ...line, id: 'other', projectId: 'two', inBinReady: 'Yes' },
  ]);
  await db.insert(deductions).values([
    { ...record, createdAt: stagedAt },
    { ...record, projectItemId: 'moved', toStatus: 'Van' },
    { ...record, projectId: 'two', projectItemId: 'other' },
  ]);
  expect(await get()).toMatchObject([
    { projectItemId: 'untouched', status: 'review', canStage: false, canUndo: false },
    { projectItemId: 'paid', status: 'staged', stagedAt: stagedAt.toISOString(), quantity: 2, canStage: false, canUndo: true },
  ]);
  await db.update(items).set({ lastUpdatedStatus1: 'Van', inBinReady: 'Taken' }).where(eq(items.id, 'paid'));
  expect((await get()).find(r => r.projectItemId === 'paid')).toMatchObject({ status: 'staged', canUndo: false });
  await db.update(projects).set({ status: 'Archived' }).where(eq(projects.id, 'two'));
  expect(await get('two')).toMatchObject([{ projectItemId: 'other', status: 'staged', canUndo: false }]);
  await db.update(deductions).set({ restoredAt: new Date(), restoredQty: 2 }).where(eq(deductions.projectItemId, 'paid'));
  expect(await get()).toMatchObject([{ projectItemId: 'untouched', status: 'review' }]);
  expect(await db.select().from(stock)).toMatchObject([{ quantity: 3 }]);
});

it('paginates history for scoped readers and withholds Projects data and human-only actions from other callers', async () => {
  await db.insert(items).values([{ ...line, id: 'paid', inBinReady: 'Yes' }, { ...line, id: 'waiting' }]);
  await db.insert(deductions).values(record);
  const { mint } = await botTokens('Reviewer', 'admin');
  const inventoryOnly = await mint(['inventory:read']);
  const reader = await mint(['inventory:read', 'projects:read']);
  expect(await tool(inventoryOnly, 'reservation_overview', {})).toMatchObject({
    connected: false, stockLines: null, roomStock: null, pending: null,
  });
  expect(await tool(reader, 'reservation_overview', { limit: 1 })).toMatchObject({
    connected: true, stockLines: [{ status: 'reserved', canStage: false }], nextOffset: 1,
  });
  expect(await tool(reader, 'reservation_overview', { limit: 1, offset: 1 })).toMatchObject({
    connected: true, stockLines: [{ status: 'staged', canUndo: false }], nextOffset: null,
  });
});

it('uses the exact Inventory snapshot for staging, duplicate prevention and undo through Projects', async () => {
  const human = await loggedIn((await createUser({ email: 'stage@example.test', role: 'admin' })).email);
  await db.insert(items).values({ ...line, id: 'unit' });
  const read = async () => (await human.get(path).expect(200)).body.stockLines[0] as ProjectStockLine;
  const update = ({ projectItemId, updatedAt, inBinReady, pickupLocation1 }: ProjectStockLine, stage: boolean) =>
    human.patch('/api/projects/items/' + projectItemId).send({
      inBinReady: stage ? 'Yes' : 'No', pickupLocation1: 'Locker',
      expectedStage: { updatedAt, inBinReady, pickupLocation1 },
    });
  const waiting = await read();
  expect(waiting).toMatchObject({ status: 'reserved', onHand: 3, available: 1, canStage: true });
  await update(waiting, true).expect(200);
  await update(waiting, true).expect(409);
  const staged = await read();
  expect(staged).toMatchObject({ status: 'staged', onHand: 1, canStage: false, canUndo: true });
  await update(staged, false).expect(200);
  await update(staged, false).expect(409);
  expect(await read()).toMatchObject({ status: 'reserved', onHand: 3, available: 1, canStage: true });
  expect(await db.select().from(deductions)).toMatchObject([{ requestedQty: 2, restoredQty: 2 }]);
});

it('withholds the stage button when a stock conflict is open or the locker count exceeds the request', async () => {
  const get = await reader();
  await db.insert(items).values([{ ...line, id: 'blocked' }, { ...line, id: 'excess', qtyFromLocker: 3 }]);
  await db.insert(flags).values({
    projectItemId: 'blocked', sourceEventId: 'prior-hold', fromStatus: 'Inventory', toStatus: 'Van', kind: 'reserved_conflict',
  });
  expect(await get()).toMatchObject([
    { projectItemId: 'blocked', status: 'review', canStage: false, reason: expect.stringContaining('conflict') },
    { projectItemId: 'excess', status: 'review', canStage: false, reason: expect.stringContaining('quantities') },
  ]);
});
