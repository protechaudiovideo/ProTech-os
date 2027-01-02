import { expect, it } from 'vitest';
import { deviceBounds, deviceDimensions, deviceUnit } from '@shared/layout/geometry';
import { planDocSchema } from '@shared/layout/doc';
import { emptyDoc, type Device } from '@shared/layout/types';
import { resizeDevice } from '@/pages/layout/editor/DeviceFrame';
import { ed, getState } from '@/pages/layout/editor/store';

const tv: Device = { id: 'a', type: 'tv', floorId: 'main', x: 250, y: 150, size: 1, rot: 90 };

it('stretches in the rotated frame, preserving the fixed edge, limits and aspect ratio', () => {
  const doc = emptyDoc();
  const u = deviceUnit(doc, 800, tv);
  const [w, h] = deviceDimensions(tv, u);
  const next = resizeDevice(tv, u, 's', -h, 0, false);
  expect(next).toMatchObject({ x: tv.x - h / 2, y: tv.y, stretchY: 2, stretchX: 1 });
  const { halfWidth, halfHeight } = deviceBounds(doc, 800, { ...tv, ...next });
  expect(halfWidth).toBeCloseTo(h);
  expect(halfHeight).toBeCloseTo(w / 2);
  expect(next.x + halfWidth).toBeCloseTo(tv.x + h / 2);
  const locked = resizeDevice({ ...tv, ...next }, u, 'e', 0, w * 100, true);
  expect(locked).toMatchObject({ stretchX: 5, stretchY: 10 });
  const small = resizeDevice(tv, u, 'nw', -h * 100, w * 100, false);
  expect(small).toMatchObject({ stretchX: 0.1, stretchY: 0.1 });
});

it('copies configured markers in bounds without assigning the same equipment, box, photos, status or codes', () => {
  const doc = emptyDoc();
  const fileId = '00000000-0000-4000-a000-000000000001';
  doc.floors.push({ id: 'main', name: 'Main', fileId, pageIndex: 0, widthPt: 800, heightPt: 600, rotation: 0,
    legend: { x: 0, y: 0, scale: 1, visible: false } });
  doc.devices.push({ ...tv, x: 790, y: 590, type: 'media_box', mediaBoxId: fileId, mediaBoxVersion: 2, stretchY: 2,
    equipment: [{ itemId: 'a', unit: 1, revision: 'a'.repeat(32), role: 'primary' }],
    wireLabel: 'LR-MB', status: 'done', photoIds: [fileId] });
  const view = { id: 'p', name: 'Test', version: 1, doc, files: [], job: { id: 'job' } };
  ed.load(view, false);
  expect(getState().jobId).toBe('job');
  ed.setSel({ devices: ['a'] });
  ed.duplicateSelection();
  const copy = getState().doc!.devices[1];
  expect(copy).toMatchObject({ stretchY: 2, rot: 90, type: 'media_box' });
  expect(copy.id).not.toBe('a');
  expect(getState().sel.devices).toEqual([copy.id]);
  for (const key of ['equipment', 'photoIds', 'wireLabel', 'status', 'mediaBoxId', 'mediaBoxVersion']) expect(copy).not.toHaveProperty(key);
  const { halfWidth, halfHeight } = deviceBounds(doc, 800, copy);
  expect(copy.x + halfWidth).toBeLessThanOrEqual(800);
  expect(copy.y + halfHeight).toBeLessThanOrEqual(600);
  ed.undo();
  expect(getState().doc!.devices).toEqual(doc.devices);
  ed.redo();
  const saved = planDocSchema.parse(getState().doc);
  ed.load({ ...view, doc: saved }, true);
  ed.setSel({ devices: ['a'] });
  ed.duplicateSelection();
  expect(getState().doc!.devices).toEqual([doc.devices[0], copy]);
  ed.reset();
});

it('places and duplicates a three-gang preset without sharing later changes', () => {
  const doc = emptyDoc();
  doc.floors.push({ id: 'main', name: 'Main', fileId: '00000000-0000-4000-a000-000000000002', pageIndex: 0,
    widthPt: 800, heightPt: 600, rotation: 0, legend: { x: 0, y: 0, scale: 1, visible: false } });
  ed.load({ id: 'p', name: 'Test', version: 1, doc, files: [] }, false);
  const plate: NonNullable<Device['plate']> = { gangs: [
    { id: 'a', kind: 'gfci', face: 'decora', color: 'white' },
    { id: 'b', kind: 'lutron_dimmer', face: 'decora', model: 'Test dimmer' },
    { id: 'c', kind: 'blank', face: 'decora' },
  ] };
  ed.setTool({ kind: 'place', type: 'outlet', plate });
  const id = ed.addDevice('outlet', 100, 200);
  ed.setSel({ devices: [id] });
  ed.duplicateSelection();
  const [copy] = getState().sel.devices;
  ed.updateDevices([copy], d => { d.plate!.gangs[1].model = 'Other dimmer'; });
  const saved = planDocSchema.parse(getState().doc);
  expect(saved.devices[0].plate).toEqual(plate);
  expect(saved.devices[1].plate!.gangs[1].model).toBe('Other dimmer');
  ed.undo();
  expect(getState().doc!.devices[1].plate).toEqual(plate);
  ed.reset();
});
