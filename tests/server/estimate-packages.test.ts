import { expect, it, vi } from 'vitest';
import { calculateQuote } from '@shared/proposals/calc';
import { applyPricingRules, NEW_PROPOSAL_CREW } from '@shared/proposals/pricing-rules';
import { consultationQuotePatch } from '../../server/proposals/consultations/materialize';
import { defaultQuoteContent } from '../../server/proposals/services/quotes';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { excerpts } from '../../server/proposals/consultations/openai-draft';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const consoleItem = {
  id:'player', manufacturer:'Pearl', sku:'R-575', model:'R-575', name:'Pearl R-575 player',
  priceCents:90000, costCents:61000, labor:1, category:'Music', unit:'ea', image:'', supplier:'', taxable:true,
  active:true, discontinued:false, pricingStatus:'verified', description:'',
};
const rack = {...consoleItem,id:'rack',manufacturer:'Wirepath',sku:'0E-WMR8RMS',model:'WMR8RMS',name:'Wall rack',category:'Hardware'};
const direct = 'Include one Pearl R-575 player in the den.';
const member = 'For the guest suite package, include one Pearl R-575 player in the loft.';
const support = 'For the guest suite package, install one rack in the loft.';
const order = (room:string,cite:number) => ({
  productId:consoleItem.id, quantity:1, room, system:'Music', basis:'requested', citations:['['+cite+']'], reason:''
});
const need = {role:'rack', quantity:1, room:'Loft', state:'include', model:'', cites:[3], anchor:'one rack'};

async function quote(decisions:string[], extra = {}, lines = [direct,member,support]) {
  let submitted: string[] = [];
  const result = await estimateAI({
    db: {execute: async()=>({rows:[consoleItem,rack]})} as unknown as Db, blind:true,
    rulesText:'',apiKey:'',signal:AbortSignal.timeout(5000),transcript:[...lines,...decisions].join('\n'),
    standards:{text:'',skus:[],topics:[],hold:false},
    onUsage: async () => { throw Error('No paid tests'); },
    rehearsal:body=>{
      submitted = JSON.parse(JSON.parse(body).input).transcript;
      const schema = JSON.parse(body).text.format.schema;
      expect(Object.keys(schema.properties)[0]).toBe('options');
      return {title:'Music',summary:'Music.',scope:'Music in the den and loft.',assumptions:[],questions:[],
        items:[order('Den',1),order('Loft',2)],requirements:[need],searches:[],prewire:[],clientInstallations:[],
        options:[], ...extra};
    },
  });
  return { ...result, submitted, sales:result.plan.lines.map(l=>[l.sku,l.room,l.quantity]) };
}

const separate = 'Give me a separate quote for the guest suite package.';
it('keeps standard and directly ordered equipment together in the named option and out of the base', async()=>{
  const result = await quote([separate]);
  expect(result.sales).toEqual([['R-575','Den',1]]);
  expect(result.options).toContain('1 × Pearl R-575 player · Loft');
  expect(result.options).toContain('Loft · rack');
  expect(result.plan.scope).not.toContain('loft');
  expect(result.evidence.map(e=>e.quote)).toEqual([direct]);
  // Recalculate using the same taxes, fees and catalog labor as an independent base quote.
  const base = await quote([], {items:[order('Den',1)],requirements:[]}, [direct]);
  function price(plan:typeof base.plan) {
    let id = 0;
    const raw = {...defaultQuoteContent(plan.title), ...consultationQuotePatch({...plan,estimateTaxBps:600})};
    const {content} = applyPricingRules(raw,DEFAULT_BUSINESS_RULES,{
      crew:NEW_PROPOSAL_CREW,paymentTermsKey:'standard',newId:p=>p+'_'+ ++id,
    });
    const {totalCents,equipmentCents,attachedLaborCents,adjustmentCents,taxCents}=calculateQuote(content);
    return {totalCents,equipmentCents,attachedLaborCents,adjustmentCents,taxCents};
  }
  expect(price(base.plan).attachedLaborCents).toBeGreaterThan(0);
  expect(price(result.plan)).toEqual(price(base.plan));
});

it('keeps an independently bought system when the model alleges an option without a customer decision',async()=>{
  const result = await quote([],{options:[separate]});
  expect(result.sales).toContainEqual(['R-575','Loft',1]);
  expect(result.sales).toContainEqual(['0E-WMR8RMS','Loft',1]);
});

