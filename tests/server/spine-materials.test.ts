import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, customers, matchReviews, projects, properties, userPermissionOverrides } from '@shared/schema';
import { projects as materials } from '@shared/schema/projects';
import { runJob } from '../../server/platform/jobs';
import { setProposalsContext } from '../../server/proposals';
import { loadJob, loadJobs } from '../../server/purchasing/context';
import { autoLinkJobs } from '../../server/spine/links';
import { materialsConflict } from '../../server/spine/materials-match';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const links = (id: string) => '/api/jobs/links/projects/' + id;
const reviews = '/api/jobs/link-review';
const pick = (id: string) => reviews + '/' + id + '/resolve';
const dismiss = (id: string) => reviews + '/' + id + '/dismiss';

beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
});

async function people() {
  const owner = await createUser({ email: 'planner@example.test', role: 'admin' });
  const admin = await loggedIn(owner.email);
  const [customer] = await db.insert(customers).values({ displayName: 'Sample residence', email: 'sample@example.test' }).returning();
  const [job] = await db.insert(projects).values({
    name: 'Theater', customerId: customer!.id, number: 'P-78', dtoolsId: 'job-78', dtoolsStage: 'Deposit Paid',
  }).returning();
  return { owner, admin, customer: customer!, job: job! };
}

async function list(values: Partial<typeof materials.$inferInsert> = {}) {
  const [row] = await db.insert(materials).values({ name: 'Materials', ...values }).returning();
  return row!;
}

async function current(id: string) {
  const [row] = await db.select().from(materials).where(eq(materials.id, id));
  return row!.coreProjectId;
}

it('Match again cannot give an import another job’s acceptance through a shared number or title', async () => {
  const { admin, job, customer } = await people();
  const common = { name: job.name, clientName: customer.displayName };
  const byNumber = await list({ ...common, dtoolsProjectId: 'other-1', dtoolsProjectNumber: job.number });
  const byTitle = await list({ ...common, dtoolsProjectId: 'other-2' });
  const wrongNumber = await list({ ...common, dtoolsProjectId: job.dtoolsId, dtoolsProjectNumber: 'P-79' });
  const wrongTitleFallback = await list({ ...common, dtoolsProjectNumber: 'P-80' });
  const freeText = await list({ name: 'Review P-78 parts' });
  expect((await loadJob(db, byNumber.id))?.accepted).toBe(false);
  const matched = await admin.post(reviews + '/run').expect(200);
  expect((await loadJob(db, byNumber.id))?.accepted).toBe(false);
  expect(await loadJobs(db)).toEqual([]);
  expect(matched.body.projects).toMatchObject({ linked: 0, toReview: 5 });
  const { items, jobs } = (await admin.get(reviews + '/items').expect(200)).body;
  expect(items).toHaveLength(5);
  expect(jobs).toEqual([]);
  for (const row of [byNumber, byTitle, wrongNumber, wrongTitleFallback, freeText])
    expect(await current(row.id)).toBeNull();
  for (const row of [byNumber, byTitle, wrongNumber, wrongTitleFallback]) {
    const review = items.find((i: { sourceRef: string }) => i.sourceRef === row.id);
    await admin.post(pick(review.id)).send({ coreProjectId: job.id, expectedVersion: review.version }).expect(409);
    await admin.put(links(row.id)).send({ coreProjectId: job.id }).expect(409);
  }
  expect((await admin.get(reviews + '/items')).body.counts.pending).toBe(5);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'job_links.set'))).toHaveLength(0);
});

it('the scheduled matcher holds conflicting IDs, customers, confirmed sites and inactive lists, preserving safe legacy matches', async () => {
  const { job, customer } = await people();
  const [site] = await db.insert(properties).values({ customerId: customer.id, address1: '17 Pine Rd.', city: 'Media' }).returning();
  await db.insert(properties).values({ customerId: customer.id, address1: '22 Elm Rd', isBilling: true });
  await db.update(projects).set({ propertyId: site!.id }).where(eq(projects.id, job.id));
  const number = { dtoolsProjectNumber: job.number };
  const conflicts = [
    await list({ ...number, dtoolsProjectId: 'different-source' }),
    await list({ ...number, clientName: 'Other residence' }),
    await list({ ...number, siteAddress: '22 Elm Rd' }),
    await list({ ...number, status: 'On Hold' }),
    await list({ ...number, status: 'Complete' }),
    await list({ ...number, status: 'Archived' }),
  ];
  const clean = [
    await list({ dtoolsProjectId: job.dtoolsId }),
    await list({ dtoolsProjectNumber: ' p-78 ' }),
    await list({ ...number, clientName: ' SAMPLE   residence ', siteAddress: '17 Pine Rd Media' }),
    await list({ name: job.name, clientName: customer.displayName }),
  ];
  const scheduled = await runJob(db, 'spine-auto-link');
  expect(scheduled.status, scheduled.detail).toBe('ok');
  for (const source of conflicts) expect(await current(source.id)).toBeNull();
  for (const source of clean) expect(await current(source.id)).toBe(job.id);
  expect(JSON.parse(scheduled.detail!).links.projects).toMatchObject({ linked: clean.length, toReview: conflicts.length });
});

