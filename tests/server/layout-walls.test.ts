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
