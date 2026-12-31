import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { items, projects } from '@shared/schema/projects';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { resetProjectsApp } from '../../server/projects';
import { verifiedEquipmentLabor } from '../../server/dtools/labor-records';
import { resolvePendingLabor } from '../../server/projects/transfer-labor';
import { createUser, db, loggedIn, resetDb } from './helpers';

const sourceId = randomUUID();
const number = 'P-1123';
const name = 'Test residence';
const repair = '/api/agent/tools/projects_transfer_labor';
const load = '/api/agent/tools/projects_import_initial_equipment';
const list = '/api/agent/tools/projects_list_project_items';
let admin: Awaited<ReturnType<typeof loggedIn>>;
let projectId: string;

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
  resetProjectsApp();
  const email = 'labor-transfer@example.test';
  await createUser({ email, role: 'admin' });
  admin = await loggedIn(email);
  const [project] = await db.insert(projects).values({ name }).returning();
  projectId = project.id;
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

// Same SKU and quantity, but different rooms and ownership. None of the
// spreadsheet lines has a source item ID. Its combined time is receipt-only.
const device = { itemName: 'Example speaker', brand: 'Example', modelPartSku: 'S-1', qtyRequired: 2, clientSupplied: false };
const lines = [
  { ...device, sourceRow: 2, location: 'Den' },
  { ...device, sourceRow: 3, location: 'Hall' },
  { ...device, sourceRow: 4, location: 'Den', clientSupplied: true },
  { ...device, sourceRow: 5, itemName: 'Bracket', modelPartSku: 'B-2', qtyRequired: 1, laborHours: 9, phase: 'Install' },
];
const body = { expectedProjectName: name, dtoolsProjectId: sourceId, dtoolsProjectNumber: number,
  sourceVersion: 'Q-501 v3', expectedRows: 4, expectedUnits: 7, lines };
const importArgs = () => ({ projectId, body, confirm: 'import_initial_equipment:' + projectId });
const saved = () => db.select().from(items).where(eq(items.projectId, projectId)).orderBy(items.id);
const allowance = { installHours: 1, programmingHours: 0.5 };
const planned = { installHours: 4.5, programmingHours: 1, totalHours: 5.5, missingItems: 1 };

async function archive(id = sourceId, withPrewire = false) {
  const [run] = (await db.execute<{ id: number }>(sql`
    insert into core.dt_sync_runs(actor,status) values ('transfer test','complete') returning id`)).rows;
  const base = { type: 'Product', brand: device.brand, partNumber: device.modelPartSku, quantity: 2 };
  const split = [{ laborTypeId: 1, time: 30 }, { laborTypeId: 2, time: 15 }];
  const raw = {
    id, number, locations: [{ id: 1, name: 'Den' }, { id: 2, name: 'Hall' }],
    laborTypes: [{ id: 1, name: 'Installation', totalTimeInSeconds: 16200 },
      { id: 2, name: 'Programming', totalTimeInSeconds: 3600 },
      ...(withPrewire ? [{ id: 3, name: 'Pre-wire (2 Techs)', totalTimeInSeconds: 75600 }] : [])],
    items: [
      { ...base, id: 32, locationId: 2, laborItems: [{ laborTypeId: 1, time: 60 },
        ...(withPrewire ? [{ laborTypeId: 3, time: 450 }] : [])] },
      { ...base, id: 31, locationId: 1, laborItems: split },
      { ...base, id: 33, locationId: 1, isClientSupplied: true, laborItems: [{ laborTypeId: 1, time: 15 }] },
      { ...base, id: 34, quantity: 1, partNumber: 'B-2',
        ...(withPrewire ? { laborItems: [{ laborTypeId: 3, time: 360 }] } : {}) },
      { id: 35, type: 'Product', name: 'Extra Parts & Materials', quantity: 2, laborItems: split },
    ],
  };
  await db.execute(sql`insert into core.dt_sync_records(run_id,kind,source_id,parent_id,sealed,summary_sealed,outcome)
    values (${run.id},'project',${id},'client',${seal(raw)},${seal({ number })},'updated')`);
  return run.id;
}

it('imports verified labor by room and supplier, with allowance once at project level and untimed equipment unknown', async () => {
  const runId = await archive();
  const result = (await admin.post(load).send(importArgs()).expect(200)).body.result;
  expect(result.labor).toMatchObject({ status: 'applied', runId, updated: 3, allowance, planned });
  const rows = await saved();
  expect(rows).toHaveLength(4);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ location: 'Den', whoSuppliesItem: null, installHoursPerUnit: 0.5, programmingHoursPerUnit: 0.25 }),
    expect.objectContaining({ location: 'Hall', installHoursPerUnit: 1, programmingHoursPerUnit: 0 }),
    expect.objectContaining({ location: 'Den', whoSuppliesItem: 'Client', installHoursPerUnit: 0.25, programmingHoursPerUnit: 0 }),
    expect.objectContaining({ itemName: 'Bracket', installHoursPerUnit: null, programmingHoursPerUnit: null }),
  ]));
  const page = (await admin.post(list).send({ projectId, limit: 1 }).expect(200)).body.result;
  expect(page).toMatchObject({ total: 4, projectLabor: { allowance, planned, installed: { totalHours: 0 } } });
  expect((await admin.post(load).send(importArgs()).expect(200)).body.result.alreadyImported).toBe(true);
  expect(await saved()).toEqual(rows);
});

