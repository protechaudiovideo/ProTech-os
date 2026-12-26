import { beforeEach, expect, it, describe } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { applyPricingRules, checkPricingRules } from '@shared/proposals/pricing-rules';
import { calculateQuote, validateQuoteContent } from '@shared/proposals/calc';
import { quoteLineSchema, quoteContentSchema, crewPlanSchema, type CrewPlan, type QuoteContent } from '@shared/proposals/schemas';
import { catalogLabor, wireTotal, stockEdit, summarizeCrew } from '@shared/proposals/crew-plan';
import { defaultQuoteContent, mergeContentPatch } from '../../server/proposals/services/quotes';
import { consultationQuotePatch } from '../../server/proposals/consultations/materialize';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const empty = {access:0,integration:0,returnVisit:0,instruction:0,reserve:0};
const plan = {...empty,access:0.25,integration:1.25,returnVisit:0.5,instruction:0.5,reserve:2.25};
const bulk = quoteLineSchema.parse({ id:'wire', name:'Cat6 riser cable 1000 ft', quantity:4, laborHours:4, priceCents:12000, costCents:6000 });
const devices = quoteLineSchema.parse({ id:'devices', name:'Wireless access point', quantity:6, laborHours:0.5, priceCents:18000, costCents:12500 });
const gateway = quoteLineSchema.parse({ id:'router',name:'Gateway', quantity:1,laborHours:1.5, laborRateCents:25000, priceCents:35000 });
const legacy: QuoteContent = { ...defaultQuoteContent('Whole-home audio'), lines:[bulk,devices,gateway],laborRateCents:29500,laborCostCents:9000,taxBps:600,laborTaxBps:0 };
const flat = { ...legacy,lines:[{...bulk, laborBasis: 'total' as const },devices,gateway] };
function revise(prior:QuoteContent, patch:Parameters<typeof mergeContentPatch>[1]) {
  return quoteContentSchema.parse(mergeContentPatch(prior,patch));
}

