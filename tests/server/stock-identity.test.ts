import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { jobFlags, projects as jobs } from '@shared/schema';
import { custody } from '@shared/schema/fulfillment';
import { folders, items as inventory, locations, projectItemInventoryLinks } from '@shared/schema/inventory';
import { featureSettings, items, projects } from '@shared/schema/projects';
import { credited, hasStockConflict, matchedStock, matchesStock, roomRecords } from '../../server/purchasing/fulfillment-data';
import { createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); });
const label = 'Ceiling speaker';
const line = (model: string | null) => ({ item: label, model });

async function stock(barcode: string | null, name = label, quantity = 1, location = 'Warehouse') {
  const [place] = await db.insert(locations).values({ name: location }).returning();
  const [folder] = await db.insert(folders).values({ locationId: place!.id, name: 'Speakers' }).returning();
  const [row] = await db.insert(inventory).values({ name, barcode, category: 'equipment', folderId: folder!.id, quantity }).returning();
  return row!.id;
}

it('does not choose either model for a name-only requirement with conflicting stock codes', async () => {
  await stock('SP-11');
  await stock('SP-22');
  const rows = await matchedStock(db, [label]);
  expect(rows).toHaveLength(2);
  expect(hasStockConflict(line(null), rows)).toBe(true);
  expect(rows.filter(row => matchesStock(line(null), row))).toEqual([]);
  expect(hasStockConflict(line('SP-11'), rows)).toBe(false);
  expect(rows.filter(row => matchesStock(line('SP-11'), row)).map(r => r.barcode)).toEqual(['SP-11']);
  expect(hasStockConflict(line('SP-99'), rows)).toBe(false);
  expect(rows.filter(row => matchesStock(line('SP-99'), row))).toEqual([]);
});

it('rejects an uncoded name match when a coded row with that name contradicts the requested model', async () => {
  await stock(null);
  await stock('SP-22');
  const rows = await matchedStock(db, [label, 'SP-11']);
  expect(rows).toHaveLength(2);
  expect(hasStockConflict(line('SP-11'), rows)).toBe(true);
  expect(rows.filter(row => matchesStock(line('SP-11'), row))).toEqual([]);
});

it('finds the same conflicting labels alone and in a batch while keeping exact barcodes usable', async () => {
  await stock('  ');
  await stock('SP-22', '  CEILING   SPEAKER  ', 0);
  const exact = await stock('  sp-11 ', 'Other label');
  await stock('SP-33', 'Other label');
  for (const extra of [[], ['SP-22', 'Other label']]) {
    const rows = await matchedStock(db, [label, 'SP-11', ...extra]);
    expect(hasStockConflict(line('SP-11'), rows)).toBe(true);
    expect(rows.filter(row => matchesStock(line('SP-11'), row)).map(row => row.id)).toEqual([exact]);
  }
});

it('keeps a unique name, a model as the shelf name and one code across multiple locations', async () => {
  const local = await stock(null, 'Speaker mount');
  const model = await stock(null, 'WM-21');
  const a = await stock('SP-11');
  const b = await stock(' sp-11 ', label, 1, 'Second warehouse');
  await stock('SP-22', 'Other speaker');
  const rows = await matchedStock(db, [label, 'SP-11', 'Speaker mount', 'WM-21', 'Other speaker']);
  for (const m of [line(null), line('SP-11')]) {
    expect(hasStockConflict(m, rows)).toBe(false);
    expect(rows.filter(r => matchesStock(m, r)).map(r => r.id).sort()).toEqual([a, b].sort());
  }
  expect(rows.filter(r => matchesStock({ item: 'Speaker mount', model: 'WM-11' }, r)).map(r => r.id)).toEqual([local]);
  expect(rows.filter(r => matchesStock({ item: 'Bracket', model: 'WM-21' }, r)).map(r => r.id)).toEqual([model]);
});

