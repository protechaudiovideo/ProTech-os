import { expect, it } from 'vitest';
import { emptyDoc, type Floor } from '@shared/layout/types';
import { combineSheets, sheetMeasure, type SheetMeasure } from '@/pages/layout/editor/homeArea';
import { printedScale } from '@/pages/layout/editor/planScale';

const floor: Floor = { id: 'f', name: 'Main', fileId: 'pdf', pageIndex: 0, widthPt: 1400, heightPt: 950,
  rotation: 0, legend: { x: 0, y: 0, scale: 1, visible: false } };
const first: SheetMeasure = { floor, level: 'first', auxiliary: false, areaPt2: 18 ** 2 * 4600, scale: 18, source: 'outline' };
const second: SheetMeasure = { floor: { ...floor, id: 's', name: 'Second floor', pageIndex: 1 }, level: 'second',
  auxiliary: false, areaPt2: 9 ** 2 * 3401, scale: 9, source: 'estimate' };

it('parses common printed architectural scales in points per foot', () => {
  expect(printedScale(['SCALE: 1/4" = 1\'-0"'])).toBe(18);
  expect(printedScale(['1 / 8″ = 1′–0″'])).toBe(9);
  expect(printedScale(['¼” = 1’'])).toBe(18);
  expect(printedScale(['SCALE 1:48'])).toBe(18);
  expect(printedScale(['3/16 in = 1 ft'])).toBe(13.5);
  expect(printedScale(['1" = 10\''])).toBe(7.2);
});

it('does not infer scales from ordinary dimensions, contradictory text or NTS sheets', () => {
  expect(printedScale(['1:50', 'SCALE: 1:100'])).toBeUndefined();
  expect(printedScale(['SCALE: NTS', '1:50'])).toBeUndefined();
  expect(printedScale(['12\'–4"', '1/4', 'Scale 1', 'A1.1', 'Sheet 1:48 PM'])).toBeUndefined();
});

it('uses each floor’s own scale, adds first and second floors and ignores cover sheets', () => {
  const cover = { ...first, floor: { ...floor, pageIndex: 2, id: 'cover' }, level: 'unknown' as const, auxiliary: true };
  expect(combineSheets([first, second, cover], {}).total).toBe(8001);
  expect(combineSheets([first, { ...second, scale: undefined }], {}).total).toBeUndefined();
  expect(combineSheets([first, { ...second, areaPt2: undefined }], {}).total).toBeUndefined();
  expect(combineSheets([first, { ...second, scale: undefined }], { s: { scale: 9 } }).total).toBe(8001);
});

it('prefers calibrated scales and never multiplies the PDF sheet dimensions', () => {
  const doc = emptyDoc();
  const reading = { labels: [], auxiliary: false, level: 'first' as const, scale: 18 };
  const calibrated = { ...floor, ptsPerFt: 9 };
  expect(sheetMeasure(doc, calibrated, reading).areaPt2).toBeUndefined();
  doc.rooms.push({ id: 'wall', floorId: floor.id, name: 'Footprint', points: [[100, 100], [1000, 100], [1000, 550], [100, 550]] });
  expect(combineSheets([sheetMeasure(doc, calibrated, reading)], {}).total).toBe(5000);
  expect(combineSheets([sheetMeasure(doc, floor, reading)], {}).total).toBe(1250);
});

it('never double-counts a reattached page and requires a choice between revisions', () => {
  const copy = { ...first, floor: { ...floor, id: 'revision' } };
  expect(combineSheets([first, copy, second], {}).total).toBe(8001);
  const revision = { ...copy, floor: { ...copy.floor, fileId: 'different-pdf' } };
  expect(combineSheets([first, revision, second], {}).total).toBeUndefined();
  expect(combineSheets([first, revision, second], { revision: { include: false } }).total).toBe(8001);
});
