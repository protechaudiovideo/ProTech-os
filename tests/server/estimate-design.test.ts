import { describe, it, expect } from 'vitest';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { compileDesign, designSkus, type Requirement } from '../../server/proposals/consultations/design';
import { selectStandards } from '../../server/proposals/consultations/standards-library';

const product = (sku: string): DraftLine => ({
  key: '',
  source: 'pricelist',
  productId: sku,
  sku,
  model: sku,
  manufacturer: 'Sample',
  name: sku,
  quantity: 1,
  priceCents: 100,
  costCents: 50,
  msrpCents: null,
  category: 'Equipment',
  system: '',
  room: '',
  note: '',
  taxable: true,
  laborHoursPerUnit: 0.5,
  imageUrl: '',
});
const inventory = designSkus.map(product);
function requirement(
  role: Requirement['role'],
  i: number,
  quantity = 1,
  room = 'Office',
  state: Requirement['state'] = 'include',
): Requirement {
  return { role, cites: [i], quantity, room, state, model: '' };
}
function build(text: string, rows: Requirement[], catalog = inventory, initial: DraftLine[] = []) {
  const plan: DraftPlan = {
    title: '',
    scope: '',
    summary: '',
    rooms: [],
    lines: initial,
    assumptions: [],
    openQuestions: [],
    labor: [],
    finished: false,
    prewire: [],
  };
  const proof: { lineKey: string; quote: string }[] = [];
  const options: string[] = [];
  compileDesign(plan, rows, catalog, text, proof, options);
  return {
    plan,
    proof,
    options,
    parts: plan.lines.map((l) => l.sku),
    qty: (sku: string) => plan.lines.filter((l) => l.sku === sku).reduce((n, l) => n + l.quantity, 0),
  };
}
describe('design from consultation functions', () => {
  it('builds separate room counts, completes dependent equipment once and prices from active stock', () => {
    const text = [
      'Build a new Wi-Fi network.',
      'Install two access points upstairs.',
      'Install one outdoor access point on the patio.',
      'Install a wall rack in the closet.',
      'Install two cameras outside.',
      'Use a dedicated video recorder.',
      'Include a monitored alarm system.',
      'Three supplemental smoke detectors downstairs.',
      'Two more smoke detectors upstairs.',
      'We want three motion sensors.',
      'Run cable for five motorized shades.',
    ].join(' ');
    const result = build(text, [
      requirement('network', 1),
      requirement('ap', 2, 2, 'Upstairs'),
      requirement('outdoorAP', 3, 1, 'Patio'),
      requirement('rack', 4, 1, 'Closet'),
      requirement('camera', 5, 2, 'Yard'),
      requirement('recorder', 6),
      requirement('alarm', 7),
      requirement('smoke', 8, 3, 'Downstairs'),
      requirement('smoke', 9, 2, 'Upstairs'),
      requirement('motion', 10, 3),
      requirement('shadeWire', 11, 5, 'Living Room'),
    ]);
    expect(result.parts).toEqual(
      expect.arrayContaining([
        'AN-520-AP-I',
        'AN-520-AP-O',
        'AN-220-RT',
        'AN-220-SW-R-16-POE',
        '0E-WMR8RMS',
        'RP1U-BLANK-CE',
        'SR-LACEBAR-H-OFF2',
        'QC-PROA7PLUS-FA',
        'QC-PROLTE-A2',
        'UNVR',
        'Lutron QSC-M',
      ]),
    );
    expect(result.qty('UACC-HDD-E-16TB')).toBe(1);
    expect(result.qty('UACC-Camera-JB-W')).toBe(2);
    expect(result.qty('QC-PROSIXCMBOV')).toBe(5);
    expect(result.qty('QC-PROSIXPIRV')).toBe(3);
    expect(result.qty('Parts & Materials')).toBe(1);
    expect(result.proof).toHaveLength(result.plan.lines.length);
    expect(result.plan.lines.every((l) => l.priceCents === 100)).toBe(true);
    expect(result.plan.scope).toContain('Closet');
    expect(result.plan.openQuestions.join(' ')).toContain('retention');
  });
  it('normalizes spoken cable names without turning a category or Wi-Fi generation into a device count', () => {
    expect(selectStandards('Run Cat six cable.').skus).toContain('NST-CAT6-1000-BLU');
    for (const [sentence, n] of [
      ['Install an access point using Cat six.', 6],
      ['Use one Wi-Fi 7 access point.', 7],
      ['Only one access point across six rooms.', 6],
    ] as const) {
      expect(build(sentence, [requirement('ap', 1, n)]).parts).toEqual([]);
    }
  });
  it('honors existing, deferred and third-party components across a system', () => {
    const r = build(
      'Install a new alarm. Reuse our cellular module. Three motion sensors would be optional. The electrician supplies six smoke detectors.',
      [
        requirement('alarm', 1),
        requirement('cellular', 2, 1, 'Hall', 'existing'),
        requirement('motion', 3, 3, 'Hall', 'optional'),
        requirement('smoke', 4, 6),
      ],
    );
    expect(r.parts).toEqual(['QC-PROA7PLUS-FA', 'Parts & Materials']);
    expect(r.options).toHaveLength(1);
    expect(
      build('Install a Ring alarm. Add three motion sensors.', [requirement('alarm', 1), requirement('motion', 2, 3)])
        .parts,
    ).toEqual([]);
    expect(build('Install two Ring cameras.', [requirement('camera', 1, 2)]).parts).toEqual([]);
    expect(build('Prewire only. Leave a place for the camera.', [requirement('camera', 2)]).parts).toEqual([]);
    expect(
      build('Install a camera. Direct mounting only.', [
        requirement('camera', 1),
        requirement('junction', 2, 1, 'Office', 'exclude'),
      ]).parts,
    ).not.toContain('UACC-Camera-JB-W');
  });
  it('does not add boxes on top of a dual mount or replace an existing recorder', () => {
    const r = build(
      'Install two cameras. Reuse the recorder.',
      [requirement('camera', 1, 2), requirement('recorder', 2, 1, 'Rack', 'existing')],
      inventory,
      [{ ...product('DUAL'), room: 'Office', name: 'Dual Camera Mount' }],
    );
    expect(r.parts).not.toContain('UACC-Camera-JB-W');
    expect(r.parts).not.toContain('UNVR');
  });
  it('holds missing, unpriced and ambiguous active SKUs and rejects unrelated or invalid source indexes', () => {
    for (const stock of [[], [{ ...product('AN-520-AP-I'), priceCents: 0 }], [...inventory, product('AN-520-AP-I')]]) {
      const r = build('Add an access point.', [requirement('ap', 1)], stock);
      expect(r.parts).toEqual([]);
      expect(r.plan.openQuestions.join(' ')).toContain('active priced catalog');
    }
    expect(build('A smoke detector.', [requirement('rack', 1), requirement('alarm', 20)]).parts).toEqual([]);
  });
});

