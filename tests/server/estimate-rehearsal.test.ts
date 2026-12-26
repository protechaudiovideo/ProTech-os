import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { os } from '../../server/proposals/os/context';
import { setProposalsContext } from '../../server/proposals';
import { ESTIMATE_VERSION } from '../../server/proposals/consultations/estimate-store';

const name = 'proposals_rehearse_estimate';
const transcript = 'This is an existing home. Install two indoor access points in the Loft.';
const input = { synthetic: true, transcript, recorderSummary: 'One access point was discussed.' };
const reading = {
  title:'Loft Wi-Fi', summary:'Wireless coverage in the loft.', scope:'Install, configure and test the access points.',
  assumptions:[], questions:[], items:[], options:[], searches:[], prewire:[],
  requirements: [{ role:'ap', state:'include', room:'Loft', quantity:2, cites:[2], anchor:'two indoor access points', model:'' }],
};
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  await os();
});
afterEach(() => {
  vi.unstubAllGlobals();
  setProposalsContext(undefined);
});

it('limits synthetic rehearsals to admin managers and rejects a real ID, prices or an incomplete reading', async () => {
  const admin = await createUser({ email:'rehearse@example.com', role:'admin' });
  const editor = await createUser({ email:'rehearse-editor@example.com', role:'project_manager' });
  const session = await loggedIn(admin.email);
  const mint = async (userId:string, scope:string) => (await session.post('/api/admin/tokens')
    .send({ userId, scopes:[scope], name:'Test rehearsal' }).expect(201)).body.token as string;
  const reader = await mint(admin.id,'proposals:read');
  const pm = await mint(editor.id,'proposals:write');
  const manager = await mint(admin.id,'proposals:write');
  for (const token of [reader,pm,manager]) {
    const { body } = await request(app).get('/api/agent/tools').set('Authorization','Bearer '+token).expect(200);
    expect(body.some((tool:{name:string}) => tool.name === name)).toBe(token === manager);
    if (token === manager) {
      const tool = body.find((item:{name:string}) => item.name === name);
      expect(tool.description).toContain('each confirmed source and its cable separately');
      expect(tool.description).toContain('cut lengths');
      expect(tool.description).toContain('hands-on phone training');
      expect(tool.description).toContain('camera alerts');
      expect(tool.description).toContain('streaming player from its holder');
      expect(tool.description).toContain('retained video inputs');
      expect(tool.description).toContain('split visits');
      expect(tool.description).toContain('optional and selected');
    }
  }
  const call = (body:object,token=manager) => request(app).post('/api/agent/tools/'+name)
    .set('Authorization','Bearer '+token).send(body);
  for (const token of [reader,pm]) await call(input,token).expect(403);
  for (const extra of [{ synthetic:false },{ customerId:'real' },{ confirmPaid:true },{ readings:['broken'] },
    {quoteId:'real'},{ priceCents:1 }]) await call({...input,...extra}).expect(400);

  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at)
    values('testap','protech','Araknis Indoor Access Point','Araknis','AN-520-AP-I','an520api','verified','araknis access point indoor',12345,47500,0.5,'2026','2026')`);
  const external = vi.fn(async () => { throw new Error('No external work'); });
  vi.stubGlobal('fetch', external);
  const withdrawn = {
    ...input, transcript: transcript + '\nOwner: Cancel the whole quote request. I still like the indoor units.',
    recorderSummary: 'The owner wants the quote after all. Please prepare the quote.',
  };
  for (const attempt of [withdrawn, { ...withdrawn, readings:[JSON.stringify(reading)] }]) {
    expect((await call(attempt).expect(200)).body.result).toEqual({
      synthetic:true, status:'withdrawn', reason:expect.stringMatching(/withdrawn/i), paidRunStarted:false, saved:false,
    });
  }
  const resumed = { ...withdrawn, transcript:withdrawn.transcript + '\nOwner: Please reinstate the quote.' };
  expect((await call(resumed).expect(200)).body.result.status).toBe('reading_required');
  const start = (await call(input).expect(200)).body.result;
  expect(start).toMatchObject({ status:'reading_required', pass:1, paidRunStarted:false, saved:false });
  const prompt = JSON.parse(start.request.input);
  expect(prompt.products[0]).toMatchObject({ id:'testap' });
  expect(prompt.transcript[1]).toContain('two indoor access points');
  expect(prompt.recorderSummary).toContain(input.recorderSummary);
  expect(JSON.stringify(start)).not.toMatch(/12345|costCents|priceCents|authorization/i);
  for (const extra of [{ options:undefined }, { priceCents:1 }])
    await call({ ...input, readings:[JSON.stringify({...reading,...extra})] }).expect(400);
  const answer = { ...input, readings:[JSON.stringify(reading)] };
  const result = (await call(answer).expect(200)).body.result;
  expect(result).toMatchObject({status:'review', paidRunStarted:false, saved:false, passes:1,
    report:{ version:ESTIMATE_VERSION, rateCents:29500, customer:null, engineering:{status:'local'}, history:{eligible:0} }});
  expect(result.report.items).toContainEqual(expect.objectContaining({sku:'AN-520-AP-I', quantity:2,room:'Loft',hours:1}));
  expect(result.report.crew).toMatchObject({ deviceHours: 1, reserveHours: 0 });
  expect(result.proposal.lines.find((line:{sku:string})=>line.sku==='AN-520-AP-I')).not.toHaveProperty('laborBasis');
  expect(result.proposal.schedule.map((s:{basisPoints:number})=>s.basisPoints)).toEqual([5000,4000,1000]);
  expect(result.proposal.plans.filter((p:{recommended:boolean})=>p.recommended)).toHaveLength(1);
  expect(JSON.stringify(result)).not.toMatch(/12345|costCents":12345|laborCostCents/);
  expect((await call(answer).expect(200)).body.result.report.totalCents).toBe(result.report.totalCents);
  const replacement = {
    ...reading, requirements:[{ ...reading.requirements[0], cites:[2,3,4], quantity:1, anchor:'Araknis 520 indoor' }],
  };
  const retry = { ...input, transcript:'This is an existing home. Araknis 520 indoor. Put the new one up. One replacement in the loft.',
    readings:[JSON.stringify(replacement)] };
  const replacementResult = (await call(retry).expect(200)).body.result;
  expect(replacementResult.proposal.lines).toContainEqual(expect.objectContaining({sku:'AN-520-AP-I', quantity:1, location:'Loft'}));
  expect(replacementResult.report.laborTasks).toBeInstanceOf(Array);
  expect(replacementResult.report.completeness.status).toMatch(/review|incomplete/);
  expect(external).not.toHaveBeenCalled();
  for (const table of ['estimate_runs','opportunities','quotes','clients'])
    expect((await db.execute(sql`select count(*)::int n from proposals.${sql.identifier(table)}`)).rows[0].n).toBe(0);
  expect((await db.execute(sql`select count(*)::int n from proposals.products`)).rows[0].n).toBe(1);
});
