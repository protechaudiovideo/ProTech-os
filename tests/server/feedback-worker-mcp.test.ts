import {randomUUID} from 'node:crypto';
import {expect, it, beforeEach, vi} from 'vitest';
import request from 'supertest';
import {app,createUser,loggedIn,resetDb} from './helpers';
import * as proof from '../../server/core/feedback-proof';
import {listTools} from './projects/bot-tools';

beforeEach(resetDb);
const name='Codex · ProTech OS';
const workerTools=async (t:string)=>(await listTools(t)).map(t=>t.name).filter(n=>n.startsWith('development_')).sort();
function run(t:string,method:string,args:Record<string,unknown>={}){
  return request(app).post('/api/agent/tools/development_'+method).set('Authorization','Bearer '+t).send(args);
}
async function setup(email:string) {
  const u = await createUser({email,role:'admin'});
  const a = await loggedIn(email);
  const mint=async (label:string,scopes=['core:read'])=>
    (await a.post('/api/admin/tokens').send({name:label,userId:u.id,scopes}).expect(201)).body.token as string;
  return {a,mint};
}
it('does not delegate approvals or the staff inbox to the worker, admin tokens or another assistant',async()=>{
  const {a,mint}=await setup('admin@e2e.test');
  const token=await mint(name);
  const wrong=await mint('Another connection');
  const other=await (await setup('other@example.test')).mint(name);
  const reader=await mint(name,['feedback:read']);
  expect(await workerTools(token)).toEqual(['development_claim','development_pending','development_report','development_status']);
  expect((await listTools(token)).some(t=>t.name.startsWith('feedback_'))).toBe(false);
  for (const t of [other,wrong,reader]){
    expect(await workerTools(t)).toEqual([]);
    await run(t,'pending').expect(403);
    await run(t,'claim',{workerId:randomUUID()}).expect(403);
  }
  await a.post('/api/agent/tools/development_claim').send({workerId:randomUUID()}).expect(403);
  await request(app).post('/api/admin/feedback-development').set('Authorization','Bearer '+token)
    .send({action:'create',clientId:randomUUID(),app:'Projects',message:'Something'}).expect(403);
  await request(app).get('/api/agent/tools').set('Authorization','Bearer '+token).expect(200);
  await run(token,'pending',{action:'approve'}).expect(400);
  await run(token,'pending').expect(200,{result:{pending:false}});
});
it('uses the signed snapshot and exposes neither the lease nor conversation via the status tool',async()=>{
  const {a,mint}=await setup('admin@e2e.test');
  const token=await mint(name);
  const end='/api/admin/feedback-development';
  const {feedbackId}=(await a.post(end).send({action:'create',clientId:randomUUID(),app:'Floor plans',message:'Add a wireless speaker'}).expect(200)).body;
  await run(token,'status',{feedbackId}).expect(200,{result:{job:null}});
  const {revision}=(await a.get(end+'?ids='+feedbackId).expect(200)).body.items[feedbackId];
  await a.post(end).send({clientId:randomUUID(),feedbackId,action:'plan',revision,instructions:'Private instructions'}).expect(200);
  await run(token,'pending').expect(200,{result:{pending:true}});
  const {job}=(await run(token,'claim',{workerId:randomUUID()}).expect(200)).body.result;
  expect(job.message).toBe('Add a wireless speaker');
  await run(token,'pending').expect(200,{result:{pending:false}});
  const threadId=randomUUID();
  await run(token,'report',{id:job.id,lease:job.lease,threadId,status:'planned',summary:'Plan ready'}).expect(200);
  const result=await run(token,'status',{feedbackId}).expect(200);
  expect(result.body.result.job).toMatchObject({id:job.id,threadId,status:'planned',summary:'Plan ready',verifiedAt:null});
  expect(result.text).not.toContain(job.lease);
  expect(result.text).not.toContain('Private instructions');
  expect(result.text).not.toContain('wireless speaker');
});

it('reports verification time only after a confirmed release and preserves the earlier Codex note', async () => {
  const { a, mint } = await setup('admin@e2e.test');
  const token = await mint(name);
  const end = '/api/admin/feedback-development';
  const { feedbackId } = (await a.post(end).send({
    action: 'create', clientId: randomUUID(), app: 'Floor plans', message: 'Add a wireless speaker',
  }).expect(200)).body;
  const { revision } = (await a.get(end + '?ids=' + feedbackId).expect(200)).body.items[feedbackId];
  await a.post(end).send({ clientId: randomUUID(), feedbackId, action: 'build', revision }).expect(200);
  const { job } = (await run(token, 'claim', { workerId: randomUUID() }).expect(200)).body.result;
  const claim = { id: job.id, lease: job.lease, threadId: randomUUID() };
  const demoSha = 'a'.repeat(40), productionSha = 'b'.repeat(40);
  const status = async () => (await run(token, 'status', { feedbackId }).expect(200)).body.result.job;
  await run(token, 'report', { ...claim, status: 'testing' }).expect(200);
  await run(token, 'report', { ...claim, status: 'releasing', demoSha }).expect(200);
  expect(await status()).toMatchObject({ status: 'releasing', verifiedAt: null });
  const summary = 'Updated symbols. Awaiting release tests.';
  const verify = vi.spyOn(proof, 'verifyDevelopmentRelease').mockResolvedValue(undefined);
  try {
    await run(token, 'report', { ...claim, status: 'live', demoSha, productionSha, summary }).expect(200);
    expect(verify).toHaveBeenCalledWith(demoSha, productionSha);
    const live = await status();
    expect(live).toMatchObject({ status: 'live', summary, verifiedAt: expect.any(String), demoSha, productionSha });
    expect(live.verifiedAt).toBe(live.updatedAt);
  } finally {
    verify.mockRestore();
  }
});
