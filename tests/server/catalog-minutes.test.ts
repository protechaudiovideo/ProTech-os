import { describe, expect, it } from 'vitest';
import { catalogAllowances } from '@shared/proposals/catalog-allowances';
import { defaultCatalogHours, deviceDefaults, effectiveCatalogLabor } from '@shared/proposals/device-labor';

describe('per-device programming defaults for new proposals', () => {
  it('accepts the original duration and the updated duration exactly once for every revised product', () => {
    for (const [key, [prior, installMinutes, programmingMinutes]] of Object.entries(catalogAllowances)) {
      const [manufacturer, ...part] = key.split('|');
      const product = { manufacturer, sku: part.join('|') };
      const expected = {
        laborHoursPerUnit: Math.round(((installMinutes + programmingMinutes) * 100) / 60) / 100,
        deviceLabor: { installMinutes, programmingMinutes },
      };
      for (const hours of [prior / 60, Math.round((prior * 100) / 60) / 100, expected.laborHoursPerUnit]) {
        expect(effectiveCatalogLabor(product, hours), key).toEqual(expected);
        expect(defaultCatalogHours(product, hours), key).toBe(expected.laborHoursPerUnit);
        expect(deviceDefaults(product, hours), key).toEqual(expected.deviceLabor);
      }
      expect(deviceDefaults(product, 0, true), key).toEqual({ installMinutes: 0, programmingMinutes: 0 });
    }
  });

  it.each([
    ['August Home', '853984006052', 7.8, 7.5, 0], // 0.13 h in the editor
    ['UniFi', 'U7-Pro', 30, 30, 15],
    ['UniFi', 'U6+', 60, 30, 15],
    ['Araknis Networks', 'AN-520-AP-O', 30, 30, 0],
    ['Araknis Networks', 'AN-110-SW-R-16', 30, 30, 0],
    ['Araknis Networks', 'AN-220-SW-R-24-POE', 30, 30, 45],
    ['UniFi', 'USW-Flex (46W)', 30, 30, 30],
    ['UniFi', 'USW-48-PoE (195W)', 60, 60, 45],
    ['UniFi', 'UDM-Pro', 60, 15, 45],
    ['UniFi', 'UDM-SE (180W)', 140, 20, 45],
    ['UniFi', 'UACC-Camera-JB-B', 15, 15, 0],
    ['UniFi', 'UP-AlarmHub-Kit', 120, 60, 60],
    ['Binary', 'B-660-MTRX-4X4', 105, 45, 75],
    ['AVPro Edge', 'AC-MX-42', 105, 45, 60],
    ['Control4', 'C4-CORE3', 270, 30, 240],
    ['Ring', 'Retrofit Kit with 5-Piece Alarm Bundle', 0, 60, 60],
    ['Ring', 'Retrofit Kit with 5-Piece Alarm Bundle', 60, 60, 60],
    ['Extra', 'Parts & Materials', 0, 0, 0],
  ] as const)('prices one %s %s from %s minutes', (manufacturer, sku, old, installMinutes, programmingMinutes) => {
    expect(deviceDefaults({ manufacturer, sku }, old / 60)).toEqual({ installMinutes, programmingMinutes });
  });

  it('does not infer setup from a name, unreviewed item, manual time, or stock quantity', () => {
    const radio = { manufacturer: 'UniFi', name: 'UniFi U7 Pro', sku: ' U7-PRO ' };
    expect(deviceDefaults({ ...radio, manufacturer: 'Other' }, 0.5)?.programmingMinutes).toBe(0);
    expect(deviceDefaults({ ...radio, sku: 'U7-Pro-NEW' }, 0.5)?.programmingMinutes).toBe(0);
    expect(deviceDefaults(radio, 2)).toEqual({ installMinutes: 120, programmingMinutes: 0 });
    expect(deviceDefaults(radio, 0.01)).toBeUndefined();
    expect(effectiveCatalogLabor({ name: 'Cat 6 cable', sku: 'NST-CAT6-1000-BLU' }, 0.01)).toEqual({
      laborHoursPerUnit: 0, deviceLabor: undefined,
    });
  });
});
