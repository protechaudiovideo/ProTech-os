import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { auditLog, customers, matchReviews, projects as jobs, properties } from '@shared/schema';
import { mcpAuditEvents, projects, timeEntries, users } from '@shared/schema/timeclock';
import { sha256 } from '../../server/lib/crypto';
import { directoryReview, projectDirectory, syncProjectDirectory } from '../../server/timeclock/project-directory';
import { reviewedHistory } from '../../server/timeclock/reviewed-history';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

vi.mock('../../server/timeclock/reviewed-history', () => ({ reviewedHistory: new Set<string>() }));
beforeEach(resetDb);
afterEach(() => { reviewedHistory.clear(); vi.unstubAllEnvs(); });

async function fixture(completed = false) {
  const owner = await createUser({ email:'owner@example.com', role:'admin' });
  vi.stubEnv('PROTECH_OWNER_USER_ID',owner.id);
  const admin = await loggedIn('owner@example.com');
  const mint = async (scopes = ['timeclock:write','crm:write'], userId = owner.id) =>
    (await admin.post('/api/admin/tokens').send({ name:'Fixture',userId,scopes }).expect(201)).body.token as string;
  const token = await mint();
  const [client] = await db.insert(customers).values({ displayName:'Riley Fox' }).returning();
  const [site] = await db.insert(properties).values({ customerId:client.id, address1:'22 Oak St' }).returning();
  const [job] = await db.insert(jobs).values({ customerId:client.id, propertyId:site.id,
    name:'Network', number:'P-42', status:completed ? 'completed' : 'active', dtoolsStage:completed ? 'Completed':'Deposit Paid' }).returning();
  const [old] = await db.insert(projects).values({ id:'00000000-0000-4000-8000-000000000001', name:'Early work',
    address:'Adjacent GPS label', status:completed ? 'archived':'active' }).returning();
  await syncProjectDirectory();
  const [worker] = await db.insert(users).values({ username:'crew',firstName:'Test',lastName:'Worker' }).returning();
  const [shift] = await db.insert(timeEntries).values({ userId:worker.id, projectId:old.id,
    clockInTime:new Date('2026-10-01T12:00:00Z'), clockOutTime:new Date('2026-10-01T14:00:00Z'),
    locationType:'on-site',notes:'Private notes',latitude:40,longitude:-75 }).returning();
  const version = sha256(JSON.stringify([old.id,old.name,old.clientName,old.address,old.status,job.id,job.name,job.number,
    job.status,client.id,site.id,site.address1,completed ? null : job.id,[[shift.id,shift.userId,shift.clockInTime,
      shift.clockOutTime,shift.locationType,shift.breakMinutes,shift.breakStartTime,shift.isManual,shift.notes,shift.address]]]));
  const path = '/api/agent/tools/timeclock_reconcile_history';
  const args = { timeclockProjectId:old.id,jobId:job.id,mode:'preview' };
  const call = (extra:object = {}, key = token) => request(app).post(path).set('Authorization','Bearer '+key).send({...args,...extra});
  return { old, job, site, shift, admin, version, call, mint, args, path };
}

it.each([true,false])('preserves roster and shifts for reviewed historical projects (completed=%s)', async completed => {
  const f = await fixture(completed);
  const picker = await projectDirectory(false);
  await f.call().expect(409);
  reviewedHistory.add(f.version);
  const preview = await f.call().expect(200);
  expect(preview.body.result).toMatchObject({ confirm:f.version, entryCount:1,preview:true });
  expect(preview.text).not.toMatch(/Private notes|Adjacent GPS|latitude/);
  expect((await db.select().from(projects).where(eq(projects.id,f.old.id)))[0]).toEqual(f.old);
  await f.call({ mode:'apply' }).expect(403);
  await f.call({ mode:'apply',confirm:'0'.repeat(64) }).expect(403);
  const results = await Promise.all([1,2].map(() => f.call({ mode:'apply',confirm:f.version })));
  expect(results.map(r => r.status).sort()).toEqual([200,409]);
  expect(await projectDirectory(false)).toEqual(picker);
  expect((await projectDirectory(true)).find(r => r.id===f.old.id)).toMatchObject({
    ...f.old,coreProjectId:f.job.id,selectable:false,selectionIssue:'Historical job link',
  });
  expect(await db.select().from(timeEntries)).toEqual([f.shift]);
  expect(await db.select().from(matchReviews)).toMatchObject([{ sourceRef:f.old.id,status:'resolved',outcome:'timeclock_history' }]);
  expect(await db.select().from(auditLog).where(eq(auditLog.action,'job_links.timeclock_history'))).toHaveLength(1);
  const receipts = await db.select().from(mcpAuditEvents).where(eq(mcpAuditEvents.toolName,'reconcile_history'));
  expect(receipts).toHaveLength(1);
  expect(JSON.stringify(receipts)).not.toMatch(/Private notes|Adjacent GPS|latitude/);
  if (completed) {
    await db.update(jobs).set({ status:'active',dtoolsStage:'Installation' }).where(eq(jobs.id,f.job.id));
    expect((await directoryReview()).jobsWithoutActiveProject).toEqual([{ issue:'Not synced',count:1 }]);
  }
  await syncProjectDirectory();
  expect((await projectDirectory(false)).map(p => p.id)).toEqual([f.job.id]);
  expect(await db.select().from(timeEntries)).toEqual([f.shift]);
});

it('rejects incomplete scopes, another administrator, signed-in sessions, stale shifts and prior decisions', async () => {
  const f = await fixture();
  reviewedHistory.add(f.version);
  await f.call({},await f.mint(['timeclock:write'])).expect(403);
  await f.call({},await f.mint(['timeclock:read','crm:write'])).expect(403);
  await f.admin.post(f.path).send(f.args).expect(403);
  const second = await createUser({ email:'second@example.com', role:'admin' });
  await f.call({},await f.mint(undefined,second.id)).expect(403);
  await f.call({ unverified:true }).expect(400);
  const apply = { mode:'apply',confirm:f.version };
  await db.update(timeEntries).set({ notes:'changed' }).where(eq(timeEntries.id,f.shift.id));
  await f.call(apply).expect(409);
  await db.update(timeEntries).set({ notes:f.shift.notes }).where(eq(timeEntries.id,f.shift.id));
  await db.update(properties).set({ address1:'33 Oak St' }).where(eq(properties.id,f.site.id));
  await f.call(apply).expect(409);
  await db.update(properties).set({ address1:f.site.address1 }).where(eq(properties.id,f.site.id));
  await db.insert(matchReviews).values({ source:'job-link:timeclock',sourceRef:f.old.id,label:'Fixture',
    reason:'manual',status:'dismissed' });
  await f.call(apply).expect(409);
  expect((await db.select().from(projects).where(eq(projects.id,f.old.id)))[0]).toEqual(f.old);
});
