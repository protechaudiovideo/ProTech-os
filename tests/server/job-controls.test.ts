import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { auditLog, integrationSettings, jobs } from '@shared/schema';
import { crons } from '../../vercel.json';
import { resetEnvCache } from '../../server/env';
import { getJobHealth, listJobs, registerJob, runJob } from '../../server/platform/jobs';
import { nextScheduledAt } from '../../server/platform/job-schedule';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const sample = 'schedule-control-test';
const url = '/api/admin/health/jobs/' + sample;
function deployment(scope: 'preview' | 'production', master = false) {
  vi.stubEnv('VERCEL_ENV', scope);
  vi.stubEnv('LIVE_DATABASE_URL', process.env.DATABASE_URL);
  vi.stubEnv('PRODUCTION_JOBS_ENABLED', String(master));
  resetEnvCache();
}
const tick = () => request(app).get('/api/jobs/' + sample).set('Authorization', 'Bearer ' + process.env.CRON_SECRET);

it('covers every deployed schedule and calculates its next UTC slot', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  for (const { path, schedule } of crons) {
    expect(listJobs().find(job => path === '/api/jobs/' + job.name), path).toMatchObject({ schedule });
    expect(nextScheduledAt(schedule, now)).not.toBeNull();
  }
  expect(nextScheduledAt('0 11,12 * * 1-5', now)).toBe('2026-12-21T11:00:00.000Z');
  expect(nextScheduledAt('13 12 16 * *', now)).toBe('2027-01-16T12:13:00.000Z');
  expect(nextScheduledAt('*/15 * * * *', now)).toBe('2026-12-18T12:15:00.000Z');
  expect(nextScheduledAt('*/0 * * * *', now)).toBeNull();
});

