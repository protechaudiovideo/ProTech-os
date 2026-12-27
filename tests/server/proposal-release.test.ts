import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { changeOrders, clientDocuments, customers, properties, signAudit, signDocuments, signEmailAttempts, signEmailJobs, signRecipients, signTemplates } from '@shared/schema';
import { setProposalsContext } from '../../server/proposals';
import { audit, hash } from '../../server/sign/core';
import { processQueue, queueEmail, runReminders } from '../../server/sign/mail';
import { app, createUser, db, loggedIn } from './helpers';
import { sent, SETTINGS, useSignTestEnv } from './sign-fixtures';

useSignTestEnv();
beforeEach(() => setProposalsContext(undefined));
afterEach(() => vi.unstubAllEnvs());

async function fixture() {
  const owner = await createUser({ email: 'owner@example.test', role: 'admin' });
  const ben = await loggedIn(owner.email);
  const pm = await loggedIn((await createUser({ email: 'manager@example.test', role: 'project_manager' })).email);
  const [customer] = await db.insert(customers).values({ displayName: 'Portal fixture', email: 'signer@example.test' }).returning();
  await db.insert(properties).values({ customerId: customer!.id, address1: '10 Test St', city: 'Media', state: 'PA', postalCode: '19063' });
  const { quoteId } = (await pm.post('/api/proposals/os/proposals').send({
    customerId: customer!.id, name: 'Room audio', crew: 'with_alman', paymentTermsKey: 'standard',
  }).expect(201)).body;
  const workspace = '/api/proposals/workspace';
  const revision = async () => (await pm.get(workspace).expect(200)).body.revision;
  const lines = [{ id: 'speaker', kind: 'equipment', quantity: 2, name: 'Ceiling speakers', priceCents: 45_000, location: 'Den' }];
  await pm.post(workspace).send({ revision: await revision(), command: {
    type: 'quote.save', quoteId, patch: { lines, discountBps: 500 },
  } }).expect(200);
  const base = '/api/proposals/proposals';
  const snapshot = async () => (await pm.get(base + '?quoteId=' + quoteId).expect(200)).body;
  const review = async () => ({ quoteId, expectedFingerprint: (await snapshot()).current.fingerprint });
  const portal = '/api/client-portal/proposals/' + quoteId;
  const share = '/api/proposals/os/quotes/' + quoteId + '/share';
  const pricing = '/api/proposals/os/quotes/' + quoteId + '/apply-rules';
  const token = (await ben.post('/api/admin/tokens').send({
    name: 'Private fixture', userId: owner.id, scopes: ['proposals:write', 'crm:write', 'sign:write'],
  }).expect(201)).body.token;
  const agent = (path: string, body: object) => request(app).post(path).set('Authorization', 'Bearer ' + token).send(body);
  return { owner, ben, pm, quoteId, base, review, snapshot, portal, share, pricing, workspace, revision, agent };
}

