import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { os } from '../../server/proposals/os/context';
import { setProposalsContext } from '../../server/proposals';
import { catalog } from '../../server/proposals/consultations/openai-draft';
import { selectionSources } from '../../server/proposals/consultations/estimate';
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
      expect(tool.description).toContain('reviewRanges');
      expect(tool.description).toContain('separate rack switches');
      expect(tool.description).toContain('catalog selling units');
      for (const id of [name, 'proposals_blind_result', 'proposals_sandbox_result']) {
        const result = body.find((item:{name:string}) => item.name === id);
        if (result.name !== 'proposals_rehearse_estimate')
          expect(result.description).toContain('costCents estimates token usage including any reported writes');
        expect(result.description).toContain('Check each named purchase against its own quantity, destination and supplier. Verify unitsPerSale, separate disks and trade-supplied mounting hardware.');
        expect(result.description).toContain('For v54, check agreed device counts separately from coverage and mounting locations.');
        expect(result.description).toContain('For v55, check exact catalog orders, package counts and who supplies the wiring.');
        expect(result.description).toContain('For v56, verify the sale unit, approved quantity and destination of each order, including separately retained equipment.');
        expect(result.description).toContain('For v57, compare full product names, quantities and rooms with the final purchase instructions. Check separate packages and who supplies each item.');
        expect(result.description).toContain('For v59, check who approved and supplies each item, later revisions, separate options and the final model and count by room. Verify catalog dimensions, pack sizes and physical units. Compare disk, switch and camera orders to approvals and completed jacks to new wiring. A room reference cannot put an option in base. Separate orders and direct withdrawals skip external product research.');
        expect(result.description).toContain('For v58, check the final model, room and count, including changes across turns. Compare physical units with unitsPerSale and cable stock with route labor. Check standalone power separately from rack parts, camera finishes, mounts and usable recording capacity.');
        expect(result.description).toContain('can reach pendingProducts with zero readings.');
        expect(result.description).toContain('Compare explicit package assignments with base lines and options.');
        expect(result.description).toContain('For v53, verify a room and quantity against the specific order. Check later decisions on replacements, switches and confirmed wiring.');
        expect(result.description).toContain('For v51, check room-specific cancellations against the surviving orders and verify component exclusions in product titles. Check direct panel requests and distinguish speaker positions from room names.');
        expect(result.description).toContain('v50, compare panel variants, speaker counts by room, cited camera approvals and provisional wiring hours');
        expect(result.description).toContain('Anonymous speaker changes are context only');
        expect(result.description).toContain('v49, check shared wiring, retained systems and new equipment separately');
        expect(result.description).toContain('recorder labor separately from bundled drives');
        expect(result.description).toContain('shared packs and exact models');
        expect(result.description).toContain('short product names, equipment ratings and retained devices');
      }
      expect(tool.description).toContain('selection.sources');
      expect(tool.description).toContain('citation from ordered');
      expect(tool.description).toContain('timestamped turns');
      expect(tool.description).toContain('made-to-order pricing');
      expect(tool.description).toContain('cut lengths');
      expect(tool.description).toContain('routes[].accessDetail');
      expect(tool.description).toContain('hands-on phone training');
      expect(tool.description).toContain('camera alerts');
      expect(tool.description).toContain('streaming player from its holder');
      expect(tool.description).toContain('retained video inputs');
      expect(tool.description).toContain('split visits');
      expect(tool.description).toContain('optional and selected');
      expect(tool.description).toContain('report.timeChecks');
      expect(tool.description).toContain('report.laborMinutes');
      expect(tool.description).toContain('confirmed routes');
    }
  }
  const call = (body:object,token=manager) => request(app).post('/api/agent/tools/'+name)
    .set('Authorization','Bearer '+token).send(body);
  for (const token of [reader,pm]) await call(input,token).expect(403);
  for (const extra of [{ synthetic:false },{ customerId:'real' },{ confirmPaid:true },{ readings:['broken'] },
    {quoteId:'real'},{ priceCents:1 }, {readings:[JSON.stringify({...reading, prewire:[{
      endpoint:'data', room:'Loft', status:'new', locations:1, cablesPerLocation:2, path:'', access:'basement',
      cuts:false, transition:false, evidence:'Install two indoor access points in the Loft.', cites:[2], accessDetail:'open_joists',
    }]})]}]) await call({...input,...extra}).expect(400);

  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,category,sku,sku_norm,pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at)
    values('testap','protech','Araknis Indoor Access Point','Araknis','Networking','AN-520-AP-I','an520api','verified','araknis access point indoor',12345,47500,0.5,'2026','2026')`);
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
  expect(start.request.text.format.schema.required).toContain('laborEvidence');
  const baseline = (await call({...input,readings:[JSON.stringify(reading)]}).expect(200)).body.result;
  expect(baseline.report.selection).toMatchObject({
    model:'gpt-6.3-astra', passes:1, requirements:[{role:'ap', state:'include', quantity:2}],
  });
  expect(baseline.report.selection.requirements[0].cites).toEqual([2]);
  const plaud = { ...input, transcript: [
    'Speaker 7 00:00:01', 'This is an existing home.', 'Speaker 9 (00:00:21)',
    'Dealer margin is 30%.', 'Speaker 3 00:00:24', 'Install two indoor access points in the Loft.',
  ].join('\n') };
  const first = (await call(plaud).expect(200)).body.result;
  expect(JSON.parse(first.request.input)).toMatchObject({ transcript:prompt.transcript, speakerChanges:'1=S7 2=S3' });
  expect(first.request.input).not.toMatch(/margin|30%|S9\b/i);
  const timed = (await call({...plaud,readings:[JSON.stringify(reading)]}).expect(200)).body.result;
  expect(timed.report.selection.sources).toEqual(baseline.report.selection.sources);
  expect(timed.report.sourceCounts).toEqual(baseline.report.sourceCounts);
  expect(timed.report.totalCents).toBe(baseline.report.totalCents);
  const refs = baseline.report.selection.sources;
  expect(refs.items).toHaveLength(baseline.report.items.length);
  expect(refs.items[baseline.report.items.findIndex((p:{sku:string}) => p.sku === 'AN-520-AP-I')]).toBe(2);
  expect(refs.pendingProducts).toEqual([]);
  expect(JSON.stringify(baseline.report.selection)).not.toContain('Loft');
  expect(baseline.proposal.selection).toBeUndefined();
  expect(baseline.report.hours).toBe(3.55); // Two APs, one shared Wi-Fi setup and two provisional feeds.
  expect(baseline.report.laborMinutes).toEqual({installation:198,programming:15,hubs:15,programmingRateCents:15000});
  expect(baseline.proposal.lines[0].deviceLabor).toEqual({catalogVersion:2,installMinutes:30,programmingMinutes:0});
  const labor = { ...input, transcript:transcript+'\nSpeaker 1: We will allocate five crew hours total for the installation.' };
  const cite = {kind:'total', cite:3};
  for (const bad of [{...cite, hours:7},{...cite,cite:0},{...cite,kind:'rate'}])
    await call({...labor,readings:[JSON.stringify({...reading,laborEvidence:[bad]})]}).expect(400);
  const reviewed = (await call({...labor, readings:[JSON.stringify({...reading, laborEvidence:[cite]})]}).expect(200)).body.result;
  expect(reviewed.report.hours).toBe(baseline.report.hours);
  expect(reviewed.report.timeChecks).toEqual([{...cite, statedHours:5,comparedHours:baseline.report.hours,status:'review'}]);
  expect(reviewed.report.completeness.blockers).toContainEqual(expect.stringContaining('walkthrough mentions 5 h'));
  expect(JSON.stringify(reviewed.proposal)).not.toMatch(/timeChecks|walkthrough mentions|laborEvidence/);
  const numbered = { ...input, transcript:transcript+'\nInstaller: Two technicians together start to finish. Quote five crew hours total for this job.' };
  const current = {...reading, clientInstallations:[],laborEvidence:[{kind:'total',cite:4}]};
  const confirmed = (await call({...numbered,readings:[JSON.stringify(current)]}).expect(200)).body.result;
  expect(confirmed.report.hours).toBe(5);
  expect(confirmed.report.timeChecks).toEqual([{kind:'total',cite:4,comparedHours:5,statedHours:5,status:'matches',crewSize:2,personHours:10}]);
  expect(JSON.stringify(confirmed.proposal)).not.toMatch(/crewSize|personHours|timeChecks/);
  const cancellation = {...input, transcript:transcript+"\nClient: Skip the network cable in the Loft because of the price."};
  const held = (await call({...cancellation,readings:[JSON.stringify(reading)]}).expect(200)).body.result;
  expect(held.report.completeness.wiring.runs).toBe(0);
  expect(held.report.completeness.blockers).toContainEqual(expect.stringContaining('after a change of instructions'));
  expect(held.report.hours).toBe(1.25);
  const fictional = (await call({...input, readings:[JSON.stringify({...reading, laborEvidence:[cite,{...cite,cite:1}]})]}).expect(200)).body.result;
  expect(fictional.report.timeChecks).toBeUndefined();
  expect(fictional.report.hours).toBe(baseline.report.hours);
  const answer = { ...input, readings:[JSON.stringify(reading)] };
  const result = (await call(answer).expect(200)).body.result;
  expect(result).toMatchObject({status:'review', paidRunStarted:false, saved:false, passes:1,
    report:{ version:ESTIMATE_VERSION, rateCents:29500, customer:null, engineering:{status:'local'}, history:{eligible:0} }});
  expect(result.report.items).toContainEqual(expect.objectContaining({sku:'AN-520-AP-I', category:'Networking', quantity:2,room:'Loft',hours:1.25,programmingMinutes:15}));
  expect(result.report.crew).toMatchObject({ deviceHours: 1.25, reserveHours: 0 });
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

it('preserves row positions and leaves ambiguous or missing source references blank', () => {
  const speech = ['Use the old one.', 'Order a white panel.', 'Use the old one.', 'Get a quote on a rack.', 'Repair the screen.'];
  expect(selectionSources(speech,[{evidence:speech[0]}, {evidence:'white panel'}, {}, {evidence:'a'}, {evidence:'ceiling unit'}, {evidence:'pair'}, {evidence:'scree'}],
    [{evidence:speech[3]}, {evidence:'Use the old one.'}])).toEqual({items:[null,2,null,null,null,null,null], pendingProducts:[4,null]});
});

it('can recheck all 100 sales and 35 client installations without dropping the last catalog IDs', async () => {
  const ids = Array.from({length:135}, (_, i) => 'catalog-case-' + i);
  await db.execute(sql`insert into proposals.products
    (id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at)
    select 'catalog-case-'||n, 'protech', 'Demo speaker '||n, 'Demo', 'T-'||n, 't'||n,
      'verified','demo speaker',5000,10000,0.5,'2026','2026' from generate_series(0,134) n`);
  const selected = await catalog(db, ids, true, true);
  expect([...selected.keys()].sort()).toEqual([...ids].sort());
  await db.execute(sql`update proposals.products set pricing_status='needs_price' where id='catalog-case-129'`);
  expect((await catalog(db, ids, true, true)).has('catalog-case-129')).toBe(false);
});
