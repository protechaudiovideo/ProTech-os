import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';
import { reviseEstimate } from '../../server/proposals/consultations/estimate-revision';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));
vi.mock('../../server/proposals/consultations/estimate-engineering', () => ({
  designFeedback: () => [],
  reviewEstimate: async () => ({ status: 'local', findings: [], searches: 0, costCents: 0 }),
}));

const amplifier = (manufacturer: string, sku: string) => ({
  id: manufacturer + sku, manufacturer, sku, model: sku, category: 'Audio', name: manufacturer + ' ' + sku + ' amplifier',
  priceCents: 45000, costCents: 21000, taxable: true, labor: 0.75, image: '', unit: 'ea', supplier: '',
  pricingStatus: 'verified', active: true, discontinued: false, description: '',
});
const requested = amplifier('Studio', 'AM-700');
const den = 'Include one Studio AM-700 amplifier in the den.';
const office = 'Include one Studio AM-700 amplifier in the office.';
const custom = 'Include one made-to-order Studio AM-700 amplifier in the den.';
const lookup = (room = 'Den', evidence = '[1]', quantity = 1, query = requested.name) => ({
  query, room, quantity, evidence,
});
const sale = (productId = requested.id, room = 'Den', evidence = '[1]') => ({
  productId, room, system: 'Audio', quantity: 1, basis: 'requested', citations: [evidence], reason: '',
});

// Give both catalog searches the same synthetic stock. A correction may
// propose an offered item but must not turn a partial match into a sale.
async function run(
  transcript: string, searches: ReturnType<typeof lookup>[],
  product = requested, correction?: ReturnType<typeof sale>, items: ReturnType<typeof sale>[] = [],
) {
  const requests: {query: string; room: string}[] = [];
  const opts: EstimateOptions = {
    db: { execute: async () => ({ rows: [product] }) } as unknown as Db,
    blind: true, rulesText: '', apiKey: '', signal: AbortSignal.timeout(10000), transcript,
    onUsage: async () => { throw new Error('Rehearsals cannot spend credits.'); },
    standards: { text: '', skus: [], topics: [], hold: false },
    rehearsal: body => {
      const input = JSON.parse(JSON.parse(body).input);
      if (input.requests) {
        requests.push(...input.requests);
        return { items: correction ? [{ request: 1, ...correction }] : [] };
      }
      return {
        title: 'Equipment', summary: 'Audio', scope: 'Provide equipment.', assumptions: [], questions: [],
        requirements: [], clientInstallations: [], items, options: [], prewire: [], searches,
      };
    },
  };
  const first = await estimateAI(opts);
  const { plan } = await reviseEstimate(opts, 'local', Date.now() + 80000,
    { ...first, designed: true, specialtyRecovery: true });
  return { plan, requests };
}

it.each([
  amplifier('Studio', 'AM-900'),
  amplifier('Studio', 'AM-700X'),
  amplifier('Vista', 'AM-700'),
])('keeps the original order unpriced when a nearby match is suggested ($manufacturer, $sku)', async product => {
  const { plan } = await run(den, [lookup()], product, sale(product.id));
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toMatchObject([{query: requested.name, room: 'Den', quantity: 1}]);
});

it('does not infer a location from an unrelated sentence', async () => {
  const { plan } = await run(den + ' The office is blue.', [lookup('Office', '[1]', 1, 'Studio amplifier')],
    requested, sale(requested.id, 'Office'));
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toHaveLength(1);
});

it.each([
  'Would a Studio AM-700 fit in the den?',
  'Include the Studio AM-700 amplifier in the den only if the client approves.',
  'Hold the Studio AM-700 amplifier for the den until the client approves.',
  'We rejected the Studio AM-700 amplifier for the den.',
  'The current Studio AM-700 amplifier in the den is working.',
  'Compare the Studio AM-700 or AM-900 amplifier in the den.',
])('a lookup stays open without a purchase decision (%s)', async phrase => {
  const { plan, requests } = await run(phrase, [lookup()], requested, sale());
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toHaveLength(1);
  expect(requests).toEqual([]);
});

