import { expect, it } from 'vitest';
import { controlProfiles } from '@shared/signal-control';
import { proProfiles } from '@shared/signal-pro';
import { blocked, mates } from '@shared/signal-wiring';
import type { SignalUnit } from '@shared/signal-types';
import { mixersFace } from '../../client/src/pages/rackbuilder/faces-mixers';

function unit(brand: string, model: string): SignalUnit {
  const item = { brand, model, name: '', sku: '', category: '' };
  const [profile] = [...controlProfiles(item), ...proProfiles(item)];
  expect(profile, model).toBeDefined();
  return { ...profile, id: model, name: model, sourceKey: model };
}

function port(u: SignalUnit, id: string) {
  const found = u.ports.find(p => p.id === id);
  expect(found, u.label + ' · ' + id).toBeDefined();
  return found!;
}

function reserves(u: SignalUnit, used: string, next: string) {
  const terminal = { unit: u.id, port: used };
  const peer = { unit: 'peer', port: 'other' };
  const link = port(u, used).direction === 'in' ? { from: peer, to: terminal } : { from: terminal, to: peer };
  return !!blocked({ units: [u], links: [link] }, u, port(u, next));
}

function socket(u: SignalUnit, id: string) {
  return mixersFace(u)!.sockets.find(t => t.id === id)!;
}

it('maps each revision of the Core 110f and the printed MP-M80 channel pairs', () => {
  const first = unit('Q-SYS', 'Core 110f');
  const second = unit('Q-SYS', 'Core 110f v2');
  expect(socket(first, 'gpio-in-9').y).toBeGreaterThan(socket(first, 'gpio-in-1').y);
  expect(socket(first, 'phone').jack).toBe('rj11');
  expect(socket(first, 'front-usb-1').x).toBeLessThan(mixersFace(first)!.split!);
  expect(socket(second, 'gpio-in-1')).toBeUndefined();
  expect(socket(second, 'front-usb-1')).toBeUndefined();
  expect(socket(second, 'flex-8').jack).toBe('input-blue');
  const mix = unit('QSC', 'MP-M80');
  for (const prefix of ['line-out-', 'mic-in-']) {
    const p = (n: number) => socket(mix, prefix + n);
    expect(p(5).y).toBe(p(1).y);
    expect(p(7).x).toBe(p(5).x);
    expect(p(3).y).toBeGreaterThan(p(1).y);
  }
  expect(socket(mix, 'rca-in-1').text).toBe('9');
  expect(socket(mix, 'rca-in-8').text).toBe('16');
  expect(port(mix, 'rca-in-1').label).toBe('RCA in 9');
  expect(port(mix, 'rca-in-8').label).toBe('RCA in 16');
});

it('keeps Behringer channel order, USB roles and the shared RCA pair distinct', () => {
  const x = unit('Behringer', 'X32 Rack');
  const xr = unit('Behringer', 'XR18');
  expect(socket(x, 'in1').x).toBeGreaterThan(socket(x, 'in8').x);
  expect(socket(x, 'aes50A').x).toBeGreaterThan(socket(x, 'aes50B').x);
  expect(socket(xr, 'in1').x).toBeLessThan(socket(xr, 'in8').x);
  expect(socket(xr, 'in16').jack).toBe('combo');
  expect(socket(xr, 'in17').jack).toBe('trs');
  expect(mates(port(x, 'midi-out'), port(xr, 'midi-in'))).toBe(true);
  expect(mates(port(x, 'usb'), port(xr, 'usb'))).toBe(false);
  expect(mates(port(x, 'aes50A'), port(xr, 'midi-in'))).toBe(false);
  for (const dir of ['in', 'out']) {
    expect(reserves(x, 'aux-rca-' + dir, 'aux-' + dir + '5')).toBe(true);
    expect(reserves(x, 'aux-' + dir + '6', 'aux-rca-' + dir)).toBe(true);
    expect(reserves(x, 'aux-rca-' + dir, 'aux-' + dir + '4')).toBe(false);
  }
});

it('reserves the Sonance input selector and leaves independent output jacks free', () => {
  const amp = unit('Sonance', 'DSP 2-750 MKIII');
  expect(reserves(amp, 'primary', 'optical-in')).toBe(true);
  expect(reserves(amp, 'coax-in', 'primary')).toBe(true);
  expect(reserves(amp, 'optical-in', 'coax-in')).toBe(true);
  expect(reserves(amp, 'optical-in', 'optical-out')).toBe(false);
  expect(reserves(amp, 'trigger-in', 'trigger-out')).toBe(false);
});

it('reserves Crown inputs, leaves TRS loop-through available and guards bridge mode', () => {
  const amp = unit('Crown', 'XLS 1502');
  for (const ch of [1,2]) {
    expect(reserves(amp, 'trs' + ch, 'in' + ch)).toBe(true);
    expect(reserves(amp, 'trs' + ch, 'rca' + ch)).toBe(true);
    expect(reserves(amp, 'in' + ch, 'loop' + ch)).toBe(false);
    expect(reserves(amp, 'loop' + ch, 'trs' + ch)).toBe(true);
    expect(reserves(amp, 'bridge', 'nl4-' + ch)).toBe(true);
    expect(reserves(amp, 'nl4-' + ch, 'out' + ch)).toBe(true);
  }
});

it('keeps priority contacts independent and prevents JBL double inputs', () => {
  const jbl = unit('JBL', 'CSMA 2120');
  for (const ch of [2,3,4,6,7,8]) expect(reserves(jbl, 'rca' + ch, 'in' + ch)).toBe(true);
  for (const ch of [1,5]) {
    expect(reserves(jbl, 'priority' + ch, 'in' + ch)).toBe(false);
    expect(jbl.ports.some(p => p.id === 'rca' + ch)).toBe(false);
  }
  expect(port(jbl, 'aux1').direction).toBe('out');
  expect(port(jbl, 'aux2').direction).toBe('out');
});

it('separates external control protocols and actual trigger banks', () => {
  const ma4 = unit('Autonomic', 'MA4');
  const bose = unit('Bose Professional', 'ESP-880A');
  const ka = unit('K-Array', 'Kommander-KA14');
  const hs = unit('HEOS', 'HEOS AMP HS2');
  expect(ma4.ports.filter(p => p.kind === 'trigger' && p.direction === 'in')).toHaveLength(4);
  expect(ma4.ports.filter(p => p.kind === 'trigger' && p.direction === 'out')).toHaveLength(6);
  expect(mates(port(ka, 'rs485'), port(bose, 'serial'))).toBe(false);
  expect(mates(port(ka, 'rs485'), port(bose, 'cc16'))).toBe(false);
  expect(mates(port(hs, 'usb'), port(ka, 'usb'))).toBe(false);
  const zero = unit('Zero-Ohm Systems', 'Renegade 2K-2');
  expect(reserves(zero, 'outA', 'outA2')).toBe(false);
  expect(reserves(zero, 'outB2', 'outB')).toBe(false);
});
