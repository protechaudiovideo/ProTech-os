import { expect, it } from 'vitest';
import { checkDependencies, reducedCoverage } from '../../server/proposals/consultations/estimate-dependencies';

const coverage = (name: string, sku: string, model: string, speech: string) => {
  const row = Object.freeze({ name, sku, model, quantity: 2 });
  const gaps = checkDependencies({ lines: [row], summary: '', scope: '' }, speech);
  return { missing: gaps.filter((g) => g.key.startsWith('scope.')), lost: reducedCoverage([row], []) };
};

it.each([
  ['Projector', 'adapter', 'projectors'],
  ['Speaker', 'bracket', 'speakers'],
  ['Access point', 'injector', 'access points'],
])('counts a %s sold with its accessory once even if the model or SKU repeats the description', (unit, part, role) => {
  const product = unit + ' with ' + part;
  for (const [sku, model] of [[product, 'S18'], ['P22', product], [product, product]]) {
    const { missing, lost } = coverage('Harbor ' + product, sku, model, 'Supply two ' + role + '.');
    expect(missing).toEqual([]);
    expect(lost).toEqual([role + ' (2 → 0)']);
    expect(coverage(product, sku, model, 'Supply three ' + role + '.').missing[0]?.question).toContain('lists 2');
  }
});

it.each([
  ['Wall bracket for speaker', 'Speaker with bracket', 'F8'],
  ['Speaker mount with screws', 'S-9', 'Speaker with mount'],
  ['Mount with speaker adapter', 'Adapter', 'A4'],
  ['Speaker', 'Bracket for speaker with hinge', 'G2'],
  ['Speaker', 'BA-32', 'Bracket for speaker with hinge'],
])('keeps an accessory conflict in %s, %s or %s on hold', (name, sku, model) => {
  const { missing } = coverage(name, sku, model, 'Supply two speakers.');
  expect(missing).toMatchObject([{ key: 'scope.speakers', critical: true }]);
});

it('keeps coverage identified by a bundle in a descriptive SKU', () => {
  const entry = coverage('Conversion kit', 'Kit with alarm bundle', '', 'Supply an alarm system.');
  expect(entry.missing).toEqual([]);
  expect(entry.lost).toContain('alarm system (2 → 0)');
});
