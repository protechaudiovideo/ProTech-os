import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const panel = {
  id:'p', manufacturer:'Solace', model:'X9', sku:'SLX9', name:'Solace 65" X9 OLED TV',
  priceCents:169900, costCents:100000, labor:1, category:'TVs', unit:'ea', image:'', supplier:'', taxable:true,
  active:true, discontinued:false, pricingStatus:'verified', description:'',
};
const prior = 'In the family room, we have an older television.';
const change = 'We should replace it.';
const decision = 'One sixty-five inch Solace TV for the family room.';
const reuse = 'Reuse the wall bracket.';
const agreed = [prior,change,decision,reuse];
async function estimate(words = agreed, cites = [1,2,3,4]) {
  const db = {execute: async () => ({rows:[panel]})} as unknown as Db;
  const item = {productId:panel.id,room:'Family Room',quantity:1,system:'Video',basis:'requested',
    citations:cites.map(n=>'['+n+']'),reason:''};
  const draft = {title:'Display',summary:'Television.',scope:'Wall mount.',items:[item],assumptions:[],questions:[],requirements:[],clientInstallations:[],prewire:[],options:[],searches:[]};
  return estimateAI({
    db, blind:true, rulesText:'', apiKey:'', transcript:words.join('\n'), signal: AbortSignal.timeout(5000),
    standards:{text:'',topics:[],skus:[],hold:false}, rehearsal:() => draft,
    onUsage: async () => { throw Error('Only a local reading is permitted'); },
  });
}

it('keeps earlier inventory and a retained bracket separate from a confirmed replacement', async () => {
  for(const cites of [[1,2,3,4],[3,4,2,1]]) {
    const {plan,evidence} = await estimate(agreed,cites);
    expect(plan.lines.map(l=>[l.sku,l.room,l.quantity,l.priceCents])).toEqual([['SLX9','Family Room',1,169900]]);
    expect(evidence[0].quote).toBe(decision);
  }
});

it('accepts short maker and size orders in either order, including a separate inventory location',async () => {
  for(const order of ['A Solace 65-inch for the family room.', 'Please order one new Solace 65 inch TV in the family room.']) {
    const visit=['I own a broken display in the old lounge.','Replace that.',order,'Keep the bracket that is already there.'];
    expect((await estimate(visit)).plan.lines,order).toHaveLength(1);
  }
});

it.each([
  [0,'I have a new TV.'], [0,'I own an old Solace X9 TV.'], [0,'We have a TV and want to keep it.'],
  [1,'Keep it.'], [1,'Should we replace it?'], [1,'Replace it if we can.'], [1,'Swap the wall bracket.'],
  [2,'A 65 Solace in the family room.'], [2,'Two 65-inch Solace TVs in the family room.'],
  [2,'A 65-inch Solace in the family room?'],[2,'A 55-inch Solace TV for the family room.'],
  [2,'One 65-inch Solace Y5 for the family room.'], [2,'One 65-inch Prism TV for the family room.'],
  [2,'A 65-inch Solace TV for the loft.'],[2,'One 65-inch Solace TV for the family room or the loft.'],
  [2,'One 65-inch Solace TV for the family room if it fits.'], [2,'An example is a 65-inch Solace TV in the family room.'],
  [3,'Keep the TV and bracket.'],[3,'Keep the stand but leave the TV out.'],[3,'It already has a mount.'],
])('keeps ambiguous ownership, choices, quantities and locations for review (%s, %s)',async(i,word)=>{
  const speech=agreed.slice();
  speech[i]=word;
  expect((await estimate(speech)).plan.lines).toEqual([]);
});

it.each(['The homeowner will supply the TV.','Do not buy that one.','Only if the price works.', 'Skip that television.',
  "Actually, I'll buy the Solace.",'Cancel that.'])('preserves a later change · %s',async(reply)=>{
  expect((await estimate([...agreed,reply])).plan.lines).toEqual([]);
});

it('keeps a product discussion on hold when evidence is missing, duplicated or interrupted',async()=>{
  expect((await estimate(agreed,[1,3,4])).plan.lines).toEqual([]);
  expect((await estimate([prior,'The fan is loud.',change,decision,reuse],[1,3,4,5])).plan.lines).toEqual([]);
  expect((await estimate([...agreed,decision])).plan.lines).toEqual([]);
  expect((await estimate([prior,change,'Here are things we already own.',decision,reuse],[1,2,4,5])).plan.lines).toEqual([]);
});

it('keeps an explicit new purchase independent of the mount decision',async()=>{
  const words=[prior,'Please supply a new 65-inch Solace TV for the Family Room.'];
  for(const other of [[],['Keep the TV bracket.'],['Retain that stand in place.']]) {
    const result=await estimate([...words,...other],[1,2]);
    expect(result.plan.lines.map(l=>l.sku)).toEqual(['SLX9']);
  }
  expect((await estimate([prior,"I'll supply it.",words[1]],[1,3])).plan.lines).toEqual([]);
});

it.each(["I'll supply that replacement myself.", "The TV will be provided by the builder.",
  "We already bought the new TV.", "Do not replace the TV.", "Cancel the family room."])(
  'keeps uncited changes about the replacement in scope · %s',async changeOfMind=>{
    const words=[prior,change,changeOfMind,'The paint is dry.',decision,reuse];
    expect((await estimate(words,[1,2,5,6])).plan.lines).toEqual([]);
  });
