import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { projects as jobs } from '@shared/schema';
import { folders, locations, items as shelf, projectInventoryDeductions, projectItemInventoryLinks } from '@shared/schema/inventory';
import { requirements } from '@shared/schema/fulfillment';
import { projects, items, projectDocuments, projectAccounts, packageItemLinks, featureSettings, dropdownOptions,
  inventoryDeductionOutbox, PACKAGE_SYNC_SETTING_ID, PACKAGE_SYNC_SETTING_KEY } from '@shared/schema/projects';
import { getStorage } from '../../../server/platform/files';
import { resetEnvCache } from '../../../server/env';
import { resetProjectsApp } from '../../../server/projects';
import { updateItemWithDeduction } from '../../../server/projects/inventory-deduction';
import { deliverInventoryDeduction } from '../../../server/projects/inventory-deduction-worker';
import { syncProjectPackages, sweepProjectPackages } from '../../../server/projects/package-sync';
import { linkProjectItem, retryProjectDeduction } from '../../../server/inventory/integrations/project-deductions';
import { internalProjectsKey } from '../../../server/inventory/projects-key';
import { promisedStock } from '../../../server/inventory/availability';
import { loadJob } from '../../../server/purchasing/context';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { receiver } from '../inventory/support';
import { botTokens, callTool } from './bot-tools';

beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
});
afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

async function records() {
  const admin = await loggedIn((await createUser({ email: 'planner@example.test', role: 'admin' })).email);
  const [job] = await db.insert(jobs).values({ name: 'Media room' }).returning();
  const [primary] = await db.insert(projects).values({ name: 'Plan', coreProjectId: job.id }).returning();
  const [field] = await db.insert(projects).values({ name: 'Field list', status: 'Complete' }).returning();
  const [item] = await db.insert(items).values({ projectId: field.id, itemName: 'Amp', qtyRequired: 2,
    lastUpdatedStatus1: 'Inventory' }).returning();
  const freeze = () => db.update(projects).set({ historyOfId: primary.id, historyJobId: job.id }).where(eq(projects.id, field.id));
  return { admin, primary, field, item, freeze };
}

it('keeps both project documents and accounts intact, even when deleting the primary list', async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  const { admin, primary, field, item, freeze } = await records();
  const files = await db.insert(projectDocuments).values([primary, field].map(p => ({
    projectId: p.id, fileName: 'site.txt', storageKey: 'project-documents/' + p.id + '/site.txt',
    category: 'Other', mimeType: 'text/plain', fileSize: 4,
  }))).returning();
  const base = '/api/projects/projects/';
  const details = { service: 'Video service', username: 'example@example.test' };
  await admin.post(base + primary.id + '/accounts').send(details).expect(201);
  const account = (await admin.post(base + field.id + '/accounts').send(details).expect(201)).body;
  const store = getStorage();
  for (const doc of files) await store.put('projects/' + doc.storageKey, Buffer.from('site'), doc.mimeType);
  try {
    await freeze();
    await admin.get(base + field.id).expect(200);
    expect((await admin.get(base + field.id + '/items').expect(200)).body).toMatchObject([{ id: item.id }]);
    for (const p of [primary, field]) await admin.delete(base + p.id).expect(409);
    await admin.delete('/api/projects/project-documents/' + files[1].id).expect(409);
    await admin.delete(base + field.id + '/accounts/' + account.id).send({ version: account.version }).expect(409);
    expect((await admin.get(base + field.id + '/accounts').expect(200)).body.accounts).toMatchObject([details]);
    for (const doc of files) expect((await store.get('projects/' + doc.storageKey))?.toString()).toBe('site');
    expect(await db.select().from(projectAccounts)).toHaveLength(2);
    expect(await db.select().from(projectDocuments)).toHaveLength(2);
    await admin.patch(base + primary.id).send({ notes: 'Still editable' }).expect(200);
  } finally {
    for (const doc of files) await store.delete('projects/' + doc.storageKey);
  }
});

