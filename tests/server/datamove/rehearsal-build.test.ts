// The rehearsal copies that the rehearsal preview's build runs by itself (D-35), and the page's tick.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { datamoveRuns, datamoveUnmatched, kgearProjects } from '@shared/schema';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { logRehearsalReport, runFirstRehearsalCopy } from '../../../server/datamove/rehearsal-build';
import { startRun } from '../../../server/datamove/runner';
import { createSourceDb, dropSourceDb, onSource } from './source-db';

let kgearUrl = '';
const saved: Record<string, string | undefined> = {};
const KEYS = ['VERCEL_ENV', 'ALLOW_PRODUCTION_DATAMOVE', ...['KGEAR', 'ORIGIN', 'PROJECTS', 'INVENTORY', 'PROTRACK', 'TIMECLOCK', 'SIGN', 'AUTOSMS', 'MISSIONCONTROL', 'RACKBUILDER'].map((a) => `SRC_${a}_DATABASE_URL`)];

beforeAll(async () => {
  kgearUrl = await createSourceDb('kgear', ['kgear-schema.sql', 'kgear-seed.sql']);
});
afterAll(async () => {
  await dropSourceDb('kgear');
});
beforeEach(async () => {
  await resetDb();
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.SRC_KGEAR_DATABASE_URL = kgearUrl;
  await createUser({ email: 'ben@protech.example', name: 'Ben', role: 'admin' });
  await createUser({ email: 'sam@soundco.example', name: 'Sam', role: 'project_manager' });
});
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

const noImport = { importCustomers: async () => false };

