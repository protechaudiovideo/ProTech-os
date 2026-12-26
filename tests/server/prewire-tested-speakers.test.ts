import { expect, it } from 'vitest';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';

const visit = [
  'Both lines checked out.',
  'Individual runs to the closet, solid continuity and no shorts.',
  "We'll use what's here.",
  'The two speaker wires connect to the amplifier.',
  'Existing house, sun room.',
  'A pair of outdoor speakers on the posts.',
  'Both speaker runs tested good to the closet.',
];
type Reading = Parameters<typeof verifyPrewire>[0][number];
const row: Reading = {
  room: 'Sun Room',
  endpoint: 'speaker',
  status: 'reuse',
  locations: 2,
  cablesPerLocation: 1,
  access: 'finished',
  path: '',
  cuts: false,
  transition: false,
  evidence: visit[6],
  cites: visit.map((_, i) => i + 1),
};

function check(lines: string[], reading = row) {
  const questions = new Set<string>();
  const routes = completeRoutes(verifyPrewire([reading], lines, /private/i, questions), lines, questions);
  return { routes, questions: [...questions] };
}

it('retains two tested runs only when the inspection and the room recap agree', () => {
  const { cites, ...route } = row;
  expect(check(visit)).toEqual({ routes: [route], questions: [] });
  for (const id of cites!)
    expect(check(visit, { ...row, cites: cites!.filter((v) => v !== id) }).routes[0].status).toBe('unknown');
  for (const change of [
    { room: 'Dining Room' },
    { locations: 3 },
    { cablesPerLocation: 2 },
    { access: 'attic' as const },
    { transition: true },
    { cuts: true },
  ])
    expect(check(visit, { ...row, ...change }).routes[0].status).toBe('unknown');
});

it.each([
  [1, 'Individual runs to the office, solid continuity and no shorts.'],
  [1, 'Individual runs to the closet, solid continuity, one short.'],
  [2, "We might use what's here."],
  [2, "Owner: We'll use what's here."],
  [2, "Private: We'll use what's here."],
  [3, 'The two speaker terminals go in the back.'],
  [4, 'A different room.'],
  [5, 'One speaker on the post.'],
  [5, 'A pair of scissors.'],
] as const)('requires the cited inspection facts in turn %i', (i, changed) => {
  expect(check(visit.map((s, n) => (n === i ? changed : s))).routes[0].status).toBe('unknown');
});

it.each([
  'Private: replace the two speaker wires to the closet.',
  'The electrician will replace the cables.',
  'Do not use those speaker runs.',
  'One of the speaker wires has a short.',
  'Pull new speaker cables to the sun room.',
  'Only one checks out.',
  'Use only one speaker run.',
  'Both speaker runs tested good to the closet.',
])('preserves the hold after an uncited change, %s', (change) => {
  const result = check([...visit, change]);
  expect(result.routes[0].status).toBe('unknown');
  expect(result.questions.length).toBeGreaterThan(0);
});

it('keeps a separate new cable in another room', () => {
  expect(
    check([...visit, 'It is a short walk.', 'Pull one data cable to the office.']).routes.map((r) => r.status),
  ).toEqual(['reuse', 'new']);
});
