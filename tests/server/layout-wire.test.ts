import { expect, it } from 'vitest';
import { DEVICES } from '@shared/layout/devices';
import { emptyDoc, type Device } from '@shared/layout/types';
import { deviceSchema, wireLabelSchema } from '@shared/layout/doc';
import { assignWireLabels, wireExample, wireLabels, WIRE_STANDARD } from '@shared/layout/wireLabels';

function device(id: string, type: string, label?: string): Device {
  return { id, type, label, x: 1, y: 1, rot: 0, size: 1, floorId: 'floor' };
}

it('has a usable wire suffix for every symbol, independent of the printed legend', () => {
  const devices = DEVICES.map(d => device(d.type, d.type));
  const codes = wireLabels({ ...emptyDoc(), devices }, new Map(devices.map(d => [d.id, 'Kitchen'])));
  expect(new Set(codes.values()).size).toBe(devices.length);
  for (const d of devices) {
    expect(wireExample(d.type)).toMatch(/^[A-Z]+$/);
    expect(wireLabelSchema.safeParse(codes.get(d.id)).success).toBe(true);
  }
  expect(wireExample('camera')).toBe('C');
  expect(wireExample('soundbar')).toBe('BAR');
  expect(wireExample('flood')).toBe('FLD');
});

it('uses proposal areas, reserves existing assignments, and preserves full names', () => {
  const doc = emptyDoc();
  doc.devices = [
    device('1', 'tv', 'Frame Television'), device('2', 'tv', 'Television'),
    { ...device('3', 'tv'), wireLabel: 'HT-TV1' }, device('4', 'projector'), device('5', 'data_jack', 'Set-top box'),
    device('6', 'wall_speaker', 'Atmos Back Left Speaker'), device('7', 'dimmer', 'Front shelf 1, right'),
    device('8', 'camera', 'Outdoor Camera 9'), device('9', 'door_sensor', 'Request to exit'),
  ];
  const areas = new Map(doc.devices.map(d => [d.id, 'Home Theater']));
  assignWireLabels(doc, areas);
  const codes = doc.devices.map(d => d.wireLabel);
  expect(codes).toEqual(['HT-TV2', 'HT-TV3', 'HT-TV1', 'HT-PJ', 'HT-SB', 'HT-ATBL', 'HT-F1R', 'HT-OC9', 'HT-REX']);
  expect(doc.devices[0]!.label).toBe('Frame Television');
  doc.devices[0]!.label = 'New Television';
  doc.devices.splice(2, 1);
  expect(wireLabels(doc).get('1')).toBe('HT-TV2');
});

it('previews existing drawings without saving, honoring channel names and explicit numbers', () => {
  const doc = emptyDoc();
  doc.devices = [device('a', 'ceiling_speaker', 'Kitchen Speaker 2'), device('b', 'ceiling_speaker', 'Kitchen Speaker 1'),
    device('c', 'touchscreen', 'Kitchen Control4 Wall Touchscreen'), device('d', 'tabletop_ts', 'Kitchen Control4 Tabletop Touchscreen'),
    device('e', 'smart_lock', 'Front Door Lock'), device('f', 'camera', 'Exterior Camera 2')];
  expect([...wireLabels(doc).values()]).toEqual(['KIT-SP2', 'KIT-SP1', 'KIT-TS', 'KIT-TTS', 'FOY-FD', 'EXT-OC2']);
  expect(doc.devices.some(d => d.wireLabel)).toBe(false);
  for (const [name, code] of Object.entries(WIRE_STANDARD.audioChannels)) {
    doc.devices = [device('x', 'wall_speaker', 'Home Theater ' + name + ' speaker')];
    expect(wireLabels(doc).get('x')).toBe('HT-' + code);
  }
});

it('separates display names from wires and previews legacy AP names without editing saved plans', () => {
  const doc = emptyDoc();
  const old = { ...device('old', 'ap', 'AP - Gym'), wireLabel: 'AP - Gym' };
  doc.devices = [old, device('a', 'ap', 'Wireless Access Point'), device('b', 'outdoor_ap', 'Outdoor Access Point'),
    device('c', 'smoke_co'), device('d', 'tv', 'Frame Television'), device('e', 'ap')];
  assignWireLabels(doc, new Map([['a', 'Loft'], ['b', 'Patio'], ['c', 'Basement Right'], ['d', 'GYM'], ['e', 'Long Room '.repeat(11)]]), true);
  expect([...wireLabels(doc).values()].slice(0, 5)).toEqual(['GYM-AP', 'LOFT-AP', 'PAT-AP', 'BSMT-SMCO', 'GYM-TV']);
  expect(old.wireLabel).toBe('AP - Gym');
  expect(doc.devices.slice(0, 5).map(d => d.label)).toEqual([
    'AP - Gym', 'AP - Loft', 'AP - Patio', 'Smoke and Carbon Monoxide Detector - Basement (Right)', 'TV - Gym',
  ]);
  for (const d of doc.devices.slice(1)) {
    expect(d.label!.length).toBeLessThanOrEqual(80);
    expect(wireLabelSchema.safeParse(d.wireLabel).success).toBe(true);
  }
});

