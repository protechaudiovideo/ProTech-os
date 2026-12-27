import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { selectStandards } from '../../server/proposals/consultations/standards-library';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';
import { catalogConflict, conflictingCableLength } from '../../server/proposals/consultations/catalog-integrity';
import { catalog } from '../../server/proposals/consultations/openai-draft';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

it.each([
  ['Atlas Optical Cable (6 ft)', 'AT-10FT-WH', true],
  ['Oak Power Cord (10ft)', 'IEC-12ft', true],
  ['Atlas Optical Lead (1.5 m)', 'OPT-3M', true],
  ['Atlas Optical Cable (1,000 ft)', 'AT-1000FT', false],
  ['Atlas Optical Cable (6 ft)', 'AT-6.0FT-WH', false],
  ['Atlas Optical Cable (1.5 m)', 'OPT-1.5M', false],
  ['Atlas Optical Cable (6.5 ft)', 'AT-2M', false],
  ['Atlas Optical Cable (10 ft)', 'AT-3', false],
  ['Atlas Optical Cable (6 ft)', 'AT-3FT-6FT', false],
  ['Atlas Optical Cable (6 ft)', 'AT-3FM', false],
  ['Atlas Extender (160 ft)', 'AT-10FT', false],
  ['Atlas Cable Kit (6 ft)', 'AT-10FT', false],
  ['Atlas Optical Cable', 'AT-10FT', false],
] as const)('checks explicit stock dimensions for %s and %s', (name, sku, conflict) => {
  expect(conflictingCableLength({ name, sku })).toBe(conflict);
});

it.each([['AT-12FT', false], ['AT-6FT', true]] as const)(
  'keeps %s visible for review and requires agreement before charging it',
  async (sku, billable) => {
    const product = {
      id: 'a', name: 'Atlas Optical Cable (6 ft)', manufacturer: 'Atlas', sku, model: 'Optical Cable (6 ft)',
      category: 'Cables', supplier: 'maker', unit: 'Each', pricingStatus: 'verified', priceCents: 2000,
      costCents: 1200, taxable: true, labor: 0, active: true, discontinued: false, image: '',
    };
    const db = { execute: async () => ({ rows: [product] }) } as unknown as Db;
    const transcript = 'Supply one Atlas Optical Cable (6 ft) for the Office.';
    const draft = {
      title: 'Audio', summary: 'Office audio.', scope: 'Install requested equipment.', questions: [], assumptions: [],
      items: [{ productId: product.id, room: 'Office', system: 'Audio', quantity: 1,
        basis: 'requested', citations: ['[1]'], reason: '' }],
    };
    const fetch = vi.fn(async () => Response.json({
      status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(draft) }] }],
      usage: { input_tokens: 20, output_tokens: 10 },
    }));
    const { plan } = await estimateAI({
      db, transcript, standards: selectStandards(transcript), apiKey: 'fake', signal: AbortSignal.timeout(5000), fetch, rulesText: '', onUsage: async () => {},
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(plan.lines.map(l => l.sku)).toEqual(billable ? [sku] : []);
    expect(plan.openQuestions.some(q => q.includes('conflicting lengths') && q.includes('Atlas'))).toBe(!billable);
    expect((await catalog(db, [sku.toLowerCase()], false, true, true)).has(product.id)).toBe(billable);
  },
);

it('compares verified stock details with both labels and unblocks corrected records', () => {
  const unit = {manufacturer:'Episode', name:'All Weather 6" Speaker', model:'CORE 3 (Pair)', sku:'ES-CORE-38-AWIC'};
  expect(catalogConflict(unit)).toContain('8 inches');
  expect(catalogConflict({...unit,name:'8-inch speaker',model:'6" CORE speaker'})).toContain('8 inches');
  expect(catalogConflict({...unit,name:'8-inch speaker'})).toBeUndefined();
  expect(catalogConflict({...unit,sku:'ES-CORE-36-AWIC'})).toBeUndefined();
  expect(catalogConflict({...unit,manufacturer:'Other'})).toBeUndefined();
  const channel = {manufacturer:'Control4', name:'Channel (10-pack)', model:'Universal', sku:'C4-LEEL5-U-3F'};
  expect(catalogConflict(channel)).toContain('5 per pack');
  expect(catalogConflict({...channel,name:'Channel (5-pack)'})).toBeUndefined();
});
