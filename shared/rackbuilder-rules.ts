// Rack Builder rules (D-42, plan 5.10): the totals, the three checks and the deterministic auto-arrange. Shared by
// the builder screen (live), the server (saved with each version, printed) and the bot tools, so every place
// gives the same answer. No AI and no randomness: the same input always gives the same rack.

export type RackType = 'wall' | 'floor' | 'swing';
export type Side = 'left' | 'right';

/** One device placed in the rack. `uBottom` is the lowest U it occupies (U1 is the bottom). */
export interface Placement {
  id: string;
  modelId: string;
  name: string;
  uBottom: number;
  /** Half-width devices only. */
  side?: Side;
}

/** The saved rack document (format 1, the same shape older racks were saved in). */
export interface RackDoc {
  version: 1;
  isSample?: boolean;
  rack: { id: string; name: string; heightU: number; depthIn: number; type: RackType };
  devices: Placement[];
}

/** The device facts the rules need (a library row or the snapshot saved with a version). */
export interface DeviceSpec {
  id: string;
  manufacturer: string | null;
  model: string;
  category: string | null;
  ru: number | null;
  width: 'full' | 'half' | null;
  depthIn: number | null;
  weightLb: number | null;
  watts: number | null;
  btuOverride: number | null;
  poeDrawW: number | null;
  poeBudgetW: number | null;
  networkPorts: number | null;
  outletCount: number | null;
}

export interface RackSettings {
  /** Free (or vented) U above every amplifier. */
  ventGapU: number;
  /** "Heavy gear low": devices at or over this weight belong in the lower half. */
  heavyThresholdLb: number;
}
export const DEFAULT_SETTINGS: RackSettings = { ventGapU: 1, heavyThresholdLb: 30 };

// Planning reference only, independent of the chosen U count. Rail spacing is not enclosure depth.
// Snap One drawings, p. 2 of SR-FS-SYSTEM-15U_CS and SR-WMS-10U_12U_16U.
export const RACK_REFERENCE = {
  floor: { series: 'Strong SR-FS', depthIn: 18.25 },
  wall: { series: 'Strong SR-WMS', depthIn: 14 },
} as const;

/** Existing size keys for tool callers, including legacy swing-out racks. */
export const RACK_SIZES = [
  { key: '6-wall', label: '6U wall', heightU: 6, type: 'wall', depthIn: RACK_REFERENCE.wall.depthIn },
  { key: '12-wall', label: '12U wall', heightU: 12, type: 'wall', depthIn: RACK_REFERENCE.wall.depthIn },
  { key: '18-swing', label: '18U swing', heightU: 18, type: 'swing', depthIn: 22 },
  { key: '24-floor', label: '24U floor', heightU: 24, type: 'floor', depthIn: RACK_REFERENCE.floor.depthIn },
  { key: '42-floor', label: '42U floor', heightU: 42, type: 'floor', depthIn: RACK_REFERENCE.floor.depthIn },
] as const satisfies ReadonlyArray<{ key: string; label: string; heightU: number; type: RackType; depthIn: number }>;
export const MAX_HEIGHT_U = 60;
export const MAX_DEPTH_IN = 48;

export const BTU_PER_WATT = 3.412141633;

const text = (d: Pick<DeviceSpec, 'category' | 'model' | 'manufacturer'>) => `${d.category ?? ''} ${d.manufacturer ?? ''} ${d.model}`;
export const isAmp = (d: DeviceSpec) => /amplif|\bamp\b/i.test(d.category ?? '');
/** Blank and vent panels: fillers, and what may sit in the gap above an amp. */
export const isFiller = (d: DeviceSpec) => /\b(blank|vent|filler)/i.test(text(d));
export const isHalf = (d: DeviceSpec) => d.width === 'half';
export const placeableRu = (d: DeviceSpec) => (d.ru != null && Number.isInteger(d.ru) && d.ru >= 1 ? d.ru : null);

/** Auto-arrange groups, bottom to top: 0 power, 1 heavy gear and amps, 2 everything else, 3 control, 4 network and patch (top). */
export function arrangeGroup(d: DeviceSpec, settings: RackSettings = DEFAULT_SETTINGS): 0 | 1 | 2 | 3 | 4 {
  const c = d.category ?? '';
  if (/\b(ups|batter|power|pdu|surge|conditioner)/i.test(c)) return 0;
  if (isAmp(d) || (d.weightLb ?? 0) >= settings.heavyThresholdLb) return 1;
  if (/network|switch|router|patch|firewall|gateway/i.test(c)) return 4;
  if (/control|automation|processor/i.test(c)) return 3;
  return 2;
}

