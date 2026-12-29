import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { dropdownOptions, itemActivityLog, items, projects } from '@shared/schema/projects';
import { isStageTarget } from '@shared/projects/equipment-status';
import { resetProjectsApp } from '../../../server/projects';
import { updateItemWithDeduction } from '../../../server/projects/inventory-deduction';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { botTokens, callTool, listTools } from './bot-tools';

beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
});

async function fixture() {
  const person = await createUser({ email: 'pm@example.test', role: 'project_manager' });
  const pm = await loggedIn(person.email);
  const [project] = await db.insert(projects).values({ name: 'Equipment' }).returning();
  const add = async (values: Partial<typeof items.$inferInsert> = {}) => {
    const [item] = await db.insert(items).values({
      projectId: project!.id, itemName: 'Shelf', lastUpdatedStatus1: 'Ordered',
      qtyRequired: 2, qtyOrdered: 1, pickupLocation2: 'Transit', ...values,
    }).returning();
    return item!;
  };
  const patch = (id: string, body: object) => pm.patch('/api/projects/items/' + id).send(body);
  return { pm, add, patch, projectId: project!.id };
}

function snapshot({ inBinReady, pickupLocation1, updatedAt }: Pick<typeof items.$inferSelect, 'inBinReady' | 'pickupLocation1' | 'updatedAt'>) {
  return { inBinReady, pickupLocation1, updatedAt: updatedAt instanceof Date ? updatedAt.toISOString() : updatedAt };
}

it('stages with Locker and logs both fields, preserving order, quantities and installation', async () => {
  const { pm, patch, add, projectId } = await fixture();
  const item = await add({ inBinReady: null });
  await db.insert(dropdownOptions).values({ type: 'pickup_location', value: 'Locker', isActive: false });
  // A fallback spelling for Pickup 1 must not unlock inactive secondary choices.
  await patch(item.id, { inBinReady: 'Yes', pickupLocation2: 'Locker' }).expect(400);
  const staged = (await patch(item.id, { inBinReady: 'Yes', expectedStage: snapshot(item) }).expect(200)).body;
  expect(staged).toMatchObject({
    inBinReady: 'Yes', pickupLocation1: 'Locker', pickupLocation2: 'Transit', lastUpdatedStatus1: 'Ordered',
    qtyOrdered: 1, qtyStaged: null, installed: 'No', qtyFromLocker: 0,
  });
  expect(staged).not.toHaveProperty('expectedStage');
  expect((await db.select().from(itemActivityLog)).map(row => row.fieldName).sort()).toEqual(['inBinReady', 'pickupLocation1']);
  const undo = await patch(item.id, { inBinReady: null, pickupLocation1: null, expectedStage: snapshot(staged) }).expect(200);
  expect(undo.body).toMatchObject({ inBinReady: null, pickupLocation1: null });
  const created = await pm.post('/api/projects/projects/' + projectId + '/items')
    .send({ inBinReady: 'Yes', itemName: 'Rack' }).expect(201);
  expect(created.body).toMatchObject({ pickupLocation1: 'Locker', inBinReady: 'Yes' });
});

it('checks the old location before replacing it and never reassigns pickup on an unrelated save', async () => {
  const { patch, add } = await fixture();
  await db.insert(dropdownOptions).values({ type: 'pickup_location', value: 'LOCKER', isActive: true });
  const item = await add({ pickupLocation1: 'Old loading dock' });
  for (const pickupLocation1 of [undefined, null, '', 'Old loading dock']) {
    const result = await patch(item.id, { inBinReady: 'Yes', pickupLocation1 }).expect(409);
    expect(result.body.code).toBe('stage_pickup_conflict');
  }
  const staged = (await patch(item.id, {
    inBinReady: 'Yes', pickupLocation1: 'Locker', expectedStage: snapshot(item),
  }).expect(200)).body;
  expect(staged.pickupLocation1).toBe('LOCKER');
  await patch(item.id, { inBinReady: 'No', pickupLocation1: 'Not allowed', expectedStage: snapshot(staged) }).expect(400);
  const restored = await patch(item.id, { inBinReady: 'No', pickupLocation1: item.pickupLocation1, expectedStage: snapshot(staged) }).expect(200);
  expect(restored.body.pickupLocation1).toBe('Old loading dock');
  const existing = await add({ inBinReady: 'Yes', pickupLocation1: 'On-site' });
  expect((await patch(existing.id, { inBinReady: 'Yes', comments: 'Kept' }).expect(200)).body.pickupLocation1).toBe('On-site');
});

