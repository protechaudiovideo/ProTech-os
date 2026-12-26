import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { plannedRoutes, prewireAllowance, routeCableType } from '../../server/proposals/consultations/prewire';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { matchesRouteRoom, reconcileSubwooferRows } from '../../server/proposals/consultations/prewire-locations';

const room = 'Screening Room';
const row = (
  room: string,
  endpoint: PrewireRoute['endpoint'],
  evidence: string,
  locations = 1,
  cablesPerLocation: number | null = 1,
): PrewireRoute => ({
  room,
  endpoint,
  evidence,
  locations,
  cablesPerLocation,
  status: 'new',
  access: 'open',
  path: '',
  transition: false,
  cuts: false,
});
const hardware = (name: string, quantity: number): DraftLine => ({
  room,
  name,
  quantity,
  source: 'catalog',
  key: name,
  productId: name,
  manufacturer: '',
  model: '',
  sku: '',
  system: '',
  category: 'Audio',
  note: '',
  laborHoursPerUnit: 0.5,
  costCents: 100,
  priceCents: 200,
  msrpCents: null,
  taxable: true,
  imageUrl: '',
});
const plan = (prewire: PrewireRoute[]): DraftPlan => ({
  prewire,
  title: '',
  summary: '',
  scope: '',
  rooms: [room],
  assumptions: [],
  openQuestions: [],
  finished: false,
  labor: [],
  lines: [
    hardware('Theater speaker', 3),
    hardware('In-wall speakers (pair)', 1),
    hardware('Ceiling speaker', 4),
    hardware('Powered subwoofer', 2),
  ],
});
const roughIn = 'New construction. We are doing all the low voltage.';
const signal = 'We can get a separate line to each one back to the receiver.';
const subs = [
  row(room + ' – front left subwoofer', 'other', signal),
  row(room + ' – rear right subwoofer', 'other', signal),
];
const approval = ['Do that.', 'Both subs have their own power.'];
const passive = [
  row(room + ' – front wall', 'speaker', 'Three across the screen.', 3, null),
  row(room + ' – side walls', 'speaker', 'One pair at the sides.', 2, null),
  row(room + ' – overhead', 'speaker', 'Four above the seats.', 4, null),
];
const printer = row('Office – printer', 'data', 'Do we need a hard line for the printer?');
const projector = row(room + ' – projector', 'display', "I'm going to get two Cat sixes across there.", 1, 2);
const wire = (room: string, quantity: number, cites: number[]) => ({
  room,
  quantity,
  cites,
  role: 'dataWire',
  state: 'include',
});
const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const verify = (rows: PrewireRoute[], text: string[], requirements: Parameters<typeof verifyPrewire>[4] = []) => {
  const questions = new Set<string>();
  return completeRoutes(verifyPrewire(rows, text, /@/, questions, requirements), text, questions);
};
const priced = (routes: PrewireRoute[], text = roughIn) =>
  plannedRoutes(plan(routes), text, [], () => {}).filter(
    (r) => r.status === 'new' && r.locations && r.cablesPerLocation,
  );

