import { describe, expect, it } from 'vitest';
import { isBulkWire } from '@shared/proposals/bulk-wire';
import { laborHundredths } from '@shared/proposals/money';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import {
  estimateLabor, historicalWiringRate, prepareCatalogLabor, wiringDemand,
} from '../../server/proposals/consultations/estimate-labor';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };

function part(name: string, quantity: number, laborHoursPerUnit: number, room = 'Office'): DraftLine {
  return {
    name, quantity, laborHoursPerUnit, room, source: 'pricelist', productId: name, key: name + room,
    sku: name, model: '', note: '', system: '', category: '', manufacturer: '',
    priceCents: 2500, costCents: 1400, msrpCents: null, taxable: true, imageUrl: '',
  };
}
function drop(locations = 1, room = 'Office'): PrewireRoute {
  return {
    room, locations, status: 'new', endpoint: 'data', access: 'open', cuts: false,
    transition: false, path: '', cablesPerLocation: 1,
    evidence: 'Pull ' + locations + ' separate Cat6 cables before drywall in the ' + room + '.',
  };
}
function plan(lines: DraftLine[], prewire: PrewireRoute[] = []): DraftPlan {
  return {
    title: '', summary: '', scope: '', assumptions: [], rooms: [], finished: true,
    lines, labor: [], prewire, openQuestions: [],
  };
}
function hours(p: DraftPlan) {
  return (
    p.lines.reduce((n, l) => n + laborHundredths(l.quantity, l.laborHoursPerUnit), 0) +
    p.labor.reduce((n, l) => n + Math.round(100 * l.hours), 0)
  ) / 100;
}
function run(p: DraftPlan, text = p.prewire!.map(r => r.evidence).join(' ')) {
  prepareCatalogLabor(p, text);
  return estimateLabor(p, history, text);
}

