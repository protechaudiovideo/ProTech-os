import { describe, expect, it } from 'vitest';
import { cables, conduits } from '@shared/conduit/profiles';

describe('Conduit profile data', () => {
  it('keeps saved profile references and supplier matches unambiguous', () => {
    for (const values of [
      conduits.map(c => c.id),
      cables.map(c => c.id),
      cables.flatMap(c => c.skus ?? []).map(sku => sku.trim().toLowerCase()),
    ]) {
      expect(new Set(values).size).toBe(values.length);
      expect(values).not.toContain('custom');
    }
  });

  it('uses the high end of published jacket tolerances and marks equivalents as estimates', () => {
    const bySku = (sku: string) => cables.find(c => c.skus?.includes(sku));
    expect(bySku('NST-CAT6-1000-BLU')).toMatchObject({ id: 'cat6', odMm: 6.2 });
    expect(bySku('U-CABLE-C6-CMR')).toMatchObject({ id: 'cat6-unifi', odMm: 6.1 });
    expect(bySku('SP-CAT6A-1000-BLU')?.odMm).toBe(8.5);
    expect(bySku('SP-144-500-WHT')?.odMm).toBe(7.7);
    expect(bySku('NST-162-500-WH')).toBe(bySku('NST-162-1000-BLK'));
    expect(bySku('NST-162-500-WH')?.odMm).toBe(5.6);
    expect(bySku('Lutron QSC-M')?.odMm).toBe(5.8);
    expect(bySku('BT974723')?.estimated).toBe(true);
    expect(bySku('16-6 LED Cable (500ft)')?.estimated).toBe(true);
  });

  it('converts the actual bore of each trade size with no shifts across omitted sizes', () => {
    const bore = (type: string, size: string) => conduits.find(c => c.id === type)?.sizes.find(s => s.size === size)?.idMm;
    expect(bore('emt', '1')).toBeCloseTo(1.049 * 25.4, 4);
    expect(bore('pvc40', '1')).toBeCloseTo(1.004 * 25.4, 4);
    expect(bore('pvc80', '1')).toBeCloseTo(0.910 * 25.4, 4);
    expect(bore('pvc80', '3 1/2')).toBeUndefined();
    expect(bore('pvc80', '4')).toBeCloseTo(3.737 * 25.4, 4);
    expect(bore('ent', '3/4')).toBeCloseTo(0.744 * 25.4, 4);
    expect(conduits.find(c => c.id === 'hdpe')?.estimated).toBe(true);
  });
});
