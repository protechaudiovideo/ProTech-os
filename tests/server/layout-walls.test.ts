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
