import { describe, expect, it } from 'vitest';
import { retentionSkus, sizeRetention } from '../../server/proposals/consultations/retention';

const catalog = retentionSkus.map((sku) => ({ sku }));
const liveSizes = catalog.filter((p) => p.sku !== 'UACC-HDD-E-8TB');
const camera = (quantity: number, sku = 'UVC-G6-Turret-W') => ({ sku, quantity });
const doorbell = camera(1, 'UVC-G6-Entry');

describe('ProTech motion retention', () => {
  it('sums a mixed installation and prices the smallest available single drive', () => {
    const devices = [camera(1), camera(2, 'UVC-G6-Pro-Turret'), doorbell, camera(3, 'UACC-Camera-JB-W')];
    // 38 Mbit/s × 62 days × 25% → 6.36 TB of events plus 15% of the drive held back.
    const result = sizeRetention(devices, liveSizes);
    expect(result).toMatchObject({
      requiredTB: 7.49,
      capacityTB: 10,
      sku: '10TB WD Purple Pro Surveillance Internal Hard Drive HDD',
      issue: null,
    });
    for (const text of ['62 days', '25% motion', '15% reserve', 'G6 Entry', 'no redundancy'])
      expect(result.note).toContain(text);
    expect(sizeRetention(devices, catalog)).toMatchObject({ capacityTB: 8, sku: 'UACC-HDD-E-8TB' });
    expect(sizeRetention([camera(2), doorbell], liveSizes)).toMatchObject({ requiredTB: 5.52, capacityTB: 10 });
  });

  it('counts recording cameras and the Entry package camera allowance, excluding a separate Ring system', () => {
    expect(sizeRetention([camera(4), camera(1, 'Wired Doorbell Pro')], catalog).capacityTB).toBe(8);
    expect(sizeRetention([camera(4), doorbell], catalog).capacityTB).toBe(10);
    expect(sizeRetention([camera(1, 'UVC-G5-Bullet'), doorbell], catalog).requiredTB).toBe(2.57);
    expect(sizeRetention([doorbell], catalog).requiredTB).toBe(1.58);
  });

  it('honors higher activity and longer targets but never sizes below two full months', () => {
    expect(sizeRetention([camera(3)], catalog, { days: 30 }).requiredTB).toBe(5.91);
    expect(sizeRetention([camera(3)], catalog, { days: 100 }).capacityTB).toBe(10);
    expect(sizeRetention([camera(3)], catalog, { motionPercent: 50 }).capacityTB).toBe(16);
    expect(sizeRetention([camera(3)], catalog, { motionPercent: 100 })).toMatchObject({
      capacityTB: 24,
      requiredTB: 23.64,
    });
    expect(sizeRetention([camera(4)], catalog, { motionPercent: 100 }).sku).toBeNull();
  });

  it('does not swap explicit drive sizes, invent inventory, or quote undersized storage', () => {
    const withSix = [...liveSizes, { sku: '6TB WD Purple Pro Surveillance Internal Hard Drive HDD' }];
    expect(sizeRetention([camera(1)], withSix).capacityTB).toBe(10);
    expect(sizeRetention([camera(1)], withSix, { requestedTB: 6 }).issue).toContain('7200 RPM');
    expect(sizeRetention([camera(1)], catalog, { requestedTB: 16 }).capacityTB).toBe(16);
    expect(sizeRetention([camera(5)], catalog, { requestedTB: 8 }).issue).toContain('falls short');
    expect(sizeRetention([camera(1)], liveSizes, { requestedTB: 8 }).issue).toContain('unavailable');
    expect(sizeRetention([camera(3)], []).sku).toBeNull();
    expect(sizeRetention([camera(3)], [...catalog, ...catalog]).issue).toContain('duplicate');
    expect(sizeRetention([camera(13)], catalog).sku).toBeNull();
  });

  it('holds missing counts, unknown camera rates, invalid data and excessive device loads', () => {
    for (const lines of [[], [camera(0)], [camera(0.5)], [camera(3), camera(1, 'UVC-AI-PTZ-B')], [camera(19)]]) {
      const result = sizeRetention(lines, catalog);
      expect(result.issue).toBeTruthy();
      expect(result.sku).toBeNull();
    }
    for (const motionPercent of [0, -1, 101, NaN])
      expect(sizeRetention([doorbell], catalog, { motionPercent }).sku).toBeNull();
  });
});
