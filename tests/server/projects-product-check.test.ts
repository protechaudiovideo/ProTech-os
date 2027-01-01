import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { productCheckHold } from '@shared/product-checks';
import { projects as jobs } from '@shared/schema';
import { projectInventoryDeductions } from '@shared/schema/inventory';
import { productChecks } from '@shared/schema/product-checks';
import { featureSettings, inventoryDeductionOutbox, itemActivityLog, items, projects } from '@shared/schema/projects';
import { resetProjectsApp } from '../../server/projects';
import { updateItemWithDeduction } from '../../server/projects/inventory-deduction';
import { loadJob } from '../../server/purchasing/context';
import { loadMaterials } from '../../server/purchasing/fulfillment-data';
import { checkFields, latestProductChecks } from '../../server/purchasing/product-check-data';
import { createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, callTool, listTools } from './projects/bot-tools';

const checkPath = '/api/inventory/staging/check';
const proof = 'Finish card and carton label';
beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
});

async function fixture(values: Partial<typeof items.$inferInsert> = {}) {
  const manager = await createUser({ role: 'project_manager', email: 'pm@example.test' });
  const pm = await loggedIn(manager.email);
  await db.insert(featureSettings).values([
    { id: 'inventory_app', enabled: true }, { id: 'inventory_webhook', enabled: true },
  ]);
  const [job] = await db.insert(jobs).values({ name: 'Patio', dtoolsStage: 'Accepted' }).returning();
  const [list] = await db.insert(projects).values({ name: 'Patio', coreProjectId: job!.id }).returning();
  const projectId = list!.id;
  const [item] = await db.insert(items).values({
    projectId, itemName: 'Speaker', brand: 'Example', modelPartSku: 'SP-W', location: 'Porch',
    qtyRequired: 4, lastUpdatedStatus1: 'Inventory', ...values,
  }).returning();
  const id = item!.id;
  const patch = (body: object) => pm.patch('/api/projects/items/' + id).send(body);
  const state = async () => {
    const [material] = await loadMaterials(db, { itemIds: [id] });
    return checkFields((await loadJob(db, projectId))!, material!, (await latestProductChecks(db, [id])).get(id));
  };
  const flag = async () => {
    const eventId = randomUUID();
    await pm.post(checkPath).send({
      action: 'flag', projectId, itemId: id, eventId, version: (await state()).checkVersion,
      kind: 'finish', expected: 'White', observed: 'Black', proof, dueOn: '2031-04-12',
    }).expect(200);
    return eventId;
  };
  const checkId = await flag();
  const verify = async () => pm.post(checkPath).send({
    action: 'verify', projectId, itemId: id, eventId: randomUUID(), checkId,
    version: (await state()).checkVersion, confirmed: 'White', proof: 'Checked the matching label',
  });
  return { id, item, patch, state, flag, verify };
}

it('holds legacy progress, replacement and stock departures together without writing activity or a deduction', async () => {
  const { id, item, patch } = await fixture();
  for (const change of [
    { installed: 'Yes' }, { qtyInstalled: 1 }, { qtyStaged: 1 }, { inBinReady: 'Yes' },
    { inBinReady: 'Taken' }, { lastUpdatedStatus1: 'Van' }, { lastUpdatedStatus1: 'On-site' },
    { lastUpdatedStatus1: 'Staged' }, { lastUpdatedStatus2: 'Installed' },
    { qtyFromLocker: 1 }, { testedProvisioned: 'Yes' },
    { modelPartSku: 'SP-B' }, { brand: 'Other' }, { itemName: 'Different speaker' },
  ]) {
    const response = await patch({ ...change, comments: 'Should not save' });
    expect(response.status, JSON.stringify(change)).toBe(409);
    expect(response.body).toMatchObject({ message: productCheckHold, code: 'product_check' });
    expect(response.text).not.toContain(proof);
  }
  expect(await db.select().from(items).where(eq(items.id, id))).toEqual([item]);
  expect(await db.select().from(inventoryDeductionOutbox)).toEqual([]);
  expect(await db.select().from(projectInventoryDeductions)).toEqual([]);
  expect(await db.select().from(itemActivityLog)).toEqual([]);
});

it('returns an actionable hold over Projects MCP without relaxing the existing human-only checks', async () => {
  const { id } = await fixture();
  const { mint } = await botTokens();
  const writer = await mint(['projects:read', 'projects:write']);
  const edit = (body: object) => callTool(writer, 'update_item', { id, body });
  for (const change of [{ lastUpdatedStatus1: 'Van' }, { modelPartSku: 'SP-B' }, { qtyFromLocker: 1 }]) {
    const result = await edit({ ...change, qtyOrdered: 2 });
    expect(result.isError, result.text).toBe(true);
    expect(result.text).toContain(productCheckHold);
    expect(result.text).not.toContain(proof);
  }
  expect((await edit({ installed: 'Yes' })).text).toContain('Only a person');
  expect((await edit({ comments: 'Review with PM' })).json).toMatchObject({ qtyOrdered: 0, comments: 'Review with PM' });
  expect((await listTools(writer)).find(t => t.name === 'projects_update_item')).toMatchObject({
    description: expect.stringContaining('Receiving and staging'),
  });
  expect(await db.select().from(inventoryDeductionOutbox)).toEqual([]);
});

