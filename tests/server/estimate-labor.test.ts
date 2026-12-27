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
  const tilt = () => ({ ...part('Premium Tilt TV Mount', 1, 1), room: 'Lounge' });
  const owned =
    'Lounge, hang their existing fifty-five. Family has the Apple TV 4K. I’ll hook it up and set the Apple remote for power and volume.';
  const requested = 'Mount their 55-inch TV in the lounge. Connect the spare Apple TV 4K.';
  it('credits the tilt mount once and allows setup of supplied equipment without assigning an unverified SKU', () => {
    const p = plan([tilt()]);
    const labor = estimateLabor(p, history, owned, requested);
    expect(labor).toMatchObject([
      { hours: 0.5, credit: 1 },
      { hours: 0.58, credit: 0 },
    ]);
    expect(estimateLabor(p, history, owned, requested)).toEqual(labor);
    expect(p.lines).toEqual([tilt()]);
    expect(p.finished).toBe(false);
    expect(p.openQuestions.join(' ')).toContain('Verify supplied equipment models');
    expect(estimateLabor(p, history, owned + ' Skip the player installation.', requested)).toEqual([]);
    expect(p.labor).toEqual([]);
  });
  it.each([
    ['Keep their existing 55 in the lounge.', requested],
    [owned.replace('Lounge', 'Office'), requested],
    [owned.replace('hang', 'maybe hang'), requested],
    [owned.replace('hang', 'can you hang') + '?', 'Confirm the quote.'],
    ['I’ll hang my existing 55 in the lounge.', requested],
    [owned + ' The electrician will handle the TV.', requested],
    [owned + ' Do not hang the TV.', requested],
    [owned + ' The order is supply only.', requested],
    [owned.replace('fifty-five', '85'), requested.replace('55', '85')],
    [owned, requested.replace('55', '50')],
    [owned, requested.replace('lounge', 'office')],
    [owned, 'No work.'],
  ])('does not extrapolate from ambiguous or excluded work in %s', (spoken, scope) => {
    expect(estimateLabor(plan([tilt()]), history, spoken, scope)).toEqual([]);
  });
  it('requires an affirmative setup commitment and a single unambiguous installation', () => {
    for (const spoken of [owned.split(' I’ll')[0], owned.replace('Apple TV 4K', 'Apple TV 4K remote')])
      expect(estimateLabor(plan([tilt()]), history, spoken, requested)).toMatchObject([{ hours: 0.5 }]);
    const mixed = plan([tilt(), { ...part('55-inch TV', 1, 1), clientSupplied: true, room: 'Lounge' }]);
    expect(estimateLabor(mixed, history, owned, requested)).toEqual([]);
    expect(mixed.lines.map((l) => l.laborHoursPerUnit)).toEqual([1, 1]);
    expect(mixed.labor).toEqual([]);
    expect(estimateLabor(plan([tilt(), tilt()]), history, owned, requested)).toEqual([]);
    const manual = plan([tilt()]);
    manual.labor.push({ key: 'manual', description: 'Install their TV and player', hours: 1, room: '', note: '' });
    expect(estimateLabor(manual, history, owned, requested)).toEqual([]);
    expect(manual.labor).toHaveLength(1);
  });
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

  it('reports historical wiring rates without changing the current route estimate', () => {
    const wiring = { median: 1, low: 0.9, high: 1.1, samples: 2 };
    const quote = (patch = {}) => estimateLabor(plan(), { ...history, wiring: { ...wiring, ...patch } }, 'Retrofit')[0];
    expect(quote()).toEqual(estimateLabor(plan(), history, 'Retrofit')[0]);
    expect(quote().hours).toBe(4.6);
    expect(quote().basis).not.toContain('median');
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

  it('keeps catalog setup times without adding separate rack, alarm, network or display minimums', () => {
    const p = plan([
      part('12U Equipment Rack', 1, 1.5),
      part('Vented Panel', 1, 0.25),
      part('Alarm Panel', 1, 0.5),
      part('Contact Sensor', 2, 0.25),
      part('PoE Switch', 1, 0.5),
      part('TV Mount', 1, 0.5),
      part('OLED TV', 1, 0.75),
    ]);
    const before = structuredClone(p.lines);
    expect(estimateLabor(p, history, '')).toEqual([]);
    expect(p.lines).toEqual(before);
    expect(p.labor).toEqual([]);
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

describe('provisional network allowances on new estimates', () => {
  function network(rooms: string[]) {
    const p = plan(rooms.map((room, i) => ({ ...part('Wireless access point', 1, 0.5), key: 'ap' + i, room })));
    p.prewire = [];
    return p;
  }
  const existing = {
    room: 'Den',
    endpoint: 'ap',
    status: 'reuse',
    locations: 1,
    cablesPerLocation: 1,
    path: '',
    access: 'unknown',
    transition: false,
    cuts: false,
    evidence: 'Reuse existing cable in the Den.',
  } as const;
  const unknown = {
    ...existing,
    status: 'unknown' as const,
    evidence: 'Verify cable access.',
    locations: null,
    cablesPerLocation: null,
  };
  it('uses one assumed drop per uncovered access point, with a client disclosure and no mutation of evidence', () => {
    const p = network(['Office', 'Living', 'Loft', 'Library']);
    p.prewire = [
      { ...unknown, room: 'Office' },
      { ...unknown, room: 'Living' },
    ];
    p.scope = 'Install network and pull four Ethernet cables.';
    const original = structuredClone(p.prewire);
    const transcript = 'Four access points. This is a finished home.';
    const tasks = estimateLabor(p, history, transcript);
    expect(tasks[0]).toMatchObject({ newRuns: 4, provisionalRuns: 4, hours: 4.6, credit: 0 });
    expect(p.assumptions.join(' ')).toMatch(/4 cables/);
    expect(p.prewire).toEqual(original);
    expect(p.scope).toContain('4 cable runs are provisional');
    expect(p.labor[0].note).toContain('4 cable runs are provisional');
    expect(p.finished).toBe(false);
    const copy = structuredClone(p);
    expect(estimateLabor(p, history, transcript)).toEqual(tasks);
    expect(p).toEqual(copy);
  });
  it('avoids double counting a confirmed bundle, reuse, work by others and generic allocations', () => {
    const p = network(['Den', 'Office', 'Room A', 'Room B', 'Loft']);
    p.prewire = [
      existing,
      { ...existing, room: 'Office', status: 'others', evidence: 'Builder wires Office.' },
      {
        ...existing,
        status: 'new',
        room: 'Room A',
        access: 'open',
        cablesPerLocation: 2,
        evidence: 'Pull two cables together to Room A.',
      },
      { ...existing, status: 'new', room: '', access: 'open', endpoint: 'data', evidence: 'Run an extra cable.' },
    ];
    const cable = estimateLabor(
      p,
      history,
      'New construction. Reuse existing cable in the Den. Builder wires Office.',
    )[0];
    expect(cable).toMatchObject({ newRuns: 4, provisionalRuns: 1, hours: 2.05 });
    expect(cable.basis).toContain('Loft');
  });
  it('can infer an uncertain pull while keeping a room-specific reuse decision', () => {
    const p = network(['Den', 'Loft']);
    const task = estimateLabor(
      p,
      history,
      'Reuse existing wiring in the Den. We are unsure whether existing cables in the Loft can be used.',
    )[0];
    expect(task).toMatchObject({ newRuns: 1, provisionalRuns: 1, hours: 0.85 });
    expect(task.basis).toContain('Loft');
    expect(task.basis).not.toContain('Den');
  });
  it.each([
    "It isn't a big deal for running cable later.",
    'It will be easy to pull more cable later.',
    'We are already running cable in this part of the building.',
    "We don't want to see wires. No cables showing.",
  ])('keeps provisional work when there is no explicit deferral or reuse in %s', (text) => {
    const p = network(['Loft', 'Hall']);
    expect(estimateLabor(p, history, text)[0]).toMatchObject({ newRuns: 2, provisionalRuns: 2 });
    expect(p.finished).toBe(false);
  });
  it.each([
    'We will run the cable later.',
    'It is easy to pull more cable later, so no new pulls.',
    'All the cables are deferred.',
    'We already ran the cable.',
    'Existing CAT6 is in place.',
    'We already have wiring.',
    'Use existing wiring.',
    'No new cable runs.',
    'Wiring by others.',
    'The electrician will wire the access points.',
    'Owner will pull the Cat6.',
    'No new pulls.',
    'All rooms are prewired.',
    'Wireless backhaul.',
    'Swap the old access points.',
    'No installation.',
    'Supply only.',
  ])('does not assume uncovered work for %s', (text) => {
    const p = network(['Loft', 'Hall']);
    expect(estimateLabor(p, history, text).some((t) => t.newRuns)).toBe(false);
    expect(p.labor).toEqual([]);
  });
  it('keeps labor separate from box counts and credits reviewed termination work once', () => {
    const p = network(['Bath', 'Den']);
    p.lines.push(part('CAT6 cable', 8, 0.01), part('CAT6 keystone', 2, 0.1));
    p.labor.push({ description: 'Pull cable', key: 'manual', room: '', note: '', hours: 0.5 });
    expect(estimateLabor(p, history, 'Open studs')[0]).toMatchObject({
      hours: 0.5,
      credit: 0.7,
      newRuns: 2,
      provisionalRuns: 2,
    });
  });
  it('never charges for accessories, mesh nodes or battery cameras', () => {
    const p = plan([
      part('Mesh access point', 2, 0.5),
      part('Wireless IP Camera', 1, 1),
      part('Access point mount', 4),
      part('Access point injector', 4),
    ]);
    p.prewire = [];
    expect(estimateLabor(p, history, 'Install equipment.').some((t) => t.newRuns)).toBe(false);
  });
  it('does not use raw transcript snippets in the client-facing allowance', () => {
    const p = network(['Hall']);
    p.prewire = [{ ...unknown, room: 'Hall', access: 'blocked', evidence: 'Private client comment.' }];
    expect(estimateLabor(p, history, 'Verify Hall.')[0]).toMatchObject({ newRuns: 1, provisionalRuns: 1, hours: 1.15 });
    expect([p.summary, p.scope, ...p.assumptions, p.labor[0].note].join(' ')).not.toMatch(/Private client/);
  });
  it('removes unpriced wiring promises when the allowance is held for possible double billing', () => {
    const p = network(['Office', 'Library']);
    p.scope = 'Configure Wi-Fi. Pull new Cat 6 cable to the access points.';
    p.labor.push({ key: 'manual', room: '', hours: 2, description: 'General installation', note: '' });
    estimateLabor(p, history, 'Open studs');
    expect(p.scope).toEqual('Configure Wi-Fi.');
    expect(p.openQuestions.join(' ')).toContain('Reconcile unpriced wiring');
    expect(p.assumptions.join(' ')).not.toContain('Provisional wiring allowance');
    expect(p.labor).toHaveLength(1);
  });
});

it('matches wired camera and AP product families without pulling for adjacent accessories', () => {
  const p = plan([
    part('UniFi U7 Pro', 1, 0.5),
    part('UniFi G6 Pro Turret', 2, 0.75),
    part('UniFi G6 Pro Turret Junction Box'),
    part('UniFi U7 Pro cover'),
  ]);
  p.prewire = [];
  expect(estimateLabor(p, history, 'New construction before drywall.')[0]).toMatchObject({
    newRuns: 3,
    provisionalRuns: 3,
    hours: 1.8,
  });
});

it('flags a higher scope count without turning model text into additional paid runs', () => {
  const p = plan([{ ...part('Access point', 2, 0.5), room: 'Hall' }]);
  p.prewire = [];
  p.scope = 'Configure the network. Pull four new Cat 6 cables.';
  const task = estimateLabor(p, history, 'Keep the existing cable box. Add two access points.')[0];
  expect(task.newRuns).toBe(2);
  expect(p.scope).not.toContain('four');
  expect(p.scope).toContain('Configure the network');
  expect(p.openQuestions.join(' ')).toContain('Reconcile unpriced wiring');
});

it('does not mistake the cable category for the number of runs', () => {
  const p = plan([{ ...part('Access point', 1, 0.5), room: 'Loft' }]);
  p.prewire = [];
  p.scope = 'Route Cat 6 cable to the loft.';
  estimateLabor(p, history, 'Add one access point.');
  expect(p.scope).toContain('Route Cat 6 cable');
  expect(p.openQuestions.join(' ')).not.toContain('Reconcile unpriced wiring');
});

describe('full rack assembly is separate from fitting components',()=>{
  it.each(['Amplifier Rack Kit', 'Rack Battery Backup (2U)','Battery Backup for Rack','Rack Amplifier','1U Rack Digital Mixer','X2 Rack Encoder','Control 1 Rack Kit (1U)','Rack-mount receiver','Vertical Patch Panel Rack','Wall Rack Fan','Rack Vented Panel','Rack Screws','Rack Door','Shelf for 27U Rack'])(
    'keeps only its own device time for %s',name=>{
      const p=plan([part(name,1,.25)]);
      estimateLabor(p,history,'');
      expect(p.labor.filter(l=>l.key==='task-rack')).toEqual([]);
      expect(p.lines[0].laborHoursPerUnit).toBe(.25);
    });
  it.each(['12U Equipment Rack','24U Floor Rack with Fans', '24U Wall Mount Rack','6U Open Wall Rack','Slide-out Rack','Wall Rack System'])(
    'uses the recorded assembly time for %s',name=>{
      const p=plan([part(name,1,.25),part('Rack Battery Backup',1,.5)]);
      estimateLabor(p,history,'');
      expect(p.labor).toEqual([]);
      expect(p.lines.map(l=>l.laborHoursPerUnit)).toEqual([.25,.5]);
    });
  it('raises a pricing check on a mount with full assembly hours without deleting its allowance',()=>{
    const p=plan([part('Amp Rack Mount',2,4)]);
    estimateLabor(p,history,'');
    expect(p.labor).toHaveLength(0);
    expect(p.lines[0].laborHoursPerUnit).toBe(4);
    expect(p.openQuestions.join(' ')).toContain('does not duplicate rack assembly');
  });
});
