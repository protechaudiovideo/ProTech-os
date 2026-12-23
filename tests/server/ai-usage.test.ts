import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog, engineeringRuns, projects } from '@shared/schema';
import { loadPrincipal, type Principal } from '../../server/access/permissions';
import { aiUsage } from '../../server/today/ai-usage';
import { createUser, db, resetDb } from './helpers';

const from = new Date('2026-12-01T05:00:00Z'), to = new Date('2027-01-01T05:00:00Z');
const start = from.toISOString(), end = to.toISOString();
const environment = 'usage-test', model = 'gpt-6.3-astra';
const read = (p = owner) => aiUsage(db, p, from, to);
const token = (...scopes: string[]): Principal => ({ ...owner, via: 'token', scopes });
let owner: Principal;

beforeEach(async () => {
  await resetDb();
  const user = await createUser({ email: 'usage-review@fixture.test', role: 'admin' });
  vi.stubEnv('PROTECH_OWNER_USER_ID', user.id);
  vi.stubEnv('VERCEL_ENV', environment);
  owner = (await loadPrincipal(db, user.id))!;
  await db.execute(sql`insert into proposals.tenants(id,name,company,created_at,updated_at)
    values ('protech','Test','{}','now','now'),('other','Other','{}','now','now')`);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('requires the active owner, rejects devices, and validates the business month', async () => {
  const other = await createUser({ email: 'admin2@fixture.test', role: 'admin' });
  await expect(read((await loadPrincipal(db, other.id))!)).rejects.toMatchObject({ status: 403 });
  await expect(read({ ...owner, via: 'device' })).rejects.toMatchObject({ status: 403 });
  await expect(read({ ...owner, isAdmin: false })).rejects.toMatchObject({ status: 403 });
  await expect(aiUsage(db, owner, to, from)).rejects.toMatchObject({ status: 400 });
  await expect(aiUsage(db, owner, new Date('invalid'), to)).rejects.toMatchObject({ status: 400 });
  await expect(read()).resolves.toMatchObject({ from: start, to: end, currency: 'USD', tasks: [], totals: { attempts: 0 } });
  vi.stubEnv('PROTECH_OWNER_USER_ID', '');
  await expect(read()).rejects.toMatchObject({ status: 403 });
});

it('uses the detailed sales receipt once, counts Engineering separately, and converts hundredths of a cent', async () => {
  const id = randomUUID(), request = randomUUID(), estimate = randomUUID();
  await db.execute(sql`insert into proposals.consultations(id,source,title,duration_seconds,transcript)
    values (${id},'paste','PRIVATE',3600,'PRIVATE')`);
  await db.execute(sql`insert into proposals.consultation_runs(id,consultation_id,kind,status,model,started_at,ms,cost_micro_cents)
    values (${request},${id},'draft','ok',${model},${start},1111,11),
      (gen_random_uuid(),${id},'draft','ok','claude-legacy',${start},780,17),
      (gen_random_uuid(),${id},'transcribe','ok','deepgram nova-3',${start},95,0),
      (gen_random_uuid(),${id},'draft','failed','PRIVATE',${start},null,3)`);
  await db.execute(sql`insert into proposals.estimate_runs(id,tenant_id,kind,source_id,request_id,status,started_at,finished_at,cost_micros,report)
    values (${estimate},'protech','native',${id},${request},'completed',${start},${start}::timestamptz + interval '1.25s',1123,
      '{"engineering":{"costCents":99},"notes":"PRIVATE"}'),
      (gen_random_uuid(),'protech','studio','blind:PRIVATE',gen_random_uuid(),'failed',${start},null,122,null),
      (gen_random_uuid(),'protech','studio','PRIVATE',gen_random_uuid(),'running',${start},null,null,null),
      (gen_random_uuid(),'other','native','PRIVATE',gen_random_uuid(),'completed',${start},null,80000,null)`);
  await db.insert(engineeringRuns).values({ id: estimate, model, environment, startedAt: from, costMicros: 350, incomplete: false });
  const result = await read(token('proposals:read'));
  expect(result.totals).toEqual({ attempts: 7, metered: 5, incurredMicros: 3595, reservedMicros: 0,
    unknownCost: 4, timed: 3, durationMs: 2125 });
  expect(result.tasks.map(t => t.id)).toEqual(['engineering_estimate', 'sales_calibration', 'sales_draft',
    'sales_estimate', 'sales_other_draft', 'sales_replay', 'sales_transcribe']);
  expect(result.tasks.find(t => t.id === 'sales_transcribe')).toMatchObject({ provider: 'Deepgram', unknownCost: 1, durationMs: 95 });
  expect(JSON.stringify(result)).not.toContain('PRIVATE');
  expect(JSON.stringify(result)).not.toContain(request);
});

it('keeps recorded cost, prices only known historical counters and excludes cache, other environments and adjacent periods', async () => {
  const common = { model, environment, startedAt: from, incomplete: false, quoteId: 'PRIVATE',
    inputTokens: 100, cachedTokens: 20, outputTokens: 5, searches: 1 };
  await db.insert(engineeringRuns).values([
    { ...common, id: randomUUID() },
    { ...common, id: randomUUID(), costMicros: 523, incomplete: true, extra: true },
    { ...common, id: randomUUID(), model: 'PRIVATE' },
    { ...common, id: randomUUID(), cachedTokens: 120 },
    { ...common, id: randomUUID(), model: 'local-cache', costMicros: 0 },
    { ...common, id: randomUUID(), environment: 'other' },
    { ...common, id: randomUUID(), startedAt: new Date(+from - 1) },
    { ...common, id: randomUUID(), startedAt: to },
  ]);
  const sample = { entityId: randomUUID(), actorKind: 'user', module: 'proposals', entity: 'engineering_sample' };
  const finish = { ...sample, action: 'engineering.sample.finished', after: {
    inputCount: 10, outputCount: 1, searches: 0, status: 'failed', citations: ['PRIVATE'] } };
  await db.insert(auditLog).values([
    { ...sample, action: 'engineering.sample.started', at: new Date(+to - 500), after: { model, environment } },
    { ...finish, at: new Date(+to + 500) }, { ...finish, at: new Date(+to + 750) },
    { ...sample, entityId: randomUUID(), action: 'engineering.sample.started', at: from, after: { model, environment: 'other' } },
  ]);
  const result = await read();
  expect(result.totals).toEqual({ attempts: 5, metered: 3, incurredMicros: 10848 + 523 + 120, reservedMicros: 0,
    unknownCost: 3, timed: 1, durationMs: 1000 });
  expect(result.tasks.find(t => t.id === 'engineering_sample')).toMatchObject({ attempts: 1, incurredMicros: 120 });
  expect(JSON.stringify(result)).not.toContain('PRIVATE');
});

it('separates held funds from receipts and ignores replays, without leaking other modules through totals or gaps', async () => {
  const original = randomUUID(), field = randomUUID();
  const [project] = await db.insert(projects).values({ name: 'PRIVATE' }).returning();
  await db.execute(sql`insert into core.engineering_field(id,job_id,user_id,request_id,question)
    values (${field},${project!.id},${owner.userId},gen_random_uuid(),'PRIVATE')`);
  await db.insert(engineeringRuns).values({ id: field, environment, model, startedAt: from, costMicros: 88, incomplete: false });
  await db.execute(sql`insert into core.daily_report_dictations(id,author_id,report_date,fingerprint,job_ids,model,status,reserved_micros,cost_micros,created_at)
    values (${original},${owner.userId},'2026-11-29','a','{}',${model},'complete',500,49,${start}),
      (gen_random_uuid(),${owner.userId},'2026-12-02','b','{}',${model},'reserved',650,null,${start}),
      (gen_random_uuid(),${owner.userId},'2026-12-03','c','{}',${model},'unverified',400,null,${start}),
      (gen_random_uuid(),${owner.userId},'2026-12-03','d','{}',${model},'unverified',500,71,${start}),
      (gen_random_uuid(),${owner.userId},'2026-12-03','e','{}',${model},'reserved',720,null,${end})`);
  const receipt = { module: 'projects', entity: 'daily_report_dictation', entityId: original, actorKind: 'user',
    action: 'daily_report.organized' };
  await db.insert(auditLog).values([
    { ...receipt, at: new Date(+from + 1542), after: { reused: false } },
    { ...receipt, at: new Date(+from + 8000), after: { reused: true } },
  ]);
  const noFetch = vi.fn();
  vi.stubGlobal('fetch', noFetch);
  const result = await read(token('projects:write', 'crm:read'));
  expect(result.totals).toEqual({ attempts: 5, metered: 3, incurredMicros: 208, reservedMicros: 1050, unknownCost: 2, timed: 1, durationMs: 1542 });
  expect(result.tasks.map(t => t.id)).toEqual(['daily_report', 'engineering_field']);
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE|sales|parking|photo|proposals/i);
  for (const p of [token('projects:read'), token('crm:read'), token('proposals:read'), token(),
    { ...token('*'), access: { ...owner.access, crm: 'none' as const } }]) {
    const limited = await read(p);
    expect(limited.tasks).toEqual([]);
    expect(limited.totals).toMatchObject({ attempts: 0, incurredMicros: 0, durationMs: 0, reservedMicros: 0 });
    expect(limited.gaps.join(' ')).not.toMatch(/daily report|field engineering/i);
  }
  expect(noFetch).not.toHaveBeenCalled();
});

async function opportunity() {
  await db.execute(sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at)
    values ('c','protech','PRIVATE',1,'now','now')`);
  await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
    values ('o','protech','c','PRIVATE','new',1,'now','now')`);
}

