import { expect, it } from 'vitest';
import type { DraftPlan } from '@shared/schema/consultations';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { prewireAllowance } from '../../server/proposals/consultations/prewire';
import { reconcileWiringScope } from '../../server/proposals/consultations/prewire-scope';

type Reading = Parameters<typeof verifyPrewire>[0][number];

const turns = [
  'Knee wall near the landing.',
  'I can get in above this space.',
  'There is enough slack at both ends to move them without a splice.',
  'The leads can come off the backs of the plates from above.',
  'Let us look at the terrace.',
  'These two ends on the posts are the speaker wires.',
  'Use one at each of those wires.',
  'Just the two please.',
  'Music A and B, terrace left and right.',
  'We will test all four speaker runs before cutting anything.',
  'Two speakers in the music room, leave the plates and route both around the pipe.',
];
const indoor: Reading = {
  room: 'Music Room',
  endpoint: 'speaker',
  status: 'reuse',
  locations: 2,
  cablesPerLocation: 1,
  path: '',
  access: 'attic',
  transition: false,
  cuts: false,
  evidence: turns[8],
  cites: [1, 2, 3, 4, 9, 10, 11],
};
const outdoor: Reading = {
  ...indoor,
  room: 'Terrace',
  access: 'finished',
  evidence: turns[5],
  cites: [5, 6, 7, 8, 9, 10],
};

function plan(scope: string): DraftPlan {
  return {
    title: '',
    summary: '',
    scope,
    assumptions: [],
    rooms: [],
    lines: [],
    labor: [],
    openQuestions: [],
    finished: false,
  };
}
function assess(speech: string[], ...rows: Reading[]) {
  const questions = new Set<string>();
  const routes = completeRoutes(verifyPrewire(rows, speech, /private/i, questions), speech, questions);
  const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
  const wiring = prewireAllowance({ ...plan(''), prewire: routes }, history, speech.join(' '), [], (q) =>
    questions.add(q),
  );
  return { routes, wiring, questions: [...questions] };
}

it.each([
  [8, 5],
  [10, 6],
])('verifies both labeled pairs from either the inventory or the placement (%i, %i)', (a, b) => {
  const { routes, wiring, questions } = assess(
    turns,
    { ...indoor, evidence: turns[a] },
    { ...outdoor, evidence: turns[b] },
  );
  expect(routes).toHaveLength(2);
  for (const route of routes)
    expect(route).toMatchObject({ status: 'reuse', access: 'unknown', locations: 2, cablesPerLocation: 1 });
  expect(wiring).toMatchObject({ target: 0, newRuns: false, runs: 0, materials: [] });
  expect(questions).toEqual([]);
});

it('requires each cited part of the inspection and an undisputed reading', () => {
  for (const row of [indoor, outdoor]) {
    for (const n of row.cites!) {
      const cites = row.cites!.filter((v) => v !== n);
      expect(assess(turns, { ...row, cites }).routes[0].status).toBe('unknown');
      const redacted = turns.map((s, i) => (i + 1 === n ? 'Private: ' + s : s));
      expect(assess(redacted, row).routes[0].status).toBe('unknown');
    }
    for (const change of [
      { room: 'Balcony' },
      { locations: 3 },
      { cablesPerLocation: 2 },
      { access: 'blocked' as const },
      { transition: true },
      { cuts: true },
      { path: 'shared' },
      { status: 'unknown' as const },
      { cites: [...row.cites!, 30] },
    ]) {
      expect(assess(turns, { ...row, ...change }).routes[0].status).toBe('unknown');
    }
  }
  expect(assess(turns, { ...indoor, evidence: turns[10], cites: [11] }).routes[0].status).toBe('unknown');
});

it.each([
  [1, 'Maybe I can get in later.'],
  [2, 'Not enough slack at both ends to move them without a splice.'],
  [8, 'Music A and B, terrace left and left.'],
  [9, 'We might check all four speaker runs.'],
  [9, 'We will test all four speaker runs except one.'],
  [9, 'Will we check all four runs?'],
  [9, 'We will test all four remotes.'],
  [9, 'Homeowner: We will test all four speaker runs.'],
  [10, 'Two speakers in the garage, leave the plates and route both around the pipe.'],
] as const)('does not accept incomplete or speculative work in turn %i', (index, change) => {
  const text = turns.map((s, i) => (i === index ? change : s));
  const { routes, questions } = assess(text, { ...indoor, evidence: text[8] });
  expect(routes[0].status).toBe('unknown');
  expect(questions.length).toBeGreaterThan(0);
});

