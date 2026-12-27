import { describe, it, expect } from 'vitest';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { cleanTranscript, wiringOnly, compileDesign, designSkus, type Requirement } from '../../server/proposals/consultations/design';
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
describe('one camera with competing connection options', () => {
  const text =
    'Install one camera in the workshop. There are two ways to do that. ' +
    'We could use a Wi-Fi based camera. Option two would be a hardwired camera.';
  const plug = {
    ...product('Outdoor Cam Pro (Plug In) | White'),
    name: 'Ring Outdoor Cam Pro (White, Plug-In)',
    key: 'L1',
    room: 'Workshop',
  };
  const camera = requirement('camera', 1, 1, 'Workshop');
  it('holds both alternatives and never sizes a junction box or inferred wiring for either', () => {
    const result = build(text, [camera], inventory, [{ ...plug }]);
    expect(result.parts).toEqual([]);
    expect(result.proof).toEqual([]);
    expect(result.plan.openQuestions).toContainEqual(expect.stringContaining('Select one camera for Workshop'));
    expect(result.plan.finished).toBe(false);
  });
  it('preserves independently requested views, separate rooms and explicitly ordered models', () => {
    const check = (speech: string, room: string) =>
      build(speech, [camera], inventory, [{ ...plug, room }]).parts;
    for (const parts of [
      check(text + ' Actually install both cameras.', 'Workshop'),
      check(text, 'Patio'),
    ]) {
      expect(parts).toEqual(expect.arrayContaining([plug.sku, 'UVC-G6-Turret-W']));
    }
    expect(check(text + ' Order the Ring Outdoor Cam Pro.', 'Workshop')).toContain(plug.sku);
  });
});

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
        'SR-WMS-12U',
        'WB-800-FP',
        'RP1U-BLANK-CE',
        'SR-LACEBAR-H-OFF2',
        'QC-PROA7PLUS-FA',
        'QC-PROLTE-A2',
        'UNVR',
        'Lutron QSC-M',
      ]),
    );
    expect(result.qty('UACC-HDD-E-8TB')).toBe(1);
    expect(result.qty('UACC-Camera-JB-W')).toBe(2);
    expect(result.qty('QC-PROSIXCMBOV')).toBe(5);
    expect(result.qty('QC-PROSIXPIRV')).toBe(3);
    expect(result.qty('Parts & Materials')).toBe(1);
    expect(result.proof).toHaveLength(result.plan.lines.length);
    expect(result.plan.lines.every((l) => l.priceCents === 100)).toBe(true);
    expect(result.plan.scope).toContain('Closet');
    expect(result.plan.assumptions.join(' ')).toContain('62 days');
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
    const theta = build('Install two UniFi AI Theta cameras.', [requirement('camera', 1, 2)]);
    expect(theta.parts).not.toContain('UVC-G6-Turret-W');
    expect(theta.plan.openQuestions.join(' ')).toContain('No standard substitution');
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

describe('company design preferences', () => {
  it('keeps a scoped generic front doorbell on Protect, includes the PoE load, one uplink, and recorder channel', () => {
    const r = build(
      'Install six access points. Install two hardwired cameras. The front door would be the Ring. A video doorbell up front. Build a new network. Add a rack. Use a recorder.',
      [
        requirement('ap', 1, 6),
        requirement('camera', 2, 2),
        { ...requirement('doorbell', 4, 1, 'Front Door'), cites: [3, 4] },
        requirement('network', 5),
        requirement('rack', 6),
        requirement('recorder', 7),
      ],
      inventory.filter((l) => l.sku !== 'UACC-HDD-E-8TB'),
    );
    expect(r.qty('UVC-G6-Entry')).toBe(1);
    expect(r.qty('AN-220-SW-R-24-POE')).toBe(1);
    expect(r.qty('SR-WMS-12U')).toBe(1);
    expect(r.plan.assumptions.join(' ')).toMatch(/12\/24 ports/);
    expect(r.plan.assumptions.join(' ')).toContain('10 TB drive');
    expect(r.plan.openQuestions.join(' ')).not.toMatch(/check at least|labor for|doorbell family|carrier coverage/i);
    for (const line of r.plan.lines.filter((l) => /HDD|Camera-JB/.test(l.sku))) expect(line.laborHoursPerUnit).toBe(0);
  });
  it.each([
    'Install a video doorbell using the existing doorbell wire.',
    'We require Ring for the doorbell.',
    'Only use Nest for the doorbell.',
  ])('holds conflicting entry conditions %s', (condition) => {
    const r = build('Install two cameras. ' + condition, [requirement('camera', 1, 2), requirement('doorbell', 2)]);
    expect(r.parts).not.toContain('UVC-G6-Entry');
    expect(r.plan.openQuestions.join(' ')).toMatch(/doorbell/);
  });
  it('places alarm controls without creating an unrequested secondary or locating a Control4 screen blindly', () => {
    const r = build('Install a new alarm system. Add a secondary keypad.', [
      requirement('alarm', 1),
      requirement('keypad', 2),
    ]);
    expect(r.plan.lines.find((l) => l.sku === 'QC-PROA7PLUS-FA')?.room).toBe('Garage Entry');
    expect(r.plan.lines.find((l) => l.sku === 'QC-PROWLTOUCH')?.room).toBe('Primary Bedroom');
    expect(r.qty('QC-PROLTE-A2')).toBe(1);
    const t = build('Install a new alarm. Include Control4 touch panels.', [requirement('alarm', 1)]);
    expect(t.qty('QC-PROWLTOUCH')).toBe(0);
    expect(t.plan.openQuestions.join(' ')).toContain('Control4');
    const v = build('Install a new alarm in the office. Use Verizon cellular.', [
      requirement('alarm', 1),
      requirement('cellular', 2),
    ]);
    expect(v.qty('QC-PROLTE-A2')).toBe(0);
    expect(v.plan.lines.find((l) => l.sku === 'QC-PROA7PLUS-FA')?.room).toBe('Office');
  });
});

