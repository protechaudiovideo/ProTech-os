import { expect, it } from 'vitest';
import { pointInPolygon } from '@shared/layout/geometry';
import { emptyDoc, type Floor, type Pt } from '@shared/layout/types';
import { suggest } from '../../client/src/pages/layout/editor/placement';
import { exteriorCameras } from '../../client/src/pages/layout/editor/exteriorCameras';
import { outlined } from '../../client/src/pages/layout/editor/roomLayout';
import { probeMask } from '../../client/src/pages/layout/editor/wallHints';

const floor: Floor = { id: 'second', name: 'Second', fileId: 'sheet', pageIndex: 1, rotation: 0,
  widthPt: 1000, heightPt: 750, legend: { x: 0, y: 0, scale: 1, visible: false } };
const rect: Pt[] = [[200, 150], [800, 150], [800, 600], [200, 600]];
const labels = [
  { name: 'Bedroom', x: 300, y: 250 },
  { name: 'Study', x: 700, y: 500 },
  { name: 'Balcony', x: 500, y: 85 },
];
const noWalls = () => ({});

function sheet() {
  // The raster is half the size of the PDF. The corner test must use PDF units.
  const w = 500, h = 375;
  const ink = new Uint8Array(w * h);
  for (const row of [75, 300]) ink.fill(1, row * w + 100, row * w + 401);
  for (let row = 75; row <= 300; row++) ink[row * w + 100] = ink[row * w + 400] = 1;
  const probe = Object.assign(probeMask(ink, w, h, floor), { mask: { ink, w, h } });
  return { ink, w, probe };
}

it('offers a reviewable outward-facing pair at each supported exterior corner', () => {
  const { probe } = sheet();
  const groups = exteriorCameras(floor, [], labels, probe, 18);
  expect(groups).toHaveLength(4);
  expect(groups.map(g => g.marks.map(m => m.rot).sort((a, b) => a - b))).toEqual([
    [90, 180], [180, 270], [0, 270], [0, 90],
  ]);
  expect(groups.flatMap(g => g.marks).every(m => m.type === 'camera' && !pointInPolygon([m.x, m.y], rect))).toBe(true);
});

it('rejects an unsupported corner of a stepped facade and a through-wall junction', () => {
  const { ink, w, probe } = sheet();
  ink.fill(0, 75 * w + 360, 75 * w + 401);
  for (let y = 300; y < 345; y++) ink[y * w + 100] = 1;
  const groups = exteriorCameras(floor, [], labels, probe, 18);
  expect(groups.map(g => g.name)).toEqual(['Exterior corner 1', 'Exterior corner 3']);
});

it('never infers a perimeter from page bounds, one room, missing ink or a sheet frame', () => {
  const { probe } = sheet();
  expect(exteriorCameras(floor, [], [], probe, 18)).toEqual([]);
  expect(exteriorCameras(floor, [], labels.slice(0, 1), probe, 18)).toEqual([]);
  expect(exteriorCameras(floor, [], labels, () => ({ left: 200, right: 800, top: 150, bottom: 600 }), 18)).toEqual([]);
  const frame = Object.assign(() => ({ left: 5, top: 5, right: 995, bottom: 745 }), { mask: probe.mask });
  expect(exteriorCameras(floor, [], labels, frame, 18)).toEqual([]);
});

it('respects an explicit L-shaped footprint, ignores the inside elbow and handles reversed winding', () => {
  const points: Pt[] = [[200, 150], [800, 150], [800, 360], [500, 360], [500, 600], [200, 600]];
  const room = outlined({ id: 'ext', name: 'Exterior', points });
  for (const groups of [
    exteriorCameras(floor, [room], [], noWalls, 18),
    exteriorCameras(floor, [], [], noWalls, 18, [...points].reverse()),
  ]) {
    expect(groups).toHaveLength(5);
    expect(groups.every(g => g.marks.length === 2)).toBe(true);
    for (const m of groups.flatMap(g => g.marks)) {
      expect(Math.hypot(m.x - 500, m.y - 360)).toBeGreaterThan(100);
      expect(pointInPolygon([m.x, m.y], points)).toBe(false);
    }
  }
});

it('skips short walls and checks individual mounts for a conflicting traced room', () => {
  const room = outlined({ id: 'b', name: 'Bedroom', points: [[130, 150], [200, 150], [200, 290], [130, 290]] });
  const groups = exteriorCameras(floor, [room], [], noWalls, 18, rect);
  expect(groups[0].marks.map(m => m.rot)).toEqual([180]);
  const stub: Pt[] = [[200, 150], [800, 150], [800, 195], [200, 195]];
  expect(exteriorCameras(floor, [], [], noWalls, 18, stub)).toEqual([]);
});

