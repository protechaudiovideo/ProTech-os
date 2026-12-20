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
    expect(task[0]).toMatchObject({ hours: 4.6, credit: 0 });
    expect(p.labor).toHaveLength(1);
    expect(p.labor[0].hours).toBe(4.6);
    expect(estimateLabor(p, history, 'Retrofit in a finished home')).toEqual(task);
    expect(p.labor).toHaveLength(1);
    expect(p.openQuestions).toHaveLength(2);
    expect(estimateLabor(plan(), history, 'Open studs')[0].hours).toBe(2.4);
    expect(estimateLabor(plan(), history, 'Open studs and finished walls')[0].hours).toBe(3.4);
  });

  it('uses stable per-run medians and rejects sparse, mixed and outlier samples', () => {
    const wiring = { median: 1, low: 0.9, high: 1.1, samples: 2 };
    const quote = (patch = {}) => estimateLabor(plan(), { ...history, wiring: { ...wiring, ...patch } }, 'Retrofit')[0];
    expect(quote().hours).toBe(4);
    expect(quote().basis).toContain('median of 2');
    expect(quote({ samples: 1 }).hours).toBe(4.6);
    expect(quote({ high: 2.5 }).hours).toBe(4.6);
    const lines = plan().lines.map((l) => ({ ...l, laborHours: l.laborHoursPerUnit }));
    expect(historicalWiringRate(lines, [{ name: 'Whole project', quantity: 50 }])).toBeNull();
    expect(historicalWiringRate(lines, [{ name: 'Data cable runs', quantity: 4 }])).toBe(1);
    expect(
      historicalWiringRate(
        [...lines, { ...part('Speaker'), laborHours: 1 }],
        [{ name: 'Data cable runs', quantity: 4 }],
      ),
    ).toBeNull();
  });

  it('does not double count existing cabling work or unmatched manual labor', () => {
    const p = plan();
    p.labor.push({ description: 'Wiring', key: 'prior', note: '', hours: 5, room: '' });
    expect(estimateLabor(p, history, 'Retrofit')[0]).toMatchObject({ hours: 0, credit: 5 });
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

describe('prewire routes', () => {
  const route = {
    room: 'Loft',
    endpoint: 'ap',
    status: 'new',
    locations: 1,
    cablesPerLocation: 1,
    path: 'riser',
    access: 'attic',
    transition: false,
    cuts: false,
    evidence: 'Pull one line.',
  } as const;

  it('counts shared access once and keeps all branches and cable ends', () => {
    const p = plan();
    p.prewire = [
      { ...route, locations: 2, cablesPerLocation: 2 },
      { ...route, room: 'Office' },
      { ...route, room: 'Kitchen', status: 'reuse' },
      { ...route, room: 'Patio', status: 'others' },
    ];
    const [t] = estimateLabor(p, history, '');
    expect(t).toMatchObject({ newRuns: 5, hours: 2.15, credit: 0 });
    expect(t.basis).toContain('1.25 for termination');
    expect(t.basis).not.toContain(route.evidence);
    expect(p.lines[1]).toMatchObject({ laborHoursPerUnit: 0, priceCents: 500, costCents: 200, quantity: 2 });
    expect(estimateLabor(p, history, '')[0]).toEqual(t);
    expect(p.assumptions).toHaveLength(1);
    p.prewire[1].path = 'second riser';
    expect(estimateLabor(p, history, '')[0]).toMatchObject({ newRuns: 5, hours: 2.6 });
  });

  it('holds missing locations, excluded work and unresolved routes without reverting to the device count', () => {
    for (const r of [
      { ...route, locations: null },
      { ...route, status: 'unknown' as const },
      { ...route, status: 'others' as const },
      { ...route, status: 'reuse' as const },
    ]) {
      const p = plan();
      p.prewire = [r];
      expect(estimateLabor(p, history, 'Pull four cables.').some((t) => t.newRuns)).toBe(false);
      expect(p.labor).toHaveLength(0);
    }
  });

  it.each(['Supply only', 'No new wiring', 'Wiring by others'])(
    'keeps material prices but drops placeholder time for %s',
    (text) => {
      const p = plan([
        part('Speaker Wire', 10, 0.01),
        part('Cat 6 cable', 5, 0.01),
        part('Cat 6 Patch Cable', 2, 0.01),
        part('LED Cable', 20, 0.01),
        part('RG6 Coaxial Cable', 2, 0.01),
      ]);
      estimateLabor(p, history, text);
      expect(p.lines.map((l) => l.laborHoursPerUnit)).toEqual([0, 0, 0.01, 0, 0]);
      expect(p.lines.every((l) => l.priceCents === 500)).toBe(true);
      expect(p.labor).toHaveLength(0);
    },
  );
  it('does not use speaker wire to infer access point drops', () => {
    const p = plan([part('Access Point', 3, 0.5), part('Speaker Wire', 2, 0.01)]);
    expect(estimateLabor(p, history, '').find((t) => t.newRuns)).toBeUndefined();
  });
  it('credits reviewed routing hours and termination labor once', () => {
    const p = plan([part('Cat 6 Cable', 1, 1), part('Cat6 keystone', 2, 0.1)]);
    p.prewire = [{ ...route, locations: 2, access: 'finished', path: '' }];
    expect(estimateLabor(p, history, '')[0]).toMatchObject({ hours: 1.1, credit: 1.2 });
  });

  const scenarios = [
    ['New construction before drywall', 2.4],
    ['Existing home, open attic with ceiling access', 3.4],
    ['Existing home, finished basement and no attic access, need to cut drywall', 4.6],
    ['Existing home, first floor wall to ceiling', 4.6],
    ['Townhouse with no basement and no attic', 4.6],
    ['Unfinished basement and unfinished attic', 3.4],
    ['Existing home, two drops to each location', 5.6],
    ['Reuse existing wiring', 0],
    ['Existing home, reuse existing wiring for two and run two new cables', 2.3],
  ] as const;
  for (const device of ['Access Point', 'In-wall touchscreen', 'Television']) {
    it.each(scenarios)(device + ' handles %s', (text, expected) => {
      const p = plan([part(device, 4, 0.5), part('Cat6 cable box', 1, 0.01)]);
      const tasks = estimateLabor(p, history, text);
      expect(tasks.find((t) => t.newRuns)?.hours ?? 0).toBe(expected);
      expect(p.lines[0].laborHoursPerUnit).toBe(0.5);
      expect(p.assumptions.some((a) => a.includes('Patching'))).toBe(expected > 0 && !text.includes('before drywall'));
    });
  }
});