it('recognizes postal spellings without guessing across unit, street, state, ZIP or unresolved site notes', () => {
  const site = (address: string) => ({ address, customerName: 'Smith', dtoolsId: null, number: null });
  for (const [first, second] of [
    ['152 S Pine St, Philadelphia, PA 19147', '152 S Pine St, Philadelphia, Pennsylvania 19147'],
    ['21 First Ave., Unit B, Philadelphia, PA 19143', '21 First Avenue, Unit B, Philadelphia, Pennsylvania 19143'],
    ['33 Green Road, Bryn Mawr, PA 19010', '33 Green Road, Bryn Mawr, Pennsylvania 19010'],
    ['55 Maple Rd\nTrenton, NJ\n08608', '55 Maple Road, Trenton, New Jersey 08608'],
    ['66 Green Dr., Dover, DE 19901-1234', '66 Green Drive, Dover, Delaware 19901-1234'],
    ['77 Hill Ave, Narberth, PA 19072, USA', '77 Hill Avenue, Narberth, Pennsylvania 19072'],
  ] as const) expect(materialsConflict(site(first), site(second))).toBeNull();
  const job = site('17 Oak Street, Unit 4, Media, Pennsylvania 19063');
  for (const address of [
    '18 Oak St, Unit 4, Media, PA 19063', '17 Oak St, Unit 5, Media, PA 19063',
    '17 Oak St, Media, PA 19063', '17 Oak St, Unit 4, Media, NJ 19063',
    '17 Oak St, Unit 4, Media, PA 19064', '17 Oak St, Unit 4, Media, PA',
    '17 Oak St, Unit 4, Media, PA 19063 (verify 19 Oak)', '17 Oak St, Unit 4, Philadelphia, PA 19063',
    '17 Oak St, Unit 4, Media, PA 19063, Canada',
  ]) expect(materialsConflict(site(address), job)).toBe('site');
  expect(materialsConflict(site('17 St Lane, Media, PA 19063'), site('17 Street Lane, Media, PA 19063'))).toBe('site');
});

it('checks a proposed materials link for an admin without writing or approving it and rechecks before saving', async () => {
  const { owner, admin, job, customer } = await people();
  const manager = await createUser({ email: 'manager@example.test', role: 'project_manager' });
  // Legacy jobs with a single nonbilling site may have no explicit property assignment.
  await db.insert(properties).values({ customerId: customer.id, address1: '17 Pine Avenue', city: 'Media',
    state: 'Pennsylvania', postalCode: '19063', isBilling: false });
  const siteAddress = '17 Pine Ave, Media, PA 19063';
  const source = await list({ clientName: customer.displayName, name: job.name, siteAddress });
  const existing = await list({ coreProjectId: job.id });
  const args = { module: 'projects', recordId: source.id, proposedJobId: job.id };
  const mint = async (userId: string, scopes = ['crm:read', 'projects:read']) => 'Bearer ' + (await admin.post('/api/admin/tokens')
    .send({ userId, scopes, name: 'Check a list' }).expect(201)).body.token;
  const full = await mint(owner.id);
  const call = (auth: string, input: object = args) => request(app).post('/api/agent/tools/crm_job_link')
    .set('Authorization', auth).send(input);
  await call(await mint(manager.id)).expect(403);
  await call(await mint(owner.id, ['crm:read'])).expect(403);
  const response = await request(app).post('/mcp').set('Authorization', full).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'crm_job_link', arguments: args } }).expect(200);
  expect(JSON.parse(response.body.result.content[0].text)).toMatchObject({
    coreProjectId: null, preflight: { jobId: job.id, conflict: null, otherLists: 1 },
  });
  expect(response.text).not.toContain('Pine');
  expect((await call(full, { ...args, recordId: existing.id }).expect(200)).body.result.preflight.otherLists).toBe(0);
  expect(await current(source.id)).toBeNull();
  expect(await db.select().from(matchReviews)).toHaveLength(0);
  await db.update(materials).set({ siteAddress: siteAddress + ' (verify 19)' }).where(eq(materials.id, source.id));
  expect((await call(full).expect(200)).body.result.preflight.conflict).toBe('site');
  const blocked = await admin.put(links(source.id)).send({ coreProjectId: job.id }).expect(409);
  expect(blocked.body).toMatchObject({ code: 'site', error: expect.stringContaining('installation address') });
  expect(await current(source.id)).toBeNull();
  await db.update(materials).set({ siteAddress }).where(eq(materials.id, source.id));
  await admin.put(links(source.id)).send({ coreProjectId: job.id }).expect(200);
  expect(await current(source.id)).toBe(job.id);
});

