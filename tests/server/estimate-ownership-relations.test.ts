import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';
import { contradictsPurchase } from '../../server/proposals/consultations/installation-ownership';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const part = (name: string, model: string) => ({
  id: model, name, sku: model, model, manufacturer: name.split(' ')[0], category: 'Equipment', unit: 'ea',
  priceCents: 28500, costCents: 12500, taxable: true, labor: 0.5, image: '', supplier: 'Vendor',
  pricingStatus: 'verified', active: true, discontinued: false, description: '',
});
const decoder = part('Ember Link Decoder', 'EL-9');
const receiver = part('Meridian Receiver', 'MR-3');
const speaker = part('West Studio Speaker', 'WS-7');

// Deliberately offer the retained hardware as a purchase too. A numbered
// citation proves what was said, not that every device in it should be sold.
async function read(text: string, rows: ReturnType<typeof part>[], later = '') {
  const db = { execute: vi.fn().mockResolvedValue({ rows }) } as unknown as Db;
  const selection: NonNullable<EstimateOptions['selection']> = {
    model: 'test', passes: 0, items: [], requirements: [], lookups: 0,
  };
  const draft = {
    title: 'Gallery', summary: 'Gallery installation', scope: 'Set up the equipment.', questions: [], assumptions: [],
    items: rows.map(p => ({
      productId: p.id, room: 'Gallery', system: 'Audio', quantity: 1, basis: 'requested', citations: ['[1]'], reason: '',
    })),
  };
  const fetch = vi.fn(async () => Response.json({
    status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(draft) }] }],
    usage: { input_tokens: 100, output_tokens: 25 },
  }));
  const result = await estimateAI({
    db, fetch, selection, apiKey: 'test', transcript: [text, later].join('\n'), rulesText: '',
    onUsage: vi.fn(async () => {}), signal: AbortSignal.timeout(5000),
    standards: { text: '', skus: [], topics: [], hold: false },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  return { ...result, decisions: selection.items.map(i => i.decision) };
}

it.each([
  ['Owner: Provide one Ember Link Decoder for the Gallery so the sound plays through our existing receiver.', decoder, receiver],
  ['For playback let’s place one Meridian Receiver in my existing cabinet in the Gallery.', receiver, part('Built-in Cabinet', 'CAB-2')],
  ['Order an Ember EL-9 behind the existing monitor in the Gallery.', decoder, part('Studio Monitor', 'SM-2')],
  ['Add a West Studio Speaker above the existing receiver in the Gallery.', speaker, receiver],
  ['Supply a Meridian Receiver for the existing speaker in the Gallery.', receiver, speaker],
] as const)('charges only for the independent order and preserves its whole citation — %s', async (text, target, retained) => {
  const result = await read(text, [target, retained]);
  expect(result.decisions).toEqual(['verified', 'purchase conflict']);
  expect(result.plan.lines).toMatchObject([{ productId: target.id, priceCents: target.priceCents, quantity: 1 }]);
  expect(result.evidence.map(e => e.quote)).toEqual([text]);
});

it('keeps the retained item out when the buyer reverses the order of the two objects', async () => {
  const result = await read('Use my existing Meridian Receiver and order a West Studio Speaker.', [receiver, speaker]);
  expect(result.plan.lines.map(l => l.productId)).toEqual([speaker.id]);
});

it('does not let a placement erase a separate client ownership statement or a withdrawal', async () => {
  const text = 'Please order a West Studio Speaker above the existing cabinet in the Gallery.';
  expect(contradictsPurchase(speaker, [text], 'Gallery')).toBe(false);
  expect(contradictsPurchase(speaker, [text, 'I already own the West Studio Speaker.'], 'Gallery')).toBe(true);
  expect((await read(text, [speaker], 'Actually skip the speaker.')).plan.lines).toEqual([]);
});

it.each([
  'Install my existing Meridian Receiver on the new stand in the Gallery.',
  'Put one Meridian Receiver we already own in the existing cabinet in the Gallery.',
  'Quote a bracket for a Meridian Receiver above our existing projector in the Gallery.',
  'Keep our Meridian Receiver on the existing stand in the Gallery.',
  'Supply a Meridian Receiver if needed for the existing projector in the Gallery.',
  'Order one Meridian Receiver for the Gallery so we can reuse ours with the existing speaker.',
  'Order a Meridian Receiver for the Studio with the existing speaker.',
  'Order a Meridian Receiver for the existing speaker in the Studio.',
  'Install a Meridian Receiver from the existing inventory in the Gallery.',
  'Put one Meridian Receiver on the existing order.',
  'Order a Meridian Receiver with the existing receiver in the Gallery.',
  'Please order a Meridian Receiver for the existing one in the Gallery.',
  'Order a Meridian Receiver for the existing speaker in the Gallery if it fits.',
  'Please put a Meridian Receiver on the existing shelf in the Gallery next year.',
  'Do not add a Meridian Receiver on the existing shelf in the Gallery.',
  'Maybe put one Meridian Receiver inside the existing rack in the Gallery.',
  'Place one Meridian Receiver in the existing cabinet or reuse the old one.',
  'Order one Meridian Receiver with our existing speaker, but cancel it.',
  'Could we put one Meridian Receiver in the existing cabinet?',
])('holds ambiguous, retained and declined targets — %s', text => {
  expect(contradictsPurchase(receiver, [text], 'Gallery')).toBe(true);
});

it('requires the complete model as the ordered object when a support is retained', () => {
  for (const label of ['Ember EL-9 mount', 'Ember EL-9 Plus', 'mount for an Ember EL-9', 'client-provided Ember EL-9'])
    expect(contradictsPurchase(decoder, ['Order one ' + label + ' above the existing display.'], 'Gallery')).toBe(true);
});

it.each([
  ['We have wiring for two speakers up here.', 'Order two new speakers in the Gallery.'],
  ['The speaker cables in the Gallery run back to an existing receiver.', 'Order a new Gallery speaker.'],
  ['Install a West Studio Speaker and keep the rest of our system.', 'The new speaker goes in the Gallery.'],
  ['Add one West Studio Speaker in the Gallery instead of moving the one from the hall.', 'Use the new speaker.'],
  ['Use recessed speakers and keep the floor clear.', 'Include a West Studio Speaker in the Gallery.'],
])('keeps context distinct from the ordered device in %s', (context, sale) => {
  expect(contradictsPurchase(speaker, [context,sale], 'Gallery')).toBe(false);
  expect(contradictsPurchase(speaker, [context,sale,'We have our own speakers in the Gallery.'], 'Gallery')).toBe(true);
});
it.each([
  'We have the speakers and their wiring.', 'Retain our existing West Studio Speaker and keep the rest of the system.',
  'The speaker lines are there and we already own the speakers.', 'We have wiring for two speakers and speakers already installed.',
  'Keep the current speakers instead of adding more.', 'Order the amp and keep the existing speakers.',
  'Use our speaker cables and our own existing speakers.', 'Supply the speaker next year instead of moving it now.',
])('preserves real ownership or deferred work in %s', text => {
  expect(contradictsPurchase(speaker, [text,'Include a Gallery speaker.'], 'Gallery')).toBe(true);
});

it.each([
  ['We have wiring for two speakers in the Gallery.'],
  ['We have wiring for two speakers in the Gallery.', 'We have wiring for one speaker outside.'],
  ['Our speaker lines are existing.', 'Keep our own speaker.'],
  ['Our existing speaker lines are run.', 'Order speaker cables for the Gallery.'],
  ['Add a speaker to the Gallery and keep the speakers clear.'],
  ['Install a speaker instead of moving the one we own if it fits.'],
])('does not turn wiring, ownership, or a qualification into an order (%s)', (...evidence) => {
  expect(contradictsPurchase(speaker, evidence, 'Gallery')).toBe(true);
});

it.each(['Speaker Wire','Speaker Cables','Speaker Wiring'])('distinguishes an order for %s itself from work on a speaker', name => {
  const line = part('Studio 14/2 '+name+' (Black, 250 ft)', 'WR-B');
  expect(contradictsPurchase(line, ['Order one '+line.name+' for the hall.'], 'Hall')).toBe(false);
  expect(contradictsPurchase(line, ['Keep the existing '+line.name+' for the hall.'], 'Hall')).toBe(true);
  expect(contradictsPurchase(speaker, ['Order one '+line.name+' for the hall.'], 'Hall')).toBe(true);
});

it('distinguishes an earlier display placement from choosing a specific set later',()=>{
  const display=part('Aurora 65-inch A7 OLED TV', 'AU65A7');
  const position="If you're okay with the TV mounted above it.";
  const item='Do you have the Aurora A7 OLED in a sixty-five?';
  const buy='Order that one.';
  const applied=(s:string,who='Customer',model=item,decision=buy)=>{
    const text='ProTech: '+s+'\n'+who+': Yes. '+model+' '+decision;
    return contradictsPurchase(display,[decision,s,model], 'Library',undefined,text);
  };
  expect(applied(position)).toBe(false);
  expect(applied(position,'Tech')).toBe(true);
  expect(applied(position,'Owner',item.replace('A7','A8'))).toBe(true);
  expect(applied(position,'Client',item,'Order it if it will fit.')).toBe(true);
  expect(applied('If we can support the TV above it.')).toBe(true);
  expect(applied('If you are okay with the TV above it after approval.')).toBe(true);
  expect(contradictsPurchase(display,[item,buy,position],'Library',undefined,
    'Client: '+item+' '+buy+'\nTech: '+position)).toBe(true);
});