it('rejects stale confirmation and undo, including concurrent attempts using the same version', async () => {
  const { patch, add } = await fixture();
  const item = await add();
  const body = { inBinReady: 'Yes', pickupLocation1: 'Locker', expectedStage: snapshot(item) };
  const results = await Promise.all([patch(item.id, body), patch(item.id, body)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  const saved = results.find(r => r.status === 200)!.body;
  await patch(item.id, { comments: 'Another technician' }).expect(200);
  const stale = await patch(item.id, { inBinReady: 'No', pickupLocation1: null, expectedStage: snapshot(saved) }).expect(409);
  expect(stale.body.code).toBe('stage_changed');
  await expect(updateItemWithDeduction(db, item.id, { inBinReady: 'No' }, snapshot(saved)))
    .rejects.toMatchObject({ code: 'stage_changed' });
  expect((await db.select().from(items).where(eq(items.id, item.id)))[0]).toMatchObject({
    inBinReady: 'Yes', pickupLocation1: 'Locker', comments: 'Another technician',
  });
});

it('skips ineligible delivery states and preserves Taken and partial-count semantics', async () => {
  const { patch, add } = await fixture();
  expect(isStageTarget({ inBinReady: 'No', lastUpdatedStatus1: 'Ordered' })).toBe(true);
  for (const excluded of [
    { inBinReady: 'Yes' }, { inBinReady: 'Taken' }, { installed: 'Yes' },
    { lastUpdatedStatus1: 'Van' }, { whoSuppliesItem: 'Client' },
  ]) expect(isStageTarget(excluded)).toBe(false);
  for (const lastUpdatedStatus1 of ['Returned', 'On-site', 'Onsite', 'Client Supplied', 'Couriered']) {
    const item = await add({ lastUpdatedStatus1 });
    expect((await patch(item.id, { inBinReady: 'Yes' }).expect(409)).body.code).toBe('stage_unavailable');
  }
  const item = await add();
  expect((await patch(item.id, { qtyStaged: 1 }).expect(200)).body.pickupLocation1).toBeNull();
  expect((await patch(item.id, { inBinReady: 'Taken' }).expect(200)).body).toMatchObject({
    inBinReady: 'Taken', lastUpdatedStatus1: 'Van', pickupLocation1: null,
  });
});

it('keeps staging human-only on MCP and lets agents verify the saved result', async () => {
  const { patch, add } = await fixture();
  const { mint } = await botTokens();
  const writer = await mint(['projects:read', 'projects:write']);
  const { id } = await add();
  expect((await listTools(writer)).find(t => t.name === 'projects_update_item')).toMatchObject({
    description: expect.stringContaining('Locker'),
    inputSchema: { properties: { body: { properties: { inBinReady: { description: expect.stringContaining('person') } } } } },
  });
  const blocked = await callTool(writer, 'update_item', { id, body: { inBinReady: 'Yes', pickupLocation1: 'Locker' } });
  expect(blocked.isError).toBe(true);
  expect(blocked.text).toContain('Only a person');
  expect((await callTool(writer, 'get_item', { id })).json.pickupLocation1).toBeNull();
  await patch(id, { inBinReady: 'Yes' }).expect(200);
  expect((await callTool(writer, 'get_item', { id })).json).toMatchObject({ inBinReady: 'Yes', pickupLocation1: 'Locker' });
});