it('protects both sides of a native sale even when a second list shares its customer and title', async () => {
  const { admin, job, customer } = await people();
  const { quoteId } = (await admin.post('/api/proposals/os/proposals')
    .send({ customerId: customer.id, name: 'Study audio' }).expect(201)).body;
  const { revision } = (await admin.get('/api/proposals/workspace').expect(200)).body;
  await admin.post('/api/proposals/workspace').send({ revision, command: { type: 'quote.save', quoteId, patch: {
    lines: [{ id: 'sp', name: 'Speaker', quantity: 1, priceCents: 40000, laborHours: 1, location: 'Study' }],
  } } }).expect(200);
  const expectedFingerprint = (await admin.get('/api/proposals/proposals?quoteId=' + quoteId)).body.current.fingerprint;
  const { publication } = (await admin.post('/api/proposals/proposals')
    .send({ quoteId, expectedFingerprint, action: 'present' }).expect(201)).body;
  await admin.post('/api/proposals/proposals/' + publication.id + '/accept')
    .send({ expectedFingerprint, acknowledgeOffline: true, approverName: 'Sample', note: 'Approved in person' }).expect(200);
  const [sale] = (await db.execute<{ job: string; list: string }>(sql`select core_project_id as job, materials_project_id as list
    from proposals.job_handoffs where quote_id=${quoteId}`)).rows;
  const duplicate = await list({ name: 'Study audio', clientName: customer.displayName, dtoolsProjectId: 'unrelated' });
  expect((await autoLinkJobs(db, ['projects'])).projects).toMatchObject({ alreadyLinked: 1, linked: 0, toReview: 1 });
  expect((await loadJob(db, duplicate.id))?.accepted).toBe(false);
  const [review] = (await admin.get(reviews + '/items')).body.items;
  expect(review).toMatchObject({ sourceRef: duplicate.id, reason: 'handoff' });
  await admin.post(pick(review.id)).send({ coreProjectId: sale!.job, expectedVersion: review.version }).expect(409);
  await admin.put(links(duplicate.id)).send({ coreProjectId: sale!.job }).expect(409);
  await admin.put(links(sale!.list)).send({ coreProjectId: job.id, expectedCoreProjectId: sale!.job }).expect(409);
  expect(await current(sale!.list)).toBe(sale!.job);
  expect(await current(duplicate.id)).toBeNull();
});

it('serializes competing attachments, audits one winner and permits an informed change or unlink', async () => {
  const { admin, job } = await people();
  const [other] = await db.insert(projects).values({ name: 'Other room' }).returning();
  const source = await list();
  const path = links(source.id);
  const ids = [job.id, other!.id];
  const attempts = await Promise.all(ids.map(coreProjectId => admin.put(path).send({ coreProjectId, expectedCoreProjectId: null })));
  expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
  const saved = ids[attempts.findIndex(r => r.status === 200)]!;
  const next = ids.find(id => id !== saved)!;
  expect(await current(source.id)).toBe(saved);
  await admin.put(path).send({ coreProjectId: next }).expect(409);
  await admin.put(path).send({ coreProjectId: null, expectedCoreProjectId: next }).expect(409);
  const actions = await db.select().from(auditLog).where(eq(auditLog.action, 'job_links.set'));
  expect(actions).toHaveLength(1);
  expect(actions[0]).toMatchObject({ before: null, after: saved });
  await admin.put(path).send({ coreProjectId: next, expectedCoreProjectId: saved }).expect(200);
  await admin.put(path).send({ coreProjectId: null, expectedCoreProjectId: next }).expect(200);
  await db.update(materials).set({ dtoolsProjectNumber: job.number }).where(eq(materials.id, source.id));
  expect((await autoLinkJobs(db, ['projects'])).projects.leftAlone).toBe(1);
  expect(await current(source.id)).toBeNull();
});

