import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const catalog = ['Stone Player (White)', 'Stone Player (Black)', 'Rack Shelf', 'Compact Shelf', 'Backup Battery', 'Relay Box']
  .map((name, index) => ({
    id: 'stock'+index, manufacturer: 'SampleCo', name: 'SampleCo '+name, sku: 'PART-'+(31+index), model: name,
    category: 'Electronics', unit: 'ea', priceCents: 34000, costCents: 16000, taxable: true, labor: 0.5,
    image: '', supplier: '', description: '', pricingStatus: 'verified', active: true, discontinued: false,
  }));

function pick(index: number, citations: string[], quantity = 1) {
  return { productId: 'stock'+index, quantity, room: 'Loft', system: 'Audio', basis: 'requested', citations, reason: '' };
}

async function read(transcript: string, items: ReturnType<typeof pick>[]) {
  const { plan } = await estimateAI({
    db: { execute: async () => ({ rows: catalog }) } as unknown as Db,
    blind: true, apiKey: '', rulesText: '', transcript, signal: AbortSignal.timeout(10000),
    standards: { text: '', skus: [], topics: [], hold: false },
    onUsage: async () => { throw new Error('Offline only'); },
    rehearsal: () => ({
      title: 'Studio', summary: 'Playback', scope: 'Install the ordered products.', assumptions: [], questions: [],
      requirements: [], clientInstallations: [], searches: [], prewire: [], options: [], items,
    }),
  });
  return plan.lines.map(l => [l.productId, l.quantity]).sort();
}

it.each([
  ['I assumed the light finish would suit the furniture.', 'Buy one black SampleCo Stone Player for the Loft.', 0, 1, 1],
  ['We initially figured the black one would go there.', 'Order one white SampleCo Stone Player in the Loft.', 1, 0, 1],
  ['We penciled in the compact model earlier.', 'Get three SampleCo Rack Shelves in the Loft.', 3, 2, 3],
  ['I originally wrote down the larger type.', 'Order two SampleCo Compact Shelves in the Loft.', 2, 3, 2],
] as const)('prices the final variant once following background only, %s', async (older, current, old, chosen, count) => {
  expect(await read(older+'\n'+current,[pick(old,['[1]','[2]'],count)])).toEqual([['stock'+chosen,count]]);
});

it.each([['Backup Batteries', 4], ['Relay Boxes', 5]] as const)('recognizes the plural %s with its exact brand and model', async (name, index) => {
  expect(await read('Order four SampleCo '+name+' for the Loft.', [])).toEqual([['stock'+index,4]]);
});

it('keeps independently ordered finishes in the same room', async () => {
  const text = 'Supply one white SampleCo Stone Player in the Loft.\nOrder two black SampleCo Stone Players in the Loft.';
  expect(await read(text,[pick(0,['[1]']),pick(1,['[2]'],2)])).toEqual([['stock0',1],['stock1',2]]);
});

it('a comparison without a final order cannot choose a finish', async () => {
  const text = 'We discussed a black SampleCo Stone Player for the Loft.\nCompare it with a white SampleCo Stone Player for the Loft.';
  expect(await read(text,[pick(0,['[1]','[2]'])])).toEqual([]);
});