it('keeps private snapshots and pricing drafts editable but requires a unique owner session for release and decisions', async () => {
  const { ben, pm, owner, base, review, snapshot, portal, share, pricing, workspace, revision, agent } = await fixture();
  const input = { ...await review(), action: 'present', clientChoice: true };
  await pm.post(base).send({ ...input, action: 'capture' }).expect(201);
  await pm.post(base).send(input).expect(403);
  await agent(base, input).expect(403);
  await pm.post(pricing).send({}).expect(200);
  const current = { ...await review(), action: 'present' };
  expect(current.expectedFingerprint).not.toBe(input.expectedFingerprint);
  const other = await loggedIn((await createUser({ email: 'admin2@example.test', role: 'admin' })).email);
  await ben.post(base).send(current).expect(403);
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  const email = { emails: ['signer@example.test'] };
  for (const [path, body] of [[base, current], [share, {}], [portal + '/link', {}], [portal + '/send', email]] as const) {
    await pm.post(path).send(body).expect(403);
    await other.post(path).send(body).expect(403);
    await agent(path, body).expect(403);
  }
  expect((await snapshot()).quoteStatus).toBe('open');
  expect(await db.select().from(clientDocuments)).toHaveLength(0);
  expect((await db.execute(sql`select 1 from proposals.publications where shared_at is not null`)).rows).toHaveLength(0);
  const publication = (await ben.post(base).send(current).expect(201)).body.publication;
  const acceptPath = base + '/' + publication.id + '/accept';
  const decision = { expectedFingerprint: current.expectedFingerprint, approverName: 'Client', note: 'Signed paper agreement', acknowledgeOffline: true };
  await agent(acceptPath, decision).expect(403);
  await pm.post(acceptPath).send(decision).expect(403);
  await other.post(acceptPath).send(decision).expect(403);
  await ben.post(acceptPath).send({ ...decision, note: '' }).expect(422);
  const decline = { command: { type: 'quote.transition', quoteId: input.quoteId, to: 'declined' }, revision: await revision() };
  await agent(workspace, decline).expect(403);
  await pm.post(workspace).send(decline).expect(403);
  expect((await snapshot()).quoteStatus).toBe('presented');
  await ben.post(acceptPath).send(decision).expect(200);
  expect((await snapshot()).quoteStatus).toBe('accepted');
  const projectId = (await pm.get(workspace)).body.projects[0].id;
  const changeOrderId = (await pm.post(workspace).send({ revision: await revision(), command: {
    type: 'changeOrder.create', projectId, title: 'Additional speaker', reason: 'Client asked',
  } }).expect(200)).body.selectedId;
  for (const to of ['presented', 'accepted']) {
    const update = { revision: await revision(), command: { type: 'changeOrder.transition', changeOrderId, to } };
    await agent(workspace, update).expect(403);
    await pm.post(workspace).send(update).expect(403);
    await ben.post(workspace).send(update).expect(200);
  }
  const apply = { revision: await revision(), command: { type: 'changeOrder.apply', changeOrderId } };
  await agent(workspace, apply).expect(403);
  await pm.post(workspace).send(apply).expect(403);
  expect(sent).toHaveLength(0);
});

