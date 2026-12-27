import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { articleIndex } from '../../server/proposals/consultations/catalog-orders';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';
import { selectStandards } from '../../server/proposals/consultations/standards-library';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const amplifier = (sku: string, watts: number) => ({
  id: sku, manufacturer: 'Horizon', name: 'Horizon ' + watts + ' W Zone Amplifier',
  sku, model: 'Zone Amplifier (' + watts + 'W)', category: 'Amplifiers', unit: 'Each',
  priceCents: watts * 1000, costCents: watts * 500, taxable: true, labor: 1,
  active: true, discontinued: false, pricingStatus: 'verified', supplier: 'Factory', image: '',
});
const large = amplifier('HZ-AMP++', 180), small = amplifier('HZ-AMP', 90);
const stock = [large, small];
async function purchase(transcript: string, heard?: typeof small) {
  const db = { execute: async () => ({ rows: stock }) } as unknown as Db;
  const draft = {
    title: 'Library', summary: 'Library equipment.', scope: 'Update the library audio.', questions: [], assumptions: [],
    options: [], requirements: [], clientInstallations: [], prewire: [], laborEvidence: [], searches: [],
    items: heard ? [{ productId: heard.id, room: 'Library', system: 'Audio', quantity: 1, basis: 'requested',
      citations: ['[1]'], reason: '' }] : [],
  };
  const { plan } = await estimateAI({
    db, transcript, apiKey: '', rulesText: '', standards: selectStandards(transcript), blind: true,
    rehearsal: () => draft, signal: AbortSignal.timeout(5000), onUsage: async () => { throw new Error('Offline'); },
  });
  return plan.lines.map(line => [line.sku, line.quantity, line.priceCents]);
}

it.each([
  ['HZ-AMP++', large], ['HZ-AMP', small], ['Horizon HZ-AMP++', large],
  ['Horizon 180-watt Zone Amplifier', large], ['Horizon 90W Zone Amplifier', small],
  ['Zone Amplifier (180W)', large], ['Zone Amplifier (90 watts)', small],
] as const)('requires the whole identifier or rated label for %s', async (name, expected) => {
  for (const heard of [large, small, undefined]) {
    expect(await purchase('Order one ' + name + ' for the Library.', heard)).toEqual([[expected.sku, 1, expected.priceCents]]);
  }
});

it.each(['HZ-AMP+', 'Horizon HZ-AMP+++', 'Horizon 120 watt Zone Amplifier', 'Zone Amplifier (120W)'])(
  'does not substitute a neighboring rating or suffix for %s', async name => {
    for (const heard of stock) expect(await purchase('Supply one ' + name + ' for the Library.', heard)).toEqual([]);
  },
);

it('never infers an exact code from partial or re-spaced punctuation', () => {
  const identify = articleIndex(stock);
  for (const words of ['HZ', 'HZ-AM', 'HZ AMP', 'HZ-AMP ++', 'HZ-AMP++ kit', 'HZ-AMP++ or HZ-AMP', '180 Watts'])
    expect(identify(words)?.products ?? []).toEqual([]);
  const other = { ...large, id: 'other', manufacturer: 'Sunrise' };
  expect(articleIndex([...stock, other])('HZ-AMP++')?.products).toHaveLength(2);
  expect(articleIndex([...stock, other])('Horizon HZ-AMP++')?.products).toEqual([large]);
});

it.each(['Cancel that order.', 'Actually do not order that.', 'I will buy it myself.'])(
  'an immediate withdrawal still overrides a literal stock code, %s', async reply => {
    for (const heard of [large, small, undefined])
      expect(await purchase('Supply one HZ-AMP++ for the Library.\n' + reply, heard)).toEqual([]);
  },
);
it('does not transfer a rejection of another subject to the ordered equipment', async () => {
  expect(await purchase('Order one HZ-AMP for the Library.\nDo not order that window shade.', large))
    .toEqual([[small.sku, 1, small.priceCents]]);
});
