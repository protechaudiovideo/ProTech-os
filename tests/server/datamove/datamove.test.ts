// Phase 6 data move: the framework (read-only sources, runner, checks, lease, production guard, admin
// API) and the KGEAR and Origin copiers, run against each app's real source schema (fixtures/).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, eq, sql } from 'drizzle-orm';
import { customers, datamoveChecks, datamoveCopiedRows, datamoveRuns, datamoveSteps, datamoveUnmatched, kgearProjects, originAmplifierSpecs, originSavedConfigs, originSpeakerSpecs } from '@shared/schema';
import { agent, createUser, db, loggedIn, resetDb } from '../helpers';
import { openSource, readOnlyOptions } from '../../../server/datamove/source';
import { datamoveBlocked, startRun, tick } from '../../../server/datamove/runner';
import { loadPeople, Matcher } from '../../../server/datamove/matching';
import { COPIERS } from '../../../server/datamove/registry';
import { csvCell } from '../../../server/datamove/routes';
import { listJobs } from '../../../server/platform/jobs';
import { ensureOriginCatalog } from '../../../server/origin/catalog';
import { createSourceDb, dropSourceDb, onSource } from './source-db';

let kgearUrl: string;
let originUrl: string;

beforeAll(async () => {
  kgearUrl = await createSourceDb('kgear', ['kgear-schema.sql', 'kgear-seed.sql']);
  originUrl = await createSourceDb('origin', ['origin-schema.sql', 'origin-seed.sql']);
});

afterAll(async () => {
  await dropSourceDb('kgear');
  await dropSourceDb('origin');
});

