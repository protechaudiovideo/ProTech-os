import { describe, expect, it } from 'vitest';
import type { EstimateHistory } from '@shared/estimating';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { estimateLabor, historicalWiringRate } from '../../server/proposals/consultations/estimate-labor';

const part = (name: string, quantity = 1, laborHoursPerUnit = 0): DraftLine => ({
  name,
  quantity,
  laborHoursPerUnit,
  key: name,
  sku: name,
  productId: name,
  source: 'pricelist',
  manufacturer: 'Test',
  category: '',
  room: '',
  system: '',
  note: '',
  model: '',
  taxable: true,
  priceCents: 500,
  costCents: 200,
  msrpCents: null,
  imageUrl: '',
});
const plan = (lines: DraftLine[] = [part('Access Point', 4, 0.5), part('Cat 6 Cable', 2, 0.01)]): DraftPlan => ({
  title: '',
  scope: '',
  summary: '',
  rooms: [],
  assumptions: [],
  lines,
  labor: [],
  openQuestions: [],
  finished: true,
});
const history: EstimateHistory = { matches: [], notes: [], adjustments: [], eligible: 0, accessories: [] };

describe('local crew-hour allowances', () => {
  it('prices new routes by endpoints, subtracts line allowances and is idempotent', () => {
    const p = plan();
    const task = estimateLabor(p, history, 'Retrofit in a finished home');
    expect(task[0]).toMatchObject({ hours: 4.58, credit: 0.02 });
    expect(p.labor).toHaveLength(1);
    expect(p.labor[0].hours).toBe(4.58);
    expect(estimateLabor(p, history, 'Retrofit in a finished home')).toEqual(task);
    expect(p.labor).toHaveLength(1);
    expect(p.openQuestions).toHaveLength(2);
    expect(estimateLabor(plan(), history, 'Open studs')[0].hours).toBe(2.38);
    expect(estimateLabor(plan(), history, 'Open studs and finished walls')[0].hours).toBe(3.38);
  });

  it('uses stable per-run medians and rejects sparse, mixed and outlier samples', () => {
    const wiring = { median: 1, low: 0.9, high: 1.1, samples: 2 };
    const quote = (patch = {}) => estimateLabor(plan(), { ...history, wiring: { ...wiring, ...patch } }, 'Retrofit')[0];
    expect(quote().hours).toBe(3.98);
    expect(quote().basis).toContain('median of 2');
    expect(quote({ samples: 1 }).hours).toBe(4.58);
    expect(quote({ high: 2.5 }).hours).toBe(4.58);
    const lines = plan().lines.map((l) => ({ ...l, laborHours: l.laborHoursPerUnit }));
    expect(historicalWiringRate(lines, [{ name: 'Whole project', quantity: 50 }])).toBeNull();
    expect(historicalWiringRate(lines, [{ name: 'Data cable runs', quantity: 4 }])).toBe(1);
    expect(
      historicalWiringRate([...lines, { ...part('Speaker'), laborHours: 1 }], [{ name: 'Data cable runs', quantity: 4 }]),
    ).toBeNull();
  });

  it('does not double count existing cabling work or unmatched manual labor', () => {
    const p = plan();
    p.labor.push({ description: 'Wiring', key: 'prior', note: '', hours: 5, room: '' });
    expect(estimateLabor(p, history, 'Retrofit')[0]).toMatchObject({ hours: 0, credit: 5.02 });
    expect(p.labor).toHaveLength(1);
    p.labor[0].description = 'Full installation';
    expect(estimateLabor(p, history, 'Retrofit')[0].hours).toBe(0);
    expect(p.openQuestions.join(' ')).toContain('Reconcile');
    expect(p.labor).toHaveLength(1);
  });

  it.each([
    'The electrician will run the cable.',
    'Wiring by others.',
    'No new cabling.',
    'Reuse existing cables.',
    'Already wired.',
    'Equipment only.',
  ])('does not add wiring for %s', (text) => {
    const p = plan();
    estimateLabor(p, history, text);
    expect(p.labor).toEqual([]);
  });

  it('excludes accessories, patch cords, and wireless cameras from run counts', () => {
    const p = plan([
      part('IP Camera', 2, 1),
      part('Wireless IP camera', 3),
      part('Access point cover', 3),
      part('Cat 6 Patch Cable', 20),
    ]);
    estimateLabor(p, history, '');
    expect(p.labor).toEqual([]);
    const tasks = estimateLabor(p, history, 'Pull new network cable.');
    expect(tasks[0].basis).toContain('2 assumed network runs');
  });

  it('credits equipment and trim for assembly, programming, network and display tasks', () => {
    const p = plan([
      part('12U Equipment Rack', 1, 1.5),
      part('Vented Panel', 1, 0.25),
      part('Alarm Panel', 1, 0.5),
      part('Contact Sensor', 2, 0.25),
      part('PoE Switch', 1, 0.5),
      part('TV Mount', 1, 0.5),
      part('OLED TV', 1, 0.75),
    ]);
    estimateLabor(p, history, '');
    expect(p.labor.map((l) => l.hours)).toEqual([0.25, 0.25, 0.5, 0.25]);
  });

  it('holds implausibly large tasks for review', () => {
    const p = plan([part('Access Point', 500)]);
    estimateLabor(p, history, 'Pre-wire all floors');
    expect(p.labor).toEqual([]);
    expect(p.openQuestions.join(' ')).toContain('large allowance');
  });
});
