import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { reviewLandscapeAudio } from '../../server/proposals/consultations/installation-audio';
import { estimateCompleteness } from '../../server/proposals/consultations/estimate-completeness';
import {
  toAmplifierData,
  toSpeakerData,
  type Catalog,
  type AmplifierRow,
  type SpeakerRow,
} from '../../server/origin/engine';
import speakerSeed from '../../server/origin/data/speakers_seed.json';
import ampSeed from '../../server/origin/data/amps_seed.json';

// Exercise the shipped speaker and amplifier profiles without seeding a database.
const row = (record: object, id: number) => ({
  ...Object.fromEntries(
    Object.entries(record).map(([k, v]) => [
      k
        .replace(/_(\w)/g, (_, c) => c.toUpperCase())
        .replace(/(\d)ohm$/, '$1Ohm')
        .replace(/Hiz/g, 'HiZ'),
      v,
    ]),
  ),
  id,
});
const catalog: Catalog = {
  amps: ampSeed.map((a, i) => toAmplifierData(row(a, i) as AmplifierRow)),
  speakers: new Map(speakerSeed.map((s, i) => [String(i), toSpeakerData(row(s, i) as SpeakerRow)])),
};
const satellite: DraftLine = {
  key: 'sat',
  manufacturer: 'Ambisonic Systems',
  sku: '1089485',
  model: 'LSR60',
  name: 'Ambisonic 6" Ribbon Landscape Speaker',
  quantity: 2,
  room: 'Patio',
  category: 'Speakers > Satellite',
  system: 'Audio',
  priceCents: 10000,
  costCents: 8000,
  msrpCents: null,
  laborHoursPerUnit: 0.25,
  source: 'pricelist',
  productId: 's',
  taxable: true,
  imageUrl: '',
  note: '',
};
const sub = {
  ...satellite,
  key: 'sub',
  sku: '0HDR-AW-8ohm',
  model: '8 Ohm 10" Outdoor Hardscape Subwoofer',
  name: 'Ambisonic 10" Hardscape Subwoofer (8 ohms)',
  quantity: 1,
};
const amp = {
  ...satellite,
  key: 'a',
  manufacturer: 'Origin Acoustics',
  sku: 'PROA250.2',
  model: 'PROA250.2 4-Channel 250W Amplifier',
  name: 'Origin Acoustics Pro 4-Channel Amplifier (250 W)',
  quantity: 1,
};
const plan = (...lines: DraftLine[]): DraftPlan => ({
  title: '',
  summary: '',
  scope: '',
  rooms: [],
  labor: [],
  assumptions: [],
  openQuestions: [],
  lines,
  finished: true,
});

it('flags a conditional hardscape load against a held model without quoting or editing any hardware', () => {
  const p = plan(satellite, sub);
  p.pendingProducts = [
    { name: amp.name, query: 'Origin Pro', manufacturer: amp.manufacturer, sku: amp.sku, status: 'needs_review' },
  ];
  const original = structuredClone(p);
  reviewLandscapeAudio(p, catalog);
  const holds = [...p.openQuestions];
  reviewLandscapeAudio(p, catalog);
  expect(p).toEqual({ ...original, finished: false, openQuestions: holds });
  expect(holds.join(' ')).toContain('quote lists 0HDR-AW-8ohm');
  expect(holds.join(' ')).toMatch(/If the subwoofer is 10HDR-AW-8ohm.*600 W at 8 Ω.*ProA250.2 at 125 W.*No bridged/);
  const result = estimateCompleteness(p, {
    hours: 2,
    checks: [],
    gaps: [],
    engineering: { status: 'local', findings: [], searches: 0, costCents: 0 },
  });
  expect(result.status).toBe('incomplete');
  expect(result.blockers).toEqual(expect.arrayContaining(holds));
});
it('keeps source and channel mapping open even with a Port and an unrelated Sonos Amp', () => {
  const p = plan(
    satellite,
    ...['Amp', 'Port'].map((model) => ({
      ...amp,
      manufacturer: 'Sonos',
      sku: 'SONOS-' + model,
      room: 'Media cupboard',
      name: 'Sonos ' + model,
      model,
    })),
  );
  reviewLandscapeAudio(p, catalog);
  expect(p.openQuestions.join(' ')).toMatch(/amplifier, source, speaker outputs/);
  expect(p.openQuestions.join(' ')).not.toContain('125 W');
});
it('checks each model independently and reads current profile values, including bridge ratings', () => {
  const p = plan(satellite, { ...sub, sku: '10HDR-AW-8OHM' }, amp);
  const latest = {
    ...catalog,
    amps: catalog.amps.map((a) => ({
      ...a,
      hasBtl: true,
      btlPower: { ...a.btlPower, '8ohm': 900 },
      powerPerChannel: { ...a.powerPerChannel, '8ohm': 110 },
    })),
  };
  reviewLandscapeAudio(p, latest);
  const text = p.openQuestions.join(' ');
  expect(text).toMatch(/10HDR-AW-8ohm.*110 W per channel.*900 W bridged/);
  expect(text).not.toMatch(/If the subwoofer|LSR60 calculator load|quote lists/);
});
it('never selects between conflicting products or assumes a tap, quantity or rating', () => {
  for (const unknown of [
    { ...sub, model: 'LSR60', sku: '10HDR-AW-8ohm' },
    { ...sub, sku: '10HDR-AW-70V' },
    { ...satellite, quantity: 0 },
    { ...satellite, model: 'LSR60-other' },
  ]) {
    const p = plan(unknown, amp);
    reviewLandscapeAudio(p, catalog);
    expect(p.openQuestions.join(' ')).toMatch(/Verify landscape models/);
    expect(p.openQuestions.join(' ')).not.toContain('125 W');
  }
  for (const profile of [undefined, { ...catalog, amps: catalog.amps.concat(catalog.amps) }]) {
    const p = plan(sub, amp);
    reviewLandscapeAudio(p, profile);
    expect(p.openQuestions.join(' ')).toContain('amplifier, source');
    expect(p.openQuestions.join(' ')).not.toContain('125 W');
  }
});
it('skips other brands, mounting parts, conventional rooms and surface speakers', () => {
  const p = plan(
    { ...satellite, manufacturer: 'Different brand' },
    { ...satellite, name: 'Ambisonic Landscape Speaker Mount' },
    { ...satellite, name: 'Ambisonic Outdoor Speaker', model: '6.5HD-AW-S-8ohm', sku: '6.5HD-AW-S-8ohm' },
    { ...satellite, name: 'Ambisonic In-Wall Subwoofer', model: 'AMD10SUB', sku: '1662161' },
    amp,
  );
  reviewLandscapeAudio(p, catalog);
  expect(p.finished).toBe(true);
  expect(p.openQuestions).toEqual([]);
});