it('rejects field list and equipment changes through the app, MCP and direct item updates', async () => {
  const { admin, field, item, freeze } = await records();
  await freeze();
  const project = '/api/projects/projects/' + field.id;
  const line = '/api/projects/items/' + item.id;
  await admin.patch(project).send({ status: 'Active' }).expect(409);
  await admin.post(project + '/duplicate').send({}).expect(409);
  await admin.post(project + '/items').send({ itemName: 'New item' }).expect(409);
  await admin.patch(line).send({ lastUpdatedStatus1: 'Van' }).expect(409);
  await admin.post(line + '/duplicate').send({}).expect(409);
  await admin.delete(line).expect(409);
  const token = await (await botTokens()).mint(['projects:write']);
  expect((await callTool(token, 'duplicate_project', { id: field.id, body: { newName: 'New list' } })).text).toContain('409');
  expect((await callTool(token, 'create_item', { projectId: field.id, body: { itemName: 'New item' } })).text).toContain('409');
  await expect(updateItemWithDeduction(db, item.id, { lastUpdatedStatus1: 'Van' })).rejects.toMatchObject({ status: 409 });
  await expect(db.execute(sql`update projects.items set qty_required=4 where id=${item.id}`)).rejects.toThrow();
  expect(await db.select().from(items)).toMatchObject([{ id: item.id, qtyRequired: 2, lastUpdatedStatus1: 'Inventory' }]);
  expect(await db.select().from(projects)).toHaveLength(2);
  expect(await db.select().from(inventoryDeductionOutbox)).toHaveLength(0);
});

it('will not deliver, restore, retry, link or match a preserved line', async () => {
  const { admin, field, primary, item, freeze } = await records();
  await db.insert(featureSettings).values(['package_tracker_app', 'inventory_webhook', 'inventory_app'].map(id => ({ id, enabled: true })));
  await db.insert(dropdownOptions).values({ id: PACKAGE_SYNC_SETTING_ID, type: 'app_setting', value: PACKAGE_SYNC_SETTING_KEY, isActive: true });
  await db.insert(inventoryDeductionOutbox).values({ projectId: field.id, projectItemId: item.id, fromStatus: 'Inventory',
    toStatus: 'Van', payload: {}, nextAttemptAt: new Date(0) });
  await freeze();
  const tracker = vi.fn(async (_name: string) => []);
  expect(await syncProjectPackages(field.id, 'manual', db, tracker)).toMatchObject({ disabled: true, synced: 0 });
  expect(tracker).not.toHaveBeenCalled();
  await sweepProjectPackages(db, tracker);
  expect(tracker.mock.calls.map(([name]) => name)).toEqual([primary.name]);
  for (const action of ['link', 'unlink']) await admin.post('/api/projects/internal/package-item-links/' + action)
    .send({ projectItemId: item.id, packageId: 'box' }).expect(409);
  expect(await db.select().from(packageItemLinks)).toHaveLength(0);
  expect(await deliverInventoryDeduction({ database: db, baseUrl: 'http://127.0.0.1:9', apiKey: 'local' })).toBe(false);
  expect(await db.select().from(inventoryDeductionOutbox)).toMatchObject([{ attempts: 0, result: null }]);
  await expect(linkProjectItem(item.id, 'target', 'Test', randomUUID())).rejects.toThrow('field history');
  await expect(retryProjectDeduction(item.id)).rejects.toThrow('field history');
  vi.stubEnv('PROJECTS_API_KEY', internalProjectsKey());
  for (const ids of [{ itemId: item.id }, { projectId: field.id }, {}]) {
    const result = await receiver('/api/integrations/projects/webhook', { ...ids, projectName: field.name,
      itemName: item.itemName, status: 'Locker', quantity: 1 });
    expect(result.status).toBe(409);
  }
  for (const eventKind of ['deduct', 'revert']) {
    const result = await receiver('/api/integrations/projects/deduct', { projectItemId: item.id, projectId: primary.id,
      eventId: randomUUID(), eventKind, quantity: 1, fromStatus: 'Inventory', toStatus: 'Van' });
    expect(result.status).toBe(409);
  }
  expect(await db.select().from(projectInventoryDeductions)).toHaveLength(0);
  expect(await db.select().from(projectItemInventoryLinks)).toHaveLength(0);
});