it('keeps custom pricing out of a focused correction even when an ordinary product needs another look', async () => {
  const { plan, requests } = await run(custom + ' ' + office, [lookup(), lookup('Office','[2]',1,'Studio amplifier')],
    requested, sale());
  expect(requests).toMatchObject([{room: 'Office', query: 'Studio amplifier'}]);
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toContainEqual(expect.objectContaining({room: 'Den', status: 'needs_price'}));
});

it('keeps a factory quote open when a stock order shares its name and room', async () => {
  const { plan } = await run(den + ' ' + custom, [lookup(), lookup('Den', '[2]')]);
  expect(plan.lines).toMatchObject([{room: 'Den', sku: requested.sku, quantity: 1, priceCents: 45000}]);
  expect(plan.pendingProducts).toMatchObject([{room: 'Den', status: 'needs_price'}]);
});

it('preserves conflicting quantities without assuming a sum or taking the first one', async () => {
  const { plan } = await run(den + ' Also include two Studio AM-700 amplifiers in the den.',
    [lookup(), lookup(), lookup('Den', '[2]', 2)]);
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts?.map(p => p.quantity)).toEqual([1, 2]);
});

it('recovers the same model ordered for another room while deduplicating repeated requests', async () => {
  const { plan, requests } = await run(den + ' ' + office, [lookup('Office','[2]'), lookup('Office','[2]')],
    requested, undefined, [sale()]);
  expect(plan.lines).toMatchObject([
    {room: 'Den', sku: requested.sku, quantity: 1, priceCents: 45000},
    {room: 'Office', sku: requested.sku, quantity: 1, priceCents: 45000},
  ]);
  expect(plan.pendingProducts).toBeUndefined();
  expect(requests).toEqual([]);
});

it('does not transfer a garden order to the den by matching a substring', async () => {
  const { plan } = await run('Include one Studio AM-700 amplifier in the garden.', [lookup()]);
  expect(plan.lines).toEqual([]);
  expect(plan.pendingProducts).toHaveLength(1);
});

it('accepts a matching model with a different distributor stock number', async () => {
  const stock = { ...requested, sku: 'ST-002' };
  const { plan, requests } = await run(den, [lookup()], stock, sale());
  expect(requests).toHaveLength(1);
  expect(plan.lines).toMatchObject([{ sku: 'ST-002', model: requested.sku, room: 'Den', quantity: 1 }]);
  expect(plan.pendingProducts).toBeUndefined();
});

it('keeps a separately cited room decision with the same ordered product on the focused pass', async () => {
  const reference = 'Supply one Studio AM-700 amplifier.';
  const aside = 'The walls are blue. '.repeat(9);
  const correction = {...sale(),citations:['[1]','[11]']};
  const review = (last:string) => run(reference+' '+aside+last, [lookup('Den','[1]',1,'Studio amplifier')], requested, correction);
  expect((await review(den)).plan.lines).toMatchObject([{room:'Den',sku:'AM-700',quantity:1}]);
  for(const unrelated of ['I like the Den.', 'Supply the Studio AM-700 amplifier in the Garden.',
    'Install a Studio AM-700X amplifier in the Den.', 'The Den already has a Studio AM-700.',
    'We only discussed an AM-700 in the Den.', 'Order one Studio AM-900 amplifier in the Den.']) {
    expect((await review(unrelated)).plan.lines,unrelated).toEqual([]);
  }
});

it('does not mistake Garden for Den or transfer the lookup to an unspoken room', async () => {
  const result=await run('Order one Studio AM-700 amplifier in the Garden.', [lookup('Den','[1]',1,'Studio amplifier')],
    requested,sale());
  expect(result.plan.lines).toEqual([]);
  expect(result.plan.pendingProducts?.[0]?.room).toBeUndefined();
});
