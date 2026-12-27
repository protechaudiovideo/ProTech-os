import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const tv = { id:'tv', name:'Vista 55 inch X200 OLED TV', model:'X200', sku:'TV-X200-55', manufacturer:'Vista',
  category:'TVs', priceCents:77000, costCents:26000, taxable:true, labor:0.75, image:'', unit:'ea',
  supplier:'Vendor', pricingStatus:'verified', active:true, discontinued:false, description:'' };
const item = { productId:'tv', quantity:1, room:'Study', system:'Video', basis:'requested', citations:['[3]'], reason:'' };
const speakerOrder = 'Please add a subwoofer downstairs.';
const speech = ['Keep our router.', 'Here is the equipment recap.', 'Order one Vista 55 inch X200 OLED TV for the study.', speakerOrder];
const existing = { role:'router', state:'existing', room:'Office', model:'', cites:[1], anchor:'Keep our router', quantity:1 };
async function estimate(words = speech, items = [item], first = [existing]) {
  const db = {execute:vi.fn().mockResolvedValue({rows:[tv]})} as unknown as Db;
  const onUsage = vi.fn(async () => {});
  const draft = {title:'Addition', summary:'Existing network.', scope:'Work in the study.', items:[], requirements:first,
    questions:[], assumptions:[]};
  const requests: string[] = [];
  const fetch = vi.fn(async (_url:string, r?:RequestInit) => {
    requests.push(String(r?.body));
    const result = requests.length === 1 ? draft : {items};
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}],
      usage:{input_tokens:110,output_tokens:50}});
  });
  const result = await estimateAI({db,fetch,onUsage,transcript:words.join('\n'),rulesText:'',apiKey:'test',signal:AbortSignal.timeout(5000),
    standards:{text:'',topics:[],skus:[],hold:false}});
  expect(onUsage).toHaveBeenCalledTimes(requests.length);
  return { ...result, requests };
}

it('checks a missed list once, retains the original narrative, and verifies the reread at current prices',async () => {
  const {plan,requests,evidence} = await estimate();
  expect(requests).toHaveLength(2);
  const retry = JSON.parse(requests[1]);
  expect(retry.store).toBe(false);
  expect(JSON.parse(retry.input).ordered).toEqual([3,4]);
  expect(retry.input).not.toContain('Existing network');
  expect(retry.input).not.toContain('77000');
  expect(plan.title).toBe('Addition');
  expect(plan.lines).toMatchObject([{sku:tv.sku,quantity:1,priceCents:77000}]);
  expect(evidence[0].quote).toBe(speech[2]);
  expect(plan.openQuestions.join(' ')).toContain('equipment recap');
});

it.each(['[1]','[2]','[4]','[99]'])('rejects a recovered purchase citing inventory, unrelated products or unavailable evidence %s',async citation => {
  const result = await estimate(speech,[{...item,citations:[citation]}]);
  expect(result.requests).toHaveLength(2);
  expect(result.plan.lines).toEqual([]);
});

it('does not let a second read insert an unoffered ID or a dependency',async () => {
  const result = await estimate(speech,[{...item,productId:'foreign'},{...item,basis:'dependency',reason:'Fit'}]);
  expect(result.requests).toHaveLength(2);
  expect(result.plan.lines).toEqual([]);
});

it.each(['No new equipment.', 'Labor only.', 'This is a prewire only project.','All owner-supplied.'])(
  'skips the paid recheck when the visit is limited · %s', async limitation => {
    const result = await estimate([...speech,limitation]);
    expect(result.requests).toHaveLength(1);
    expect(result.plan.lines).toEqual([]);
  });

it('keeps an explicit hold, an inventory and an optional question out of paid retries',async () => {
  const held = await estimate(speech,[],[existing,{...existing,role:'network',cites:[3],anchor:speech[2],state:'optional'}]);
  expect(held.requests).toHaveLength(1);
  const same = await estimate([...speech.slice(0,2),'We already have a new Vista TV.','Could we add a subwoofer?']);
  expect(same.requests).toHaveLength(1);
});
