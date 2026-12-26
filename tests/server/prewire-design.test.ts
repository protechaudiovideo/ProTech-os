import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { estimateLabor, wiringDemand } from '../../server/proposals/consultations/estimate-labor';
import { completeRoutes } from '../../server/proposals/consultations/prewire-extraction';
import { bulkWire } from '../../server/proposals/consultations/prewire';
import { estimateCompleteness } from '../../server/proposals/consultations/estimate-completeness';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const part = (name: string, quantity: number, room: string, laborHoursPerUnit = 1): DraftLine => ({
  key: name + room,
  source: 'pricelist',
  name,
  quantity,
  room,
  laborHoursPerUnit,
  note: '',
  manufacturer: '',
  sku: name,
  productId: name,
  model: '',
  category: '',
  system: '',
  priceCents: 1000,
  costCents: 500,
  msrpCents: null,
  taxable: true,
  imageUrl: '',
});
const network = (prewire: PrewireRoute[] = []): DraftPlan => ({
  title: '',
  scope: '',
  summary: '',
  assumptions: [],
  openQuestions: [],
  rooms: [],
  labor: [],
  prewire,
  finished: false,
  lines: [
    part('Araknis 520 Indoor Wi-Fi 6 Access Point', 4, 'Hallways'),
    part('Araknis 520 Outdoor Wi-Fi 6 Access Point', 1, 'Deck'),
    part('UniFi G6 Turret', 2, 'Exterior'),
    part('UniFi G6 Entry', 1, 'Front Door'),
    part('UniFi G6 Entry adapter', 1, 'Front Door'),
    part('UniFi G6 Turret Junction Box', 2, 'Exterior'),
  ],
});
const route: PrewireRoute = {
  room: 'Shade openings',
  status: 'new',
  endpoint: 'other',
  evidence: 'Pull shade control wire.',
  access: 'open',
  provisional: true,
  locations: 3,
  cablesPerLocation: 1,
  path: '',
  cuts: false,
  transition: false,
};

it.each([
  ['Stereo RCA cable (13.1 ft)', 'Interconnect Cables > Audio:Analog'],
  ['Studio XLR cable (3 ft)', ''],
  ['Optical audio cable (6.5 ft)', 'Audio'],
  ['Antenna extension cable (100 ft)', 'Interconnect Cables > Audio:Digital'],
  ['Cable Matters RG6 coaxial couplers', 'Connectors'],
  ['Cable pull line (500 ft)', 'Electrical'],
  ['In-wall media box', 'Structured Wiring > Enclosures'],
])('keeps a finished lead or accessory out of wiring allowances for %s', (name, category) => {
  expect(bulkWire({ name, category, quantity: 1 })).toBe(false);
});

it.each([
  ['Bulk XLR cable', 'Interconnect Cables > Audio'],
  ['RCA cable on a reel', 'Audio'],
  ['Audio cable (spool)', 'Interconnect Cables'],
  ['XLR cable (1,000 ft)', 'Audio'],
  ['Audio cable roll', 'Interconnect Cables'],
  ['XLR in-wall cable', 'Audio'],
  ['Cat 6 cable', 'Interconnect Cables > Ethernet'],
  ['22/2 alarm wire', 'Security'],
  ['RG6 coaxial cable', 'Wire and Cable'],
  ['14/2 speaker wire (500 ft)', 'Wire and Cable'],
  ['Lutron shade cable', 'Lighting'],
])('keeps positive evidence of bulk or structured material for %s', (name, category) => {
  expect(bulkWire({ name, category, quantity: 1 })).toBe(true);
});

it('preserves a separately verified pull even when the equipment lead is ready to plug in', () => {
  const p = network();
  p.lines = [part('XLR cable (3 ft)', 1, 'Booth', 0)];
  const text = 'Connect the microphone with a short XLR cable.';
  expect(estimateLabor(p, history, text).some((t) => t.newRuns)).toBe(false);
  p.prewire = [{ ...route, endpoint: 'other', room: 'Booth', locations: 1, evidence: 'Run a cable to the booth.' }];
  expect(estimateLabor(p, history, text + ' Run a cable to the booth.').find((t) => t.newRuns)?.newRuns).toBe(1);
});

it('keeps unrelated TV exclusions and alternate shade cable out of the Wi-Fi, camera and door entry takeoff', () => {
  const p = network([route]);
  const text = "They don't use that cable for those shades. We don't want to run cables to our TVs. New construction.";
  expect(wiringDemand(p, text)).toEqual({ networkRuns: 8, shadeRuns: 3, provisional: true });
  const tasks = estimateLabor(p, history, text);
  expect(tasks[0]).toMatchObject({ newRuns: 11, provisionalRuns: 11, hours: 6.6, credit: 0 });
  expect(tasks[0].basis).toContain('3 dedicated shade runs');
  expect(p.assumptions.join(' ')).toContain('3 dedicated shade runs');
  const summary = estimateCompleteness(p, {
    laborTasks: tasks,
    hours: 6.6,
    gaps: [],
    checks: [],
    engineering: { status: 'local', findings: [], costCents: 0, searches: 0 },
  });
  expect(summary.status).toBe('incomplete');
  expect(summary.wiring).toMatchObject({ runs: 11, provisionalRuns: 11, crewHours: 6.6 });
  const copy = structuredClone(p);
  expect(estimateLabor(p, history, text)).toEqual(tasks);
  expect(p).toEqual(copy);
});

