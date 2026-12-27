import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { calculateQuote } from '@shared/proposals/calc';
import type { DraftPlan } from '@shared/schema/consultations';
import { customers } from '@shared/schema/core';
import { setProposalsContext } from '../../server/proposals';
import { materializeDraft } from '../../server/proposals/consultations/materialize';
import * as actions from '../../server/proposals/os/actions';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { getQuote, getTenant, listQuotes } from '../../server/proposals/services/repo';
import { executeMutation } from '../../server/proposals/services/workspace';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { proposalPerformance, performanceHistory } from '../../server/proposals/feedback/performance';
import { publish, liveDocument, acceptOffline } from '../../server/proposals/services/publications';
import { createUser, db, resetDb, app, loggedIn } from './helpers';

const plan: DraftPlan = {
  title: 'Network installation',
  summary: '',
  scope: 'Install and configure two access points.',
  rooms: ['Hall'],
  estimateTaxBps: 0,
  assumptions: [],
  openQuestions: [],
  finished: true,
  lines: [
    {
      key: 'L1',
      source: 'catalog',
      productId: 'ap',
      name: 'UniFi Access Point',
      sku: 'U7-PRO',
      model: 'U7-PRO',
      manufacturer: 'Ubiquiti',
      category: 'Network',
      system: 'Network',
      room: 'Hall',
      quantity: 2,
      note: '',
      laborHoursPerUnit: 0.5,
      costCents: 10000,
      priceCents: 12000,
      msrpCents: null,
      taxable: true,
      imageUrl: '',
    },
  ],
  labor: [{ key: 'task-network', description: 'Programming', room: 'Hall', hours: 2, note: '' }],
};

async function fixture() {
  await resetDb();
  setProposalsContext(undefined);
  const { ctx, tenantId } = await os();
  const [customer] = await db.insert(customers).values({ displayName: 'Test client' }).returning();
  const input = {
    consultationId: randomUUID(),
    runId: randomUUID(),
    customerId: customer!.id,
    plan,
    opportunityId: null,
    previousQuoteId: null,
  };
  const read = async (id: string) => (await getQuote(ctx.db, tenantId, id))!;
  const revision = async () => (await getTenant(ctx.db, tenantId)).revision;
  const count = async () => (await listQuotes(ctx.db, tenantId)).length;
  return { ctx, tenantId, input, read, revision, count };
}

it('redelivers one priced proposal per run with stable equipment, labor and fee IDs', async () => {
  const { input, read, revision, count } = await fixture();
  const first = await materializeDraft(db, input);
  const quote = await read(first.quoteId);
  expect(quote.lines).toMatchObject([
    { ruleKey: 'unifi_markup', priceCents: 14000, quantity: 2 },
    { kind: 'labor', priceCents: 29500, quantity: 2 },
    { ruleKey: 'pm', priceCents: 4660 },
    { ruleKey: 'mobilization', priceCents: 11505 },
  ]);
  const total = calculateQuote(quote);
  expect(total).toMatchObject({ hours: 3, standaloneLaborCents: 59000, totalCents: 132665 });
  const version = await revision();
  const retry = await materializeDraft(db, structuredClone(input));
  expect(retry).toEqual({ ...first, changes: [] });
  expect(await count()).toBe(1);
  expect(await revision()).toBe(version);
  const replayed = await read(retry.quoteId);
  expect(replayed.lines).toEqual(quote.lines);
  expect(calculateQuote(replayed)).toEqual(total);

  // Altering a run in place still fails the normal workspace fingerprint check.
  await expect(materializeDraft(db, { ...input, plan: { ...plan, scope: 'Other work' } })).rejects.toMatchObject({
    code: 'idempotency_conflict',
  });
  const next = { ...input, runId: randomUUID(), previousQuoteId: quote.id, opportunityId: first.opportunityId };
  const [a, b] = await Promise.all([materializeDraft(db, next), materializeDraft(db, next)]);
  expect(a.quoteId).toBe(b.quoteId);
  expect(a.newVersion).toBe(true);
  expect(await count()).toBe(2);
  const redraft = await read(a.quoteId);
  expect(redraft.lines[0]!.id).not.toBe(quote.lines[0]!.id);
  expect(calculateQuote(redraft).totalCents).toBe(total.totalCents);
  expect(await read(first.quoteId)).toEqual(quote);
});

it('rolls back the unpriced save and its receipt when pricing fails, then retries cleanly', async () => {
  const { input, count, revision, read } = await fixture();
  const before = await revision();
  const fail = vi.spyOn(actions, 'applyRules').mockRejectedValueOnce(new Error('Interrupted before pricing'));
  try {
    await expect(materializeDraft(db, input)).rejects.toThrow('Interrupted before pricing');
  } finally {
    fail.mockRestore();
  }
  expect(await count()).toBe(0);
  expect(await revision()).toBe(before);
  const retry = await materializeDraft(db, input);
  expect(calculateQuote(await read(retry.quoteId)).totalCents).toBe(132665);
  expect(await count()).toBe(1);
});