const saved = { ...process.env };
afterEach(() => {
  for (const k of ['VERCEL_ENV', 'ALLOW_PRODUCTION_DATAMOVE', 'SRC_KGEAR_DATABASE_URL', 'SRC_ORIGIN_DATABASE_URL']) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function admin() {
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
  return loggedIn('ben@protech.example');
}

/** Ticks until no run is active (each tick with the given options). */
async function runToEnd(opts: Parameters<typeof tick>[1] = {}) {
  const messages: string[] = [];
  for (let i = 0; i < 50; i++) {
    const msg = await tick(db, opts);
    messages.push(msg);
    if (msg === 'No data move is running.') return messages;
  }
  throw new Error(`Run did not finish: ${messages.join(' | ')}`);
}

async function checksOf(runId: number) {
  const rows = await db.select().from(datamoveChecks).where(eq(datamoveChecks.runId, runId)).orderBy(asc(datamoveChecks.id));
  return Object.fromEntries(rows.map((c) => [`${c.step ?? 'run'}.${c.kind}`, c]));
}

describe('source databases are read-only', () => {
  it('a write through a source connection fails, inside and outside a read transaction', async () => {
    const source = await openSource(kgearUrl);
    try {
      await expect(source.client.query("insert into users (username, password_hash) values ('x', 'y')")).rejects.toThrow(/read-only transaction/);
      await expect(source.query('delete from projects')).rejects.toThrow(/read-only transaction/);
      await expect(source.read((q) => q("update projects set name = 'changed'"))).rejects.toThrow(/read-only transaction/);
      await expect(source.query('create table should_not_exist (id int)')).rejects.toThrow(/read-only transaction/);
      // Even if the session setting were lost (a pooler dropping start-up options), every read runs in
      // BEGIN ... READ ONLY, so writes are still refused.
      await source.client.query('set default_transaction_read_only = off');
      await expect(source.query('delete from projects')).rejects.toThrow(/read-only transaction/);
      expect((await source.query<{ n: string }>('select count(*) as n from projects'))[0]!.n).toBe('6');
    } finally {
      await source.close();
    }
    const rows = await onSource(kgearUrl, async (c) => (await c.query("select name from projects where id = 1")).rows);
    expect(rows[0].name).toBe('Riverside Bar');
  });

  it('without start-up options (a pooler that refuses them, like Neon\'s): still read-only, and the time limit applies', async () => {
    const source = await openSource(kgearUrl, { startupOptions: false });
    try {
      expect((await source.client.query('show default_transaction_read_only')).rows[0].default_transaction_read_only).toBe('off');
      await expect(source.query('delete from projects')).rejects.toThrow(/read-only transaction/);
      await expect(source.read((q) => q("update projects set name = 'changed'"))).rejects.toThrow(/read-only transaction/);
      expect((await source.query<{ statement_timeout: string }>('show statement_timeout'))[0]!.statement_timeout).toBe('2min');
      expect((await source.query<{ n: string }>('select count(*) as n from projects'))[0]!.n).toBe('6');
    } finally {
      await source.close();
    }
  });

  it('keeps options already in the address and adds the read-only one', () => {
    expect(readOnlyOptions('postgres://u@h/db?options=-c%20search_path%3Dapp')).toBe('-c search_path=app -c default_transaction_read_only=on -c statement_timeout=120000');
    expect(readOnlyOptions('postgres://u@h/db')).toContain('-c default_transaction_read_only=on');
  });

  it('timestamps come through as the database text, never via a JavaScript Date', async () => {
    const source = await openSource(kgearUrl);
    const [row] = await source.query<{ created_at: string }>('select created_at from projects where id = 1');
    await source.close();
    expect(typeof row!.created_at).toBe('string');
  });
});

describe('production guard', () => {
  beforeEach(resetDb);

  it('refuses to start or run in production unless ALLOW_PRODUCTION_DATAMOVE=true', async () => {
    const a = await admin();
    process.env.SRC_KGEAR_DATABASE_URL = kgearUrl;
    process.env.VERCEL_ENV = 'production';
    expect(datamoveBlocked()).toMatch(/ALLOW_PRODUCTION_DATAMOVE/);
    const res = await a.post('/api/admin/datamove/apps/kgear/start');
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/production/);
    await expect(startRun(db, 'kgear', null)).rejects.toThrow(/production/);

    // A run queued before (e.g. on a preview promoted to production) is not touched either.
    delete process.env.VERCEL_ENV;
    const run = await startRun(db, 'kgear', null);
    process.env.VERCEL_ENV = 'production';
    expect(await tick(db)).toMatch(/^Refused/);
    expect((await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run.id)))[0]!.status).toBe('queued');
    expect(await db.select().from(kgearProjects)).toHaveLength(0);

    process.env.ALLOW_PRODUCTION_DATAMOVE = 'true';
    expect(datamoveBlocked()).toBeNull();
    await runToEnd();
    expect((await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run.id)))[0]!.status).toBe('done');
    const final = await a.post('/api/admin/datamove/apps/kgear/start');
    expect(final.status).toBe(201);
    expect(final.body.kind).toBe('final');
  });

  it('a preview run is a rehearsal', async () => {
    process.env.SRC_KGEAR_DATABASE_URL = kgearUrl;
    process.env.VERCEL_ENV = 'preview';
    const run = await startRun(db, 'kgear', null);
    expect(run).toMatchObject({ kind: 'rehearsal', environment: 'preview', status: 'queued' });
  });
});

