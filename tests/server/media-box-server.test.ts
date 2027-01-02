import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PDFParse } from 'pdf-parse';
import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, products, projects } from '@shared/schema';
import { projects as lists, items } from '@shared/schema/projects';
import { mediaBoxVersions } from '@shared/schema/rackbuilder';
import { emptyDoc } from '@shared/layout/types';
import type { MediaBoxDoc } from '@shared/media-box';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { loadPrincipal } from '../../server/access/permissions';
import { validateMediaBoxes } from '../../server/rackbuilder/lib/media-boxes';

const api = '/api/rackbuilder/media-boxes';
const doc = (): MediaBoxDoc => ({
  schema: 1,
  box: { id: 'custom', name: 'Test enclosure', usableWidth: 10, usableHeight: 10, usableDepth: 3, source: 'field' },
  items: [{ id: 'amp', kind: 'device', name: 'Mini amp', x: 1, y: 1, z: 0, rotation: 0, width: 3, height: 2,
    depth: 1, clearance: { front: .5 }, mounting: 'plate', fastening: 'screws', source: 'field' }],
  connections: [],
});

beforeEach(resetDb);
async function setup() {
  const admin = await createUser({ email: 'admin@example.test', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.test', role: 'project_manager' });
  const tech = await createUser({ email: 'tech@example.test', role: 'technician' });
  const [job, other] = await db.insert(projects).values([{ name: 'Cinema project' }, { name: 'Other' }]).returning();
  return { jobId: job!.id, otherId: other!.id, admin, manager: await loggedIn(admin.email), editor: await loggedIn(pm.email), viewer: await loggedIn(tech.email) };
}

it('saves immutable revisions, restores or copies a version, audits the actor and rejects stale writers', async () => {
  const { jobId, otherId, editor, viewer } = await setup();
  await viewer.post(api).send({ jobId, name: 'Desk', doc: doc() }).expect(403);
  await editor.post(api).send({ jobId: randomUUID(), name: 'Desk', doc: doc() }).expect(404);
  await editor.post(api).send({ jobId, name: 'Desk', doc: { ...doc(), cost: 500 } }).expect(400);
  const created = (await editor.post(api).send({ jobId, name: 'Desk', doc: doc() }).expect(201)).body;
  expect(created).toMatchObject({ version: 1, viewingVersion: 1, locked: false, updatedBy: 'pm', boxModel: 'Test enclosure', itemCount: 1, doc: doc() });
  const path = api + '/' + created.id;
  expect((await viewer.get(api + '?jobId=' + otherId).expect(200)).body).toEqual([]);
  const list = (await viewer.get(api + '?q=cinema').expect(200)).body;
  expect(list).toHaveLength(1);
  expect(list[0]).not.toHaveProperty('doc');
  await viewer.put(path).send({ expectedVersion: 1, name: 'Replacement', doc: doc() }).expect(403);
  const edits = await Promise.all(['A', 'B'].map(notes => editor.put(path).send({ expectedVersion: 1, name: 'Updated', doc: { ...doc(), notes } })));
  expect(edits.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await viewer.get(path + '?version=1').expect(200)).body).toMatchObject({ version: 2, viewingVersion: 1, name: 'Desk', doc: doc() });
  await viewer.get(path + '?version=3').expect(404);
  const copy = (await editor.post(path + '/duplicate').send({ expectedVersion: 2, version: 1 }).expect(201)).body;
  expect(copy.id).not.toBe(created.id);
  expect(copy).toMatchObject({ name: 'Desk (copy)', jobId, version: 1 });
  expect((await editor.post(path + '/restore').send({ expectedVersion: 2, version: 1 }).expect(200)).body).toMatchObject({ name: 'Desk', version: 3, doc: doc() });
  expect((await viewer.get(path + '/versions').expect(200)).body.map((v: { action: string }) => v.action)).toEqual(['restore', 'save', 'create']);
  const actions = await db.select().from(auditLog).where(eq(auditLog.entityId, created.id));
  expect(actions.map(a => a.action).sort()).toEqual(['media_box.create', 'media_box.restore', 'media_box.save']);
});

it('locks only a measured fit, blocks edits while locked and keeps layout links pinned to the right job', async () => {
  const { jobId, otherId, editor, manager, admin } = await setup();
  const unknown = doc();
  delete unknown.box.usableDepth;
  const { id } = (await editor.post(api).send({ jobId, name: 'Desk', doc: unknown }).expect(201)).body;
  const path = api + '/' + id;
  await editor.post(path + '/lock').send({ expectedVersion: 1 }).expect(409);
  await editor.put(path).send({ expectedVersion: 1, name: 'Measured', doc: doc() }).expect(200);
  expect((await editor.post(path + '/lock').send({ expectedVersion: 2 }).expect(200)).body).toMatchObject({ version: 3, locked: true, lockedBy: 'pm' });
  await editor.put(path).send({ expectedVersion: 3, name: 'Missing depth', doc: unknown }).expect(409);
  await editor.post(path + '/restore').send({ expectedVersion: 3, version: 1 }).expect(409);
  await editor.post(path + '/unlock').send({ expectedVersion: 3 }).expect(403);
  await manager.post(path + '/unlock').send({ expectedVersion: 2 }).expect(409);
  expect((await manager.post(path + '/unlock').send({ expectedVersion: 3 }).expect(200)).body).toMatchObject({ version: 4, locked: false });
  const historical = (await editor.get(path + '?version=3').expect(200)).body;
  expect(historical).toMatchObject({ viewingVersion: 3, viewingLockedBy: 'pm', viewingCreatedBy: 'pm', locked: false, lockedBy: null, updatedBy: 'admin' });
  const history = (await editor.get(path + '/versions').expect(200)).body;
  expect(history[1]).toMatchObject({ version: 3, action: 'lock', lockedBy: 'pm', createdAt: historical.viewingCreatedAt });
  expect(history[0].lockedBy).toBeNull();
  const plan = emptyDoc();
  plan.devices.push({ id: 'pin', floorId: 'ground', type: 'media_box', x: 1, y: 2, rot: 0, size: 1, mediaBoxId: id, mediaBoxVersion: 2 });
  const principal = (await loadPrincipal(db, admin.id))!;
  await expect(validateMediaBoxes(db, jobId, plan, principal)).resolves.toBeUndefined();
  await expect(validateMediaBoxes(db, otherId, plan, principal)).rejects.toMatchObject({ status: 400 });
  const limited = { ...principal, via: 'token' as const, scopes: ['layout:write'] };
  await expect(validateMediaBoxes(db, jobId, plan, limited)).rejects.toMatchObject({ status: 403 });
  await expect(validateMediaBoxes(db, jobId, plan, limited, plan)).resolves.toBeUndefined();
  plan.devices[0]!.mediaBoxVersion = 5;
  await expect(validateMediaBoxes(db, jobId, plan, principal)).rejects.toMatchObject({ status: 400 });
  expect(await db.select().from(mediaBoxVersions).where(eq(mediaBoxVersions.boxId, id))).toHaveLength(4);
});

it('returns only technical catalog and same-job equipment, and prevents cross-job or double reservations', async () => {
  const { editor, viewer, jobId, otherId } = await setup();
  const [product] = await db.insert(products).values({ name: 'Mini amp', model: 'AMP-1', brand: 'Audio', depthIn: 1,
    unitCostCents: 99999, msrpCents: 200000, manufacturerSpecs: { status: 'ready', url: null, checkedAt: null, fields: { Width: '3 in', Price: 'hidden value' } } }).returning();
  const [list, other] = await db.insert(lists).values([{ name: 'Materials', coreProjectId: jobId }, { name: 'Other', coreProjectId: otherId }]).returning();
  const [item, hidden] = await db.insert(items).values([
    { projectId: list!.id, itemName: 'Mini amp', modelPartSku: 'AMP-1', brand: 'Audio', qtyRequired: 1, costPerUnit: '327.12' },
    { projectId: other!.id, itemName: 'Other job item', qtyRequired: 1 },
  ]).returning();
  const res = await viewer.get(api + '/library?jobId=' + jobId).expect(200);
  expect(res.body.equipment).toMatchObject([{ id: product!.id, projectItemId: item!.id, depth: 1, quantity: 1 }]);
  expect(res.text).not.toMatch(/unitCost|msrp|costPerUnit|hidden value|Other job item/);
  const input = doc();
  input.items[0]!.projectItemId = hidden!.id;
  await editor.post(api).send({ jobId, name: 'Bad', doc: input }).expect(409);
  input.items[0]!.projectItemId = item!.id;
  input.items[0]!.unit = 2;
  await editor.post(api).send({ jobId, name: 'Bad', doc: input }).expect(409);
  input.items[0]!.unit = 1;
  const paths = await Promise.all(['A', 'B'].map(async name => api + '/' + (await editor.post(api).send({ jobId, name, doc: input }).expect(201)).body.id));
  const locked = await Promise.all(paths.map(path => editor.post(path + '/lock').send({ expectedVersion: 1 })));
  expect(locked.map(r => r.status).sort()).toEqual([200, 409]);
  const path = paths[locked.findIndex(r => r.status === 200)]!;
  expect((await viewer.get(api + '/library?jobId=' + jobId).expect(200)).body.equipment[0].reserved).toEqual([1]);
  const copy = (await editor.post(path + '/duplicate').send({ expectedVersion: 2 }).expect(201)).body;
  expect(copy.locked).toBe(false);
  expect(copy.doc.items[0]).not.toHaveProperty('projectItemId');
  expect(copy.doc.items[0]).not.toHaveProperty('unit');
});

it('shares role-checked actions with MCP, including a non-writing assessment', async () => {
  const { manager, admin, jobId } = await setup();
  async function token(scope: string) {
    return (await manager.post('/api/admin/tokens').send({ name: scope, userId: admin.id, scopes: [scope] }).expect(201)).body.token as string;
  }
  const read = await token('rackbuilder:read');
  const write = await token('rackbuilder:write');
  const call = (access: string, name: string, body: object) => request(app).post('/api/agent/tools/rackbuilder_media_box_' + name)
    .set('Authorization', 'Bearer ' + access).send(body);
  const [list] = await db.insert(lists).values({ coreProjectId: jobId, name: 'Materials' }).returning();
  const [privateItem] = await db.insert(items).values({ projectId: list!.id, itemName: 'Restricted line', qtyRequired: 1 }).returning();
  const boxes = (await call(read, 'library', { source: 'enclosures', q: 'VersaBox Pro' }).expect(200)).body.result;
  expect(boxes.items.map((v: { model: string }) => v.model)).toEqual(['SM-RBX-PRO-20-BLK', 'SM-RBX-PRO-14-BLK']);
  expect(boxes.items[0]).not.toHaveProperty('usableDepth');
  const parts = (await call(read, 'library', { source: 'parts', q: 'One Connect' }).expect(200)).body.result;
  expect(parts.items[0].ports.some((port: { signal: string }) => port.signal === 'hdmi')).toBe(true);
  const linked = doc();
  linked.items[0]!.projectItemId = privateItem!.id;
  expect((await call(read, 'library', { jobId, source: 'equipment' }).expect(200)).body.result.items).toEqual([]);
  await call(write, 'create', { jobId, name: 'Restricted', doc: linked }).expect(403);
  const args = { jobId, name: 'Lab', doc: doc() };
  await call(read, 'create', args).expect(403);
  const checked = (await call(read, 'assess', { doc: doc() }).expect(200)).body.result;
  expect(checked.assessment.status).toBe('fits');
  expect(await db.select().from(mediaBoxVersions)).toEqual([]);
  const box = (await call(write, 'create', args).expect(200)).body.result;
  const info = (await call(read, 'get', { boxId: box.id, history: true }).expect(200)).body.result;
  expect(info.history).toHaveLength(1);
  expect(info.labelsPdf).toBe(api + '/' + box.id + '/labels.pdf?version=1');
  await call(read, 'save', { boxId: box.id, name: 'Changed', doc: doc(), expectedVersion: 1 }).expect(403);
  await call(write, 'save', { boxId: box.id, name: 'Changed', doc: doc(), expectedVersion: 1 }).expect(200);
  await call(write, 'lock', { boxId: box.id, expectedVersion: 1 }).expect(409);
  await call(write, 'lock', { boxId: box.id, expectedVersion: 2 }).expect(200);
  expect((await call(read, 'get', { boxId: box.id }).expect(200)).body.result.locked).toBe(true);
  await call(write, 'unlock', { boxId: box.id, expectedVersion: 3 }).expect(200);
});

it('prints historical labels with the correct device numbers and both ends of a cable', async () => {
  const { editor, viewer, jobId } = await setup();
  const wired = doc();
  wired.items = Array.from({ length: 28 }, (_, i) => ({
    ...wired.items[0]!, id: 'amp' + i, name: i === 27 ? 'Wireless 📺' : 'Amp ' + (i + 1),
    ports: [{ id: 'audio', label: i === 0 ? 'Output' : 'Input', signal: 'audio' }],
  }));
  wired.connections.push({ id: 'link', signal: 'audio', label: 'Line feed', tested: true, notes: 'Tested at original location',
    from: { itemId: 'amp0', portId: 'audio' }, to: { itemId: 'amp1', portId: 'audio' } });
  const { id } = (await editor.post(api).send({ jobId, name: 'Lounge', doc: wired }).expect(201)).body;
  const path = api + '/' + id;
  await editor.put(path).send({ expectedVersion: 1, name: 'New name', doc: doc() }).expect(200);
  const copy = (await editor.post(path + '/duplicate').send({ expectedVersion: 2, version: 1 }).expect(201)).body;
  expect(copy.doc.connections[0]).toMatchObject({ label: 'Line feed' });
  expect(copy.doc.connections[0]).not.toHaveProperty('tested');
  expect(copy.doc.connections[0]).not.toHaveProperty('notes');
  expect((await viewer.get(path + '?version=1').expect(200)).body.doc.connections[0].notes).toBe('Tested at original location');
  await viewer.get(path + '/labels.pdf?version=0').expect(400);
  await viewer.get(path + '/labels.pdf?version=3').expect(404);
  const labels = await viewer.get(path + '/labels.pdf?version=1').buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  }).expect(200);
  expect(labels.headers['content-type']).toBe('application/pdf');
  expect(labels.headers['cache-control']).toContain('no-store');
  const parser = new PDFParse({ data: labels.body });
  try {
    expect((await parser.getInfo()).total).toBe(2);
    const { text } = await parser.getText();
    expect(text).toContain('Lounge');
    expect(text).not.toContain('New name');
    expect(text).toContain('History / Draft v1');
    expect(text.match(/Line feed/g)).toHaveLength(2);
    expect(text).toMatch(/Here\s+#1\s+Output/);
    expect(text).toMatch(/Here\s+#2\s+Input/);
  } finally { await parser.destroy(); }
});

it('rechecks pinned equipment on issue, allowing a matching marker but rejecting another box or stale quantity', async () => {
  const { jobId, admin, editor } = await setup();
  const principal = (await loadPrincipal(db, admin.id))!;
  const [list] = await db.insert(lists).values({ coreProjectId: jobId, name: 'Materials' }).returning();
  const [part] = await db.insert(items).values({ projectId: list!.id, itemName: 'Amp', qtyRequired: 2 }).returning();
  const input = doc();
  input.items[0]!.projectItemId = part!.id;
  input.items[0]!.unit = 2;
  const create = async (name: string) => (await editor.post(api).send({ name, jobId, doc: input }).expect(201)).body.id as string;
  const first = await create('TV');
  const second = await create('Wall');
  // Only v1 includes the amp. The current draft should have no effect on the issued link.
  await editor.put(api + '/' + first).send({ expectedVersion: 1, name: 'TV', doc: doc() }).expect(200);
  const plan = emptyDoc();
  const issue = () => validateMediaBoxes(db, jobId, plan, principal, undefined, true);
  plan.devices.push({ id: 'tv', floorId: 'ground', type: 'media_box', x: 1, y: 1, rot: 0, size: 1,
    mediaBoxId: first, mediaBoxVersion: 1, equipment: [{ itemId: part!.id, unit: 2, revision: 'a'.repeat(32), role: 'primary' }] });
  await expect(issue()).resolves.toBeUndefined();
  await expect(validateMediaBoxes(db, jobId, plan, { ...principal, via: 'token', scopes: ['rackbuilder:read'] }, undefined, true))
    .rejects.toMatchObject({ status: 403 });
  plan.devices.push({ id: 'wall', floorId: 'ground', type: 'media_box', x: 1, y: 1, rot: 0, size: 1,
    mediaBoxId: second, mediaBoxVersion: 1 });
  delete plan.devices[0]!.equipment;
  await expect(issue()).rejects.toMatchObject({ status: 409 });
  delete plan.devices[1]!.mediaBoxId;
  delete plan.devices[1]!.mediaBoxVersion;
  plan.devices[1]!.equipment = [{ itemId: part!.id, unit: 2, revision: 'a'.repeat(32), role: 'primary' }];
  await expect(issue()).rejects.toMatchObject({ status: 409 });
  plan.devices.pop();
  await db.update(items).set({ qtyRequired: 1 }).where(eq(items.id, part!.id));
  await expect(validateMediaBoxes(db, jobId, plan, principal)).resolves.toBeUndefined();
  await expect(issue()).rejects.toMatchObject({ status: 409 });
  plan.devices[0]!.mediaBoxVersion = 2;
  await expect(issue()).resolves.toBeUndefined();
});