it('never reapplies pricing over an owner edit made before the worker linked the quote', async () => {
  const { ctx, tenantId, input, revision, read } = await fixture();
  const { quoteId } = await materializeDraft(db, input);
  const owner = await createUser({ email: 'owner@example.test', role: 'admin' });
  const principal = { ...systemPrincipal(tenantId, 'Owner'), userId: owner.id };
  const lines = (await read(quoteId)).lines.map((line) =>
    line.kind === 'labor' ? { ...line, priceCents: 18000 } : line,
  );
  await executeMutation(ctx, principal, {
    revision: await revision(),
    command: { type: 'quote.save', quoteId, patch: { summary: 'Reviewed', lines } },
  });
  const edited = await read(quoteId);
  expect(edited.lines[1]!.priceCents).toBe(18000);
  expect((await materializeDraft(db, input)).quoteId).toBe(quoteId);
  expect(await read(quoteId)).toEqual(edited);
});

async function tracked() {
  const f = await fixture();
  f.input.plan = {
    ...plan,
    title: 'Audio installation',
    scope: 'Install and test two speakers.',
    lines: [
      {
        ...plan.lines[0]!,
        name: 'Ceiling Speaker',
        sku: 'SPK',
        model: 'SPK',
        manufacturer: 'Example',
        category: 'Audio',
        system: 'Audio',
      },
    ],
  };
  const owner = await createUser({ email: 'owner@performance.test', role: 'admin' });
  const principal = { ...systemPrincipal(f.tenantId, 'Owner'), userId: owner.id };
  const { quoteId, opportunityId } = await materializeDraft(db, f.input);
  const command = async (command: Record<string, unknown>, who = principal) =>
    executeMutation(f.ctx, who, { command, revision: await f.revision() });
  const publishVersion = async (id: string, action = 'present') => {
    const { fingerprint } = await liveDocument(f.ctx, f.tenantId, await f.read(id));
    const { publication } = await publish(f.ctx, principal, { quoteId: id, action, expectedFingerprint: fingerprint });
    return { publication, fingerprint };
  };
  return { ...f, owner, principal, quoteId, opportunityId, command, publishVersion };
}

it('measures the fully priced result, excludes presentation edits and undos, freezes on first owner presentation', async () => {
  const { quoteId, ctx, principal, command, publishVersion, input } = await tracked();
  const save = (patch: object) => command({ type: 'quote.save', quoteId, patch });
  await save({
    scope: '  Install and test two speakers.\n',
    title: 'Rename only',
    crewPlan: { access: 0, integration: 0, returnVisit: 0, instruction: 0, reserve: 4 },
  });
  expect((await performanceHistory(db, quoteId)).edits).toEqual([]);
  await save({ scope: 'Rewritten scope' });
  expect((await proposalPerformance(db)).recent[0]).toMatchObject({ changes: ['Scope'], deltaCents: 0 });
  await materializeDraft(db, input);
  await save({ scope: input.plan.scope });
  await publishVersion(quoteId, 'capture');
  expect(await proposalPerformance(db)).toMatchObject({
    tracked: 1,
    pending: 1,
    reviewed: 0,
    unchanged: 0,
    material: 0,
    sent: 0,
    accepted: 0,
  });
  await publishVersion(quoteId);
  const first = await proposalPerformance(db);
  expect(first).toMatchObject({
    tracked: 1,
    pending: 0,
    reviewed: 1,
    unchanged: 1,
    material: 0,
    sent: 0,
    accepted: 0,
    weekly: { reviewed: 1, unchanged: 1, material: 0 },
    first20Presentations: { reviewed: 1, unchanged: 1, material: 0, remaining: 19 },
    recent: [{ quoteId, displayName: 'Test client', changes: [], deltaCents: 0 }],
  });
  expect((await performanceHistory(db, quoteId)).edits).toMatchObject([
    { scopeEdits: { removed: [1], added: [1] } },
    { scopeEdits: { removed: [1], added: [1] } },
  ]);
  expect(first.bySystem).toEqual({ Audio: { reviewed: 1, unchanged: 1, material: 0 } });
  expect(first.weekly.bySystem).toEqual(first.bySystem);
  await command({ type: 'quote.transition', quoteId, to: 'open' });
  await save({ scope: 'Later customer request' });
  const { publication, fingerprint } = await publishVersion(quoteId);
  await acceptOffline(ctx, principal, publication.id, {
    expectedFingerprint: fingerprint,
    approverName: 'Customer',
    note: 'Test',
    acknowledgeOffline: true,
  });
  expect(await proposalPerformance(db)).toMatchObject({
    tracked: 1,
    unchanged: 1,
    sent: 0,
    accepted: 1,
    first20Presentations: { reviewed: 1, unchanged: 1, material: 0, remaining: 19 },
    recent: [{ reviewedAt: first.recent[0]!.reviewedAt, changes: [], accepted: true }],
  });
});