describe('crew time follows the work', () => {
  it('leaves old pricing alone until a stock change, carrying forward the original total only once', () => {
    expect(calculateQuote(legacy).hours).toBe(20.5);
    expect(wireTotal(bulk)).toBe(16);
    expect(revise(legacy,{lines:legacy.lines}).lines[0]).not.toHaveProperty('laborBasis');
    const up = revise(legacy,{ lines:[{id:'wire',quantity:6},{id:'devices'},{id:'router'}] });
    expect(up.lines[0]).toMatchObject({laborBasis:'total', laborHours:16, quantity:6});
    expect(up.lines[0]).toEqual(stockEdit({...bulk,quantity:6},bulk));
    for (const quantity of [1,4,6,1000,123.45]) {
      const q = revise(up,{lines:[{id:'wire',quantity},{id:'devices'},{id:'router'}]});
      expect(calculateQuote(q).hours).toBe(20.5);
      expect(wireTotal(q.lines[0])).toBe(16);
    }
    expect(calculateQuote(revise(up,{lines:[{id:'wire',laborHours:7.3}]})).hours).toBe(7.3);
    expect(calculateQuote(legacy).hours).toBe(20.5);
    expect(bulk).not.toHaveProperty('laborBasis');
  });
  it('keeps stock, tasks, and regular per-device work separate on new quotes and product replacements', () => {
    expect(catalogLabor(bulk,2.5)).toEqual({laborBasis:'total',laborHours:0});
    expect(catalogLabor(devices,.5)).toEqual({laborHours:.5});
    const draft = revise({...legacy,lines:[]},{lines:[{...bulk,quantity:6},devices]});
    expect(calculateQuote(draft).hours).toBe(7);
    const swapped = revise(draft,{lines:[{...devices,productId:'ap',id:'wire'}]});
    expect(swapped.lines[0].laborBasis).toBeUndefined();
    expect(calculateQuote(swapped).hours).toBe(3);
    const task=quoteLineSchema.parse({id:'pull',name:'Prewire routing, termination, labeling and testing',kind:'labor',quantity:6.1,priceCents:29500});
    const q={...draft,lines:[task,{...devices,quantity:8},{...gateway,optional:true,selected:false},{...bulk,laborHours:0}]};
    expect(summarizeCrew(q,calculateQuote(q))).toMatchObject({deviceHours:4,wiringHours:6.1,quotedHours:10.1,otherHours:0});
    expect(validateQuoteContent({...draft,lines:[{...devices,laborBasis:'total'}]}).issues).toHaveLength(1);
  });
  it('flags the same wiring allowance on both a stock line and active task without changing either', () => {
    const warning = (q:QuoteContent) => checkPricingRules(q, DEFAULT_BUSINESS_RULES, {today:'2026-01-01',expiresOn:'2026-03-01'})
      .filter(i=>i.key==='wiring_coverage');
    const pull = quoteLineSchema.parse({id:'pull',name:'Prewire routing, termination, labeling and testing',kind:'labor',quantity:2,priceCents:29500});
    expect(warning(flat)).toHaveLength(0);
    expect(warning({...flat,lines:[...flat.lines,pull]})).toMatchObject([{blocking:false}]);
    expect(warning({...flat,lines:[...flat.lines,{...pull,optional:true,selected:false}]})).toHaveLength(0);
    expect(warning({...flat,lines:[{...bulk,laborHours:0},pull]})).toHaveLength(0);
  });
  it('changes neither a cent nor a minute of priced work with a scheduling change', () => {
    const totals=calculateQuote(flat);
    for(const reserve of [0,.01,.5,9.25,160]){
      const q={...flat,crewPlan:{...empty,reserve}};
      expect(calculateQuote(q)).toEqual(totals);
      expect(summarizeCrew(q,totals)).toMatchObject({deviceHours:4.5,wiringHours:4,extraHours:0,quotedHours:8.5,scheduledHours:8.5+reserve});
    }
  });
  it('rolls additional crew time into rates, cost, discounts, rule lines and labor tax exactly once', () => {
    const base=calculateQuote(flat);
    const draft={...flat,crewPlan:plan};
    const priced=calculateQuote(draft);
    expect(priced.laborCents-base.laborCents).toBe(73750);
    expect(priced.costCents-base.costCents).toBe(22500);
    expect(priced.equipmentTaxCents).toEqual(base.equipmentTaxCents);
    expect(priced.hours).toBe(11);
    expect(summarizeCrew(draft,priced)).toMatchObject({extraHours:2.5,extraCents:73750,reserveHours:2.25,scheduledHours:13.25});
    const taxed=calculateQuote({...draft,discountBps:1000,laborTaxBps:500});
    expect(taxed.laborTaxCents).toEqual(Math.round(priced.laborCents*.9*.05));
    let id=0;
    const rules = (c: QuoteContent)=>applyPricingRules(c,DEFAULT_BUSINESS_RULES,{newId:()=>'generated'+(++id),crew:'with_alman',paymentTermsKey:'standard'}).content;
    const applied=rules(draft);
    const amount=calculateQuote(applied);
    expect(amount).toEqual(expect.objectContaining({hours:11,laborCents:priced.laborCents}));
    expect(applied.lines.find(l=>l.ruleKey==='pm')?.priceCents).toBe(Math.round((base.equipmentCents+priced.laborCents)*0.04));
    expect(applied.lines.find(l=>l.ruleKey==='mobilization')?.priceCents).toBe(Math.round(priced.laborCents*.13));
    expect(calculateQuote(rules(applied)).totalCents).toBe(amount.totalCents);
    expect(revise(applied,{title:'Revised'}).crewPlan).toEqual(plan);
  });
  it('includes a calendar allowance on a fresh estimate without replacing negotiated work on revision', () => {
    const draft = {title:'Audio',summary:'',scope:'',rooms:[],openQuestions:[],assumptions:[],finished:true,lines:[],labor:[],schedulingReserveHours:0.75};
    expect(consultationQuotePatch(draft).crewPlan).toMatchObject({...empty,reserve:.75});
    expect(consultationQuotePatch(draft,flat)).not.toHaveProperty('crewPlan');
  });
  it.each([-1,.001,161,'6',null,NaN,Infinity])('rejects invalid hour input %p', value => {
    expect(crewPlanSchema.safeParse({...plan,reserve:value}).success).toBe(false);
    expect(crewPlanSchema.safeParse({...plan,integration:value}).success).toBe(false);
  });
  it('requires explicit hour fields and prohibits a private unvalidated note',()=>{
    expect(crewPlanSchema.safeParse({reserve:1}).success).toBe(false);
    expect(crewPlanSchema.safeParse({...plan,notes:'text'}).success).toBe(false);
  });
});