it('includes one new data route per wired view, leaving optional cameras unpriced', () => {
  const inv = inventory.map((l) => ({
    ...l,
    name:
      (
        {
          'UVC-G6-Turret-W': 'UniFi G6 Turret (White)',
          'UVC-G6-Entry': 'UniFi G6 Entry',
          'AN-520-AP-I': 'Araknis 520 Indoor Wireless Access Point',
          'AN-520-AP-O': 'Araknis 520 Outdoor Wireless Access Point',
        } as Record<string, string>
      )[l.sku] ?? l.name,
  }));
  const r = build(
    'New construction. Include five indoor access points. Install a backyard access point. Install two security cameras at the doors. Add a front video doorbell. Additional cameras as an option.',
    [
      requirement('ap', 2, 5),
      requirement('outdoorAP', 3, 1, 'Backyard'),
      requirement('camera', 4, 2, 'Entries'),
      requirement('doorbell', 5, 1, 'Front'),
      requirement('camera', 6, 2, 'Back', 'optional'),
    ],
    inv,
  );
  expect(r.plan.assumptions.join(' ')).toContain('9 runs');
  expect(r.qty('UVC-G6-Turret-W')).toBe(2);
});

describe('LAN preferences', () => {
  it.each([
    ['Build a commercial network for a restaurant. Install one access point.', 'UDM-Pro', 'U7-Pro'],
    ['Install a UniFi network at home. Install one access point.', 'UDM-Pro', 'U7-Pro'],
    ['Build an Araknis network in the restaurant. Install one access point.', 'AN-220-RT', 'AN-520-AP-I'],
    ['Install a home network and UniFi cameras. Install one access point.', 'AN-220-RT', 'AN-520-AP-I'],
  ])('selects the platform without pricing another brand for %s', (text, router, ap) => {
    const r = build(text, [requirement('network', 1), requirement('ap', 2)]);
    expect(r.parts).toEqual(
      expect.arrayContaining([router, ap, router === 'UDM-Pro' ? 'USW-16-POE' : 'AN-220-SW-R-16-POE']),
    );
  });
});

describe('independent consultation reconciliation', () => {
  it('recovers an unambiguous omitted request before calculating network power, storage and mounting', () => {
    const r = build(
      'Build a network. Add a rack. Install three security cameras. Include a video doorbell at the front door.',
      [requirement('network', 1), requirement('rack', 2), requirement('camera', 3, 3)],
    );
    expect(r.qty('UVC-G6-Entry')).toBe(1);
    expect(r.qty('UACC-Camera-JB-W')).toBe(3);
    expect(r.proof.some((p) => p.quote.includes('video doorbell'))).toBe(true);
    expect(r.plan.openQuestions.join(' ')).toContain('separately requested doorbell');
    expect(r.plan.lines.some((l) => /HDD|hard drive/i.test(l.sku))).toBe(true);
    expect(r.plan.lines.find((l) => l.sku === 'UVC-G6-Entry')?.room).toBe('Front Door');
  });
  it('keeps conditional entry out of billed scope even when absent from AI rows', () => {
    const row = requirement('camera', 1, 2);
    const tentative = build('Install two cameras. We could do a video doorbell at the entrance.', [row]);
    expect(tentative.qty('UVC-G6-Entry')).toBe(0);
    expect(tentative.plan.openQuestions.join(' ')).toContain('additional view');
    const option = build('Install two cameras. Video doorbell as an option.', [row]);
    expect(option.qty('UVC-G6-Entry')).toBe(0);
    expect(option.options.join(' ')).toContain('separate option');
    const skip = build('Install two cameras. Include a video doorbell. Skip the video doorbell.', [row]);
    expect(skip.qty('UVC-G6-Entry')).toBe(0);
    expect(skip.plan.openQuestions.join(' ')).not.toContain('additional view');
  });
  it('honors an explicit separate LAN preference, never a camera brand alone', () => {
    const rows = [requirement('network', 1), requirement('ap', 2)];
    const scope = 'Install a new network at home. Add one access point. ';
    expect(build(scope + 'Use UniFi for the network.', rows).parts).toContain('UDM-Pro');
    expect(build(scope + 'Use UniFi for the cameras.', rows).parts).toContain('AN-220-RT');
    expect(build(scope + 'Use UniFi for the network. Install a rack.', rows).parts).toContain('RP1U-BLANK-CE');
  });
});

describe('one proposal now and a separate equipment installation later', () => {
  const order = 'Include a camera at the gate. I can send a quote for rough-in. That is phase one. We decide on equipment later.';
  it('keeps the planned system out of the wiring quote',()=>{
    expect(wiringOnly(cleanTranscript(order))).toBe(true);
    const result = build(order,[requirement('camera',1)]);
    expect(result.parts).toEqual([]);
  });
  it('recognizes the current scope without mistaking an ordinary construction sequence for a separate proposal',()=>{
    expect(wiringOnly(cleanTranscript('We will send a proposal for pre-wire. That is the first phase. Then we can discuss a date for installation.'))).toBe(true);
    for(const speech of [
      'This is phase one. We can install the hardware later.',
      'Run the wiring first. Then install all the equipment.',
      'We can send a quote for wiring. Include the cameras on it.',
      'Do not send a quote for pre-wire. That is phase one. Then we install the devices.',
      order+' Please include the equipment on this quote as well.',
    ]) expect(wiringOnly(cleanTranscript(speech)),speech).toBe(false);
  });
});