describe('flat crew allowance for installed routes', () => {
  it.each([
    'CAT6 riser 1000 FT', '14/2 speaker 500 feet', '22/4 alarm wire per foot',
    'Coax RG-6/U 1,000 ft', 'Boxes of Cat 6', 'Cat 6A UTP Plenum', 'Lutron shade cable',
    'Direct-burial speaker wire', 'Cat6 cable cut length 65 ft', 'CAT6 305m', '500 ft fiber optic spool',
  ])('identifies stock by name — %s', (name) => expect(isBulkWire({ name })).toBe(true));

  it.each([
    'Cat6 ethernet cable 6 ft', 'Cable pull tape 500 ft', 'RJ45 CAT6 connectors (1000 pieces)',
    '2m RCA cable', 'Unloaded keystone patch panel', 'Speaker back box', 'Cable box receiver',
    'CAT6 installer tool kit', 'Cable tester', '3 ft speaker cable', 'Cat6 coupler',
    'High speed 10 m in-wall HDMI', '250 foot pre-terminated Cat6 cable', 'Surface mount box',
    'Bulk cable dispenser', 'CAT6 cable crimper', 'In-wall cable kit', 'Alarm wire labels (box)',
  ])('preserves unrelated accessories or finished leads — %s', (name) =>
    expect(isBulkWire({ name, category: 'Wire and Cable' })).toBe(false));

  it.each(['SP-142-500-BLK', 'NST-CAT6PL-1000-WHT', 'SB-222PL-SLD-500-WH'])(
    'recognizes catalog stock even if its name is abbreviated — %s',
    (sku) => expect(isBulkWire({ name: 'White', sku })).toBe(true),
  );

  it.each([1, 4, 6, 1200])('keeps one pull allowance when the sales quantity is %i', (quantity) => {
    const p = plan([part('Cat6 cable', quantity, 2)], [drop(10)]);
    const expected = [{ task: expect.stringContaining('Prewire'), newRuns: 10, credit: 0, hours: 6 }];
    expect(run(p)).toMatchObject(expected);
    expect(p.lines[0]).toMatchObject({ quantity, priceCents: 2500, laborHoursPerUnit: 0 });
    expect(p.labor).toHaveLength(1);
    expect(hours(p)).toBe(6);
    p.lines[0].quantity += 1;
    expect(run(p)).toMatchObject(expected);
    expect(p.labor).toHaveLength(1);
    expect(hours(p)).toBe(6);
  });

  it('keeps a shared pathway, all branches and each termination even with several kinds of cable', () => {
    const p = plan([part('Cat6 box', 6, 1), part('Speaker wire spool', 3, 3)], [
      { ...drop(2), path: 'chase', cablesPerLocation: 2 },
      { ...drop(1, 'Den'), path: 'chase', endpoint: 'speaker', access: 'finished', evidence: 'Run the speaker wire alongside.' },
    ]);
    // One 0.75 h finished trunk, three 0.15 h branches, five 0.25 h terminations.
    expect(run(p)).toMatchObject([{ newRuns: 5, hours: 2.45, credit: 0 }]);
    expect(hours(p)).toBe(2.45);
    p.prewire![1].path = 'different';
    expect(run(p)[0].hours).toBe(2.65);
  });

  it('counts a repeated stored route once for both material demand and crew hours', () => {
    const r = drop(2);
    const p = plan([], [r, { ...r }, { ...r, room: 'Reception' }]);
    expect(wiringDemand(p, r.evidence).networkRuns).toBe(4);
    expect(run(p)).toMatchObject([{ newRuns: 4, hours: 2.4 }]);
    expect(p.prewire).toHaveLength(3);
  });

  it.each(['reuse', 'others', 'unknown'] as const)('does not invent labor on a %s run', status => {
    const p = plan([part('Cat6 cable box', 6, 2)], [{ ...drop(2), status }]);
    expect(run(p)).toEqual([]);
    expect(hours(p)).toBe(0);
  });

  it('prices only the confirmed finishing handoff on an electrician pull', () => {
    const r = {
      ...drop(1, 'Reception desk'), status: 'others' as const, cablesPerLocation: 5,
      evidence: 'Five Cat6 cables to the reception desk.',
    };
    const p = plan([part('Bulk Cat6 cable', 4, 1.5)], [r]);
    const pull = r.evidence + ' Same path in one pull. The electrician will pull them.';
    expect(run(p, pull)).toEqual([]);
    const scope = pull + ' ProTech will terminate both ends, label and test. Correct.';
    expect(run(p, scope)).toMatchObject([{
      task: 'Cable termination, labeling and testing', hours: 1.25, newRuns: 0,
    }]);
    expect(hours(p)).toBe(1.25);
    p.lines.push(part('Cat 6 keystone', 2, 0.25, 'Reception desk'));
    expect(run(p, scope)).toMatchObject([{ hours: 0.75, credit: 0.5, newRuns: 0 }]);
    expect(hours(p)).toBe(1.25);
  });

  it('applies existing termination labor only to the corresponding ends', () => {
    const p = plan([
      part('CAT6 cable', 6, 1),
      part('Keystone jack', 8, 0.25), part('Keystone jack', 8, 0.25, 'Attic'),
    ], [drop(1), drop(1, 'Den')]);
    expect(run(p)[0]).toMatchObject({ newRuns: 2, hours: 0.95, credit: 0.25 });
    expect(hours(p)).toBe(4.95);
  });

  it('does not let a manual termination allowance cover routing or duplicate a jack credit', () => {
    const p = plan([part('Cat6 cable', 6, 1), part('Keystone jack', 1, 0.25)], [drop(3)]);
    p.labor.push({ key: 'trim', description: 'Cat6 terminations', room: '', hours: 2, note: '' });
    expect(run(p)[0]).toMatchObject({ newRuns: 3, hours: 1.05, credit: 0.75 });
    expect(hours(p)).toBe(3.3);
  });

  it('keeps other rooms and other systems independent of already-priced work', () => {
    const p = plan([part('CAT6 cable', 2, 1)], [drop(2), drop(1, 'Den')]);
    p.labor.push({ key: 'prior', description: 'Cable installation', room: 'Den', hours: 3, note: '' });
    expect(run(p)[0]).toMatchObject({ hours: 1.2, credit: 0.6 });
    expect(hours(p)).toBe(4.2);
    const alarm = plan([part('Cat 6 jack', 2, 0.25)], [
      { ...drop(2), endpoint: 'other', evidence: 'Run two new alarm wires.' },
    ]);
    expect(run(alarm)[0]).toMatchObject({ hours: 1.2, credit: 0 });
  });

  it('retains a large confirmed pull in the price for review without extrapolating from an assumption', () => {
    const p = plan([part('Cat 6 box', 6, 2)], [drop(67)]);
    expect(run(p)[0]).toMatchObject({ newRuns: 67, hours: 40.2 });
    expect(p.openQuestions.join(' ')).toContain('Confirm crew size and duration');
    expect(p.finished).toBe(false);
    for (const r of [{ ...drop(67), provisional: true }, { ...drop(67), access: 'unknown' as const }, drop(999)]) {
      const held = plan([], [r]);
      expect(run(held)).toEqual([]);
      expect(held.openQuestions.join(' ')).toContain('before adding a large allowance');
    }
    expect(run(plan([], [drop(67)]), 'Prepare the office.')).toEqual([]);
  });

  it('does not use previous box hours as a unit rate, even with a separate partial allowance', () => {
    const estimate = (hours: number, labor: { name: string; quantity: number }[]) =>
      historicalWiringRate(
        [{ ...part('AP', 4, 0.5), laborHours: 0.5 }, { ...part('Cat 6 box', 6, 0), laborHours: hours }],
        labor,
      );
    const explicit = [{ name: 'Data cable runs', quantity: 3 }];
    expect(estimate(1, [])).toBeNull();
    expect(estimate(1, explicit)).toBeNull();
    expect(estimate(0, explicit)).toBe(0.75);
    expect(estimate(0, [{ name: 'Data cable runs and alarm programming', quantity: 3 }])).toBeNull();
    expect(estimate(0, [{ name: 'Data cable terminations', quantity: 3 }])).toBeNull();
  });
});