describe('KGEAR copier', () => {
  beforeEach(async () => {
    await resetDb();
    process.env.SRC_KGEAR_DATABASE_URL = kgearUrl;
  });

  it('copies saved projects to the owners matched by email, in batches across ticks, with checks', async () => {
    const a = await admin();
    const start = await a.post('/api/admin/datamove/apps/kgear/start');
    expect(start.status).toBe(201);
    expect((await a.post('/api/admin/datamove/apps/kgear/start')).status).toBe(409);

    // A clock that moves 400 ms per look, with a 1 s budget: each tick copies a batch or two, then pauses.
    let clock = 0;
    const messages = await runToEnd({ batchSize: 2, budgetMs: 1000, now: () => (clock += 400) });
    expect(messages.filter((m) => m.includes('paused')).length).toBeGreaterThanOrEqual(2);
    const [run] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, start.body.id));
    expect(run).toMatchObject({ status: 'done', kind: 'rehearsal', environment: 'local' });
    expect(run!.ticks).toBeGreaterThanOrEqual(3);

    const ben = (await loadPeople(db)).get('ben@protech.example');
    const rows = await db.execute<{ id: number; user_id: string; name: string; data: unknown; created_at: string; updated_at: string }>(
      sql`select id, user_id, name, data, created_at::text, updated_at::text from kgear.projects order by id`,
    );
    expect(rows.rows.map((r) => r.id)).toEqual([1, 2, 5]);
    expect(rows.rows.every((r) => r.user_id === ben)).toBe(true);
    expect(rows.rows[2]).toMatchObject({ name: 'Gym "Studio B"', created_at: '2025-06-09 18:45:00+00', updated_at: '2025-06-10 07:05:00+00' });
    expect(rows.rows[0]!.data).toEqual({ zones: [{ name: 'Main Bar', appType: 'bar-restaurant', speakers: [{ speakerId: 'gh8', count: '6' }, { speakerId: 'gs12', count: '2' }] }] });

    const [step] = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, run!.id));
    expect(step).toMatchObject({ status: 'done', rowsRead: 6, rowsWritten: 3, rowsSkipped: 3, cursor: '7', skipped: { 'owner has no ProTech OS user': 3 } });

    const checks = await checksOf(run!.id);
    expect(checks['run.tables']!.status).toBe('pass');
    expect(checks['projects.columns']!.status).toBe('pass');
    expect(checks['projects.count']).toMatchObject({ status: 'warn' });
    expect(checks['projects.count']!.details).toMatchObject({ sourceTotal: 6, eligible: 6, expected: 3, present: 3, targetTotal: 3 });
    expect(checks['projects.sample']!.status).toBe('pass');
    expect(checks['run.unmatched']!.status).toBe('warn');
    expect(checks['projects.extra']).toBeUndefined();

    const unmatched = await db.select().from(datamoveUnmatched).where(eq(datamoveUnmatched.runId, run!.id)).orderBy(sql`${datamoveUnmatched.key} collate "C"`);
    expect(unmatched.map((u) => [u.kind, u.key, u.label, u.rows])).toEqual([
      ['person', '(no email) kgear user #4', 'KGEAR user #4', 1],
      ['person', 'admin@kgear.local', 'Admin User', 1],
      ['person', 'sam@soundco.example', 'Sam Dealer', 1],
    ]);
    expect(unmatched[2]!.details).toMatchObject({ what: { 'KGEAR projects': 1 }, examples: ['projects #3'] });

    const csv = await a.get(`/api/admin/datamove/runs/${run!.id}/unmatched.csv?kind=person`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toContain(`datamove-kgear-run${run!.id}-unmatched-people.csv`);
    expect(csv.text.split('\r\n')[0]).toBe('Email,Name,Rows not copied,What,Examples');
    expect(csv.text).toContain('sam@soundco.example,Sam Dealer,1,KGEAR projects: 1,projects #3');

    // New ProTech OS projects get ids after the copied ones.
    const [{ next }] = (await db.execute<{ next: string }>(sql`select nextval(pg_get_serial_sequence('kgear.projects', 'id'))::text as next`)).rows as [{ next: string }];
    expect(Number(next)).toBeGreaterThan(5);
  });

  it('a rerun updates instead of duplicating, and picks up people added since', async () => {
    await admin();
    await startRun(db, 'kgear', null);
    await runToEnd();
    await onSource(kgearUrl, (c) => c.query("update projects set name = 'Riverside Bar (v2)' where id = 1"));
    await createUser({ email: 'sam@soundco.example', name: 'Sam', role: 'project_manager' });
    try {
      const run2 = await startRun(db, 'kgear', null);
      await runToEnd({ batchSize: 4 });
      const rows = await db.select().from(kgearProjects).orderBy(asc(kgearProjects.id));
      expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 5]);
      expect(rows[0]!.name).toBe('Riverside Bar (v2)');
      const copied = await db.select().from(datamoveCopiedRows).orderBy(asc(datamoveCopiedRows.targetKey));
      expect(copied.map((c) => [c.targetKey, c.firstRunId < run2.id, c.lastRunId === run2.id])).toEqual([
        ['1', true, true],
        ['2', true, true],
        ['3', false, true],
        ['5', true, true],
      ]);
      const checks = await checksOf(run2.id);
      expect(checks['projects.count']!.details).toMatchObject({ present: 4, expected: 4 });
      expect(checks['projects.sample']!.status).toBe('pass');
      // A third run with nothing new changes nothing.
      const before = await db.execute(sql`select * from kgear.projects order by id`);
      await startRun(db, 'kgear', null);
      await runToEnd();
      expect((await db.execute(sql`select * from kgear.projects order by id`)).rows).toEqual(before.rows);
    } finally {
      await onSource(kgearUrl, (c) => c.query("update projects set name = 'Riverside Bar' where id = 1"));
    }
  });

  it('never overwrites a row made in ProTech OS that has the same id; reports it as a conflict', async () => {
    await admin();
    const ben = (await loadPeople(db)).get('ben@protech.example')!;
    await db.insert(kgearProjects).values({ id: 2, userId: ben, name: 'Made in ProTech OS', data: { zones: [] } });
    const run = await startRun(db, 'kgear', null);
    await runToEnd();
    const rows = await db.select().from(kgearProjects).orderBy(asc(kgearProjects.id));
    expect(rows.map((r) => [r.id, r.name])).toEqual([
      [1, 'Riverside Bar'],
      [2, 'Made in ProTech OS'],
      [5, 'Gym "Studio B"'],
    ]);
    const checks = await checksOf(run.id);
    expect(checks['projects.conflicts']).toMatchObject({ status: 'fail' });
    expect(checks['projects.conflicts']!.message).toMatch(/id already used by a row made in ProTech OS \(1; e\.g\. 2\)/);
    // Only rows the copy wrote are sampled, so the ProTech OS row is not compared against the source.
    expect(checks['projects.sample']!.status).toBe('pass');
  });

  it('warns about source columns and tables it does not know, and fails clearly on a missing column', async () => {
    await onSource(kgearUrl, (c) => c.query('alter table projects add column color text; create table promo_codes (id serial primary key, code text); insert into promo_codes (code) values (\'X\')'));
    try {
      await admin();
      const run = await startRun(db, 'kgear', null);
      await runToEnd();
      const checks = await checksOf(run.id);
      expect(checks['projects.columns']).toMatchObject({ status: 'warn', message: 'public.projects has 1 column the copy does not know (not copied): color.' });
      expect(checks['run.tables']).toMatchObject({ status: 'warn' });
      expect(checks['run.tables']!.message).toContain('public.promo_codes (1 row)');

      await onSource(kgearUrl, (c) => c.query('alter table projects rename column name to title'));
      const run2 = await startRun(db, 'kgear', null);
      await runToEnd();
      const [after] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run2.id));
      expect(after!.status).toBe('failed');
      expect(after!.error).toMatch(/public\.projects is missing 1 column the copy expects: name/);
      const [step] = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, run2.id));
      expect(step).toMatchObject({ status: 'failed', rowsRead: 0 });

      // Fixed at the source (here: the column is back), the run resumes and finishes.
      await onSource(kgearUrl, (c) => c.query('alter table projects rename column title to name'));
      const a = await loggedIn('ben@protech.example');
      expect((await a.post(`/api/admin/datamove/runs/${run2.id}/resume`)).status).toBe(200);
      await runToEnd();
      expect((await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run2.id)))[0]!.status).toBe('done');
    } finally {
      await onSource(kgearUrl, (c) => c.query('alter table projects drop column if exists color; drop table if exists promo_codes'));
    }
  });

  it('a lease keeps a second worker out; with no active run the worker does nothing', async () => {
    expect(await tick(db)).toBe('No data move is running.');
    await startRun(db, 'kgear', null);
    await db.execute(sql`insert into datamove.lease (name, holder, expires_at) values ('worker', 'someone-else', now() + interval '5 minutes')`);
    expect(await tick(db)).toBe('Another worker is copying.');
    await db.execute(sql`update datamove.lease set expires_at = now() - interval '1 second'`);
    await runToEnd();
    expect(await db.select().from(datamoveRuns)).toMatchObject([{ status: 'done' }]);
    expect(await db.execute(sql`select * from datamove.lease`)).toMatchObject({ rows: [] });
  });

  it('a run fails clearly when the source cannot be opened', async () => {
    process.env.SRC_KGEAR_DATABASE_URL = kgearUrl.replace(/dm_src_kgear$/, 'dm_src_does_not_exist');
    const run = await startRun(db, 'kgear', null);
    await tick(db);
    const [after] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run.id));
    expect(after!.status).toBe('failed');
    expect(after!.error).toMatch(/Could not open the source database \(SRC_KGEAR_DATABASE_URL\): .*does not exist/);
  });
});