it.each([
  'Private: replace the music room speaker wires.',
  'The knee wall access is blocked.',
  'Run two speaker wires to the music room.',
  'The owner will move the music room leads.',
  'The electrician will handle the music room wires.',
  'We need a splice in one music room wire.',
  'The music room speaker cables are too short.',
])('respects a late uncited reversal for the affected pair only, %s', (s) => {
  const { routes, questions } = assess([...turns, ...Array<string>(12).fill('Okay.'), s], indoor, outdoor);
  expect(routes.slice(0, 2).map((r) => r.status)).toEqual(['unknown', 'reuse']);
  expect(questions.length).toBeGreaterThan(0);
});

it('keeps new cable work and disputed totals separate', () => {
  const fresh = assess([...turns, 'Pull two new speaker wires to the kitchen.'], indoor, outdoor);
  expect(fresh.routes.map((r) => r.status)).toEqual(['reuse', 'reuse', 'new']);
  expect(fresh.wiring.runs).toBe(2);
  const changed = assess([...turns, 'We found five speaker runs.'], indoor, outdoor);
  expect(changed.routes.map((r) => r.status)).toEqual(['unknown', 'unknown']);
  const data = assess([...turns, 'Pull one Cat6 cable to the terrace.'], indoor, outdoor);
  expect(data.routes.map((r) => r.status)).toEqual(['reuse', 'reuse', 'new']);
});

const first = 'Route a supplied four-meter stereo RCA cable through the cabinet from the turntable to the receiver.';
const second = 'Connect the CD changer to the second amp with a 2 m stereo RCA cable.';
const priced: DraftPlan['lines'] = [4, 2].map((length) => ({
  room: 'Music Room',
  key: String(length),
  source: 'catalog',
  productId: String(length),
  sku: String(length),
  manufacturer: '',
  model: '',
  category: '',
  name: 'Stereo RCA Cable ' + length + ' m',
  quantity: 1,
  system: 'Audio',
  note: '',
  priceCents: 100,
  costCents: 50,
  msrpCents: null,
  laborHoursPerUnit: 0,
  taxable: true,
  imageUrl: '',
}));
function scope(text: string, lines = priced) {
  const p = plan(text);
  p.lines = lines;
  reconcileWiringScope(p, undefined, false, (q) => p.openQuestions.push(q));
  return p;
}

it.each(['Supply both cables, then name the inputs.', 'Both cables are included.'])(
  'keeps the cabinet connections and their local recap, %s',
  (recap) => {
    const text = [first, second, recap].join(' ');
    expect(scope(text)).toMatchObject({ scope: text, openQuestions: [] });
  },
);

it.each([
  first.replace('cabinet', 'wall'),
  first.replace('cabinet', 'cabinet and through the ceiling'),
  first.replace('four-meter', 'twenty-meter'),
  first.replace('receiver.', 'receiver and pull one data cable.'),
  first + ' Pull two new speaker wires to the study.',
  first + ' Supply both cables.',
  [first, first, 'Both cables are included.'].join(' '),
  [first, second, 'Supply both cables, then run a new network cable.'].join(' '),
  [first, second, 'Install a data jack.', 'Both cables are included.'].join(' '),
])('does not use a local interconnect to clear different or uncertain work, %s', (text) => {
  expect(scope(text).openQuestions).toContainEqual(expect.stringContaining('Reconcile unpriced wiring'));
});

it('keeps the supply review when two priced leads in one room are not available', () => {
  const text = [first, second, 'Both cables are included.'].join(' ');
  for (const lines of [
    [],
    priced.slice(0, 1),
    ...[
      { room: 'Study' },
      { clientSupplied: true as const },
      { priceCents: 0 },
      { name: 'RCA splitter cable' },
      { note: 'Optional' },
    ].map((change) => [priced[0], { ...priced[1], ...change }]),
  ]) {
    expect(scope(text, lines).openQuestions).toContainEqual(expect.stringContaining('Reconcile unpriced wiring'));
  }
});
