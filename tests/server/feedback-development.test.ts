import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, auditLog, feedbackDevelopment as jobs, notifications, staffFeedback } from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { claimDevelopment, reportDevelopment } from '../../server/core/feedback-development';
import * as proof from '../../server/core/feedback-proof';
import { agent, app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const url = '/api/admin/feedback-development';
const body = { app: 'Projects', message: 'Show project rooms in search results.' };
const demoSha = 'd'.repeat(40);
const productionSha = 'c'.repeat(40);

async function setup() {
  const owner = await createUser({ email: 'admin@e2e.test', role: 'admin' });
  const session = await loggedIn(owner.email);
  const submit = async () => (await session.post('/api/feedback').send(body).expect(201)).body.id as string;
  const view = async (id: string) => {
    const r = await session.get(url + '?ids=' + id).expect(200);
    expect(r.headers['cache-control']).toContain('no-store');
    return r.body.items[id];
  };
  const input = async (id: string, action = 'build') => ({
    clientId: randomUUID(), action, feedbackId: id, revision: (await view(id)).revision, instructions: 'Keep the result compact.',
  });
  const enqueue = async (id: string, action = 'build') => (await session.post(url).send(await input(id, action)).expect(200)).body.jobId;
  const mint = async (name = 'Codex · ProTech OS', issuer = session) => {
    const token = (await issuer.post('/api/admin/tokens').send({ name, userId: owner.id, scopes: ['core:read'] }).expect(201)).body;
    const principal = { ...await loadPrincipal(db, owner.id, 'token'), scopes: ['core:read'], tokenName: name, tokenId: token.id };
    const req = { principal, headers: {}, socket: {} } as Request;
    return {
      id: token.id, token: token.token as string, req,
      claim: async () => (await claimDevelopment(db, req, randomUUID())).job,
      report: (data: Parameters<typeof reportDevelopment>[2]) => reportDevelopment(db, req, data),
    };
  };
  return { owner, session, mint, submit, enqueue, input, view };
}

it('limits approval and private history to the signed-in owner, including for other admins and as-owner tokens', async () => {
  const { session, mint, submit, enqueue, input } = await setup();
  const admin = await loggedIn((await createUser({ email: 'second@example.test', role: 'admin' })).email);
  const pm = await loggedIn((await createUser({ email: 'pm@example.test', role: 'project_manager' })).email);
  const id = await submit();
  const decision = await input(id);
  await agent().get(url).expect(401);
  await pm.get(url).expect(403);
  await pm.post(url).send(decision).expect(403);
  await admin.post(url).send(decision).expect(403);
  await session.post(url).send(decision).expect(409);
  await session.get(url + '?ids=oops').expect(400);
  await session.get(url + '?ids=' + Array(101).fill(id).join(',')).expect(400);
  await session.post(url).send({ ...decision, ownerId: randomUUID() }).expect(400);
  await session.post(url).send({ ...decision, instructions: 'x'.repeat(4001) }).expect(400);
  expect((await session.get(url).expect(200)).body).toEqual({ owner: true, connected: false, items: {} });
  const fake = await mint(undefined, admin);
  await session.post(url).send(decision).expect(409);
  await expect(fake.claim()).rejects.toMatchObject({ status: 403 });
  await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, fake.id));
  const worker = await mint();
  await request(app).post(url).set('Authorization', 'Bearer ' + worker.token).send(decision).expect(403);
  await request(app).get(url).set('Authorization', 'Bearer ' + worker.token).expect(403);
  expect(await worker.claim()).toBeNull();
  await enqueue(id);
  expect((await admin.get(url + '?ids=' + id).expect(200)).body).toEqual({ owner: false, connected: false, items: {} });
  await mint();
  await expect(worker.claim()).rejects.toMatchObject({ status: 403 });
  await session.post(url).send(await input(await submit())).expect(409);
});

