// Origin Calculator engine: same-data comparison with the Replit app (plan §7) and the rules in
// CALCULATOR_RULES.md. `fixtures/origin/golden.json` holds inputs and the ORIGINAL engine's outputs:
// protech-origin-calculator `api/lib/calculator.ts` run unchanged against its own seed catalog
// (generator: .tmp/orig-engine/golden.ts during the port; 18 named cases + 120 seeded random projects).
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  calculateProject, checkImpedanceStability, checkMatching, findAmplifier, getAmpWattsForImpedance, getAmpWattsHiZ, getBtlWattsForImpedance,
  lowZSpeakersPerChannel, calcParallelImpedance, selectCostOptimalAmp, toAmplifierData, type Catalog, type ProjectZone,
} from '../../server/origin/engine';
import { ensureOriginCatalog, loadCatalog } from '../../server/origin/catalog';
import { loadStatus, LOAD_STATUS_LABEL } from '@shared/origin/status';
import { db, resetDb } from './helpers';

type GoldenCase = { name: string; input: { zones: ProjectZone[]; requireDante: boolean; optimizeFor: 'price' | 'consolidation' }; expected: any };
const golden = JSON.parse(readFileSync(new URL('./fixtures/origin/golden.json', import.meta.url), 'utf8')) as {
  cases: GoldenCase[];
  findAmplifier: Array<{ input: any; expected: any }>;
  checkMatching: Array<{ input: any; expected: any }>;
};
const named = (n: string) => golden.cases.find((c) => c.name.startsWith(n))!;

let catalog: Catalog;
const byName = (name: string) => [...catalog.speakers.values()].find((s) => s.name === name)!;
const amp = (model: string) => catalog.amps.find((a) => a.name === model)!;

beforeAll(async () => {
  await resetDb();
  await ensureOriginCatalog(db);
  catalog = await loadCatalog(db);
});

describe('same-data comparison with the original engine (ORG-001, ORG-003..041)', () => {
  it('the seeded catalog matches the app (134 speakers, 20 amplifiers)', () => {
    expect(catalog.speakers.size).toBe(134);
    expect(catalog.amps).toHaveLength(20);
  });

  it.each(golden.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const result = calculateProject(catalog, c.input.zones, c.input.requireDante, c.input.optimizeFor);
    expect(result).toEqual(c.expected);
  });

  it('find-amplifier gives the original racks (ORG-042)', () => {
    for (const f of golden.findAmplifier) {
      const r = findAmplifier(catalog, f.input.speakerId, f.input.quantity, f.input.impedanceMode, f.input.tapWattage);
      expect(r.map((x) => ({
        amplifierName: x.amplifierName, amplifierDante: x.amplifierDante, quantity: x.quantity, totalChannels: x.totalChannels, channelAssignments: x.channelAssignments,
        powerUtilizationPercent: x.powerUtilizationPercent, status: x.status, totalCost: x.totalCost, danteWarning: x.danteWarning,
      }))).toEqual(f.expected);
    }
  });

  it('check-matching gives the original answers (ORG-043)', () => {
    for (const m of golden.checkMatching) {
      const speaker = catalog.speakers.get(m.input.speakerId)!;
      const amplifier = catalog.amps.find((a) => a.id === m.input.amplifierId)!;
      const r = checkMatching(speaker, amplifier, m.input.impedanceMode, m.input.tapWattage);
      expect({ compatible: r.compatible, maxSpeakersPerChannel: r.maxSpeakersPerChannel, utilizationPercent: r.utilizationPercent, status: r.status }).toEqual(m.expected);
    }
  });
});