describe('the rehearsal copies at build time', () => {
  it('copies every configured app once, then leaves them alone', async () => {
    const lines: string[] = [];
    expect(await runFirstRehearsalCopy(db, { ...noImport, log: (m) => lines.push(m) })).toBe('done');
    const runs = await db.select().from(datamoveRuns);
    expect(runs.map((r) => [r.app, r.status, r.startedById])).toEqual([['kgear', 'done', null]]);
    expect((await db.select().from(kgearProjects)).length).toBeGreaterThan(0);
    expect(lines[0]).toMatch(/^not set: .*SRC_PROJECTS_DATABASE_URL/); // the ones not set are named, never their values
    expect(lines).toContain('copying kgear: not copied yet.');
    expect(lines.at(-1)).toBe('kgear: done');
    // The build-log report: counts and checks, never the unmatched people's names or emails.
    const report: string[] = [];
    await logRehearsalReport(db, (m) => report.push(m));
    expect(report[0]).toBe('== kgear (run 1): done');
    expect(report.some((l) => /^ {3}projects: done, read \d+, written \d+/.test(l))).toBe(true);
    expect(report.some((l) => /^ {3}checks: \d+ pass, \d+ warn, \d+ fail$/.test(l))).toBe(true);
    expect(report.join('\n')).not.toMatch(/@/);
    // Nothing new: later builds leave it alone, Admin → Data move runs it again.
    expect(await runFirstRehearsalCopy(db, { ...noImport, log: () => undefined })).toBe('skipped');
    expect(await db.$count(datamoveRuns)).toBe(1);
  });

  it('copies an app again once people it could not match have an account', async () => {
    await runFirstRehearsalCopy(db, { ...noImport, log: () => undefined });
    const [first] = await db.select().from(datamoveRuns);
    const people = await db.select().from(datamoveUnmatched);
    expect(people.length).toBeGreaterThan(0);
    await createUser({ email: people[0]!.key, name: 'Now invited', role: 'technician' });
    const lines: string[] = [];
    expect(await runFirstRehearsalCopy(db, { ...noImport, log: (m) => lines.push(m) })).toBe('done');
    expect(lines).toContain('copying kgear: 1 unmatched person(s) now have an account.');
    const runs = await db.select().from(datamoveRuns).orderBy(datamoveRuns.id);
    expect(runs.map((r) => r.status)).toEqual(['done', 'done']);
    const left = await db.select().from(datamoveUnmatched);
    expect(left.filter((u) => u.runId === runs[1]!.id).map((u) => u.key)).not.toContain(people[0]!.key);
    expect(first!.id).toBe(runs[0]!.id);
  });

  it('after the D-Tools customer import, copies again the apps that had unmatched customers', async () => {
    await runFirstRehearsalCopy(db, { ...noImport, log: () => undefined });
    const [run] = await db.select().from(datamoveRuns);
    await db.insert(datamoveUnmatched).values({ runId: run!.id, kind: 'customer', key: 'job 7', label: 'Lakeside', rows: 1 });
    const lines: string[] = [];
    let imported = 0;
    const once = { importCustomers: async () => ++imported === 1 };
    expect(await runFirstRehearsalCopy(db, { ...once, log: (m) => lines.push(m) })).toBe('done');
    expect(lines).toContain('copying kgear: 1 customer(s) were unmatched before the D-Tools import.');
    expect(await db.$count(datamoveRuns)).toBe(2);
    // The import has happened: the next build has nothing new.
    expect(await runFirstRehearsalCopy(db, { ...once, log: () => undefined })).toBe('skipped');
  });

  it('copies again once the copy handles the columns its last run warned about; the report shows the newest run', async () => {
    await onSource(kgearUrl, (c) => c.query('alter table projects add column colour text'));
    try {
      await runFirstRehearsalCopy(db, { ...noImport, log: () => undefined });
    } finally {
      // Stands in for the copier learning the column: the source and the copy agree again.
      await onSource(kgearUrl, (c) => c.query('alter table projects drop column if exists colour'));
    }
    const lines: string[] = [];
    expect(await runFirstRehearsalCopy(db, { ...noImport, log: (m) => lines.push(m) })).toBe('done');
    expect(lines).toContain('copying kgear: the copy now handles the 1 column/table warning(s) of its last run.');
    const report: string[] = [];
    await logRehearsalReport(db, (m) => report.push(m));
    expect(report[0]).toBe('== kgear (run 2): done');
    expect(report.join('\n')).not.toContain('colour');
    expect(await runFirstRehearsalCopy(db, { ...noImport, log: () => undefined })).toBe('skipped');
  });

  it('a D-Tools import that fails does not stop the copies', async () => {
    const lines: string[] = [];
    const failing = { importCustomers: async () => { throw new Error('D-Tools is down'); } };
    expect(await runFirstRehearsalCopy(db, { ...failing, log: (m) => lines.push(m) })).toBe('done');
    expect(lines).toContain('D-Tools customer import stopped (D-Tools is down).');
  });

  it('does nothing without any source address', async () => {
    delete process.env.SRC_KGEAR_DATABASE_URL;
    expect(await runFirstRehearsalCopy(db, { ...noImport, log: () => undefined })).toBe('skipped');
    expect(await db.$count(datamoveRuns)).toBe(0);
  });
});

describe('the Data move page keeps a copy moving (previews have no scheduled jobs)', () => {
  it('admins step an active copy along until it is done; others cannot', async () => {
    await startRun(db, 'kgear', null);
    const pm = await loggedIn('sam@soundco.example');
    expect((await pm.post('/api/admin/datamove/tick')).status).toBe(403);
    const admin = await loggedIn('ben@protech.example');
    let message = '';
    for (let i = 0; i < 20 && message !== 'No data move is running.'; i++) {
      const res = await admin.post('/api/admin/datamove/tick');
      expect(res.status).toBe(200);
      message = res.body.message;
    }
    expect(message).toBe('No data move is running.');
    expect((await db.select().from(datamoveRuns))[0]!.status).toBe('done');
  });

  it('production stays refused without ALLOW_PRODUCTION_DATAMOVE', async () => {
    await startRun(db, 'kgear', null);
    process.env.VERCEL_ENV = 'production';
    const admin = await loggedIn('ben@protech.example');
    expect((await admin.post('/api/admin/datamove/tick')).body.message).toMatch(/^Refused/);
  });
});
