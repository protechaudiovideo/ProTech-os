// Phase 6 data move: the ProTrack copier (server/datamove/copiers/protrack.ts), run against the app's real source
// schema (fixtures/protrack-schema.sql) and fictional rows (fixtures/protrack-seed.sql).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, eq, sql } from 'drizzle-orm';
import { datamoveChecks, datamoveSteps, datamoveUnmatched } from '@shared/schema';
import { packages as ptPackages, users as ptUsers } from '@shared/schema/protrack';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { startRun, tick } from '../../../server/datamove/runner';
import { loadPeople } from '../../../server/datamove/matching';
import { DUPLICATE_LINK, DUPLICATE_TRACKING, PACKAGE_NOT_COPIED } from '../../../server/datamove/copiers/protrack';
import { createSourceDb, dropSourceDb, onSource } from './source-db';

let url: string;
const saved = process.env.SRC_PROTRACK_DATABASE_URL;

beforeAll(async () => {
  url = await createSourceDb('protrack', ['protrack-schema.sql', 'protrack-seed.sql']);
});
afterAll(async () => {
  await dropSourceDb('protrack');
});
beforeEach(async () => {
  await resetDb();
  process.env.SRC_PROTRACK_DATABASE_URL = url;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SRC_PROTRACK_DATABASE_URL;
  else process.env.SRC_PROTRACK_DATABASE_URL = saved;
});

async function runToEnd(opts: Parameters<typeof tick>[1] = {}) {
  for (let i = 0; i < 50; i++) if ((await tick(db, opts)) === 'No data move is running.') return;
  throw new Error('Run did not finish');
}

async function checksOf(runId: number) {
  const rows = await db.select().from(datamoveChecks).where(eq(datamoveChecks.runId, runId)).orderBy(asc(datamoveChecks.id));
  return Object.fromEntries(rows.map((c) => [`${c.step ?? 'run'}.${c.kind}`, c]));
}

const ids = async (table: string) => (await db.execute<{ id: string }>(sql.raw(`select id from protrack.${table} order by id`))).rows.map((r) => r.id);

async function people() {
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
  await createUser({ email: 'casey@protech.example', name: 'Casey', role: 'technician' });
}