describe('private crew planning on the actual editor and agent paths',()=>{
  beforeEach(async()=>{await resetDb();setProposalsContext(undefined);});
  it('uses existing permissions, quote locks, revision protection and private server-only previews', async()=>{
    const owner = await createUser({ email: 'pm-crew@example.test', role:'admin' });
    const session=await loggedIn(owner.email);
    const mint=async(scopes:string[])=>'Bearer '+(await session.post('/api/admin/tokens').send({name:'Crew planning',userId:owner.id,scopes})).body.token;
    const reader=await mint(['proposals:read']), editor=await mint(['proposals:write']);
    const workspace=async()=>(await session.get('/api/proposals/workspace').expect(200)).body;
    const run=async(command:object)=>(await session.post('/api/proposals/workspace').send({command,revision:(await workspace()).revision}).expect(200)).body.selectedId;
    const clientId=await run({type:'client.save',client:{name:'Example House'}});
    const opportunityId=await run({type:'opportunity.create',clientId,name:'Network'});
    const quoteId=await run({type:'quote.create',opportunityId});
    await run({type:'quote.save',quoteId,patch:{lines:flat.lines,laborRateCents:29500,laborCostCents:9000,taxBps:600,laborTaxBps:0}});
    const url='/api/agent/tools/proposals_labor_plan';
    const api=(token:string,route=url)=>request(app).post(route).set('Authorization',token);
    const peek=async(previewPlan?:CrewPlan)=>(await api(reader).send({quoteId,previewPlan}).expect(200)).body.result;
    await request(app).post(url).send({quoteId}).expect(401);
    await api(reader).send({quoteId:'missing'}).expect(404);
    await api(reader).send({quoteId,previewPlan:{...plan,access:92.005}}).expect(400);
    await api(reader).send({quoteId,crewPlan:plan}).expect(400);
    const before=await workspace();
    const check=await peek(plan);
    expect(check.saved).toMatchObject({quotedHours:8.5,extraHours:0});
    expect(check.preview).toMatchObject({quotedHours:11,scheduledHours:13.25,changeCents:73750});
    expect(check.wiring).toMatchObject([{basis:'total',hours:4,quantity:4}]);
    expect(JSON.stringify(check)).not.toMatch(/costCents|hourlyRate|worker/i);
    expect((await workspace()).revision).toBe(before.revision);
    await run({type:'quote.save',quoteId,patch:{crewPlan:plan}});
    expect((await peek()).saved.laborCents).toBe(check.preview.laborCents);
    const edit='/api/agent/tools/proposals_edit_proposal';
    const data={quoteId,requestId:'reserve-only-check',revision:(await workspace()).revision,schedulingReserveHours:3.75};
    await api(reader,edit).send(data).expect(403);
    await api(editor,edit).send({...data,crewPlan:empty}).expect(400);
    await api(editor,edit).send(data).expect(200);
    await api(editor,edit).send(data).expect(200);
    await api(editor,edit).send({...data,requestId:'reject-stale-reserve',schedulingReserveHours:8}).expect(409);
    expect((await peek()).saved).toMatchObject({scheduledHours:14.75,quotedHours:11,extraHours:2.5,totalCents:check.preview.totalCents});
    const view=(await session.get('/api/proposals/proposals?quoteId='+quoteId).expect(200)).body.current;
    expect(JSON.stringify(view.document)).not.toMatch(/crewPlan|reserveHours|instruction|returnVisit|schedulingReserveHours/i);
    expect(view.document.totals.laborCents).toBe(check.preview.laborCents);
    await session.post('/api/proposals/proposals').send({quoteId,expectedFingerprint:view.fingerprint,action:'present'}).expect(201);
    await api(reader).send({quoteId,previewPlan:empty}).expect(409);
    await api(editor,edit).send({...data,revision:(await workspace()).revision,requestId:'reject-new-reserve'}).expect(409);
    expect((await peek()).saved.scheduledHours).toBe(14.75);
    expect((await db.execute(sql`select count(*)::int as n from proposals.quotes`)).rows[0].n).toEqual(1);
  });
});