it('keeps the original comparison across regenerated line ids and copies, separately tracks actual releases', async () => {
  const { quoteId, opportunityId, command, input, publishVersion, read } = await tracked();
  const rerun = await materializeDraft(db, { ...input, opportunityId, previousQuoteId: quoteId, runId: randomUUID() });
  expect((await proposalPerformance(db)).recent).toMatchObject([{ quoteId: rerun.quoteId, changes: [] }]);
  const { selectedId: id } = await command({ type: 'quote.duplicate', quoteId: rerun.quoteId });
  const current = await read(id!);
  const lines = current.lines.map((l) =>
    l.kind === 'equipment' ? { ...l, quantity: 3, laborHours: 1, priceCents: 19000 } : l,
  );
  await command({
    type: 'quote.save',
    quoteId: id,
    patch: { lines, laborRateCents: 33000, scope: 'New scope', terms: 'New terms' },
  });
  const edits = (await performanceHistory(db, id!)).edits;
  expect(edits).toHaveLength(1);
  expect(edits[0].changes).toEqual(
    expect.arrayContaining(['Equipment', 'Labor', 'Rates', 'Pricing', 'Scope', 'Terms', 'Total']),
  );
  expect(edits[0].deltaCents).toBe(
    calculateQuote(await read(id!)).totalCents - calculateQuote(await read(quoteId)).totalCents,
  );
  await publishVersion(id!);
  await db.execute(
    sql`update proposals.estimating_performance set reviewed_at='2026-11-02T04:30Z' where quote_id=${id}`,
  );
  expect(await proposalPerformance(db, '2026-11-07')).toMatchObject({
    tracked: 1,
    reviewed: 1,
    unchanged: 0,
    material: 1,
    weekly: { material: 1 },
    byCategory: { Scope: 1 },
    recent: [{ quoteId: id, version: 3, sent: false }],
  });
  expect((await proposalPerformance(db, '2026-11-08')).weekly).toMatchObject({ reviewed: 0, bySystem: {} });
  await db.execute(sql`
    with job as (insert into core.projects(name) values('Test') returning id),
      doc as (insert into core.client_documents(kind,ref_id,job_id,title)
        select 'proposal',${id},id,'Test' from job returning id,job_id)
    insert into core.client_sends(document_id,job_id,channel,status,intent)
      select id,job_id,channel,status,intent from doc
      cross join (values ('link','copied',null),('email','held','release'),('email','sent','thanks')) s(channel,status,intent)
  `);
  expect((await proposalPerformance(db)).sent).toBe(0);
  await db.execute(sql`update core.client_sends set status='sent' where intent='release'`);
  expect((await proposalPerformance(db)).sent).toBe(1);
});

it('rejects non-admin and read-only callers, excludes deleted jobs and never exposes scope or prices', async () => {
  const { owner, quoteId, opportunityId, command, principal } = await tracked();
  const path = '/api/proposals/os/feedback/performance';
  const session = await loggedIn(owner.email);
  const pm = await createUser({ email: 'pm@performance.test', role: 'project_manager' });
  await (await loggedIn(pm.email)).get(path).expect(403);
  const mint = async (scope: string) =>
    (
      await session
        .post('/api/admin/tokens')
        .send({ userId: owner.id, scopes: [scope], name: 'Tester' })
        .expect(201)
    ).body.token;
  const call = (token: string, body = {}) =>
    request(app)
      .post('/api/agent/tools/proposals_estimate_performance')
      .set('Authorization', 'Bearer ' + token)
      .send(body);
  const write = await mint('proposals:write');
  await call(await mint('proposals:read')).expect(403);
  await call(write, { update: true }).expect(400);
  await command(
    { type: 'quote.save', quoteId, patch: { scope: 'Never print this private edit' } },
    { ...principal, via: 'token' },
  );
  await command({ type: 'quote.save', quoteId, patch: { summary: 'Owner adjustment' } });
  const result = (await call(write).expect(200)).body.result;
  expect(result.first20Presentations).toEqual({ reviewed: 0, unchanged: 0, material: 0, remaining: 20 });
  expect((await session.get(path).expect(200)).body).toEqual(result);
  const history = (await call(write, { quoteId }).expect(200)).body.result;
  expect(history).not.toHaveProperty('first20Presentations');
  expect(history.edits).toHaveLength(1);
  expect(JSON.stringify([result, history])).not.toMatch(
    /Owner adjustment|Never print|laborRateCents|basis|totalCents/i,
  );
  await db.execute(sql`update proposals.opportunities set deleted_at=now() where id=${opportunityId}`);
  expect((await proposalPerformance(db)).tracked).toBe(0);
  expect((await performanceHistory(db, quoteId)).edits).toEqual([]);
});