it('keeps positions in full names and counts devices within the parent room', () => {
  const doc = emptyDoc();
  doc.devices = [
    device('a', 'flood', 'Basement Rear Left Flood Sensor'), device('b', 'flood', 'Flood Sensor - Basement (Rear Right)'),
    device('c', 'glass_break'), device('d', 'ceiling_speaker'), device('e', 'ceiling_speaker'),
    device('f', 'wall_speaker', 'Living Room Left Speaker'), device('g', 'camera', 'Camera 1'),
  ];
  assignWireLabels(doc, new Map([['a', 'Basement'], ['b', 'Basement'], ['c', 'Basement Walkout'],
    ['d', 'Kitchen'], ['e', 'Kitchen'], ['f', 'Living Room'], ['g', 'Exterior']]), true);
  expect(doc.devices.map(d => [d.label, d.wireLabel])).toEqual([
    ['Flood Sensor - Basement (Rear Left)', 'BSMT-FLD1'], ['Flood Sensor - Basement (Rear Right)', 'BSMT-FLD2'],
    ['Glass Break - Basement (Walkout)', 'BSMT-GB'], ['Ceiling Speaker - Kitchen (1)', 'KIT-SP1'],
    ['Ceiling Speaker - Kitchen (2)', 'KIT-SP2'], ['In-Wall Speaker - Living Room (Left)', 'LR-L'], ['Camera', 'EXT-OC'],
  ]);
});

it('reserves numbered rooms and uses the same number for later placements in a named hallway', () => {
  const doc = emptyDoc();
  doc.devices = [device('a', 'ap'), device('b', 'ap'), device('c', 'tv'), device('d', 'tv'), device('e', 'ap')];
  assignWireLabels(doc, new Map([['a', 'Office Hallway'], ['b', 'Media Room Hallway'], ['c', 'Rear Bedroom'],
    ['d', 'Bedroom 1'], ['e', 'Primary Bedroom']]), true);
  doc.devices.push(device('f', 'smoke_co'));
  assignWireLabels(doc, new Map([['f', 'Media Room Hallway']]), true);
  expect(doc.devices.map(d => d.wireLabel)).toEqual(['HALL1-AP', 'HALL2-AP', 'BR2-TV', 'BR1-TV', 'MBR-AP', 'HALL2-SMCO']);
});

it('omits only the device ordinal for one item in each room, keeping repeated cameras numbered', () => {
  const doc = emptyDoc();
  doc.devices = [device('a', 'camera'), device('b', 'camera'), device('c', 'tv', 'TV - Bedroom 1 (1)'),
    device('d', 'tv'), device('e', 'flood', 'Flood Sensor 1'), device('f', 'smoke_co')];
  assignWireLabels(doc, new Map([['a', 'Exterior'], ['b', 'Exterior'], ['c', 'Bedroom 1'], ['d', 'Bedroom 2'],
    ['e', 'Basement'], ['f', 'Basement']]), true);
  expect(doc.devices.map(d => [d.label, d.wireLabel])).toEqual([
    ['Camera 1', 'EXT-OC1'], ['Camera 2', 'EXT-OC2'], ['TV - Bedroom 1', 'BR1-TV'], ['TV - Bedroom 2', 'BR2-TV'],
    ['Flood Sensor - Basement', 'BSMT-FLD'], ['Smoke and Carbon Monoxide Detector - Basement', 'BSMT-SMCO'],
  ]);
  expect(wireLabelSchema.safeParse('BSMT-SMCO').success).toBe(true);
  expect(wireLabelSchema.safeParse('BSMT-S/CO1').success).toBe(false);
});

it('keeps existing wires and allocates later devices without reusing an implicit or explicit first slot', () => {
  for (const saved of ['GYM-AP', 'GYM-AP1']) {
    const doc = emptyDoc();
    doc.devices = [{ ...device('a', 'ap', 'AP - Gym'), wireLabel: saved }, device('b', 'ap'), device('c', 'outdoor_ap')];
    assignWireLabels(doc, new Map([['b', 'Gym'], ['c', 'Gym']]), true);
    expect(doc.devices.map(d => d.wireLabel)).toEqual([saved, 'GYM-AP2', 'GYM-AP3']);
    expect(doc.devices.map(d => d.label)).toEqual(['AP - Gym', 'AP - Gym (2)', 'AP - Gym (3)']);
    doc.devices.splice(1);
    expect(wireLabels(doc).get('a')).toBe(saved);
  }
});

it('reads and reserves old S/CO wires without changing saved assignments', () => {
  const doc = emptyDoc();
  const old = { ...device('old', 'smoke_co', 'Smoke and Carbon Monoxide Detector - Gym'), wireLabel: 'GYM-S/CO1' };
  expect(deviceSchema.safeParse(old).success).toBe(true);
  doc.devices = [old, device('new', 'smoke_co')];
  assignWireLabels(doc, new Map([['new', 'Gym']]), true);
  expect(doc.devices.map(d => d.wireLabel)).toEqual(['GYM-S/CO1', 'GYM-SMCO2']);
  expect(doc.devices[1]!.label).toBe('Smoke and Carbon Monoxide Detector - Gym (2)');
});

it('preserves the center channel when a camera shares the room', () => {
  const doc = emptyDoc();
  doc.devices = [device('cam', 'camera'), device('center', 'wall_speaker', 'Center Speaker')];
  assignWireLabels(doc, new Map([['cam', 'Home Theater'], ['center', 'Home Theater']]), true);
  expect(doc.devices.map(d => d.wireLabel)).toEqual(['HT-C1', 'HT-C']);
});