describe('CALCULATOR_RULES.md §17 verified test cases', () => {
  it('Test A: 4x PC60 at 60W tap -> ProA250.2, $1,774, two bridged outputs at 48% overall (ORG-017, ORG-018)', () => {
    const r = named('Rules Test A').expected;
    expect(r.amplifierRack.map((a: any) => a.amplifierName)).toEqual(['ProA250.2']);
    expect(r.totalCost).toBe(1774);
    expect(r.amplifierRack[0].powerUtilizationPercent).toBe(48);
    // The rules doc says 2 + 2; the app's code (ties go to more per output) gives 3 + 1 on CH1+2 and CH3+4.
    expect(r.amplifierRack[0].channelAssignments.map((c: any) => [c.channelNumber, c.speakerCount, c.utilizationPercent])).toEqual([[1, 3, 72], [3, 1, 24]]);
  });
  it('Test B: 4x PC60 at the default 25W tap -> ProA125.1, $914 at 80% (ORG-007)', () => {
    const r = named('Rules Test B').expected;
    expect(r.amplifierRack[0].amplifierName).toBe('ProA125.1');
    expect(r.totalCost).toBe(914);
    expect(r.amplifierRack[0].channelAssignments[0]).toMatchObject({ speakerCount: 4, channelLoadWatts: 100, ampChannelWatts: 125, utilizationPercent: 80 });
  });
  it('Test C: 4x PS80 Hi-Z -> ProA125.1, $914 at 80%', () => {
    const r = named('Rules Test C').expected;
    expect([r.amplifierRack[0].amplifierName, r.totalCost, r.amplifierRack[0].powerUtilizationPercent]).toEqual(['ProA125.1', 914, 80]);
  });
  it('Test D: Lo-Z and Hi-Z of one zone stay on one amp (ORG-026)', () => {
    const r = named('Rules Test D').expected;
    expect(r.amplifierRack).toHaveLength(1);
    expect(r.amplifierRack[0].calculationBreakdown.systemType).toBe('Mixed (70V + Low-Z)');
  });
  it('Test E: no Dante amp fits but a non-Dante one does -> Dante warning (ORG-022)', () => {
    // Every seeded Dante model has the power of its base model, so weaken the Dante models to show the rule.
    const weakDante: Catalog = { ...catalog, amps: catalog.amps.map((a) => (a.dante ? toAmplifierData({ ...rowFor(a.name), wattsPerChannel8Ohm: 10, wattsPerChannel4Ohm: 10, wattsPerChannel2Ohm: null, btlWatts4Ohm: null, btlWatts8Ohm: null }) : a)) };
    const demand = { impedanceMode: 'lowZ' as const, channelsNeeded: 2, requiredWattsPerChannel: 200, channelLoadWatts: 200, loadImpedancePerChannel: 8 };
    const dante = selectCostOptimalAmp(weakDante.amps, demand, true);
    expect(dante.selected).toBeNull();
    expect(dante.danteWarning).toBe('A suitable amplifier exists but is not available in a Dante variant');
    expect(selectCostOptimalAmp(weakDante.amps, demand, false).selected?.name).toBe('ProA1000.1');
    // The warning travels as the failure reason; the zone shows the group as unassigned.
    const r = calculateProject(weakDante, [{ name: 'Z', speakerGroups: [{ speakerId: byName('OSUB12').id, quantity: 1, impedanceMode: 'lowZ', tapWattage: null }] }], true);
    expect(r.zoneDetails[0]!.speakerGroups[0]).toMatchObject({ assignedAmplifier: 'No viable amplifier', status: 'error' });
  });
  it('§6.5: 2x LSH60 normal + 10BP sub in BTL on one ProA1000.2 (ORG-025)', () => {
    const r = named('Rules 6.5').expected;
    expect(r.amplifierRack.map((a: any) => a.amplifierName)).toEqual(['ProA1000.2']);
    expect(r.amplifierRack[0].channelAssignments.map((c: any) => [c.channelNumber, c.speakerName, c.btlMode, c.utilizationPercent])).toEqual([
      [1, 'LSH60', false, 30], [2, 'LSH60', false, 30], [3, '10BP-IG-8ohm', true, 30],
    ]);
  });
});

