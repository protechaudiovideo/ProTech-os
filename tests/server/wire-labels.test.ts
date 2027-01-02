import { expect, it } from 'vitest';
import { wiringLabels } from '../../server/rackbuilder/lib/wiring-print';
import { signalWireLabel, speakerWireName, wireName, wireTitle } from '@shared/wire-labels';
import type { SignalPlan, SignalUnit } from '@shared/signal-types';

const speaker = (label: string, location?: string, number=''):SignalUnit => ({
  id:'s', sourceKey:'s', label, location, name: label + (location ? ' – '+location : '') + number,
  ports:[{id:'speaker',label:'Speaker input',kind:'speaker',direction:'in'}],
});

it('capitalizes every word in a display label, including room paths, without changing IDs', () => {
  expect(wireTitle('  front door  to owner’s entry > first-floor hall 2 ')).toBe('Front Door To Owner’s Entry > First-Floor Hall 2');
  expect(wireTitle('Origin Acoustics ceiling speaker – breakfast nook 1')).toBe('Origin Acoustics Ceiling Speaker – Breakfast Nook 1');
  expect(wireTitle('KIT-SP2 · hdmi eARC / tv / poe+ / cat6 · USB-C')).toBe('KIT-SP2 · HDMI eARC / TV / PoE+ / Cat6 · USB-C');
  expect(wireTitle('U14 · WattBox WB-800-IPVM-12 > AVPro Edge > UniFi')).toBe('U14 · WattBox WB-800-IPVM-12 > AVPro Edge > UniFi');
  expect(wireTitle('')).toBe('');
});

it.each([
  ['Origin Acoustics ceiling speaker – breakfast nook 1','In-Ceiling Speaker – Breakfast Nook 1'],
  ['Origin Acoustics Director D85 - dining room 1','In-Ceiling Speaker – Dining Room 1'],
  ['Sonance in-wall speaker – theater left','In-Wall Speaker – Theater Left'],
  ['outdoor speaker – covered deck 3','Outdoor Speaker – Covered Deck 3'],
  ['JBL pendant loudspeaker – warehouse','Pendant Speaker – Warehouse'],
  ['landscape speaker – north garden','Landscape Speaker – North Garden'],
  ['in-ceiling speaker – outdoor kitchen','In-Ceiling Speaker – Outdoor Kitchen'],
  ['16/2 speaker cable','16/2 Speaker Cable'],
  ['Samsung tv – living room','Samsung TV – Living Room'],
  ['U7 · Sonos Amp Multi – basement > rack room','U7 · Sonos Amp Multi – Basement > Rack Room'],
  ['Russound D850 – basement','Russound D850 – Basement'],
])('formats the generated endpoint %s', (raw,display) => {
  expect(wireName(raw)).toBe(display);
  expect(wireName(display)).toBe(display);
});

it('keeps installer location and plan-assigned suffix without editing the source record',()=>{
  const unit=speaker('Origin Acoustics Director D85','dining room',' 1');
  expect(speakerWireName(Object.freeze(unit))).toBe('In-Ceiling Speaker – Dining Room 1');
  expect(unit.name).toBe('Origin Acoustics Director D85 – dining room 1');
  expect(speakerWireName(speaker('speaker','main level > dining room',' 2'))).toBe('Speaker – Main Level > Dining Room 2');
  expect(speakerWireName(speaker('Origin Acoustics Director D85',undefined,' 2'))).toBe('In-Ceiling Speaker 2');
  expect(speakerWireName(speaker('Unknown',undefined,' 2'))).toBe('Speaker 2');
});

it('does not classify an unknown, conflicting or passive subwoofer endpoint as in-ceiling',()=>{
  expect(speakerWireName(speaker('Different manufacturer D85','loft'))).toBe('Speaker – Loft');
  expect(speakerWireName(speaker('Origin Acoustics Director D850','loft'))).toBe('Speaker – Loft');
  const sub=speaker('In-ceiling unit','upper level');
  sub.speaker={sub:true, distributed:false, taps:[], impedance:null, low:true};
  expect(speakerWireName(sub)).toBe('Subwoofer – Upper Level');
  expect(speakerWireName(speaker('in-wall subwoofer','home theater'))).toBe('Subwoofer – Home Theater');
  expect(speakerWireName(speaker('outdoor cabinet','back yard'))).toBe('Outdoor Speaker – Back Yard');
});

it('uses matching installer labels for a signal run and printed sticker, separately from its cable', () => {
  const target = speaker('Origin Acoustics Director D85','Dining Room',' 1');
  const source: SignalUnit = {
    id:'amp', sourceKey:'amp', label:'Sonos Amp Multi', name:'U7 · Sonos Amp Multi',
    ports:[{id:'out',label:'speaker out 1',kind:'speaker',direction:'out'}],
  };
  const signals: SignalPlan = {
    speakerWires:['16/2'], units:[source,target],
    links:[{from:{unit:'amp',port:'out'}, to:{unit:'s',port:'speaker'},description:'original terminal names'}],
  };
  const link = signals.links[0];
  expect(signalWireLabel(signals,link)).toBe('In-Ceiling Speaker – Dining Room 1');
  const sticker = () => wiringLabels({panels:[], warnings:[], signals})[0];
  expect(sticker().title).toBe('16/2 Speaker Cable');
  expect(sticker().lines).toEqual(['In-Ceiling Speaker - Dining Room 1','U7 · Sonos Amp Multi · Speaker Out 1 to Speaker Input']);
  link.label = 'breakfast nook left';
  link.speakerWire = '14/4';
  expect(signalWireLabel(signals,link)).toBe('Breakfast Nook Left');
  expect(sticker().title).toBe('14/4 Speaker Cable');
  expect(sticker().lines[0]).toBe('Breakfast Nook Left');
  expect(link.label).toBe('breakfast nook left');
  expect(link.description).toBe('original terminal names');
});