it('keeps receipts and corrections factual and continues holding the line if its room changes', async () => {
  const { id, patch, state, verify } = await fixture({ lastUpdatedStatus1: 'Ordered' });
  await patch({ qtyOrdered: 2, lastUpdatedStatus1: 'In Transit' }).expect(200);
  const receipt = await patch({ lastUpdatedStatus1: 'NextFab', serialMacIp: 'S-42', comments: 'Box sealed' }).expect(200);
  expect(receipt.body).toMatchObject({ qtyOrdered: 2, lastUpdatedStatus1: 'Staples', serialMacIp: 'S-42' });
  await patch({ lastUpdatedStatus1: 'Onsite' }).expect(200);
  await patch({ lastUpdatedStatus1: 'Returned', installed: 'No', testedProvisioned: 'No' }).expect(200);
  await patch({ lastUpdatedStatus1: 'Inventory', location: 'Patio', itemName: 'Speaker', modelPartSku: 'SP-W' }).expect(200);
  expect((await state()).productCheck).toMatchObject({ scopeChanged: true, proof: null, resolution: null });
  expect((await verify()).status).toBe(409);
  await patch({ installed: 'Yes', comments: 'New location' }).expect(409);
  expect((await db.select().from(items).where(eq(items.id, id)))[0]).toMatchObject({
    location: 'Patio', installed: 'No', comments: 'Box sealed',
  });
  expect(await db.select().from(inventoryDeductionOutbox)).toEqual([]);
});

it('allows decreases but blocks a partial count reverting to an all-units checkmark', async () => {
  const { patch } = await fixture({
    inBinReady: 'Yes', installed: 'Yes', qtyFromLocker: 3, testedProvisioned: 'Yes',
  });
  await patch({ qtyRequired: 5 }).expect(409);
  await patch({ qtyStaged: 2, qtyInstalled: 1, qtyFromLocker: 2, testedProvisioned: 'No' }).expect(200);
  await patch({ qtyStaged: null }).expect(409);
  await patch({ qtyInstalled: null }).expect(409);
  await patch({ qtyFromLocker: 1, qtyInstalled: 2 }).expect(409);
  const corrected = await patch({ installed: 'No', inBinReady: 'No', qtyStaged: null, qtyInstalled: null }).expect(200);
  expect(corrected.body).toMatchObject({ qtyFromLocker: 2, qtyInstalled: null, qtyStaged: null });
  expect(await db.select().from(inventoryDeductionOutbox)).toEqual([]);
});

it('isolates matching items, then permits a verified departure without deducting stock or sending a return', async () => {
  const { id, item, patch, flag, verify } = await fixture();
  const [other] = await db.insert(items).values({
    projectId: item!.projectId, itemName: 'Speaker', modelPartSku: 'SP-W', qtyRequired: 1,
  }).returning();
  expect(await updateItemWithDeduction(db, other!.id, { qtyStaged: 1 })).toMatchObject({ qtyStaged: 1 });
  await patch({ lastUpdatedStatus1: 'Van' }).expect(409);
  expect((await verify()).status).toBe(200);
  await patch({ lastUpdatedStatus1: 'Van' }).expect(200);
  expect(await db.select().from(inventoryDeductionOutbox)).toEqual([]);
  expect(await db.select().from(projectInventoryDeductions)).toEqual([]);
  expect(await db.select().from(productChecks)).toMatchObject([{ itemId: id, proof, resolution: 'verify' }]);
  await flag();
  await patch({ lastUpdatedStatus1: 'Inventory', inBinReady: 'No' }).expect(200);
  await patch({ lastUpdatedStatus1: 'Van' }).expect(409);
  expect(await db.select().from(inventoryDeductionOutbox)).toEqual([]);
  expect(await db.select().from(projectInventoryDeductions)).toEqual([]);
});

it('does not require migration 0108 for an older Projects database or cache its absence', async () => {
  const { id, patch } = await fixture();
  // Hide the relation only inside this transaction. Rolling it back restores the exact fixture.
  const rollback = new Error('Roll back the older schema fixture');
  await expect(db.transaction(async tx => {
    await tx.execute(sql`alter table purchasing.product_checks rename to later_checks`);
    expect(await updateItemWithDeduction(tx, id, { installed: 'Yes' })).toMatchObject({ installed: 'Yes' });
    throw rollback;
  })).rejects.toBe(rollback);
  await patch({ installed: 'Yes' }).expect(409);
});