describe('Origin copier', () => {
  beforeEach(async () => {
    await resetDb();
    process.env.SRC_ORIGIN_DATABASE_URL = originUrl;
  });

  it('replaces the seeded catalog with production’s, keeps ids, checks prices and copies saved projects', async () => {
    await ensureOriginCatalog(db); // what every ProTech OS start-up leaves in an empty database
    await admin();
    await createUser({ email: 'mike@protech.example', name: 'Mike', role: 'technician' });
    const run = await startRun(db, 'origin', null);
    await runToEnd({ batchSize: 40 });
    const [after] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, run.id));
    expect(after!.status).toBe('done');

    expect(await db.$count(originSpeakerSpecs)).toBe(135);
    expect(await db.$count(originAmplifierSpecs)).toBe(20);
    const [s3] = await db.select().from(originSpeakerSpecs).where(eq(originSpeakerSpecs.id, 3));
    expect(s3!.notes).toBe('Edited on the Database page');
    const [s135] = await db.select().from(originSpeakerSpecs).where(eq(originSpeakerSpecs.id, 135));
    expect(s135).toMatchObject({ name: 'FX-TEST-8', hiZTaps: [{ voltage: '70V', wattage: 16 }, { voltage: '70V', wattage: 32 }] });
    const [a1] = await db.select().from(originAmplifierSpecs).where(eq(originAmplifierSpecs.id, 1));
    expect(a1).toMatchObject({ model: 'ProA125.1', price: 949.5 });

    const configs = await db.select().from(originSavedConfigs).orderBy(asc(originSavedConfigs.id));
    const people = await loadPeople(db);
    expect(configs.map((c) => [c.id, c.userId, c.shareToken])).toEqual([
      [1, people.get('ben@protech.example'), 'share-fixture-0001'],
      [2, people.get('mike@protech.example'), null],
      [4, people.get('ben@protech.example'), null],
    ]);
    const steps = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, run.id)).orderBy(asc(datamoveSteps.position));
    expect(steps.map((s) => [s.key, s.rowsWritten, s.rowsReplaced, s.rowsSkipped])).toEqual([
      ['speaker_specs', 135, 134, 0],
      ['amplifier_specs', 20, 20, 0],
      ['saved_configs', 3, 0, 1],
      ['datasheets', 2, 0, 0],
    ]);

    const checks = await checksOf(run.id);
    expect(checks['run.tables']).toMatchObject({ status: 'pass', message: 'All 8 source tables are known to the copy.' });
    expect(checks['amplifier_specs.money']).toMatchObject({ status: 'pass' });
    expect(checks['amplifier_specs.money']!.details).toMatchObject({ sourceCents: checks['amplifier_specs.money']!.details!.targetCents });
    for (const k of ['speaker_specs.count', 'amplifier_specs.count', 'datasheets.count', 'speaker_specs.sample', 'amplifier_specs.sample', 'saved_configs.sample', 'datasheets.sample']) {
      expect(checks[k]!.status, k).toBe('pass');
    }
    expect(checks['saved_configs.count']!.status).toBe('warn');
    const unmatched = await db.select().from(datamoveUnmatched).where(eq(datamoveUnmatched.runId, run.id));
    expect(unmatched.map((u) => u.key)).toEqual(['pat@designfirm.example']);

    // The catalog sequences are past the copied ids, so a speaker added in ProTech OS gets a new id.
    const [added] = await db.insert(originSpeakerSpecs).values({ name: 'New in ProTech OS' }).returning();
    expect(added!.id).toBe(136);
  });

  it('a row that breaks a unique rule in ProTech OS is skipped and reported; the rest are copied', async () => {
    await ensureOriginCatalog(db);
    // Made in ProTech OS: an amplifier whose model production also added under another id.
    await db.insert(originAmplifierSpecs).values({ id: 500, model: 'ProA-DUP' });
    await onSource(originUrl, (c) => c.query("insert into amplifier_specs (id, model, price) values (21, 'ProA-DUP', 100)"));
    try {
      const run = await startRun(db, 'origin', null);
      await runToEnd();
      const checks = await checksOf(run.id);
      expect(checks['amplifier_specs.conflicts']).toMatchObject({ status: 'fail' });
      expect(checks['amplifier_specs.conflicts']!.message).toMatch(/rejected by ProTech OS: duplicate key value violates unique constraint "amplifier_specs_model_unique" \(1; e\.g\. 21\)/);
      expect(checks['amplifier_specs.count']!.status).toBe('warn');
      expect(checks['amplifier_specs.money']!.message).toMatch(/100\.00 is in source rows that were not copied/);
      expect(await db.$count(originAmplifierSpecs)).toBe(21); // 20 copied + the ProTech OS one
      const [mine] = await db.select().from(originAmplifierSpecs).where(eq(originAmplifierSpecs.id, 500));
      expect(mine!.model).toBe('ProA-DUP');
      expect(checks['amplifier_specs.extra']).toMatchObject({ status: 'warn' });
      expect(checks['amplifier_specs.extra']!.details).toMatchObject({ notFromCopy: ['500'] });
    } finally {
      await onSource(originUrl, (c) => c.query('delete from amplifier_specs where id = 21'));
    }
  });
});