it('requires confirmation for multiple footprints and accepts a closed outline without duplicating the first corner', () => {
  const traced = ['Footprint', 'House outline'].map(name => outlined({ id: name, name, points: rect }));
  expect(exteriorCameras(floor, traced, labels, noWalls, 18)).toEqual([]);
  expect(exteriorCameras(floor, traced, labels, noWalls, 18, [...rect, rect[0]])).toHaveLength(4);
});

it('limits automatic eave groups to level two, respects existing mounts and supports a marked footprint on a scan', () => {
  const doc = emptyDoc(), { probe } = sheet();
  const cameras = (name: string) => suggest(doc, { ...floor, name }, labels, probe, [])
    .filter(g => g.marks[0].type === 'camera');
  expect(cameras('First floor')).toEqual([]);
  expect(cameras('Untitled')).toEqual([]);
  const groups = cameras('Second floor');
  expect(groups).toHaveLength(4);
  const [first] = groups[0].marks;
  doc.devices.push({ ...first, id: 'manual', floorId: floor.id });
  expect(cameras('Second floor').flatMap(g => g.marks)).toHaveLength(7);
  const marked = suggest(emptyDoc(), floor, [], noWalls, [{ pattern: 'exterior', points: rect, name: 'Footprint' }]);
  expect(marked.filter(g => g.marks[0].type === 'camera').flatMap(g => g.marks)).toHaveLength(8);
});

it('points the lens perpendicular to its own wall, with an optional along-wall preview at the same mounts', () => {
  for (const points of [rect, [...rect].reverse()]) {
    const outward = exteriorCameras(floor, [], [], noWalls, 18, points).flatMap(g => g.marks);
    const along = exteriorCameras(floor, [], [], noWalls, 18, points, 'along').flatMap(g => g.marks);
    expect(outward).toHaveLength(8);
    outward.forEach(({ x, y, rot }, i) => {
      expect(rot).toBe(y < 150 ? 180 : y > 600 ? 0 : x < 200 ? 90 : 270);
      expect(along[i]).toMatchObject({ x, y });
      expect(Math.abs(rot - along[i].rot) % 180).toBe(90);
    });
  }
});

it('aims away from angled walls on rotated outlines', () => {
  const points: Pt[] = [[500, 75], [800, 375], [500, 675], [200, 375]];
  const marks = exteriorCameras(floor, [], [], noWalls, 18, points).flatMap(g => g.marks);
  expect(marks).toHaveLength(8);
  for (const { x, y, rot } of marks) {
    const angle = rot * Math.PI / 180;
    const dx = Math.sin(angle) * 30, dy = -Math.cos(angle) * 30;
    expect(pointInPolygon([x + dx, y + dy], points)).toBe(true); // Behind mounting plate.
    expect(pointInPolygon([x - dx, y - dy], points)).toBe(false); // In front of lens.
  }
});

it('follows a stepped facade to one supported join per quadrant instead of a missing bounding corner', () => {
  const { ink, w, probe } = sheet();
  // Cut a large notch at the upper right. Both ends of the notch have
  // real convex corners. The upper end lies closer to the bounding corner.
  ink.fill(0, 75 * w + 341, 75 * w + 401);
  for (let y = 75; y < 175; y++) {
    ink[y * w + 400] = 0;
    ink[y * w + 340] = 1;
  }
  ink.fill(1, 175 * w + 340, 175 * w + 401);
  const groups = exteriorCameras(floor, [], labels, probe, 18);
  expect(groups).toHaveLength(4);
  expect(groups[1].marks.map(m => m.rot)).toEqual([180, 270]);
  expect(groups[1].marks.every(m => Math.hypot(m.x - 680, m.y - 150) < 28)).toBe(true);
});

it('aligns all inferred mounts to the outer wall faces, leaving manually marked mounts unchanged', () => {
  const { ink, w, probe } = sheet();
  // Three-pixel walls. The probe from the room sees the inside edge first.
  for (let i = 1; i <= 2; i++) {
    for (const row of [75 + i, 300 - i]) ink.fill(1, row * w + 100, row * w + 401);
    for (let row = 75; row <= 300; row++) ink[row * w + 100 + i] = ink[row * w + 400 - i] = 1;
  }
  const groups = exteriorCameras(floor, [], labels, probe, 18);
  expect(groups).toHaveLength(4);
  // The outside faces in page points are x=200/802, y=150/602.
  for (const { marks } of groups) {
    expect(marks).toHaveLength(2);
    for (const { x, y, rot } of marks) {
      const gap = rot === 0 ? y - 602 : rot === 180 ? 150 - y : rot === 90 ? 200 - x : x - 802;
      expect(gap).toBeCloseTo(18 * 0.6);
    }
  }
  const marked = exteriorCameras(floor, [], labels, probe, 18, rect);
  expect(marked[0].marks[0].x).toBeCloseTo(200 - 18 * 0.8);
  expect(marked[0].marks[1].y).toBeCloseTo(150 - 18 * 0.8);
});
