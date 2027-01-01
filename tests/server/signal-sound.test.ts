import { expect, it } from 'vitest';
import { soundProfiles } from '../../shared/signal-sound';
import type { SignalPort, SignalUnit, SignalPlan } from '../../shared/signal-types';
import { blocked, mates } from '../../shared/signal-wiring';

function unit(brand: string, model: string, sku = ''): SignalUnit {
  const [profile] = soundProfiles({ brand, model, sku, name: '', category: '' });
  expect(profile, model).toBeDefined();
  expect(profile.source).toMatch(/^https:\/\//);
  const ids = profile.ports.map(p => p.id);
  expect(new Set(ids).size).toBe(ids.length);
  return { ...profile, id: model, name: model, sourceKey: model };
}

function get(u: SignalUnit, id: string) {
  const port = u.ports.find(p => p.id === id);
  if (!port) throw new Error(u.name + ' missing ' + id);
  return port;
}

function occupied(u: SignalUnit, id: string) {
  const port = get(u, id);
  const end = { unit: u.id, port: id }, other = { unit: 'other', port: 'p' };
  const plan: SignalPlan = { units: [u], links: [port.direction === 'out'
    ? { from: end, to: other } : { from: other, to: end }] };
  return (otherId: string) => !!blocked(plan, u, get(u, otherId));
}

it('identifies Sonos speaker pairs independently of stereo group or zone, without assigning wireless subs or mounts', () => {
  const speakerIds = (p: SignalPort[]) => p.filter(j => j.kind === 'speaker').map(j => j.id);
  expect(speakerIds(unit('Sonos', 'Amp').ports)).toEqual(['left', 'right']);
  expect(speakerIds(unit('Sonos', '4S-AMPLTIUS1BLK').ports)).toEqual(['out1','out2','out3','out4','out5','out6','out7','out8']);
  expect(speakerIds(unit('Sonos', 'Connect:Amp').ports)).toEqual(['left', 'right']);
  expect(speakerIds(unit('Sonos', 'Port').ports)).toEqual([]);
  for (const model of ['Amp Multi Rack Mount', 'Sonos Amp Rack Mount', 'Beam Ultra Wall Mount, Black', 'Sub 4 - Black', 'Sub Mini', 'Unknown Amp']) {
    expect(soundProfiles({ brand: 'Sonos', model, name: '', category: '', sku: '' })).toEqual([]);
  }
  expect(soundProfiles({ brand: 'Sonos', model: 'Amp Multi', name: '', category: '', sku: 'Sonos-Amp' })).toEqual([]);
});

it('routes Sonos television audio to ARC-capable sockets only and distinguishes the line input adapter', () => {
  const ordinary: SignalPort = { id: 'in1', label: 'Input', kind: 'hdmi', direction: 'in' };
  for (const item of [unit('Sonos', 'Amp'), unit('Sonos', 'Arc Ultra - White'),
    unit('Sonos', 'Beam', 'SONOS-BEAM2-BL'), unit('Sonos', 'SONOS-ARC-2-BL'), unit('Sonos', 'BMULTUS1BLK'), unit('Sonos', 'Beam Ultra Soundbar, Black'), unit('Triad', 'TS-SA1-200')]) {
    const port = get(item, 'arc');
    expect(mates(port, ordinary)).toBe(false);
    expect(mates(port, { ...ordinary, arc: 'earc' })).toBe(true);
  }
  for (const device of ['Amp Multi', 'Era 100 | Black', 'Move 2']) {
    expect(get(unit('Sonos', device), 'adapter')).toMatchObject({ kind: 'analog', direction: 'in', connector: '3.5 mm via USB-C' });
  }
});

it('reserves the physical output pair and shared analog inputs on every stocked Origin PRO amplifier', () => {
  for (const family of [125,250,1000,1200]) {
    for (const groups of family === 1200 ? [1,2] : [1,2,4]) {
      const u = unit('Origin Acoustics', 'PROA' + family + '.' + groups);
      expect(u.ports.filter(p => p.kind === 'distributed')).toHaveLength(groups);
      expect(u.ports.filter(p => p.id.startsWith('out'))).toHaveLength(groups * 2);
      for (let i = 1; i < groups * 2; i += 2) {
        const bridge = occupied(u, 'bridge' + i);
        expect(bridge('out' + i)).toBe(true);
        expect(bridge('out' + (i + 1))).toBe(true);
        expect(bridge('line' + i)).toBe(true);
        expect(occupied(u, 'out' + (i + 1))('line' + i)).toBe(true);
        if (i > 1) expect(bridge('out' + (i - 1))).toBe(false);
      }
      expect(occupied(u, 'bal2')('rca1')).toBe(true);
      expect(occupied(u, 'rca1')('bal3')).toBe(false);
    }
  }
  expect(unit('Origin Acoustics', 'PROA1000.1D 2-Channel 1000W Amp w/ Dante™ Compatibility', 'PROA1000.1D').note).toMatch(/Dante/);
  expect(unit('Origin Acoustics', '1588467').label).toMatch(/PROA1200\.2/);
});

it('keeps subwoofer amplifier inputs separate from the two passive sub outputs', () => {
  const sub = unit('Origin Acoustics', 'SUBA150');
  expect(occupied(sub, 'lfe')('line-in')).toBe(true);
  expect(mates(get(unit('Sonos', 'Amp'), 'sub'), get(sub, 'lfe'))).toBe(true);
  for (const id of ['sub1','sub2']) expect(get(sub, id)).toMatchObject({ kind: 'speaker', protocol: 'passive-sub', direction: 'out' });
});

it('uses mutually exclusive matrix formats, global loops and bridged zones on actual combinations', () => {
  const port = unit('Sonos', 'Port');
  for (const matrix of [unit('Triad Speakers', 'TS-AMS16'), unit('Triad Speakers', 'TS-AMS8-V2')]) {
    const n = matrix.ports.filter(p => p.kind === 'analog' && p.direction === 'out').length;
    const id = 'coax' + n;
    expect(mates(get(port, 'digital'), get(matrix, id))).toBe(true);
    expect(occupied(matrix, id)('optical' + n)).toBe(true);
    expect(occupied(matrix, id)('in' + n)).toBe(true);
    expect(occupied(matrix, id)('out' + n)).toBe(false);
    for (const amp of [unit('Origin Acoustics','OA-A1650'), unit('Triad', 'TS-PAMP4-125-V2'),
      unit('Triad', 'TS-PAMP8-125-V2'), unit('Episode','EA-RSP-16D-100'), unit('Episode','EA-DYN-12D-100')]) {
      expect(mates(get(matrix, 'out' + n), get(amp, 'in1'))).toBe(true);
      expect(occupied(amp, 'bridge1')('z1-left')).toBe(true);
      expect(occupied(amp, 'bridge1')('z1-right')).toBe(true);
      expect(occupied(amp, 'bridge1')('z2-left')).toBe(false);
    }
  }
  const hybrid = unit('Episode', 'EA-AMP-HYB-2D-1000');
  expect(occupied(hybrid, 'line1')('bridge')).toBe(true);
  expect(occupied(hybrid, 'line1')('out2')).toBe(false);
  const legacy = unit('Episode', 'EA-AMP-8D-70A');
  expect(legacy.ports.filter(p => p.kind === 'speaker' && p.id.startsWith('out'))).toHaveLength(8);
  for (let pair = 1; pair <= 4; pair++) {
    const odd = 'out' + (pair * 2 - 1);
    const even = 'out' + (pair * 2);
    const bridge = 'bridge' + pair;
    expect(get(legacy, bridge).claims).toEqual([odd, even]);
    expect(occupied(legacy, odd)(bridge)).toBe(true);
    expect(occupied(legacy, bridge)(even)).toBe(true);
    expect(occupied(legacy, odd)(even)).toBe(false);
  }
});

it('exposes Episode source, loop, control and Triad storage connections independently of speaker outputs', () => {
  const hybrid = unit('Episode', 'EA-AMP-HYB-2D-1000');
  const legacy = unit('Episode', 'EA-AMP-8D-70A');
  expect(get(hybrid, 'serial')).toMatchObject({ connector: 'RJ45', kind: 'serial', direction: 'both' });
  expect(mates(get(hybrid, 'coax-in'), get(unit('Sonos', 'Port'), 'digital'))).toBe(true);
  expect(get(hybrid, 'coax-out')).toMatchObject({ kind: 'coax', direction: 'out' });
  for (const i of [1, 2]) {
    expect(occupied(hybrid, 'rca')('balanced' + i)).toBe(true);
    expect(occupied(hybrid, 'rca')('balanced-out-' + i)).toBe(false);
    expect(get(hybrid, 'balanced-out-' + i)).toMatchObject({ kind: 'balanced', direction: 'out' });
  }
  expect(mates(get(hybrid, 'trigger-out'), get(legacy, 'trigger-in'))).toBe(true);
  expect(legacy.ports.filter(p => p.kind === 'analog' && p.direction === 'in')).toHaveLength(6);
  expect(mates(get(legacy, 'loopB'), get(hybrid, 'rca'))).toBe(true);
  expect(get(legacy, 'in4').label).toBe('Line in 7/8');
  expect(get(unit('Triad', 'TS-SA1-200'), 'usb')).toMatchObject({ kind: 'usb', direction: 'out', connector: 'USB host' });
});