it('never reminds, rotates or independently duplicates a live, replaced or changed proposal, including preexisting queued invitations', async () => {
  const { ben, pm, quoteId, portal, pricing, workspace, revision, agent } = await fixture();
  await ben.put('/api/sign/settings').send(SETTINGS).expect(200);
  await pm.post(pricing).send({}).expect(200);
  const { url } = (await ben.post(portal + '/link').send({}).expect(200)).body;
  const [page] = await db.select().from(clientDocuments);
  await agent('/api/crm/customers/' + page!.customerId + '/link', {}).expect(403);
  await agent('/api/client-portal/jobs/' + page!.jobId + '/new-link', {}).expect(403);
  await pm.post('/api/client-portal/jobs/' + page!.jobId + '/new-link').send({}).expect(403);
  await ben.post('/api/crm/customers/' + page!.customerId + '/link').send({}).expect(201);
  // A change on the same job would expose the very same bearer link.
  await ben.post('/api/lifecycle/jobs/' + page!.jobId + '/change-orders/items').send({
    review: { requestedBy: 'Client', ourMistake: false, exception: 'standard' },
    kind: 'equipment', description: 'Additional grille', quantity: 1, unitPriceCents: 5000,
  }).expect(201);
  const [co] = await db.select().from(changeOrders).where(eq(changeOrders.jobId, page!.jobId));
  const changePath = '/api/client-portal/change-orders/' + co!.id;
  const changeUrl = (await ben.post(changePath + '/link').send({}).expect(200)).body.url;
  expect((await pm.get(changePath).expect(200)).body.link).toBeNull();
  await pm.post(changePath + '/link').send({}).expect(403);
  await pm.post(changePath + '/send').send({ emails: ['signer@example.test'] }).expect(403);
  const sign = async (signerName: string, clientPage: string = url) => {
    const { signToken } = (await request(app).post('/api/public' + new URL(clientPage).pathname + '/accept').send({ signerName }).expect(200)).body;
    const [rec] = await db.select().from(signRecipients).where(eq(signRecipients.tokenHash, hash(signToken)));
    const [doc] = await db.select().from(signDocuments).where(eq(signDocuments.id, rec!.documentId));
    return { doc: doc!, rec: rec!, path: '/api/public/sign/' + signToken };
  };
  const check = async ({ doc, rec }: Awaited<ReturnType<typeof sign>>) => {
    await db.update(signDocuments).set({ sentAt: new Date(Date.now() - 5 * 86_400_000) }).where(eq(signDocuments.id, doc.id));
    const path = '/api/sign/documents/' + doc.id;
    for (const action of ['link', 'remind', 'duplicate', 'void']) await ben.post(path + '/actions').send({ action }).expect(409);
    await pm.post('/api/sign/templates').send({ documentId: doc.id, name: 'Test', category: 'Test' }).expect(409);
    expect((await agent('/api/agent/tools/sign_get_document', { documentId: doc.id }).expect(200)).body.result.portalManaged).toBe(true);
    await agent('/api/agent/tools/sign_duplicate_document', { documentId: doc.id, expectedVersion: doc.version, requestId: randomUUID() }).expect(409);
    expect(await runReminders(db)).toEqual({ expired: 0, reminded: 0 });
    const [after] = await db.select().from(signRecipients).where(eq(signRecipients.id, rec.id));
    expect(after?.tokenHash).toBe(rec.tokenHash);
    expect((await db.select().from(signDocuments).where(eq(signDocuments.id, doc.id)))[0]!.lastReminderAt).toBeNull();
    expect((await db.select().from(signEmailJobs)).filter(j => j.status === 'Queued')).toHaveLength(0);
    expect(sent).toHaveLength(0);
  };
  const change = await sign('Change Signer', changeUrl);
  await check(change);
  await request(app).get(change.path).expect(200);
  const first = await sign('First Signer');
  await check(first);
  await request(app).get(first.path).expect(200);
  const selected = await sign('Updated Signer');
  await request(app).get(first.path).expect(410);
  await check(first);
  await check(selected);
  await request(app).get(selected.path).expect(200);
  // Already-sealed invitations from before the upgrade cannot escape via queue retries.
  for (const { doc, rec } of [first, selected]) await queueEmail(db, doc, rec.email, 'invitation', 'Old invitation', 'Private fixture');
  await ben.post(workspace).send({ revision: await revision(), command: { type: 'quote.transition', quoteId, to: 'open' } }).expect(200);
  await request(app).get(selected.path).expect(410);
  expect(await processQueue(db)).toMatchObject({ sent: 0, failed: 0 });
  expect((await db.select().from(signEmailJobs)).map(j => [j.status, j.payload, j.attempts])).toEqual([['Cancelled', null, 0], ['Cancelled', null, 0]]);
  expect(await db.select().from(signEmailAttempts)).toHaveLength(0);
  await check(selected);
});

it('recognizes a detached legacy change PDF and copies by immutable file key, and still expires it', async () => {
  const { ben } = await fixture();
  await ben.put('/api/sign/settings').send(SETTINGS).expect(200);
  const key = randomUUID();
  const base = { title: 'Legacy', originalKey: key, preparedKey: key, originalHash: hash(key), preparedHash: hash(key), pageCount: 1 };
  const [doc] = await db.insert(signDocuments).values({ ...base, status: 'Sent', sentAt: new Date(0) }).returning();
  await audit(db, doc!, 'Document uploaded', 'ProTech OS', undefined, 'Made from change order 1 (job private).');
  await db.insert(signRecipients).values({ id: randomUUID(), documentId: doc!.id, tokenHash: hash(key), email: 'person@example.test' });
  const [template] = await db.insert(signTemplates).values({ name: 'Old template', data: { ...base, recipients: [], fields: [] } }).returning();
  await ben.post('/api/sign/templates/' + template!.id + '/use').send({}).expect(409);
  const [copy] = await db.insert(signDocuments).values({ ...base, title: 'Renamed copy' }).returning();
  await ben.post('/api/sign/documents/' + copy!.id + '/actions').send({ action: 'send' }).expect(409);
  expect(await runReminders(db)).toEqual({ expired: 0, reminded: 0 });
  expect((await db.select().from(signRecipients))[0]?.tokenHash).toBe(hash(key));
  await db.update(signDocuments).set({ expiresAt: new Date(0) }).where(eq(signDocuments.id, doc!.id));
  expect(await runReminders(db)).toEqual({ expired: 1, reminded: 0 });
  expect((await db.select().from(signAudit)).map(a => a.action).sort()).toEqual(['Document uploaded', 'Expired']);
  expect(await db.select().from(signEmailJobs)).toHaveLength(0);
  expect(sent).toHaveLength(0);
});

