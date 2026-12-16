import { expect, it } from 'vitest';
import { openingSuggestions } from '@/pages/layout/editor/openings';
import type { Area } from '@/pages/layout/editor/roomLayout';
import type { Floor } from '@shared/layout/types';

const floor: Floor = { id: 'a', name: 'Main', fileId: 'a', pageIndex: 0, widthPt: 1200, heightPt: 800, rotation: 0,
  legend: { visible: false, x: 0, y: 0, scale: 1 } };
const room = (name: string, top = 200, bottom = 600): Area =>
  ({ id: name, name, top, left: 200, right: 600, bottom });

function sheet() {
  const w = 600, h = 400;
  const ink = new Uint8Array(w * h);
  function rect(x: number, y: number, width: number, height: number) {
    for (let row = y; row < y + height; row++) ink.fill(1, row * w + x, row * w + x + width);
  }
  const suggest = (areas: Area[], level: Parameters<typeof openingSuggestions>[3] = 'first') => openingSuggestions({ w, h, ink }, floor, areas, level, 18);
  return { rect, suggest };
}

it('uses one scaled bar per glazed opening on both axes without shading interior partitions', () => {
  const { rect, suggest } = sheet();
  rect(100, 96, 200, 5);
  // Three thin horizontal rails between wall stubs.
  rect(100, 296, 40, 5);
  rect(180, 296, 40, 5);
  rect(260, 296, 40, 5);
  for (const y of [296, 298, 300]) rect(140, y, 120, 1);
  rect(300, 100, 5, 60);
  rect(300, 200, 5, 100);
  for (const x of [300, 302, 304]) rect(x, 160, 1, 40);
  const main = room('Study');
  const groups = suggest([main]);
  expect(groups).toHaveLength(3);
  expect(new Set(groups.map(g => g.id)).size).toBe(3);
  expect(groups.map(g => g.marks[0].rot).sort()).toEqual([0, 0, 90]);
  expect(groups.every(g => g.marks.length === 1 && g.marks[0].type === 'shade')).toBe(true);
  expect(groups[0].marks[0].size * 2.5 * 18).toBeCloseTo(80);
  expect(suggest([main, room('Kitchen', 600, 760)])).toHaveLength(1);
});

it('restricts second-floor shades to primary suite rooms, including the bath', () => {
  const { rect, suggest } = sheet();
  rect(110, 96, 60, 5);
  rect(210, 96, 80, 5);
  for (const y of [96, 98, 100]) rect(170, y, 40, 1);
  for (const name of ['Primary Bedroom', 'Primary Bath', 'Master Suite', 'Owner’s Bathroom']) {
    expect(suggest([room(name)], 'second')).toHaveLength(1);
  }
  for (const name of ['Bedroom 2', 'Guest Bath', 'Study']) expect(suggest([room(name)], 'second')).toEqual([]);
  for (const level of ['unknown', 'basement', 'other'] as const) expect(suggest([room('Primary Bath')], level)).toEqual([]);
});

it('requires a doorway in the wall facing the patio and flanks that opening on the exterior', () => {
  const { rect, suggest } = sheet();
  const living = room('Living Room');
  const patio = room('Rear Patio', 20, 200);
  expect(suggest([living, patio])).toEqual([]);
  rect(100, 96, 80, 5);
  rect(220, 96, 80, 5);
  rect(180, 97, 20, 1);
  rect(200, 99, 20, 1);
  expect(suggest([living])).toEqual([]);
  expect(suggest([living, room('Front Porch', 20, 200)])).toEqual([]);
  const [group] = suggest([living, patio]);
  expect(group.marks.map(m => m.type)).toEqual(['outdoor_speaker', 'outdoor_speaker']);
  expect(group.marks[0].x).toBeLessThan(360);
  expect(group.marks[1].x).toBeGreaterThan(440);
  expect(group.marks.every(m => m.y < 190)).toBe(true);
});

it('uses one doorbell on the front opening, skipping unlabeled gaps and occupied adjacent rooms', () => {
  const { rect, suggest } = sheet();
  rect(100, 300, 80, 5);
  rect(220, 300, 80, 5);
  const foyer = room('Foyer'), porch = room('Front Porch', 600, 780);
  expect(suggest([foyer])).toEqual([]);
  expect(suggest([foyer, porch, room('Garage', 600, 780)])).toEqual([]);
  expect(suggest([foyer, porch], 'second')).toEqual([]);
  const groups = suggest([foyer, porch]);
  expect(groups).toHaveLength(1);
  const bell = groups[0].marks[0];
  expect(bell.type).toBe('doorbell');
  expect(bell.y).toBeGreaterThan(610);
});

it('does not infer devices from labels alone or solid walls', () => {
  const { rect, suggest } = sheet();
  rect(100, 96, 200, 5);
  const areas = [room('Foyer'), room('Portico', 20, 200)];
  expect(suggest(areas)).toEqual([]);
  expect(openingSuggestions(undefined, floor, areas, 'first', 18)).toEqual([]);
});