describe('engine rules (unit)', () => {
  it('speakers per Lo-Z channel: floor(ohms / 4), 1..8; 100ft+ uses 8 ohms (ORG-008, ORG-009)', () => {
    expect([4, 6, 8, 16, 32, 64].map((z) => lowZSpeakersPerChannel(z))).toEqual([1, 1, 2, 4, 8, 8]);
    expect([4, 8, 16, 32, 64].map((z) => lowZSpeakersPerChannel(z, true))).toEqual([1, 1, 2, 4, 8]);
  });
  it('parallel load impedance (ORG-010)', () => {
    expect([calcParallelImpedance(8, 1), calcParallelImpedance(8, 2), calcParallelImpedance(16, 4), calcParallelImpedance(8, 0)]).toEqual([8, 4, 4, 8]);
  });
  it('power lookups by load (ORG-011..013)', () => {
    const a1000 = amp('ProA1000.2');
    expect([getAmpWattsForImpedance(a1000, 8), getAmpWattsForImpedance(a1000, 4), getAmpWattsForImpedance(a1000, 2), getAmpWattsForImpedance(a1000, 1.9)]).toEqual([250, 500, 500, 0]);
    expect(getAmpWattsHiZ(amp('ProA125.2'))).toBe(125);
    expect(getAmpWattsHiZ(a1000)).toBe(1000);
    expect([getBtlWattsForImpedance(a1000, 8), getBtlWattsForImpedance(a1000, 4), getBtlWattsForImpedance(a1000, 3.9)]).toEqual([1000, 1000, 0]);
    expect(getBtlWattsForImpedance(amp('ProA125.2'), 8)).toBe(0);
  });
  it('impedance stability: >= min valid, >= 0.75 x min warning, else rejected (ORG-014)', () => {
    const a = amp('ProA125.2'); // 4 ohm minimum
    expect([checkImpedanceStability(a, 4), checkImpedanceStability(a, 3), checkImpedanceStability(a, 2.9)]).toEqual(['valid', 'warning', 'rejected']);
    const noRatings = toAmplifierData({ ...rowFor('ProA125.2'), wattsPerChannel4Ohm: null, wattsPerChannel2Ohm: null });
    expect(noRatings.minImpedancePerChannel).toBe(8);
  });
  it('price and consolidation ranking (ORG-023, ORG-024)', () => {
    const demand = { impedanceMode: 'lowZ' as const, channelsNeeded: 6, requiredWattsPerChannel: 40, channelLoadWatts: 40, loadImpedancePerChannel: 8 };
    expect(selectCostOptimalAmp(catalog.amps, demand, false, 'price').selected?.name).toBe('ProA125.4');
    expect(selectCostOptimalAmp(catalog.amps, demand, false, 'consolidation').selected?.name).toBe('ProA125.4');
    const small = { ...demand, channelsNeeded: 2 };
    expect(selectCostOptimalAmp(catalog.amps, small, false, 'price').selected?.name).toBe('ProA125.1');
    expect(selectCostOptimalAmp(catalog.amps, small, false, 'consolidation').selected?.name).toBe('ProA125.4');
  });
  it('unknown speakers and Lo-Z quantity 0 are skipped (ORG-003, ORG-004)', () => {
    const withUnknown = named('Unknown speaker skipped');
    const without = calculateProject(catalog, [{ name: 'Z', speakerGroups: [withUnknown.input.zones[0]!.speakerGroups[1]!] }]);
    expect(withUnknown.expected).toEqual(without);
    expect(named('Lo-Z quantity 0 skipped').expected.zoneDetails[0].speakerGroups).toHaveLength(1);
  });
  it('an amp with no price makes the project total null (ORG-034)', () => {
    const priceless: Catalog = { ...catalog, amps: catalog.amps.map((a) => (a.name === 'ProA125.1' ? { ...a, price: null } : a)) };
    const r = calculateProject(priceless, [{ name: 'Z', speakerGroups: [{ speakerId: byName('D65').id, quantity: 1, impedanceMode: 'lowZ', tapWattage: null }] }]);
    expect(r.amplifierRack[0]!.amplifierName).not.toBe('ProA125.1'); // sorts last
    const all = { ...catalog, amps: catalog.amps.map((a) => ({ ...a, price: null })) };
    expect(calculateProject(all, [{ name: 'Z', speakerGroups: [{ speakerId: byName('D65').id, quantity: 1, impedanceMode: 'lowZ', tapWattage: null }] }]).totalCost).toBeNull();
  });
  it('Dante filter: requireDante uses only Dante amps; otherwise only non-Dante (ORG-021) and Dante pairing (ORG-039)', () => {
    const zones: ProjectZone[] = [{ name: 'Z', speakerGroups: [{ speakerId: byName('D65').id, quantity: 2, impedanceMode: 'lowZ', tapWattage: null }] }];
    const d = calculateProject(catalog, zones, true);
    expect(d.amplifierRack.every((a) => a.amplifierDante)).toBe(true);
    expect(d.amplifierRack[0]!.danteVariant).toEqual({ name: 'ProA125.1', price: 914 });
    const n = calculateProject(catalog, zones, false);
    expect(n.amplifierRack.every((a) => !a.amplifierDante)).toBe(true);
    expect(n.amplifierRack[0]!.danteVariant).toEqual({ name: 'ProA125.1D', price: 1183 });
  });
  it('.4 models get a Dante replacement set instead of a variant (ORG-040)', () => {
    const r = named('Eight channel non-Dante result').expected;
    expect(r.amplifierRack[0].amplifierName).toBe('ProA125.4');
    expect(r.amplifierRack[0].danteVariant).toBeNull();
    expect(r.amplifierRack[0].danteAlternative.replacements.length).toBeGreaterThan(0);
  });
  it('above-target amps offer an optimal alternative under 80% (ORG-041)', () => {
    const r = named('Rules Test B').expected.amplifierRack[0];
    expect(r.status).toBe('aboveTarget');
    expect(r.optimalAlternative.name).toBeTruthy();
    expect(r.optimalAlternative.utilization).toBeLessThan(80);
  });
});