async function attachUnresolvedEstimate(id: string) {
  const source = randomUUID();
  const requestId = randomUUID();
  const report = {
    completeness: { status: 'review' },
    commercial: { construction: null, scheduleBps: [5000, 4000, 1000] },
  };
  await db.execute(sql`insert into proposals.estimate_runs (tenant_id,kind,source_id,request_id,status,report)
    values ('protech','native',${source},${requestId},'completed',${JSON.stringify(report)}::jsonb)`);
  await db.execute(sql`insert into proposals.idempotency (tenant_id, request_id, operation, fingerprint, selected_id, created_at)
    values ('protech',${'cns:' + source + ':' + requestId + ':new'},'quote.create','fixture',${id},'today')`);
}

it('blocks first presentation, both link paths and sending until a manager confirms the existing home, keeping release with the owner', async () => {
  const { ben, pm, owner, quoteId, base, review, snapshot, portal, share, pricing, agent } = await fixture();
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  const manager = await loggedIn((await createUser({ email: 'reviewer@example.test', role: 'admin' })).email);
  await pm.post(pricing).send({}).expect(200);
  await attachUnresolvedEstimate(quoteId);
  const current = { ...await review(), action: 'present' };
  const mcp = async () => (await agent('/api/agent/tools/proposals_history', { quoteId }).expect(200)).body.result;
  expect(await mcp()).toMatchObject({ estimateReview: 'required', confirmExistingHome: true });
  expect(await snapshot()).toMatchObject({ estimateReview: 'required', confirmExistingHome: true });
  await pm.post(base).send({ ...current, action: 'capture' }).expect(201);
  const email = { emails: ['signer@example.test'] };
  for (const [path, body] of [[base, current], [share, {}], [portal + '/link', {}], [portal + '/send', email]] as const) {
    const denied = await ben.post(path).send(body).expect(409);
    expect(JSON.stringify(denied.body)).toContain('estimate_review');
  }
  expect(await mcp()).toMatchObject({ estimateReview: 'pending', confirmExistingHome: true });
  expect(await mcp()).not.toHaveProperty('reviewInboxItemId');
  expect(await snapshot()).not.toHaveProperty('reviewInboxItemId');
  expect((await snapshot()).quoteStatus).toBe('open');
  expect((await db.execute(sql`select 1 from proposals.publications where shared_at is not null`)).rows).toHaveLength(0);
  expect(await db.select().from(clientDocuments)).toHaveLength(0);
  expect((await db.execute(sql`select 1 from core.invoice_milestones`)).rows).toHaveLength(0);
  expect(sent).toHaveLength(0);
  const cards = (await manager.get('/api/inbox').expect(200)).body.items;
  expect(cards).toHaveLength(1);
  const id = cards[0].id;
  const answer = 'Resolved existing home';
  const path = '/api/inbox/' + id + '/answer';
  const token = (await ben.post('/api/admin/tokens').send({
    name: 'Manager fixture', userId: owner.id, scopes: ['missioncontrol:write'],
  }).expect(201)).body.token;
  for (const route of [path, '/api/agent/tools/inbox_answer']) {
    await request(app).post(route).set('Authorization', 'Bearer ' + token).send({ id, answer }).expect(403);
  }
  for (const invalid of [
    'Resolved the estimate', 'Resolved new construction', 'Resolved existing home is wrong',
    'Resolved existing home?', 'Resolved existing home. It is a new build.',
  ]) await manager.post(path).send({ answer: invalid }).expect(400);
  await manager.post(path).send({ answer }).expect(200);
  expect((await mcp()).estimateReview).toBe('reviewed');
  expect(await mcp()).not.toHaveProperty('confirmExistingHome');
  expect(await snapshot()).not.toHaveProperty('confirmExistingHome');
  expect((await snapshot()).quoteStatus).toBe('open');
  await manager.post(base).send(current).expect(403);
  await ben.post(base).send(current).expect(200);
  await ben.post(share).send({}).expect(200);
  await ben.post(portal + '/link').send({}).expect(200);
  await ben.post(portal + '/send').send(email).expect(200);
  expect((await snapshot()).quoteStatus).toBe('presented');
});