it('returns plans and blocked requests to the owner inbox without revealing developer activity to others', async () => {
  const { session, submit, mint, enqueue, view } = await setup();
  const worker = await mint();
  const admin = await loggedIn((await createUser({ email: 'peer@example.test', role: 'admin' })).email);
  const inbox = '/api/admin/feedback';
  const needsReview = async () => (await session.get(inbox + '?reviewed=false').expect(200)).body;
  const feedbackId = await submit();
  await enqueue(feedbackId, 'plan');
  const other = await submit();
  expect(await needsReview()).toMatchObject({ total: 2, unreviewed: 1, items: [{ id: other }] });
  const plan = (await worker.claim())!;
  const ready = { id: plan.id, lease: plan.lease, status: 'planned' as const, threadId: randomUUID(), summary: 'Plan details' };
  await worker.report(ready);
  expect(await needsReview()).toMatchObject({ total: 2, unreviewed: 2, items: [
    { id: feedbackId, reviewed: false, activityAt: (await view(feedbackId)).latest.updatedAt }, { id: other },
  ] });
  expect((await session.get('/api/feedback/' + feedbackId)).body.reviewed).toBe(false);
  const peer = (await admin.get(inbox + '?reviewed=true').expect(200)).body;
  expect(peer).toMatchObject({ unreviewed: 1, items: [{ id: feedbackId, reviewed: true }] });
  expect(peer.items[0].activityAt).toBe(peer.items[0].createdAt);
  expect(JSON.stringify(peer)).not.toContain(ready.summary);
  await session.patch(inbox + '/' + feedbackId).send({ reviewed: true }).expect(200);
  await worker.report(ready);
  expect(await needsReview()).toMatchObject({ unreviewed: 1, items: [{ id: other }] });
  await enqueue(feedbackId, 'build');
  const build = (await worker.claim())!;
  await worker.report({ id: build.id, lease: build.lease, status: 'blocked', summary: 'Which screen?' });
  expect(await needsReview()).toMatchObject({ unreviewed: 2, items: [{ id: feedbackId }, { id: other }] });
});

it('saves a feature once without scheduling it and a decline never starts a worker', async () => {
  const { session, mint, view, input } = await setup();
  const data = { ...body, clientId: randomUUID(), action: 'create' };
  const create = () => session.post(url).send(data).expect(200);
  const [a, b] = await Promise.all([create(), create()]);
  expect(a.body).toEqual(b.body);
  const id = a.body.feedbackId;
  expect(await db.select().from(staffFeedback)).toHaveLength(1);
  expect((await view(id)).latest).toBeNull();
  await session.post(url).send({ ...data, message: 'A different request.' }).expect(409);
  await session.post(url).send({ ...data, app: 'https://example.test' }).expect(400);
  await session.post(url).send({ ...data, message: '   ' }).expect(400);
  await session.post(url).send({ ...await input(id), clientId: data.clientId }).expect(409);
  await session.post(url).send(await input(id, 'decline')).expect(200);
  expect((await view(id)).latest).toMatchObject({ status: 'declined' });
  expect((await session.get('/api/admin/feedback')).body.items[0].reviewed).toBe(true);
  expect(await (await mint()).claim()).toBeNull();
  expect(await db.select().from(notifications)).toHaveLength(0);
});

it('rejects stale approvals and captures only the replies visible when the owner approved', async () => {
  const { session, mint, submit, view, input } = await setup();
  const worker = await mint();
  const id = await submit();
  const reply = (message: string) => session.post('/api/feedback/' + id + '/replies').send({ clientId: randomUUID(), message }).expect(201);
  const stale = await input(id);
  await reply('This is a phone issue.');
  await session.post(url).send(stale).expect(409);
  const data = await input(id);
  const approve = () => session.post(url).send(data).expect(200);
  const [a, b] = await Promise.all([approve(), approve()]);
  expect(a.body).toEqual(b.body);
  await session.post(url).send({ ...data, instructions: 'change scope' }).expect(409);
  await session.post(url).send({ ...data, clientId: randomUUID() }).expect(409);
  await reply('An unrelated, later instruction.');
  const result = await view(id);
  expect(result.latest).toMatchObject({ snapshotReplyCount: 1, status: 'queued' });
  expect(result.replyCount).toEqual(2);
  await session.post(url).send(await input(id, 'plan')).expect(409);
  const claimed = await worker.claim();
  expect(claimed).toEqual({ id: a.body.jobId, ...body, instructions: data.instructions, replies: ['This is a phone issue.'],
    kind: 'build', lease: expect.any(String), plan: null });
  const dashboard = JSON.stringify(await view(id));
  for (const secret of [body.message, claimed!.lease, worker.id, 'This is a phone issue.']) {
    expect(dashboard).not.toContain(secret);
  }
  const audit = JSON.stringify(await db.select().from(auditLog));
  for (const secret of [body.message, claimed!.lease, data.instructions, 'This is a phone issue.']) expect(audit).not.toContain(secret);
});

