import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import request from 'supertest';
import sharp from 'sharp';
import { frameHeader } from '@shared/photos';
import { auditLog, customers, photos, projects, userPermissionOverrides } from '@shared/schema';
import { layoutPlanFiles, layoutPlans } from '@shared/schema/layout';
import { planPhotos } from '@shared/schema/plan-photos';
import { emptyDoc } from '@shared/layout/types';
import { savePhoto } from '../../server/photos/api';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function fixture() {
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const session = await loggedIn(admin.email);
  const [customer] = await db.insert(customers).values({ displayName: 'Test photos' }).returning();
  const [job, other] = await db.insert(projects).values(['Theater', 'Dock'].map(name => ({ name, customerId: customer.id }))).returning();
  const file = (value: string) => ({ contentType: 'image/jpeg', data: Buffer.from(value) });
  const photo = async (jobId: string) => (await savePhoto(db, { source: 'app', takenAt: new Date(), jobId, customerId: customer.id,
    original: file('base image'), annotated: file('original tape markup'), takenByUserId: admin.id })).photoId;
  const doc = emptyDoc();
  const fileId = randomUUID();
  doc.floors.push({ id: 'f', fileId, pageIndex: 0, name: 'Main', widthPt: 800, heightPt: 600, rotation: 0,
    legend: { x: 5, y: 5, visible: true, scale: 1 } });
  doc.devices.push(...['one', 'two'].map(id => ({ id, floorId: 'f', type: 'tv', x: 300, y: 200, size: 1, rot: 0 })));
  const [plan] = await db.insert(layoutPlans).values({ coreProjectId: job.id, name: 'Plan', doc, floorCount: 1, deviceCount: 2 }).returning();
  await db.insert(layoutPlanFiles).values({ id: fileId, planId: plan.id, name: 'Plan.pdf', size: 1, status: 'ready', storageKey: 'fake-key' });
  const path = '/api/layout/plans/' + plan.id;
  const token = async (scopes: string[]) => (await session.post('/api/admin/tokens')
    .send({ name: 'Photo test', userId: admin.id, scopes }).expect(201)).body.token as string;
  return { session, path, planId: plan.id, job, other, token, tech, doc, id: await photo(job.id), wrong: await photo(other.id) };
}

it('requires the exact job, preserves links on unrelated edits, hides restricted photos and audits the link', async () => {
  const { session, path, tech, doc, id, wrong } = await fixture();
  const field = await loggedIn(tech.email);
  const save = () => session.put(path).send({ expectedVersion: 1, doc });
  doc.devices[0].photoIds = [wrong];
  await save().expect(400);
  doc.devices[0].photoIds = [id, id];
  await save().expect(400);
  doc.devices[0].photoIds = doc.devices[1].photoIds = [id];
  await save().expect(200);
  const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'layout.device_photos_changed'));
  expect(rows).toHaveLength(1);
  expect(rows[0].after).toHaveLength(2);
  const url = path + '/photos/' + id + '/annotated';
  await field.get(url).expect(200);
  await field.put(path).send({ expectedVersion: 2, doc }).expect(403);
  await field.get(path + '/photos/' + wrong + '/original').expect(404);
  await db.insert(userPermissionOverrides).values({ userId: tech.id, module: 'crm', level: 'none' });
  await field.get(url).expect(403);
  expect((await field.get(path).expect(200)).text).not.toContain(id);
  await db.update(photos).set({ deletedAt: new Date() }).where(eq(photos.id, id));
  await session.get(url).expect(404);
  doc.devices[0].label = 'New label';
  await session.put(path).send({ expectedVersion: 2, doc }).expect(200);
  const issue = path + '/make-current';
  const { token } = (await session.post(issue).send({ expectedVersion: 3, preview: true }).expect(200)).body;
  await session.post(issue).send({ expectedVersion: 3, preview: false, token }).expect(409);
});

it('pins a private render once for two devices at issue, keeps new drafts live and rejects a later photo move', async () => {
  const { session, path, doc, id, other } = await fixture();
  for (const device of doc.devices) device.photoIds = [id];
  await session.put(path).send({ expectedVersion: 1, doc }).expect(200);
  const issue = path + '/make-current';
  const { token } = (await session.post(issue).send({ expectedVersion: 2, preview: true }).expect(200)).body;
  expect(await db.select().from(planPhotos)).toHaveLength(0);
  await session.post(issue).send({ expectedVersion: 2, preview: false, token }).expect(200);
  const pins = await db.select().from(planPhotos);
  expect(pins).toHaveLength(1);
  await session.get('/api/files/' + pins[0].annotatedFileId).expect(404);
  await session.delete('/api/files/' + pins[0].annotatedFileId).expect(404);
  const { body: draft } = await session.post(path + '/save-as').send({ name: 'Revision', expectedVersion: 3, folder: 'Options', requestId: randomUUID() }).expect(201);
  expect(draft.doc.devices[0].photoIds).toEqual([id]);
  const uri = '/photos/' + id + '/annotated';
  const replacement = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#0055cc' } }).jpeg().toBuffer();
  const markup = { v: 1, shapes: [{ t: 'arrow', c: '#0055cc', w: 0.008, x1: 0.2, y1: 0.3, x2: 0.8, y2: 0.7 }] };
  const header = frameHeader({ markup, parts: [{ name: 'annotated', type: 'image/jpeg', size: replacement.length }] });
  await session.put('/api/photos/' + id + '/markup').set('Content-Type', 'application/octet-stream')
    .send(Buffer.concat([Buffer.from(header), replacement])).expect(200);
  expect((await session.get('/api/layout/plans/' + draft.id + uri).expect(200)).body).toEqual(replacement);
  expect((await session.get(path + uri).expect(200)).body.toString()).toBe('original tape markup');
  await session.delete('/api/photos/' + id + '/markup').expect(200);
  const image = await session.get(path + uri).expect(200);
  expect(image.headers['cache-control']).toContain('no-store');
  expect(image.body.toString()).toBe('original tape markup');
  await session.get('/api/layout/plans/' + draft.id + uri).expect(404);
  const frozen = (await session.get(path + '/photos?ids=' + id).expect(200)).body;
  expect(frozen.photos[0]).toMatchObject({ canEdit: false, hasMarkup: true });
  await db.update(photos).set({ jobId: other.id }).where(eq(photos.id, id));
  await session.get(path + uri).expect(404);
  expect((await session.get(path + '/photos?ids=' + id).expect(200)).body.photos).toEqual([]);
});

