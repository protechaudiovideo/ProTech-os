import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const candidate = {
  id: 'amp1',
  name: 'Test amplifier',
  model: 'X-90',
  sku: 'X-90',
  manufacturer: 'Stereo',
  category: 'Audio',
  priceCents: 45000,
  costCents: 21000,
  taxable: true,
  labor: 0.75,
  image: '',
  unit: 'ea',
  supplier: '',
  pricingStatus: 'verified',
  active: true,
  discontinued: false,
  description: '',
};
const proposed = 'I was thinking an Air 200.';
const ask = 'If it comes in black, could you bring one and put it on this shelf?';
const order = "Let's do that for the library.";
async function tryQuote(decision: string, question = ask, model = proposed, qty = 1) {
  const db = {
    execute: vi
      .fn()
      .mockResolvedValueOnce({ rows: [candidate] })
      .mockResolvedValue({ rows: [] }),
  } as unknown as Db;
  const result = await estimateAI({
    db,
    blind: true,
    rulesText: '',
    apiKey: '',
    signal: AbortSignal.timeout(5000),
    onUsage: vi.fn(),
    transcript: ['We want a speaker.', model, 'It is a Studio speaker.', question, decision].join('\n'),
    rehearsal: () => ({
      title: 'Library music',
      summary: 'Listening in the library.',
      scope: 'Set up music in the library.',
      assumptions: [],
      questions: [],
      requirements: [],
      clientInstallations: [],
      items: [],
      options: [],
      prewire: [],
      searches: [{ query: 'Studio Air 200 black', room: 'Library', quantity: qty, evidence: question }],
    }),
  });
  expect(result.plan.lines).toEqual([]);
  return result.plan.pendingProducts ?? [];
}

it('keeps a lookup unpriced when a polite request is followed by an explicit decision for the room', async () => {
  expect(await tryQuote(order)).toEqual([
    expect.objectContaining({
      status: 'needs_match',
      evidence: proposed,
      room: 'Library',
      quantity: 1,
      query: 'Studio Air 200 black',
    }),
  ]);
});
it.each([
  ['We will think about that.'],
  ['Let’s do that for the kitchen.'],
  [order + ' Actually, drop it.'],
  [order + ' Please skip the library.'],
  [order + ' Please hold off on that one.'],
  [order, ask, 'I was thinking an Air 200B.'],
  [order, ask, 'You already own the Air 200.'],
  [order, ask, 'Maybe later we could use the Air 200.'],
  [order, ask.replace('black', 'white')],
  [order, ask.replace('could you', 'could you please not')],
  [order, ask, proposed, 2],
] as const)(
  'does not treat an ambiguous or superseded question as a decision (%s)',
  async (...[answer, prompt, model, count]) => {
    expect(await tryQuote(answer, prompt, model, count)).toEqual([]);
  },
);