it('times only the exact completed proposal revision and keeps historical charges after a new revision', async () => {
  await opportunity();
  const revision = randomUUID();
  await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
    values ('q','protech','o','1',1,'presented','2035-12-01','{}',1,${start},${start})`);
  await db.execute(sql`insert into core.engineering_reviews(tenant_id,quote_id,visibility,author_id,fingerprint,revision,quote_rev,result,status,checked_at)
    values ('protech','q','private',${owner.userId},'PRIVATE',${revision},1,'{}','completed',${start}::timestamptz + interval '8.4s')`);
  await db.insert(engineeringRuns).values({ id: revision, quoteId: 'q', environment, model, startedAt: from,
    outcome: 'completed', costMicros: 9001, incomplete: false });
  expect((await read()).totals).toMatchObject({ attempts: 1, timed: 1, durationMs: 8400, incurredMicros: 9001 });
  await db.execute(sql`update core.engineering_reviews set revision=gen_random_uuid(),checked_at=now() where quote_id='q'`);
  expect((await read()).totals).toMatchObject({ attempts: 1, timed: 0, durationMs: 0, incurredMicros: 9001 });
});

it('shows identifiable unpriced completions, skips damaged metadata, stale reads and disabled reads', async () => {
  await db.execute(sql`insert into core.parking_tickets(client_id,read_status,read_started_at,read_at,read_model,read_usage)
    values (gen_random_uuid(),'read',${start},${start}::timestamptz + interval '2s','PRIVATE','{}'),
      (gen_random_uuid(),'needs_reading',${start},null,null,null),
      (gen_random_uuid(),'read',${start},${start}::timestamptz - interval '1h','PRIVATE','{}')`);
  await opportunity();
  await db.execute(sql`insert into proposals.transcripts(id,tenant_id,opportunity_id,title,source_kind,source_key,content_hash,transcript,segments,
      provider,analysis,status,created_at,updated_at)
    select n,'protech','o','PRIVATE','pasted',n,n,'PRIVATE','[]','{"provider":"openai"}',analysis,'review','now','now'
    from (values ('one','{"generatedAt":"2026-12-05T12:00:00.000Z","notes":"PRIVATE"}'),
      ('two','{"generatedAt":"2026-12-99T12:00:00.000Z"}'), ('three','not json')) t(n,analysis)`);
  await db.insert(auditLog).values({ module: 'core', entity: 'integration', entityId: 'openai', actorKind: 'user',
    action: 'integration.sales_sample', at: from, after: { passed: true } });
  expect((await read(token('proposals:read'))).tasks.map(t => t.id)).toEqual(['proposal_openai']);
  expect((await read(token('parkingtickets:read'))).tasks.map(t => t.id)).toEqual(['parking_read']);
  const result = await read(token('*:read'));
  expect(result.totals).toEqual({ attempts: 3, metered: 0, incurredMicros: 0, reservedMicros: 0, unknownCost: 3, timed: 1, durationMs: 2000 });
  expect(JSON.stringify(result)).not.toContain('PRIVATE');
});