describe('independent deployment controls', () => {
  const worker = vi.fn(async () => 'done');
  beforeEach(async () => {
    await resetDb();
    // Other production pilots must not depend on a developer's provider settings.
    vi.stubEnv('PARTNER_STORE_GMAIL_DAILY', undefined);
    vi.stubEnv('SERVICE_RECONCILE_ENABLED', undefined);
    vi.stubEnv('DTOOLS_API_KEY', undefined);
    deployment('preview');
    worker.mockClear();
    registerJob({ name: sample, schedule: '*/5 * * * *', leaseSeconds: 45, run: worker });
    await createUser({ email: 'test-admin@example.com', role: 'admin' });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it('keeps meeting follow-through independent of the launch hold, subject to credentials and an explicit pause', async () => {
    const job = 'meeting-follow-through';
    const admin = await loggedIn('test-admin@example.com');
    const route = '/api/admin/health/jobs/' + job;
    const preflight = async () => (await admin.get(route + '/preflight').expect(200)).body;
    expect(await preflight()).toMatchObject({ enabled: false, active: false, wouldRun: false });
    deployment('production');
    expect((await getJobHealth(db)).filter(j => !j.blockedReason).map(j => j.name)).toEqual([job]);
    expect(await preflight()).toMatchObject({ enabled: true, active: true, wouldRun: true, runCount: 0 });
    const secret = process.env.CRON_SECRET;
    vi.stubEnv('CRON_SECRET', undefined);
    resetEnvCache();
    expect(await preflight()).toMatchObject({ enabled: true, active: false, wouldRun: false });
    expect(await runJob(db, job)).toMatchObject({ status: 'skipped', detail: 'Scheduler credentials are missing.' });
    vi.stubEnv('CRON_SECRET', secret);
    resetEnvCache();
    await admin.post(route).send({ enabled: false }).expect(200);
    deployment('production', true);
    expect(await preflight()).toMatchObject({ enabled: false, active: false, wouldRun: false, runCount: 0 });
    expect(await runJob(db, job)).toMatchObject({ status: 'skipped', detail: 'Schedule is paused.' });
    expect(await db.select().from(jobs)).toHaveLength(0);
  });

  it('limits the service opt-in to the individually approved worker and preserves its credential and pause checks', async () => {
    deployment('production');
    const admin = await loggedIn('test-admin@example.com');
    const route = '/api/admin/health/jobs/service-reconcile';
    const preflight = async () => (await admin.get(route + '/preflight').expect(200)).body;
    await admin.post(route).send({ enabled: true }).expect(409);
    vi.stubEnv('SERVICE_RECONCILE_ENABLED', 'true');
    resetEnvCache();
    expect(await preflight()).toMatchObject({ active: false, enabled: false, wouldRun: false });
    await admin.post(route).send({ enabled: true }).expect(200);
    expect(await preflight()).toMatchObject({ active: true, wouldRun: true, runCount: 0 });
    expect((await getJobHealth(db)).filter(j => !j.blockedReason).map(j => j.name).sort()).toEqual(['meeting-follow-through', 'service-reconcile']);
    await admin.post(url).send({ enabled: true }).expect(409);
    await request(app).get('/api/jobs/service-reconcile').expect(403);
    vi.stubEnv('SERVICE_RECONCILE_ENABLED', 'false');
    resetEnvCache();
    expect(await preflight()).toMatchObject({ active: false, enabled: true, wouldRun: false });
    vi.stubEnv('SERVICE_RECONCILE_ENABLED', 'true');
    vi.stubEnv('CRON_SECRET', undefined);
    resetEnvCache();
    expect(await preflight()).toMatchObject({ active: false, blockedReason: 'Scheduler credentials are missing.' });
    await admin.post(route).send({ enabled: false }).expect(200);
    expect((await preflight()).enabled).toBe(false);
  });

  it('allows only the mailbox pilot to be armed and keeps the other schedules held', async () => {
    deployment('production');
    vi.stubEnv('PRODUCTION_JOBS_ENABLED', 'protrack-email-checks');
    const admin = await loggedIn('test-admin@example.com');
    const packageJob = '/api/admin/health/jobs/protrack-email-checks';
    expect((await getJobHealth(db)).filter(j => j.active).map(j => j.name)).toEqual(['meeting-follow-through']);
    expect((await admin.get(packageJob + '/preflight')).body.wouldRun).toBe(false);
    await admin.post(packageJob).send({ enabled: true }).expect(200);
    expect((await admin.get(packageJob + '/preflight')).body.wouldRun).toBe(true);
    await admin.post(url).send({ enabled: true }).expect(409);
    expect((await tick()).body.status).toBe('skipped');
    expect((await getJobHealth(db)).filter(j => !j.blockedReason).map(j => j.name).sort()).toEqual(['meeting-follow-through', 'protrack-email-checks']);
    expect(worker).not.toHaveBeenCalled();
  });

  it('holds schedules by default, checks without executing, and audits only actual changes', async () => {
    const admin = await loggedIn('test-admin@example.com');
    expect((await tick()).body.status).toBe('skipped');
    expect((await admin.get(url + '/preflight')).body).toMatchObject({ wouldRun: false, active: false, nextRunAt: null });
    for (let i = 0; i < 2; i++) expect((await admin.post(url).send({ enabled: true })).status).toBe(200);
    expect((await admin.get(url + '/preflight')).body).toMatchObject({ wouldRun: true, active: true, nextRunAt: expect.any(String) });
    expect(worker).not.toHaveBeenCalled();
    expect(await db.select().from(jobs)).toHaveLength(0);
    expect((await runJob(db, 'core-cleanup')).status).toBe('skipped');
    expect((await tick()).body.status).toBe('ok');
    expect((await tick()).body.status).toBe('ok');
    const success = (await admin.get(url + '/preflight')).body.lastSuccessAt;
    expect(success).toBeTruthy();
    worker.mockRejectedValueOnce(new Error('private-test-value'));
    expect((await tick()).status).toBe(500);
    const failed = (await admin.get(url + '/preflight')).body;
    expect(failed).toMatchObject({ lastSuccessAt: success, lastStatus: 'error', runCount: 3, running: false });
    expect(JSON.stringify(failed)).not.toContain('private-test-value');
    expect((await admin.post(url).send({ enabled: false })).status).toBe(200);
    expect((await tick()).body.status).toBe('skipped');
    expect(worker).toHaveBeenCalledTimes(3);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'schedule.updated'));
    expect(audits).toHaveLength(2);
    expect(audits.every(a => a.actorUserId && a.entityId === 'job:preview:' + sample)).toBe(true);
  });

  it('cannot enable through the production master hold or inherit a copied preview control or timestamp', async () => {
    const admin = await loggedIn('test-admin@example.com');
    await db.insert(jobs).values({ name: sample, lastStatus: 'ok', lastFinishedAt: new Date() });
    await admin.post(url).send({ enabled: true }).expect(200);
    expect((await tick()).body.status).toBe('ok');
    deployment('production');
    await admin.post(url).send({ enabled: true }).expect(409);
    expect((await tick()).body.status).toBe('skipped');
    deployment('production', true);
    expect((await getJobHealth(db)).find(j => j.name === sample)).toMatchObject({ enabled: false, lastSuccessAt: null, runCount: 0 });
    expect((await tick()).body.status).toBe('skipped');
    await admin.post(url).send({ enabled: true }).expect(200);
    expect((await tick()).body.status).toBe('ok');
    deployment('production');
    expect((await tick()).body.status).toBe('skipped');
    await admin.post(url).send({ enabled: false }).expect(200);
    expect(worker).toHaveBeenCalledTimes(2);
  });

  it('requires a signed-in admin, registered job and strict boolean', async () => {
    await createUser({ email: 'test-pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('test-pm@example.com');
    const admin = await loggedIn('test-admin@example.com');
    await request(app).get(url + '/preflight').expect(401);
    await pm.get(url + '/preflight').expect(403);
    await pm.post(url).send({ enabled: true }).expect(403);
    await admin.post(url).send({ enabled: 'false' }).expect(400);
    await admin.post(url + '-missing').send({ enabled: true }).expect(404);
    await admin.patch('/api/admin/integrations/job:preview:' + sample).send({ enabled: true }).expect(404);
    expect(await db.select().from(integrationSettings)).toHaveLength(0);
  });
});

it('restricts in-app digest scheduling to an admin with explicit Timeclock write and cannot target another job',async()=>{
  await resetDb();
  const manager = await createUser({ email:'calendar-admin@example.com', role:'admin' });
  const owner = await loggedIn('calendar-admin@example.com');
  const key = async(scope:string)=>(await owner.post('/api/admin/tokens').send({userId:manager.id,name:'Schedule',scopes:[scope]}).expect(201)).body.token;
  const token=await key('timeclock:write'), reader=await key('timeclock:read');
  const call=(body:object,bearer=token)=>request(app).post('/api/agent/tools/timeclock_digest_schedule')
    .set('Authorization','Bearer '+bearer).send(body);
  await call({enabled:false},reader).expect(403);
  await call({enabled:true,name:'timeclock-paychecks'}).expect(400);
  expect((await call({enabled:false}).expect(200)).body.result.enabled).toBe(false);
  expect((await call({}).expect(200)).body.result.enabled).toBe(false);
  expect((await call({enabled:true}).expect(200)).body.result).toMatchObject({name:'timeclock-calendar-digest',enabled:true,runCount:0});
});