describe('matching helpers', () => {
  beforeEach(resetDb);

  it('customers go through the CRM matching; misses are listed with the reason', async () => {
    const [c] = await db.insert(customers).values({ displayName: 'Lakeside Residence', email: 'owner@lakeside.example' }).returning();
    const m = new Matcher(db, new Map());
    expect(await m.customer({ email: 'OWNER@lakeside.example' }, { key: 'clients #1', label: 'Lakeside', what: 'jobs' })).toBe(c!.id);
    expect(await m.customer({ email: 'nobody@nowhere.example', name: 'Nobody' }, { key: 'clients #2', label: 'Nobody', what: 'jobs', ref: 'jobs #9' })).toBeNull();
    expect(m.person('Someone@Example.com', { name: 'Someone', what: 'things' })).toBeNull();
    const [run] = await db.insert(datamoveRuns).values({ app: 'test', kind: 'rehearsal', environment: 'local' }).returning();
    await db.transaction((tx) => m.flush(tx, run!.id));
    const rows = await db.select().from(datamoveUnmatched).orderBy(sql`${datamoveUnmatched.kind} collate "C"`);
    expect(rows.map((r) => [r.kind, r.key, r.rows])).toEqual([
      ['customer', 'clients #2', 1],
      ['person', 'someone@example.com', 1],
    ]);
    expect(rows[0]!.details).toMatchObject({ reason: 'no customer matches', what: { jobs: 1 }, examples: ['jobs #9'] });
  });
});

