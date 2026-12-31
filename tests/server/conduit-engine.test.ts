import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { calculate, materialList, runSchema, type Run } from '@shared/conduit/engine';
import { cables, conduits } from '@shared/conduit/profiles';

const run: Run = {
  name: 'Attic', type: 'emt', size: '1 1/4', expansion: false,
  cables: [{ id: 'cat6', qty: 6 }, { id: 'speaker-14-4', qty: 2 }],
};
const custom: Run = {
  name: 'Sleeve', type: 'custom', size: 'custom', customIdMm: 10, expansion: false,
  cables: [{ id: 'custom', qty: 1, customOdMm: 1, label: 'Sample' }],
};

describe('Conduit fill', () => {
  it('checks mixed cable jackets against the inside diameter and returns independent spare counts', () => {
    const result = calculate(run);
    expect(result.fill).toBeCloseTo(28.4232, 3);
    expect(result).toMatchObject({ target: 35, status: 'comfortable', recommended: '1 1/4', estimated: false });
    expect(result.remaining.map(c => c.qty)).toEqual([2, 1]);
    expect(result.comparisons.find(c => c.size === '1')).toMatchObject({ status: 'over' });
    expect(result.details.map(c => c.odMm)).toEqual([6.2, 7.7]);
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it('changes the planning target without adding cables or changing the actual fill', () => {
    const result = calculate({ ...run, expansion: true });
    expect(result).toMatchObject({ target: 25, status: 'tight', recommended: '1 1/2' });
    expect(result.remaining.map(c => c.qty)).toEqual([0, 0]);
    expect(result.fill).toBe(calculate(run).fill);
  });

  it('keeps the exact 25%, 35% and 40% boundaries inclusive, even with decimals', () => {
    const at = (qty: number, expansion = false) => calculate({
      ...custom, customIdMm: 1, expansion, cables: [{ id: 'custom', customOdMm: 0.1, qty }],
    });
    expect(at(25, true)).toMatchObject({ fill: 25, status: 'comfortable' });
    expect(at(26, true).status).toBe('tight');
    expect(at(35)).toMatchObject({ fill: 35, status: 'comfortable' });
    expect(at(36).status).toBe('tight');
    expect(at(40).status).toBe('tight');
    expect(at(41)).toMatchObject({ status: 'over', recommended: null, remaining: [{ qty: 0 }] });
    expect(at(1).remaining[0].qty).toBe(34);
    expect(at(41).remaining[0].maxAlone).toBe(35);
  });

  it('reports an overfull run without hiding overflow or recommending an inadequate size', () => {
    const result = calculate({ ...run, cables: [{ id: 'cat6', qty: 10_000 }] });
    expect(result.fill).toBeGreaterThan(100);
    expect(result.recommended).toBeNull();
    expect(result.remaining[0].qty).toBe(0);
  });

  it('supports a blank draft and distinguishes device assignments with the same cable type', () => {
    expect(calculate({ ...run, cables: [] })).toMatchObject({ fill: 0, recommended: null, details: [] });
    const rows = [1, 2].map(n => ({ id: 'cat6', qty: 3, deviceId: String(n), deviceName: 'Kitchen' }));
    const data = runSchema.parse({ ...run, cables: [...rows, run.cables[1]] });
    expect(data.cables.slice(0, 2)).toEqual(rows);
    expect(calculate(data).fill).toBe(calculate(run).fill);
  });

  it('works for all trade sizes and cable profiles and flags provisional dimensions', () => {
    for (const family of conduits) {
      for (const selection of family.sizes) {
        const result = calculate({ ...run, type: family.id, size: selection.size });
        expect(result.idMm).toBe(selection.idMm);
        expect(result.estimated).toBe(!!family.estimated);
        expect(Number.isFinite(result.fill)).toBe(true);
      }
    }
    for (const cable of cables) {
      const result = calculate({ ...run, cables: [{ id: cable.id, qty: 1 }] });
      expect(result.estimated).toBe(!!cable.estimated);
      expect(result.fill).toBeCloseTo((cable.odMm / result.idMm) ** 2 * 100, 8);
    }
  });

  it('rejects unknown profiles, invalid dimensions, overrides and invalid counts before calculation', () => {
    for (const patch of [
      { name: ' ' }, { type: 'unknown' }, { size: '47' }, { customIdMm: 50 },
      { type: 'custom', size: 'custom' }, { type: 'custom', customIdMm: 20 },
      { type: 'custom', size: 'custom', customIdMm: 0 }, { stockFt: 0 }, { lengthFt: -2 },
      { heightFt: Infinity }, { heightFt: 0.00001 }, { unexpected: true },
      { cables: Array(201).fill(run.cables[0]) },
    ]) expect(runSchema.safeParse({ ...run, ...patch }).success).toBe(false);
    for (const patch of [
      { id: 'missing' }, { qty: 0 }, { qty: 0.2 }, { qty: 10_001 }, { customOdMm: 4 },
      { id: 'custom' }, { id: 'custom', customOdMm: NaN }, { id: 'custom', customOdMm: -4 },
      { id: 'custom', customOdMm: 1.0000001 }, { deviceId: 'x'.repeat(256) },
    ]) expect(runSchema.safeParse({ ...run, cables: [{ ...run.cables[0], ...patch }] }).success).toBe(false);
    expect(() => z.toJSONSchema(runSchema, { io: 'input' })).not.toThrow();
  });
});

describe('Conduit stock planning', () => {
  it('sums the run and rise once and rounds up only after pooling matching lengths', () => {
    const result = materialList([
      { ...run, lengthFt: 13.8, heightFt: 1.2, stockFt: 10 },
      { ...run, name: 'Garage', heightFt: 5, stockFt: 10 },
    ]);
    expect(result).toMatchObject({
      complete: true, missing: [],
      groups: [{ type: 'emt', size: '1 1/4', stockFt: 10, lengthFt: 20, pieces: 2, runs: ['Attic', 'Garage'] }],
    });
    expect(materialList([{ ...run, stockFt: 10, lengthFt: 20.0001 }]).groups[0].pieces).toBe(3);
    expect(materialList([{ ...run, stockFt: 0.1, lengthFt: 0.1, heightFt: 0.2 }]).groups[0].pieces).toBe(3);
  });

  it('keeps flexible runs continuous and reuses only offcuts that fit the next full length', () => {
    const flex = (lengthFt: number) => ({ ...run, type: 'ent', lengthFt, stockFt: 100 });
    expect(materialList([flex(60), flex(60), flex(60)]).groups[0].pieces).toBe(3);
    expect(materialList([flex(40), flex(40), flex(60), flex(60)]).groups[0].pieces).toBe(2);
    const long = materialList([{ ...flex(90), heightFt: 12 }]);
    expect(long).toMatchObject({ complete: false, groups: [], missing: [{ longerRoll: true }] });
  });

  it('separates trade sizes, families, custom IDs and stock lengths', () => {
    const batch = [run, { ...run, type: 'pvc40' }, { ...run, size: '1' }, custom, { ...custom, customIdMm: 11 }];
    const result = materialList([
      ...batch.map(entry => ({ ...entry, lengthFt: 15, stockFt: 10 })),
      { ...run, stockFt: 20, lengthFt: 15 },
    ]);
    expect(result.groups.map(group => group.pieces)).toEqual([2, 2, 2, 2, 2, 1]);
  });

  it('keeps missing lengths, stock and empty conduits out of piece counts, with explicit flags', () => {
    expect(materialList([])).toEqual({ groups: [], missing: [], complete: false });
    const result = materialList([
      { ...run, stockFt: 10, lengthFt: 0 },
      { ...run, name: 'Porch', lengthFt: 33 },
      { ...run, name: 'Spare', stockFt: 10, heightFt: 5, cables: [] },
      { ...run, name: 'Ready', stockFt: 10, heightFt: 5 },
    ]);
    expect(result).toMatchObject({
      complete: false,
      groups: [{ runs: ['Ready'], pieces: 1 }],
      missing: [
        { name: 'Attic', length: true, stock: false, cables: false },
        { name: 'Porch', length: false, stock: true, cables: false },
        { name: 'Spare', length: false, stock: false, cables: true },
      ],
    });
    expect(() => materialList([{ ...run, stockFt: -1 }])).toThrow();
  });
});
