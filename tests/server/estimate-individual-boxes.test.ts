import { expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { estimateAI } from '../../server/proposals/consultations/estimate-ai';
import { selectStandards } from '../../server/proposals/consultations/standards-library';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const box = {
  id: 'hw', name: 'Horizon Electrical Box', sku: 'XZ-700', model: 'XZ-700', manufacturer: 'Horizon',
  category: 'Hardware', unit: 'Each', priceCents: 4000, costCents: 3000, labor: 0.25,
  active: true, discontinued: false, pricingStatus: 'verified', image: '', taxable: true, supplier: 'maker',
};
async function order(change: Partial<typeof box>, quantity?: number, text?: string) {
  const product = { ...box, ...change };
  const db = { execute: async () => ({ rows: [product] }) } as unknown as Db;
  const transcript = text ?? 'Supply three ' + product.sku + ' for the Library.';
  const { plan } = await estimateAI({
    transcript, db, apiKey: '', rulesText: '', standards: selectStandards(transcript), blind: true,
    signal: AbortSignal.timeout(5000), onUsage: async () => { throw new Error('Offline'); },
    rehearsal: () => ({
      title: 'Library', summary: 'Library equipment.', scope: 'Update the wiring.', questions: [], assumptions: [],
      options: [], requirements: [], clientInstallations: [], prewire: [], laborEvidence: [], searches: [],
      items: quantity ? [{ productId: product.id, room: 'Library', system: 'Hardware', quantity, basis: 'requested',
        citations: ['[1]'], reason: '' }] : [],
    }),
  });
  return plan.lines.map(line => [line.sku, line.quantity, line.priceCents, line.laborHoursPerUnit]);
}
it.each(['Wall Box', 'Junction Box (Black)', 'Conduit Box', 'Electrical Box', 'Back Box', 'In-Wall Media Box'])(
  'recognizes a complete catalog order of individually sold hardware, %s', async name => {
    for (const first of [undefined, 1, 3]) {
      expect(await order({ name: 'Horizon ' + name }, first)).toEqual([['XZ-700', 3, 4000, 0.25]]);
    }
  },
);
it.each([
  { unit: 'Pack' }, { unit: 'Carton' }, { sku: 'XZ-700-6PK' }, { model: 'XZ-700, box of 6' },
  { model: 'XZ-700 (Pair)' }, { model: 'XZ-700, 3 pieces' }, { name: 'Horizon Outlet Box (Qty 10)' },
])('requires a known selling unit for %j', async change => {
  for (const first of [undefined, 3]) expect(await order(change,first)).toEqual([]);
});
it.each(['Box of Terminations', 'Cable Box', 'Wall Box Kit', 'Junction Box Set', 'Conduit Box (5-Pack)'])(
  'does not infer individual pieces from a package or unclear label, %s', async name => {
    expect(await order({ name: 'Horizon ' + name })).toEqual([]);
  },
);
it.each(['Skip all three XZ-700 for the Library.', 'Quote three XZ-700 as an option for the Library.',
  'The customer will supply three XZ-700 for the Library.'])(
  'keeps exclusions intact, %s', async text => {
    expect(await order({}, undefined, text)).toEqual([]);
  },
);
