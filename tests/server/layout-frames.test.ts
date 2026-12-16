import { expect, it } from 'vitest';
import { openingSuggestions } from '@/pages/layout/editor/openings';
import { windowFrames, type Segment } from '@/pages/layout/editor/windowFrames';
import type { Floor } from '@shared/layout/types';
import { shapeSize } from '@shared/layout/devices';

function pane(from: number, to: number): Segment[] {
  return [
    [from, 95, to, 95], [from, 98, to, 98], [to, 103, from, 103],
    [from, 95, from, 103], [to, 103, to, 95],
  ];
}

it('measures touching lights as one frame and preserves the solid gap between openings', () => {
  const segments = [...pane(115, 154), ...pane(154, 205), ...pane(208, 242)];
  expect(windowFrames(segments)).toEqual([
    { horizontal: true, axis: 99, depth: 8, from: 115, to: 205 },
    { horizontal: true, axis: 99, depth: 8, from: 208, to: 242 },
  ]);
  expect(windowFrames(pane(122, 155).slice(0, 4))).toEqual([]);
  expect(windowFrames(pane(122, 155).filter((_, i) => i !== 1))).toEqual([]);
});

it('aligns both axes with the measured jambs, independent of the draft icon scale', () => {
  const floor: Floor = { id: 'a', name: 'First', fileId: 'p', pageIndex: 0, widthPt: 1000, heightPt: 750,
    rotation: 0, legend: { visible: false, x: 0, y: 0, scale: 1 } };
  const room = { name: 'Kitchen', id: 'r', left: 103, top: 103, bottom: 350, right: 350 };
  const mask = { w: 500, h: 375, ink: new Uint8Array(500 * 375), frames: windowFrames([
    ...pane(119.25, 158.25), ...pane(158.25, 197.25),
    ...pane(144.5, 178.5).map(([a, b, c, d]): Segment => [b, a, d, c]),
  ]) };
  for (const unit of [10, 30]) {
    const marks = openingSuggestions(mask, floor, [room], 'first', unit).flatMap(g => g.marks);
    expect(marks).toMatchObject([{ x: 158.25, y: 99, rot: 0 }, { x: 99, y: 161.5, rot: 90 }]);
    const width = shapeSize('bar', '')[0] * unit;
    expect(marks[0].size * width).toBeCloseTo(78);
    expect(marks[1].size * width).toBeCloseTo(34);
  }
  expect(openingSuggestions(mask, floor, [room], 'second', 30)).toEqual([]);
});