it('routes an actual new build through the corrected schedule and preserves every accepted milestone', async () => {
  const { ben, pm, quoteId, base, review, snapshot, pricing } = await fixture();
  await attachUnresolvedEstimate(quoteId);
  await ben.post(base).send({ ...await review(), action: 'present' }).expect(409);
  const [pending] = (await ben.get('/api/inbox').expect(200)).body.items;
  await pm.post(pricing).send({ paymentTermsKey: 'newConstruction' }).expect(200);
  await ben.post('/api/inbox/' + pending.id + '/answer').send({ answer: 'Resolved existing home' }).expect(400);
  const corrected = await snapshot();
  expect(corrected.estimateReview).toBeNull();
  expect(corrected).not.toHaveProperty('confirmExistingHome');
  const payments = corrected.current.document.paymentSchedule as Array<{ basisPoints: number; amountCents: number }>;
  expect(payments.map(m => m.basisPoints)).toEqual([3000, 3000, 3000, 1000]);
  const actual = await review();
  const { publication } = (await ben.post(base).send({ ...actual, action: 'present' }).expect(201)).body;
  await ben.post(base + '/' + publication.id + '/accept').send({
    expectedFingerprint: actual.expectedFingerprint, approverName: 'Client', note: 'Signed paper agreement', acknowledgeOffline: true,
  }).expect(200);
  expect((await snapshot()).quoteStatus).toBe('accepted');
  expect(await snapshot()).not.toHaveProperty('confirmExistingHome');
  const milestones = (await db.execute(sql`select amount_cents from core.invoice_milestones order by seq`)).rows;
  expect(milestones.map(m => Number(m.amount_cents))).toEqual(payments.map(m => m.amountCents));
  expect(sent).toHaveLength(0);
});

it('does not reopen or rewrite a previously presented agreement when its historical estimate is linked', async () => {
  const { ben, pm, quoteId, base, review, snapshot, pricing, share } = await fixture();
  await pm.post(pricing).send({}).expect(200);
  const actual = await review();
  const { publication } = (await ben.post(base).send({ ...actual, action: 'present' }).expect(201)).body;
  await attachUnresolvedEstimate(quoteId);
  const shown = await snapshot();
  expect(shown).toMatchObject({ quoteStatus: 'presented', estimateReview: null });
  expect(shown).not.toHaveProperty('confirmExistingHome');
  await ben.post(share).send({}).expect(200);
  await ben.post(base + '/' + publication.id + '/accept').send({
    expectedFingerprint: actual.expectedFingerprint, approverName: 'Client', note: 'Signed paper agreement', acknowledgeOffline: true,
  }).expect(200);
  expect((await snapshot()).quoteStatus).toBe('accepted');
  expect((await snapshot()).current.fingerprint).toBe(actual.expectedFingerprint);
  expect((await db.execute(sql`select 1 from core.inbox_items where handler='proposals.estimate-review'`)).rows).toHaveLength(0);
});
