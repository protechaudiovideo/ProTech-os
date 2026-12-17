import { describe, expect, it } from 'vitest';
import { catalogManualIndex, manualCoverage, matchesManual } from '@shared/projects/catalog-manuals';

const speaker = { id: 'a', manufacturer: 'Ambisonic Systems', sku: '1662158', model: 'AM3600IW' };
const guide = { id: 'g', name: 'Marquee in-wall speakers', fileName: 'Ambisonic - AM3600IW, AM5600IW - Installation.pdf' };

describe('catalog manuals', () => {
  it('keeps the full Yale residential model suffix when matching the D-Tools brand', () => {
    const lock = { manufacturer: 'Yale Locks - Residential', sku: 'YRD216NR-619', model: '' };
    const doc = { ...guide, fileName: 'Yale - YRD216NR-619 - Installation.pdf' };
    expect(matchesManual(lock, doc)).toBe(true);
    expect(matchesManual({ ...lock, sku: 'YRD216NR-620' }, doc)).toBe(false);
  });
  it('links one renamed PDF to multiple product IDs without guessing at similar variants', () => {
    const result = catalogManualIndex([speaker, { ...speaker, id: 'b', model: 'AM5600IW' },
      { ...speaker, id: 'c', model: 'AM3600IW-B' }], [guide]);
    expect([...result.keys()]).toEqual(['a', 'b']);
    expect(result.get('b')).toEqual([guide]);
  });
  it('uses either the exact model or SKU and leaves missing documents out', () => {
    const bySku = { ...guide, fileName: 'Ambisonic Systems - 1662158 - Owner guide.pdf', id: 'sku' };
    expect(catalogManualIndex([speaker], [guide, bySku]).get(speaker.id)).toEqual([guide, bySku]);
    expect(matchesManual(speaker, { ...guide, fileStatus: 'missing' })).toBe(false);
    expect(matchesManual({ ...speaker, manufacturer: 'Other' }, guide)).toBe(false);
  });
  it('handles aliases and preserves meaningful punctuation and model suffixes', () => {
    const injector = { manufacturer: 'UniFi', model: '', sku: 'U-PoE++' };
    const doc = { ...guide, fileName: 'Ubiquiti Networks - U-PoE++ - Instructions.pdf' };
    expect(matchesManual(injector, doc)).toBe(true);
    expect(matchesManual({ ...injector, sku: 'U-PoE' }, doc)).toBe(false);
    expect(matchesManual({ ...injector, sku: 'U-PoE++-US' }, doc)).toBe(false);
  });
  it('recognizes older exact manufacturer and model titles, excluding partial names', () => {
    const old = { ...guide, fileName: 'scan.pdf', name: 'Ambisonic Systems AM3600IW User Guide' };
    expect(matchesManual(speaker, old)).toBe(true);
    expect(matchesManual(speaker, { ...old, name: 'Other AM3600IW' })).toBe(false);
    expect(matchesManual(speaker, { ...old, name: 'Ambisonic Systems AM3600IW-B' })).toBe(false);
    expect(manualCoverage('scan.pdf')).toBeNull();
    expect(manualCoverage('Brand - , - Manual.pdf')).toBeNull();
  });
});

it('matches online guides by their complete model and rejects unrelated finishes', () => {
  const doc = { id:'online', fileName:'__link__', name:'UniFi - UVC-G6-INS-W - Installation' };
  expect(matchesManual({manufacturer:'Ubiquiti Networks',model:'UVC-G6-INS-W',sku:''},doc)).toBe(true);
  expect(matchesManual({manufacturer:'UniFi',model:'UVC-G6-INS-B',sku:''},doc)).toBe(false);
});

it('retains exact model coverage after giving online and legacy manuals readable titles', () => {
  const online = {
    id: 'link', name: 'UniFi U7 Pro Wall — Installation Guide', fileName: '__link__',
    matchName: 'UniFi - U7-Pro-Wall-US, U7-Pro-Wall-EU - Installation',
  };
  const base = { manufacturer: 'UniFi', model: '', sku: 'U7-Pro-Wall-US' };
  expect(matchesManual(base, online)).toBe(true);
  expect(matchesManual({ ...base, sku: 'U7-Pro-Wall-EU' }, online)).toBe(true);
  expect(matchesManual({ ...base, sku: 'U7-Pro-Wall' }, online)).toBe(false);
  expect(matchesManual(base, { ...online, fileStatus: 'missing' })).toBe(false);
  const legacy = { ...online, fileName: 'old.pdf', matchName: 'UniFi U7-Pro-Wall-US' };
  expect(matchesManual(base, legacy)).toBe(true);
  expect(matchesManual({ ...base, sku: 'U7-Pro-Wall-EU' }, legacy)).toBe(false);
});
