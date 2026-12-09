import { getModel, isPlaceable } from './library';
import { findNearestFit, validatePlacement } from './placement';
import type { RackDoc, RackType } from './types';

/** Pure document actions. Each returns a new doc or a failure reason — never mutates. */

export type ActionResult = { ok: true; doc: RackDoc; ids: string[] } | { ok: false; reason: string };

export const newId = () => Math.random().toString(36).slice(2, 10);

const strip = (doc: RackDoc): RackDoc => ({ ...doc, isSample: doc.isSample });

export function addDevice(doc: RackDoc, modelId: string, uBottom: number, name?: string): ActionResult {
  const model = getModel(modelId);
  if (!model) return { ok: false, reason: 'Unknown model' };
  if (model.source === 'sample') return { ok: false, reason: `${model.name} is a legacy sample item. New placements must come from the ProTech library.` };
  if (model.source === 'missing') return { ok: false, reason: 'This item is not in the ProTech library.' };
  if (!isPlaceable(model)) return { ok: false, reason: `${model.manufacturer} ${model.name} has unknown RU. An admin must set it before placement.` };
  const v = validatePlacement(doc, model, uBottom);
  if (!v.ok) return { ok: false, reason: v.reason ?? 'Invalid position' };
  const id = newId();
  return {
    ok: true,
    ids: [id],
    doc: strip({ ...doc, devices: [...doc.devices, { id, modelId, name: name ?? model.name, uBottom }] }),
  };
}

export function moveDevice(doc: RackDoc, id: string, uBottom: number): ActionResult {
  const d = doc.devices.find((x) => x.id === id);
  const model = d && getModel(d.modelId);
  if (!d || !model) return { ok: false, reason: 'Device not found' };
  if (d.uBottom === uBottom) return { ok: true, doc, ids: [id] };
  const v = validatePlacement(doc, model, uBottom, [id]);
  if (!v.ok) return { ok: false, reason: v.reason ?? 'Invalid position' };
  return { ok: true, ids: [id], doc: { ...doc, devices: doc.devices.map((x) => (x.id === id ? { ...x, uBottom } : x)) } };
}

export function removeDevices(doc: RackDoc, ids: string[]): ActionResult {
  if (!ids.length) return { ok: false, reason: 'Nothing selected' };
  return { ok: true, ids: [], doc: { ...doc, devices: doc.devices.filter((x) => !ids.includes(x.id)) } };
}

export function duplicateDevices(doc: RackDoc, ids: string[]): ActionResult {
  let cur = doc;
  const created: string[] = [];
  for (const id of ids) {
    const d = doc.devices.find((x) => x.id === id);
    const model = d && getModel(d.modelId);
    if (!d || !model) continue;
    const u = findNearestFit(cur, model, d.uBottom);
    if (u == null) return { ok: false, reason: `No free ${model.ru}U space for a copy of ${d.name}` };
    const r = addDevice(cur, d.modelId, u, `${d.name} (copy)`);
    if (!r.ok) return r;
    cur = r.doc;
    created.push(...r.ids);
  }
  if (!created.length) return { ok: false, reason: 'Nothing to duplicate' };
  return { ok: true, doc: cur, ids: created };
}

export function renameDevice(doc: RackDoc, id: string, name: string): ActionResult {
  const n = name.trim();
  if (!n) return { ok: false, reason: 'Name cannot be empty' };
  return { ok: true, ids: [id], doc: { ...doc, devices: doc.devices.map((x) => (x.id === id ? { ...x, name: n.slice(0, 80) } : x)) } };
}

export function renameRack(doc: RackDoc, name: string): ActionResult {
  const n = name.trim();
  if (!n) return { ok: false, reason: 'Rack name cannot be empty' };
  return { ok: true, ids: [], doc: { ...doc, rack: { ...doc.rack, name: n.slice(0, 80) } } };
}

export interface NewRackInput {
  name: string;
  heightU: number;
  type: RackType;
  depthIn: number;
}

export function validateRackInput(i: NewRackInput): Partial<Record<keyof NewRackInput, string>> {
  const e: Partial<Record<keyof NewRackInput, string>> = {};
  if (!i.name.trim()) e.name = 'Required';
  if (!Number.isInteger(i.heightU) || i.heightU < 4 || i.heightU > 48) e.heightU = 'Whole number, 4–48U';
  if (!Number.isFinite(i.depthIn) || i.depthIn < 4 || i.depthIn > 48) e.depthIn = '4–48 inches';
  return e;
}

export function createRack(i: NewRackInput): RackDoc {
  return {
    version: 1,
    rack: { id: newId(), name: i.name.trim(), heightU: i.heightU, type: i.type, depthIn: i.depthIn },
    devices: [],
  };
}