describe('Data move admin API and job', () => {
  beforeEach(resetDb);

  it('is for admins only', async () => {
    expect((await agent().get('/api/admin/datamove')).status).toBe(401);
    await createUser({ email: 'pm@protech.example', role: 'project_manager' });
    const pm = await loggedIn('pm@protech.example');
    expect((await pm.get('/api/admin/datamove')).status).toBe(403);
    expect((await pm.post('/api/admin/datamove/apps/kgear/start')).status).toBe(403);
  });

  it('lists every copier, whether its address is set (never the address), and the latest run', async () => {
    const a = await admin();
    process.env.SRC_ORIGIN_DATABASE_URL = originUrl;
    delete process.env.SRC_KGEAR_DATABASE_URL;
    const res = await a.get('/api/admin/datamove');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ environment: 'local', kind: 'rehearsal', blocked: null });
    const apps = res.body.apps as Array<{ key: string; envVar: string; configured: boolean }>;
    expect(apps.map((x) => x.key)).toEqual(COPIERS.map((c) => c.key));
    expect(apps.filter((x) => ['kgear', 'origin'].includes(x.key)).map((x) => [x.key, x.envVar, x.configured])).toEqual([
      ['kgear', 'SRC_KGEAR_DATABASE_URL', false],
      ['origin', 'SRC_ORIGIN_DATABASE_URL', true],
    ]);
    expect(JSON.stringify(res.body)).not.toContain('dm_src_origin');
    const notSet = await a.post('/api/admin/datamove/apps/kgear/start');
    expect(notSet.status).toBe(400);
    expect(notSet.body.error).toBe('SRC_KGEAR_DATABASE_URL is not set, so there is nothing to copy from yet.');
    expect((await a.post('/api/admin/datamove/apps/nope/start')).status).toBe(404);

    const started = await a.post('/api/admin/datamove/apps/origin/start');
    expect(started.status).toBe(201);
    const list = await a.get('/api/admin/datamove');
    const origin = list.body.apps.find((x: { key: string }) => x.key === 'origin');
    expect(origin.latestRun).toMatchObject({ id: started.body.id, status: 'queued', startedBy: 'Ben' });
    expect(origin.latestRun.steps.map((s: { key: string; label: string }) => s.label)).toEqual(['Speakers', 'Amplifiers', 'Saved projects', 'Datasheet upload records']);
    const resumeDone = await a.post(`/api/admin/datamove/runs/${started.body.id}/resume`);
    expect(resumeDone.status).toBe(409);
    const detail = await a.get(`/api/admin/datamove/runs/${started.body.id}`);
    expect(detail.body.app).toBe('origin');
  });

  it('runs as the datamove-worker job every minute (Vercel cron)', async () => {
    const job = listJobs().find((j) => j.name === 'datamove-worker');
    expect(job).toMatchObject({ schedule: '* * * * *' });
    expect(job!.leaseSeconds).toBeLessThan(300);
    const res = await agent().raw.get('/api/jobs/datamove-worker').set('Authorization', `Bearer ${process.env.CRON_SECRET}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', detail: 'No data move is running.' });
  });

  it('every copier names its SRC_ setting, steps and target tables', () => {
    for (const c of COPIERS) {
      expect(c.envVar).toBe(`SRC_${c.key.toUpperCase()}_DATABASE_URL`);
      expect(c.steps.length).toBeGreaterThan(0);
      expect(new Set(c.steps.map((s) => s.key)).size).toBe(c.steps.length);
    }
  });

  it('CSV cells are quoted and never start a formula', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });
});
