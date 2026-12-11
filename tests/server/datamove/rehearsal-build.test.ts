// The first rehearsal copy that the rehearsal preview's build runs by itself (D-35), and the page's tick.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { datamoveRuns, kgearProjects } from '@shared/schema';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { logRehearsalReport, runFirstRehearsalCopy } from '../../../server/datamove/rehearsal-build';
import { startRun } from '../../../server/datamove/runner';
import { createSourceDb, dropSourceDb } from './source-db';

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

describe('the first rehearsal copy at build time', () => {
  it('starts every configured app, runs it to the end, and never again', async () => {
    const lines: string[] = [];
    expect(await runFirstRehearsalCopy(db, { log: (m) => lines.push(m) })).toBe('done');
    const runs = await db.select().from(datamoveRuns);
    expect(runs.map((r) => [r.app, r.status, r.startedById])).toEqual([['kgear', 'done', null]]);
    expect((await db.select().from(kgearProjects)).length).toBeGreaterThan(0);
    expect(lines[0]).toMatch(/^starting KGEAR/);
    expect(lines[0]).toContain('SRC_PROJECTS_DATABASE_URL'); // the ones not set are named, never their values
    expect(lines.at(-1)).toBe('kgear: done');
    // The build-log report: counts and checks, never the unmatched people's names or emails.
    const report: string[] = [];
    await logRehearsalReport(db, (m) => report.push(m));
    expect(report[0]).toBe('== kgear (run 1): done');
    expect(report.some((l) => /^ {3}projects: done, read \d+, written \d+/.test(l))).toBe(true);
    expect(report.some((l) => /^ {3}checks: \d+ pass, \d+ warn, \d+ fail$/.test(l))).toBe(true);
    expect(report.join('\n')).not.toMatch(/@/);
    // Later builds leave it alone: Admin → Data move runs it again.
    expect(await runFirstRehearsalCopy(db, { log: () => undefined })).toBe('skipped');
    expect(await db.$count(datamoveRuns)).toBe(1);
  });

  it('does nothing without any source address', async () => {
    delete process.env.SRC_KGEAR_DATABASE_URL;
    expect(await runFirstRehearsalCopy(db, { log: () => undefined })).toBe('skipped');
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