it('keeps field copies out of reservation and staging work while preserving the original ledger', async () => {
  const { admin, primary, field, item, freeze } = await records();
  await db.insert(featureSettings).values([{ id: 'inventory_app' }, { id: 'inventory_webhook' }]);
  await db.insert(locations).values({ id: 'wh', name: 'Warehouse' });
  await db.insert(folders).values({ id: 'amps', locationId: 'wh', name: 'Amps' });
  await db.insert(shelf).values({ id: 'stock', folderId: 'amps', name: 'Amp', quantity: 4, category: 'equipment' });
  const [active, staged] = await db.insert(items).values([primary, field].map((p, index) => ({
    projectId: p.id, itemName: 'Amp', qtyRequired: 1, lastUpdatedStatus1: 'Inventory', inBinReady: index ? 'Yes' : 'No',
  }))).returning();
  const [entry] = await db.insert(projectInventoryDeductions).values({
    projectId: field.id, projectItemId: staged.id, inventoryItemId: 'stock', requestedQty: 1,
    result: 'applied', fromStatus: 'Inventory', toStatus: 'Staged',
  }).returning();
  const [room] = await db.insert(requirements).values({
    projectId: field.id, itemId: item.id, room: 'Den', phase: 'install', quantity: 1, basis: 'original',
  }).returning();
  const overview = '/api/inventory/reservation-overview';
  const warehouse = '/api/inventory/staging';
  expect(await loadJob(db, field.id)).toMatchObject({ open: false });
  expect((await admin.get(overview).query({ projectId: field.id }).expect(200)).body.stockLines)
    .toMatchObject([{ projectItemId: staged.id, canUndo: false }]);
  await freeze();
  expect(await loadJob(db, field.id)).toBeNull();
  expect((await admin.get(overview).query({ projectId: field.id }).expect(200)).body)
    .toMatchObject({ connected: true, stockLines: [], pending: [] });
  expect((await admin.get(overview).expect(200)).body.stockLines)
    .toMatchObject([{ projectItemId: active.id, canStage: true }]);
  expect((await promisedStock(db)).get('stock')?.promisedQuantity).toBe(1);
  await admin.get(warehouse).query({ projectId: field.id }).expect(404);
  await admin.post(warehouse).send({ eventId: randomUUID(), change: {
    action: 'archive', requirementId: room.id, revision: room.revision, proof: 'Closed-job correction',
  } }).expect(409);
  await admin.patch('/api/projects/items/' + item.id).send({ inBinReady: 'Yes' }).expect(409);
  await admin.patch('/api/projects/items/' + staged.id).send({ inBinReady: 'No' }).expect(409);
  await expect(updateItemWithDeduction(db, staged.id, { inBinReady: 'No' })).rejects.toMatchObject({ code: 'field_history' });
  // A deleted line can have only a legacy movement, with no surviving item
  // from which to recover its real project ID.
  const [legacy] = await db.insert(projectInventoryDeductions).values({
    projectId: field.id, projectItemId: 'deleted', inventoryItemId: 'stock', requestedQty: 1,
    result: 'applied', fromStatus: 'Inventory', toStatus: 'Van', qtyBefore: 5, qtyAfter: 4,
  }).returning();
  vi.stubEnv('PROJECT_DEDUCTION_REVERT_MODE', 'restore');
  expect((await receiver('/api/integrations/projects/deduct', {
    projectItemId: 'deleted', eventId: randomUUID(), eventKind: 'revert', fromStatus: 'Van', toStatus: 'Inventory',
  })).status).toBe(409);
  expect(await db.select().from(requirements)).toEqual([room]);
  const ledger = await db.select().from(projectInventoryDeductions);
  expect(ledger).toHaveLength(2);
  expect(ledger).toEqual(expect.arrayContaining([entry, legacy]));
  expect(await db.select().from(shelf).where(eq(shelf.id, 'stock'))).toMatchObject([{ quantity: 4 }]);
});
