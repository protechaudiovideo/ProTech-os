import { expect, it } from 'vitest';
import type { Floor } from '@shared/layout/types';
import { accessPoints, apTarget, basementRack, distance, estimateAreas, outlined, type Area } from '@/pages/layout/editor/roomLayout';

const floor: Floor = { id: 'f', fileId: 'pdf', name: 'Plan', pageIndex: 0, rotation: 0, widthPt: 1400, heightPt: 1000,
  ptsPerFt: 10, legend: { visible: false, x: 0, y: 0, scale: 1 } };
const open = () => true;
const first = { level: 'first' } as const;
const basement = { level: 'basement' } as const;

function room(name: string, x: number, y: number, w = 150, h = 150): Area {
  return outlined({ name, id: name, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
}

it('aims for two on ordinary floors and three only for homes above 8,000 sq ft, counting existing APs', () => {
  const rooms = [room('Hall', 50, 250), room('Landing', 580, 250), room('Office', 1100, 250)];
  expect(apTarget(rooms, floor, { level: 'second', homeSqft: 8000 })).toBe(2);
  const large = { ...first, homeSqft: 8001 };
  const aps = accessPoints(rooms, [], floor, open, large);
  expect(aps).toHaveLength(3);
  expect(distance(aps[0], aps[1])).toBeGreaterThan(700);
  for (const p of aps) for (const q of aps) if (p !== q) expect(distance(p, q)).toBeGreaterThanOrEqual(300);
  expect(accessPoints(rooms, aps.slice(0, 2), floor, open, large)).toEqual([aps[2]]);
  expect(accessPoints(rooms, aps, floor, open, large)).toEqual([]);
  expect(accessPoints(rooms, aps.slice(0, 2), floor, open, first)).toEqual([]);
});

it('spreads three APs across one large calibrated outline, leaving an unconfirmed scale conservative', () => {
  const rooms = [room('Open plan', 50, 50, 1150, 800)];
  const large = { ...first, homeSqft: 9200 };
  const aps = accessPoints(rooms, [], floor, open, large);
  expect(aps).toHaveLength(3);
  expect(aps[1].x - aps[0].x).toBeGreaterThan(700);
  expect(aps[2].x).toBeGreaterThan(aps[0].x + 300);
  expect(aps[2].x).toBeLessThan(aps[1].x - 300);
  expect(accessPoints(rooms, aps, floor, open, large)).toEqual([]);
  expect(accessPoints(rooms, [], { ...floor, ptsPerFt: undefined }, open, large)).toHaveLength(1);
});

it('avoids forcing an AP into tight, obstructed, wet or outdoor spaces', () => {
  const rooms = [room('Office', 50, 100), room('Hall', 160, 100), room('Bedroom', 500, 100),
    room('Primary Bath', 1000, 450), room('Back Patio', 450, 600), room('Utility', 900, 100)];
  const aps = accessPoints(rooms, [], floor, (_, a) => a.name !== 'Bedroom', first);
  expect(aps.map(p => p.area.name)).toEqual(['Office']);
  expect(accessPoints(rooms, [], floor, () => false, first)).toEqual([]);
  expect(accessPoints([], [], floor, open, first)).toEqual([]);
  expect(accessPoints([rooms[0]], [], floor, open, { level: 'unknown' })).toEqual([]);
});

it('keeps a single basement AP until enough distinct enclosed spaces justify a second', () => {
  const labels = ['Basement', 'Game Room', 'Hall', 'Gym'].map((name, i) => ({ name, x: 150 + 300 * i, y: 500 }));
  const unconfirmed = estimateAreas(floor, labels, () => ({}));
  expect(accessPoints(unconfirmed, [], floor, open, basement)).toHaveLength(1);
  const enclosed = estimateAreas(floor, labels, (x, y) => ({ left: x - 80, right: x + 80, top: y - 90 }));
  expect(accessPoints(enclosed, [], floor, open, basement)).toHaveLength(2);
  expect(apTarget([enclosed[0], enclosed[0], enclosed[1], enclosed[2]], floor, basement)).toBe(1);
  expect(apTarget(labels.map(l => room(l.name, l.x, l.y)), floor, basement)).toBe(2);
});

it('reserves the rack for dry equipment, service or basement space and respects blocked sites', () => {
  const dry = [room('Basement', 50, 300), room('Mechanical Room', 300, 300), room('Equipment Room', 600, 300)];
  expect(basementRack(dry, open)?.area.name).toBe('Equipment Room');
  expect(basementRack([...dry, room('Bath', 600, 300)], open)?.area.name).toBe('Mechanical Room');
  expect(basementRack(dry, (_, a) => a.name === 'Basement')?.area.name).toBe('Basement');
  expect(basementRack(dry, () => false)).toBeUndefined();
  expect(basementRack([room('Basement Bath', 300, 300), room('Office', 600, 300)], open)).toBeUndefined();
});

it('starts on a wing if a central hallway would crowd out the second AP, and respects icon clearance', () => {
  const rooms = [room('Hall', 500, 250), room('Bedroom 1', 280, 250), room('Bedroom 2', 720, 250)];
  const aps = accessPoints(rooms, [], floor, open, { level: 'second' });
  expect(aps).toHaveLength(2);
  expect(aps.every(p => p.area.name.startsWith('Bedroom'))).toBe(true);
  expect(accessPoints(rooms, [], floor, open, first, 650)).toHaveLength(1);
});

it('does not force an AP into a room inferred from a label at the page margin', () => {
  const notes = estimateAreas(floor, [{ name: 'Kitchen', x: 8, y: 30 }], () => ({}));
  expect(accessPoints(notes, [], floor, open, first)).toEqual([]);
});