it('requires a current review for resolution or dismissal and cannot replace a separately saved link', async () => {
  const { admin, job } = await people();
  const source = await list();
  const review = async () => (await admin.get(reviews + '/items').expect(200)).body.items[0];
  await autoLinkJobs(db, ['projects']);
  const { id, version } = await review();
  expect(version).toMatch(/^[0-9a-f]{64}$/);
  await db.update(materials).set({ name: 'Other list' }).where(eq(materials.id, source.id));
  await autoLinkJobs(db, ['projects']);
  for (const expectedVersion of [undefined, version]) {
    await admin.post(pick(id)).send({ expectedVersion, coreProjectId: job.id }).expect(409);
    await admin.post(dismiss(id)).send({ expectedVersion }).expect(409);
  }
  const expectedVersion = (await review()).version;
  const [other] = await db.insert(projects).values({ name: 'Already assigned' }).returning();
  await db.update(materials).set({ coreProjectId: other!.id }).where(eq(materials.id, source.id));
  await admin.post(pick(id)).send({ expectedVersion, coreProjectId: job.id }).expect(409);
  await admin.post(dismiss(id)).send({ expectedVersion }).expect(409);
  expect(await current(source.id)).toBe(other!.id);
  expect((await review()).version).toBe(expectedVersion);
});

it('a dismissal and automatic match cannot both win the same review', async () => {
  const { admin, job } = await people();
  const source = await list();
  await autoLinkJobs(db, ['projects']);
  const [review] = (await admin.get(reviews + '/items')).body.items;
  await db.update(materials).set({ dtoolsProjectNumber: job.number }).where(eq(materials.id, source.id));
  const [decision, run] = await Promise.all([
    admin.post(dismiss(review.id)).send({ expectedVersion: review.version }),
    autoLinkJobs(db, ['projects']),
  ]);
  const [saved] = await db.select().from(matchReviews).where(eq(matchReviews.id, review.id));
  const linked = run.projects.linked === 1;
  expect(decision.status).toBe(linked ? 409 : 200);
  expect(saved?.status).toBe(linked ? 'resolved' : 'dismissed');
  expect(await current(source.id)).toBe(linked ? job.id : null);
});

it('scopes Match again and review data to accessible sources, retaining authorized staff choices and no raw token writes', async () => {
  const { admin, owner, job } = await people();
  const manager = await createUser({ email: 'manager@example.test', role: 'project_manager' });
  await db.insert(userPermissionOverrides).values([
    { userId: manager.id, module: 'crm', level: 'manage' },
    { userId: manager.id, module: 'projects', level: 'none' },
  ]);
  const limited = await loggedIn(manager.email);
  const pending = await list({ name: 'Private list' });
  await autoLinkJobs(db, ['projects']);
  const [review] = (await admin.get(reviews + '/items')).body.items;
  const { id, version: expectedVersion } = review;
  const automatic = await list({ dtoolsProjectNumber: job.number });
  expect((await limited.get(reviews + '/items').expect(200)).body).toMatchObject({
    items: [], jobs: [], counts: { pending: 0, resolved: 0, dismissed: 0 },
  });
  expect((await limited.post(reviews + '/run').expect(200)).body.projects).toBeUndefined();
  expect(await current(automatic.id)).toBeNull();
  await limited.post(pick(id)).send({ coreProjectId: job.id, expectedVersion }).expect(403);
  await limited.post(dismiss(id)).send({ expectedVersion }).expect(403);
  await limited.put(links(pending.id)).send({ coreProjectId: job.id }).expect(403);
  const token = async (scopes: string[]) => 'Bearer ' + (await admin.post('/api/admin/tokens')
    .send({ userId: owner.id, name: 'Review test', scopes }).expect(201)).body.token;
  const narrow = await token(['crm:write']);
  await request(app).get(links(pending.id)).set('Authorization', narrow).expect(403);
  await request(app).get(links(pending.id)).set('Authorization', await token(['projects:read'])).expect(403);
  await request(app).get(reviews + '/items').set('Authorization', narrow).expect(403);
  const broad = await token(['crm:write', 'projects:write']);
  for (const path of [reviews + '/run', pick(id), dismiss(id)])
    await request(app).post(path).set('Authorization', broad).send({ coreProjectId: job.id, expectedVersion }).expect(403);
  await request(app).put(links(pending.id)).set('Authorization', broad).send({ coreProjectId: job.id }).expect(403);
  await db.update(userPermissionOverrides).set({ level: 'view' }).where(eq(userPermissionOverrides.module, 'projects'));
  await limited.post(pick(id)).send({ expectedVersion, coreProjectId: job.id }).expect(200);
  expect(await current(pending.id)).toBe(job.id);
  const ignored = await list();
  await autoLinkJobs(db, ['projects']);
  const [other] = (await limited.get(reviews + '/items')).body.items;
  await limited.post(dismiss(other.id)).send({ expectedVersion: other.version }).expect(200);
  await db.update(materials).set({ dtoolsProjectNumber: job.number }).where(eq(materials.id, ignored.id));
  expect((await autoLinkJobs(db, ['projects'])).projects.leftAlone).toBe(1);
  expect(await current(ignored.id)).toBeNull();
});
