import { getModel } from './library';
import type { Category, DeviceModel, PlacedDevice, PlacementResult, RackDoc } from './types';

/** Pure placement rules. No React; safe to reuse server-side or by automated planners. */

export function deviceRange(d: PlacedDevice) {
  const ru = getModel(d.modelId)?.ru ?? 1;
  return { lo: d.uBottom, hi: d.uBottom + ru - 1 };
}

export function uLabel(lo: number, hi: number) {
  return hi > lo ? `U${lo}–U${hi}` : `U${lo}`;
}

export function validatePlacement(
  doc: RackDoc,
  model: DeviceModel,
  uBottom: number,
  ignoreIds: string[] = [],
): PlacementResult {
  const H = doc.rack.heightU;
  const hi = uBottom + model.ru - 1;
  if (!Number.isInteger(uBottom)) return { ok: false, reason: 'Position must be a whole U' };
  if (uBottom < 1) return { ok: false, reason: `Extends ${1 - uBottom}U below U1` };
  if (hi > H) return { ok: false, reason: `Extends ${hi - H}U above U${H}` };
  for (const d of doc.devices) {
    if (ignoreIds.includes(d.id)) continue;
    const r = deviceRange(d);
    if (uBottom <= r.hi && hi >= r.lo) return { ok: false, reason: `Overlaps ${d.name} (${uLabel(r.lo, r.hi)})` };
  }
  if (model.depthIn == null) return { ok: true, warning: 'Depth unknown: confirm fit on site' };
  if (model.depthIn > doc.rack.depthIn)
    return { ok: false, reason: `Too deep: ${model.depthIn}" exceeds ${doc.rack.depthIn}" usable depth` };
  const clearance = doc.rack.depthIn - model.depthIn;
  if (model.face === 'device' && clearance < 2)
    return { ok: true, warning: `Tight: ${clearance.toFixed(1)}" rear clearance for cabling` };
  return { ok: true };
}

export function depthWarning(doc: RackDoc, d: PlacedDevice): string | undefined {
  const model = getModel(d.modelId);
  if (!model) return 'Unknown model';
  if (model.source === 'missing') return 'Not found in the ProTech library';
  if (model.source === 'sample') return 'Legacy sample item: not validated';
  if (model.depthIn == null) return 'Depth unknown';
  if (model.depthIn > doc.rack.depthIn) return `Too deep: ${model.depthIn}" exceeds ${doc.rack.depthIn}"`;
  const c = doc.rack.depthIn - model.depthIn;
  if (model.face === 'device' && c < 2) return `Tight: ${c.toFixed(1)}" rear clearance`;
  return undefined;
}

export function rackUsage(doc: RackDoc) {
  let used = 0;
  let watts = 0;
  let unknownWatts = 0;
  const byCat: Record<Category, number> = { networking: 0, amplification: 0, control: 0, power: 0, accessories: 0 };
  for (const d of doc.devices) {
    const mdl = getModel(d.modelId);
    if (!mdl) continue;
    used += mdl.ru;
    if (mdl.watts == null) unknownWatts++;
    else watts += mdl.watts;
    byCat[mdl.category] += mdl.ru;
  }
  return { used, free: doc.rack.heightU - used, total: doc.rack.heightU, watts, unknownWatts, byCat };
}

/** Nearest valid bottom-U to `near` (prefers below on ties). Returns null if the rack is full for this model. */
export function findNearestFit(doc: RackDoc, model: DeviceModel, near: number, ignoreIds: string[] = []): number | null {
  const cands: number[] = [];
  for (let u = 1; u <= doc.rack.heightU - model.ru + 1; u++) cands.push(u);
  cands.sort((a, b) => Math.abs(a - near) - Math.abs(b - near) || a - b);
  for (const u of cands) if (validatePlacement(doc, model, u, ignoreIds).ok) return u;
  return null;
}

/** Convert a pointer/overlay top offset (px from rack top) to a snapped bottom-U. */
export function snapTopOffsetToU(offsetPx: number, uPx: number, heightU: number, ru: number) {
  const rowFromTop = Math.round(offsetPx / uPx);
  const topU = heightU - rowFromTop;
  return topU - ru + 1;
}
