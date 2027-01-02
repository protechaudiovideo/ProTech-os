import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import request from 'supertest';
import { resetEnvCache } from '../../server/env';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog, feedbackBugs, feedbackDevelopment, staffFeedback } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 21).toString('base64'));
  resetEnvCache();
  await resetDb();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

const base = '/api/feedback/bugs';
const decisions = '/api/admin/feedback-development';
const post = (token:string, path:string, args:object = {}) => request(app).post('/api/' + path)
  .set('Authorization', 'Bearer ' + token).send(args);
const take = (token:string) => post(token, 'feedback/bugs/claim', {workerId:randomUUID()});
const pending = (token:string) => post(token, 'agent/tools/development_pending');
const send = (token:string, args:object) => post(token, 'feedback/bugs/report', args);

async function fixture() {
  const owner = await createUser({email:'admin@e2e.test',role:'admin'});
  const ben = await loggedIn(owner.email);
  const other = await loggedIn((await createUser({email:'other@example.test',role:'admin'})).email);
  const staff = await loggedIn((await createUser({email:'staff@example.test',role:'technician'})).email);
  const outsider = await loggedIn((await createUser({email:'outsider@example.test',role:'technician'})).email);
  const token = async (name:string, scopes:string[]) => (await ben.post('/api/admin/tokens')
    .send({ name, userId:owner.id,scopes }).expect(201)).body.token as string;
  const bytes = await sharp({ create:{width:320,height:200,channels:3,background:'#ffffff'} }).jpeg().toBuffer();
  const report = {app:'Design', clientId:randomUUID(), message:'The filter disappears after resizing.', page:'/design',
    width:402,height:874,revision:'abc123',sensitive:false,screenshot:'data:image/jpeg;base64,' + bytes.toString('base64')};
  return {ben, other, staff, outsider, report,
    worker:await token('Codex · ProTech OS',['core:read']), reader:await token('Other',['feedback:write','core:read'])};
}

