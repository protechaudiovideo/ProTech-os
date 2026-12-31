import { expect, it } from 'vitest';
import { DEVICES } from '@shared/layout/devices';
import { emptyDoc, type Device } from '@shared/layout/types';
import { wireLabelSchema } from '@shared/layout/doc';
import { assignWireLabels, wireExample, wireLabels, WIRE_STANDARD } from '@shared/layout/wireLabels';

function device(id: string, type: string, label?: string): Device {
  return { id, type, label, x: 1, y: 1, rot: 0, size: 1, floorId: 'floor' };
}

it('has a usable wire suffix for every symbol, independent of the printed legend', () => {
  const devices = DEVICES.map(d => device(d.type, d.type));
  const codes = wireLabels({ ...emptyDoc(), devices }, new Map(devices.map(d => [d.id, 'Kitchen'])));
  expect(new Set(codes.values()).size).toBe(devices.length);
  for (const d of devices) {
    if (d.type === 'ap' || d.type === 'outdoor_ap') expect(wireExample(d.type)).toBe('AP - Room Name');
    else expect(wireExample(d.type)).toMatch(/^[A-Z]+1?$/);
    expect(wireLabelSchema.safeParse(codes.get(d.id)).success).toBe(true);
  }
  expect(wireExample('camera')).toBe('C1');
  expect(wireExample('soundbar')).toBe('BAR1');
  expect(wireExample('flood')).toBe('FLD1');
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
  expect(codes).toEqual(['HT-TV2', 'HT-TV3', 'HT-TV1', 'HT-PJ', 'HT-SB1', 'HT-ATBL', 'HT-F1R', 'HT-OC9', 'HT-REX']);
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
  expect([...wireLabels(doc).values()]).toEqual(['KIT-SP2', 'KIT-SP1', 'KIT-TS1', 'KIT-TTS1', 'FOY-FD1', 'EXT-OC2']);
  expect(doc.devices.some(d => d.wireLabel)).toBe(false);
  for (const [name, code] of Object.entries(WIRE_STANDARD.audioChannels)) {
    doc.devices = [device('x', 'wall_speaker', 'Home Theater ' + name + ' speaker')];
    expect(wireLabels(doc).get('x')).toBe('HT-' + code);
  }
});

it('uses the same location in both AP fields and only numbers repeats, preserving legacy plans', () => {
  const doc = emptyDoc();
  const old = { ...device('old', 'ap', 'Master Bedroom Hallway Access Point'), wireLabel: 'MBH-AP1' };
  doc.devices = [old, device('a', 'ap', 'Wireless Access Point'), device('b', 'outdoor_ap', 'Outdoor Access Point'),
    device('c', 'ap', 'Gym Wireless Access Point 2'), device('d', 'ap', 'AP - Bedroom 2'), device('e', 'ap')];
  assignWireLabels(doc, new Map([['a', 'GYM'], ['b', 'Patio'], ['c', ''], ['d', ''], ['e', 'Long Room '.repeat(11)]]));
  expect([...wireLabels(doc).values()].slice(0, 5)).toEqual([
    'AP - Master Bedroom Hallway', 'AP - Gym', 'AP - Patio', 'AP - Gym 2', 'AP - Bedroom 2',
  ]);
  expect(old.wireLabel).toBe('MBH-AP1');
  expect(old.label).toBe('Master Bedroom Hallway Access Point');
  for (const d of doc.devices.slice(1)) {
    expect(d.label).toBe(d.wireLabel);
    expect(wireLabelSchema.safeParse(d.wireLabel).success).toBe(true);
  }
});
