import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMilestoneSchedule } from '../../server/money/milestones';
import { localDate } from '../../server/lifecycle/store';
import { apiTokens, projects, leads, customers } from '@shared/schema';
import type { OperationsReview } from '@shared/operations-review';
import { loadPrincipal } from '../../server/access/permissions';
import { sha256 } from '../../server/lib/crypto';
import { operationsReview } from '../../server/today/operations';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const path = '/api/today/operations';
const scopes = [
  'core',
  'projects',
  'crm',
  'proposals',
  'balances',
  'purchasing',
  'missioncontrol',
  'inventory',
].map((m) => m + ':read');
const tool = 'core_operations_review';
const token = async (userId: string, values = scopes) => {
  const secret = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({
    name: 'Read-only review',
    tokenHash: sha256(secret),
    tokenPrefix: secret.slice(0, 12),
    userId,
    scopes: values,
  });
  return 'Bearer ' + secret;
};
const call = (secret: string) =>
  request(app)
    .post('/api/agent/tools/' + tool)
    .set('Authorization', secret)
    .send({});
const count = (r: OperationsReview, key: string) => r.current.find((x) => x.key === key)?.count;
beforeEach(resetDb);
afterEach(() => vi.unstubAllEnvs());

it('reads only current unresolved work, counts jobs once and keeps raw questions and billing data private', async () => {
  const owner = await createUser({ role: 'admin', email: 'owner@private.test' });
  const user = await loggedIn(owner.email);
  const [job] = await db
    .insert(projects)
    .values({ name: 'Private synthetic job', status: 'active' })
    .returning();
  const link = async (data: object) =>
    (
      await db.execute<{ id: string }>(sql`insert into core.job_kickoff_events
    (job_id, operation_id, actor_id,actor_name,version,data)
    values(${job!.id},gen_random_uuid(),${owner.id},'Private staff','v1',${JSON.stringify(data)}::jsonb) returning id`)
    ).rows[0]!.id;
  const issue = { action: 'return', ownerId: owner.id, issue: 'Private example' };
  const a = await link(issue),
    b = await link(issue);
  await db.execute(sql`insert into core.inbox_items(type,status,dedupe_key,title,answer,answered_by_id,answered_at)
    values('decision','answered','review-1','Private example','Private decision',${owner.id},now())`);
  const overview = async () => (await user.get(path).expect(200)).body as OperationsReview;
  const totals = await overview();
  expect(count(totals, 'owner')).toBe(1);
  expect(count(totals, 'outside')).toBe(1);
  expect(totals.decisions).toEqual([{ label: 'Decision', count: 1 }]);
  expect(totals.usage?.totals.attempts).toBe(0);
  expect(JSON.stringify(totals)).not.toContain('Private');
  await link({ action: 'resolve', issueId: a });
  expect(count(await overview(), 'owner')).toBe(1);
  await link({ action: 'resolve', issueId: b });
  expect(count(await overview(), 'owner')).toBe(0);
  expect((await user.get('/api/today').expect(200)).body.canReviewOperations).toBe(true);
  await user.get(path + '?actor=' + owner.id).expect(400);
  const bot = await token(owner.id);
  const result = (await call(bot).expect(200)).body.result as OperationsReview;
  expect(result.current).toEqual(
    (await overview()).current.filter((m) => !['support', 'contact'].includes(m.key)),
  );
  expect(result.decisions).toEqual(totals.decisions);
  const mcp = await request(app)
    .post('/mcp')
    .set('Authorization', bot)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} } })
    .expect(200);
  expect(mcp.text).toContain('Jobs waiting on you');
  expect(mcp.text).not.toContain('Private example');
});

it('guards the role, owner identity, session and each assistant scope at source', async () => {
  const owner = await createUser({ role: 'admin', email: 'first@review.test' });
  const other = await createUser({ role: 'admin', email: 'second@review.test' });
  const pm = await createUser({ role: 'project_manager', email: 'foreman@review.test' });
  const user = await loggedIn(owner.email);
  await user.get(path).expect(403);
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  await user.get(path).expect(200);
  for (const actor of [other, pm]) {
    const session = await loggedIn(actor.email);
    await session.get(path).expect(403);
    expect((await session.get('/api/today')).body.canReviewOperations).toBeUndefined();
    await call(await token(actor.id)).expect(403);
  }
  for (const scope of scopes) {
    const limited = await token(
      owner.id,
      scopes.filter((s) => s !== scope),
    );
    await call(limited).expect(403);
    await request(app).get(path).set('Authorization', limited).expect(403);
  }
});

it('keeps Philadelphia calendar months correct across a daylight saving change and New Year', async () => {
  const owner = await createUser({ role: 'admin', email: 'boundary@private.test' });
  const p = (await loadPrincipal(db, owner.id))!;
  const r = await operationsReview(db, p, { period: 'previous' }, new Date('2026-04-01T04:00:00.000Z'));
  expect(r.usage).toMatchObject({ from: '2026-03-01T05:00:00.000Z', to: '2026-04-01T04:00:00.000Z' });
  expect((await operationsReview(db, p, {}, new Date('2027-01-01T04:59:59Z'))).month).toBe('2026-12');
  expect(
    (await operationsReview(db, p, { period: 'previous' }, new Date('2027-01-01T05:00:00Z'))).month,
  ).toBe('2026-12');
});

