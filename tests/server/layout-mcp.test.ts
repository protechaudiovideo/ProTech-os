import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, customers, projects } from '@shared/schema';
import { layoutPlanFiles, layoutPlans } from '@shared/schema/layout';
import { emptyDoc } from '@shared/layout/types';
import { WIRE_STANDARD } from '@shared/layout/wireLabels';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function fixture() {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const session = await loggedIn(admin.email);
  const token = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ name: 'Layout fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  const [customer] = await db.insert(customers).values({ displayName: 'Fixture customer' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Fixture theater', customerId: customer!.id }).returning();
  const doc = emptyDoc();
  const fileId = randomUUID();
  doc.floors.push({ id: 'f1', name: 'Main', fileId, pageIndex: 0, widthPt: 2600, heightPt: 1800, rotation: 0,
    legend: { x: 2000, y: 40, scale: 1, visible: true } });
  doc.devices.push(...['a', 'b'].map(id => ({ id, floorId: 'f1', type: 'tv', x: 10, y: 20, rot: 0, size: 1 })));
  const [plan] = await db.insert(layoutPlans).values({
    coreProjectId: job!.id, name: 'Fixture plan', doc, floorCount: 1, deviceCount: 2,
  }).returning();
  const planId = plan!.id;
  await db.insert(layoutPlanFiles).values({ planId, id: fileId, name: 'Base.pdf', storageKey: 'never-return-this', size: 123, status: 'ready' });
  return { planId, doc, jobId: job!.id, admin, token, pm, rw: await token(pm.id, 'layout:write'),
    ro: await token(pm.id, 'layout:read'), view: await token(tech.id, 'layout:write') };
}

