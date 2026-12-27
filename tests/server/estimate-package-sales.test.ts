import { describe, expect, it } from 'vitest';
import { packagedQuantity } from '../../server/proposals/consultations/order-units';
import { verifySpecialtyMatches, type EstimateOptions, type EstimatePass } from '../../server/proposals/consultations/estimate-ai';

const speakers = { id: 'prod-QZ19', manufacturer: 'Taro', model: 'QZ19', sku: 'DE-QZ19',
  name: 'Taro Weatherproof Speakers (Pair)', category: 'Audio' };
const jacks = { ...speakers, id: 'prod-MY4', model: 'MY4', sku: 'DE-MY4', name: 'Taro Wiring Jacks (8-Pack)' };

// Exercise the same catalog, evidence and quantity checks as a correction,
// with a local synthetic stock row and no provider or database connection.
async function sales(product: typeof speakers, transcript: string, rows: [number, string, string[]?][]) {
  const entry = { ...product, unit: 'Each', supplier: 'Test', priceCents: 14000, costCents: 7000,
    labor: 0, image: '', coreImage: null, active: true, discontinued: false, pricingStatus: 'verified', taxable: true };
  const db = { execute: async () => ({ rows: [entry] }), select: () => ({ from: async () => [] }) };
  const opts = { db, transcript, standards: {}, apiKey: '', rulesText: '', signal: new AbortController().signal,
    onUsage: async () => { throw new Error('Unexpected model use'); } } as unknown as EstimateOptions;
  const prior = { plan: { title: 'Test', summary: 'Test', scope: 'Test', assumptions: [], lines: [], rooms: [],
    openQuestions: [], labor: [], finished: false }, evidence: [], searches: [] } as EstimatePass;
  const items = rows.map(([quantity, room, citations = ['[1]']]) => ({
    productId: product.id, quantity, room, citations, basis: 'requested' as const, system: 'Audio', reason: '',
  }));
  return (await verifySpecialtyMatches(opts, prior, [{ ...product, preferredFor: [] }], items)).plan;
}

describe('catalog sales units', () => {
  it.each([
    ['Order eight-pack Taro jacks.', 8, 1],
    ['Order two packs of Taro jacks.', 2, 2],
    ['Order two packs of Taro jacks.', 16, 2],
    ['Order two eight-packs of Taro jacks.', 16, 2],
    ['Order two packs of eight Taro jacks.', 16, 2],
    ['Order one hundred and twenty-eight jacks.', 16, 16],
    ['Order nine Taro jacks.', 9, 2],
  ] as const)('uses sale units for %s (reader returned %i)', async (quote, count, expected) => {
    const plan = await sales(jacks, quote, [[count, 'Den']]);
    expect(plan.lines.map(l => l.quantity)).toEqual([expected]);
  });

  it.each([
    ['Order two packs of Taro jacks.', 1],
    ['Order two packs of eight Taro jacks.', 8],
    ['Order a four-pack of Taro jacks.', 1],
    ['Order 4-pack Taro jacks.', 4],
    ['Order one hundred and twenty-eight jacks.', 28],
  ] as const)('holds unsupported counts for %s', async (quote, count) => {
    const plan = await sales(jacks, quote, [[count, 'Den']]);
    expect(plan.lines).toEqual([]);
    expect(plan.openQuestions.join(' ')).toMatch(/packs or pairs/i);
  });

  it('keeps dimensions out of the count and verifies the complete cited sentence', async () => {
    const plan = await sales(speakers, 'Supply four 6-inch weatherproof speakers.', [[4, 'Den', ['weatherproof speakers']]]);
    expect(plan.lines.map(l => l.quantity)).toEqual([2]);
    expect(packagedQuantity({ ...speakers, unit: 'Each' }, 3, ['Order three speakers.'])).toBeNull();
    expect(packagedQuantity({ ...speakers, name: 'Weatherproof Speakers', unit: 'Each' }, 4, ['Order four speakers.'])).toBeUndefined();
  });

  it('uses catalog unit Pair without a redundant name suffix and checks unresolved counts', () => {
    const row = { ...speakers, name: 'Taro Weatherproof Speakers', unit: 'Pair' };
    expect(packagedQuantity(row, 4, ['Order four weatherproof speakers.'])?.sales).toBe(2);
    expect(packagedQuantity(row, 1, ['Order two packs of replacement speakers.'])).toBeNull();
    expect(packagedQuantity({ ...jacks, unit: 'Pack' }, 8, ['Order eight jacks.'])?.sales).toBe(1);
  });

  it('holds a single shared purchase, including a pack of consumables', async () => {
    const rows: [number, string][] = [[1, 'Den'], [1, 'Loft']];
    expect((await sales(speakers, 'Order a pair of speakers split between the den and loft.', rows)).lines).toEqual([]);
    expect((await sales(jacks, 'Order eight jacks, four for the den and four for the loft.', rows)).lines).toEqual([]);
    const mixed = 'Order a pair of speakers in the den and keep the existing cameras.';
    expect((await sales(speakers, mixed, rows)).lines).toEqual([]);
  });

  it('holds one proposed row when another purchase would be lost', async () => {
    const order = 'Order two speakers in the den, two in the loft.';
    expect((await sales(speakers, order, [[2, 'Den']])).lines).toEqual([]);
    expect((await sales(speakers, order, [[2, 'Den'], [2, 'Loft']])).lines.map(l => l.quantity)).toEqual([1, 1]);
    const extra = 'Order eight Taro jacks plus eight more Taro jacks.';
    expect((await sales(jacks, extra, [[8, 'Den']])).lines).toEqual([]);
  });

  it('preserves independent quantities and reconciles room splits with an explicit total', async () => {
    const rows: [number, string][] = [[2, 'Den'], [4, 'Loft']];
    const split = 'Order six speakers, two for the den and four for the loft.';
    expect((await sales(speakers, split, rows)).lines.map(l => l.quantity)).toEqual([1, 2]);
    expect((await sales(speakers, split.replace('six', 'eight'), rows)).lines).toEqual([]);
    const separate = 'Order two packs of jacks for the den. Order three packs of jacks for the loft.';
    const plan = await sales(jacks, separate, [[2, 'Den', ['[1]']], [3, 'Loft', ['[2]']]]);
    expect(plan.lines.map(l => l.quantity)).toEqual([2, 3]);
  });
});
