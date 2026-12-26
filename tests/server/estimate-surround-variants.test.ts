import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const speaker = {
  id: 'p1',
  manufacturer: 'Studio',
  sku: 'ST-AIR-200-BL',
  model: 'Air 200 | Black',
  name: 'Studio Air 200 (Black)',
  category: 'Speakers > Portable',
  unit: 'Each',
  supplier: '',
  priceCents: 19999,
  costCents: 12345,
  taxable: true,
  labor: 0.45,
  image: '',
  pricingStatus: 'verified',
  active: true,
  discontinued: false,
  description: '',
};
const placement = 'If we move the books over we can put a black Studio Air 200 here and its mate there.';
const configuration = 'We would use those two as the left and right surrounds.';
const decision = 'Yes to the two black Air two hundreds on the shelves.';
const room = "We'll set up the lounge with the two rears.";
const visit = [placement, configuration, decision, room];
type Fixture = {
  transcript?: string[];
  citations?: string[];
  product?: Partial<typeof speaker>;
  current?: Partial<typeof speaker>;
  requestedRoom?: string;
  quantity?: number;
  basis?: string;
};
function run(options: Fixture = {}) {
  const row = { ...speaker, ...options.product };
  const db = {
    execute: vi
      .fn()
      .mockResolvedValueOnce({ rows: [row] })
      .mockResolvedValueOnce({ rows: [{ ...row, ...options.current }] })
      .mockResolvedValue({ rows: [] }),
  } as unknown as Db;
  return estimateAI({
    db,
    blind: true,
    apiKey: '',
    signal: AbortSignal.timeout(5000),
    rulesText: '',
    onUsage: vi.fn(),
    transcript: (options.transcript ?? visit).join('\n'),
    rehearsal: () => ({
      title: 'Listening room',
      summary: 'Surround sound.',
      scope: 'Install the approved speakers.',
      assumptions: [],
      questions: [],
      requirements: [],
      clientInstallations: [],
      searches: [],
      options: [],
      prewire: [],
      items: [
        {
          productId: row.id,
          room: options.requestedRoom ?? 'Lounge',
          quantity: options.quantity ?? 2,
          basis: options.basis ?? 'requested',
          system: 'Surround Sound',
          citations: options.citations ?? visit,
          reason: 'One for the left and one for the right.',
        },
      ],
    }),
  });
}