it('keeps the approved image private, deduplicates retries and confines automatic work to assessment', async () => {
  const {ben, other, staff, outsider, report, worker, reader} = await fixture();
  const saved = (await staff.post(base).send(report).expect(201)).body;
  const {id} = saved;
  await staff.post(base).send(report).expect(201,saved);
  await staff.post(base).send({...report,message:'Different'}).expect(409);
  expect(await db.select().from(staffFeedback)).toHaveLength(1);
  const [stored] = await db.select().from(feedbackBugs);
  expect(stored!.sealedImage).not.toContain('/9j/');
  const path = '/api/feedback/' + id;
  await outsider.get(path).expect(404);
  for (const viewer of [outsider, other]) await viewer.get(path+'/screenshot').expect(404);
  await request(app).get(path+'/screenshot').set('Authorization','Bearer '+worker).expect(403);
  for (const viewer of [ben, staff]) {
    const image = await viewer.get(path+'/screenshot').expect(200);
    expect(image.headers['cache-control']).toContain('no-store');
    expect(image.headers['content-type']).toBe('image/jpeg');
    expect((await sharp(image.body).metadata()).width).toBe(320);
  }
  expect((await other.get(path)).body.bug.canView).toBe(false);
  expect((await staff.get('/api/feedback?kind=bug')).body.items[0].bug)
    .toMatchObject({status:'queued',canView:true,hasScreenshot:true,canAssess:false});
  await staff.post('/api/feedback').send({app:'Layout',message:'Regular note'}).expect(201);
  for (const [kind,total] of [['',2],['?kind=bug',1],['?kind=feedback',1]]) {
    expect((await ben.get('/api/admin/feedback'+kind)).body.total).toBe(total);
  }
  const getRevision = async () => (await ben.get(decisions+'?ids='+id)).body.items[id].revision;
  const beforeAssessment = await getRevision();
  await pending(worker).expect(200, {result:{pending:false,assessment:true}});
  await post(worker,'agent/tools/development_claim',{workerId:randomUUID()}).expect(200,{result:{job:null}});
  await take(reader).expect(403);
  await ben.post(base+'/claim').send({workerId:randomUUID()}).expect(403);
  const {job} = (await take(worker).expect(200)).body.result;
  expect(job).toMatchObject({id,kind:'assessment',message:report.message,page:report.page});
  expect(job.image).toMatch(/^\/9j\//);
  await take(worker).expect(200,{result:{job:null}});
  const receipt = {id,lease:job.lease,threadId:randomUUID()};
  await send(worker,{...receipt,status:'live'}).expect(400);
  await send(worker,{...receipt,status:'heartbeat'}).expect(200);
  await send(reader,{...receipt,status:'heartbeat'}).expect(403);
  await send(worker,{...receipt,lease:randomUUID(),status:'heartbeat'}).expect(409);
  const summary = 'Try resizing the filter and check the viewport.';
  await send(worker,{...receipt,status:'assessed',summary}).expect(200);
  await send(worker,{...receipt,status:'assessed',summary}).expect(409);
  expect(await db.select().from(feedbackDevelopment)).toHaveLength(0);
  expect((await ben.get(path)).body.bug.assessment).toBe(summary);
  for (const viewer of [staff,other]) expect((await viewer.get(path)).body.bug.assessment).toBeUndefined();
  const thread = (await post(reader,'agent/tools/feedback_thread',{id})).body.result;
  expect(thread.bug).toMatchObject({status:'assessed',canView:false,canAssess:false});
  expect(JSON.stringify(thread)).not.toContain(summary);
  expect(JSON.stringify(thread)).not.toContain(job.image);
  await ben.post(decisions).send({feedbackId:id,clientId:randomUUID(),action:'build',revision:beforeAssessment}).expect(409);
  const action = {feedbackId:id,clientId:randomUUID(),action:'build',revision:await getRevision()};
  await staff.post(path+'/replies').send({clientId:randomUUID(),message:'Only on a phone.'}).expect(201);
  await ben.post(decisions).send(action).expect(409);
  await ben.post(decisions).send({...action,revision:await getRevision()}).expect(200);
  const build = (await post(worker,'agent/tools/development_claim',{workerId:randomUUID()})).body.result.job;
  expect(build.kind).toBe('build');
  expect(build.plan).toContain(summary);
  expect(build.replies).toContain('Only on a phone.');
  expect(JSON.stringify(build)).not.toContain(job.image);
  const logs = await db.select().from(auditLog).where(eq(auditLog.entityId,id));
  for (const value of [job.image,summary,report.message,receipt.lease]) expect(JSON.stringify(logs)).not.toContain(value);
});

it('holds sensitive or unknown contexts even if the client disagrees, and requires a fresh owner decision after lease expiry', async () => {
  const {ben,other,staff,report,worker,reader} = await fixture();
  for (const input of [{page:'/accounting'},{page:'/layout/plans/record'},{page:'/unknown'},{sensitive:true},
    {message:'password field not visible',screenshot:undefined}]) {
    const { id } = (await staff.post(base).send({...report,...input,clientId:randomUUID()}).expect(201)).body;
    const path = '/api/feedback/' + id;
    const bug = (await ben.get(path)).body.bug;
    expect(bug).toMatchObject({status:'held',canAssess:true});
    for (const viewer of [staff,other]) await viewer.post(path+'/assess').send({}).expect(403);
    const {revision} = (await ben.get(decisions+'?ids='+id)).body.items[id];
    await ben.post(decisions).send({action:'build',revision,clientId:randomUUID(),feedbackId:id}).expect(409);
  }
  await pending(worker).expect(200, {result:{pending:false}});
  await take(worker).expect(200,{result:{job:null}});
  const [first] = await db.select().from(feedbackBugs);
  const id = first!.feedbackId;
  const url = '/api/feedback/' + id + '/assess';
  await request(app).post(url).set('Authorization','Bearer '+reader).send({}).expect(403);
  await ben.post(url).send({}).expect(200,{id,status:'queued'});
  await ben.post(url).send({}).expect(409);
  const job = (await take(worker)).body.result.job;
  expect(job.id).toBe(id);
  await db.update(feedbackBugs).set({leaseUntil:sql`now()-interval '1 minute'`})
    .where(and(eq(feedbackBugs.feedbackId,id),eq(feedbackBugs.status,'assessing')));
  await send(worker,{id,lease:job.lease,status:'heartbeat'}).expect(409);
  await take(worker).expect(200,{result:{job:null}});
  expect((await ben.get('/api/feedback/'+id)).body.bug).toMatchObject({status:'blocked',canAssess:true});
  await ben.post(url).send({}).expect(200);
  expect((await take(worker)).body.result.job.lease).not.toBe(job.lease);
});

it('rejects invalid captures and supports held text-only bug submissions from explicitly scoped assistants', async () => {
  const {staff,report,reader} = await fixture();
  for (const change of [{page:'https://example.com'}, {page:'/customer?secret=x'}, {width:0},
    {screenshot:'data:image/jpeg;base64,/9j/AA=='}, {screenshot:'data:image/svg+xml;base64,AA=='}, {status:'assessed'}]) {
    await staff.post(base).send({...report,...change}).expect(400);
  }
  const {message,app:appName,screenshot,...bug} = report;
  await post(reader,'agent/tools/feedback_submit',{message,app:appName,bug:{...bug,screenshot}}).expect(400);
  const {id} = (await post(reader,'agent/tools/feedback_submit',{message,app:appName,bug}).expect(200)).body.result;
  const list = (await post(reader,'agent/tools/feedback_list',{kind:'bug'}).expect(200)).body.result;
  expect(list).toMatchObject({total:1,items:[{id,bug:{status:'held',hasScreenshot:false}}]});
});
