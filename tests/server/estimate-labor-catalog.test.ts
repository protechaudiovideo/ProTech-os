import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { calculateQuote } from '@shared/proposals/calc';
import { linesFromPlan } from '../../server/proposals/consultations/materialize';
import { estimateLabor, prepareCatalogLabor } from '../../server/proposals/consultations/estimate-labor';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
function part(name: string, overrides: Partial<DraftLine> = {}): DraftLine {
  return {
    key: name, name, sku: name, productId: name, source: 'pricelist', category: '', manufacturer: 'Sample',
    model: '', note: '', room: 'Office', system: '', priceCents: 500, costCents: 250, msrpCents: null,
    quantity: 1, taxable: true, imageUrl: '', laborHoursPerUnit: 0, ...overrides,
  };
}
function draft(...lines: DraftLine[]): DraftPlan {
  return {
    title: '', scope: '', summary: '', rooms: ['Office'], assumptions: [], lines, labor: [],
    openQuestions: [], finished: true, prewire: [],
  };
}
function run(plan: DraftPlan, text = 'Install the equipment using existing wiring. No new cable runs.') {
  prepareCatalogLabor(plan, text);
  const tasks = estimateLabor(plan, history, text);
  const lines = linesFromPlan(plan);
  const totals = calculateQuote({
    lines, laborRateCents: 29500, laborCostCents: 0, taxBps: 0, laborTaxBps: 0,
    discountBps: 0, adjustments: [],
  });
  return { tasks, totals, lines };
}

describe('catalog installation and programming are charged once per unit', () => {
  it('prices the recorded split at each rate without a family minimum or a second setup task', () => {
    const plan = draft(
      part('Access point', { quantity: 3, deviceLabor: { installMinutes: 10, programmingMinutes: 5 } }),
      part('PoE switch', { laborHoursPerUnit: 0.5 }),
      part('TV mount', { laborHoursPerUnit: 0.25 }),
      part('TV', { clientSupplied: true, costCents: 0, priceCents: 0, laborHoursPerUnit: 0.25 }),
    );
    for (const pass of [1, 2]) {
      const { tasks, totals, lines } = run(plan);
      expect(tasks, 'pass ' + pass).toEqual([]);
      expect(plan.labor).toEqual([]);
      expect(lines.map((l) => l.laborHours)).toEqual([0.25, 0.5, 0.25, 0.25]);
      expect(totals.hours).toBe(1.75);
      expect(totals.laborCents).toBe(1.5 * 29500 + 0.25 * 15000);
      expect(totals.equipmentCents).toBe(2500);
    }
  });

  it('honors an intentional zero and applies a reviewed driver time only to a fresh selection', () => {
    const driver = { manufacturer: 'Control4', sku: 'Tuya Driver' };
    const exempt = { installMinutes: 0, programmingMinutes: 0 };
    const plan = draft(
      part('Driver', driver),
      part('Driver included with system', { ...driver, deviceLabor: exempt }),
      ...['Camera', 'Alarm panel', 'Access point', 'Rack', 'Contact sensor', 'TV', 'TV mount'].map(
        (name) => part(name, { quantity: 3, deviceLabor: exempt }),
      ),
    );
    const text = 'Use the three tested access point feeds in the office.';
    plan.prewire = [{
      endpoint: 'ap', room: 'Office', status: 'reuse', locations: 3, cablesPerLocation: 1,
      access: 'unknown', cuts: false, transition: false, path: '', evidence: text,
    }];
    const { tasks, totals, lines } = run(plan, text);
    expect(tasks).toEqual([]);
    expect(plan.labor).toEqual([]);
    expect(plan.openQuestions).toEqual([]);
    expect(lines[0].deviceLabor).toEqual({ installMinutes: 0, programmingMinutes: 20 });
    for (const l of lines.slice(1)) expect(l.deviceLabor).toEqual(exempt);
    expect(totals.laborCents).toBe(5000);
  });

  it('removes excluded labor without deleting products or billing stale programming minutes', () => {
    const plan = draft(part('Camera', {
      note: 'Supply only', quantity: 4, laborHoursPerUnit: 1,
      deviceLabor: { installMinutes: 30, programmingMinutes: 30 },
    }));
    const { tasks, totals, lines } = run(plan);
    expect(tasks).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0].deviceLabor).toBeUndefined();
    expect(totals.equipmentCents).toBe(2000);
    expect(totals.laborCents).toBe(0);
  });
});
