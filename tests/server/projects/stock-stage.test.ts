import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { folders, items as shelf, locations, auditLogs, projectInventoryDeductions as ledger,
  projectItemInventoryLinks as links } from '@shared/schema/inventory';
import { featureSettings, items, projects, inventoryDeductionOutbox } from '@shared/schema/projects';
import { promisedStock } from '../../../server/inventory/availability';
import { updateItemWithDeduction } from '../../../server/projects/inventory-deduction';
import { inventoryFulfillment } from '../../../server/projects/inventory-fulfillment';
import { createUser, db, loggedIn, resetDb } from '../helpers';

const amp = { name: 'Sonos Amp', category: 'equipment' as const, folderId: 'amps', quantity: 5 };
const stage = { inBinReady: 'Yes' };
const undo = { inBinReady: 'No' };
const change = (data: Partial<typeof items.$inferInsert>, id = 'line') => updateItemWithDeduction(db, id, data);
async function add(data: Partial<typeof items.$inferInsert> = {}) {
  const [line] = await db.insert(items).values({ projectId: 'job', id: 'line', itemName: amp.name,
    lastUpdatedStatus1: 'Inventory', qtyRequired: 2, ...data }).returning();
  return line!;
}

async function counts() {
  const [row] = await db.select().from(shelf).where(eq(shelf.id, 'amp'));
  const onHand = row!.quantity!;
  const reserved = (await promisedStock(db)).get('amp')?.promisedQuantity ?? 0;
  return { onHand, reserved, available: onHand - reserved };
}

beforeEach(async () => {
  await resetDb();
  await db.insert(featureSettings).values([{ id: 'inventory_app' }, { id: 'inventory_webhook' }]);
  await db.insert(projects).values([{ id: 'job', name: 'Theater' }, { id: 'other', name: 'Lobby' }]);
  await db.insert(locations).values({ id: 'wh', name: 'Warehouse' });
  await db.insert(folders).values({ id: 'amps', name: 'Amps', locationId: 'wh' });
  await db.insert(shelf).values({ ...amp, id: 'amp' });
});

it('requires the Projects source choice even with a link, matching name, locker count or staged supplier item', async () => {
  const item = await add({ lastUpdatedStatus1: 'Ordered', qtyFromLocker: 2, pickupLocation1: 'Locker' });
  await db.insert(links).values({ projectItemId: item.id, inventoryItemId: 'amp', setBy: 'tester' });
  await add({ id: 'customer', whoSuppliesItem: 'Client' });
  await add({ id: 'return', group: 'RETURNS' });
  expect(await counts()).toEqual({ onHand: 5, reserved: 0, available: 5 });
  await change(stage);
  await expect(change({ lastUpdatedStatus1: 'Inventory' })).rejects.toMatchObject({ code: 'stage_stock_review' });
  await change(undo);
  await change({ lastUpdatedStatus1: 'Inventory' });
  expect(await counts()).toEqual({ onHand: 5, reserved: 2, available: 3 });
  await change({ lastUpdatedStatus1: 'Van' });
  expect(await counts()).toEqual({ onHand: 5, reserved: 0, available: 5 });
  expect(await db.select().from(ledger)).toHaveLength(0);
});

it('serializes duplicate requests, undo, a genuine re-stage and field handoff without an extra debit', async () => {
  const item = await add();
  expect((await inventoryFulfillment(db, [item])).has(item.id)).toBe(false);
  await Promise.all([change(stage), change(stage)]);
  expect(await counts()).toEqual({ onHand: 3, reserved: 0, available: 3 });
  expect((await inventoryFulfillment(db, [item])).has(item.id)).toBe(true);
  await expect(change({ qtyRequired: 4 })).rejects.toMatchObject({ code: 'stage_stock_review' });
  await db.update(shelf).set({ quantity: 4 }).where(eq(shelf.id, 'amp'));
  await Promise.all([change(undo), change(undo)]);
  expect(await counts()).toEqual({ onHand: 6, reserved: 2, available: 4 });
  await change(stage);
  await change({ inBinReady: 'Taken' });
  await change({ lastUpdatedStatus1: 'Onsite' });
  await change({ installed: 'Yes' });
  expect(await counts()).toEqual({ onHand: 4, reserved: 0, available: 4 });
  const records = await db.select().from(ledger).orderBy(ledger.deductCycle);
  expect(records).toMatchObject([{ requestedQty: 2, restoredQty: 2 }, { deductCycle: 2, restoredAt: null }]);
  expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'project_deduction'))).toHaveLength(2);
  expect(await db.select().from(auditLogs).where(eq(auditLogs.action, 'project_deduction_restore'))).toHaveLength(1);
  expect(await db.select().from(inventoryDeductionOutbox)).toHaveLength(0);
});

it('two jobs cannot consume the same last unit, and a rejected stage rolls back the project flag', async () => {
  await db.update(shelf).set({ quantity: 1 });
  await add({ qtyRequired: 1 });
  await add({ id: 'second', projectId: 'other', qtyRequired: 1 });
  const results = await Promise.allSettled([change(stage), change(stage, 'second')]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(await counts()).toEqual({ onHand: 0, reserved: 0, available: 0 });
  expect((await db.select().from(items)).map(i => i.inBinReady).sort()).toEqual(['No', 'Yes']);
  expect(await db.select().from(ledger)).toHaveLength(1);
});

it('verifies one shelf before any movement and uses the explicit requested count after matching', async () => {
  await add({ qtyFromLocker: 1 });
  await db.insert(shelf).values({ ...amp, id: 'similar' });
  await expect(change(stage)).rejects.toMatchObject({ code: 'stage_stock_review' });
  await db.insert(links).values({ projectItemId: 'line', inventoryItemId: 'amp', setBy: 'tester' });
  await db.update(featureSettings).set({ enabled: false }).where(eq(featureSettings.id, 'inventory_webhook'));
  await expect(change(stage)).rejects.toMatchObject({ code: 'stage_stock_review' });
  expect((await db.select().from(items))[0]!.inBinReady).toBe('No');
  await db.update(featureSettings).set({ enabled: true });
  await change(stage);
  expect(await counts()).toEqual({ onHand: 4, reserved: 0, available: 4 });
});

it('never charges an old stage or a legacy deduction on replay and clears source on copies', async () => {
  await add({ inBinReady: 'Yes' });
  await change(stage);
  await change({ comments: 'checked' });
  const pm = await loggedIn((await createUser({ email: 'manager@example.test', role: 'project_manager' })).email);
  const copy = await pm.post('/api/projects/items/line/duplicate').send({}).expect(201);
  expect(copy.body).toMatchObject({ lastUpdatedStatus1: 'Not Ordered', inBinReady: 'No' });
  await db.insert(ledger).values({ projectItemId: 'line', projectId: 'job', inventoryItemId: 'amp',
    result: 'applied', requestedQty: 2, fromStatus: 'Inventory', toStatus: 'Van' });
  await change(undo);
  await expect(change(stage)).rejects.toMatchObject({ code: 'stage_stock_review' });
  expect(await counts()).toEqual({ onHand: 5, reserved: 0, available: 5 });
  expect(await db.select().from(auditLogs)).toHaveLength(0);
});
