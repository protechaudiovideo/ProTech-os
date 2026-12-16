import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, resetDb } from '../helpers';
import { sourceFreshness } from '../../../server/datamove/freshness';
import { createSourceDb, dropSourceDb, onSource } from './source-db';

let url: string;
beforeAll(async () => {
  url = await createSourceDb('freshness', ['protrack-schema.sql', 'protrack-seed.sql']);
});
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('SRC_PROTRACK_DATABASE_URL', url);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await dropSourceDb('freshness'); });

it('only allows mapped apps, skips missing configuration and never starts or resumes a copy', async () => {
  vi.stubEnv('SRC_PROJECTS_DATABASE_URL', '');
  expect((await sourceFreshness(db, 'projects')).status).toBe('not-configured');
  for (const name of ['__proto__', 'origin', 'protrack;drop', url]) {
    expect(await sourceFreshness(db, name)).toEqual({ status: 'unsupported', tables: [] });
  }
  await db.execute(sql`insert into datamove.runs (app,kind,environment) values ('protrack','rehearsal','local')`);
  expect(await sourceFreshness(db, 'protrack')).toEqual({ status: 'copy-active', tables: [] });
  expect((await db.execute(sql`select status, ticks from datamove.runs`)).rows).toEqual([{ status: 'queued', ticks: 0 }]);
});

it('compares source keys with their own step finish times, never returning records or writing bookkeeping', async () => {
  await db.execute(sql`
    insert into datamove.runs (id,app,kind,status,environment) values (91,'protrack','rehearsal','done','preview');
    insert into datamove.steps (run_id,key,position,status,finished_at) values
      (91,'packages',1,'done','2026-11-19 16:00:00+00'), (91,'tracking_events',2,'done','2026-11-30 00:00:00+00');
    insert into datamove.copied_rows (app, step, source_key, target_key, first_run_id, last_run_id) values
      ('protrack','packages','pkg-01','target-1',91,91),
      ('protrack','packages','pkg-02','target-2',91,91),
      ('protrack','packages','pkg-03','target-3',91,92),
      ('protrack','tracking_events','ev-01','ev-01',91,91)
  `);
  const result = await sourceFreshness(db, 'protrack');
  expect(result.status).toBe('checked');
  expect(result.tables.find(t => t.step === 'packages')).toMatchObject({
    sourceRows: 6, unrecognized: 3, modifiedAfterCopy: 1, unknownModification: 1,
  });
  expect(result.tables.find(t => t.step === 'tracking_events')).toMatchObject({
    sourceRows: 4, unrecognized: 3, modifiedAfterCopy: null, unknownModification: 1,
  });
  expect(JSON.stringify(result)).not.toMatch(/pkg-|ev-01|target-1|Rack shelves|postgres:|tracking_number/);
  expect((await db.execute(sql`select count(*)::int as n from datamove.copied_rows`)).rows).toEqual([{ n: 4 }]);
  expect((await db.execute(sql`select count(*)::int as n from protrack.packages`)).rows).toEqual([{ n: 0 }]);
});

it.each(['projects', 'inventory', 'timeclock'])('uses the real %s copy mappings and no imports', async app => {
  const name = 'freshness_' + app;
  const src = await createSourceDb(name, [app + '-schema.sql', app + '-seed.sql']);
  try {
    vi.stubEnv('SRC_' + app.toUpperCase() + '_DATABASE_URL', src);
    const result = await sourceFreshness(db, app);
    expect(result.status).toBe('checked');
    expect(result.tables.some(t => t.sourceRows > 0)).toBe(true);
    for (const t of result.tables) expect(t.unrecognized).toBe(t.sourceRows);
    expect((await db.execute(sql`select count(*)::int as n from datamove.runs`)).rows).toEqual([{ n: 0 }]);
  } finally {
    await dropSourceDb(name);
  }
});

it('hides driver errors and refuses partial totals on a schema mismatch', async () => {
  vi.stubEnv('SRC_TIMECLOCK_DATABASE_URL', url);
  expect(await sourceFreshness(db, 'timeclock')).toEqual({ status: 'unavailable', tables: [] });
});

it('returns no partial results on a large table', async () => {
  await onSource(url, async c => {
    await c.query(`insert into public.packages (id,user_id,tracking_number,carrier)
      select 'extra-' || n, 'pt-user-ben', 'fixture-' || n, 'ups' from generate_series(1,25001) n`);
  });
  try {
    expect(await sourceFreshness(db, 'protrack')).toEqual({ status: 'over-limit', tables: [] });
  } finally {
    await onSource(url, async c => { await c.query("delete from public.packages where id like 'extra-%'"); });
  }
});
