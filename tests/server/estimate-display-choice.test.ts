import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';
import { purchaseClause } from '../../server/proposals/consultations/installation-ownership';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const screen = (manufacturer: string, size: number, family: string) => ({
  id: family, name: manufacturer + ' ' + size + '" ' + family + ' OLED TV', model: family + '-' + size,
  sku: 'TV-' + family + '-' + size, manufacturer, category: 'TVs', priceCents: size * 1900, costCents: 11000,
  taxable: true, labor: 0.75, image: '', unit:'ea', supplier:'Vendor', pricingStatus:'verified',
  active:true, discontinued:false, description:'',
});
const first = screen('Vista', 42, 'U3');
const second = screen('Vista', 55, 'X200');
const third = screen('Prism', 55, 'Z88');
const all = [first,second,third];
const original = 'Order one Vista 42 inch U3 OLED TV for the loft.';
const revision = 'The desk goes farther back, so change the loft TV to a fifty five inch Vista X200 OLED instead.';
const sale = { productId: first.id, quantity:1, room:'Loft', system:'Video', basis:'requested', citations:['[1]'], reason:'' };

async function read(speech: string[], item: typeof sale | typeof sale[] = sale, rows = all, scope = 'Install the U3 above the desk.', current = rows) {
  const db = { execute: vi.fn().mockResolvedValueOnce({rows}).mockResolvedValueOnce({rows:current}) } as unknown as Db;
  const selection: NonNullable<EstimateOptions['selection']> = {model:'test',passes:0,items:[],requirements:[],lookups:0};
  const draft = { title:'Loft', summary:'Home office', scope, items:Array.isArray(item) ? item : [item], questions:[], assumptions:[] };
  const fetch = vi.fn(async () => Response.json({
    status:'completed', output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(draft)}]}],
    usage:{input_tokens:100,output_tokens:25},
  }));
  const result = await estimateAI({ db, fetch, selection, apiKey:'test', transcript:speech.join('\n'), rulesText:'',
    onUsage:vi.fn(async()=>{}), signal:AbortSignal.timeout(5000), standards:{text:'',skus:[],topics:[],hold:false} });
  expect(fetch).toHaveBeenCalledTimes(1);
  return { ...result, selection, bought: result.plan.lines.map(l=>l.sku) };
}

describe('changing an earlier display decision', () => {
  it('uses only the last purchase, its own evidence, labor and price, even when the reader cited the original', async () => {
    const result = await read([original,'The wires are installed.',revision]);
    expect(result.bought).toEqual([second.sku]);
    expect(result.plan.lines[0]).toMatchObject({quantity:1, priceCents:second.priceCents, laborHoursPerUnit:second.labor});
    expect(result.evidence[0].quote).toBe(revision);
    expect(result.selection.items).toMatchObject([{sku:second.sku,cites:[3],decision:'verified'}]);
    expect(result.plan.scope).not.toContain('U3');
  });

  it('keeps one order when the former and current choices were both extracted', async () => {
    const revised = {...sale, productId:second.id, citations:['[2]']};
    for (const rows of [[sale,revised],[revised,sale],[{...sale,citations:['[2]']}]]) {
      const result = await read([original,revision], rows);
      expect(result.bought).toEqual([second.sku]);
      expect(result.evidence[0].quote).toBe(revision);
    }
  });

  it('follows a second change to a different make at the same size and can keep generic scope', async () => {
    const final = 'Please replace the TV in the loft with one Prism Z88 55-inch TV.';
    const scope = 'Set up and test the new loft display.';
    const choices = [sale,{...sale, basis:'recommendation',reason:'The original size fit.', citations:['[1]','[3]']}];
    for (const item of choices) {
      const result = await read([original,revision,final],item,all,scope);
      expect(result.bought).toEqual([third.sku]);
      expect(result.selection.items[0].cites).toEqual([3]);
      expect(result.plan.scope).toBe(scope);
    }
  });

  it.each([
    'Change the loft TV to HDMI 3.',
    'Change the TV in the loft to channel 42.',
    'Maybe change the loft TV to the 55 inch Vista X200.',
    'Could you change the loft TV to the 55 inch Vista X200?',
    'If it fits, change the loft TV to a 55 inch Vista X200.',
    'Change the garage TV to the 55 inch Vista X200.',
    'Change the TV in the guest loft to a 55 inch Vista X200.',
    'Please change the loft TV mount to a new one for a 55 inch Vista X200.',
    'Include the 55 inch Vista X200 as an alternative for the loft.',
    'Do not change the loft TV to the 55 inch Vista X200.',
    'The last company wanted to change the loft TV to the 55 inch Vista X200.',
  ])('does not revise a different job or a tentative choice: %s', async s => {
    expect((await read([original,s])).bought).toEqual([first.sku]);
  });

  it.each([
    'Change the loft TV to my existing 55 inch Vista X200.',
    'Change the loft TV to a 55 inch Vista X200 Pro.',
    'Change the loft TV to a 55 inch Vista X20.',
    'Change the loft TV to a 55 inch Vista.',
    'Change the loft TV to a 48 inch Vista X200.',
    'Change the loft TV to two 55 inch Vista X200 TVs.',
  ])('holds a changed order without a unique verified variant: %s', async s => {
    const r = await read([original,s]);
    expect(r.bought).toEqual([]);
    expect(r.plan.openQuestions.join(' ')).toContain('replacement display');
    expect(r.plan.scope).not.toContain('U3');
  });

  it('holds duplicate variants, catalog changes and a subsequently canceled purchase', async () => {
    const alternative = {...second,id:'X200-trim',sku:'TV-X200-55B'};
    expect((await read([original,revision],sale,[...all, alternative])).bought).toEqual([]);
    expect((await read([original,revision],sale,all,undefined,[first,third])).bought).toEqual([]);
    expect((await read([original,revision,'Drop that TV.'])).bought).toEqual([]);
    expect((await read([original,revision,'Drop the TV in the office.'])).bought).toEqual([second.sku]);
  });
});

