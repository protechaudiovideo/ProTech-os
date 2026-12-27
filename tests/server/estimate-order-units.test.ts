import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const speakers = {
  id:'s', sku:'FL82', model:'FL82', name:'Fable 8" Floor Speakers (Oak, Pair)', category:'Speakers',
  manufacturer:'Fable', unit:'Each', priceCents:30000, costCents:16000, taxable:true, labor:1,
  pricingStatus:'verified', active:true, discontinued:false, supplier:'maker', image:'',
};
const fasteners = { ...speakers, name:'Fable 3" Anchor Screws (10-Pack)', category:'Hardware', sku:'FX30', model:'FX30' };
const lead = { ...speakers, name:'Fable optical cable (5 m)', category:'Cables', sku:'FO5', model:'FO5' };
const light = { ...speakers, name:'Fable smart keypad', category:'Lighting', sku:'FK12', model:'FK12' };
async function read(stock: typeof speakers, quantity:number, order:string, citations=[order]) {
  const transcript = order;
  const draft = {
    title:'Music room', summary:'Music room installation.', scope:'Install requested equipment.', questions:[], assumptions:[],
    items:[{productId:stock.id, room:'Lobby',system:'Audio',basis:'requested',citations,quantity,reason:''}],
  };
  const execute = vi.fn().mockResolvedValue({rows:[stock]});
  const fetch = vi.fn(async () => Response.json({
    status:'completed', output:[{type:'message', content:[{type:'output_text',text:JSON.stringify(draft)}]}],
    usage: {input_tokens:14,output_tokens:5},
  }));
  const result = await estimateAI({
    db:{execute} as unknown as Db, transcript, apiKey:'fake', signal:AbortSignal.timeout(5000),
    fetch, rulesText:'', onUsage:async()=>{},
  });
  expect(fetch).toHaveBeenCalledOnce();
  return result;
}

it.each([
  ['Please supply six Fable FL82 floor speakers.',6,3],
  ['Actually make that six FL82 floor speakers.',6,3],
  ['Order six of those larger Fable FL82s.',6,3],
  ['We need eight speakers and two new soundbars.',8,4],
  ['Order four whole Fable studio desks and six Fable FL82s.',4,0],
  ['Use four to six Fable FL82 speakers.',6,0],
  ['Add six Fable FL82s per room.',6,0],
  ['Get four pairs of Fable FL82s.',4,4],
  ['Order one new oak pair of Fable FL82 speakers.',1,1],
  ['Order two black pairs of Fable FL82 speakers.',2,2],
  ['Please supply six Fable FL82 floor speakers.',3,3],
  ['Supply four Fable FL82s for the lobby.',4,2],
  ['Specify eight Fable floor speakers for the lobby.',4,4],
  ['Get two pairs of new Fable floor speakers.',2,2],
  ['Get two pairs of new Fable floor speakers.',4,2],
  ['Install a pair of Fable FL82 speakers.',2,1],
  ['Supply four new Fable FL82 floor speakers.',3,0],
  ['Supply three Fable FL82 floor speakers.',3,0],
  ['Supply three Fable FL82 floor speakers.',2,0],
  ['Supply six Fable FL82 floor speakers as an option.',6,0],
  ['Client-supplied six Fable FL82 floor speakers.',6,0],
  ['Do not supply six Fable FL82 floor speakers.',6,0],
  ['Supply six or eight Fable FL82 floor speakers.',6,0],
] as const)('counts a retail pair once, input %j model %d',async(sentence,quantity,target)=>{
  const {plan,evidence} = await read(speakers,quantity,sentence);
  expect(plan.lines.map(l=>l.quantity)).toEqual(target ? [target] : []);
  if (target) {
    expect(evidence[0].quote).toBe(sentence);
    expect(plan.lines[0]).toMatchObject({priceCents:speakers.priceCents, laborHoursPerUnit:speakers.labor});
  }
});

it('uses the sale quantity for individually priced speakers',async()=>{
  const {plan}=await read({...speakers,name:'Fable 8" Floor Speaker (Oak)'},4,'Supply four new Fable FL82 floor speakers.');
  expect(plan.lines[0].quantity).toBe(4);
});

it.each([
  ['Include two new mounting plates and fourteen of the Fable 3-inch anchor screws.',14,2],
  ['Order 11 Fable anchor screws.',11,2],
  ['Order 11 Fable anchor screws.',2,2],
  ['Order 20 Fable FX30 anchor screws.',2,2],
  ['Add two brackets and seven Fable three-inch anchor screws.',7,1],
  ['Make it two 10-packs of Fable anchor screws.',2,2],
  ['Add six Fable three-inch anchor screws.',3,0],
  ['Add Fable three-inch anchor screws.',3,0],
  ['Order two 8-packs of Fable anchor screws.',2,0],
] as const)('uses whole hardware packs in %j, model %d',async(sentence,quantity,target)=>{
  const {plan}=await read(fasteners,quantity,sentence);
  expect(plan.lines.map(l=>l.quantity)).toEqual(target ? [target] : []);
});

it('does not convert inconsistent physical counts',async()=>{
  const rows=['Add four Fable FL82 floor speakers.', 'Add ten Fable FL82 floor speakers.'];
  const {plan}=await read(speakers,4,rows.join(' '),rows);
  expect(plan.lines).toEqual([]);
});

it.each([
  ['Add a Fable five-meter cable.',5,0],
  ['Add five Fable five-meter cables.',5,5],
  ['Please provide the Fable five foot cable.',5,0],
  ['Please add two Fable 5 m cables.',5,0],
  ['Please add two Fable 5 m cables.',2,2],
  ['Add the Fable optical cables in the lobby, all five.',5,5],
] as const)('separates units from dimensions in %j, model %d',async(sentence,quantity,target)=>{
  const {plan}=await read(lead,quantity,sentence);
  expect(plan.lines.map(l=>l.quantity)).toEqual(target ? [target] : []);
});

it.each([
  ['These buttons do not work so order a Fable smart keypad.',1],
  ["The lamps don't dim, so supply a Fable smart keypad.",1],
  ['The switches do not fit, so do not order a Fable smart keypad.',0],
  ['Do not order a Fable smart keypad.',0],
  ['The batteries do not work so order a Fable smart keypad as an option.',0],
  ['The buttons do not work so order a Fable smart keypad?',0],
  ['The Fable smart keypads do not work so order a new science textbook.',0],
] as const)('requires an independent affirmative purchase in %j',async(sentence,target)=>{
  const {plan}=await read(light,1,sentence);
  expect(plan.lines).toHaveLength(target);
});