it('charges the same verified wiring for device labels and room totals, including catalog pairs', () => {
  const text = [
    printer.evidence,
    "I'd like one.",
    projector.evidence,
    'One cable controls the projector.',
    signal,
    ...approval,
    ...passive.map((r) => r.evidence),
    roughIn,
  ];
  const requirements = [wire('Office', 1, [1, 2, 11]), wire(room, 2, [3, 4, 11])];
  const parent = [
    { ...printer, room: 'Office' },
    { ...projector, room },
    row(room, 'other', signal, 2),
    { ...passive[0], room },
  ];
  for (const rows of [parent, [printer, projector, ...subs, ...passive]]) {
    const routes = verify(rows, text, requirements);
    const positions = priced(routes).map((r) => [routeCableType(r), r.locations, r.cablesPerLocation]);
    expect(positions).toEqual([
      ['data', 1, 1],
      ['data', 1, 2],
      ['other', 2, 1],
      ['speaker', 9, 1],
    ]);
    expect(prewireAllowance(plan(routes), history, text.join(' '), [], () => {})).toMatchObject({
      runs: 14,
      provisional: 14,
      target: 8.05,
    });
  }
});
it('matches only a known endpoint qualifier and retains the original destination', () => {
  expect(matchesRouteRoom({ ...printer, room: 'Office (printer)' }, 'Office')).toBe(true);
  expect(matchesRouteRoom({ ...printer, room: 'Office – hall' }, 'Office')).toBe(false);
  expect(matchesRouteRoom({ ...printer, room: 'Office – printer – lobby' }, 'Office')).toBe(false);
  expect(matchesRouteRoom({ ...printer, room: 'Office – printer', endpoint: 'speaker' }, 'Office')).toBe(false);
  expect(matchesRouteRoom(projector, 'Room')).toBe(false);
  expect(matchesRouteRoom(projector, 'Screening Room Hall')).toBe(false);
  const text = [printer.evidence, "I'd like one."];
  const req = wire('Office', 1, [1, 2]);
  const routed = verify([printer, { ...printer, room: 'Office' }], text, [req]);
  expect(priced(routed)).toHaveLength(1);
  expect(priced(routed)[0].room).toBe(printer.room);
  for (const rejected of [
    { ...req, state: 'exclude' },
    { ...req, room: 'Office Hall' },
    { ...req, cites: [2] },
  ])
    expect(priced(verify([printer], text, [rejected]))).toHaveLength(0);
});
it.each([
  'Cancel the data wiring in the office.',
  'The electrician will pull the wire in the office.',
  'Do that wiring in the office later.',
])('holds qualified data routes after %s', (change) => {
  const text = [printer.evidence, "I'd like one.", 'The table stays.', 'The chairs stay.', change];
  expect(priced(verify([printer], text, [wire('Office', 1, [1, 2])]))).toHaveLength(0);
});
it('never stacks a provisional speaker count on known routes or charges for excluded wiring', () => {
  const routes = verify(
    passive,
    passive.map((r) => r.evidence),
  );
  for (const status of ['new', 'reuse', 'others'] as const) {
    const known = { ...passive[0], status, locations: 3, cablesPerLocation: 1 };
    expect(priced([...routes, known])).toEqual(status === 'new' ? [known] : []);
  }
  for (const stop of [
    'Cancel the speaker wiring in the screening room.',
    'Do the speaker wiring later.',
    'Reuse the speaker wiring.',
    'The electrician is running speaker wire.',
  ])
    expect(priced(routes, roughIn + ' ' + stop)).toHaveLength(0);
  expect(priced(routes, 'New construction.')).toHaveLength(0);
  expect(priced(routes, 'Finished house. We are doing all the low voltage.')).toHaveLength(0);
});
it('keeps a single pair even if a recap gives the same total, and rejects partial or conflicting splits', () => {
  const text = [signal, ...approval];
  expect(priced(verify([...subs, row(room, 'other', signal, 2)], text)).map((r) => r.locations)).toEqual([2]);
  for (const second of [
    { ...subs[0] },
    { ...subs[1], room: 'Bedroom – rear right subwoofer' },
    { ...subs[1], status: 'reuse' as const },
    { ...subs[1], status: 'others' as const },
    { ...subs[1], path: 'different' },
    { ...subs[1], cites: [9] },
    { ...subs[1], cablesPerLocation: 2 },
    { ...subs[1], room: 'Unknown location' },
  ]) {
    const split = [subs[0], second];
    expect(reconcileSubwooferRows(split, text)).toEqual(split);
    expect(priced(verify(split, text))).toHaveLength(0);
  }
  expect(priced(verify(subs.slice(0, 1), text))).toHaveLength(0);
});
it('requires a confirmed pair, acceptance and no later withdrawal for powered subwoofer signals', () => {
  for (const text of [
    [signal, 'Maybe.', approval[1]],
    [signal, 'Do that.', 'One powered sub.'],
    [signal, ...approval, 'Skip those lines.'],
    [signal, ...approval, ...Array<string>(10).fill('Continue.'), 'Cancel both subwoofer wires.'],
    [signal, ...approval, ...Array<string>(10).fill('Continue.'), 'The electrician is wiring both subwoofers.'],
    [
      signal,
      ...approval,
      ...Array<string>(10).fill('Continue.'),
      'The contractor will pull the subwoofer cables @desk.',
    ],
  ])
    expect(priced(verify(subs, text))).toHaveLength(0);
});

it('does not bill one data requirement twice across a differently phrased room recap', () => {
  const recap = { ...printer, room: 'Office', evidence: 'Do you want a data jack for that printer?' };
  const text = [printer.evidence, "I'd like one.", 'The table stays.', recap.evidence, "I'd like one."];
  const requested = [wire('Office', 1, [1, 2, 4, 5])];
  for (const rows of [
    [printer, recap],
    [recap, printer],
  ]) {
    expect(priced(verify(rows, text, requested))).toHaveLength(1);
  }
  const second = { ...printer, room: 'Office – computer', evidence: 'Do you want a data jack for that computer?' };
  text[3] = second.evidence;
  expect(priced(verify([printer, second], text, [wire('Office', 1, [1, 2]), wire('Office', 1, [4, 5])]))).toHaveLength(
    2,
  );
});

it('keeps sub signals separate from passive speakers and later equipment-only discussion', () => {
  const speakerLabels = subs.map((r) => ({ ...r, endpoint: 'speaker' as const }));
  const text = [
    signal,
    ...approval,
    ...Array<string>(10).fill('Continue.'),
    'We may buy a third subwoofer later.',
    'There is an existing sub in the living room.',
  ];
  expect(priced(verify(speakerLabels, text)).map((r) => [r.endpoint, r.locations])).toEqual([['other', 2]]);
  expect(priced(verify(speakerLabels, [...text, 'Make both subs wireless instead.']))).toHaveLength(0);
  expect(priced(verify(speakerLabels, [...text, signal]))).toHaveLength(0);
});
