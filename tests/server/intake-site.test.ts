import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { auditLog, customers, intakeLinks, intakes, notifications, projects, properties, userPermissionOverrides } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { sha256 } from '../../server/lib/crypto';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeAll(() => { process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64'); resetEnvCache(); });
afterAll(() => { delete process.env.DATA_ENCRYPTION_KEY; resetEnvCache(); });
beforeEach(async () => { await resetDb(); });

async function fixture(unassigned = false) {
  const manager = await createUser({ email: 'pm@example.test', role: 'project_manager' });
  const pm = await loggedIn(manager.email);
  const [customer, other] = await db.insert(customers).values([{ displayName: 'Test owner' }, { displayName: 'Other owner' }]).returning();
  const customerId = customer!.id;
  const [a, b, foreign] = await db.insert(properties).values([
    { customerId, address1: '14 Willow Court', city: 'Media', state: 'PA' },
    { customerId, address1: '22 Spruce Lane', city: 'Media', state: 'PA' },
    { customerId: other!.id, address1: '14 Willow Court', city: 'Media', state: 'PA' },
  ]).returning();
  const [job] = await db.insert(projects).values({ name: 'Theater', customerId, propertyId: unassigned ? null : a!.id }).returning();
  const jobId = job!.id;
  const lifecycle = '/api/lifecycle/jobs/' + jobId;
  const start = async () => (await pm.post(lifecycle + '/intake').send({}).expect(201)).body.id as string;
  const stage = async () => (await pm.get(lifecycle).expect(200)).body.stages.find((s: { key: string }) => s.key === 'intake');
  const summary = async () => (await pm.get('/api/jobs/' + jobId + '/summary').expect(200)).body;
  const docs = async () => (await pm.get('/api/jobs/' + jobId + '/documents').expect(200)).body;
  const move = async (propertyId: string | null) => db.update(projects).set({ propertyId }).where(eq(projects.id, jobId));
  const today = async () => (await pm.get('/api/today').expect(200)).body.cards.find((c: { id: string }) => c.id === 'intake-matches');
  return { customerId, jobId, manager, pm, lifecycle, start, stage, summary, docs, move, today,
    a: a!.id, b: b!.id, foreign: foreign!.id, other: other!.id };
}

const path = (id: string) => '/api/intake/intakes/' + id;
const privatePath = (url: string) => '/api/public/intake/' + url.split('/i/')[1];
const confirmation = (intake: { version: number; site: { version: string } }, propertyId: string) =>
  ({ expectedVersion: intake.version, expectedSiteVersion: intake.site.version, propertyId, confirmed: true });

it('keeps earlier answers, encrypted credentials and authorization after a job moves, including when the ID stays the same', async () => {
  const f = await fixture();
  const id = await f.start();
  const url = path(id);
  const answers = { site_address: { value: '14 Willow Court, Media, PA' }, alarm_code: { value: 'site-a-secret' } };
  await f.pm.patch(url).send({ answers }).expect(200);
  await f.pm.patch(url).send({ customerId: null }).expect(409);
  await f.pm.patch(url).send({ customerId: f.other }).expect(409);
  const link = privatePath((await f.pm.post(url + '/link').expect(201)).body.url);
  expect((await request(app).get(link).expect(200)).body.answers).toMatchObject(answers);
  await request(app).patch(link).send({ answers: { site_address: { value: '22 Spruce Lane, Media, PA' } } }).expect(409);
  await db.update(properties).set({ address1: '14 WILLOW COURT.' }).where(eq(properties.id, f.a));
  await request(app).get(link).expect(200);
  expect((await f.summary()).counts.intakes).toBe(1);
  await f.move(f.b);
  await db.update(projects).set({ dtoolsStage: 'Installation' }).where(eq(projects.id, f.jobId));
  expect(await f.stage()).toMatchObject({ done: false, canConfirm: false });
  expect(await f.summary()).toMatchObject({ address: '22 Spruce Lane, Media, PA', counts: { intakes: 0 } });
  expect(await f.docs()).toMatchObject({ intakes: [], intakeReview: [{ id, state: 'previous' }] });
  expect(await f.today()).toMatchObject({ count: 1, items: [{ id: f.jobId }] });
  await request(app).get(link).expect(404);
  await request(app).patch(link).send({ answers: { alarm_code: null } }).expect(404);
  expect((await f.pm.get(url + '/link')).body.active).toBe(false);
  await f.pm.post(url + '/link').expect(409);
  await f.pm.patch(url).send({ answers: { site_address: null } }).expect(409);
  await f.pm.delete(url).expect(404);
  await f.pm.post(f.lifecycle + '/stages/intake/confirm').send({}).expect(409);
  expect((await f.pm.get(url)).body).toMatchObject({ answers, site: { state: 'previous', propertyId: f.a, currentId: f.b, priorAddress: '14 WILLOW COURT., Media, PA', canConfirm: false } });
  const viewer = await createUser({ role: 'technician', email: 'viewer@example.test' });
  await db.insert(userPermissionOverrides).values([{ userId: viewer.id, module: 'intake', level: 'view' }, { userId: viewer.id, module: 'crm', level: 'none' }]);
  const readOnly = await loggedIn(viewer.email);
  const history = await readOnly.get(url).expect(200);
  expect(history.body).toMatchObject({ secretsHidden: true, site: { state: 'previous', readOnly: true } });
  expect(history.text).not.toContain('site-a-secret');
  expect(history.text).not.toContain(f.b);
  expect(history.body.site.jobId).toBeUndefined();
  const current = await f.start();
  expect((await f.docs()).intakes).toMatchObject([{ id: current }]);
  expect((await f.stage()).done).toBe(true);
  expect(await f.today()).toBeUndefined();
  const currentLink = privatePath((await f.pm.post(path(current) + '/link').expect(201)).body.url);
  await db.update(properties).set({ address1: '30 Park Road' }).where(eq(properties.id, f.b));
  expect((await f.stage()).done).toBe(false);
  await request(app).get(currentLink).expect(404);
  await f.move(f.a);
  await request(app).get(link).expect(404);
  expect((await f.pm.get(url)).body.answers).toMatchObject(answers);
  expect(JSON.stringify(await db.select().from(auditLog))).not.toMatch(/site-a-secret|Willow Court|Spruce Lane/);
});

it('creates a single matching task, lets a manager choose an owned legacy site and rejects stale or conflicting reviews', async () => {
  const f = await fixture(true);
  const id = await f.start();
  const url = path(id);
  const read = async () => (await f.pm.get(url).expect(200)).body;
  const initial = await read();
  expect(initial.site).toMatchObject({ state: 'unresolved', canConfirm: true, currentId: null });
  expect(initial.site.choices.map((c: { id: string }) => c.id).sort()).toEqual([f.a, f.b].sort());
  expect(await f.today()).toMatchObject({ count: 1, items: [{ id: f.jobId }] });
  expect((await f.summary()).address).toBeNull();
  await f.pm.post(url + '/link').expect(409);
  await f.pm.post(f.lifecycle + '/stages/intake/confirm').send({}).expect(409);
  await f.pm.post(url + '/site').send(confirmation(initial, f.foreign)).expect(409);
  await f.pm.patch(url).send({ answers: { site_address: { value: '14 Willow Court, Media, PA' } } }).expect(200);
  await f.pm.post(url + '/site').send(confirmation(initial, f.a)).expect(409);
  const latest = await read();
  const correct = confirmation(latest, f.a);
  await f.pm.post(url + '/site').send({ ...correct, confirmed: false }).expect(400);
  const tech = await createUser({ role: 'technician', email: 'tech@example.test' });
  const field = await loggedIn(tech.email);
  expect((await field.get(url)).body.site.canConfirm).toBe(false);
  await field.post(url + '/site').send(correct).expect(403);
  await f.pm.post(url + '/site').send(confirmation(latest, f.b)).expect(409);
  expect((await read()).site.currentId).toBeNull();
  await db.update(properties).set({ city: 'Wayne' }).where(eq(properties.id, f.b));
  await f.pm.post(url + '/site').send(correct).expect(409);
  const updated = confirmation(await read(), f.a);
  await f.pm.post(url + '/site').send(updated).expect(200);
  await f.pm.post(url + '/site').send(updated).expect(409);
  expect((await read()).site).toMatchObject({ state: 'current', propertyId: f.a, currentId: f.a });
  expect((await f.stage()).done).toBe(true);
  expect(await f.today()).toBeUndefined();
  expect((await db.select().from(auditLog).where(eq(auditLog.action, 'intake.site_confirmed')))).toMatchObject([
    { actorUserId: f.manager.id, entityId: id, after: { propertyId: f.a, assignedJobSite: true } },
  ]);
});

it('preserves only proven job links at migration, leaves standalone access intact and requires new links on staff confirmation', async () => {
  const f = await fixture();
  const answers = { site_address: { value: '14 WILLOW COURT.  Media PA' } };
  const sealed = seal({ wifi_password: { value: 'fixture-secret' } });
  const link = async (name: string, form: Partial<typeof intakes.$inferInsert>) => {
    const [saved] = await db.insert(intakes).values({ name, customerId: f.customerId, coreProjectId: f.jobId, sealed, ...form }).returning();
    const token = randomUUID();
    await db.insert(intakeLinks).values({ intakeId: saved!.id, tokenHash: sha256(token) });
    return { id: saved!.id, url: '/api/public/intake/' + token };
  };
  const active = await link('Exact', { answers });
  const pending = await link('Pending', {});
  const held = await link('Different site', { answers: { site_address: { value: '22 Spruce Lane, Media, PA' } } });
  const other = await link('Foreign', { answers, customerId: f.other });
  const standalone = await link('Customer', { coreProjectId: null });
  const updates = readFileSync('migrations/0103_intake_properties.sql', 'utf8').split('--> statement-breakpoint')
    .filter(s => s.includes('UPDATE intake.intakes i SET'));
  expect(updates).toHaveLength(2);
  for (const update of updates) await db.execute(sql.raw(update));
  const links = await db.select().from(intakeLinks);
  expect(links).toHaveLength(5);
  expect(links.every(link => link.revokedAt === null)).toBe(true);
  await request(app).get(held.url).expect(404);
  await request(app).get(standalone.url).expect(200);
  expect((await request(app).get(active.url).expect(200)).body.answers.wifi_password.value).toBe('fixture-secret');
  const [unchanged] = await db.select().from(intakes).where(eq(intakes.id, active.id));
  expect(unchanged).toMatchObject({ propertyId: f.a, answers, sealed, version: 1 });
  await request(app).get(other.url).expect(404);
  await request(app).get(pending.url).expect(404);
  await request(app).patch(pending.url).send({ answers: { wifi_password: null } }).expect(404);
  const review = (await f.pm.get(path(pending.id)).expect(200)).body;
  expect(review.site).toMatchObject({ state: 'review', canConfirm: true, linkHeld: true });
  await f.pm.post(path(pending.id) + '/site').send(confirmation(review, f.a)).expect(200);
  await request(app).get(pending.url).expect(404);
  const fresh = privatePath((await f.pm.post(path(pending.id) + '/link').expect(201)).body.url);
  expect((await request(app).get(fresh).expect(200)).body.answers.wifi_password.value).toBe('fixture-secret');
  await request(app).get(active.url).expect(200);
  expect((await db.select().from(intakes).where(eq(intakes.id, pending.id)))[0]?.sealed).toBe(sealed);
  // The saved address now matches, but the held private token must not revive.
  await f.move(f.b);
  const reviewed = (await f.pm.get(path(held.id)).expect(200)).body;
  expect(reviewed.site).toMatchObject({ state: 'review', currentId: f.b });
  await request(app).get(held.url).expect(404);
  await request(app).patch(held.url).send({ answers: { wifi_password: null } }).expect(404);
  await f.pm.post(path(held.id) + '/site').send(confirmation(reviewed, f.b)).expect(200);
  await request(app).get(held.url).expect(404);
  await request(app).get(standalone.url).expect(200);
  expect(await db.select().from(notifications)).toEqual([]);
});

it('keeps confirmations site-specific and does not count a standalone form or different job at the same property', async () => {
  const f = await fixture();
  await db.delete(properties).where(eq(properties.id, f.b));
  await db.insert(intakes).values({ name: 'Client history', customerId: f.customerId });
  const [another] = await db.insert(projects).values({ name: 'Different job', propertyId: f.a, customerId: f.customerId }).returning();
  await f.pm.post('/api/lifecycle/jobs/' + another!.id + '/intake').send({}).expect(201);
  expect((await f.stage()).done).toBe(false);
  expect((await f.docs()).intakes).toEqual([]);
  await f.pm.post(f.lifecycle + '/stages/intake/confirm').send({}).expect(200);
  expect((await f.stage()).done).toBe(true);
  await db.update(properties).set({ address1: '33 Aspen Drive' }).where(eq(properties.id, f.a));
  expect(await f.stage()).toMatchObject({ done: false, canConfirm: true });
  await f.move(f.foreign);
  expect((await f.summary()).address).toBeNull();
  await f.pm.post(f.lifecycle + '/stages/intake/confirm').send({}).expect(409);
});

it('offers scoped MCP review for private matches only, hides addresses and never changes a job through a bot', async () => {
  const f = await fixture(true);
  const { mint } = await botTokens();
  const token = await mint(['core:read', 'intake:write', 'crm:write', 'projects:write']);
  const narrow = await mint(['core:read', 'intake:write']);
  const call = (bearer: string, name: string, args: object) =>
    request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + bearer).send(args);
  const get = async (id: string) => (await call(token, 'intake_get', { id }).expect(200)).body.result;
  expect((await listTools(token)).map(t => t.name)).toContain('intake_confirm_site');
  expect((await listTools(narrow)).map(t => t.name)).not.toContain('intake_confirm_site');
  const id = randomUUID();
  await call(token, 'intake_create', { requestId: id, jobId: f.jobId, name: 'Private form' }).expect(200);
  expect((await get(id)).site).toMatchObject({ state: 'unresolved', canConfirm: false });
  const mirror = (await f.pm.post('/api/agent/tools/intake_get').send({ id }).expect(200)).body.result;
  expect(mirror.site.canConfirm).toBe(false);
  expect(mirror.site.choices).toBeUndefined();
  const signedIn = (await f.pm.get(path(id)).expect(200)).body;
  await f.pm.post('/api/agent/tools/intake_confirm_site').send({ id, ...confirmation(signedIn, f.a) }).expect(409);
  expect((await call(narrow, 'intake_get', { id }).expect(200)).body.result.site.jobId).toBeUndefined();
  await call(narrow, 'core_today', { cards: ['intake-matches'] }).expect(403);
  expect((await call(token, 'core_today', { cards: ['intake-matches'] }).expect(200)).body.result.cards).toMatchObject([
    { id: 'intake-matches', items: [{ id: f.jobId }] },
  ]);
  await f.move(f.b);
  const review = await get(id);
  expect(review.site).toMatchObject({ state: 'review', currentId: f.b, canConfirm: true });
  expect(JSON.stringify(review)).not.toMatch(/Spruce Lane|Willow Court/);
  const command = { id, ...confirmation(review, f.b) };
  await call(narrow, 'intake_confirm_site', command).expect(403);
  await call(token, 'intake_confirm_site', { ...command, propertyId: f.a }).expect(409);
  await call(token, 'intake_confirm_site', { ...command, send: true }).expect(400);
  await call(token, 'intake_confirm_site', command).expect(200);
  await call(token, 'intake_confirm_site', command).expect(409);
  expect((await get(id)).site.state).toBe('current');
  for (const endpoint of [request(app).get(path(id)), request(app).post(path(id) + '/link'),
    request(app).patch(path(id)).send({ answers: { entry_code: null } }), request(app).delete(path(id))]) {
    await endpoint.set('Authorization', 'Bearer ' + token).expect(403);
  }
  await f.move(f.a);
  await call(token, 'intake_update', { id, name: 'Earlier form', expectedVersion: 2 }).expect(409);
  const restricted = await db.insert(intakes).values([
    { name: 'Sealed', coreProjectId: f.jobId, customerId: f.customerId, sealed: seal({ entry_code: { value: 'test-secret' } }) },
    { name: 'Previously shared', coreProjectId: f.jobId, customerId: f.customerId },
  ]).returning();
  await db.insert(intakeLinks).values({ intakeId: restricted[1]!.id, tokenHash: sha256(randomUUID()) });
  for (const row of restricted) {
    const detail = await get(row.id);
    if (row.id === restricted[1]!.id) expect(detail).toMatchObject({ shared: false, site: { linkHeld: true } });
    expect(detail.site.canConfirm).toBe(false);
    expect(JSON.stringify(detail)).not.toMatch(/test-secret|Willow Court/);
    const full = (await f.pm.get(path(row.id)).expect(200)).body;
    await call(token, 'intake_confirm_site', { id: row.id, ...confirmation(full, f.a) }).expect(409);
  }
  const list = (await call(token, 'intake_list', { jobId: f.jobId }).expect(200)).body.result.items;
  expect(list).toContainEqual(expect.objectContaining({ id, siteState: 'previous' }));
  expect(JSON.stringify(await db.select().from(auditLog))).not.toMatch(/Spruce Lane|Willow Court|test-secret/);
});

it('cannot race a private link past a simultaneous job reassignment', async () => {
  const f = await fixture();
  const id = await f.start();
  const [issued] = await Promise.all([f.pm.post(path(id) + '/link'), f.move(f.b)]);
  expect([201, 409]).toContain(issued.status);
  await f.move(f.a);
  if (issued.status === 201) await request(app).get(privatePath(issued.body.url)).expect(404);
  expect((await f.pm.get(path(id) + '/link').expect(200)).body.active).toBe(false);
});
