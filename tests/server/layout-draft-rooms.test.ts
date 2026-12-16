import { expect, it } from 'vitest';
import { emptyDoc, type Floor } from '@shared/layout/types';
import { suggest, type Suggestion } from '@/pages/layout/editor/placement';
import { draftRooms } from '@/pages/layout/editor/draftRooms';

const floor: Floor = { id: 'main', name: 'First floor', fileId: 'pdf', pageIndex: 0, widthPt: 1100, heightPt: 800,
  rotation: 0, legend: { visible: false, x: 0, y: 0, scale: 1 } };

it('joins shades, speakers and APs by room identity without combining same-named rooms', () => {
  const doc = emptyDoc();
  for (const x of [100, 700]) {
    doc.rooms.push({ id: String(x), floorId: floor.id, name: 'Office',
      points: [[x, 100], [x + 300, 100], [x + 300, 500], [x, 500]] });
  }
  const mask = { w: 1100, h: 800, ink: new Uint8Array(1100 * 800),
    frames: [150, 310, 750].map(from => ({ horizontal: true, from, to: from + 40, axis: 98, depth: 5 })) };
  const groups = suggest(doc, floor, [], Object.assign(() => ({}), { mask }), []);
  const rooms = draftRooms(groups);
  expect(rooms.map(r => r.id)).toEqual(['room-100', 'room-700']);
  expect(rooms.map(r => r.name)).toEqual(['Office', 'Office']);
  expect(rooms[0].types[0].devices.map(d => d.label)).toEqual(['Top window 1', 'Top window 2']);
  for (const room of rooms) {
    expect(room.types.map(t => t.type)).toEqual(['shade', 'ceiling_speaker', 'ap']);
    expect(room.types[1].devices.map(d => d.label)).toEqual(['Top', 'Bottom']);
    expect(room.groups).toEqual(groups.filter(g => g.roomId === room.id));
    for (const device of room.types.flatMap(t => t.devices)) {
      expect(device.group.marks).toContain(device.mark);
      expect(device.id.startsWith(device.group.id + '/')).toBe(true);
    }
  }
  const ids = rooms.flatMap(r => r.types.flatMap(t => t.devices.map(d => d.id)));
  expect(new Set(ids).size).toBe(groups.flatMap(g => g.marks).length);
});

it('preserves speaker selections through a change of TV wall or omitted TV', () => {
  const doc = emptyDoc();
  doc.rooms.push({ id: 'family', floorId: floor.id, name: 'Family Room',
    points: [[100, 100], [600, 100], [600, 500], [100, 500]] });
  const media = (wall: 'top' | 'left') => suggest(doc, floor, [], () => ({}), [], { 'room-family': wall })[0];
  const devices = (group: Suggestion) => draftRooms([group])[0].types.find(t => t.type === 'ceiling_speaker')!.devices;
  const top = media('top'), left = media('left');
  const ids = devices(top).map(d => d.id);
  expect(devices(top).map(d => d.label)).toEqual(['Left', 'Right']);
  expect(devices(left).map(d => d.label)).toEqual(['Top', 'Bottom']);
  expect(devices(left).map(d => d.id)).toEqual(ids);
  doc.devices.push({ ...left.marks[0], id: 'tv', floorId: floor.id });
  const partial = media('left');
  expect(partial.marks.some(m => m.type === 'tv')).toBe(false);
  expect(devices(partial).map(d => d.id)).toEqual(ids);
});

it('keeps each exterior corner distinct and its devices tied to the marked zone for undo', () => {
  const groups = suggest(emptyDoc(), { ...floor, name: 'Second floor' }, [], () => ({}), [{
    name: 'Exterior', pattern: 'exterior', points: [[100, 100], [850, 100], [850, 600], [100, 600]],
  }]);
  const rooms = draftRooms(groups);
  expect(rooms.map(r => r.name)).toEqual([1, 2, 3, 4].map(n => 'Exterior corner ' + n));
  for (const room of rooms) {
    expect(room.groups).toHaveLength(1);
    const { devices } = room.types[0];
    expect(devices).toHaveLength(2);
    expect(devices.every(d => d.id.startsWith('zone-0/'))).toBe(true);
    expect(devices[0].label).not.toBe(devices[1].label);
  }
});