it.each([
  'Quote the guest suite package separately.',
  'The guest suite package should be a separate estimate.',
  'Keep the guest suite package on a separate proposal.',
  'Please offer the guest suite package as an option.',
  'The guest suite package is optional.',
])('follows an explicit package decision in either order · %s', async decision=>{
  const before = [direct, decision, member, support];
  const a = await quote([], {items:[order('Den',1),order('Loft',3)],requirements:[{...need,cites:[4]}]}, before);
  const b = await quote([decision]);
  expect(a.sales).toEqual([['R-575','Den',1]]);
  expect(b.sales).toEqual(a.sales);
});

it.each([
  'Could we quote the guest suite package separately?',
  'If it takes longer, quote the guest suite package separately.',
  'Quote the suite package separately.',
  'Quote the guest suite monitoring package separately.',
  'Quote the guest suite package and the future bath separately.',
  'The guest suite package is optional in the brochure.',
  'Quote the guest suite package by device and show labor separately.',
  'Quote the guest suite package separately from its wiring.',
  'Give me a separate estimate for a guest suite equipment upgrade only.',
])('keeps unrelated, ambiguous or conditional language from canceling purchases · %s',async decision=>{
  expect((await quote([decision])).sales).toEqual((await quote([])).sales);
});

it('a customer can change their mind, while a list or an installer remark cannot reverse an optional purchase', async()=>{
  const add = 'Add the guest suite package to the main quote.';
  const active = await quote([separate,'Customer: '+add]);
  expect(active.sales).toEqual((await quote([])).sales);
  expect((await quote([separate,'Installer: '+add])).sales).toEqual([['R-575','Den',1]]);
  expect((await quote([separate,'Installer: We will need one player and a rack in the loft.'])).sales)
    .toEqual([['R-575','Den',1]]);
});

it('separates a direct quote without suppressing the same model purchased for a different room',async()=>{
  const result = await quote([], {requirements:[]},[
    direct, 'On a separate proposal, include one Pearl R-575 player in the loft.',
  ]);
  expect(result.sales).toEqual([['R-575','Den',1]]);
  expect(result.options).toContain('1 × Pearl R-575 player · Loft');
});

it('applies the same separate quote to the dedicated route, on-site setup and new product search',async()=>{
  const wiring='For the guest suite package, pull one Cat6 cable to the loft player.';
  const base='Pull two Cat6 cables for the den.';
  const has = 'For the guest suite package, install my own player in the library.';
  const newPart='For the guest suite package, buy one Pearl AB-901 source in the loft.';
  const route={room:'Loft',endpoint:'data',status:'new',locations:1,cablesPerLocation:1,path:'',access:'unknown',
    transition:false,cuts:false,evidence:wiring,cites:[4]};
  const result=await quote([wiring,base,has,newPart,separate], {
    searches:[{query:'Pearl AB-901 source',room:'Loft',quantity:1,evidence:'[7]'}],
    clientInstallations:[{productId:consoleItem.id,quantity:1,room:'Library',cites:[6]}],
    prewire:[route,{...route,room:'Den',locations:2,evidence:base,cites:[5]}],
    laborEvidence:[{cite:4,kind:'wiring'},{cite:5,kind:'wiring'}],
  });
  expect(result.options).toEqual(expect.arrayContaining(['Pearl AB-901 source','Installation · Library','Wiring · Loft']));
  expect(result.plan.prewire?.map(r=>r.room)).toEqual(['Den']);
  expect(result.laborEvidence).toEqual([{cite:5,kind:'wiring'}]);
  expect(result.searches).toEqual([]);
  expect(result.plan.pendingProducts).toBeUndefined();
});

it('keeps the same package decision when membership and the instruction are cited together',async()=>{
  const result = await quote([separate],{
    items:[order('Den',1),{...order('Loft',2),citations:['[4]','[2]']}],
    requirements:[{...need,cites:[4,3]}],
  });
  expect(result.sales).toEqual([['R-575','Den',1]]);
  expect(result.options).toEqual(expect.arrayContaining(['1 × Pearl R-575 player · Loft','Loft · rack']));
});