describe('ProTrack copier', () => {
  it('copies every table with its ids, links users by email, and leaves out logins, Gmail tokens and Amazon cookies', async () => {
    await people();
    const run = await startRun(db, 'protrack', null);
    await runToEnd({ batchSize: 2 });
    const steps = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, run.id)).orderBy(asc(datamoveSteps.position));
    expect(steps.map((s) => [s.key, s.status, s.rowsRead, s.rowsWritten, s.rowsSkipped])).toEqual([
      ['users', 'done', 4, 4, 0],
      ['packages', 'done', 6, 5, 1],
      ['tracking_events', 'done', 4, 3, 1],
      ['labels', 'done', 2, 2, 0],
      ['package_labels', 'done', 4, 2, 2],
      ['unassigned_photos', 'done', 1, 1, 0],
      ['audit_logs', 'done', 3, 3, 0],
      ['app_settings', 'done', 1, 1, 0],
    ]);

    // Users: every row (packages point at them); linked where a ProTech OS person has the email.
    const p = await loadPeople(db);
    const users = await db.select().from(ptUsers).orderBy(asc(ptUsers.id));
    expect(users.map((u) => [u.id, u.email, u.coreUserId, u.role])).toEqual([
      ['pt-user-ben', 'Ben@ProTech.example', p.get('ben@protech.example'), 'admin'],
      ['pt-user-casey', 'casey@protech.example', p.get('casey@protech.example'), 'technician'],
      ['pt-user-former', 'former.tech@protech.example', null, 'technician'],
      ['pt-user-noemail', null, null, 'technician'],
    ]);
    // Scan settings are kept; the Gmail connection is not (reconnected in ProTech OS).
    expect(users[0]).toMatchObject({ emailScanEnabled: true, emailScanInterval: '30min', gmailAccessToken: null, gmailRefreshToken: null, gmailTokenExpiry: null, gmailEmail: null });
    const everything = JSON.stringify(
      (await db.execute(sql`select to_jsonb(u) as j from protrack.users u union all select to_jsonb(a) from protrack.audit_logs a`)).rows,
    );
    expect(everything).not.toMatch(/fixture-gmail|fixture-amazon|fixture-unifi|placeholder-not-a-hash|amazon_session|password/);

    // Packages: the newer of two with the same tracking number is reported, not forced in; blanks may repeat.
    expect(await ids('packages')).toEqual(['pkg-01', 'pkg-02', 'pkg-03', 'pkg-05', 'pkg-06']);
    const [pkg1] = await db.select().from(ptPackages).where(eq(ptPackages.id, 'pkg-01'));
    expect(pkg1).toMatchObject({
      trackingNumber: '1Z999AA10000000001', photos: ['/objects/uploads/photo-0001', '/objects/uploads/photo-0002'], processedBy: 'pt-user-casey',
      processedLocation: 'locker', poNumber: 'PO-1001', nameManuallyEdited: true,
    });
    const [times] = (await db.execute<{ c: string; d: string }>(sql`select created_at::text as c, actual_delivery::text as d from protrack.packages where id = 'pkg-01'`)).rows;
    expect(times).toEqual({ c: '2026-11-15 10:00:00', d: '2026-11-19 15:30:00' });
    expect(await ids('tracking_events')).toEqual(['ev-01', 'ev-02', 'ev-03']);
    expect(await ids('package_labels')).toEqual(['pl-01', 'pl-02']);
    expect(await ids('unassigned_photos')).toEqual(['up-01']);
    expect(await ids('audit_logs')).toEqual(['al-01', 'al-02', 'al-03']);
    const [settings] = (await db.execute(sql`select * from protrack.app_settings`)).rows;
    expect(settings).toMatchObject({ id: 'default', slack_out_for_delivery_notifications: false, slack_new_package_notifications: false, photo_required_for_processing: false });
    // Nothing from the dropped tables exists in ProTech OS.
    const extraTables = await db.execute<{ t: string }>(sql`select table_name as t from information_schema.tables where table_schema = 'protrack' order by 1`);
    expect(extraTables.rows.map((r) => r.t)).not.toContain('sessions');

    const checks = await checksOf(run.id);
    expect(checks['run.tables']).toMatchObject({ status: 'pass', message: 'All 13 source tables are known to the copy.' });
    expect(checks['users.columns']!.status).toBe('pass');
    expect(checks['users.count']!.status).toBe('pass');
    expect(checks['packages.conflicts']).toMatchObject({ status: 'fail' });
    expect(checks['packages.conflicts']!.message).toContain(`${DUPLICATE_TRACKING} (1; e.g. pkg-04)`);
    expect(checks['packages.count']!.details).toMatchObject({ sourceTotal: 6, expected: 5, present: 5 });
    expect(checks['tracking_events.count']!.details).toMatchObject({ skipped: { [PACKAGE_NOT_COPIED]: 1 } });
    expect(checks['package_labels.count']!.details).toMatchObject({ skipped: { [PACKAGE_NOT_COPIED]: 1, [DUPLICATE_LINK]: 1 } });
    expect(checks['package_labels.conflicts']).toBeUndefined();
    for (const k of ['users', 'packages', 'tracking_events', 'labels', 'package_labels', 'unassigned_photos', 'audit_logs', 'app_settings']) {
      expect(checks[`${k}.sample`]!.status, k).toBe('pass');
    }
    const unmatched = await db.select().from(datamoveUnmatched).where(eq(datamoveUnmatched.runId, run.id)).orderBy(sql`${datamoveUnmatched.key} collate "C"`);
    expect(unmatched.map((u) => [u.kind, u.key, u.label])).toEqual([
      ['person', '(no email) warehouse tablet', 'Warehouse Tablet'],
      ['person', 'former.tech@protech.example', 'Former Tech'],
    ]);
  });

  it('a person matched later is linked to the copied row when they first open ProTrack', async () => {
    await people();
    await startRun(db, 'protrack', null);
    await runToEnd();
    const former = await createUser({ email: 'former.tech@protech.example', name: 'Former Tech', role: 'technician' });
    const a = await loggedIn('former.tech@protech.example');
    const me = await a.get('/api/protrack/auth/user');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ id: 'pt-user-former', email: 'former.tech@protech.example' });
    const [row] = await db.select().from(ptUsers).where(eq(ptUsers.id, 'pt-user-former'));
    expect(row!.coreUserId).toBe(former.id);
    const list = await a.get('/api/protrack/packages');
    expect(list.status).toBe(200);
  });

  it('a rerun updates instead of duplicating; a third run changes nothing', async () => {
    await people();
    await startRun(db, 'protrack', null);
    await runToEnd();
    await onSource(url, (c) => c.query("update packages set name = 'Rack shelves (2)', status = 'picked_up' where id = 'pkg-01'"));
    try {
      const run2 = await startRun(db, 'protrack', null);
      await runToEnd();
      const [pkg] = await db.select().from(ptPackages).where(eq(ptPackages.id, 'pkg-01'));
      expect(pkg).toMatchObject({ name: 'Rack shelves (2)', status: 'picked_up' });
      expect(await ids('packages')).toEqual(['pkg-01', 'pkg-02', 'pkg-03', 'pkg-05', 'pkg-06']);
      expect((await checksOf(run2.id))['packages.sample']!.status).toBe('pass');
      const before = await db.execute(sql`select * from protrack.packages order by id`);
      await startRun(db, 'protrack', null);
      await runToEnd();
      expect((await db.execute(sql`select * from protrack.packages order by id`)).rows).toEqual(before.rows);
    } finally {
      await onSource(url, (c) => c.query("update packages set name = 'Rack shelves', status = 'processed' where id = 'pkg-01'"));
    }
  });

  it('a package whose tracking number ProTech OS already has is reported, never forced in', async () => {
    await people();
    await db.insert(ptUsers).values({ id: 'os-user', email: 'scanner@protech.example', role: 'technician' });
    await db.insert(ptPackages).values({ id: 'os-pkg', userId: 'os-user', trackingNumber: '1Z999AA10000000001', carrier: 'ups', name: 'Made in ProTech OS' });
    const run = await startRun(db, 'protrack', null);
    await runToEnd();
    const [mine] = await db.select().from(ptPackages).where(eq(ptPackages.trackingNumber, '1Z999AA10000000001'));
    expect(mine).toMatchObject({ id: 'os-pkg', name: 'Made in ProTech OS' });
    expect(await ids('packages')).toEqual(['os-pkg', 'pkg-02', 'pkg-03', 'pkg-05', 'pkg-06']);
    const checks = await checksOf(run.id);
    expect(checks['packages.conflicts']!.message).toMatch(/duplicate key value violates unique constraint "packages_tracking_number_unique" \(1; e\.g\. pkg-01\)/);
    // Its events and label links cannot point at a package that is not there: refused by the database and reported too.
    expect(checks['tracking_events.conflicts']!.message).toMatch(/violates foreign key constraint .* \(2; e\.g\. ev-01, ev-02\)/);
    expect(await ids('tracking_events')).toEqual(['ev-03']);
    expect(await ids('package_labels')).toEqual([]);
  });

  it('a person who already has a ProTrack row made in ProTech OS: their app row is refused and reported, nothing overwritten', async () => {
    // Someone opened ProTrack in ProTech OS before the copy, so a row was made for them (protrackUserFor).
    await people();
    const ben = (await loadPeople(db)).get('ben@protech.example')!;
    await db.insert(ptUsers).values({ id: 'os-ben', coreUserId: ben, email: 'ben@protech.example', role: 'admin' });
    const run = await startRun(db, 'protrack', null);
    await runToEnd();
    const [mine] = await db.select().from(ptUsers).where(eq(ptUsers.id, 'os-ben'));
    expect(mine!.coreUserId).toBe(ben);
    expect(await ids('users')).toEqual(['os-ben', 'pt-user-casey', 'pt-user-former', 'pt-user-noemail']);
    const checks = await checksOf(run.id);
    expect(checks['users.conflicts']).toMatchObject({ status: 'fail' });
    expect(checks['users.conflicts']!.message).toMatch(/rejected by ProTech OS: duplicate key value violates unique constraint "users_core_user_id_unique" \(1; e\.g\. pt-user-ben\)/);
    // Ben's packages cannot be copied without their owner: refused and listed, not attached to someone else.
    expect(checks['packages.conflicts']!.message).toMatch(/packages_user_id_users_id_fk" \(3; e\.g\. pkg-01, pkg-03, pkg-06\)/);
    expect(checks['users.extra']!.details).toMatchObject({ notFromCopy: ['os-ben'] });
  });

  it('warns about a source column it does not know', async () => {
    await onSource(url, (c) => c.query('alter table packages add column carrier_code text'));
    try {
      const run = await startRun(db, 'protrack', null);
      await runToEnd();
      expect((await checksOf(run.id))['packages.columns']).toMatchObject({ status: 'warn', message: 'public.packages has 1 column the copy does not know (not copied): carrier_code.' });
    } finally {
      await onSource(url, (c) => c.query('alter table packages drop column if exists carrier_code'));
    }
  });

  it('workspaces (added to the app later) are known and not copied; any workspace row stops the copy', async () => {
    await onSource(url, (c) =>
      c.query(`create table workspaces (id varchar primary key, name text);
               create table workspace_join_requests (id varchar primary key, workspace_id varchar);
               alter table packages add column workspace_id varchar;
               alter table users add column workspace_id varchar`),
    );
    try {
      const run = await startRun(db, 'protrack', null);
      await runToEnd();
      const checks = await checksOf(run.id);
      expect(checks['packages.columns']!.status).toBe('pass');
      expect(checks['users.columns']!.status).toBe('pass');
      expect(Object.values(checks).filter((c) => c.status !== 'pass' && /workspace/.test(c.message)).map((c) => c.message)).toEqual([]);

      await onSource(url, (c) => c.query(`insert into workspaces (id, name) values ('w1', 'Second company')`));
      const again = await startRun(db, 'protrack', null);
      await runToEnd();
      const steps = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, again.id));
      const users = steps.find((st) => st.key === 'users')!;
      expect(users.status).toBe('failed');
      expect(users.error).toContain('1 workspace(s)');
      expect(await db.$count(ptPackages)).toBeGreaterThan(0); // the first run's rows are untouched
    } finally {
      await onSource(url, (c) =>
        c.query(`drop table if exists workspace_join_requests; drop table if exists workspaces;
                 alter table packages drop column if exists workspace_id; alter table users drop column if exists workspace_id`),
      );
    }
  });
});
