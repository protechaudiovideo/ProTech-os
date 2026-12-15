import { expect, it } from 'vitest';
import { emptyDoc, type Floor, type Pt } from '@shared/layout/types';
import { suggest, type Zone } from '@/pages/layout/editor/placement';

const floor: Floor = { id: 'main', name: 'Main', fileId: 'plan', pageIndex: 0, widthPt: 1100, heightPt: 800, rotation: 0,
  legend: { visible: false, x: 0, y: 0, scale: 1 } };
const rect: Pt[] = [[100, 100], [300, 100], [300, 500], [100, 500]];
const noWalls = () => ({});

it('uses the long axis of the outline, skips the PDF duplicate and does not add the same pair twice', () => {
  const doc = emptyDoc();
  doc.rooms.push({ id: 'office', floorId: 'main', name: 'Office', points: rect });
  const labels = [{ name: 'Office', x: 175, y: 300 }];
  const groups = suggest(doc, floor, labels, noWalls, []);
  expect(groups).toHaveLength(1);
  expect(groups[0].marks.map(m => [m.x, m.y])).toEqual([[200, 200], [200, 400]]);
  expect(doc.devices).toHaveLength(0);
  doc.devices.push({ ...groups[0].marks[0], id: 'a', floorId: 'main' });
  expect(suggest(doc, floor, labels, noWalls, [])).toEqual([]);
});

it('keeps complete groups away from edges, legend and concave cutouts', () => {
  const doc = emptyDoc();
  const zone: Zone = { name: 'L', pattern: 'grid', points: [[100, 100], [500, 100], [500, 200], [200, 200], [200, 500], [100, 500]] };
  expect(suggest(doc, floor, [], noWalls, [zone])).toEqual([]);
  const visible = { ...floor, legend: { x: 90, y: 135, scale: 1, visible: true } };
  expect(suggest(doc, visible, [], noWalls, [{ ...zone, pattern: 'pair', points: rect }])).toEqual([]);
  expect(suggest(doc, floor, [{ name: 'Kitchen', x: 8, y: 30 }], noWalls, [])).toEqual([]);
});

it('uses wall hints, respects calibrated AP spacing and excludes bedrooms without a primary designation', () => {
  const doc = emptyDoc();
  const labels = ['Kitchen', 'Hall', 'Landing', 'Bedroom 2', 'Powder Room'].map((name, i) => ({ name, x: 160 + 200 * i, y: 350 }));
  const groups = suggest(doc, { ...floor, ptsPerFt: 10 }, labels, () => ({ top: 220, bottom: 480 }), []);
  expect(groups.map(g => g.name)).toEqual(['Kitchen', 'Hall']);
  expect(groups[0].marks.map(m => m.y)).toEqual([285, 415]);
});

it('only puts cameras around explicitly marked exteriors and skips a corner inside another room', () => {
  const doc = emptyDoc();
  const labels = [{ name: 'Garage', x: 800, y: 600 }];
  expect(suggest(doc, floor, labels, noWalls, [])[0].marks.map(m => m.type)).toEqual(['ap']);
  doc.rooms.push({ id: 'room', name: 'Bath', floorId: floor.id, points: [[50, 50], [120, 50], [120, 120], [50, 120]] });
  const [group] = suggest(doc, floor, [], noWalls, [{ name: 'Home', pattern: 'exterior', points: rect }]);
  expect(group.marks).toHaveLength(3);
  expect(group.marks.every(m => m.type === 'camera' && (m.x < 100 || m.x > 300))).toBe(true);
});
