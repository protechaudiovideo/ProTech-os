// Phase 6 data move: the Timeclock copier (server/datamove/copiers/timeclock.ts), run against the app's real source
// schema (fixtures/timeclock-schema.sql) and fictional rows (fixtures/timeclock-seed.sql).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, eq, sql } from 'drizzle-orm';
import { customers, datamoveChecks, datamoveSteps, datamoveUnmatched, properties } from '@shared/schema';
import { appSettings, users as tcUsers } from '@shared/schema/timeclock';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { startRun, tick } from '../../../server/datamove/runner';
import { loadPeople } from '../../../server/datamove/matching';
import { getCompanySettings, setCompanySettings } from '../../../server/timeclock/company-settings';
import { createSourceDb, dropSourceDb, onSource } from './source-db';

let url: string;
const saved = process.env.SRC_TIMECLOCK_DATABASE_URL;

beforeAll(async () => {
  url = await createSourceDb('timeclock', ['timeclock-schema.sql', 'timeclock-seed.sql']);
});
afterAll(async () => {
  await dropSourceDb('timeclock');
});
beforeEach(async () => {
  await resetDb();
  process.env.SRC_TIMECLOCK_DATABASE_URL = url;
});
afterEach(() => {
  if (saved === undefined) delete process.env.SRC_TIMECLOCK_DATABASE_URL;
  else process.env.SRC_TIMECLOCK_DATABASE_URL = saved;
});

async function runToEnd(opts: Parameters<typeof tick>[1] = {}) {
  for (let i = 0; i < 50; i++) if ((await tick(db, opts)) === 'No data move is running.') return;
  throw new Error('Run did not finish');
}

async function checksOf(runId: number) {
  const rows = await db.select().from(datamoveChecks).where(eq(datamoveChecks.runId, runId)).orderBy(asc(datamoveChecks.id));
  return Object.fromEntries(rows.map((c) => [`${c.step ?? 'run'}.${c.kind}`, c]));
}

const ids = async (table: string, key = 'id') =>
  (await db.execute<{ id: string }>(sql.raw(`select ${key} as id from timeclock.${table} order by ${key}`))).rows.map((r) => r.id);

async function people() {
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
  await createUser({ email: 'office@protech.example', name: 'Front Office', role: 'admin' });
  await createUser({ email: 'pat.pm@protech.example', name: 'Pat', role: 'project_manager' });
  await createUser({ email: 'casey@protech.example', name: 'Casey', role: 'technician' });
  const [lakeside] = await db.insert(customers).values({ displayName: 'Lakeside Residence' }).returning();
  await db.insert(properties).values({ customerId: lakeside!.id, address1: '12 Lake View Rd' });
}

const STEPS = [
  'users', 'projects', 'time_entries', 'clock_in_requests', 'clock_out_requests', 'paychecks', 'pto_allowances', 'pto_requests', 'wise_recipients',
  'quickbooks_employee_map', 'quickbooks_sync_log', 'mcp_audit_events', 'app_settings',
];