export interface Totals {
  heightU: number;
  ruUsed: number;
  ruFree: number;
  watts: number;
  btu: number;
  weightLb: number;
  poeUsedW: number;
  poeBudgetW: number;
  outlets: number;
  /** Placed devices with that value not set in the library (not counted as zero). */
  unknown: { ru: number; watts: number; weight: number };
  deviceCount: number;
}

/** Rack totals: RU used/free, watts, BTU/h (watts × 3.412 unless the device has its own BTU), weight, PoE, outlets. */
export function rackTotals(doc: RackDoc, specs: Map<string, DeviceSpec>): Totals {
  const t: Totals = {
    heightU: doc.rack.heightU, ruUsed: 0, ruFree: 0, watts: 0, btu: 0, weightLb: 0, poeUsedW: 0, poeBudgetW: 0, outlets: 0,
    unknown: { ru: 0, watts: 0, weight: 0 }, deviceCount: doc.devices.length,
  };
  // Two half-width devices side by side share their U: count the occupied U, not the devices.
  const used = new Set<number>();
  for (const p of doc.devices) {
    const d = specs.get(p.modelId);
    const ru = d ? placeableRu(d) : null;
    if (ru == null) t.unknown.ru++;
    else for (let u = p.uBottom; u < p.uBottom + ru; u++) if (u >= 1 && u <= doc.rack.heightU) used.add(u);
    if (d?.watts == null) t.unknown.watts++; else t.watts += d.watts;
    if (d?.btuOverride != null) t.btu += d.btuOverride; else if (d?.watts != null) t.btu += d.watts * BTU_PER_WATT;
    if (d?.weightLb == null) t.unknown.weight++; else t.weightLb += d.weightLb;
    t.poeUsedW += d?.poeDrawW ?? 0;
    t.poeBudgetW += d?.poeBudgetW ?? 0;
    t.outlets += d?.outletCount ?? 0;
  }
  t.ruUsed = used.size;
  t.ruFree = Math.max(0, doc.rack.heightU - used.size);
  t.btu = Math.round(t.btu);
  t.watts = Math.round(t.watts * 10) / 10;
  t.weightLb = Math.round(t.weightLb * 10) / 10;
  return t;
}

export interface Problem { placementIds: string[]; message: string }
export interface Check { key: 'fits' | 'vent' | 'heavy'; label: string; ok: boolean; problems: Problem[] }

const label = (p: Placement, d?: DeviceSpec) => (d ? `${d.manufacturer ?? ''} ${d.model}`.trim() : p.name);

