import { expect, it } from 'vitest';
import { proProfiles } from '../../shared/signal-pro';
import { blocked, mates } from '../../shared/signal-wiring';
import type { SignalUnit } from '../../shared/signal-types';

const lookup = (brand: string, model: string, sku = '') => proProfiles({ brand, model, sku, name: '', category: '' });
function unit(brand: string, model: string, sku = ''): SignalUnit {
  const [profile] = lookup(brand, model, sku);
  expect(profile, model).toBeDefined();
  expect(profile.source).toMatch(/^https:\/\//);
  const ids = profile.ports.map(p => p.id);
  expect(new Set(ids).size).toBe(ids.length);
  return { ...profile, name: model, id: model, sourceKey: model };
}

function occupied(u: SignalUnit, port: string) {
  const plan = { units: [u], links: [{ from: { unit: u.id, port }, to: { unit: 'other', port: 'other' } }] };
  return (id: string) => !!blocked(plan, u, u.ports.find(p => p.id === id)!);
}

it('checks exact rack revisions and preserves independent channels on shared K-Array plugs', () => {
  for (const [model, count] of [['KA02 I', 4], ['KA04', 4], ['Kommander-KA14', 4], ['KA18', 8],
    ['KA28', 8], ['Kommander-KA34', 4], ['KA68', 8]] as const) {
    const amp = unit('K-Array', model);
    expect(amp.ports.filter(p => p.kind === 'speaker')).toHaveLength(count);
    expect(occupied(amp, 'out1')('out2')).toBe(false);
  }
  expect(lookup('K-Array', 'KA14 I')).toEqual([]);
  expect(lookup('K-Array', 'K-RACK24')).toEqual([]);
  expect(lookup('Other', 'KA04')).toEqual([]);
  expect(lookup('LEA Professional', 'CS168', 'LEA-CONNECT-354')).toEqual([]);
});

it('reserves both halves of a bridged output and guards mutually exclusive jack uses', () => {
  for (const zoneAmp of [unit('Autonomic', 'MA4'), unit('Russound', 'D850')]) {
    const isBusy = occupied(zoneAmp, 'zone1B');
    expect(isBusy('zone1L')).toBe(true);
    expect(isBusy('zone1R')).toBe(true);
    expect(isBusy('zone2L')).toBe(false);
    expect(occupied(zoneAmp, 'zone4R')('zone4B')).toBe(true);
  }
  const crown = unit('Crown', 'XLS 1502');
  expect(occupied(crown, 'bridge')('out2')).toBe(true);
  expect(occupied(crown, 'rca1')('in1')).toBe(true);
  const sonance = unit('Sonance', 'DSP 2-750 MKIII', '93540');
  expect(occupied(sonance, 'right')('bridge')).toBe(true);
  expect(occupied(sonance, 'bridge')('distributed-left')).toBe(true);
  expect(occupied(sonance, 'distributed-right')('right')).toBe(true);
  const lynk = unit('Episode', 'EA-300-LYNK');
  expect(occupied(lynk, 'analog')('optical')).toBe(true);
  expect(mates(lynk.ports[1], unit('HEOS', 'HEOS AMP HS2').ports.find(p => p.kind === 'optical')!)).toBe(true);
});

it('distinguishes a distributed run from the low impedance mode of the same output', () => {
  for (const [brand, model, count] of [['LEA Professional', 'CS168', 8], ['LEA Professional', 'LEA-CONNECT-354', 4],
    ['LEA Professional', 'CS168D', 8], ['JBL', 'CSMA 2120', 2]] as const) {
    const amp = unit(brand, model);
    expect(amp.ports.filter(p => p.kind === 'distributed')).toHaveLength(count);
    expect(occupied(amp, 'out1')('distributed1')).toBe(true);
    expect(occupied(amp, 'distributed1')('out2')).toBe(false);
  }
});

it('exposes real mixer and converter channels, keeping audio-over-Cat protocols separate', () => {
  const x32 = unit('Behringer', 'X32 RACK');
  const xr18 = unit('Behringer', 'XR18');
  expect(xr18.ports.filter(p => p.direction === 'in' && p.kind === 'balanced')).toHaveLength(18);
  expect(xr18.ports.every(p => p.face === 'front')).toBe(true);
  const bose = unit('Bose Professional', 'ESP-880A');
  expect(mates(x32.ports.find(p => p.id === 'aes50A')!, bose.ports.find(p => p.id === 'amplink')!)).toBe(false);
  expect(unit('Sonifex', 'RB-UL4').ports.filter(p => p.direction === 'out')).toHaveLength(8);
  expect(unit('Zero-Ohm Systems', 'Renegade 2K-2').ports.filter(p => p.direction === 'in')).toHaveLength(2);
});
