import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { isResearchEnabled, researchProduct } from '../../server/openrouter/research';
import { estimateAI, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';
import { reviseEstimate } from '../../server/proposals/consultations/estimate-revision';
import { selectStandards } from '../../server/proposals/consultations/standards-library';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));
vi.mock('../../server/proposals/os/context', () => ({ os: async () => ({ ctx:{ db:{} }, tenantId:'test' }) }));
vi.mock('../../server/proposals/services/catalog', () => ({ findExisting: async () => null }));
vi.mock('../../server/openrouter/research', () => ({
  isResearchEnabled: vi.fn(async () => true), researchProduct: vi.fn(async () => null),
}));
vi.mock('../../server/proposals/consultations/estimate-engineering', () => ({
  designFeedback: () => [],
  reviewEstimate: async () => ({ status: 'local', findings: [], searches: 0, costCents: 0 }),
}));
beforeEach(() => { vi.clearAllMocks(); });

const order = 'For the Workshop, please supply two Acme LO-140 amplifiers.';
function example(transcript: string, blind = true) {
  const blocked = vi.fn(async () => { throw new Error('Unexpected model call.'); });
  return {
    transcript, blind, standards:selectStandards(transcript), rulesText:'', db:{ execute: async () => ({ rows: [] }) } as unknown as Db,
    apiKey:'test', signal:AbortSignal.timeout(10000), onUsage:blocked, fetch:blocked,
  } satisfies EstimateOptions;
}

it.each([
  [order, 'Acme LO-140 amplifiers', 'Workshop', 2],
  ['Speaker 2: Add a Willow QZ9 record player in the Den.', 'Willow QZ9 record player', 'Den', 1],
  ['At the Patio please get a North RX80 receiver.', 'North RX80 receiver', 'Patio', 1],
] as const)('holds an explicit model, room and quantity without metering or staging — %s', async (text, query, room, quantity) => {
  const opts = example(text);
  const first = await estimateAI(opts);
  const {plan} = await reviseEstimate(opts, 'local', Date.now()+80000, first);
  expect(plan.pendingProducts).toEqual([{name:query,query,room,quantity,status:'needs_match',evidence:text.replace(/^Speaker 2: /, '')}]);
  expect(plan.lines).toEqual([]);
  expect(plan.finished).toBe(false);
  expect(opts.fetch).not.toHaveBeenCalled();
  expect(isResearchEnabled).not.toHaveBeenCalled();
  expect(researchProduct).not.toHaveBeenCalled();
});

it('retains the live research setting and sends only eligible public terms to the ordinary lookup', async () => {
  const opts = example('Please order one Denon AVR-X3800H receiver for the Office.', false);
  vi.mocked(isResearchEnabled).mockResolvedValueOnce(false);
  await expect(estimateAI(opts)).rejects.toThrow('No matching active, priced products');
  expect(researchProduct).not.toHaveBeenCalled();
  const first = await estimateAI(opts);
  const {plan} = await reviseEstimate(opts, 'local', Date.now()+80000, first);
  expect(plan.pendingProducts).toMatchObject([{room:'Office',quantity:1}]);
  expect(plan.lines).toEqual([]);
  expect(plan.finished).toBe(false);
  expect(researchProduct).toHaveBeenCalledTimes(1);
  expect(vi.mocked(researchProduct).mock.calls[0][1].query).toBe('Denon AVR-X3800H');
  expect(opts.fetch).not.toHaveBeenCalled();
});

it.each([
  'Please add a receiver in the Den.',
  order+' Actually, cancel that.',
  order+' Private discussion.',
  order.replace('supply', 'compare'),
  order.replace('Acme', 'existing Acme'),
  order.replace('Acme', 'owner-supplied Acme'),
  order.replace('Acme', 'optional Acme'),
  order.replace('LO-140', 'LO-123456789'),
  order.replace('Workshop', 'Workshop if approved'),
  order.replace('Workshop', 'Workshop or Den'),
  order.replace('Workshop', 'Workshop and Den'),
  '',
])('does not infer an order from missing, private or qualified evidence — %s', async text => {
  const opts = example(text);
  await expect(estimateAI(opts)).rejects.toThrow();
  expect(opts.fetch).not.toHaveBeenCalled();
  expect(researchProduct).not.toHaveBeenCalled();
});

it.each([{active:false}, {discontinued:true}, {priceCents:0}, {pricingStatus:'needs_price'}])(
  'does not convert an ineligible product into a sale — %j', async invalid => {
    const opts = example(order);
    const row = { id:'amp', name:'Acme LO-140 amplifiers', sku:'LO-140', manufacturer:'Acme', model:'LO-140', category:'Audio',
      active:true, discontinued:false, priceCents:10000, pricingStatus:'verified', unit:'ea', ...invalid };
    opts.db = { execute: async () => ({ rows:[row] }) } as unknown as Db;
    const first = await estimateAI(opts);
    const {plan} = await reviseEstimate(opts, 'local', Date.now()+80000, first);
    expect(plan.pendingProducts).toMatchObject([{status:'needs_match', query:row.name, quantity:2}]);
    expect(plan.pendingProducts?.[0].productId).toBeUndefined();
    expect(plan.lines).toEqual([]);
    expect(opts.fetch).not.toHaveBeenCalled();
  },
);

it('does not bypass additional recorder context or a held consultation', async () => {
  const opts = example(order);
  await expect(estimateAI({...opts, recorderSummary:'Client declined the order.'})).rejects.toThrow('No matching active');
  await expect(estimateAI({...opts, standards:{...opts.standards, hold:true}})).rejects.toThrow('No matching active');
  expect(opts.fetch).not.toHaveBeenCalled();
});
