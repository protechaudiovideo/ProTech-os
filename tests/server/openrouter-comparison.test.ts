import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { routerDefaults } from '@shared/openrouter';
import { consultations } from '@shared/schema/consultations';
import { resetEnvCache } from '../../server/env';
import { createUser, db, loggedIn, resetDb } from './helpers';
import { routerStatus, saveSettings } from '../../server/openrouter/settings';
import { seal } from '../../server/lib/seal';
import { setProposalsContext } from '../../server/proposals';
import { os } from '../../server/proposals/os/context';

const path = '/api/agent/tools/proposals_openrouter_compare';
const transcript = 'This is an existing home. Install two indoor access points in the Loft.';
const recorderSummary = 'The loft ceiling is accessible.' + ' '.repeat(62000) + 'End.';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const digest = hash('plaud-preview-v1:' + JSON.stringify([transcript,recorderSummary]));
const reading = {
  title: 'Loft Wi-Fi', summary: 'Wireless coverage in the loft.', scope: 'Install, configure and test the access points.',
  assumptions: [], questions: [], items: [], options: [], searches: [], prewire: [], laborEvidence: [], clientInstallations: [],
  requirements: [{ role:'ap', state:'include', room:'Loft', quantity:2, cites:[2], anchor:'two indoor access points', model:'' }],
};
const provider = vi.fn(async (_url: string, init: RequestInit) => Response.json({
  model:JSON.parse(String(init.body)).model, usage:{cost:.003, prompt_tokens:1000, completion_tokens:200},
  choices:[{finish_reason:'stop',message:{content:JSON.stringify(reading)}}],
}));
let admin: Awaited<ReturnType<typeof loggedIn>>;
let userId: string;
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubGlobal('fetch', provider);
  resetEnvCache();
  await resetDb();
  setProposalsContext(undefined);
  await os();
  userId = (await createUser({email:'admin@example.test',role:'admin'})).id;
  admin = await loggedIn('admin@example.test');
  await saveSettings(db, routerDefaults);
  await db.execute(sql`update core.openrouter_settings set sealed_key=${seal('sk-or-v1-' + 'a'.repeat(50))}`);
  await saveSettings(db, {...routerDefaults,enabled:true});
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at)
    values('testap','protech','Araknis Indoor Access Point','Araknis','AN-520-AP-I','an520api','verified','araknis access point indoor',12345,47500,0.5,'2026','2026')`);
});
afterEach(() => {
  setProposalsContext(undefined);
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); provider.mockClear(); resetEnvCache();
});
async function baseline(consultationId?: string) {
  const runId = randomUUID(), id = randomUUID();
  const source = consultationId ? 'blind:sandbox:'+hash(JSON.stringify([userId,consultationId,id])) : 'blind:'+digest;
  await db.execute(sql`insert into proposals.estimate_runs(id,tenant_id,kind,source_id,request_id,status,report)
    values(${runId},'protech','studio',${source},${id},'completed','{"answer":"Never send this"}'::jsonb)`);
  if (consultationId) await db.execute(sql`insert into core.audit_log(actor_kind,actor_label,module,action,entity_id,"after")
    values ('user','Admin','proposals','estimating.sandbox',${runId},${JSON.stringify({digest})}::jsonb)`);
  return {runId, transcript, recorderSummary};
}
it('requires a matching blind source, admin approval, budget, and an unmodified recording', async () => {
  const args = await baseline();
  const staff = await loggedIn((await createUser({email:'staff@example.test',role:'project_manager'})).email);
  await staff.post(path).send({...args,confirmPaid:true}).expect(403);
  for (const bad of [{runId:randomUUID()}, {transcript:transcript+' Plus a TV.'}, {recorderSummary:'Different.'}, {model:'unsafe'}])
    await admin.post(path).send({...args,confirmPaid:true,...bad}).expect(400);
  const [c] = await db.insert(consultations).values({source:'paste',title:'Test',status:'needs_person',transcript,summary:recorderSummary}).returning();
  const ref = {runId:(await baseline(c.id)).runId,consultationId:c.id};
  expect((await admin.post(path).send(ref).expect(200)).body.result.status).toBe('ready');
  await db.update(consultations).set({summary: 'Changed.'});
  await admin.post(path).send({...ref,confirmPaid:true}).expect(400);
  await saveSettings(db,{...routerDefaults,enabled:true,monthlyLimitCents:5});
  expect((await admin.post(path).send(args).expect(200)).body.result.status).toBe('budget');
  await admin.post(path).send({...args,confirmPaid:true}).expect(400);
  expect(provider).not.toHaveBeenCalled();
});
it('uses only the isolated estimate, bills once, returns selections without evidence or prior answers', async () => {
  const args = await baseline();
  const paid = {...args,confirmPaid:true};
  const attempts = await Promise.all([admin.post(path).send(paid).expect(200),admin.post(path).send(paid).expect(200)]);
  expect(attempts.map(a=>a.body.result.paidRunStarted).sort()).toEqual([false,true]);
  const result = (await admin.post(path).send({runId:args.runId}).expect(200)).body.result;
  expect(result).toMatchObject({status:'completed',paidRunStarted:false,report:{items:[{sku:'AN-520-AP-I',quantity:2}]}});
  expect(result.costMicros).toBe(provider.mock.calls.length*3000);
  for(const [url,init] of provider.mock.calls) {
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(String(init.body)).not.toMatch(/Never send this|12345|costCents|priceCents/);
    expect(JSON.parse(String(init.body))).toMatchObject({store:false,provider:{data_collection:'deny',zdr:true,allow_fallbacks:false}});
  }
  expect(JSON.stringify(result)).not.toContain(recorderSummary);
  expect((await routerStatus(db)).history[0].result).toBeNull();
  expect((await db.execute(sql`select id from proposals.estimate_runs`)).rows).toHaveLength(1);
});
it('reserves missing costs without reissuing a failed paid request', async () => {
  provider.mockImplementationOnce(async () => {throw new Error('private');});
  const paid = {...await baseline(),confirmPaid:true};
  for (let i=0;i<2;i++) {
    const r = (await admin.post(path).send(paid).expect(200)).body.result;
    expect(r).toMatchObject({status:'failed',costMicros:null,report:null});
    expect(r.error).not.toContain('private');
  }
  expect(provider).toHaveBeenCalledTimes(1);
  expect((await routerStatus(db)).reservedMicros).toBe(375000);
});
it('recovers a provider format rejection before generation only and keeps every receipt', async () => {
  const args = await baseline();
  const paid = {...args, confirmPaid:true};
  const reject = async () => Response.json({error:{message:'Provider returned error'}}, {status:400});
  provider.mockImplementationOnce(reject).mockImplementationOnce(reject).mockImplementationOnce(reject);
  expect((await admin.post(path).send(paid).expect(200)).body.result).toMatchObject({status:'failed',costMicros:0});
  provider.mockImplementationOnce(reject);
  const done = (await admin.post(path).send(paid).expect(200)).body.result;
  expect(done).toMatchObject({status:'completed',paidRunStarted:true});
  expect(done.receipts[0].status).toBe('json');
  expect((await admin.post(path).send(paid).expect(200)).body.result.id).toBe(done.id);
  expect((await routerStatus(db)).history).toHaveLength(2);
});