it('a different anonymous voice cannot turn another speaker’s choice into an order',async()=>{
  const add = 'Add the guest suite package to the base proposal.';
  const second = await quote(['Speaker 2: '+separate,'Speaker 1: '+add]);
  const same = await quote(['Speaker 2: '+separate,'Speaker 2: '+add]);
  expect(second.sales).toEqual([['R-575','Den',1]]);
  expect(same.sales).toEqual((await quote([])).sales);
});

it('preserves a player and rack ordered independently for the same room and quantity',async()=>{
  const result = await quote([separate,'Include one Pearl R-575 player in the loft.', 'Install one rack in the loft.'],{
    items:[order('Den',1),order('Loft',2),order('Loft',5)],
    requirements:[need,{...need,cites:[6]}],
  });
  expect(result.sales).toEqual([['R-575','Den',1],['R-575','Loft',1],['0E-WMR8RMS','Loft',1]]);
});

it('a choice about a similarly named package cannot affect this one',async()=>{
  const dark = 'For the guest suite audio package, include one Pearl R-575 player in the loft.';
  const lines = [direct,dark,support];
  const result = await quote([separate],{},lines);
  expect(result.sales).toEqual([['R-575','Den',1], ['R-575','Loft',1]]);
});

it.each([
  'Put the guest suite package in a separate proposal.',
  'Show the guest suite package as a separate quote.',
  'Quote the guest suite package as an alternative.',
  'Please price the guest suite package separately.',
  'Customer: Price the guest suite package as an option.',
  'Speaker 2: Price the guest suite package as a separate option.',
])('keeps a separate package off the base even if the model selects every line · %s', async decision => {
  const result = await quote([decision]);
  expect(result.sales).toEqual([['R-575','Den',1]]);
  expect(result.options).toEqual(expect.arrayContaining(['1 × Pearl R-575 player · Loft','Loft · rack']));
});

it('separates an option-only order with a safe quote request in the active verb', async () => {
  const lines = ['Price one Pearl R-575 player in the loft as an option.'];
  const result = await quote([], {requirements:[], items:[order('Loft',1)]}, lines);
  expect(result.sales).toEqual([]);
  expect(result.options).toContain('1 × Pearl R-575 player · Loft');
});

it('retains the decision, but keeps private details and amounts out of the numbered reading', async () => {
  const request = 'Please price the guest suite package separately.';
  const hidden = [
    'Price the rack as an option at $900.', 'Price this under 900 separately.',
    'Price the player nine hundred as an option.', 'Price this for six grand as an option.', 'Price the rack six grand separately.',
    'Price 500 separately.', 'Price the rack -900 separately.', 'Price the player 800 as an alternative.',
    'Price the installer rate as an option.', 'Price the service fee separately.', 'Price the account password as an option.',
    'Price the other equipment at cost separately.', 'Private: price the remaining items separately.',
    'Price the rack with 25% markup as an option.', 'Price the rack with the discount separately.',
    'Price the rack at 999.95 separately.', 'Price to a@example.com as an option.',
    'Price the service call 2125557900 separately.', 'Price abc-212-555-7900 as an option.',
    'Internal markup was discussed.', 'The price of the new rack is private.',
  ];
  const result = await quote([...hidden,request]);
  expect(result.submitted).toEqual([direct,member,support,request].map((s,i) => '['+(i+1)+'] '+s));
  expect(result.sales).toEqual([['R-575','Den',1]]);
  expect(excerpts(request)).toEqual([]); // Legacy drafting, lookups, rules and recorder notes remain unchanged.
});

it('keeps the main job and honors a later explicit customer choice',async () => {
  const request='Customer: Price the guest suite package as an option.';
  const base=(await quote([])).sales;
  expect((await quote([request,'Installer: Add the guest suite package to the main quote.'])).sales)
    .toEqual([['R-575','Den',1]]);
  expect((await quote([request,'Customer: Add the guest suite package to the main quote.'])).sales).toEqual(base);
  expect((await quote(['Price the guest suite support package as an option.'])).sales).toEqual(base);
  expect((await quote(['Price the guest suite package.'])).sales).toEqual(base);
});

it('connects the exact named package at either end of a single instruction', async () => {
  const lines=[direct,'Include one Pearl R-575 player in the loft for the guest suite package.',
    'Guest suite package: install one rack in the loft.'];
  const result = await quote([separate], {}, lines);
  expect(result.sales).toEqual([['R-575','Den',1]]);
  expect(result.options).toEqual(expect.arrayContaining(['1 × Pearl R-575 player · Loft','Loft · rack']));
});