describe('Timeclock copier', () => {
  it('copies every table with its ids, links employees by email, keeps their Replit roles and leaves out secrets', async () => {
    await people();
    const run = await startRun(db, 'timeclock', null);
    await runToEnd({ batchSize: 3 });
    const steps = await db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, run.id)).orderBy(asc(datamoveSteps.position));
    expect(steps.map((s) => s.key)).toEqual(STEPS);
    expect(steps.map((s) => [s.key, s.rowsRead, s.rowsWritten, s.rowsSkipped])).toEqual([
      ['users', 8, 8, 0],
      ['projects', 3, 3, 0],
      ['time_entries', 5, 5, 0],
      ['clock_in_requests', 2, 2, 0],
      ['clock_out_requests', 1, 1, 0],
      ['paychecks', 2, 2, 0],
      ['pto_allowances', 2, 2, 0],
      ['pto_requests', 1, 1, 0],
      ['wise_recipients', 1, 1, 0],
      ['quickbooks_employee_map', 1, 1, 0],
      ['quickbooks_sync_log', 1, 1, 0],
      ['mcp_audit_events', 1, 1, 0],
      ['app_settings', 12, 12, 0], // the app's 4 keys + 8 company settings from its admin account
    ]);

    // Workers: every row, with the Replit role; employees linked by email, subcontractors never.
    const p = await loadPeople(db);
    const workers = await db.select().from(tcUsers).orderBy(asc(tcUsers.username));
    expect(workers.map((w) => [w.username, w.role, w.employmentType, w.coreUserId, w.password])).toEqual([
      ['ben', 'admin', 'employee', p.get('ben@protech.example'), null],
      ['casey', 'technician', 'employee', p.get('casey@protech.example'), null],
      ['office', 'admin', 'employee', p.get('office@protech.example'), null],
      ['oldadmin', 'admin', 'employee', null, null],
      ['pat', 'project_manager', 'employee', p.get('pat.pm@protech.example'), null],
      ['remote', 'manager', 'employee', null, null],
      ['shopkiosk', 'technician', 'employee', null, null],
      ['wiringco', null, 'subcontractor', null, null],
    ]);
    const casey = workers.find((w) => w.username === 'casey')!;
    expect(casey).toMatchObject({ hourlyRate: 25, driveTimeAllowance: 45, followUpReminders: true, displayName: 'Casey T.' });
    const ben = workers.find((w) => w.username === 'ben')!;
    expect(ben.digestExcludedEmails).toEqual(['calendar@protech.example']);
    const [snooze] = (await db.execute<{ t: string }>(sql`select clock_in_reminder_snoozed_until::text as t from timeclock.users where id = 'tc-casey'`)).rows;
    expect(snooze!.t).toBe('2026-12-01 14:00:00');

    // Time and payroll rows, exactly.
    expect(await ids('time_entries')).toEqual(['tc-te-01', 'tc-te-02', 'tc-te-03', 'tc-te-04', 'tc-te-05']);
    const [entry] = (await db.execute(sql`select clock_in_time::text, clock_out_time::text, latitude, break_minutes, project_id from timeclock.time_entries where id = 'tc-te-01'`)).rows;
    expect(entry).toEqual({ clock_in_time: '2026-11-30 13:00:00', clock_out_time: '2026-11-30 21:30:00', latitude: 40.6012345, break_minutes: 30, project_id: 'tc-prj-lakeside' });
    const [open] = (await db.execute(sql`select clock_out_time, break_start_time::text from timeclock.time_entries where id = 'tc-te-05'`)).rows;
    expect(open).toEqual({ clock_out_time: null, break_start_time: '2026-12-09 17:00:00' });
    const pay = (await db.execute<{ id: string; total_pay: number; created_by: string }>(sql`select id, total_pay, created_by from timeclock.paychecks order by id`)).rows;
    expect(pay).toEqual([
      { id: 'tc-pay-01', total_pay: 2075, created_by: 'tc-office' },
      { id: 'tc-pay-02', total_pay: 2282.33, created_by: 'tc-office' },
    ]);
    expect(await ids('pto_requests')).toEqual(['tc-ptor-01']);
    expect(await ids('quickbooks_sync_log')).toEqual(['tc-qbl-01']);
    const [audit] = (await db.execute(sql`select before_data, after_data from timeclock.mcp_audit_events`)).rows;
    expect(audit).toEqual({ before_data: { clockOutTime: '2026-11-30T23:00:00.000Z' }, after_data: { clockOutTime: '2026-11-30T21:30:00.000Z' } });

    // Never copied: bank details, Google/QuickBooks tokens, the app's bot credentials, sessions, passwords.
    const [wise] = (await db.execute(sql`select name, account_type, account_details from timeclock.wise_recipients`)).rows;
    expect(wise).toEqual({ name: 'Robin Remote', account_type: 'aba', account_details: null });
    for (const t of ['user_calendar_credentials', 'quickbooks_tokens', 'mcp_service_accounts', 'mcp_idempotency_records']) {
      expect(await ids(t), t).toEqual([]);
    }
    const dump = JSON.stringify((await db.execute(sql`select to_jsonb(u) as j from timeclock.users u`)).rows);
    expect(dump).not.toContain('placeholder-not-a-hash');

    // Settings: the app's keys as they are, and the company settings from the app's admin account ("office": the
    // first active admin in the app's table order, not "ben", who sorts first by name).
    const settings = Object.fromEntries((await db.select().from(appSettings)).map((s) => [s.key, s.value]));
    expect(settings).toMatchObject({
      require_time_change_approval: 'false',
      'paycheck-calculation:tc-pay-01': '{"calculatedOvertimeMinutes":120,"overtimeSource":"calculated"}',
      'overtime-warning:32:2026-11-29:tc-casey': 'sent',
      'company:notify-clock-events': 'false',
      'company:notify-reminders': 'true',
      'company:notify-approvals': 'true',
      'company:notify-calendar-digest': 'false',
      'company:notify-drive-alerts': 'false',
      'company:clock-in-reminder-time': '08:30',
      'company:clock-out-reminder-time': '16:45',
      'company:drive-time-allowance': '30',
    });
    expect(await getCompanySettings()).toEqual({
      notifyClockEvents: false, notifyReminders: true, notifyApprovals: true, notifyCalendarDigest: false, notifyDriveAlerts: false,
      clockInReminderTime: '08:30', clockOutReminderTime: '16:45', driveTimeAllowance: 30,
      // Not in the Replit app: ProTech OS's own setting, on by default (MNY / D-42).
      requireProjectForJobs: true,
    });
    // Each worker keeps their own drive allowance (payroll reads it); the company value does not overwrite them.
    expect(workers.find((w) => w.username === 'oldadmin')!.driveTimeAllowance).toBe(60);

    const checks = await checksOf(run.id);
    expect(checks['run.tables']).toMatchObject({ status: 'pass', message: 'All 18 source tables are known to the copy.' });
    for (const k of STEPS) {
      expect(checks[`${k}.columns`]!.status, k).toBe('pass');
      expect(checks[`${k}.count`]!.status, k).toBe('pass');
      expect(checks[`${k}.sample`]!.status, k).toBe('pass');
      expect(checks[`${k}.conflicts`], k).toBeUndefined();
    }
    expect(checks['paychecks.money']).toMatchObject({ status: 'pass', details: { sourceCents: 435733, targetCents: 435733, notCopiedCents: 0 } });
    expect(checks['users.columns']!.details).toMatchObject({ ignored: { password: expect.any(String) } });

    // Unmatched: employees with no ProTech OS user (never the subcontractor), and clients with no D-Tools customer.
    const unmatched = await db.select().from(datamoveUnmatched).where(eq(datamoveUnmatched.runId, run.id)).orderBy(sql`${datamoveUnmatched.kind} collate "C"`, sql`${datamoveUnmatched.key} collate "C"`);
    expect(unmatched.map((u) => [u.kind, u.key, u.label])).toEqual([
      ['customer', 'projects tc-prj-hilltop', 'Hilltop Cafe'],
      ['person', '(no email) shop kiosk', 'Shop Kiosk'],
      ['person', 'old.admin@protech.example', 'Old Admin'],
      ['person', 'remote@elsewhere.example', 'Robin Remote'],
    ]);
    expect(unmatched[0]!.details).toMatchObject({ reason: 'no customer matches' });
  });

  it('copied workers are who ProTech OS people are in Timeclock: the PM acts as project_manager, the admin sees the copied settings', async () => {
    await people();
    await startRun(db, 'timeclock', null);
    await runToEnd();
    const pat = await loggedIn('pat.pm@protech.example');
    const me = await pat.get('/api/timeclock/auth/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ id: 'tc-pat', username: 'pat', role: 'project_manager' });
    expect(me.body.password).toBeUndefined();
    const casey = await loggedIn('casey@protech.example');
    const mine = await casey.get('/api/timeclock/time-entries');
    expect(mine.status).toBe(200);
    expect((mine.body as Array<{ id: string }>).map((e) => e.id).sort()).toEqual(['tc-te-01', 'tc-te-02']);
    const ben = await loggedIn('ben@protech.example');
    expect((await ben.get('/api/timeclock/settings/reminder-times')).body).toEqual({ clockInReminderTime: '08:30', clockOutReminderTime: '16:45' });
    expect((await ben.get('/api/timeclock/admin/settings/require-approval')).body).toMatchObject({ requireApproval: false });
    // No duplicate worker rows were made for the people the copy linked.
    expect(await db.$count(tcUsers)).toBe(8);
  });

  // This case runs three complete copies and restores the fictional source in
  // finally. A single 20s limit interrupted cleanup on a loaded runner.
  // Budget 20s per copy while keeping the same checks and 50-tick limit.
  it('a rerun updates instead of duplicating (company settings follow the app’s admin); a third run changes nothing', { timeout: 60_000 }, async () => {
    await people();
    await startRun(db, 'timeclock', null);
    await runToEnd();
    // The office account is archived in the app: its jobs now read Ben's row, and so does the copy.
    await onSource(url, (c) => c.query("update users set is_active = false where id = 'tc-office'; update time_entries set notes = 'Rack install, day 1' where id = 'tc-te-01'"));
    try {
      const run2 = await startRun(db, 'timeclock', null);
      await runToEnd();
      expect(await getCompanySettings()).toEqual({
        notifyClockEvents: true, notifyReminders: true, notifyApprovals: true, notifyCalendarDigest: true, notifyDriveAlerts: true,
        clockInReminderTime: '10:00', clockOutReminderTime: '18:00', driveTimeAllowance: 45,
        requireProjectForJobs: true,
      });
      const [office] = await db.select().from(tcUsers).where(eq(tcUsers.id, 'tc-office'));
      expect(office!.isActive).toBe(false);
      const [entry] = (await db.execute(sql`select notes from timeclock.time_entries where id = 'tc-te-01'`)).rows;
      expect(entry).toEqual({ notes: 'Rack install, day 1' });
      expect(await db.$count(tcUsers)).toBe(8);
      expect(await db.$count(appSettings)).toBe(12);
      const checks = await checksOf(run2.id);
      expect(checks['app_settings.sample']!.status).toBe('pass');
      expect(checks['time_entries.count']!.status).toBe('pass');
      const dump = async () => (await db.execute(sql`select key, value, updated_at::text from timeclock.app_settings order by key`)).rows;
      const before = await dump();
      await startRun(db, 'timeclock', null);
      await runToEnd();
      expect(await dump()).toEqual(before);
    } finally {
      // Rebuilt rather than updated back: an updated row moves to the end of the table, which changes the app's
      // "first admin" (see the copier).
      url = await createSourceDb('timeclock', ['timeclock-schema.sql', 'timeclock-seed.sql']);
    }
  });

  it('a company setting already saved in ProTech OS is kept and reported, never overwritten', async () => {
    await people();
    await setCompanySettings({ clockInReminderTime: '07:15' });
    const run = await startRun(db, 'timeclock', null);
    await runToEnd();
    expect((await getCompanySettings()).clockInReminderTime).toBe('07:15');
    expect((await getCompanySettings()).clockOutReminderTime).toBe('16:45');
    const checks = await checksOf(run.id);
    expect(checks['app_settings.conflicts']).toMatchObject({ status: 'fail' });
    expect(checks['app_settings.conflicts']!.message).toContain('id already used by a row made in ProTech OS (1; e.g. company:clock-in-reminder-time)');
  });

  it('with no active admin in the app, no company settings are written (ProTech OS keeps its defaults)', async () => {
    await onSource(url, (c) => c.query("update users set is_active = false where role = 'admin'"));
    try {
      await people();
      const run = await startRun(db, 'timeclock', null);
      await runToEnd();
      expect(await ids('app_settings', 'key')).not.toContain('company:clock-in-reminder-time');
      expect((await checksOf(run.id))['app_settings.count']!.status).toBe('pass');
    } finally {
      url = await createSourceDb('timeclock', ['timeclock-schema.sql', 'timeclock-seed.sql']);
    }
  });

  it('warns about a source column it does not know', async () => {
    await onSource(url, (c) => c.query('alter table time_entries add column mileage integer'));
    try {
      const run = await startRun(db, 'timeclock', null);
      await runToEnd();
      expect((await checksOf(run.id))['time_entries.columns']).toMatchObject({ status: 'warn', message: 'public.time_entries has 1 column the copy does not know (not copied): mileage.' });
    } finally {
      await onSource(url, (c) => c.query('alter table time_entries drop column if exists mileage'));
    }
  });
});
