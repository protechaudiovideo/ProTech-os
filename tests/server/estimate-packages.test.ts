import { expect, it, vi } from 'vitest';
import { calculateQuote } from '@shared/proposals/calc';
import { applyPricingRules, NEW_PROPOSAL_CREW } from '@shared/proposals/pricing-rules';
import { consultationQuotePatch } from '../../server/proposals/consultations/materialize';
import { defaultQuoteContent } from '../../server/proposals/services/quotes';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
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
  const result = await estimateAI({
    db: {execute: async()=>({rows:[consoleItem,rack]})} as unknown as Db, blind:true,
    rulesText:'',apiKey:'',signal:AbortSignal.timeout(5000),transcript:[...lines,...decisions].join('\n'),
    standards:{text:'',skus:[],topics:[],hold:false},
    onUsage: async () => { throw Error('No paid tests'); },
    rehearsal:body=>{
      const schema = JSON.parse(body).text.format.schema;
      expect(Object.keys(schema.properties)[0]).toBe('options');
      return {title:'Music',summary:'Music.',scope:'Music in the den and loft.',assumptions:[],questions:[],
        items:[order('Den',1),order('Loft',2)],requirements:[need],searches:[],prewire:[],clientInstallations:[],
        options:[], ...extra};
    },
  });
  return { ...result, sales:result.plan.lines.map(l=>[l.sku,l.room,l.quantity]) };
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