it('serializes distinct taps and competing Macs, expires leases safely and requires a fresh approval', async () => {
  const { session, submit, input, view, enqueue, mint } = await setup();
  const worker = await mint();
  const id = await submit();
  const data = await input(id);
  const taps = await Promise.all([session.post(url).send(data), session.post(url).send({ ...data, clientId: randomUUID() })]);
  expect(taps.map(t => t.status).sort()).toEqual([200, 409]);
  const second = await submit();
  await enqueue(second);
  const claims = (await Promise.all([worker.claim(), worker.claim()])).filter(Boolean);
  expect(claims).toHaveLength(1);
  const { id: jobId, lease } = claims[0]!;
  const threadId = randomUUID();
  const beat = { id: jobId, lease, status: 'heartbeat' as const, threadId };
  await expect(worker.report(beat)).resolves.toEqual({ ok: true });
  await expect(worker.report({ ...beat, lease: randomUUID() })).rejects.toMatchObject({ status: 403 });
  await expect(worker.report({ ...beat, threadId: randomUUID() })).rejects.toMatchObject({ status: 409 });
  expect(await worker.claim()).toBeNull();
  await db.update(jobs).set({ leaseUntil: sql`now() - interval '1 minute'` }).where(eq(jobs.id, jobId));
  await expect(worker.report(beat)).rejects.toMatchObject({ status: 409 });
  const next = (await worker.claim())!;
  expect(next.id).toEqual((await view(second)).latest.id);
  expect((await view(id)).latest).toMatchObject({ status: 'blocked', threadId });
  expect((await session.get('/api/admin/feedback?reviewed=false').expect(200)).body.items).toMatchObject([{ id }]);
  await expect(worker.report(beat)).rejects.toMatchObject({ status: 409 });
  await worker.report({ id: next.id, lease: next.lease, status: 'blocked', summary: 'Missing a local resource.' });
  expect(await worker.claim()).toBeNull();
  const retry = await enqueue(id);
  expect(retry).not.toEqual(jobId);
  expect((await worker.claim())!.id).toEqual(retry);
});

it('binds a queued decision to its exact token and withholds the snapshot from its replacement', async () => {
  const { submit, mint, enqueue, view } = await setup();
  const original = await mint();
  const id = await submit();
  await enqueue(id);
  await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, original.id));
  const replacement = await mint();
  await expect(original.claim()).rejects.toMatchObject({ status: 403 });
  expect(await replacement.claim()).toBeNull();
  expect((await view(id)).latest.status).toBe('blocked');
  await enqueue(id);
  expect((await replacement.claim())!.kind).toEqual('build');
});

it('keeps plans private, checks the live revision before notification, and deduplicates delivery and completion', async () => {
  const { session, mint, owner, enqueue, view, input } = await setup();
  const worker = await mint();
  const staff = await createUser({ email: 'tech@e2e.test', role: 'technician' });
  const author = await loggedIn(staff.email);
  const feedbackId = (await author.post('/api/feedback').send(body).expect(201)).body.id;
  expect(await worker.claim()).toBeNull();
  const planId = await enqueue(feedbackId, 'plan');
  const plan = (await worker.claim())!;
  const planned = { id: planId, lease: plan.lease, status: 'planned' as const, threadId: randomUUID(), summary: 'Private implementation proposal' };
  await expect(worker.report({ ...planned, status: 'testing' })).rejects.toMatchObject({ status: 409 });
  await worker.report(planned);
  await worker.report(planned);
  expect(await worker.claim()).toBeNull();
  const alerts = () => db.select().from(notifications);
  expect((await alerts()).map(n => [n.userId, n.kind])).toEqual([[owner.id, 'feedback.planned']]);
  expect((await author.get('/api/feedback/' + feedbackId)).text).not.toContain(planned.summary);
  const id = await enqueue(feedbackId, 'build');
  const build = (await worker.claim())!;
  expect(build).toMatchObject({ id, kind: 'build', plan: planned.summary });
  const run = { id, lease: build.lease, threadId: randomUUID() };
  const live = { ...run, status: 'live' as const, demoSha, productionSha, summary: 'Private verification summary' };
  await expect(worker.report({ ...run, status: 'releasing', demoSha })).rejects.toMatchObject({ status: 409 });
  await worker.report({ ...run, status: 'testing' });
  await expect(worker.report({ ...run, status: 'releasing' })).rejects.toMatchObject({ status: 400 });
  await worker.report({ ...run, status: 'releasing', demoSha });
  const verify = vi.spyOn(proof, 'verifyDevelopmentRelease').mockRejectedValueOnce(new Error('Not yet live')).mockResolvedValue(undefined);
  await expect(worker.report({ ...live, demoSha: productionSha })).rejects.toMatchObject({ status: 400 });
  expect(verify).not.toHaveBeenCalled();
  await expect(worker.report(live)).rejects.toThrow('Not yet live');
  expect((await view(feedbackId)).latest.status).toEqual('releasing');
  expect(await alerts()).toHaveLength(1);
  await worker.report(live);
  await worker.report(live);
  expect(verify).toHaveBeenCalledTimes(2);
  expect(verify).toHaveBeenLastCalledWith(demoSha, productionSha);
  await expect(worker.report({ ...live, summary: 'Altered' })).rejects.toMatchObject({ status: 409 });
  await expect(worker.report({ ...run, status: 'blocked', summary: 'Rollback' })).rejects.toMatchObject({ status: 409 });
  await session.post(url).send(await input(feedbackId)).expect(409);
  const history = (await view(feedbackId)).history;
  expect(history).toHaveLength(2);
  expect(history[0]).toMatchObject({ id, status: 'live', demoSha, productionSha, summary: live.summary });
  expect(history[1]).toMatchObject({ id: planId, status: 'planned', summary: planned.summary });
  const delivered = (await alerts()).filter(n => n.kind === 'feedback.live');
  expect(delivered).toHaveLength(2);
  expect(delivered.map(n => n.userId).sort()).toEqual([owner.id, staff.id].sort());
  for (const msg of delivered) {
    expect(msg).toMatchObject({ url: '/feedback/' + feedbackId, body: null, pushedAt: null });
    expect(JSON.stringify(msg)).not.toContain(live.summary);
  }
  expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(live.summary);
});