it('limits MCP discovery, guards stale and wrong-job edits and reads back links without private keys', async () => {
  const { id, job, token, planId, other } = await fixture();
  const limited = await token(['layout:write', 'photos:read']);
  const full = await token(['layout:write', 'photos:read', 'crm:read']);
  const discovery = async (key: string) => (await request(app).post('/mcp').set('Authorization', 'Bearer ' + key)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }).expect(200))
    .body.result.tools.map((tool: {name: string}) => tool.name);
  const read = 'layout_device_photos', write = 'layout_set_device_photos';
  expect(await discovery(limited)).not.toContain(read);
  expect(await discovery(full)).toEqual(expect.arrayContaining([read, write]));
  const call = (name: string, args: object) => request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + full).send(args);
  const key = { planId, deviceId: 'one' };
  const args = { ...key, expectedCoreProjectId: job.id, expectedVersion: 1, photoIds: [id] };
  await call(write, { ...args, expectedCoreProjectId: other.id }).expect(409);
  await call(write, args).expect(200);
  await call(write, args).expect(409);
  const result = await call(read, key).expect(200);
  expect(result.body.result).toMatchObject({ version: 2, photos: [{ id, hasMarkup: true }] });
  expect(result.text).not.toContain('storageKey');
  await call(write, { ...args, expectedVersion: 2, photoIds: [] }).expect(200);
  expect((await call(read, key).expect(200)).body.result.photos).toEqual([]);
});

it('allows a corrected draft to retire an unavailable photo but never reissues a missing snapshot', async () => {
  const { session, path, id, job, other, doc } = await fixture();
  doc.devices[0].photoIds = [id];
  await session.put(path).send({ expectedVersion: 1, doc }).expect(200);
  const { body: draft } = await session.post(path + '/save-as').send({
    name: 'Corrected', folder: '', requestId: randomUUID(), expectedVersion: 2,
  }).expect(201);
  const next = '/api/layout/plans/' + draft.id;
  await db.update(photos).set({ jobId: other.id }).where(eq(photos.id, id));
  delete draft.doc.devices[0].photoIds;
  await session.put(next).send({ expectedVersion: 1, doc: draft.doc }).expect(200);
  const promote = async (url: string, expectedVersion: number, result: number) => {
    const { body } = await session.post(url + '/make-current').send({ expectedVersion, preview: true }).expect(200);
    await session.post(url + '/make-current').send({ expectedVersion, preview: false, token: body.token }).expect(result);
  };
  await promote(next, 2, 200);
  const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'layout.plan_issued'));
  expect(audit.before).toMatchObject({ unavailablePreviousPhotos: 1 });
  await db.update(photos).set({ jobId: job.id }).where(eq(photos.id, id));
  await session.get(path + '/photos/' + id + '/annotated').expect(404);
  await promote(path, 3, 409);
  expect((await session.get(next)).body).toMatchObject({ version: 3, status: 'current', issued: true });
});

it('rechecks photo ownership on rollback and preserves original pins on a successful rollback', async () => {
  const { session, path, doc, id, job, other } = await fixture();
  doc.devices[0].photoIds = [id];
  await session.put(path).send({ expectedVersion: 1, doc }).expect(200);
  const { body: draft } = await session.post(path + '/save-as').send({
    name: 'New plan', folder: '', requestId: randomUUID(), expectedVersion: 2,
  }).expect(201);
  const next = '/api/layout/plans/' + draft.id + '/make-current';
  const preview = (await session.post(next).send({ expectedVersion: 1, preview: true }).expect(200)).body;
  await session.post(next).send({ expectedVersion: 1, preview: false, token: preview.token }).expect(200);
  await session.delete('/api/photos/' + id + '/markup').expect(200);
  const pins = await db.select().from(planPhotos);
  expect(pins).toHaveLength(2);
  const issue = path + '/make-current';
  const { token } = (await session.post(issue).send({ expectedVersion: 3, preview: true }).expect(200)).body;
  await db.update(photos).set({ jobId: other.id }).where(eq(photos.id, id));
  await session.post(issue).send({ expectedVersion: 3, preview: false, token }).expect(409);
  expect((await session.get(path)).body.status).toBe('previous');
  await db.update(photos).set({ jobId: job.id }).where(eq(photos.id, id));
  await session.post(issue).send({ expectedVersion: 3, preview: false, token }).expect(200);
  expect((await session.get(path + '/photos/' + id + '/annotated')).body.toString()).toBe('original tape markup');
  expect(await db.select().from(planPhotos)).toEqual(pins);
});