it('keeps placements linked through a walkthrough, with no inferred room count from a different topic', () => {
  const t =
    'Install the alarm system. Add two supplemental smoke detectors in the den. Now downstairs. One in the basement. Add some cameras. Put one in the guestroom.';
  const r = build(t, [
    requirement('alarm', 1),
    requirement('smoke', 2, 2, 'Den'),
    requirement('smoke', 4, 1, 'Basement'),
    requirement('smoke', 6, 1, 'Guestroom'),
  ]);
  expect(r.qty('QC-PROSIXCMBOV')).toBe(3);
  expect(r.plan.lines.some((l) => l.room === 'Guestroom')).toBe(false);
});
it('prices a bounded shade prewire separately from optional motors and outlet exclusions', () => {
  const t =
    'Install two access points. Do not run Ethernet to televisions. We will run cable to the shades. Five or six openings.';
  const r = build(t, [
    requirement('ap', 1, 2, 'Hall'),
    requirement('dataWire', 2, 1, 'TVs', 'exclude'),
    { ...requirement('shadeWire', 3, 5, 'Windows', 'unknown'), cites: [3, 4] },
  ]);
  expect(r.parts).toContain('NST-CAT6-1000-BLU');
  expect(r.parts).toContain('Lutron QSC-M');
  expect(r.plan.prewire).toContainEqual(expect.objectContaining({ locations: 5, provisional: true }));
});

it('distinguishes a spoken inventory from an opening range, regardless of citation order', () => {
  const t = 'Run wire to the shades. Two, three, four, five, five. Five, six, okay. Those six, yeah, five.';
  const req = { ...requirement('shadeWire', 1, 5, 'High windows', 'unknown'), cites: [4, 3, 2, 1] };
  expect(build(t, [req]).plan.prewire).toMatchObject([{ locations: 5, provisional: true }]);
  expect(build(t, [{ ...req, cites: [2, 1] }]).plan.prewire).toMatchObject([{ locations: 5, provisional: true }]);
  const other = 'Pull the shade wire. The window is five or six feet wide.';
  expect(build(other, [{ ...req, cites: [1, 2] }]).parts).not.toContain('Lutron QSC-M');
});

it('recovers a walkthrough only from verified words and checks negation in the full sentence', () => {
  const req = { ...requirement('ap', 999, 1), anchor: 'an access point in the office' };
  expect(build('Install an access point in the office.', [req]).parts).toContain('AN-520-AP-I');
  expect(build('Do not install an access point in the office.', [req]).parts).toEqual([]);
  expect(build('Install speakers in the office.', [req]).parts).toEqual([]);
  const t =
    'How about the curtains? One, two, three, four, five. Five or six windows. We will run cable to the shades.';
  const row = { ...requirement('shadeWire', 999, 5, 'Windows', 'unknown'), anchor: 'run cable to the shades' };
  const r = build(t, [row]);
  expect(r.parts).toContain('Lutron QSC-M');
  expect(r.plan.prewire).toMatchObject([{ locations: 5 }]);
  expect(build(t + ' Skip the shades.', [row]).parts).not.toContain('Lutron QSC-M');
});