it('recognizes a diagonal door leaf between narrow sidelights and uses the opposite jamb', () => {
  const { rect, suggest } = sheet();
  rect(170, 302, 4, 2);
  rect(195, 302, 5, 2);
  for (let u = 0; u < 9; u++) rect(194 - u, 302 - u, 1, 1);
  const groups = suggest([room('Entry'), room('Portico', 600, 780)]);
  expect(groups).toHaveLength(1);
  const bell = groups[0].marks[0];
  expect(bell.type).toBe('doorbell');
  expect(bell.x).toBeLessThan(340);
  expect(bell.y).toBeGreaterThan(610);
});

it('does not mistake a two-line wall between two corner windows for the glazed section', () => {
  const { rect, suggest } = sheet();
  // Two identical three-rail glazed panels separated by a two-line wall.
  // Their short outer jamb returns are too narrow to count as wall stubs.
  for (const y of [96, 100]) rect(144, y, 111, 1);
  for (const x of [145, 220]) {
    rect(x, 98, 34, 1);
    rect(x - 1, 96, 1, 5);
    rect(x + 34, 96, 1, 5);
  }
  const paired = suggest([room('Primary Bedroom')], 'second');
  expect(paired.map(g => g.marks[0].x)).toEqual([324, 474]);
  expect(paired.every(g => g.marks[0].type === 'shade')).toBe(true);
});

it('checks both jambs before moving past a recess to the actual pair of primary windows', () => {
  const w = 600, h = 400;
  const grayscale = new Uint8Array(w * h).fill(255);
  const stripe = (x: number, end: number, y: number, darkness: number) =>
    grayscale.fill(255 - darkness, y * w + x, y * w + end);
  for (let y = 89; y <= 93; y++) {
    stripe(100, 301, y, 90);
    for (const x of [120, 254]) {
      stripe(x, x + 27, y, 62);
      stripe(x - 1, x, y, 130);
      stripe(x + 27, x + 28, y, 130);
    }
  }
  // The conspicuous center is an inset wall face, not a window.
  stripe(150, 250, 100, 140);
  const shades = () => openingSuggestions({ w, h, grayscale, ink: grayscale.map(v => +(v < 220)) },
    floor, [room('Primary Bedroom')], 'second', 18);
  expect(shades().map(g => g.marks[0].x)).toEqual([267, 535]);
  for (let y = 89; y <= 93; y++) stripe(119, 120, y, 90);
  expect(shades()).toEqual([]);
});

it('finds the two glass center rails even when the render blends them into the frame', () => {
  const w = 1300, h = 867;
  const grayscale = new Uint8Array(w * h).fill(255);
  function panel(from: number, to: number, profile: number[]) {
    profile.forEach((dark, i) => grayscale.fill(255 - dark, (244 - i) * w + from, (244 - i) * w + to + 1));
  }
  panel(390, 572, [90, 120, 20, 25, 20, 120, 90]);
  for (const x of [404, 533]) {
    panel(x, x + 21, [78, 115, 65, 110, 60, 115, 88]);
    for (const j of [x - 1, x + 22]) panel(j, j, Array(7).fill(140));
  }
  const area = { id: 'b', name: 'Primary Bedroom', top: 244, bottom: 389, left: 390, right: 572 };
  for (const level of ['first', 'second'] as const) {
    const groups = openingSuggestions({ w, h, grayscale, ink: grayscale.map(v => +(v < 220)) },
      { ...floor, widthPt: w, heightPt: h }, [area], level, 12);
    expect(groups.map(g => g.marks[0].x)).toEqual([415, 544]);
  }
});

it('does not invert short solid wall sections between dark framed panels with no visible center rail', () => {
  const w = 600, h = 400;
  const grayscale = new Uint8Array(w * h).fill(255);
  for (let y = 96; y <= 100; y++) {
    grayscale.fill(185, y * w + 100, y * w + 300);
    for (const x of [156, 192]) {
      grayscale.fill(165, y * w + x, y * w + x + 18);
      grayscale[y * w + x - 1] = grayscale[y * w + x + 18] = 90;
    }
  }
  const groups = openingSuggestions({ w, h, grayscale, ink: grayscale.map(v => +(v < 220)) },
    floor, [room('Primary Bedroom')], 'second', 18);
  expect(groups).toEqual([]);
});

it('keeps a wide picture window with its own glazing lines intact', () => {
  const { rect, suggest } = sheet();
  rect(160, 96, 10, 5);
  rect(224, 96, 10, 5);
  for (const y of [96, 98, 100]) rect(170, y, 54, 1);
  const windows = suggest([room('Master Bedroom')], 'second');
  expect(windows).toHaveLength(1);
  expect(windows[0].marks[0]).toMatchObject({ type: 'shade', x: 394, rot: 0 });
});
