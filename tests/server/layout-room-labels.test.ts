import { expect, it } from 'vitest';
import { pointInPolygon } from '@shared/layout/geometry';
import { fitRoomName, roomBoxes } from '@shared/layout/roomLabel';
import type { Pt } from '@shared/layout/types';

it('centers on the main floor area regardless of extra corners or winding', () => {
  const room: Pt[] = [[0, 0], [110, 0], [110, 10], [100, 10], [100, 12], [100, 50], [0, 50]];
  for (const points of [room, [...room].reverse()]) {
    const boxes = roomBoxes(points);
    expect(boxes[0]).toEqual({ x: 50, y: 25, width: 100, height: 50 });
    expect(fitRoomName(boxes, 'Dressing Room 1', 10, text => text.length * 7))
      .toMatchObject({ x: 50, y: 25, lines: ['Dressing', 'Room 1'] });
  }
});

it('keeps every side inside sloped walls and clear of a narrow notch', () => {
  const room: Pt[] = [[0, 0], [200, 0], [180, 100], [111, 100], [111, 15], [109, 15], [109, 100], [20, 100]];
  const boxes = roomBoxes(room);
  expect(boxes.length).toBeGreaterThan(0);
  for (const { x, y, width, height } of boxes) {
    for (let i = -49; i <= 49; i++) {
      for (const j of [-49, 49]) {
        expect(pointInPolygon([x + width * i / 100, y + height * j / 100], room)).toBe(true);
      }
    }
  }
});

it('leaves the name off a thin exterior strip until zoom permits a full fit', () => {
  const boxes = roomBoxes([[0, 0], [200, 0], [200, 120], [190, 120], [190, 10], [0, 10]]);
  expect(fitRoomName(boxes, 'Exterior', 11, () => 60)).toBeNull();
  expect(fitRoomName(boxes, 'Exterior', 5, () => 30)?.lines).toEqual(['Exterior']);
});

it('clears a centered icon without pushing the label outside the room', () => {
  const boxes = roomBoxes([[0, 0], [100, 0], [100, 90], [0, 90]]);
  const result = fitRoomName(boxes, 'Study', 11, () => 30, [{ x: 50, y: 45, radius: 12 }])!;
  expect(result.x).toBe(50);
  expect(Math.abs(result.y - 45)).toBeGreaterThanOrEqual(12 + result.h / 2 - 1e-6);
  expect(result.y).toBeGreaterThan(result.h / 2);
  expect(result.y).toBeLessThan(90 - result.h / 2);
});