describe('changes Ben picked (D-20, D-13)', () => {
  it('A-ORG-09: a Hi-Z group with quantity 0 no longer buys an empty amp', () => {
    const r = calculateProject(catalog, [{ name: 'Z', speakerGroups: [{ speakerId: byName('PC60').id, quantity: 0, impedanceMode: 'hiZ', tapWattage: 30 }] }]);
    expect(r.amplifierRack).toEqual([]);
    expect(r.totalCost).toBe(0);
    expect(r.zoneDetails[0]!.speakerGroups).toEqual([]);
  });
  it('A-ORG-10: two zones with the same name stay separate zones', () => {
    const g = { speakerId: byName('D65').id, quantity: 2, impedanceMode: 'lowZ' as const, tapWattage: null };
    const r = calculateProject(catalog, [{ name: 'Bedroom', speakerGroups: [g] }, { name: 'Bedroom', speakerGroups: [{ ...g, quantity: 4 }] }]);
    expect(r.zoneDetails.map((z) => z.speakerGroups.map((s) => s.quantity))).toEqual([[2], [4]]);
  });
  it('A-ORG-10: the same speaker twice in one zone reports each group with its own quantity', () => {
    const g = { speakerId: byName('D65').id, impedanceMode: 'lowZ' as const, tapWattage: null };
    const r = calculateProject(catalog, [{ name: 'Z', speakerGroups: [{ ...g, quantity: 2 }, { ...g, quantity: 3 }] }]);
    expect(r.zoneDetails[0]!.speakerGroups.map((s) => s.quantity)).toEqual([2, 3]);
    const assigned = r.amplifierRack.flatMap((a) => a.channelAssignments).reduce((s, c) => s + c.speakerCount, 0);
    expect(assigned).toBe(5);
  });
  it('D-13: one load scale (>=90 risk, >=85 high, >=80 above target, >=30 optimal, else oversized)', () => {
    expect([95, 90, 89.9, 85, 84.9, 80, 79.9, 30, 29.9, 0].map(loadStatus)).toEqual(['risk', 'risk', 'high', 'high', 'aboveTarget', 'aboveTarget', 'optimal', 'optimal', 'oversized', 'oversized']);
    expect(Object.values(LOAD_STATUS_LABEL)).toEqual(['Risk', 'High', 'Above Target', 'Optimal', 'Oversized']);
  });
});

function rowFor(model: string) {
  const a = amp(model);
  return {
    id: Number(a.id), model: a.name, manufacturer: a.manufacturer, series: a.series, formFactor: a.formFactor, lowZChannels: a.lowZChannels, hiZChannels: a.hiZChannels,
    dante: a.dante, price: a.price, danteBaseModel: a.danteBaseModel, wattsPerChannel2Ohm: a.powerPerChannel['2ohm'] || null, wattsPerChannel4Ohm: a.powerPerChannel['4ohm'] || null,
    wattsPerChannel8Ohm: a.powerPerChannel['8ohm'] || null, wattsPerChannelHiZ: a.powerPerChannel['70V'] || null, btlWatts4Ohm: a.btlPower['4ohm'] || null,
    btlWatts8Ohm: a.btlPower['8ohm'] || null, btlWattsHiZ70V: a.btlPower['70V'] || null, btlWattsHiZ100V: a.btlPower['100V'] || null, totalSystemPower: a.totalSystemPower || null,
  };
}
