import { expect, it } from 'vitest';
import type { Floor, Pt, Room } from '@shared/layout/types';
import { excludedFromArea, measureFloor } from '@/pages/layout/editor/floorArea';

const floor: Floor = { id: 'main', name: 'Main', fileId: 'plan', pageIndex: 0, widthPt: 800, heightPt: 600,
  rotation: 0, legend: { visible: false, x: 0, y: 0, scale: 1 } };
const room = (name: string, points: Pt[]): Room => ({ name, id: name, points, floorId: floor.id });
const inside = [{ name: 'Kitchen', x: 280, y: 240 }, { name: 'Dining Room', x: 520, y: 400 }];

function sheet() {
  const w = 400, h = 300, ink = new Uint8Array(w * h);
  const line = (x: number, y: number, u: number, v: number) => {
    for (let j = y; j <= v; j++) ink.fill(1, j * w + x, j * w + u + 1);
  };
  const box = (x: number, y: number, u: number, v: number) => {
    line(x, y, x, v);
    line(u, y, u, v);
    line(x, y, u, y);
    line(x, v, u, v);
  };
  box(3, 3, 396, 296); // paper frame
  box(355, 7, 391, 290); // detached title block
  return { mask: { w, h, ink }, line, box };
}

it('uses a single traced L outline and clips overlapping exclusion traces to the home', () => {
  const trace = room('Footprint', [[100, 100], [500, 100], [500, 300], [300, 300], [300, 500], [100, 500]]);
  const garage = room('Garage', [[100, 100], [200, 100], [200, 200], [100, 200]]);
  const porch = room('Covered Porch', [[50, 150], [150, 150], [150, 250], [50, 250]]);
  const other = { ...trace, floorId: 'upstairs' };
  expect(measureFloor(floor, [trace, garage, porch, other], [], sheet().mask))
    .toEqual({ areaPt2: 120000 - 10000 - 2500, source: 'outline' });
  expect(measureFloor(floor, [trace, trace], inside)).toBeUndefined();
  expect(excludedFromArea('Open to Above')).toBe(false);
});

it('follows stepped walls in PDF units, bridges a short doorway and ignores furniture, yard and paper', () => {
  const { mask, line, box } = sheet();
  line(80, 60, 210, 60);
  line(210, 60, 210, 140);
  line(210, 140, 310, 140);
  line(310, 140, 310, 250);
  line(80, 250, 160, 250);
  line(176, 250, 310, 250);
  line(80, 60, 80, 250);
  box(100, 180, 125, 191);
  const copy = mask.ink.slice();
  const result = measureFloor(floor, [], inside, mask);
  expect(result?.source).toBe('estimate');
  const expected = (130 * 190 + 100 * 110) * 4;
  expect(Math.abs(result!.areaPt2 / expected - 1)).toBeLessThan(0.03);
  expect(mask.ink.every((v, i) => copy[i] === v)).toBe(true);
});

it('removes attached garage, porch and open-to-below pockets only once', () => {
  const { mask, box } = sheet();
  box(100, 50, 300, 250);
  box(40, 90, 100, 250);
  box(240, 20, 300, 50);
  box(175, 80, 225, 150);
  const labels = [...inside, { name: 'Garage', x: 150, y: 320 }, { name: 'Porch', x: 540, y: 70 },
    { name: 'Open to Below', x: 400, y: 240 }, { name: 'Void', x: 405, y: 240 }];
  const result = measureFloor(floor, [], labels, mask);
  expect(Math.abs(result!.areaPt2 / ((200 * 200 - 50 * 70) * 4) - 1)).toBeLessThan(0.035);
  const trace = room('Exterior', [[200, 100], [600, 100], [600, 500], [200, 500]]);
  const voidRoom = room('Open to Below', [[350, 160], [450, 160], [450, 300], [350, 300]]);
  expect(measureFloor(floor, [trace, voidRoom], labels, mask)).toEqual({ areaPt2: 146000, source: 'outline' });
});

it('declines a border alone, open exterior, competing plans or an unbounded void', () => {
  const { mask, box } = sheet();
  expect(measureFloor(floor, [], inside, mask)).toBeUndefined();
  box(100, 60, 180, 160);
  box(240, 160, 300, 260);
  expect(measureFloor(floor, [], inside, mask)).toBeUndefined();
  const open = sheet();
  open.line(80, 60, 80, 250);
  open.line(80, 60, 300, 60);
  open.line(300, 60, 300, 250);
  expect(measureFloor(floor, [], inside, open.mask)).toBeUndefined();
  open.line(80, 250, 300, 250);
  expect(measureFloor(floor, [], [...inside, { name: 'Open to Below', x: 350, y: 300 }], open.mask)).toBeUndefined();
  expect(measureFloor(floor, [], [], mask)).toBeUndefined();
  const site = sheet();
  site.box(30, 40, 330, 260);
  site.box(125, 100, 280, 220);
  expect(measureFloor(floor, [], inside, site.mask)).toBeUndefined();
});
