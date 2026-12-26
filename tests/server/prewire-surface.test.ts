import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { completeRoutes } from '../../server/proposals/consultations/prewire-extraction';
import { prewireAllowance } from '../../server/proposals/consultations/prewire';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
function line(name: string, quantity: number): DraftLine {
  return {
    key: name, name, source: 'pricelist', quantity, room: 'Hall', laborHoursPerUnit: 0, note: '',
    manufacturer: '', sku: name, productId: name, model: '', category: '', system: '', priceCents: 0,
    costCents: 0, msrpCents: null, taxable: true, imageUrl: '',
  };
}
function price(transcript: string, prewire: PrewireRoute[], devices: DraftLine[] = [], boxes = 1) {
  const p: DraftPlan = {
    title: '', scope: '', summary: '', assumptions: [], openQuestions: [], rooms: [],
    labor: [], prewire, finished: false, lines: [...devices, line('Cat 6 Cable', boxes)],
  };
  return prewireAllowance(p, { ...history, wiring: { samples: 8, median: 1, low: 1, high: 1 } }, transcript,
    devices, question => p.openQuestions.push(question));
}
const ap = line('Access Point', 8);
const camera = line('PoE Camera', 7);

it.each([
  ['open framing', 9],
  ['the open walls', 9],
  ['this finished home', 17.25],
  ['this existing house', 17.25],
  ['plaster and lath', 21],
  ['the stucco on this new construction', 12.75],
  ['the stucco in this existing home', 21],
])('counts 15 spoken network destinations once through %s, independently of box count', (surface, hours) => {
  const text = "Ben: We'll run one network cable to each of fifteen devices through " + surface + '.';
  const routes = completeRoutes([], [text], new Set());
  expect(routes).toMatchObject([{ locations: 15, cablesPerLocation: 1 }]);
  for (const boxes of [1, 6])
    expect(price(text, routes, [ap, camera], boxes)).toMatchObject({ target: hours, runs: 15, provisional: 0 });
});

it('uses a provisional pull per eligible device with no claim that the wall material requires penetration', () => {
  const p = price('New construction. The outside is stucco.', [], [ap, camera]);
  expect(p).toMatchObject({ target: 9, runs: 15, provisional: 15 });
  expect(p.basis).not.toContain('hard surfaces');
});

const route = (evidence: string, changes: Partial<PrewireRoute> = {}): PrewireRoute => ({
  room: 'Office', endpoint: 'data', status: 'new', locations: 1, cablesPerLocation: 1,
  path: '', access: 'unknown', cuts: false, transition: false, evidence, ...changes,
});

it('prices an explicit wall opening at finished access once', () => {
  const text = "Ben: We will open up the walls to run Cat6 to the office.";
  expect(price(text, [route(text)])).toMatchObject({ target: 1.15, cutsPossible: true });
  expect(price(text, [route(text, { cuts: true, transition: true })]).target).toBe(1.15);
});

it('shares one hard path and retains each cable finish and each destination branch', () => {
  const a = 'Pull a cable through the plaster and lath for the office.';
  const b = 'Run a cable through lath and plaster to the den.';
  const p = price(a + '\n' + b, [route(a, { cablesPerLocation: 2, path: 'A' }), route(b, { room: 'Den', path: 'A' })]);
  expect(p).toMatchObject({ target: 2.05, runs: 3 });
  expect(p.basis).toContain('Includes 0.25 crew h for hard surfaces');
});

it('does not transfer drilling to another destination or use historic median over a verified route', () => {
  const a = 'Pull a cable to the office.';
  const b = 'Pull a cable through stucco for the deck.';
  const p = price(a + '\n' + b, [route(a, { access: 'open' }), route(b, { room: 'Deck', access: 'finished' })]);
  expect(p.target).toBe(2);
  expect(p.byRoom.get('office')).toBeCloseTo(0.6);
  expect(p.byRoom.get('deck')).toBeCloseTo(1.4);
  expect(price(a, [route(a, { endpoint: 'ap', access: 'open' })], [line('Access Point', 1)]).target).toBe(0.6);
});

it.each([
  'We could drill through the stucco in the office for the network.',
  'The electrician will drill through stucco to run the office cable.',
  'We will run an office cable without drilling through the stucco.',
  'The office cable will use an existing hole through stucco.',
  'Run the office cable through stucco.\nNo drilling through stucco after all.',
  'The office is plaster and lath. Run cable on the surface.',
  'Pull the office cable. Drill through the stucco to mount the mailbox.',
])('requires affirmative, relevant access work for %s', text => {
  expect(price(text, [route(text)]).target).toBe(0.85);
});

it.each(['reuse', 'others', 'unknown'] as const)('no hard pull for %s routes', status => {
  const text = 'Pull a cable through the plaster and lath for the office.';
  expect(price(text, [route(text, { status })]).target).toBe(0);
});

it.each([
  'There are fifteen devices online.',
  'Run fifteen feet of network cable.',
  'Pull fifteen existing network drops.',
  'The builder will run one network cable to each of fifteen devices.',
  'Maybe run one network cable to each of fifteen devices.',
])('never derives 15 new runs from %s', text => {
  const routes = completeRoutes([], [text], new Set());
  expect(price(text, routes).runs).toBeLessThan(15);
});

it.each([
  ['Ben: This is new construction.', 9],
  ['Ben: This is an existing home.', 17.25],
  ['Ben: This is a finished house.', 17.25],
  ['Client: Is this new construction?', 12.75],
  ['Ben: At the last job it was new construction.', 12.75],
  ['Ben: This is new construction. The walls include some finished walls.', 12.75],
])('applies an unambiguous whole-house description to a separate network count in %s', (context, hours) => {
  const pull = "Ben: We'll run one network cable to each of fifteen devices.";
  const routes = completeRoutes([], [context, pull], new Set());
  expect(price(context + '\n' + pull, routes)).toMatchObject({ target: hours, runs: 15 });
});

it('does not transfer an AP wall opening to a different room', () => {
  const entry = { ...line('Access Point', 1), room: 'Entry' };
  const office = { ...line('Access Point', 1), room: 'Office' };
  const p = price('New construction. We need to cut drywall in the office for the network cable.', [], [entry, office]);
  expect(p.byRoom.get('entry')).toBeCloseTo(0.6);
  expect(p.byRoom.get('office')).toBeCloseTo(1.15);
});

it.each([
  'Is this new construction?',
  "We're not doing this at the moment. It isn't new construction.",
  'At the last job we ran all the cables before drywall.',
])('keeps provisional access unknown for %s', text => {
  expect(price(text, [], [ap, camera]).target).toBe(12.75);
});