it.each([
  ['No new Cat six.', 0],
  ['The electrician will pull the Cat six.', 0],
  ['The electrician will wire the cameras.', 5],
  ['No new wiring. Leave the TVs alone.', 0],
  ['The camera wiring is deferred.', 5],
  ['Reuse existing wiring on the Deck.', 7],
  ['No camera wiring.', 5],
  ['The electrician will wire the shades.', 8],
  ['AP wiring is optional.', 3],
  ['Equipment only.', 0],
  ['The camera wiring is by others.', 5],
] as const)('honors the trade, system and room scope for "%s"', (text, runs) => {
  const p = network();
  expect(wiringDemand(p, text).networkRuns).toBe(runs);
  expect(estimateLabor(p, history, text).find((t) => t.newRuns)?.newRuns ?? 0).toBe(runs);
});

it('prices generic shade and AP counts without merging their locations', () => {
  const text = ['Prewire for four shades before drywall.', 'Prewire for five access points before drywall.'];
  const p = network(completeRoutes([], text, new Set()));
  expect(wiringDemand(p, text.join(' '))).toEqual({ networkRuns: 8, shadeRuns: 4, provisional: true });
  expect(estimateLabor(p, history, text.join(' '))[0]).toMatchObject({ newRuns: 12, hours: 7.2 });
});

it('credits reviewed cable labor only against its own routes and never credits it twice', () => {
  const p = network([route]);
  p.lines.push(part('Wirepath Lutron QSC-M', 1, 'Rack', 3), part('Cat6 Cable', 1, 'Rack', 1));
  const wiring = estimateLabor(p, history, 'Open studs.')[0];
  // Network requires 4.8 h, shades 1.8 h. Three catalog shade hours cannot erase network time.
  expect(wiring).toMatchObject({ newRuns: 11, credit: 4, hours: 3.8 });
  expect(p.labor).toHaveLength(1);
});

it('does not reduce AP pulls where shade cables are already in place', () => {
  const p = network([{ ...route, status: 'reuse', locations: null, evidence: 'Reuse existing cable for shades.' }]);
  expect(wiringDemand(p, 'Reuse existing cable for shades.')).toEqual({
    networkRuns: 8,
    shadeRuns: 0,
    provisional: true,
  });
});

it('keeps unconfirmed access provisional when a consultation describes options for other buildings', () => {
  const p = network();
  const text = 'Typically if we are doing a retrofit we offer mesh. If your walls are open, consider data drops.';
  expect(estimateLabor(p, history, text)[0]).toMatchObject({ newRuns: 8, hours: 6.8 });
});

it('does not invent extra pulls for delegated device families with unconfirmed counts', () => {
  const p = network([
    { ...route, room: '', endpoint: 'camera', locations: null, status: 'others', evidence: 'Builder wires cameras.' },
  ]);
  expect(wiringDemand(p, 'Builder wires cameras.')).toMatchObject({ networkRuns: 5 });
});

it('keeps existing camera drops separate from ceiling work and ignores transformer-powered doorbells', () => {
  const p = network();
  p.lines.push(part('Ring Wired Doorbell Pro', 1, 'Rear Door'));
  p.lines.at(-1)!.category = 'Surveillance > Cameras';
  expect(wiringDemand(p, 'Open studs.')).toMatchObject({ networkRuns: 8 });
  // The two exterior cameras have cable. The front entry remains unconfirmed.
  expect(wiringDemand(p, "On the exterior there's cables for cameras.")).toMatchObject({ networkRuns: 6 });
  expect(wiringDemand(p, 'There are cables for cameras.')).toMatchObject({ networkRuns: 5 });
  expect(wiringDemand(p, 'Do you have access points? Have drops for them? Yes.')).toMatchObject({ networkRuns: 3 });
  expect(wiringDemand(p, 'Do you have drops for the cameras?')).toMatchObject({ networkRuns: 8 });
});

it('keeps the explicit ownership of the network when other systems share a sentence', () => {
  const text = 'No cable to TVs and the electrician will run the Cat six.';
  expect(wiringDemand(network(), text)).toMatchObject({ networkRuns: 0 });
});

it('counts a shared trunk only once across shade control and network routes', () => {
  const p = network([
    { ...route, path: 'Common chase', locations: 1 },
    {
      ...route,
      room: 'Network',
      evidence: 'Pull five cables for access points.',
      endpoint: 'ap',
      path: 'Common chase',
      locations: 5,
    },
  ]);
  p.lines = p.lines.slice(0, 2);
  const t = estimateLabor(p, history, 'Open studs.')[0];
  // Open framing first pull 0.6, 5 extra branches @ 0.15, extra terminations @ 0.25
  expect(t).toMatchObject({ newRuns: 6, hours: 2.6 });
});

it('does not let an uncounted excluded TV outlet or an office jack consume unrelated AP and camera runs', () => {
  const routes: PrewireRoute[] = ['Office', 'TVs'].map((room) => ({
    ...route,
    room,
    endpoint: 'data',
    locations: null,
    status: 'reuse',
    evidence: 'No Ethernet to the TVs or the office.',
  }));
  expect(wiringDemand(network(routes), 'No Ethernet to the TVs or the office.').networkRuns).toBe(8);
});
