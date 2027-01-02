import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { PDFDocument, degrees } from 'pdf-lib';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connectAudits, connectMembers, connectPresence, connectReviewCopies, connectSessions, connectStrokes, customers,
  projects, properties, userPermissionOverrides } from '@shared/schema';
import { layoutPlanFiles, layoutPlans } from '@shared/schema/layout';
import { emptyDoc, type PlanDoc } from '@shared/layout/types';
import type { ViewKey, ViewRef } from '@shared/connect-views';
import { resetEnvCache } from '../../server/env';
import { jobIntakes } from '../../server/intake/sites';
import { loadPrincipal } from '../../server/access/permissions';
import { viewSources } from '../../server/connect/views';
import { setStorage } from '../../server/platform/files';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const ownerEmail = 'ben@example.test';
const managerEmail = 'mike@example.test';
const otherEmail = 'other@example.test';
const points = [{ x: .1, y: .8 }, { x: .73, y: .4 }];
const sync = (key: ViewKey) => ({ view: { ...key, roomId: null, zoom: 1, x: .5, y: .5 }, pointer: points[0] });

beforeEach(async () => {
  vi.stubEnv('CONNECT_ENABLED', 'true');
  vi.stubEnv('CONNECT_ALLOWED_EMAILS', [ownerEmail, managerEmail, otherEmail].join(','));
  vi.stubEnv('CONNECT_HOST_EMAILS', ownerEmail);
  vi.stubEnv('OUTBOUND_ENABLED', 'false');
  resetEnvCache();
  await resetDb();
});

