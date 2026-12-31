import { expect, it } from 'vitest';
import { avrProfiles } from '../../shared/signal-avr';
import { blocked, mates } from '../../shared/signal-wiring';
import type { SignalUnit } from '../../shared/signal-types';

const profiles = (brand: string, model: string, sku = '') =>
  avrProfiles({ brand, model, sku, category: '', name: '' });
function unit(brand: string, model: string): SignalUnit {
  const [profile] = profiles(brand, model);
  return { ...profile, id: model, name: profile.label, sourceKey: model };
}

it.each([
  // Device, HDMI in, HDMI out, physical speaker pairs, RCA sub outs, audio return.
  ['Denon', 'DEN-AVR-X2800H', 6, 2, 7, 2, 'earc'],
  ['Denon', 'DEN-AVR-S970H', 6, 2, 7, 2, 'earc'],
  ['Denon', 'AVR-S980H', 6, 2, 7, 2, 'earc'],
  ['Denon', 'AVR-X3900H', 6, 2, 11, 4, 'earc'],
  ['Denon', 'AVRX6800HBKE3', 7, 3, 13, 4, 'earc'],
  ['Marantz', 'CINEMA 50', 6, 3, 11, 4, 'earc'],
  ['Marantz', 'MAR-STEREO-70S', 6, 1, 4, 2, 'arc'],
  ['Episode', 'EA-MINI-5.1D-200', 3, 1, 5, 1, 'arc'],
  ['Marantz', 'AV 20', 7, 3, 0, 4, 'earc'],
  ['Marantz', 'MAR-AV30', 7, 3, 0, 4, 'earc'],
] as const)('maps %s %s by physical connection', (brand, model, inputs, outputs, speakers, subs, arc) => {
  const { ports, source } = unit(brand, model);
  expect(source).toMatch(/^https:\/\/(?:manuals|www)\.(?:denon|marantz|snapav)\.com\//);
  expect(new Set(ports.map(p => p.id)).size).toBe(ports.length);
  expect(ports.filter(p => p.kind === 'hdmi' && p.direction === 'in')).toHaveLength(inputs);
  expect(ports.filter(p => p.kind === 'hdmi' && p.direction === 'out')).toHaveLength(outputs);
  expect(ports.filter(p => p.arc)).toMatchObject([{ id: 'hdmi-out-1', arc }]);
  expect(ports.filter(p => p.kind === 'speaker')).toHaveLength(speakers);
  expect(ports.filter(p => p.kind === 'sub' && p.connector === 'RCA')).toHaveLength(subs);
});

it('keeps Zone 2 roles and line-level signals distinct from additional speaker jacks', () => {
  const x = unit('Denon', 'AVR-X2800H');
  expect(x.note).toContain('Zone 2');
  expect(x.ports.find(p => p.id === 'zone-2')).toMatchObject({kind:'analog',direction:'out'});
  expect(x.ports.find(p => p.id === 'usb-media')?.face).toBe('front');
  expect(unit('Marantz','STEREO 70s').ports.find(p => p.id === 'usb-media')?.face).toBe('rear');
  const ampInput = { id: 'amp', label: 'Line in', kind: 'analog', direction: 'in' } as const;
  for (const [model, count] of [['AV 20', 15], ['AV 30', 11]] as const) {
    const processor = unit('Marantz', model);
    expect(processor.ports.filter(p => p.id.startsWith('pre-'))).toHaveLength(count);
    expect(processor.ports.filter(p => p.kind === 'balanced' && p.direction === 'out')).toHaveLength(count);
    expect(mates(processor.ports.find(p => p.id === 'pre-front-left')!, ampInput)).toBe(true);
    expect(mates(processor.ports.find(p => p.id === 'xlr-front-left')!, ampInput)).toBe(false);
  }
});

it('accounts for powered channel limits and a shared physical AUX/optical input', () => {
  const episode = unit('Episode', 'EA-MINI-5.1D-200');
  const cable = (unit: string, port: string) => ({ from: { unit, port }, to: { unit: 'peer', port } });
  expect(blocked({ units: [episode], links: [cable(episode.id, 'aux')] }, episode,
    episode.ports.find(p => p.id === 'optical')!)).toContain('In use');
  for (const [brand, model, cap] of [['Denon','AVR-X3900H',9], ['Denon','AVR-X6800H',11], ['Marantz','CINEMA 50',9]] as const) {
    const avr = unit(brand, model);
    const speakers = avr.ports.filter(p => p.kind === 'speaker');
    const links = speakers.slice(0, cap).map(p => cable(avr.id, p.id));
    expect(blocked({ units: [avr], links }, avr, speakers[cap])).toContain('amplified');
    expect(blocked({ units: [avr], links }, avr, avr.ports.find(p => p.id === 'pre-front-left')!)).toBeUndefined();
  }
});

it('rejects unrecognized variants, ambiguous identifiers and accessory names', () => {
  expect(profiles('Denon', 'AVR-X6800H-X')).toEqual([]);
  expect(profiles('Marantz', 'AVR-X6800H')).toEqual([]);
  expect(profiles('Denon', 'AVR-X2800H', 'DEN-AVR-S970H')).toEqual([]);
  expect(profiles('Denon', 'AVR-X2800H replacement remote')).toEqual([]);
});