it('groups real visit checks by cause and counts retries once per visit without revealing private notes', async () => {
  const user = await createUser({ role: 'admin', email: 'causes@fixture.test' });
  const [job] = await db.insert(projects).values({ name: 'Private visit' }).returning();
  await db.execute(sql`with visits as (
    insert into core.field_visits(job_id,room_key,room,phase,visit_date,plan,fingerprint)
      values (${job.id},'room','Office','install',current_date,'{}','fixture') returning id,revision
  ) insert into core.field_evidence(visit_id,revision,basis,check_id,label,outcome,note,author_id,author,via,request_id,request_digest,due_date)
    select v.id,v.revision,'check',t.id,'Private label',t.outcome,'Private notes',${user.id},'Private worker','session',gen_random_uuid(),'fixture',current_date
    from visits v cross join (values ('feature-0','failed'),('feature-0','pending'),('point-0-video','failed'),
      ('room-photo','pending'),('rack-bench','failed'),('trade','pending'),('network','failed'),
      ('ack-private','failed'),('new-check','failed'),('dispatch','passed')) t(id,outcome)`);
  const result = await operationsReview(db, (await loadPrincipal(db, user.id))!, {});
  expect(Object.fromEntries(result.recovery.map((x) => [x.label, x.count]))).toEqual({
    'Testing or proof': 3,
    'Equipment or staging': 1,
    'Site or placement': 1,
    'Dispatch or crew': 1,
    'Other field checks': 1,
    'Field work or connectivity': 1,
  });
  expect(JSON.stringify(result.recovery)).not.toMatch(/private/i);
});

it('checks manual installment evidence and missing service records without issuing, counting payments twice or exposing contact data', async () => {
  const user = await createUser({ role: 'admin', email: 'owner@stage.test' });
  const actor = await loggedIn(user.email);
  const [customer] = await db.insert(customers).values({ displayName: 'Private client' }).returning();
  const [job] = await db
    .insert(projects)
    .values({ name: 'Private job', customerId: customer.id, priceCents: 5000000 })
    .returning();
  const today = localDate();
  await createMilestoneSchedule(db, job.id, { terms: 'newConstruction', acceptedOn: today, userId: user.id });
  const read = async () => (await actor.get(path).expect(200)).body as OperationsReview;
  const first = await read();
  expect(count(first, 'due_events')).toBe(1);
  expect(first.current.find((x) => x.key === 'due_events')?.href).toBe(
    '/projects/' + job.id + '?tab=invoices',
  );
  expect(count(first, 'change_invoices')).toBe(0);
  expect(count(first, 'change_review')).toBe(0);
  expect(count(first, 'contact')).toBe(1);
  expect(count(first, 'support')).toBe(0);
  expect(JSON.stringify(first)).not.toMatch(/Private|1500000|@stage/);
  await db.execute(sql`update core.invoice_milestones set paid_cents=1500 where job_id=${job.id} and seq=1`);
  const amended = await read();
  expect(count(amended, 'due_events')).toBe(0);
  expect(count(amended, 'event_review')).toBe(1);
  await db.execute(sql`insert into core.job_handovers(job_id,handover_on,programmed_on,trained_on,accepted_by,demonstration,training_summary,programming_summary)
    values (${job.id},${today},${today},${today},'Test client','Test proof','Training recorded','Programming complete')`);
  const changed = await read();
  expect(count(changed, 'support')).toBe(1);
  const device = (await call(await token(user.id)).expect(200)).body.result as OperationsReview;
  expect(count(device, 'support')).toBeUndefined();
  expect(count(device, 'contact')).toBeUndefined();
  expect((await db.execute(sql`select id from core.invoices`)).rows).toEqual([]);
});

it('counts late callback dates once, clips history to the local month and separates a later retest from another attempt', async () => {
  const user = await createUser({ role: 'admin', email: 'ops@date.test' });
  const p = (await loadPrincipal(db, user.id))!;
  const [lead] = await db.insert(leads).values({ title: 'Private job' }).returning();
  await db.execute(sql`insert into core.follow_ups (lead_id,due_on,created_at,done_at) values
    (${lead.id},'2026-03-30','2026-03-20','2026-04-07'),
    (${lead.id},'2026-03-30','2026-03-20',null),
    (${lead.id},'2026-03-27','2026-03-27T05:00:00Z','2026-03-28T03:55:00Z'),
    (${lead.id},'2026-03-19','2026-03-27T05:00:00Z',null)`);
  const [job] = await db.insert(projects).values({ name: 'Private room' }).returning();
  await db.execute(sql`with visits as (
    insert into core.field_visits(job_id,room_key,room,phase,visit_date,plan,fingerprint)
    values (${job.id},'rack','Rack','install','2026-03-10','{}','fixture') returning id,revision
  ) insert into core.field_evidence(visit_id,revision,basis,check_id,label,outcome,note,author_id,author,via,request_id,request_digest,created_at,due_date)
    select v.id,v.revision,t.basis,'rack-bench','Private check',t.outcome,'Private',${user.id},'Private','session',gen_random_uuid(),'test',t.created::timestamptz,'2026-03-11'
    from visits v cross join (values ('spec-1','failed','2026-03-10T22:00Z'),
      ('spec-1','passed','2026-03-11T02:00Z'),('spec-2','passed','2026-03-11T09:00Z')) t(basis,outcome,created)`);
  const now = new Date('2026-04-10T12:00Z');
  const summary = () => operationsReview(db, p, { period: 'previous' }, now);
  const first = await summary();
  expect(first.monthTotals.find((x) => x.key === 'late_callbacks')).toMatchObject({
    count: 1,
    detail: expect.stringContaining('2 days'),
  });
  expect(first.monthTotals.find((x) => x.key === 'retests')?.count).toBe(0);
  await db.execute(sql`update core.field_evidence set basis='spec-1' where basis='spec-2'`);
  expect((await summary()).monthTotals.find((x) => x.key === 'retests')?.count).toBe(1);
  expect(
    (await operationsReview(db, p, {}, now)).monthTotals.find((x) => x.key === 'late_callbacks')?.count,
  ).toBe(0);
});
