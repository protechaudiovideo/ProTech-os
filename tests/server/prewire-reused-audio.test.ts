import { expect, it } from 'vitest';
import type { DraftPlan } from '@shared/schema/consultations';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { prewireAllowance } from '../../server/proposals/consultations/prewire';

type Reading = Parameters<typeof verifyPrewire>[0][number];
const stereo = [
  'Where is the red and white cord?',
  'I’ve got it.',
  'We will use this.',
  'There is an open shelf.',
  'If I bring it behind there, it reaches with a foot to spare.',
];
const speakers = [
  'I have these two.',
  'They have banana plugs.',
  'We’ll keep them, one per speaker.',
  'Dress them behind the stands.',
];
function row(lines: string[], anchor = 0, offset = 0): Reading {
  const pair = lines === speakers;
  return {
    room: '',
    endpoint: pair ? 'speaker' : 'other',
    status: 'reuse',
    locations: pair ? 2 : 1,
    cablesPerLocation: 1,
    access: 'finished',
    transition: false,
    cuts: false,
    path: '',
    evidence: lines[anchor],
    cites: lines.map((_, i) => offset + i + 1),
  };
}

function assess(text: string[], ...rows: Reading[]) {
  const questions = new Set<string>();
  const verified = verifyPrewire(rows, text, /private/i, questions);
  const routes = completeRoutes(verified, text, questions);
  return { routes, questions: [...questions] };
}

it.each([0, 4])('verifies a loose stereo lead from anchor %i plus a pair of finished speaker leads', (anchor) => {
  const text = [...stereo, ...speakers, 'Nothing is going through the wall.'];
  const { routes, questions } = assess(text, row(stereo, anchor), row(speakers, 2, stereo.length));
  expect(routes).toMatchObject([
    { status: 'reuse', locations: 1, cablesPerLocation: 1 },
    { status: 'reuse', locations: 2, cablesPerLocation: 1 },
  ]);
  expect(questions).toEqual([]);
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    finished: false,
    assumptions: [],
    rooms: [],
    openQuestions: [],
    lines: [],
    labor: [],
    prewire: routes,
  };
  const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
  const cost = prewireAllowance(plan, history, text.join(' '), [], (q) => questions.push(q));
  expect(cost).toMatchObject({ target: 0, newRuns: false, runs: 0, materials: [] });
  expect(questions).toEqual([]);
});

it('keeps the original interconnect and a separate unresolved route independently', () => {
  const text = ['Here is my RCA lead.', "I'll reuse it.", 'It stays behind the cabinet.', 'Which cable goes upstairs?'];
  const hold = { ...row(text, 3), status: 'unknown' as const, cites: [4] };
  const { routes, questions } = assess(text, row(text.slice(0, 3)), hold);
  expect(routes.map((r) => r.status)).toEqual(['reuse', 'unknown']);
  expect(questions).toHaveLength(1);
});

it.each([
  'Take it through the wall.',
  'Cancel that cord.',
  'Do not use the RCA lead.',
  'The plug is damaged.',
  'Private: replace that cable instead.',
  "It won't reach.",
])('respects uncited contrary evidence %s', (change) => {
  const { routes, questions } = assess([...stereo, change], row(stereo));
  expect(routes[0].status).toBe('unknown');
  expect(questions).toHaveLength(1);
});

it('requires grounded, unambiguous possession, approval, location and counts', () => {
  for (const change of [
    { path: 'shared' },
    { transition: true },
    { cuts: true },
    { access: 'blocked' as const },
    { locations: 2 },
    { cablesPerLocation: 2 },
    { cites: [1, 2, 4, 5] },
    { cites: [1, 2, 3, 4, 5, 99] },
    { status: 'unknown' as const },
  ])
    expect(assess(stereo, { ...row(stereo), ...change }).routes[0].status).toBe('unknown');
  for (const decision of [
    "We'll use this if it works.",
    'I might keep it.',
    'We will use this shelf.',
    'Private: we will use this.',
  ]) {
    const text = [...stereo];
    text[2] = decision;
    expect(assess(text, row(text)).routes[0].status).toBe('unknown');
  }
  for (const change of ['Replace those speaker wires.', 'Run them inside the wall.', 'Never mind.']) {
    expect(assess([...speakers, change], row(speakers, 2)).routes[0].status).toBe('unknown');
  }
});

it('uses a typed decision if cited and keeps the original anchor when the choice is pronominal', () => {
  const text = [...stereo];
  text[2] = 'We will reuse your RCA cable.';
  expect(assess(text, row(text)).routes[0]).toMatchObject({ status: 'reuse', evidence: text[2] });
  expect(assess(stereo, row(stereo)).routes[0].evidence).toBe(stereo[0]);
});

it('never infers ownership from an unrelated shelf or a speculative fit', () => {
  for (const [index, value] of [
    [1, 'My shelf is ready.'],
    [4, 'If we can fit it behind there.'],
  ] as const) {
    const text = [...stereo];
    text[index] = value;
    expect(assess(text, row(text)).routes[0].status).toBe('unknown');
  }
});

it('retains a separate explicit data pull and honors later, targeted changes', () => {
  const data = 'Pull one Cat6 cable to the desk.';
  expect(assess([...stereo, data], row(stereo)).routes.map((r) => r.status)).toEqual(['reuse', 'new']);
  const text = [...stereo, ...speakers, ...Array<string>(25).fill('Okay.'), 'Replace both speaker cables.'];
  const result = assess(text, row(stereo), row(speakers, 2, stereo.length));
  expect(result.routes.map((r) => r.status)).toEqual(['reuse', 'unknown']);
});

it('holds speaker leads with unconfirmed counts, private decisions or missing inspection', () => {
  for (const cites of [
    [1, 2, 3, 4, 99],
    [1, 3, 4],
    [2, 3, 4],
  ]) {
    expect(assess(speakers, { ...row(speakers, 2), cites }).routes[0].status).toBe('unknown');
  }
  const text = [
    'I have two speaker wires with banana connectors.',
    'We will use both, one for each speaker.',
    'They sit behind the cabinet.',
  ];
  const model = { ...row(speakers, 2), evidence: text[0], cites: [1, 2, 3] };
  expect(assess(text, model).routes[0]).toMatchObject({ status: 'reuse', locations: 2, cablesPerLocation: 1 });
  text[1] = 'Private: ' + text[1];
  expect(assess(text, model).routes[0].status).toBe('unknown');
});
