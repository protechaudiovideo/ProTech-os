import { expect, it } from 'vitest';
import { assessMediaBox, emptyMediaBox, mediaBoxDocSchema } from '../../shared/media-box';
import { mediaBoxCatalog } from '../../shared/media-box-catalog';

it('prefers project, then matching stock, then labeled enclosure templates without guessing internal space', () => {
  const row = { id: 'stock', name: 'Recessed box', partNumber: 'sm-rbx-pro-20-blk' };
  const { boxes } = mediaBoxCatalog([
    row, { ...row, projectItemId: 'sold', location: 'Living room' },
    { id: 'other', name: 'VEVOR SPT513609' }, { id: 'alt', name: 'On-Q', model: 'ENP1705NAV1' },
    { id: 'manual', name: 'Custom in-wall enclosure' },
  ]);
  expect(boxes[0]).toMatchObject({ id: 'sold', catalogId: 'stock', projectItemId: 'sold', location: 'Living room' });
  expect(boxes[1]).toMatchObject({ id: 'stock', width: 14.25, height: 20, depth: 3.9 });
  expect(boxes[2].name).toContain('14″ · template');
  expect(boxes[3]).toMatchObject({ id: 'other', model: 'SPT513609' });
  expect(boxes[4]).toMatchObject({ id: 'alt', model: 'ENP1705NAV1' });
  expect(boxes.filter(b => b.model === 'SM-RBX-PRO-20-BLK')).toHaveLength(2);
  for (const spec of boxes) {
    const doc = mediaBoxDocSchema.parse(emptyMediaBox(spec));
    expect(assessMediaBox(doc).status).toBe('unknown');
  }
});

it('handles exact parts, physical units and unknown model data without confusing a TV with its interface', () => {
  const { parts } = mediaBoxCatalog([
    { id: 'balun', name: 'Extender', model: 'B-540-EXT-70-SLIM' },
    { id: 'triad', name: 'SA1', partNumber: 'TS-SA1-200' },
    { id: 'matched', name: 'Mini amp', manufacturerSpecs: {status: 'ready', fields: {Width: '101.6 mm', Height: '2.54 cm', Depth: '5 in'}} },
    { id: 'unknown', name: 'Frame TV', manufacturerSpecs: {status: 'pending', fields: { Width: '50 in' } } },
    { id: 'other', name: 'TS-SA1-200 accessory', partNumber: 'DIFFERENT-PART' },
  ]);
  expect(parts[0]).toMatchObject({ kind: 'adapter', width: 4.28, height: 2.53, depth: 0.61 });
  expect(parts[1]).toMatchObject({ model: 'TS-SA1-200', width: 8.5, height: 10.25, depth: 3 });
  expect(parts[2]).toMatchObject({ width: 4, height: 5, depth: 1 });
  for (const item of [parts[3], parts[4], parts.find(p => p.id === 'frame')!]) expect(item.width).toBeUndefined();
  for (const item of parts) {
    mediaBoxDocSchema.parse({ ...emptyMediaBox(), items: [{ ...item, x: 0, y: 0, z: 0, rotation: 0 }] });
  }
});

it('recognizes a manufacturer model alongside a supplier code and defers contradictory matches', () => {
  const { boxes, parts } = mediaBoxCatalog([
    { id: 'one', name: 'Enclosure', partNumber: 'supplier1', model: 'SM-RBX-PRO-14-BLK' },
    { id: 'two', name: 'Amp', partNumber: 'supplier2', model: 'TS-SA1-200' },
    { id: 'three', name: 'Unclear model', partNumber: 'TS-SA1-200', model: 'B-540-EXT-70-SLIM', width: 12 },
  ]);
  expect(boxes.find(b => b.id === 'one')).toMatchObject({ model: 'SM-RBX-PRO-14-BLK', height: 13.3 });
  expect(parts[0].ports?.find(p => p.signal === 'power')?.required).toBe(true);
  expect(parts[1].width).toBeUndefined();
  expect(parts[1].notes).toContain('Conflicting');
});