it('does not pull the main order into a later package clause', async () => {
  const mixed='Include one Pearl R-575 player in the loft and a cable for the guest suite package.';
  const result=await quote([separate], {requirements:[]}, [direct,mixed]);
  expect(result.sales).toEqual([['R-575','Den',1],['R-575','Loft',1]]);
});

it.each(['This is the loft.', 'The loft needs power.', 'We like music.', 'Include a lighting plan in the loft.'])
('does not move an optional sale into the base via additional context · %s', async context => {
  const result = await quote([context,separate],{
    items:[order('Den',1),{...order('Loft',2),citations:['[4]','[2]']}],
    requirements:[{...need,cites:[3,4]}],
  });
  expect(result.sales).toEqual([['R-575','Den',1]]);
  expect(result.options).toEqual(expect.arrayContaining(['1 × Pearl R-575 player · Loft','Loft · rack']));
});

it('retains independent base orders in the same room using just their own proof', async () => {
  const main=['Include one Pearl R-575 player in the loft.', 'Install one rack in the loft.'];
  const result=await quote([separate,...main],{
    items:[order('Den',1),{...order('Loft',2),citations:['[2]','[5]']}],
    requirements:[{...need,cites:[3,6]}],
  });
  expect(result.sales).toEqual([['R-575','Den',1],['R-575','Loft',1],['0E-WMR8RMS','Loft',1]]);
  for (const e of result.evidence) expect([direct,...main]).toContain(e.quote);
});

it('keeps independent purchases in different rooms apart from a separate service plan',async()=>{
  const base = [direct,'Include one Pearl R-575 player in the loft.','Install one rack in the loft.'];
  const result=await quote(['Price the monitoring plan separately.'],{
    items:[{...order('Den',1),citations:['[4]','[1]']},{...order('Loft',2),citations:['[4]','[2]']}],
    requirements:[{...need,cites:[3,4]}],
  },base);
  expect(result.sales).toEqual([['R-575','Den',1],['R-575','Loft',1],['0E-WMR8RMS','Loft',1]]);
});

it('keeps context from assigning optional cable and setup to an unrelated main run',async()=>{
  const extra='For the guest suite package, pull one Cat6 cable to the loft player.';
  const main='Pull two Cat6 cables for the den.';
  const own='For the guest suite package, install my own player in the library.';
  const route={room:'Loft',endpoint:'data',status:'new',locations:1,cablesPerLocation:1,path:'',access:'unknown',
    transition:false,cuts:false,evidence:extra,cites:[4,5]};
  const result=await quote([extra,main,own,separate],{
    clientInstallations:[{productId:consoleItem.id,quantity:1,room:'Library',cites:[6,5]}],
    prewire:[route,{...route,room:'Den',locations:2,evidence:main,cites:[4,5]}],
  });
  expect(result.plan.prewire?.map(r=>r.room)).toEqual(['Den']);
  expect(result.options).toEqual(expect.arrayContaining(['Installation · Library','Wiring · Loft']));
});

it.each(['Order screws for one rack in the loft.', 'Quote one rack shelf in the loft.',
  'Did you order one rack in the loft?', 'They will install one rack in the loft.'])
('does not use a reference to an accessory or a question to approve the original package · %s', async context => {
  const result=await quote([context,separate],{items:[order('Den',1)],requirements:[{...need,cites:[3,4]}]});
  expect(result.sales).toEqual([['R-575','Den',1]]);
});

it('does not let optional work in another room authorize or suppress any part of an independent count',async()=>{
  const result=await quote([separate],{
    items:[{...order('Den',1),quantity:2,citations:['[2]','[1]']},order('Loft',2)],
  },['Include two Pearl R-575 players in the den.',member,support]);
  expect(result.sales).toEqual([['R-575','Den',2]]);
});

it.each(['Order the Pearl R-575 player for the den.', 'For the den, order Pearl R-575 player.'])
('keeps one independently ordered catalog unit without an explicit numeral · %s', async request => {
  const result=await quote([separate],{
    items:[{...order('Den',1),citations:['[1]','[2]']},order('Loft',2)],
  },[request,member,support]);
  expect(result.sales).toEqual([['R-575','Den',1]]);
});
