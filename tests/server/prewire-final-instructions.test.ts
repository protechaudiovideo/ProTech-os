import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { cleanTranscript, compileDesign } from '../../server/proposals/consultations/design';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { changedWire } from '../../server/proposals/consultations/prewire-review';
import { networkWork } from '../../server/proposals/consultations/estimate-labor';
import { addInstallationMaterials } from '../../server/proposals/consultations/installation-materials';
import { prewireAllowance, bulkWire } from '../../server/proposals/consultations/prewire';

const camera = 'UVC-G6-Turret-W',
  stock = 'NST-CAT6-1000-BLU';
const inventory: DraftLine[] = [
  [camera, 'UniFi G6 Turret (White)'],
  [stock, 'Cat6 Bulk Cable 1000 ft'],
  ['UACC-Camera-JB-W', 'Camera Junction Box'],
].map(([sku, name]) => ({
  sku,
  name,
  model: sku,
  manufacturer: 'Catalog',
  key: sku,
  productId: sku,
  taxable: true,
  room: '',
  system: '',
  note: '',
  imageUrl: '',
  source: 'pricelist',
  category: sku === stock ? 'Wire' : 'Surveillance > Cameras',
  quantity: 1,
  priceCents: 22400,
  costCents: 12500,
  msrpCents: null,
  laborHoursPerUnit: 1,
}));
const rooms = ['Gallery', 'Hall'];
const proof =
  'ProTech will pull two new Cat6 home runs from the rack. One cable per camera. These are independent paths through open studs. ProTech will terminate both ends, label and test both runs.';
const script = [
  ...rooms.map((r) => 'Speaker 2: ProTech will install one camera in the ' + r + '.'),
  'Speaker 1: Two cameras.',
  'Speaker 2: ' + proof,
];
const rows: Parameters<typeof verifyPrewire>[0] = rooms.map((room, i) => ({
  room,
  status: 'new',
  endpoint: 'camera',
  path: '',
  access: 'open',
  transition: false,
  cuts: false,
  locations: 1,
  cablesPerLocation: 1,
  evidence: proof,
  cites: [i + 1, 3, 4, 5, 6, 7],
}));
function estimate(tail: string[], input = rows, again = false) {
  const raw = [...script, ...tail].join('\n');
  const speech = cleanTranscript(raw);
  const questions = new Set<string>();
  const verified = verifyPrewire(input, speech, /[$@]/, questions);
  const original = completeRoutes(verified, speech, questions);
  if (again) questions.clear();
  const plan: DraftPlan = {
    prewire: again ? completeRoutes(original, speech, questions) : original,
    title: 'Installation',
    scope: '',
    summary: '',
    assumptions: [],
    openQuestions: [...questions],
    lines: [],
    rooms: [],
    labor: [],
    finished: false,
  };
  compileDesign(
    plan,
    rooms.map((room, i) => ({
      room,
      role: 'camera',
      state: 'include',
      quantity: 1,
      model: '',
      anchor: 'one camera in the ' + room,
      cites: [i + 1, 3],
    })),
    inventory,
    raw,
    [],
    [],
  );
  addInstallationMaterials(plan, inventory, raw, []);
  const { endpoints } = networkWork(plan.lines);
  const allowance = prewireAllowance(
    plan,
    { eligible: 0, matches: [], accessories: [], notes: [], adjustments: [] },
    raw,
    endpoints,
    () => {},
  );
  return {
    rooms: plan.lines.filter((l) => l.sku === camera).map((l) => l.room),
    questions: plan.openQuestions,
    newWork: plan.prewire?.filter((r) => r.status === 'new').map((r) => r.room),
    price: plan.lines.filter(bulkWire).reduce((n, l) => n + l.quantity * l.priceCents, 0),
    hours: allowance.target,
    runs: allowance.runs,
    provisional: allowance.provisional,
  };
}
it('keeps the agreed pull through unrelated product changes', () => {
  const result = estimate(['Speaker 1: Actually, skip the television.']);
  expect(result).toMatchObject({ rooms, runs: 2, provisional: 0, price: 22400, hours: 1.2 });
  expect(result.questions).not.toContain(changedWire);
});
it.each([
  'Skip the television and cancel the runs.',
  'The electrician will pull these.',
  'Change that to three.',
  'Hold off on those.',
  'Cancel the wiring.',
  'Omit those cables.',
  'The builder will run both cables.',
  'Do not run those cables.',
  'Wait, make it four.',
  "Don't pull those.",
  'Hold off on those two runs.',
  'Cancel both runs.',
  'Cancel the runs but install the television.',
  'Hold off on those. Actually, go ahead.',
])('holds the changed pulls, stock and labor without removing the cameras — %s', (decision) => {
  const result = estimate(['Speaker 1: ' + decision]);
  expect(result).toMatchObject({ rooms, runs: 0, provisional: 0, price: 0, hours: 0 });
  expect(result.questions).toContain(changedWire);
});
it('does not infer the same cancelled camera runs if the first reading omitted the routes', () => {
  const result = estimate(['Speaker 1: Hold off on those.'], []);
  expect(result).toMatchObject({ rooms, runs: 0, provisional: 0, price: 0, hours: 0 });
  expect(result.questions).toContain(changedWire);
});
it.each([0, 1])('only holds the room that changed in the grouped quote — %i', (i) => {
  const result = estimate(['Speaker 1: Cancel the cable in the ' + rooms[i] + '.']);
  expect(result).toMatchObject({ rooms, newWork: [rooms[1 - i]], runs: 1, provisional: 0, price: 22400 });
  expect(result.questions).toContain(changedWire);
});

it.each(['The builder will pull those.', 'Cancel the runs.', 'Change that to three.', 'Hold off on those.'])(
  'does not restore the withdrawn work on a separate model correction — %s',
  (reply) => {
    const result = estimate(['Speaker 1: ' + reply], rows, true);
    expect(result).toMatchObject({ rooms, runs: 0, hours: 0, provisional: 0, price: 0 });
    expect(result.questions).toContain(changedWire);
  },
);
it.each([
  'The electrician will install that thermostat.',
  'Skip that remote.',
  'Actually, skip the wiring in the garage.',
  'Cancel the speaker wiring.',
  'Change it to black.',
  'The electrician will run the power cables.',
  'Skip the patch cables.',
])('keeps unrelated assignments, rooms and scope decisions independent — %s', (reply) => {
  const result = estimate(['Speaker 1: ' + reply]);
  expect(result).toMatchObject({ rooms, runs: 2, price: 22400 });
  expect(result.questions).not.toContain(changedWire);
});
it('does not suppress a separate confirmed route in another room', () => {
  const next = 'Run one new Cat6 drop in the library.';
  const result = estimate(
    ['The electrician will pull those.', next],
    [...rows, { ...rows[0], room: 'Library', endpoint: 'data', evidence: next, cites: [9] }],
  );
  expect(result).toMatchObject({ rooms, runs: 1, newWork: ['Library'], price: 22400, provisional: 0 });
});