it('separates a purchased spare from retained hardware only with independent actions and device types', async () => {
  const mic = {...first, id:'H720',sku:'H720',model:'H720',category:'Audio',
    name:'Vista sports headset microphone'};
  const buy = 'give me one extra Vista H720 headset microphone for rehearsal.';
  const original = 'We never run concurrent sessions so retain our current bodypack and '+buy;
  const item = {...sale, productId:mic.id, system:'Audio'};
  expect(purchaseClause(mic.name,original)).toBe(buy);
  const result = await read([original],item,[mic],'Set up the spare microphone.');
  expect(result.bought).toEqual([mic.sku]);
  expect(result.evidence[0].quote).toBe(buy);
  for (const phrase of [
    'We never buy spare gear so retain our current bodypack and '+buy,
    'We do not need any extras so retain our current bodypack and '+buy,
    'If the repair works so retain our current bodypack and '+buy,
    'Keep that and '+buy, 'Retain our original headset and '+buy,
    'Keep the belt pack and maybe '+buy, 'Keep the belt pack or '+buy,
    'Keep the bodypack and do not '+buy,
  ]) expect(purchaseClause(mic.name,phrase)).toBe(phrase);
});

describe('replacing an owned display', () => {
  const newPanel = 'Please supply a new Vista 42 inch U3 OLED TV for the loft.';
  const prior = 'We have an old TV in the loft.';
  const order = {...sale,citations:['[1]','[2]']};
  it.each([prior,'We own a television in the kitchen.','I have an old display.', 'We have a TV in the hall.'])(
    'treats an unambiguous new order separately from earlier inventory %s', async line=>{
      for (const citations of [['[1]','[2]'],['[2]','[1]']]) {
        const x = await read([line, newPanel, 'Keep the old bracket.'],{...sale,citations});
        expect(x.bought).toEqual([first.sku]);
        expect(x.evidence[0].quote).toBe(newPanel);
      }
    });
  it.each(['We have an old display. I will supply the replacement.',
    'We own a Vista 42 inch U3 OLED TV for the loft.', 'We have the new television in the loft.',
    'We have an old TV in the loft and will keep it.'])(
    'holds ownership or competing evidence %s', async line=>{
      const x=await read([line.replace('. I',', I'),newPanel],order);
      expect(x.bought).toEqual([]);
    });
  it.each(['Only if it fits.', 'We already own that.', 'Skip the TV.', 'Cancel that.',
    'We will supply that TV.', 'We own the new television in the loft.'])(
    'honors later uncertainty or withdrawal %s', async reply=>{
      const x=await read([prior,newPanel,reply],order);
      expect(x.bought).toEqual([]);
    });
});