it('resolves a pending import on refresh only for the exact source, leaving unrelated historical lists alone', async () => {
  const other = randomUUID();
  const wrongRun = await archive(other);
  const result = (await admin.post(load).send(importArgs()).expect(200)).body.result;
  expect(result.labor).toMatchObject({ status: 'unverified', updated: 0 });
  const [historical] = await db.insert(projects).values({ name: 'Older job', dtoolsProjectId: other }).returning();
  const [oldItem] = await db.insert(items).values({ projectId: historical.id, itemName: device.itemName,
    dtoolsItemId: '31', qtyRequired: 2 }).returning();
  await resolvePendingLabor(db, wrongRun);
  expect((await saved()).every(i => i.installHoursPerUnit == null)).toBe(true);
  expect(await db.select().from(items).where(eq(items.id, oldItem.id))).toEqual([oldItem]);
  const rightRun = await archive();
  await resolvePendingLabor(db, rightRun);
  const rows = await saved();
  expect(rows.filter(i => i.installHoursPerUnit != null)).toHaveLength(3);
  expect((await admin.post(list).send({ projectId }).expect(200)).body.result.projectLabor).toMatchObject({ planned, allowance });
  await resolvePendingLabor(db, rightRun);
  expect(await saved()).toEqual(rows);
});

it('requires admin and a pinned archive for repairs, previews without writing and preserves overrides and quantities', async () => {
  await admin.post(load).send(importArgs()).expect(200);
  const runId = await archive();
  const args = { projectId, sourceId, runId, mode: 'apply', confirm: 'transfer_labor:' + projectId };
  const hall = (await saved()).find(i => i.location === 'Hall')!;
  await db.update(items).set({ installHoursPerUnit: 0, programmingHoursPerUnit: 1.25, qtyOrdered: 1 }).where(eq(items.id, hall.id));
  const before = await saved();
  const email = 'manager-transfer@example.test';
  await createUser({ email, role: 'project_manager' });
  const manager = await loggedIn(email);
  await manager.post(repair).send(args).expect(403);
  await admin.post(repair).send({ ...args, runId: runId + 1 }).expect(409);
  await admin.post(repair).send({ ...args, sourceId: randomUUID() }).expect(409);
  const preview = (await admin.post(repair).send({ projectId, sourceId, runId, mode: 'preview' }).expect(200)).body.result;
  expect(preview).toMatchObject({ status: 'preview', updated: 2, allowance, planned: { totalHours: 6 } });
  expect(await saved()).toEqual(before);
  const applied = (await admin.post(repair).send(args).expect(200)).body.result;
  expect(applied).toMatchObject({ status: 'applied', updated: 2, planned: preview.planned });
  const after = await saved();
  expect(after.find(i => i.id === hall.id)).toEqual(before.find(i => i.id === hall.id));
  const quantities = (rows: typeof after) => rows.map(i => [i.id, i.qtyRequired, i.qtyOrdered, i.qtyInstalled, i.lastUpdatedStatus1]);
  expect(quantities(after)).toEqual(quantities(before));
  expect((await admin.post(repair).send(args).expect(200)).body.result.updated).toBe(0);
  expect(await saved()).toEqual(after);
  const nextRun = await archive();
  await admin.post(repair).send({ ...args, runId: nextRun }).expect(409);
  expect(await saved()).toEqual(after);
});

it('fills only verified missing prewire on mixed and dedicated lines, and never multiplies by crew size', async () => {
  await admin.post(load).send(importArgs()).expect(200);
  const runId = await archive(sourceId, true);
  const hall = (await saved()).find(i => i.location === 'Hall')!;
  await db.update(items).set({ installHoursPerUnit: 1, programmingHoursPerUnit: 0 }).where(eq(items.id, hall.id));
  const before = await saved();
  const target = { projectId, sourceId, runId };
  const preview = (await admin.post(repair).send({ ...target, mode: 'preview' }).expect(200)).body.result;
  expect(preview).toMatchObject({ updated: 4, planned: { installHours: 4.5, programmingHours: 1,
    prewireHours: 21, totalHours: 26.5, missingItems: 0 } });
  expect(await saved()).toEqual(before);
  const apply = { ...target, mode: 'apply', confirm: 'transfer_labor:' + projectId };
  expect((await admin.post(repair).send(apply).expect(200)).body.result.planned).toEqual(preview.planned);
  const after = await saved();
  expect(after.find(i => i.id === hall.id)).toMatchObject({
    installHoursPerUnit: 1, programmingHoursPerUnit: 0, prewireHoursPerUnit: 7.5 });
  expect(after.find(i => i.itemName === 'Bracket')).toMatchObject({
    installHoursPerUnit: 0, programmingHoursPerUnit: 0, prewireHoursPerUnit: 6 });
  expect(after.filter(i => i.location === 'Den').every(i => i.prewireHoursPerUnit == null)).toBe(true);
  expect((await admin.post(repair).send(apply).expect(200)).body.result.updated).toBe(0);
  expect(await saved()).toEqual(after);
});

it('requires explicit prewire component evidence and reconciles seconds against the complete header', () => {
  const cable = { type: 'Product', name: 'Wire', quantity: 3, laborItems: [{ laborTypeId: 3, time: 18000 }] };
  const standalone = { type: 'Labor', laborTypeId: 3, quantity: 1, unitLaborTime: 3600 };
  const from = (name: string, totalTimeInSeconds = 57600) => verifiedEquipmentLabor({
    items: [cable, standalone, { ...cable, isOptional: true }], laborTypes: [{ id: 3, name, totalTimeInSeconds }] });
  const rates = from('Prewire');
  expect(rates.size).toBe(1);
  expect(rates.get(cable)).toEqual({ installHoursPerUnit: 0, programmingHoursPerUnit: 0, prewireHoursPerUnit: 5 });
  expect(from('Other').size).toBe(0);
  expect(from('Prewire', 54000).size).toBe(0);
});
