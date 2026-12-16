import { expect, it } from 'vitest';
import { emptyDoc, type Floor, type Pt } from '@shared/layout/types';
import { suggest, type Zone } from '@/pages/layout/editor/placement';

const floor: Floor = { id: 'main', name: 'Untitled', fileId: 'plan', pageIndex: 0, widthPt: 1100, heightPt: 800, rotation: 0,
  legend: { visible: false, x: 0, y: 0, scale: 1 } };
const rect: Pt[] = [[100, 100], [300, 100], [300, 500], [100, 500]];
const noWalls = () => ({});

it('uses the long axis of the outline, skips the PDF duplicate and does not add the same pair twice', () => {
  const doc = emptyDoc();
  doc.rooms.push({ id: 'office', floorId: 'main', name: 'Office', points: rect });
  const labels = [{ name: 'Office', x: 175, y: 300 }];
  const groups = suggest(doc, floor, labels, noWalls, []);
  expect(groups).toHaveLength(1);
  expect(groups[0].marks.map(m => [m.x, m.y])).toEqual([[200, 168], [200, 432]]);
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
  expect(groups[0].marks.map(m => m.y)).toEqual([264.2, 435.8]);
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

it('spreads pairs across open rooms, keeping symbols out of bathrooms despite missing partitions', () => {
  const labels = [
    { name: 'Dining Room', x: 460, y: 570 }, { name: 'Study', x: 800, y: 570 },
    { name: 'Bath', x: 800, y: 435 }, { name: 'Primary Bath', x: 150, y: 250 },
  ];
  const groups = suggest(emptyDoc(), floor, labels, x => x === 800 ? { top: 410, bottom: 670, left: 725, right: 875 } : {}, []);
  expect(groups.map(g => g.name)).toEqual(['Dining Room', 'Study']);
  expect(groups[0].marks[1].x - groups[0].marks[0].x).toBeGreaterThan(90);
  expect(groups[1].marks.every(m => m.y > 505 && m.y < 670)).toBe(true);
});

it('keeps a TV, soundbar and opposite surrounds together when changing walls or completing existing work', () => {
  const doc = emptyDoc();
  doc.rooms.push({ id: 'av', floorId: 'main', name: 'Family Room', points: rect });
  const [group] = suggest(doc, floor, [], noWalls, [], { 'room-av': 'bottom' });
  const [tv, bar, l, r] = group.marks;
  expect(group.marks.map(m => m.type)).toEqual(['tv', 'soundbar', 'ceiling_speaker', 'ceiling_speaker']);
  expect(tv.y).toBeGreaterThan(bar.y);
  expect(bar.y).toBeGreaterThan(400);
  expect(bar.x).toBe(tv.x);
  expect(l.y).toBeLessThan(300);
  expect(r.x - l.x).toBeGreaterThan(120);
  doc.devices.push({ ...tv, floorId: 'main', id: 'tv' });
  const [remaining] = suggest(doc, floor, [], noWalls, []);
  expect(remaining.marks).toEqual([bar, l, r]);
  doc.devices.push(...remaining.marks.map((m, i) => ({ ...m, floorId: 'main', id: String(i) })));
  expect(suggest(doc, floor, [], noWalls, [])).toEqual([]);
});

it('chooses opposing indoor Wi-Fi locations regardless of label order, including existing APs in the count', () => {
  const labels = [
    { name: 'Garage', x: 130, y: 580 }, { name: 'Foyer', x: 580, y: 550 },
    { name: 'Office', x: 900, y: 175 }, { name: 'Mudroom', x: 290, y: 570 },
    { name: 'Kitchen', x: 260, y: 200 }, { name: 'Family Room', x: 600, y: 210 },
  ];
  const doc = emptyDoc();
  const aps = () => suggest(doc, floor, labels, noWalls, []).filter(g => g.marks[0].type === 'ap');
  const [left, right] = aps();
  expect([left.name, right.name]).toEqual(['Mudroom', 'Office']);
  expect(right.marks[0].x - left.marks[0].x).toBeGreaterThan(420);
  expect(right.marks[0].y).toBeLessThan(left.marks[0].y);
  labels.reverse();
  expect(aps().map(g => g.name)).toEqual(['Mudroom', 'Office']);
  doc.devices.push({ ...right.marks[0], id: 'ap1', floorId: 'main' });
  expect(aps().map(g => g.name)).toEqual(['Mudroom']);
});

it('orients the media set toward a fireplace label and offers marked media on scans', () => {
  const labels = [{ name: 'Family Room', x: 400, y: 400 }, { name: 'Fireplace', x: 310, y: 400 }];
  const [media] = suggest(emptyDoc(), floor, labels, noWalls, []);
  expect(media.wall).toBe('left');
  expect(media.marks[0].x).toBeLessThan(media.marks[1].x);
  const [scan] = suggest(emptyDoc(), floor, [], noWalls, [{ name: 'Media', points: rect, pattern: 'media' }]);
  expect(scan.marks).toHaveLength(4);
});

it('slides a kitchen pair together around a corner pantry without crossing the short outside wall', () => {
  const sheet = { ...floor, widthPt: 1048, heightPt: 699 };
  const labels = [
    { name: 'Kitchen', x: 371, y: 201, width: 34, height: 9 },
    { name: 'Pantry', x: 390, y: 295 },
  ];
  const [pair] = suggest(emptyDoc(), sheet, labels, () => ({ left: 314, right: 434, top: 175, bottom: 306 }), []);
  const [first, last] = pair.marks;
  expect(first.x).toBe(last.x);
  expect(first.x).toBeLessThan(361);
  expect(first.y).toBeGreaterThan(185);
  expect(last.y).toBeLessThan(296);
  expect(last.y - first.y).toBeGreaterThan(75);
});

it('steps the office AP away from the bathroom and keeps the original label unobscured', () => {
  const labels = [
    { name: 'Office', x: 900, y: 250, width: 85, height: 12 },
    { name: 'Bath', x: 900, y: 324 },
    { name: 'Mudroom', x: 260, y: 530 },
    { name: 'Garage', x: 130, y: 580 },
    { name: 'Foyer', x: 580, y: 550 },
  ];
  const groups = suggest(emptyDoc(), floor, labels, (_, y) => y === 250
    ? { left: 840, right: 960, top: 180, bottom: 320 }
    : y === 324 ? { top: 293, bottom: 355 } : {}, []);
  const office = groups.find(g => g.name === 'Office')!.marks[0];
  expect(office.type).toBe('ap');
  expect(office.x).toBeLessThan(890);
  expect(office.y).toBeGreaterThan(267);
  expect(office.y).toBeLessThan(283);
});

it('keeps a kitchen pair on the central axis between a window counter and corner pantry', () => {
  const sheet = { ...floor, widthPt: 2400, heightPt: 1600 };
  const doc = emptyDoc();
  doc.devices.push({ id: 'window', floorId: floor.id, type: 'shade', x: 450, y: 196, rot: 0, size: 1.2 });
  const labels = [
    { name: 'Kitchen', x: 450, y: 265, width: 75, height: 20 },
    { name: 'Pantry', x: 490, y: 500 },
  ];
  const [pair] = suggest(doc, sheet, labels, () => ({ left: 310, right: 610, top: 200, bottom: 520 }), []);
  expect(pair.marks.map(m => m.x)).toEqual([450, 450]);
  const [first, last] = pair.marks;
  expect(first.y).toBeGreaterThan(294);
  expect(last.y).toBeLessThan(440);
  expect(last.y - first.y).toBeGreaterThan(130);
});

it('straddles the dining label even when an open doorway shortens the inferred right edge', () => {
  const sheet = { ...floor, widthPt: 2400, heightPt: 1600 };
  const labels = [
    { name: 'Dining Room', x: 440, y: 319, width: 140, height: 23 },
    { name: 'Foyer', x: 652, y: 290 },
  ];
  const [pair] = suggest(emptyDoc(), sheet, labels, () => ({ left: 300, right: 720, top: 200, bottom: 440 }), []);
  const [l, r] = pair.marks;
  expect(l.y).toBe(320);
  expect(r.y).toBe(l.y);
  expect((l.x + r.x) / 2).toBe(440);
  expect(r.x - l.x).toBeGreaterThan(175);
  expect(r.x).toBeLessThan(531);
});

it('does not re-suggest a window with an older inset shade or suppress its neighbor', () => {
  const doc = emptyDoc();
  const shade = { id: 'old', floorId: floor.id, type: 'shade', x: 300, y: 207, rot: 180, size: 1.4 };
  doc.devices.push({ ...shade });
  const w = floor.widthPt, h = floor.heightPt;
  const ink = new Uint8Array(w * h);
  for (let y = 196; y <= 200; y++) {
    ink.fill(1, y * w + 200, y * w + 501);
    if (y % 2) for (const x of [280, 370]) ink.fill(0, y * w + x, y * w + x + 40);
  }
  const probe = Object.assign(() => ({}), { mask: { ink, w, h } });
  doc.rooms.push({ id: 'study', name: 'Study', floorId: floor.id, points: [[200, 200], [500, 200], [500, 550], [200, 550]] });
  const shades = suggest(doc, floor, [], probe, [], {}, { level: 'first' }).flatMap(g => g.marks).filter(m => m.type === 'shade');
  expect(shades).toHaveLength(1);
  expect(Math.abs(shades[0].x - 390)).toBeLessThan(2);
  expect(doc.devices).toEqual([shade]);
});