/** The only three checks (D-42): it fits, a vent above amps, heavy gear low. */
export function rackChecks(doc: RackDoc, specs: Map<string, DeviceSpec>, settings: RackSettings = DEFAULT_SETTINGS): Check[] {
  const { heightU, depthIn } = doc.rack;
  const fits: Problem[] = [];
  const vent: Problem[] = [];
  const heavy: Problem[] = [];
  const occupants = new Map<number, { p: Placement; d: DeviceSpec; side?: Side }[]>();
  for (const p of doc.devices) {
    const d = specs.get(p.modelId);
    const name = label(p, d);
    if (!d) { fits.push({ placementIds: [p.id], message: `${name} is not in the device list` }); continue; }
    const ru = placeableRu(d);
    if (ru == null) { fits.push({ placementIds: [p.id], message: `${name}: set its rack units in the device list` }); continue; }
    if (!Number.isInteger(p.uBottom) || p.uBottom < 1 || p.uBottom + ru - 1 > heightU)
      fits.push({ placementIds: [p.id], message: `${name} is outside the rack (U${p.uBottom}–${p.uBottom + ru - 1} of ${heightU})` });
    if (d.depthIn != null && d.depthIn > depthIn) fits.push({ placementIds: [p.id], message: `${name} is ${d.depthIn}" deep; the rack is ${depthIn}"` });
    if (isHalf(d) && !p.side) fits.push({ placementIds: [p.id], message: `${name} is half-width: choose left or right` });
    for (let u = p.uBottom; u < p.uBottom + ru; u++) {
      const list = occupants.get(u) ?? [];
      list.push({ p, d, side: isHalf(d) ? p.side : undefined });
      occupants.set(u, list);
    }
  }
  const reported = new Set<string>();
  for (const [, list] of [...occupants].sort((a, b) => a[0] - b[0])) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!, b = list[j]!;
      const clash = !a.side || !b.side || a.side === b.side;
      const key = [a.p.id, b.p.id].sort().join('|');
      if (clash && !reported.has(key)) {
        reported.add(key);
        fits.push({ placementIds: [a.p.id, b.p.id], message: `${label(a.p, a.d)} and ${label(b.p, b.d)} overlap` });
      }
    }
  }
  for (const p of doc.devices) {
    const d = specs.get(p.modelId);
    const ru = d ? placeableRu(d) : null;
    if (!d || ru == null) continue;
    const top = p.uBottom + ru - 1;
    if (isAmp(d) && settings.ventGapU > 0) {
      if (top + settings.ventGapU > heightU) vent.push({ placementIds: [p.id], message: `${label(p, d)} has no room for a ${settings.ventGapU}U vent above it` });
      else {
        const blocking = new Set<string>();
        for (let u = top + 1; u <= top + settings.ventGapU; u++)
          for (const o of occupants.get(u) ?? []) if (o.p.id !== p.id && !isFiller(o.d)) blocking.add(o.p.id);
        if (blocking.size) vent.push({ placementIds: [p.id, ...blocking], message: `Leave ${settings.ventGapU}U open (or a vent panel) above ${label(p, d)}` });
      }
    }
    if (d.weightLb != null && d.weightLb >= settings.heavyThresholdLb && top > Math.ceil(heightU / 2))
      heavy.push({ placementIds: [p.id], message: `${label(p, d)} (${d.weightLb} lb) should go in the lower half` });
  }
  return [
    { key: 'fits', label: 'Everything fits', ok: !fits.length, problems: fits },
    { key: 'vent', label: 'Vent above amps', ok: !vent.length, problems: vent },
    { key: 'heavy', label: 'Heavy gear low', ok: !heavy.length, problems: heavy },
  ];
}

/** A U range is free for a device (full width, or one half). */
export function isFree(doc: RackDoc, specs: Map<string, DeviceSpec>, uBottom: number, ru: number, side?: Side, ignoreId?: string): boolean {
  if (uBottom < 1 || uBottom + ru - 1 > doc.rack.heightU) return false;
  for (const p of doc.devices) {
    if (p.id === ignoreId) continue;
    const d = specs.get(p.modelId);
    const pru = d ? placeableRu(d) ?? 1 : 1;
    if (p.uBottom > uBottom + ru - 1 || p.uBottom + pru - 1 < uBottom) continue;
    const pSide = d && isHalf(d) ? p.side : undefined;
    if (!side || !pSide || side === pSide) return false;
  }
  return true;
}

/** First free spot from the bottom for a device, or null when it does not fit. */
export function firstFree(doc: RackDoc, specs: Map<string, DeviceSpec>, d: DeviceSpec): { uBottom: number; side?: Side } | null {
  const ru = placeableRu(d);
  if (ru == null) return null;
  for (let u = 1; u + ru - 1 <= doc.rack.heightU; u++) {
    if (isHalf(d)) {
      for (const side of ['left', 'right'] as const) if (isFree(doc, specs, u, ru, side)) return { uBottom: u, side };
    } else if (isFree(doc, specs, u, ru)) return { uBottom: u };
  }
  return null;
}

export interface ArrangeResult { devices: Placement[]; unplaced: { placement: Placement; reason: string }[] }

/**
 * Auto-arrange (deterministic): power at the bottom; then heavy gear and amps, each amp with the vent gap left open
 * above it; then everything else, then control; network and patch at the top. Ties go by weight (heaviest lower), then
 * name, then id. With `blank` (a 1U blank or vent panel from the device list), empty U are filled with it.
 */