it('rechecks the claim after external proof and refuses to publish if it expired during verification', async () => {
  const { mint, submit, enqueue, view } = await setup();
  const worker = await mint();
  const feedbackId = await submit();
  const id = await enqueue(feedbackId);
  const { lease } = (await worker.claim())!;
  const run = { id, lease, threadId: randomUUID() };
  await worker.report({ ...run, status: 'testing' });
  await worker.report({ ...run, status: 'releasing', demoSha });
  vi.spyOn(proof, 'verifyDevelopmentRelease').mockImplementation(async () => {
    await db.update(jobs).set({ leaseUntil: sql`now() - interval '1 minute'` }).where(eq(jobs.id, id));
  });
  await expect(worker.report({ ...run, status: 'live', demoSha, productionSha, summary: 'Done' })).rejects.toMatchObject({ status: 409 });
  expect(await worker.claim()).toBeNull();
  expect((await view(feedbackId)).latest.status).toEqual('blocked');
  expect((await db.select().from(notifications)).map(n => n.kind)).toEqual(['feedback.blocked']);
});

it('does not accept stale progress or release a job after the worker credential is revoked during verification', async () => {
  const { mint, submit, enqueue, view } = await setup();
  const worker = await mint();
  const feedbackId = await submit();
  const id = await enqueue(feedbackId);
  const { lease } = (await worker.claim())!;
  const run = { id, lease, threadId: randomUUID() };
  await worker.report({ ...run, status: 'testing' });
  await worker.report({ ...run, status: 'releasing', demoSha });
  vi.spyOn(proof, 'verifyDevelopmentRelease').mockImplementation(async () => {
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, worker.id));
  });
  await expect(worker.report({ ...run, status: 'live', demoSha, productionSha, summary: 'Done' })).rejects.toMatchObject({ status: 403 });
  const replacement = await mint();
  expect(await replacement.claim()).toBeNull();
  expect((await view(feedbackId)).latest.status).toEqual('blocked');
  expect((await db.select().from(notifications)).map(n => n.kind)).toEqual(['feedback.blocked']);
});

it('does not silently include an obsolete plan after a new reply', async () => {
  const { mint, submit, enqueue, view, session } = await setup();
  const worker = await mint();
  const id = await submit();
  const planId = await enqueue(id, 'plan');
  const { lease } = (await worker.claim())!;
  await worker.report({ id: planId, lease, threadId: randomUUID(), status: 'planned', summary: 'Original recommendation' });
  await session.post('/api/feedback/' + id + '/replies').send({ clientId: randomUUID(), message: 'Change the scope.' }).expect(201);
  const dashboard = await view(id);
  expect(dashboard.latest.snapshotReplyCount).not.toEqual(dashboard.replyCount);
  await enqueue(id);
  expect(await worker.claim()).toMatchObject({ replies: ['Change the scope.'], plan: null });
});

it('cannot reuse an already-live demo to complete a different request', async () => {
  const { mint, submit, enqueue } = await setup();
  const worker = await mint();
  const id = await enqueue(await submit());
  const { lease } = (await worker.claim())!;
  const run = { id, lease, threadId: randomUUID() };
  await worker.report({ ...run, status: 'testing' });
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', productionSha);
  vi.stubEnv('VERCEL_GIT_COMMIT_MESSAGE', 'Release verified demo ' + demoSha);
  await expect(worker.report({ ...run, status: 'releasing', demoSha })).rejects.toMatchObject({ status: 409 });
  await worker.report({ ...run, status: 'releasing', demoSha: 'a'.repeat(40) });
});