async function projectLine(status: string) {
  const [job] = await db.insert(jobs).values({ name: 'Room audio', dtoolsStage: 'Accepted' }).returning();
  const [project] = await db.insert(projects).values({ name: 'Study', coreProjectId: job!.id }).returning();
  await db.insert(jobFlags).values({ projectId: project!.id, coreProjectId: job!.id, depositClearedAt: new Date() });
  const [item] = await db.insert(items).values({
    projectId: project!.id, location: 'Study', itemName: label, qtyRequired: 2, lastUpdatedStatus1: status,
  }).returning();
  return item!.id;
}

it('preserves the recorded legacy promise without using it to infer the missing model', async () => {
  const inventoryItemId = await stock('SP-11', label, 2);
  const projectItemId = await projectLine('Inventory');
  await db.insert(projectItemInventoryLinks).values({ projectItemId, inventoryItemId, setBy: 'Fixture' });
  await stock('SP-22');
  const rows = await matchedStock(db, [label]);
  const promised = rows.find(row => row.id === inventoryItemId)!;
  expect(credited(promised, projectItemId)).toBe(2);
  expect(promised.available).toBe(0);
  expect(hasStockConflict(line(null), rows)).toBe(true);
  expect(rows.filter(row => matchesStock(line(null), row))).toEqual([]);
});

it('blocks ambiguous reservations and pulls, but permits release and a return to the recorded source', async () => {
  const admin = await createUser({ role: 'admin', email: 'warehouse@example.test' });
  const staff = await loggedIn(admin.email);
  const record = async (change: object, expected = 200) => (await staff.post('/api/inventory/staging')
    .send({ eventId: randomUUID(), change }).expect(expected)).body;
  const itemId = await projectLine('Not Ordered');
  const original = await stock('SP-11', label, 2);
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
  await record({ action: 'plan', itemId, room: 'Study', phase: 'install', quantity: 2, benchRequired: false,
    leadDays: 10, shippingDays: 1, testDays: 0, stagingDays: 1, returnDays: 30, eta: null, courier: null });
  const reserve = async (inventoryId: string, expected = 200) => {
    const [room] = await roomRecords(db, [itemId]);
    return (await record({ action: 'reserve', requirementId: room!.id, revision: room!.revision, inventoryId, quantity: 1 }, expected)).custodyId;
  };
  const step = async (custodyId: string, action: string, fields: object = {}, expected = 200) => {
    const [lot] = await db.select().from(custody).where(eq(custody.id, custodyId));
    await record({ action, custodyId, revision: lot!.revision, proof: 'Checked shelf', ...fields }, expected);
  };
  const pulled = await reserve(original);
  await step(pulled, 'pull', { holder: 'Cart' });
  await step(pulled, 'inspect', { keepBox: true });
  const held = await reserve(original);
  const { projectId } = (await roomRecords(db, [itemId]))[0]!;
  const staging = async (input: object) => (await staff.post('/api/agent/tools/inventory_staging').send(input).expect(200)).body.result;
  expect((await staging({})).tasks).toMatchObject([{ action: 'Pull reserved stock' }]);
  const other = await stock('SP-22');
  expect((await staging({})).tasks).toMatchObject([{ itemId, action: expect.stringMatching(/check.*reserved/i) }]);
  const room = (await staging({ projectId })).items[0].rooms[0];
  expect(room.lots).toContainEqual(expect.objectContaining({ id: held, pullHold: expect.stringMatching(/exact part/i) }));
  expect(room.lots.find((l: { id: string }) => l.id === pulled).pullHold).toBeUndefined();
  await step(held, 'pull', { holder: 'Cart' }, 409);
  await step(held, 'release');
  await reserve(original, 409);
  await reserve(other, 409);
  await step(pulled, 'restock', { inventoryId: other }, 409);
  await step(pulled, 'restock', { inventoryId: original });
  const shelves = await db.select().from(inventory);
  expect(shelves.find(r => r.id === original)?.quantity).toBe(2);
  expect(shelves.find(r => r.id === other)?.quantity).toBe(1);
  expect((await db.select().from(custody)).map(row => row.state).sort()).toEqual(['released', 'restocked']);
});