afterEach(() => {
  setStorage(undefined);
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function fixture() {
  const host = await createUser({ role: 'admin', email: ownerEmail, name: 'Ben' });
  const manager = await createUser({ role: 'project_manager', email: managerEmail, name: 'Mike' });
  const [ben, mike] = await Promise.all([loggedIn(ownerEmail), loggedIn(managerEmail)]);
  const [customer] = await db.insert(customers).values({ displayName: 'Willow' }).returning();
  const [site] = await db.insert(properties).values({ customerId: customer.id, address1: '12 Willow Lane' }).returning();
  const [job, other] = await db.insert(projects).values(['Living room audio', 'Pool'].map(name => ({
    name, customerId: customer.id, propertyId: site.id,
  }))).returning();

  const pdf = await PDFDocument.create();
  pdf.addPage([900, 600]);
  pdf.addPage([600, 900]).setRotation(degrees(90));
  const bytes = Buffer.from(await pdf.save());
  const privateKey = 'layout/private/fixture';
  setStorage({
    kind: 'blob', get: async key => key === privateKey ? bytes : null,
    async put() { throw Error('Source modified'); }, async delete() { throw Error('Source modified'); },
    async signedReadUrl() { throw Error('A transferable URL was requested'); },
  });
  const fileId = randomUUID();
  const doc: PlanDoc = {
    ...emptyDoc(),
    floors: ['Main', 'Upstairs'].map((name, pageIndex) => ({
      id: 'f' + pageIndex, pageIndex, fileId, name, widthPt: 900, heightPt: 600, rotation: pageIndex * 90,
      legend: { x: 0, y: 0, scale: 1, visible: false },
    })),
    rooms: [{ id: 'r', floorId: 'f1', name: 'Loft', points: [[0, 0], [5, 5], [0, 5]] }],
  };
  const [plan] = await db.insert(layoutPlans).values({
    coreProjectId: job.id, version: 4, name: 'Ceiling speakers', doc, floorCount: 2,
  }).returning();
  await db.insert(layoutPlanFiles).values({ id: fileId, planId: plan.id, storageKey: privateKey, name: 'floor.pdf',
    status: 'ready', pageCount: 2, size: bytes.length });

  await db.execute(sql`insert into proposals.tenants (id,name,company,created_at,updated_at)
    values ('protech','Fixture','{}','','')`);
  await db.execute(sql`insert into proposals.clients (id,tenant_id,name,customer_id,rev,created_at,updated_at)
    values ('c','protech','Willow',${customer.id},1,'','')`);
  await db.execute(sql`insert into proposals.opportunities
    (id,tenant_id,client_id,name,core_project_id,stage,rev,created_at,updated_at)
    values ('op','protech','c','Audio',${job.id},'proposal',1,'',''),('op2','protech','c','Pool',${other.id},'proposal',1,'','')`);
  const content = JSON.stringify({
    scope: 'Confirm the four speaker locations.', laborRateCents: 9999,
    lines: [{ name: 'Ceiling speaker', model: 'CS-650', quantity: 4, location: 'Living room', costCents: 123456 },
      { name: 'Declined add-on', optional: true, selected: false }],
  });
  await db.execute(sql`insert into proposals.quotes
    (id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
    values ('q','protech','op','Q-101',2,'presented','',${content},7,'',''),
           ('q0','protech','op','Q-100',1,'presented','',${content},2,'',''),
           ('q2','protech','op2','Q-200',1,'open','',${content},6,'','')`);
  const sources: ViewRef[] = [
    { kind: 'layout', id: plan.id, version: 4 },
    { kind: 'proposal', id: 'q', version: 7 },
  ];
  const [session] = await db.insert(connectSessions).values({
    ownerId: host.id, ownerEmail, jobId: job.id, customerId: customer.id, propertyId: site.id,
    propertyKey: (await jobIntakes(db, job.id)).propertyKey!, requestId: randomUUID(), requestHash: 'fixture',
    purpose: 'Proposal review', call: 'ready', sources,
  }).returning();
  await db.insert(connectMembers).values([
    { sessionId: session.id, userId: host.id, email: host.email, role: 'owner' },
    { sessionId: session.id, userId: manager.id, email: manager.email, role: 'participant' },
  ]);
  const root = '/api/jobs/' + job.id + '/working-sessions/' + session.id + '/views';
  const key = { ...sources[0], pageId: 'f1' };
  const quoteKey = { ...sources[1], pageId: 'room-0-0' };
  return { root, job, other, host, manager, ben, mike, key, quoteKey, session, doc, plan, bytes };
}

it('resolves only current, exact-job sources, serves a rotated floor and withholds internal proposal fields', async () => {
  const { root, job, ben, mike, host, key, quoteKey, bytes } = await fixture();
  const principal = (await loadPrincipal(db, host.id))!;
  const sources = await viewSources(db, job.id, principal);
  expect(sources.map(s => s.id)).toEqual([quoteKey.id, key.id]);
  expect(await viewSources(db, job.id, { ...principal, via: 'token', scopes: ['*'] })).toEqual([]);
  const { body: index } = await ben.get(root).expect(200);
  expect(index.me).toEqual({ name: 'Ben', userId: host.id, style: 0 });
  expect(index.sources[0].pages.map((p: {name:string}) => p.name)).toEqual(['Main', 'Upstairs']);
  expect(index.sources[1]).toMatchObject({ label: 'Q-101 · v2 · Presented', version: 7 });
  const { body: proposal } = await ben.get(root + '/page').query(quoteKey).expect(200);
  expect(proposal).toEqual({ kind: 'proposal', scope: '', items: [{ model: 'CS-650', quantity: 4, description: 'Ceiling speaker' }] });
  expect((await ben.get(root + '/page').query({ ...quoteKey, pageId: 'scope-0' })).body.scope).toContain('four speaker');
  const { body: page } = await mike.get(root + '/page').query(key).expect(200);
  expect(page.doc.floors).toHaveLength(1);
  expect(page.doc.floors[0]).toMatchObject({ id: 'f1', pageIndex: 1, rotation: 90 });
  const file = await mike.get(root + '/file').query(key).expect(200);
  expect(file.headers['cache-control']).toContain('no-store');
  expect(file.headers.location).toBeUndefined();
  expect(file.body.equals(bytes)).toBe(true);
  await ben.get(root + '/file').query({ ...key, pageId: 'other' }).expect(404);
  await ben.get(root + '/file').query({ ...key, version: 5 }).expect(404);
  await ben.get(root + '/page').query({ ...quoteKey, id: 'q2' }).expect(404);
  await ben.get(root + '/file').query({ ...key, fileId: randomUUID() }).expect(400);
});

it('keeps navigation independent, remembers the offered room and drops stale or inaccessible pointers', async () => {
  const { root, ben, mike, key, quoteKey, manager, host } = await fixture();
  const first = { ...sync(key).view, roomId: 'r', x: .87, zoom: 2.75 };
  const showId = randomUUID();
  await mike.post(root + '/sync').send({ view: first, pointer: points[0], showId }).expect(200);
  const peer = async (k: ViewKey) => (await ben.post(root + '/sync').send(sync(k)).expect(200)).body.peers[0];
  expect(await peer(quoteKey)).toMatchObject({ name: 'Mike', style: 1, showId, showView: first, view: first, pointer: null });
  await mike.post(root + '/sync').send({ ...sync(key), showId }).expect(200);
  expect(await peer(key)).toMatchObject({ showView: first, view: sync(key).view, pointer: points[0] });
  await ben.post(root + '/sync').send({ ...sync(key), followingId: manager.id }).expect(200);
  await ben.post(root + '/sync').send({ ...sync(key), followingId: host.id }).expect(400);
  await ben.post(root + '/sync').send({ ...sync(key), pointer: { x: -1, y: 2 } }).expect(400);
  await ben.post(root + '/sync').send({ ...sync(key), keys: ['x'] }).expect(400);
  await mike.post(root + '/sync').send({ ...sync(key), view: { ...first, roomId: 'wrong-room' } }).expect(404);
  await db.update(connectPresence).set({ seenAt: new Date(Date.now() - 5000), shownAt: new Date(0) })
    .where(eq(connectPresence.userId, manager.id));
  expect(await peer(key)).toMatchObject({ showId: null, showView: null, pointer: null });
  await db.update(connectPresence).set({ seenAt: new Date(0) }).where(eq(connectPresence.userId, manager.id));
  expect(await peer(key)).toBeUndefined();
  await db.insert(userPermissionOverrides).values({ userId: manager.id, module: 'proposals', level: 'none' });
  await ben.post(root + '/sync').send({ ...sync(quoteKey), showId: randomUUID() }).expect(200);
  expect((await mike.post(root + '/sync').send(sync(key)).expect(200)).body.peers).toEqual([]);
  await mike.post(root + '/sync').send(sync(quoteKey)).expect(404);
  await mike.get(root + '/page').query(quoteKey).expect(404);
  // Remove access after a recent update. No lingering cursor or offer may be published.
  await mike.post(root + '/sync').send({ ...sync(key), showId: randomUUID() }).expect(200);
  await db.insert(userPermissionOverrides).values({ userId: manager.id, module: 'layout', level: 'none' });
  expect(await peer(key)).toBeUndefined();
  await db.delete(userPermissionOverrides).where(eq(userPermissionOverrides.userId, manager.id));
  await mike.post(root + '/sync').send(sync(key)).expect(200);
  vi.stubEnv('CONNECT_ALLOWED_EMAILS', ownerEmail);
  resetEnvCache();
  expect(await peer(key)).toBeUndefined();
  await mike.post(root + '/sync').send(sync(key)).expect(404);
});

it('serializes concurrent marks, scopes undo to the author and saves one immutable versioned review copy', async () => {
  const { root, ben, mike, host, manager, key, doc, plan } = await fixture();
  const mine = { key, points, requestId: randomUUID() };
  const theirs = { key, points: [...points].reverse(), requestId: randomUUID() };
  const stroke = (as: typeof ben, input: typeof mine) => as.post(root + '/stroke').send(input).expect(200);
  const [one, two, retry] = await Promise.all([stroke(ben, mine), stroke(mike, theirs), stroke(ben, mine)]);
  expect(one.body.id).toBe(retry.body.id);
  await ben.post(root + '/stroke').send({ ...mine, points: theirs.points }).expect(409);
  await mike.post(root + '/stroke').send({ ...theirs, userId: host.id }).expect(400);
  await ben.post(root + '/stroke').send({ ...mine, points: [{ x: 0, y: 1 }] }).expect(400);
  const { body: board } = await mike.post(root + '/sync').send(sync(key)).expect(200);
  expect(board.version).toBe(2);
  expect(board.strokes).toHaveLength(2);
  expect(board.strokes).toContainEqual({ id: one.body.id, userId: host.id, name: 'Ben', style: 0, points });
  expect(board.strokes).toContainEqual({ id: two.body.id, userId: manager.id, name: 'Mike', style: 1, points: theirs.points });
  expect((await ben.post(root + '/sync').send({ ...sync(key), knownVersion: 2 })).body.strokes).toBeUndefined();
  expect((await mike.post(root + '/sync').send(sync({ ...key, pageId: 'f0' }))).body.strokes).toEqual([]);
  const copy = { key, expectedVersion: 2, requestId: randomUUID() };
  await ben.post(root + '/copy').send({ ...copy, expectedVersion: 1 }).expect(409);
  const saved = await mike.post(root + '/copy').send(copy).expect(200);
  expect((await mike.post(root + '/copy').send(copy).expect(200)).body).toEqual(saved.body);
  expect(await db.select().from(connectReviewCopies)).toHaveLength(1);
  const undo = { key, strokeId: one.body.id };
  await mike.post(root + '/undo').send(undo).expect(403);
  await ben.post(root + '/undo').send(undo).expect(200);
  await ben.post(root + '/undo').send(undo).expect(200);
  await stroke(ben, mine);
  const reconnected = (await ben.post(root + '/sync').send(sync(key)).expect(200)).body;
  expect(reconnected).toMatchObject({ version: 3, strokes: [{ id: two.body.id }], copies: [{ id: saved.body.id }] });
  const { body: frozen } = await ben.get(root + '/copies/' + saved.body.id).expect(200);
  expect(frozen).toMatchObject({ userId: manager.id, key, strokes: board.strokes });
  expect((await db.select().from(layoutPlans).where(eq(layoutPlans.id, plan.id)))[0]).toMatchObject({ version: 4, doc });
  const audit = await db.select().from(connectAudits);
  expect(audit).toHaveLength(4);
  expect(JSON.stringify(audit)).not.toMatch(/points|speaker|private\/fixture/i);
  await ben.post(root.slice(0, -'/views'.length)).send({ kind: 'confirm_end', expectedVersion: 1 }).expect(200);
  expect(await db.select().from(connectStrokes)).toHaveLength(0);
  expect(await db.select().from(connectPresence)).toHaveLength(0);
  expect((await mike.get(root + '/copies/' + saved.body.id).expect(200)).body.strokes).toEqual(board.strokes);
});

it('refuses phone, bot and nonmembers, then enforces revocation and module changes across files, marks and history', async () => {
  const { ben, mike, root, key, host, manager, job, other, session } = await fixture();
  await createUser({ role: 'project_manager', email: otherEmail });
  const outsider = await loggedIn(otherEmail);
  await ben.post(root + '/stroke').send({ key, requestId: randomUUID(), points }).expect(200);
  const save = () => ({ key, requestId: randomUUID(), expectedVersion: 1 });
  const copy = await ben.post(root + '/copy').send(save()).expect(200);
  const copyUrl = root + '/copies/' + copy.body.id;
  const { body: auth } = await ben.post('/api/admin/tokens').send({
    userId: host.id, scopes: ['crm:read', 'layout:read'], name: 'Fixture access',
  }).expect(201);
  await request(app).get(root).set('Authorization', 'Bearer ' + auth.token).expect(403);
  await ben.get(root).set('Sec-CH-UA-Mobile', '?1').expect(403);
  await ben.get(copyUrl).set('User-Agent', 'iPhone').expect(403);
  await mike.get(root.replace(job.id, other.id)).expect(404);
  for (const person of [outsider, mike]) {
    if (person === mike) {
      await db.insert(userPermissionOverrides).values({ userId: manager.id, module: 'layout', level: 'view' });
      await mike.get(copyUrl).expect(200);
      await mike.post(root + '/copy').send(save()).expect(403);
      await db.update(userPermissionOverrides).set({ level: 'none' }).where(eq(userPermissionOverrides.userId, manager.id));
      expect((await mike.get(root).expect(200)).body.copies).toEqual([]);
    }
    await person.get(root + '/file').query(key).expect(404);
    await person.get(root + '/page').query(key).expect(404);
    await person.get(copyUrl).expect(404);
    await person.post(root + '/sync').send(sync(key)).expect(404);
    await person.post(root + '/stroke').send({ key, points, requestId: randomUUID() }).expect(404);
  }
  await db.delete(userPermissionOverrides).where(eq(userPermissionOverrides.userId, manager.id));
  await mike.get(copyUrl).expect(200);
  await db.update(connectMembers).set({ revokedAt: new Date() })
    .where(and(eq(connectMembers.userId, manager.id), eq(connectMembers.sessionId, session.id)));
  await mike.get(root).expect(404);
  await mike.get(copyUrl).expect(404);
  await mike.get(root + '/file').query(key).expect(404);
  await mike.post(root + '/sync').send(sync(key)).expect(404);
});

it('never moves marks to a newer Layout save, retains a private copy through disable, and denies reads after unlink', async () => {
  const { ben, mike, root, key, plan, doc, other, quoteKey } = await fixture();
  await mike.post(root + '/stroke').send({ key, requestId: randomUUID(), points }).expect(200);
  const saved = await mike.post(root + '/copy').send({ key, requestId: randomUUID(), expectedVersion: 1 }).expect(200);
  const copyUrl = root + '/copies/' + saved.body.id;
  const next = { ...doc, rooms: [] };
  await db.update(layoutPlans).set({ doc: next, version: plan.version + 1 }).where(eq(layoutPlans.id, plan.id));
  await ben.post(root + '/sync').send(sync(key)).expect(409);
  await ben.post(root + '/stroke').send({ key, points, requestId: randomUUID() }).expect(409);
  const { body: updated } = await ben.get(root).expect(200);
  expect(updated.stale).toBe(true);
  expect(updated.sources[0]).toMatchObject({ readOnly: true, canSave: false, version: 4 });
  expect((await ben.get(root + '/page').query(key).expect(200)).body.doc.rooms[0].name).toBe('Loft');
  await ben.get(root + '/page').query({ ...key, version: 5 }).expect(404);
  vi.stubEnv('CONNECT_ENABLED', 'false');
  resetEnvCache();
  const { body: history } = await ben.get(root).expect(200);
  expect(history.live).toBe(false);
  expect(history.sources).toHaveLength(1);
  expect(history.sources[0].pages).toHaveLength(1);
  await ben.get(copyUrl).expect(200);
  await ben.get(root + '/file').query(key).expect(200);
  await ben.get(root + '/page').query(quoteKey).expect(404);
  await ben.post(root + '/sync').send(sync(quoteKey)).expect(409);
  await db.update(layoutPlanFiles).set({ status: 'uploading' }).where(eq(layoutPlanFiles.planId, plan.id));
  expect((await ben.get(root).expect(200)).body.copies).toEqual([]);
  await ben.get(copyUrl).expect(404);
  await db.update(layoutPlanFiles).set({ status: 'ready' }).where(eq(layoutPlanFiles.planId, plan.id));
  await db.update(layoutPlans).set({ coreProjectId: other.id }).where(eq(layoutPlans.id, plan.id));
  await ben.get(copyUrl).expect(404);
  await ben.get(root + '/file').query(key).expect(404);
  expect((await ben.get(root).expect(200)).body.copies).toEqual([]);
});

it('freezes only reviewed proposal fields, blocks superseded drafts and checks both client and job links', async () => {
  const { ben, mike, root, quoteKey, other, job } = await fixture();
  await ben.post(root + '/stroke').send({ key: quoteKey, requestId: randomUUID(), points }).expect(200);
  const copy = await ben.post(root + '/copy').send({ key: quoteKey, requestId: randomUUID(), expectedVersion: 1 }).expect(200);
  const [record] = await db.select().from(connectReviewCopies);
  expect(JSON.stringify(record.sourcePage)).not.toMatch(/costCents|laborRate|123456|9999/);
  const copyUrl = root + '/copies/' + copy.body.id;
  await db.execute(sql`update proposals.quotes set rev = 8, content = '{"lines":[]}' where id='q'`);
  await mike.post(root + '/sync').send(sync(quoteKey)).expect(409);
  expect((await mike.get(root + '/page').query(quoteKey).expect(200)).body.items[0].model).toBe('CS-650');
  await db.execute(sql`update proposals.opportunities set core_project_id = ${other.id} where id='op'`);
  await mike.get(copyUrl).expect(404);
  await db.execute(sql`update proposals.opportunities set core_project_id = ${job.id} where id='op'`);
  await db.execute(sql`update proposals.clients set customer_id = null where id='c'`);
  await mike.get(copyUrl).expect(404);
  await mike.get(root + '/page').query(quoteKey).expect(404);
});

it('rechecks access after a slow private file read before returning any PDF bytes', async () => {
  const { mike, root, key, bytes, manager } = await fixture();
  setStorage({
    kind: 'local',
    async get() {
      await db.insert(userPermissionOverrides).values({ userId: manager.id, module: 'layout', level: 'none' });
      return bytes;
    },
    async put() { throw Error('Source modified'); },
    async delete() { throw Error('Source modified'); },
  });
  const file = await mike.get(root + '/file').query(key).expect(404);
  expect(file.headers['content-type']).not.toContain('application/pdf');
  expect(file.headers['cache-control']).toContain('no-store');
});

it('retains only the reviewed sheet after promotion and omits private marker links from live and saved pages', async () => {
  const { ben, mike, root, key, plan, doc, host, job } = await fixture();
  doc.devices.push({ id: 'd', type: 'tv', floorId: 'f1', label: 'TV', size: 1, x: 15, y: 10, rot: 0, stretchY: 2,
    note: 'Private note', photoIds: [randomUUID()], mediaBoxId: randomUUID(), mediaBoxVersion: 1,
    equipment: [{ itemId: 'private', unit: 1, role: 'primary', revision: 'a'.repeat(32) }] });
  await db.update(layoutPlans).set({ doc }).where(eq(layoutPlans.id, plan.id));
  const page = await mike.get(root + '/page').query(key).expect(200);
  expect(page.body.doc.devices[0]).toMatchObject({ label: 'TV', stretchY: 2 });
  expect(page.text).not.toMatch(/mediaBox|photoIds|equipment|Private note/);
  await mike.post(root + '/stroke').send({ key, requestId: randomUUID(), points }).expect(200);
  const saved = await mike.post(root + '/copy').send({ key, requestId: randomUUID(), expectedVersion: 1 }).expect(200);
  const [copy] = await db.select().from(connectReviewCopies);
  expect(JSON.stringify(copy.sourcePage)).not.toMatch(/mediaBox|photoIds|equipment|Private note/);
  await db.update(layoutPlans).set({ version: 5, status: 'previous', issued: true }).where(eq(layoutPlans.id, plan.id));
  const principal = (await loadPrincipal(db, host.id))!;
  expect((await viewSources(db, job.id, principal)).some(s => s.id === plan.id)).toBe(false);
  await ben.post(root + '/sync').send(sync(key)).expect(409);
  await ben.post(root + '/stroke').send({ key, requestId: randomUUID(), points }).expect(409);
  await ben.get(root + '/copies/' + saved.body.id).expect(200);
  await ben.get(root + '/file').query(key).expect(200);
  const history = await ben.get(root + '/page').query(key).expect(200);
  expect(history.body).toEqual(page.body);
  await ben.get(root + '/page').query({ ...key, pageId: 'f0' }).expect(409);
});