const rpc = async (token: string, method: string, params = {}) => (await request(app).post('/mcp')
  .set('Authorization', 'Bearer ' + token).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
const call = (token: string, name: string, args: object) => request(app).post('/api/agent/tools/' + name)
  .set('Authorization', 'Bearer ' + token).send(args);
const names = async (t: string) => (await rpc(t, 'tools/list')).tools.map((tool: {name: string}) => tool.name);

it('discovers a plan, pages through devices, edits one field through MCP, verifies audit and rejects stale retries', async () => {
  const { planId, jobId, doc, pm, rw, ro, view } = await fixture();
  expect(await names(rw)).toEqual(expect.arrayContaining(['layout_find_jobs', 'layout_list_plans', 'layout_get_plan', 'layout_edit_item']));
  expect(await names(ro)).not.toContain('layout_edit_item');
  expect(await names(view)).not.toContain('layout_edit_item');
  expect((await call(ro, 'layout_find_jobs', { q: 'Fixture theater' }).expect(200)).body.result[0].id).toBe(jobId);
  expect((await call(ro, 'layout_list_plans', { coreProjectId: jobId }).expect(200)).body.result.items[0].id).toBe(planId);
  expect((await call(ro, 'layout_get_plan', { planId }).expect(200)).body.result.items[0].legendPlacement).toBe('manual');
  const devices = { planId, section: 'devices' };
  const first = (await call(ro, 'layout_get_plan', { ...devices, limit: 1 }).expect(200)).body.result;
  expect(first).toMatchObject({ version: 1, total: 2, nextOffset: 1, items: [{ id: 'a' }] });
  expect((await call(ro, 'layout_get_plan', { ...devices, offset: 1 }).expect(200)).body.result.items[0].id).toBe('b');
  expect((await call(ro, 'layout_get_plan', { planId, section: 'files' }).expect(200)).text).not.toContain('never-return-this');
  const args = { planId, itemId: 'b', expectedVersion: first.version, edit: { field: 'deviceLabel', value: 'Screen' } };
  await call(ro, 'layout_edit_item', args).expect(403);
  await call(view, 'layout_edit_item', args).expect(403);
  await call(rw, 'layout_edit_item', { ...args, edit: { ...args.edit, x: 456 } }).expect(400);
  await call(rw, 'layout_edit_item', { ...args, itemId: 'missing' }).expect(404);
  const result = await rpc(rw, 'tools/call', { name: 'layout_edit_item', arguments: args });
  expect(JSON.parse(result.content[0].text)).toMatchObject({ version: 2, changed: true });
  await call(rw, 'layout_edit_item', args).expect(409);
  const after = (await call(ro, 'layout_get_plan', { ...devices, itemId: 'b' }).expect(200)).body.result;
  expect(after).toMatchObject({ version: 2, items: [{ id: 'b', label: 'Screen' }] });
  doc.devices[1]!.label = 'Screen';
  const [row] = await db.select().from(layoutPlans).where(eq(layoutPlans.id, planId));
  expect(row!.doc).toEqual(doc);
  const log = await db.select().from(auditLog).where(eq(auditLog.module, 'layout'));
  expect(log.map(entry => entry.action).sort()).toEqual(['layout.item_updated', 'tool.layout_edit_item']);
  expect(log.find(entry => entry.action === 'layout.item_updated')).toMatchObject({
    actorKind: 'bot', actorUserId: pm.id, entityId: planId, before: { version: 1, value: null }, after: { version: 2, value: 'Screen' },
  });
  await db.update(layoutPlans).set({ deletedAt: new Date() }).where(eq(layoutPlans.id, planId));
  await call(ro, 'layout_get_plan', { planId }).expect(404);
  await call(rw, 'layout_edit_item', { ...args, expectedVersion: 2 }).expect(404);
});

it('adds planned devices in one checked save and verifies their IDs, geometry, permissions and audit', async () => {
  const { planId, jobId, doc, pm, rw, ro, view } = await fixture();
  const first = { floorId: 'f1', type: 'glass_break', x: 250, y: 300.5, label: 'Dining GB' };
  const second = { ...first, type: 'alarm_repeater', x: 500, label: 'Hall Rpt', rot: 90, size: 0.7, note: 'Confirm power' };
  const args = { planId, expectedCoreProjectId: jobId, expectedVersion: 1, devices: [{ ...first, area: 'Dining Room' }, { ...second, area: 'Home Theater' }] };
  const name = 'layout_add_devices';
  expect(await names(rw)).toContain(name);
  for (const denied of [ro, view]) {
    expect(await names(denied)).not.toContain(name);
    await call(denied, name, args).expect(403);
  }
  await call(rw, name, { ...args, expectedCoreProjectId: randomUUID() }).expect(409);
  await call(rw, name, { ...args, devices: [] }).expect(400);
  await call(rw, name, { ...args, devices: Array(26).fill(first) }).expect(400);
  for (const invalid of [{ floorId: 'wrong' }, { x: -1 }, { x: 2601 }, { y: 1801 }, { size: 0 }, { label: ' ' },
    { type: 'unknown' }, { area: ' ' }, { area: 'a'.repeat(121) }, { type: 'constructor' }, { status: 'done' }, { id: 'a' }]) {
    await call(rw, name, { ...args, devices: [first, { ...second, ...invalid }] }).expect(400);
  }
  const result = await rpc(rw, 'tools/call', { name, arguments: args });
  const saved = JSON.parse(result.content[0].text);
  expect(saved).toMatchObject({ planId, version: 2, createdIds: [expect.any(String), expect.any(String)] });
  expect(new Set(saved.createdIds).size).toBe(2);
  await call(rw, name, args).expect(409);
  const after = (await call(ro, 'layout_get_plan', { planId, section: 'devices' }).expect(200)).body.result;
  expect(after.items).toEqual([...doc.devices,
    { ...first, id: saved.createdIds[0], label: 'Glass Break - Dining Room', wireLabel: 'DR-GB', size: 1, rot: 0, status: 'planned' },
    { ...second, id: saved.createdIds[1], label: 'Alarm Repeater - Home Theater', wireLabel: 'HT-RPT', status: 'planned' },
  ]);
  const [row] = await db.select().from(layoutPlans).where(eq(layoutPlans.id, planId));
  expect(row!.doc).toEqual({ ...doc, devices: after.items });
  expect(row!.deviceCount).toBe(4);
  const log = await db.select().from(auditLog).where(eq(auditLog.action, 'layout.devices_added'));
  expect(log).toMatchObject([{
    actorKind: 'bot', actorUserId: pm.id, entityId: planId,
    before: { version: 1, count: 2 }, after: { jobId, version: 2, count: 4, createdIds: saved.createdIds },
  }]);
});

it('numbers repeated wires within a room and preserves earlier assignments across proposal batches', async () => {
  const { planId, jobId, doc, rw, ro } = await fixture();
  const sensor = { floorId: 'f1', type: 'flood', x: 200, y: 100, area: 'Basement', label: 'Flood Sensor' };
  const laundry = { ...sensor, area: 'Laundry Room', x: 450 };
  const target = { planId, expectedCoreProjectId: jobId };
  const read = async () => (await call(ro, 'layout_get_plan', { planId, section: 'devices' }).expect(200)).body.result.items;
  await call(rw, 'layout_add_devices', {
    ...target, expectedVersion: 1, devices: [sensor, { ...sensor, x: 300 }, laundry],
  }).expect(200);
  const first = await read();
  expect(first).toMatchObject([...doc.devices, { wireLabel: 'BSMT-FLD1' }, { wireLabel: 'BSMT-FLD2' },
    { label: 'Flood Sensor - Laundry Room', wireLabel: 'LND-FLD' }]);
  await call(rw, 'layout_add_devices', {
    ...target, expectedVersion: 2, devices: [{ ...laundry, x: 550 }, { ...sensor, x: 400 }],
  }).expect(200);
  expect(await read()).toMatchObject([...first, { wireLabel: 'LND-FLD2' }, { wireLabel: 'BSMT-FLD3' }]);
});

it('assigns wire labels atomically without changing full names, including swaps, checked retries and audit', async () => {
  const { planId, jobId, doc, pm, rw, ro, view } = await fixture();
  const name = 'layout_set_wire_labels';
  const assignments = [{ itemId: 'a', wireLabel: 'HT-TV1' }, { itemId: 'b', wireLabel: 'HT-TV2' }];
  const args = { planId, expectedVersion: 1, expectedCoreProjectId: jobId, assignments };
  Object.assign(doc.devices[0]!, { label: 'Home Theater Television', note: 'Keep this note', flagged: true });
  await db.update(layoutPlans).set({ doc }).where(eq(layoutPlans.id, planId));
  expect(await names(rw)).toContain(name);
  for (const denied of [ro, view]) {
    const available = await names(denied);
    expect(available).toContain('layout_wire_standard');
    expect(available).not.toContain(name);
    await call(denied, name, args).expect(403);
  }
  expect((await call(ro, 'layout_wire_standard', {}).expect(200)).body.result).toEqual(WIRE_STANDARD);
  await call(rw, name, { ...args, expectedCoreProjectId: randomUUID() }).expect(409);
  for (const invalid of [[], Array(201).fill(assignments[0]), [assignments[0], { ...assignments[1], itemId: 'a' }],
    [assignments[0], { ...assignments[1], wireLabel: 'HT-TV1' }], [{ itemId: 'a', wireLabel: 'not a code' }],
    [{ ...assignments[0], label: ' ' }], [{ ...assignments[0], label: 'a'.repeat(81) }], [{ ...assignments[0], note: 'Replacement' }]]) {
    await call(rw, name, { ...args, assignments: invalid }).expect(400);
  }
  await call(rw, name, { ...args, assignments: [assignments[0], { ...assignments[1], itemId: 'missing' }] }).expect(404);
  const read = async () => (await call(ro, 'layout_get_plan', { planId, section: 'devices' }).expect(200)).body.result;
  expect(await read()).toMatchObject({ version: 1, items: doc.devices });
  const result = await rpc(rw, 'tools/call', { name, arguments: args });
  expect(JSON.parse(result.content[0].text)).toMatchObject({ version: 2, changed: 2 });
  await call(rw, name, args).expect(409);
  const current = { ...args, expectedVersion: 2 };
  expect((await call(rw, name, current).expect(200)).body.result).toEqual({ planId, version: 2, changed: 0 });
  const swapped = [{ itemId: 'b', wireLabel: 'HT-TV1' }, { itemId: 'a', wireLabel: 'HT-TV2' }];
  await call(rw, name, { ...current, assignments: [swapped[0]] }).expect(400);
  const actual = doc.devices.map((d, i) => ({ ...d, wireLabel: assignments[i]!.wireLabel }));
  expect((await read()).items).toEqual(actual);
  const [row] = await db.select().from(layoutPlans).where(eq(layoutPlans.id, planId));
  expect(row!.doc).toEqual({ ...doc, devices: actual });
  const log = await db.select().from(auditLog).where(eq(auditLog.action, 'layout.wire_labels_updated'));
  expect(log).toMatchObject([{
    actorKind: 'bot', actorUserId: pm.id, entityId: planId,
    before: { version: 1, assignments: assignments.map(({ itemId }) => ({ itemId, wireLabel: null })) },
    after: { jobId, version: 2, assignments },
  }]);
  await call(rw, name, { ...current, assignments: swapped }).expect(200);
  expect((await read()).items).toEqual([{ ...actual[0], wireLabel: 'HT-TV2' }, { ...actual[1], wireLabel: 'HT-TV1' }]);
});

it('lists and places wireless and detector variants with distinct room labels', async () => {
  const { planId, jobId, doc, rw, ro } = await fixture();
  const choices = [
    { type: 'wireless_sub', name: 'Wireless Subwoofer', example: 'WSUB' },
    { type: 'wireless_soundbar', name: 'Wireless Soundbar', example: 'WBAR' },
    { type: 'smoke_co', name: 'Standard Smoke/CO Detector', example: 'SMCO' },
    { type: 'smoke_co_monitored', name: 'Alarm-Monitored Smoke/CO Detector', example: 'MSMCO' },
  ];
  const list = (await call(ro, 'layout_wire_standard', {}).expect(200)).body.result.devices;
  for (const choice of choices) expect(list).toContainEqual(expect.objectContaining(choice));
  await call(rw, 'layout_add_devices', {
    planId, expectedCoreProjectId: jobId, expectedVersion: 1,
    devices: choices.map(({ type, name }, i) => ({ type, label: name, area: 'Gym', floorId: 'f1', x: 100 + i * 100, y: 200 })),
  }).expect(200);
  const saved = (await call(ro, 'layout_get_plan', { planId, section: 'devices' }).expect(200)).body.result.items;
  expect(saved).toMatchObject([...doc.devices,
    { type: 'wireless_sub', label: 'Wireless Subwoofer - Gym', wireLabel: 'GYM-WSUB' },
    { type: 'wireless_soundbar', label: 'Wireless Soundbar - Gym', wireLabel: 'GYM-WBAR' },
    { type: 'smoke_co', label: 'Smoke and Carbon Monoxide Detector - Gym', wireLabel: 'GYM-SMCO' },
    { type: 'smoke_co_monitored', label: 'Alarm-Monitored Smoke and Carbon Monoxide Detector - Gym', wireLabel: 'GYM-MSMCO' },
  ]);
});

it('generates separate proposal names and wire codes, then edits them independently or in one audited batch', async () => {
  const { planId, jobId, doc, rw, ro, view } = await fixture();
  const target = { planId, expectedCoreProjectId: jobId };
  const read = async () => (await call(ro, 'layout_get_plan', { planId, section: 'devices' }).expect(200)).body.result;
  const placement = { floorId: 'f1', x: 10, y: 20, label: 'Wireless Access Point', note: 'Keep this note' };
  const { createdIds: [indoor, outdoor, smoke, flood] } = (await call(rw, 'layout_add_devices', {
    ...target, expectedVersion: 1, devices: [
      { ...placement, type: 'ap', area: 'Gym' },
      { ...placement, type: 'outdoor_ap', area: 'Patio', x: 50 },
      { ...placement, type: 'smoke_co', area: 'Basement', x: 100, label: 'Smoke detector' },
      { ...placement, type: 'flood', area: 'Basement', x: 150, label: 'Flood Sensor - Basement (Rear Left)' },
    ],
  }).expect(200)).body.result;
  const original = await read();
  expect(original).toMatchObject({ version: 2, items: [...doc.devices,
    { id: indoor, label: 'AP - Gym', wireLabel: 'GYM-AP' },
    { id: outdoor, label: 'AP - Patio', wireLabel: 'PAT-AP' },
    { id: smoke, label: 'Smoke and Carbon Monoxide Detector - Basement', wireLabel: 'BSMT-SMCO' },
    { id: flood, label: 'Flood Sensor - Basement (Rear Left)', wireLabel: 'BSMT-FLD' },
  ] });

  const name = 'layout_set_wire_labels';
  const assignments = [
    { itemId: indoor, label: 'AP - Loft', wireLabel: 'LOFT-AP' },
    { itemId: outdoor, wireLabel: 'PAT-AP2' },
    { itemId: smoke, label: 'Smoke and Carbon Monoxide Detector - Basement (Center)', wireLabel: 'BSMT-SMCO' },
  ];
  const args = { ...target, expectedVersion: 2, assignments };
  for (const denied of [ro, view]) await call(denied, name, args).expect(403);
  for (const invalid of [{ itemId: outdoor, wireLabel: 'AP - Pool' },
    { itemId: outdoor, wireLabel: 'LOFT-AP' }, { itemId: outdoor, wireLabel: 'PAT-AP', label: '' }]) {
    await call(rw, name, { ...args, assignments: [assignments[0], invalid] }).expect(400);
  }
  expect(await read()).toEqual(original);
  const result = await rpc(rw, 'tools/call', { name, arguments: args });
  expect(JSON.parse(result.content[0].text)).toMatchObject({ version: 3, changed: 3 });
  const expected = [...doc.devices, { ...original.items[2], label: 'AP - Loft', wireLabel: 'LOFT-AP' },
    { ...original.items[3], wireLabel: 'PAT-AP2' }, { ...original.items[4], label: assignments[2]!.label }, original.items[5]];
  expect((await read()).items).toEqual(expected);
  expect((await call(rw, name, { ...args, expectedVersion: 3 }).expect(200)).body.result.changed).toBe(0);
  const [batch] = await db.select().from(auditLog).where(eq(auditLog.action, 'layout.wire_labels_updated'));
  expect(batch).toMatchObject({
    before: { assignments: [
      { itemId: indoor, label: 'AP - Gym', wireLabel: 'GYM-AP' },
      { itemId: outdoor, label: 'AP - Patio', wireLabel: 'PAT-AP' },
      { itemId: smoke, label: 'Smoke and Carbon Monoxide Detector - Basement', wireLabel: 'BSMT-SMCO' },
    ] },
    after: { assignments: [assignments[0], { ...assignments[1], label: 'AP - Patio' }, assignments[2]] },
  });

  await call(rw, 'layout_edit_item', {
    planId, expectedVersion: 3, itemId: outdoor, edit: { field: 'deviceLabel', value: 'AP - Patio (Right)' },
  }).expect(200);
  expected[3].label = 'AP - Patio (Right)';
  expect((await read()).items).toEqual(expected);
  const [edit] = await db.select().from(auditLog).where(eq(auditLog.action, 'layout.item_updated'));
  expect(edit).toMatchObject({
    before: { value: 'AP - Patio' }, after: { value: 'AP - Patio (Right)' },
  });
});

it('clears an obsolete AP name copy only on an actual rename', async () => {
  const { planId, doc, rw, ro } = await fixture();
  Object.assign(doc.devices[0]!, { type: 'ap', label: 'AP - Study', wireLabel: 'AP - Study' });
  await db.update(layoutPlans).set({ doc }).where(eq(layoutPlans.id, planId));
  const edit = (value: string) => call(rw, 'layout_edit_item', {
    planId, itemId: 'a', expectedVersion: 1, edit: { field: 'deviceLabel', value },
  });
  expect((await edit('AP - Study').expect(200)).body.result.changed).toBe(false);
  await edit('AP - Office').expect(200);
  delete doc.devices[0]!.wireLabel;
  doc.devices[0]!.label = 'AP - Office';
  const read = await call(ro, 'layout_get_plan', { planId, section: 'devices' }).expect(200);
  expect(read.body.result.items).toEqual(doc.devices);
});

it('does not drop unfamiliar drawing fields when adding markers', async () => {
  const { planId, jobId, doc, rw } = await fixture();
  const future = { ...doc, newField: 'retain this' };
  await db.update(layoutPlans).set({ doc: future }).where(eq(layoutPlans.id, planId));
  await call(rw, 'layout_add_devices', {
    planId, expectedCoreProjectId: jobId, expectedVersion: 1,
    devices: [{ type: 'flood', floorId: 'f1', x: 100, y: 200, label: 'Laundry Flood' }],
  }).expect(409);
  const [row] = await db.select().from(layoutPlans).where(eq(layoutPlans.id, planId));
  expect(row!.version).toBe(1);
  expect(row!.doc).toEqual(future);
});

it('moves an intact plan between jobs only for an admin with write scope and the current job and version', async () => {
  const { planId, jobId, doc, admin, token, rw, ro, view } = await fixture();
  const write = await token(admin.id, 'layout:write');
  const read = await token(admin.id, 'layout:read');
  const [customer] = await db.insert(customers).values({ displayName: 'Other customer' }).returning();
  const [destination] = await db.insert(projects).values({ name: 'Other theater', customerId: customer!.id }).returning();
  const coreProjectId = destination!.id;
  const args = { planId, expectedVersion: 2, expectedCoreProjectId: jobId, coreProjectId };
  const move = (values: object) => call(write, 'layout_move_plan', values);
  const files = () => db.select().from(layoutPlanFiles).where(eq(layoutPlanFiles.planId, planId));
  const before = await files();
  await call(rw, 'layout_edit_item', {
    planId, expectedVersion: 1, itemId: 'a', edit: { field: 'deviceLabel', value: 'Gym TV' },
  }).expect(200);
  doc.devices[0]!.label = 'Gym TV';
  expect(await names(write)).toContain('layout_move_plan');
  for (const denied of [read, rw, view]) {
    expect(await names(denied)).not.toContain('layout_move_plan');
    await call(denied, 'layout_move_plan', args).expect(403);
  }
  await move({ ...args, doc: {} }).expect(400);
  await move({ ...args, coreProjectId: jobId }).expect(400);
  await move({ ...args, coreProjectId: randomUUID() }).expect(404);
  await move({ ...args, expectedCoreProjectId: randomUUID() }).expect(409);
  await move({ ...args, expectedVersion: 1 }).expect(409);

  const result = await rpc(write, 'tools/call', { name: 'layout_move_plan', arguments: args });
  expect(JSON.parse(result.content[0].text)).toMatchObject({ id: planId, coreProjectId, version: 3, floors: 1, devices: 2 });
  await move(args).expect(409);
  const list = async (id: string) => (await call(ro, 'layout_list_plans', { coreProjectId: id }).expect(200)).body.result;
  expect(await list(jobId)).toMatchObject({ total: 0, items: [] });
  expect(await list(coreProjectId)).toMatchObject({ total: 1, items: [{ id: planId, job: { id: coreProjectId } }] });
  const [row] = await db.select().from(layoutPlans).where(eq(layoutPlans.id, planId));
  expect(row!.doc).toEqual(doc);
  expect(await files()).toEqual(before);
  const log = await db.select().from(auditLog).where(eq(auditLog.action, 'layout.plan_moved'));
  expect(log).toMatchObject([{
    actorKind: 'bot', actorUserId: admin.id, entityId: planId,
    before: { jobId, version: 2 }, after: { jobId: coreProjectId, version: 3 },
  }]);
  await db.update(layoutPlans).set({ deletedAt: new Date() }).where(eq(layoutPlans.id, planId));
  await move({ planId, expectedVersion: 3, expectedCoreProjectId: coreProjectId, coreProjectId: jobId }).expect(404);
});

it('creates exactly once across concurrent requests and version-checks agent and browser renames', async () => {
  const { jobId, rw, ro, view } = await fixture();
  const input = { coreProjectId: jobId, name: 'Network', requestId: randomUUID() };
  const create = (args: object) => call(rw, 'layout_create_plan', args);
  await call(ro, 'layout_create_plan', input).expect(403);
  await call(view, 'layout_create_plan', input).expect(403);
  await create({ ...input, doc: {} }).expect(400);
  await create({ ...input, coreProjectId: randomUUID() }).expect(404);
  const responses = await Promise.all([create(input).expect(200), create(input).expect(200)]);
  const plan = responses[0].body.result;
  expect(responses[1].body.result.id).toBe(plan.id);
  expect(responses.map(r => r.body.result.created).sort()).toEqual([false, true]);
  expect(plan).toMatchObject({ version: 1, name: input.name, coreProjectId: jobId, floors: 0, devices: 0 });
  await create({ ...input, name: 'Another plan' }).expect(409);
  const args = { planId: plan.id, expectedName: plan.name, expectedVersion: 1, name: 'Final' };
  const rename = (values: object) => call(rw, 'layout_rename_plan', values);
  await call(ro, 'layout_rename_plan', args).expect(403);
  await call(view, 'layout_rename_plan', args).expect(403);
  await rename({ ...args, name: '   ' }).expect(400);
  await rename({ ...args, expectedName: 'Stale title' }).expect(409);
  await rename({ ...args, expectedVersion: 2 }).expect(409);
  expect((await rename(args).expect(200)).body.result).toMatchObject({ version: 2, name: 'Final' });
  await rename(args).expect(409);
  await create(input).expect(409);
  const read = (await call(ro, 'layout_get_plan', { planId: plan.id }).expect(200)).body.result;
  expect(read).toMatchObject({ name: 'Final', version: 2, counts: { floors: 0, devices: 0 } });
  const entries = await db.select().from(auditLog).where(eq(auditLog.entityId, plan.id));
  expect(entries.map(row => row.action).sort()).toEqual(['layout.plan_created', 'layout.plan_renamed']);
  await db.update(layoutPlans).set({ deletedAt: new Date() }).where(eq(layoutPlans.id, plan.id));
  await create(input).expect(404);
  await rename({ ...args, expectedVersion: 2, expectedName: 'Final', name: 'Reopen' }).expect(404);
});

it('duplicates once per request and restricts confirmed soft deletion to managers with write scope', async () => {
  const { planId, jobId, admin, token, rw, ro, view } = await fixture();
  const manage = await token(admin.id, 'layout:write');
  const duplicate = 'layout_duplicate_plan';
  const remove = 'layout_delete_plan';
  const source = { planId, expectedCoreProjectId: jobId, expectedVersion: 1, expectedName: 'Fixture plan', requestId: randomUUID() };
  for (const denied of [ro, view]) {
    expect(await names(denied)).not.toContain(duplicate);
    await call(denied, duplicate, source).expect(403);
  }
  expect(await names(rw)).toContain(duplicate);
  await call(rw, duplicate, { ...source, expectedName: 'Changed' }).expect(409);
  await call(rw, duplicate, { ...source, expectedCoreProjectId: randomUUID() }).expect(409);
  const results = await Promise.all([1, 2].map(() => call(rw, duplicate, source).expect(200)));
  const [copy, replay] = results.map(res => res.body.result);
  expect(copy).toMatchObject({ name: 'Fixture plan (Copy)', version: 1, coreProjectId: jobId, floors: 1, devices: 2 });
  expect(replay.id).toBe(copy.id);
  expect([copy.created, replay.created].sort()).toEqual([false, true]);
  const args = { planId: copy.id, expectedVersion: 1, expectedName: copy.name, expectedCoreProjectId: jobId, confirmDelete: true };
  expect(await names(manage)).toContain(remove);
  for (const denied of [rw, await token(admin.id, 'layout:read')]) {
    expect(await names(denied)).not.toContain(remove);
    await call(denied, remove, args).expect(403);
  }
  await call(manage, remove, { ...args, confirmDelete: false }).expect(400);
  await call(manage, remove, { ...args, expectedVersion: 2 }).expect(409);
  await call(manage, remove, { ...args, expectedName: 'Changed' }).expect(409);
  await call(manage, remove, { ...args, expectedCoreProjectId: randomUUID() }).expect(409);
  expect((await call(manage, remove, args).expect(200)).body.result).toMatchObject({ id: copy.id, deleted: true });
  await call(manage, remove, args).expect(404);
  await call(rw, duplicate, source).expect(409);
  await call(ro, 'layout_get_plan', { planId: copy.id }).expect(404);
  await call(ro, 'layout_get_plan', { planId }).expect(200);
  const log = await db.select().from(auditLog).where(eq(auditLog.entityId, copy.id));
  expect(log.map(e => e.action).sort()).toEqual(['layout.plan_deleted', 'layout.plan_duplicated']);
});

it('returns only the current page of device room assignments and ignores names without outlines', async () => {
  const { planId, ro, doc } = await fixture();
  doc.rooms.push(
    { id: 'known', floorId: 'f1', name: 'Office', printedName: 'Office', points: [[0, 0], [40, 0], [40, 40], [0, 40]] },
    { id: 'pending', floorId: 'f1', name: 'Kitchen', printedName: 'Kitchen', points: [] },
  );
  doc.devices[1]!.x = 55;
  await db.update(layoutPlans).set({ doc }).where(eq(layoutPlans.id, planId));
  const read = async (offset: number) => (await call(ro, 'layout_get_plan', {
    planId, section: 'devices', offset, limit: 1,
  }).expect(200)).body.result.roomAssignments;
  expect(await read(0)).toEqual([{ deviceId: 'a', roomId: 'known', roomName: 'Office' }]);
  expect(await read(1)).toEqual([{ deviceId: 'b', roomId: null, roomName: null }]);
});

it('previews and appends concave room outlines without altering devices, labels, codes or manual rooms', async () => {
  const { planId, jobId, doc, pm, rw, ro, view } = await fixture();
  const name = 'layout_apply_rooms';
  doc.rooms.push({ id: 'manual', floorId: 'f1', name: 'Main', points: [[0, 0], [120, 0], [120, 120], [0, 120]] });
  Object.assign(doc.devices[0], { label: 'TV - Study', wireLabel: 'STU-TV' });
  Object.assign(doc.devices[1], { x: 60, y: 60, label: 'TV - Main', wireLabel: 'MAIN-TV' });
  await db.update(layoutPlans).set({ doc }).where(eq(layoutPlans.id, planId));
  const room = { floorId: 'f1', name: 'Study', points: [[0, 0], [100, 0], [100, 30], [40, 30], [40, 100], [0, 100]] };
  const args = { planId, expectedVersion: 1, expectedCoreProjectId: jobId, rooms: [room], preview: false };
  expect(await names(rw)).toContain(name);
  for (const denied of [ro, view]) {
    expect(await names(denied)).not.toContain(name);
    await call(denied, name, args).expect(403);
  }
  await call(rw, name, { ...args, expectedCoreProjectId: randomUUID() }).expect(409);
  await call(rw, name, { ...args, preview: undefined }).expect(400);
  for (const invalid of [
    { floorId: 'wrong' }, { name: ' ' }, { points: [[0, 0], [1, 1]] }, { wireLabel: 'A-TV' },
    { points: [[0, 0], [2601, 0], [100, 20]] }, { points: [[0, -1], [1, 1], [0, 1]] },
    { points: [[0, 0], [50, 50], [80, 80]] }, { points: [[0, 0], [100, 100], [100, 0], [0, 60]] },
    { points: [...room.points, room.points[0]] },
  ]) await call(rw, name, { ...args, rooms: [room, { ...room, ...invalid }] }).expect(400);
  const preview = (await call(rw, name, { ...args, preview: true }).expect(200)).body.result;
  expect(preview).toMatchObject({ preview: true, version: 1, skipped: 0, roomAssignments: [
    { deviceId: 'a', roomName: 'Study' }, { deviceId: 'b', roomId: 'manual', roomName: 'Main' },
  ] });
  const read = async () => (await db.select().from(layoutPlans).where(eq(layoutPlans.id, planId)))[0];
  expect((await read()).doc).toEqual(doc);
  const result = await rpc(rw, 'tools/call', { name, arguments: args });
  const saved = JSON.parse(result.content[0].text);
  expect(saved).toMatchObject({ version: 2, preview: false, createdIds: [expect.any(String)], skipped: 0 });
  expect((await read()).doc).toEqual({ ...doc, rooms: [...doc.rooms, { ...room, id: saved.createdIds[0] }] });
  const after = (await call(ro, 'layout_get_plan', { planId, section: 'devices' }).expect(200)).body.result;
  expect(after.items).toEqual(doc.devices);
  expect(after.roomAssignments).toEqual(saved.roomAssignments);
  await call(rw, name, args).expect(409);
  const reversed = { ...room, points: [...room.points.slice(1).reverse(), room.points[0]] };
  const retry = { ...args, expectedVersion: 2, rooms: [reversed] };
  expect((await call(rw, name, retry).expect(200)).body.result).toMatchObject({ version: 2, createdIds: [], skipped: 1 });
  await call(rw, name, { ...retry, rooms: [{ ...reversed, name: 'Something else' }] }).expect(409);
  const logs = await db.select().from(auditLog).where(eq(auditLog.action, 'layout.rooms_added'));
  expect(logs).toMatchObject([{
    actorKind: 'bot', actorUserId: pm.id, entityId: planId, before: { version: 1, count: 1 },
    after: { jobId, version: 2, count: 2, createdIds: saved.createdIds },
  }]);
});

it('exposes recovery and version controls only with the right access and protects issued revisions', async () => {
  const { planId, jobId, rw, ro, view, doc } = await fixture();
  const save = { planId, expectedVersion: 1, name: 'Test alternate', folder: 'Options', requestId: randomUUID() };
  for (const t of [ro, view]) {
    const tools = await names(t);
    expect(tools).toContain('layout_plan_revisions');
    for (const tool of ['layout_save_as', 'layout_make_current', 'layout_file_plan']) {
      expect(tools).not.toContain(tool);
      await call(t, tool, save).expect(403);
    }
  }
  const draft = (await call(rw, 'layout_save_as', save).expect(200)).body.result;
  expect(draft).toMatchObject({ seriesId: planId, folder: 'Options', status: 'draft', issued: false });
  const pick = { planId: draft.id, expectedVersion: 1 };
  await call(rw, 'layout_file_plan', { ...pick, folder: 'Ready', expectedFolder: 'Options' }).expect(200);
  await call(rw, 'layout_file_plan', { ...pick, folder: 'Changed', expectedFolder: 'Options' }).expect(409);
  const listed = (await call(view, 'layout_list_plans', { coreProjectId: jobId }).expect(200)).body.result.items;
  expect(listed.map((p: { status: string }) => p.status)).toEqual(['current', 'draft']);
  expect(listed[1].folder).toBe('Ready');
  const preview = (await call(rw, 'layout_make_current', { ...pick, preview: true }).expect(200)).body.result;
  expect(preview.current.id).toBe(planId);
  await call(rw, 'layout_make_current', { ...pick, preview: false }).expect(409);
  await call(rw, 'layout_make_current', { ...pick, preview: false, token: preview.token }).expect(200);
  for (const id of [planId, draft.id]) {
    const read = (await call(ro, 'layout_get_plan', { planId: id }).expect(200)).body.result;
    expect(read).toMatchObject({ version: 2, status: id === planId ? 'previous' : 'current', issued: true });
    await call(rw, 'layout_edit_item', { planId: id, expectedVersion: 2, itemId: doc.devices[0]!.id,
      edit: { field: 'deviceLabel', value: 'Do not write this' } }).expect(409);
  }
  const rollback = { planId, expectedVersion: 2 };
  const check = (await call(rw, 'layout_make_current', { ...rollback, preview: true }).expect(200)).body.result;
  await call(rw, 'layout_make_current', { ...rollback, preview: false, token: check.token }).expect(200);
  expect((await call(ro, 'layout_get_plan', { planId }).expect(200)).body.result).toMatchObject({ version: 3, issued: true, status: 'current' });
});

it('rejects a second promotion when another draft beat the reviewed switch', async () => {
  const { planId, rw, ro, jobId } = await fixture();
  const choices = await Promise.all(['A', 'B'].map(async name => {
    const copy = (await call(rw, 'layout_save_as', { planId, expectedVersion: 1, name, folder: '', requestId: randomUUID() }).expect(200)).body.result;
    const pick = { planId: copy.id, expectedVersion: 1 };
    const preview = (await call(rw, 'layout_make_current', { ...pick, preview: true }).expect(200)).body.result;
    return { ...pick, preview: false, token: preview.token };
  }));
  const attempts = await Promise.all(choices.map(args => call(rw, 'layout_make_current', args)));
  expect(attempts.map(a => a.status).sort()).toEqual([200, 409]);
  const listed = (await call(ro, 'layout_list_plans', { coreProjectId: jobId }).expect(200)).body.result.items;
  expect(listed.map((p: { status: string }) => p.status)).toEqual(['current', 'draft', 'previous']);
});