describe('fixed device work uses the hours on its own equipment', () => {
  it('does not price setup or wiring on loose accessories and spares', () => {
    const p = plan([
      part('U7 Pro Wall Mount', 6, 0), part('Access point service plan', 2, 0), part('Spare access point', 1, 0),
      part('IP camera junction box', 2, 0), part('UniFi U7 replacement skin', 2, 0),
    ]);
    expect(run(p, 'Install the system.')).toEqual([]);
    expect(hours(p)).toBe(0);
  });

  it('does not reinstall a confirmed shelf spare or device marked supply-only', () => {
    const p = plan([
      { ...part('Ceiling radio', 1, 0.5), sku: 'U7-Pro', note: 'Sealed spare for stock' },
      part('PoE Switch - supply only', 1, 0.75),
      { ...part('Turret', 1, 0.01), sku: 'UVC-G6-Turret' },
    ]);
    expect(run(p, 'Camera supply only.')).toEqual([]);
    expect(hours(p)).toBe(0);
  });

  it('removes catalog placeholders only on fresh delivery-only accessories', () => {
    const p = plan([part('Cat6 patch cable', 30, 0.01)]);
    expect(run(p, 'Supply only.')).toEqual([]);
    expect(hours(p)).toBe(0);
    const installed = plan([part('Cat6 patch cable', 30, 0.01)]);
    run(installed, 'Install the patch cables.');
    expect(hours(installed)).toBe(0.3);
  });

  it('resolves marked PoE cameras, access points and gateways even with abbreviated titles', () => {
    const p = plan([
      { ...part('Turret', 2, 0), sku: 'UVC-G6-Turret-B' },
      { ...part('Ceiling radio', 2, 0), model: 'U7 Pro' },
      { ...part('Console', 1, 0), sku: 'UDM-Pro' },
    ]);
    const tasks = run(p, 'Reuse the existing wiring.');
    expect(tasks).toMatchObject([
      { task: expect.stringContaining('Network'), hours: 1.75 },
      { task: expect.stringContaining('Camera'), hours: 1.5 },
    ]);
    expect(hours(p)).toBe(3.25);
  });
  it('retains a half hour per AP alongside a fully priced switch and existing wiring', () => {
    const p = plan([
      part('Managed PoE switch', 1, 3, 'Rack'), part('Access point', 3, 0),
      { ...part('Ceiling Wi-Fi', 1, 0, 'Den'), sku: 'U7-Pro' }, part('U7 Pro cover', 2, 0),
    ]);
    expect(run(p, 'Reuse existing wiring.')).toMatchObject([{ hours: 2, credit: 3 }]);
    expect(hours(p)).toBe(5);
    expect(run(p, 'Equipment only.')).toEqual([]);
    expect(hours(p)).toBe(0);
  });

  it.each([
    ['Alarm panel', 3, 'Contact sensor', 0.25],
    ['IP camera', 2, 'IP camera', 0.75],
    ['Access point', 2, 'U7 Pro', 0.5],
  ] as const)('does not let excess %s hours in another room erase setup labor', (prior, amount, device, required) => {
    const p = plan([part(prior, 1, amount, 'Other'), part(device, 1, 0)]);
    expect(run(p, 'Reuse existing wiring.')).toMatchObject([{ hours: required, credit: amount }]);
    expect(hours(p)).toBe(amount + required);
  });

  it('credits an existing AP installation in its own room once', () => {
    const p = plan([part('Access point', 1, 0), part('AP', 1, 0, 'Den')]);
    p.labor.push({ key: 'prior', room: 'Office', description: 'Access point installation', hours: 1, note: '' });
    expect(run(p, 'Reuse existing wiring.')).toMatchObject([{ hours: 0.5, credit: 0.5 }]);
    expect(hours(p)).toBe(1.5);
  });

  it('keeps the switch and AP setup distinct in a shared room', () => {
    const p = plan([part('PoE switch', 1, 0.5), part('AP', 2, 0)]);
    p.labor.push({ key: 'prior', room: 'Office', description: 'PoE switch configuration', hours: 1, note: '' });
    // A timed switch credits its own 30 minutes, never the 45-minute family fallback.
    expect(run(p, 'Reuse existing wiring.')).toMatchObject([{ hours: 1, credit: 0.5 }]);
    expect(hours(p)).toBe(2.5);
  });
});
