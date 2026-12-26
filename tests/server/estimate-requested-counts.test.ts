import { expect, it } from 'vitest';
import { checkDependencies, reducedCoverage } from '../../server/proposals/consultations/estimate-dependencies';

const part = (name: string, quantity: number) => ({ name, sku: '', quantity });
const counts = (text: string, ...lines: ReturnType<typeof part>[]) =>
  checkDependencies({ lines, scope: '', summary: '' }, text).filter((g) => g.key.startsWith('scope.'));

it('does not increment an order because of an unrelated purchase or service conversation', () => {
  const text =
    'Install four security cameras. Keep the doorbell. ' +
    'It is more if you call after getting a new phone and need to open the cameras. ' +
    'There is more storage on my new tablet for the cameras.';
  expect(counts(text, part('IP camera', 4))).toEqual([]);
  const gaps = counts(text, part('IP camera', 3), part('Video doorbell camera', 1));
  expect(gaps).toHaveLength(1);
  expect(gaps[0].question).toContain('4 or more');
});

it.each(['Add one more camera.', 'Install another outdoor camera.', 'Include an additional PoE camera.'])(
  'preserves the additional device in %s',
  (tail) => {
    const text = 'Install four cameras. ' + tail;
    expect(counts(text, part('IP camera', 4))[0]?.question).toContain('5 or more');
    expect(counts(text, part('IP camera', 5))).toEqual([]);
  },
);

it('distinguishes a hypothetical future upgrade from a final order or cancellation', () => {
  const discussion =
    'If down the road you want to add a subwoofer, you can. Unless this is a buy two TVs trip, one is fine.';
  expect(counts(discussion)).toEqual([]);
  expect(counts(discussion + ' Actually install one subwoofer.')).toMatchObject([
    { key: 'scope.subwoofers', critical: true },
  ]);
  expect(counts('Add two cameras. What if we skip the cameras?', part('IP camera', 1))[0]?.question).toContain(
    '2 or more',
  );
  expect(
    counts('Install two TVs. If you want to add another TV later, we can.', part('OLED TV', 1))[0]?.question,
  ).toContain('2 or more');
});

it('compares physical speaker coverage without changing package order quantities or crediting mounts', () => {
  const pair = part('Outdoor Speakers (White, Pair)', 1);
  expect(counts('Install two outdoor speakers.', pair)).toEqual([]);
  expect(counts('Install two pairs of outdoor speakers.', pair)[0]?.question).toContain('4 or more');
  expect(counts('Install three speakers.', pair, part('Speaker Mount (Pair)', 1))[0]?.question).toContain('lists 2');
  expect(counts('Install two speakers.', part('Ceiling speaker', 1))[0]?.question).toContain('lists 1');
  expect(reducedCoverage([pair], [part('Outdoor speaker', 1)])).toEqual(['speakers (2 → 1)']);
  expect(reducedCoverage([pair], [part('Outdoor speaker', 2)])).toEqual([]);
  expect(pair.quantity).toBe(1);
});