describe('approved speaker placement after a conditional furniture discussion', () => {
  it('keeps the exact approved pair and cites the later order even when the excerpts arrive out of order', async () => {
    const result = await run({ citations: [decision, placement, configuration, room] });
    expect(result.plan.lines).toMatchObject([
      { sku: speaker.sku, room: 'Lounge', quantity: 2, priceCents: speaker.priceCents },
    ]);
    expect(result.evidence).toMatchObject([{ quote: decision }]);
    expect(result.plan.openQuestions.join(' ')).not.toContain('omitted');
  });
  it('accepts the short spoken plural for one hundred and verifies the attached finish', async () => {
    const transcript = visit.map((s) =>
      s.replace('Air 200', 'Flow 100').replace('Air two hundreds', 'Flow hundreds').replace('black', 'white'),
    );
    const product = { name: 'Studio Flow 100 (White)', sku: 'ST-FLOW-100-WH', model: 'Flow 100 | White' };
    const d = await run({ transcript, citations: transcript, product });
    expect(d.plan.lines).toMatchObject([{ sku: product.sku, quantity: 2 }]);
    expect(d.evidence[0]?.quote).toBe(transcript[2]);
  });
  it('keeps separate speaker decisions elsewhere out of this room', async () => {
    const transcript = [
      'We own the kitchen speakers.',
      ...visit,
      'Skip the patio speakers.',
      'Outside we would also like some music.',
      'I want one speaker I can take out to the table.',
    ];
    expect((await run({ transcript })).plan.lines).toHaveLength(1);
  });
  it.each([
    placement.replace('here', 'in the kitchen'),
    placement.replace('200', '200 Plus'),
    placement.replace('200', '200 stand'),
  ])('rejects a different proposed model, room or accessory — %s', async (proposal) => {
    const transcript = [proposal, configuration, decision, room];
    expect((await run({ transcript, citations: transcript })).plan.lines).toEqual([]);
  });
  it('requires all citations for the conditional placement to be genuine', async () => {
    const citations = [placement, decision, room, 'We are buying those speakers.'];
    expect((await run({ citations })).plan.lines).toEqual([]);
  });
  it.each([
    'Yes to the two black Air 200s on the shelves.',
    'Please include two black Studio Air 200 speakers.',
    'Order two black Air two hundred speakers.',
  ])('recognizes an explicit order — %s', async (order) => {
    const transcript = [placement, configuration, order, room];
    const d = await run({ transcript, citations: transcript });
    expect(d.plan.lines).toHaveLength(1);
    expect(d.evidence[0]?.quote).toBe(order);
  });
  it.each([
    'Yes to two white Air 200s.',
    'Yes to the black speaker.',
    'Yes to one black Air 200.',
    'Yes to two black Air 2000s.',
    'Yes to two black Air 200X speakers.',
    'Yes to two black Air 200 stands.',
    'Yes to two black Air 200s in the study.',
    'Yes to the two black Air 200s if we can fit them.',
    'Could we add two black Air 200s?',
    'Yes to the two black Air 200s as an option.',
    'Our existing black Air 200s are staying.',
    'Yes to two black Air 200s or maybe the bigger ones.',
  ])('requires the exact model, finish, count, room and purchase decision — %s', async (approval) => {
    const transcript = [placement, configuration, approval, room];
    expect((await run({ transcript, citations: transcript })).plan.lines).toEqual([]);
  });
  it.each([
    'Skip both rears.',
    'Never mind the surrounds.',
    'We already own both Air 200s.',
    'Hold off on the rear speakers.',
    'Make those two optional.',
    'Cancel the speakers, that is $400 too much.',
    'Just one Air 200 instead.',
    'I will supply the two surround speakers.',
    'No surrounds in the lounge.',
    'Keep the existing rear speakers.',
    'I already bought those speakers.',
    'I own one of the pair.',
    'No, cancel both.',
    'Actually never mind.',
    'Make that just one.',
    'Actually get white instead.',
    'Drop them.',
    'Take those off.',
    'I will buy them myself.',
    "Don't order either one.",
    'Just make it optional.',
    'Let us stick with a single rear speaker.',
    'We want three rears.',
    'Order three black Air 200s.',
    'Actually, get one.',
    'I only want one.',
    'Get the white ones.',
    'I will order the Air 200s myself.',
    'Our own rears go there.',
    'We will supply these ourselves.',
    "Don't include them.",
    'One for now.',
    'Make that three.',
  ])('keeps a subsequent, uncited cancellation or ownership change out — %s', async (later) => {
    expect((await run({ transcript: [...visit, later] })).plan.lines).toEqual([]);
  });
  it.each([
    { quantity: 1 },
    { quantity: 3 },
    { requestedRoom: 'Office' },
    { basis: 'dependency' },
    { product: { unit: 'Pair' } },
    { product: { model: 'Air 300 | Black' } },
    { product: { model: 'Air 200 | White' } },
    { product: { name: 'Studio Air 200 (Black) stand' } },
    { current: { priceCents: 0 } },
    { current: { model: 'Air 200 | White' } },
    { transcript: [decision, placement, configuration, room] },
    { transcript: [placement, configuration, room] },
    { citations: [placement, configuration, room] },
    { transcript: [placement, 'We have two Air 200s already.', configuration, decision, room] },
  ])('rejects stale, inconsistent or incomplete proof %j', async (changes) => {
    expect((await run(changes)).plan.lines).toEqual([]);
  });
});
