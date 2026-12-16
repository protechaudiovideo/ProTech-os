import { expect, it } from 'vitest';
import { probeMask } from '../../client/src/pages/layout/editor/wallHints';

const w = 400, h = 300;
const floor = { widthPt: 800, heightPt: 600 };

it('finds the nearest long strokes around a label in displayed page points', () => {
  const ink = new Uint8Array(w * h);
  for (const y of [100, 200]) ink.fill(1, y * w + 125, y * w + 276);
  for (const x of [110, 125, 275]) {
    for (let y = 100; y <= 200; y++) ink[y * w + x] = 1;
  }
  ink.fill(1, 160 * w + 196, 160 * w + 205); // short label stroke
  const probe = probeMask(ink, w, h, floor);
  expect(probe(400, 300)).toEqual({ left: 251, top: 201, right: 551, bottom: 401 });
});

it('leaves open sides, distant marks and blank pages unresolved', () => {
  const ink = new Uint8Array(w * h);
  const probe = probeMask(ink, w, h, floor);
  expect(probe(400, 300)).toEqual({});
  ink.fill(1, 10 * w, 11 * w);
  ink.fill(1, 180 * w, 181 * w);
  expect(probe(400, 300)).toEqual({ bottom: 361 });
  expect(probe(-1, 300)).toEqual({});
  expect(probe(2, 300)).toEqual({}); // no wrap at the edge of the sheet
});

it('stops at the shared wall even when a doorway interrupts the line through the label', () => {
  const ink = new Uint8Array(w * h);
  // A bathroom across the nearer horizontal wall and a foyer across the vertical wall.
  ink.fill(1, 60 * w + 150, 60 * w + 251);
  ink.fill(1, 90 * w + 150, 90 * w + 203);
  ink.fill(1, 90 * w + 216, 90 * w + 251);
  for (let y = 95; y <= 205; y++) {
    if (y < 137 || y > 163) ink[y * w + 250] = 1;
    ink[y * w + 285] = 1;
  }
  expect(probeMask(ink, w, h, floor)(400, 300)).toEqual({ top: 181, right: 501 });
});

it('looks beyond furniture and short strokes to a long wall ending beside the label', () => {
  const ink = new Uint8Array(w * h);
  ink.fill(1, 180 * w + 182, 180 * w + 219); // island
  ink.fill(1, 210 * w + 156, 210 * w + 245);
  for (let y = 90; y < 146; y++) ink[y * w + 145] = 1; // open-plan wall end
  expect(probeMask(ink, w, h, floor)(400, 300)).toEqual({ bottom: 421, left: 291 });
});

it('does not bridge a wide opening or connect unrelated, offset strokes', () => {
  const ink = new Uint8Array(w * h);
  for (const [y, from, to] of [[95, 155, 180], [95, 222, 244], [175, 156, 195], [176, 206, 245]]) {
    ink.fill(1, y * w + from, y * w + to);
  }
  expect(probeMask(ink, w, h, floor)(400, 300)).toEqual({});
});

it('does not join a short island edge to a distant parallel run outside the sight line', () => {
  const ink = new Uint8Array(w * h);
  ink.fill(1, 180 * w + 155, 180 * w + 170);
  ink.fill(1, 180 * w + 198, 180 * w + 214);
  ink.fill(1, 210 * w + 150, 210 * w + 251);
  expect(probeMask(ink, w, h, floor)(400, 300)).toEqual({ bottom: 421 });
});

it('recognizes a short bay wall on a full sheet without stopping at the counter or island', () => {
  const width = 1048, height = 699;
  const ink = new Uint8Array(width * height);
  const line = (row: number, start: number, end: number) => ink.fill(1, row * width + start, row * width + end);
  line(8, 8, 1040); // sheet frame
  for (const row of [170, 174]) line(row, 333, 407); // paired bay wall faces
  line(188, 339, 401); // thin counter
  for (const row of [216, 217, 252]) line(row, 350, 390); // island
  line(306, 310, 430);
  const probe = probeMask(ink, width, height, { widthPt: width, heightPt: height });
  expect(probe(370, 201)).toEqual({ top: 174.5, bottom: 306.5 });
  // A narrow room's label can sit very close to a wall or face the opening beside it.
  expect(probe(409, 182).top).toBe(174.5);
});

it('finds short vertical wall faces without crossing a row boundary', () => {
  const ink = new Uint8Array(w * h);
  for (let row = 136; row < 165; row++) {
    for (const col of [2, 80, 82, 316, 318, 399]) ink[row * w + col] = 1;
  }
  const probe = probeMask(ink, w, h, floor);
  expect(probe(80, 300)).toEqual({ right: 161 });
  expect(probe(720, 300)).toEqual({ left: 637 });
});

it('ignores page frames on all sides but keeps a short nearby wall', () => {
  const ink = new Uint8Array(w * h);
  for (const row of [4, 295]) ink.fill(1, row * w + 6, row * w + 394);
  for (let row = 4; row <= 295; row++) {
    for (const col of [6, 393]) ink[row * w + col] = 1;
  }
  ink.fill(1, 5 * w + 165, 5 * w + 236);
  const probe = probeMask(ink, w, h, floor);
  expect(probe(120, 100)).toEqual({});
  expect(probe(680, 500)).toEqual({});
  expect(probe(400, 100)).toEqual({ top: 11 });
});

it('uses the outer thin bay line when it has no second face and a page frame sits beyond it', () => {
  const ink = new Uint8Array(w * h);
  ink.fill(1, 5 * w + 6, 5 * w + 394);
  for (const row of [54, 64]) ink.fill(1, row * w + 186, row * w + 215);
  expect(probeMask(ink, w, h, floor)(400, 150)).toEqual({ top: 109 });
});
