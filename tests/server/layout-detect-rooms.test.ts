import { expect, it } from 'vitest';
import { detectRooms } from '@/pages/layout/editor/detectRooms';
import { roomOf } from '@shared/layout/geometry';
import type { PlanLabel } from '@/pages/layout/editor/planLabels';

const floor = { widthPt: 800, heightPt: 600 };
const kitchen = { name: 'Kitchen', x: 200, y: 200 };
const bath = { name: 'Bath', x: 500, y: 200 };

function sheet() {
  const w = 400, h = 300, ink = new Uint8Array(w * h);
  const line = (x: number, y: number, u: number, v: number) => {
    for (let j = y; j <= v; j++) ink.fill(1, j * w + x, j * w + u + 1);
  };
  function box(x: number, y: number, u: number, v: number) {
    line(x, y, u, y);
    line(x, v, u, v);
    line(x, y, x, v);
    line(u, y, u, v);
  }
  const read = (...labels: PlanLabel[]) => detectRooms(floor, labels, { w, h, ink });
  return { ink, line, box, read };
}

it('separates adjoining rooms across a doorway and resolves device positions in displayed PDF points', () => {
  const { line, box, ink, read } = sheet();
  box(50, 50, 320, 200);
  line(155, 50, 155, 90);
  line(155, 110, 155, 200);
  line(99, 100, 102, 100); // small label stroke
  box(120, 135, 140, 165); // table
  const original = ink.slice();
  const { rooms, uncertain } = read(kitchen, bath);
  expect(uncertain).toEqual([]);
  expect(rooms[0]).toEqual({ name: 'Kitchen', points: [[102, 102], [310, 102], [310, 400], [102, 400]] });
  const saved = rooms.map(r => ({ ...r, id: r.name, floorId: 'a' }));
  const at = (x: number, y: number, floorId = 'a') => roomOf({ x, y, floorId }, saved)?.name;
  expect(at(259, 300)).toBe('Kitchen');
  expect(at(305, 200)).toBe('Kitchen');
  expect(at(318, 200)).toBe('Bath');
  expect(at(318, 200, 'b')).toBeUndefined();
  expect(at(318, 450)).toBeUndefined();
  expect(ink.every((v, i) => v === original[i])).toBe(true);
});

it('traces a concave wall without claiming the neighboring room in its bounding box', () => {
  const { box, line, read } = sheet();
  box(20, 30, 300, 250);
  line(145, 30, 145, 170);
  line(145, 170, 300, 170);
  const { rooms } = read(kitchen, bath);
  expect(rooms).toHaveLength(2);
  expect(rooms[0].points).toHaveLength(6);
  const room = { ...rooms[0], floorId: 'a', id: 'k' };
  expect(roomOf({ x: 500, y: 200, floorId: 'a' }, [room])).toBeNull();
  expect(roomOf({ x: 500, y: 400, floorId: 'a' }, [room])).toBe(room);
});

it('leaves open spaces, isolated text, paper frames and missing imagery for review', () => {
  const { box, line, read } = sheet();
  expect(detectRooms(floor, [bath])).toEqual({ rooms: [], uncertain: [bath] });
  expect(read(kitchen)).toEqual({ rooms: [], uncertain: [kitchen] });
  box(4, 3, 396, 298);
  expect(read(bath).rooms).toHaveLength(0);
  box(20, 30, 300, 250);
  line(145, 30, 145, 55);
  line(145, 180, 145, 250);
  expect(read(kitchen, bath)).toEqual({ rooms: [], uncertain: [kitchen, bath] });
  expect(read({ ...kitchen, name: 'Fireplace' }, { ...bath, name: 'Open to Below' })).toEqual({ rooms: [], uncertain: [] });
});

it('retains same-named rooms at different positions and ignores tiny table cells', () => {
  const { box, read } = sheet();
  box(10, 20, 140, 140);
  box(155, 20, 350, 140);
  box(40, 240, 60, 244);
  const small = { name: 'Bedroom', x: 98, y: 484 };
  const { rooms, uncertain } = read({ ...kitchen, name: 'Bath' }, bath, small);
  expect(rooms.map(r => r.name)).toEqual(['Bath', 'Bath']);
  expect(uncertain).toEqual([small]);
});

it('traces a 45-degree clipped corner and tolerates a tall stamp crossing its seed', () => {
  const { read, line } = sheet();
  line(50, 50, 150, 50);
  line(50, 50, 50, 200);
  line(50, 200, 200, 200);
  line(200, 100, 200, 200);
  for (let i = 0; i <= 50; i++) line(150 + i, 50 + i, 150 + i, 50 + i);
  line(100, 90, 100, 110);
  const { rooms } = read({ ...kitchen, width: 108, height: 42 });
  expect(rooms).toHaveLength(1);
  expect(rooms[0].points.length).toBeLessThan(10);
  const room = { ...rooms[0], floorId: 'a', id: 'k' };
  expect(roomOf({ x: 375, y: 124, floorId: 'a' }, [room])).toBeNull();
  expect(roomOf({ x: 375, y: 196, floorId: 'a' }, [room])).toBe(room);
});