export function autoArrange(doc: RackDoc, specs: Map<string, DeviceSpec>, settings: RackSettings = DEFAULT_SETTINGS,
  opts: { blank?: DeviceSpec; newId?: (n: number) => string } = {}): ArrangeResult {
  const heightU = doc.rack.heightU;
  const unplaced: ArrangeResult['unplaced'] = [];
  const placed: Placement[] = [];
  const fillers: Placement[] = [];
  const items: { p: Placement; d: DeviceSpec; ru: number; group: number }[] = [];
  for (const p of doc.devices) {
    const d = specs.get(p.modelId);
    const ru = d ? placeableRu(d) : null;
    if (!d) { unplaced.push({ placement: p, reason: 'Not in the device list' }); continue; }
    if (ru == null) { unplaced.push({ placement: p, reason: 'Rack units not set' }); continue; }
    if (d.depthIn != null && d.depthIn > doc.rack.depthIn) { unplaced.push({ placement: p, reason: 'Too deep for this rack' }); continue; }
    if (isFiller(d)) { if (!opts.blank) fillers.push(p); continue; }
    items.push({ p, d, ru, group: arrangeGroup(d, settings) });
  }
  items.sort((a, b) => a.group - b.group || (b.d.weightLb ?? 0) - (a.d.weightLb ?? 0) ||
    a.p.name.localeCompare(b.p.name) || a.p.id.localeCompare(b.p.id));
  const ventGaps: number[] = [];
  // Network and patch go top-down first so they sit at the top; the rest stacks bottom-up beneath them.
  let top = heightU;
  const pending: typeof items = [];
  for (const it of items) {
    if (it.group !== 4) { pending.push(it); continue; }
    if (isHalf(it.d)) {
      const partner = placed.find(p => p.side === 'left' && specs.get(p.modelId)?.width === 'half' && p.uBottom === top + 1 &&
        !placed.some(q => q.side === 'right' && q.uBottom === p.uBottom) && placeableRu(specs.get(p.modelId)!) === it.ru);
      if (partner) { placed.push({ ...it.p, uBottom: partner.uBottom, side: 'right' }); continue; }
    }
    if (top - it.ru + 1 < 1) { unplaced.push({ placement: it.p, reason: 'No room left in the rack' }); continue; }
    placed.push({ ...it.p, uBottom: top - it.ru + 1, side: isHalf(it.d) ? 'left' : undefined });
    top -= it.ru;
  }
  let cursor = 1;
  for (const it of pending) {
    if (isHalf(it.d)) {
      const partner = placed.find(p => p.side === 'left' && specs.get(p.modelId)?.width === 'half' && p.uBottom + it.ru === cursor &&
        !placed.some(q => q.side === 'right' && q.uBottom === p.uBottom) && placeableRu(specs.get(p.modelId)!) === it.ru &&
        arrangeGroup(specs.get(p.modelId)!, settings) === it.group);
      if (partner) { placed.push({ ...it.p, uBottom: partner.uBottom, side: 'right' }); continue; }
    }
    if (cursor + it.ru - 1 > top) { unplaced.push({ placement: it.p, reason: 'No room left in the rack' }); continue; }
    placed.push({ ...it.p, uBottom: cursor, side: isHalf(it.d) ? 'left' : undefined });
    cursor += it.ru;
    if (isAmp(it.d) && settings.ventGapU > 0) {
      for (let g = 0; g < settings.ventGapU && cursor <= top; g++) ventGaps.push(cursor++);
    }
  }
  for (const p of placed) if (p.side === undefined) delete p.side;
  // Fill: a chosen blank panel in every empty U; otherwise the rack's own blank/vent panels go above the amps first.
  const result: RackDoc = { ...doc, devices: placed };
  const fillSpecs = new Map(specs);
  if (opts.blank && placeableRu(opts.blank) === 1) {
    fillSpecs.set(opts.blank.id, opts.blank);
    let n = 0;
    for (let u = 1; u <= heightU; u++) {
      if (!isFree(result, fillSpecs, u, 1)) continue;
      result.devices.push({ id: opts.newId?.(n) ?? `blank-${u}`, modelId: opts.blank.id, name: `${opts.blank.manufacturer ?? ''} ${opts.blank.model}`.trim(), uBottom: u });
      n++;
    }
  } else {
    const slots = [...ventGaps];
    for (let u = 1; u <= heightU; u++) if (!slots.includes(u)) slots.push(u);
    for (const f of fillers.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))) {
      const ru = placeableRu(specs.get(f.modelId)!)!;
      const at = slots.find(u => isFree(result, specs, u, ru));
      if (at === undefined) { unplaced.push({ placement: f, reason: 'No room left in the rack' }); continue; }
      const { side: _side, ...rest } = f;
      result.devices.push({ ...rest, uBottom: at });
    }
  }
  result.devices.sort((a, b) => a.uBottom - b.uBottom || (a.side ?? '').localeCompare(b.side ?? '') || a.id.localeCompare(b.id));
  return { devices: result.devices, unplaced };
}
