// Shared by the builder, version checks, printed plans and automated jobs.
import {
  arrangeRack, finishFront, isCover, compactShelfDevice, isAmp, isFiller, isHalf, isRearPower, isShelf, placementSettings, placementSpec, placeableRu, shelfCapacity, receiver, supportsDisplay, isFaceplate, requiredSpareU,
  isSonosAmp, isSonosAmpMulti, isSonosAmpMultiMount, sonosAmpMountCapacity,
} from './rack-placement';
export {
  BUILTIN_ACCESSORIES, PROTECH_SETTINGS, RACK_GROUPS, isAmp, isFiller, isHalf, isRearPower, isShelf, placeableRu, placementSettings,
} from './rack-placement';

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
  /** Older saved racks omit face and remain visible on the front. */
  face?: 'front' | 'rear';
  sourceKey?: string;
  spareVent?: true;
  /** The supporting shelf's placement id. Group members move as one unit. */
  shelfId?: string;
  groupId?: string;
}

/** The saved rack document (format 1, the same shape older racks were saved in). */
export interface RackDoc {
  version: 1;
  isSample?: boolean;
  rack: {
    id: string; name: string; heightU: number; depthIn: number; type: RackType; location?: string; primary?: boolean;
    /** Override the company display preference on this rack only. */
    wattBoxDisplay?: boolean;
  };
  devices: Placement[];
}

/** The device facts the rules need (a library row or the snapshot saved with a version). */
export interface DeviceSpec {
  portEvidence?:import('./signal-types').PortEvidence;
  id: string;
  manufacturer: string | null;
  model: string;
  category: string | null;
  ru: number | null;
  width: 'full' | 'half' | null;
  depthIn: number | null;
  weightLb: number | null;
  watts: number | null;
  power?: import('./power-data/types').PowerInfo;
  btuOverride: number | null;
  poeDrawW: number | null;
  poeBudgetW: number | null;
  networkPorts: number | null;
  outletCount: number | null;
  powerCapacityW?: number | null;
}

/** Empty leaves the cable label as Cat6 without a jacket color. */
export const CAT6_COLORS = ['', 'Black', 'Blue', 'Brown', 'Gray', 'Green', 'Orange', 'Pink', 'Purple', 'Red', 'White', 'Yellow'] as const;
type Cat6Color = typeof CAT6_COLORS[number];

export interface RackSettings {
  /** Free (or vented) U above every amplifier. */
  ventGapU: number;
  /** "Heavy gear low": devices at or over this weight belong in the lower half. */
  heavyThresholdLb: number;
  spacingU?: number;
  reservePercent?: number;
  reserveMinU?: number;
  receiverShelfU?: number;
  brandPanel?: boolean;
  wattBoxDisplay?: boolean;
  groupOrder?: string[];
  cameraCat6Color?: Cat6Color;
  accessPointCat6Color?: Cat6Color;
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
  { key: '15-floor', label: '15U floor', heightU: 15, type: 'floor', depthIn: RACK_REFERENCE.floor.depthIn },
  { key: '18-wall', label: '18U wall', heightU: 18, type: 'wall', depthIn: RACK_REFERENCE.wall.depthIn },
  { key: '18-swing', label: '18U swing', heightU: 18, type: 'swing', depthIn: 22 },
  { key: '21-floor', label: '21U floor', heightU: 21, type: 'floor', depthIn: RACK_REFERENCE.floor.depthIn },
  { key: '24-floor', label: '24U floor', heightU: 24, type: 'floor', depthIn: RACK_REFERENCE.floor.depthIn },
  { key: '27-floor', label: '27U floor', heightU: 27, type: 'floor', depthIn: RACK_REFERENCE.floor.depthIn },
  { key: '35-floor', label: '35U floor', heightU: 35, type: 'floor', depthIn: RACK_REFERENCE.floor.depthIn },
  { key: '42-floor', label: '42U floor', heightU: 42, type: 'floor', depthIn: RACK_REFERENCE.floor.depthIn },
] as const satisfies ReadonlyArray<{ key: string; label: string; heightU: number; type: RackType; depthIn: number }>;
export const MAX_HEIGHT_U = 60;
export const MAX_DEPTH_IN = 48;

export const BTU_PER_WATT = 3.412141633;

export interface Totals {
  heightU: number;
  ruUsed: number;
  ruFree: number;
  /** Space usable for expansion excludes open cooling gaps. Unknown device heights need review. */
  expansion: { requiredU: number; availableU: number | null; ok: boolean };
  watts: number;
  /** Number of base-only or test-load figures in this planning total. */
  estimatedWattsCount?: number;
  btu: number;
  weightLb: number;
  poeUsedW: number;
  poeBudgetW: number;
  outlets: number;
  /** Placed devices with that value not set in the library (not counted as zero). */
  unknown: { ru: number; watts: number; weight: number };
  deviceCount: number;
}

export function rackExpansion(heightU: number, occupiedU: number | null, settings: RackSettings): Totals['expansion'] {
  const requiredU = requiredSpareU(heightU, settings);
  const availableU = occupiedU == null ? null : Math.max(0, heightU - occupiedU);
  return { requiredU, availableU, ok: availableU !== null && availableU >= requiredU };
}

/** Rack totals: RU used/free, watts, BTU/h (watts × 3.412 unless the device has its own BTU), weight, PoE, outlets. */
export function rackTotals(doc: RackDoc, specs: Map<string, DeviceSpec>, wiring?: import('./rack-wiring').WiringPlan,
  settings: RackSettings = DEFAULT_SETTINGS): Totals {
  const t: Omit<Totals, 'expansion'> = {
    heightU: doc.rack.heightU, ruUsed: 0, ruFree: 0, watts: 0, btu: 0, weightLb: 0, poeUsedW: 0, poeBudgetW: 0, outlets: 0,
    unknown: { ru: 0, watts: 0, weight: 0 }, deviceCount: doc.devices.length,
  };
  // Two half-width devices side by side share their U: count the occupied U, not the devices.
  const used = new Set<number>();
  const cooling = new Set<number>();
  for (const p of doc.devices) {
    const d = placementSpec(specs, p.modelId);
    const ru = d ? placeableRu(d) : null;
    if (ru == null) t.unknown.ru++;
    else if (!isCover(p) && !(p.spareVent && d && !p.groupId && !p.shelfId && p.face !== 'rear' &&
      /^SR-VENT-[12]U$/i.test(d.model))) for (let u = p.uBottom; u < p.uBottom + ru; u++) if (u >= 1 && u <= doc.rack.heightU) used.add(u);
    if (d && ru && (isAmp(d) || receiver(d))) {
      for (let gap = 0; gap < settings.ventGapU; gap++) {
        const u = p.uBottom + ru + gap;
        if (u >= 1 && u <= doc.rack.heightU) cooling.add(u);
      }
    }
    if (d?.watts == null) {
      if (d?.power?.basis !== 'poe') t.unknown.watts++;
    } else {
      t.watts += d.watts;
      if (d.power?.basis === 'base' || d.power?.basis === 'typical')
        t.estimatedWattsCount = (t.estimatedWattsCount ?? 0) + 1;
    }
    if (d?.btuOverride != null) t.btu += d.btuOverride; else if (d?.watts != null) t.btu += d.watts * BTU_PER_WATT;
    if (d?.weightLb == null) t.unknown.weight++; else t.weightLb += d.weightLb;
    t.poeUsedW += d?.poeDrawW ?? (d?.power?.basis === 'poe' ? d.power.watts ?? 0 : 0);
    t.poeBudgetW += d?.poeBudgetW ?? 0;
    t.outlets += d?.outletCount ?? 0;
  }
  const network = wiring?.panels.filter(p => p.kind === 'network');
  if (network?.length) {
    // Count planned external PoE loads, including cameras powered by a recorder.
    t.poeUsedW = Math.max(t.poeUsedW, network.reduce((n, p) => n + p.usedW, 0));
    t.poeBudgetW = Math.max(t.poeBudgetW, network.reduce((n, p) => n + (p.budgetW ?? 0), 0));
  }
  t.ruUsed = used.size;
  t.ruFree = Math.max(0, doc.rack.heightU - used.size);
  for (const u of cooling) used.add(u);
  t.btu = Math.round(t.btu);
  t.watts = Math.round(t.watts * 10) / 10;
  t.weightLb = Math.round(t.weightLb * 10) / 10;
  return { ...t, expansion: rackExpansion(t.heightU, t.unknown.ru ? null : used.size, settings) };
}

export interface Problem { placementIds: string[]; message: string }

export function expansionIssue({ availableU, requiredU, ok }: Totals['expansion']) {
  if (ok) return null;
  if (availableU === null) return 'Check device heights to verify expansion space.';
  return `Keep at least ${requiredU}U free for expansion. Only ${availableU}U available after cooling.`;
}

export interface Check { key: 'fits' | 'vent' | 'heavy'; label: string; ok: boolean; problems: Problem[] }

const label = (p: Placement, d?: DeviceSpec) => (d ? `${d.manufacturer ?? ''} ${d.model}`.trim() : p.name);

/** The only three checks (D-42): it fits, a vent above amps, heavy gear low. */
export function rackChecks(doc: RackDoc, specs: Map<string, DeviceSpec>, settings: RackSettings = DEFAULT_SETTINGS): Check[] {
  const { heightU, depthIn } = doc.rack;
  const fits: Problem[] = [];
  const vent: Problem[] = [];
  const heavy: Problem[] = [];
  const byId = new Map(doc.devices.map(p => [p.id, p]));
  const occupants = new Map<number, { p: Placement; d: DeviceSpec; side?: Side }[]>();
  for (const p of doc.devices) {
    const d = placementSpec(specs, p.modelId);
    const name = label(p, d);
    if (!d) { fits.push({ placementIds: [p.id], message: `${name} is not in the device list` }); continue; }
    const ru = placeableRu(d);
    if (ru == null) { fits.push({ placementIds: [p.id], message: `${name}: set its rack units in the device list` }); continue; }
    if (!Number.isInteger(p.uBottom) || p.uBottom < 1 || p.uBottom + ru - 1 > heightU)
      fits.push({ placementIds: [p.id], message: `${name} is outside the rack (U${p.uBottom}–${p.uBottom + ru - 1} of ${heightU})` });
    if (d.depthIn != null && d.depthIn > depthIn) fits.push({ placementIds: [p.id], message: `${name} is ${d.depthIn}" deep; the rack is ${depthIn}"` });
    if (isRearPower(d) && p.face !== 'rear') {
      fits.push({ placementIds: [p.id], message: `${name} belongs on the rear. Use Auto-arrange to add the vents.` });
    }
    if (p.shelfId) {
      const shelf = byId.get(p.shelfId);
      const support = shelf && placementSpec(specs, shelf.modelId);
      const upperRow = shelf && support?.ru === 2 && compactShelfDevice(d) && p.uBottom === shelf.uBottom + 1;
      if (!shelf || !support || !isShelf(support) || isShelf(d) || (shelf.uBottom !== p.uBottom && !upperRow) || p.face === 'rear' || shelf.face === 'rear') {
        fits.push({ placementIds: [p.id], message: `${name} needs its shelf at the same front position` });
      }
    }
    if (isShelf(d)) {
      const load = doc.devices.filter(item => item.shelfId === p.id);
      const capacity = sonosAmpMountCapacity(d);
      const multi = isSonosAmpMultiMount(d);
      if ((capacity || multi) && (load.length > (multi ? 1 : capacity) || load.some(item => {
        const device = placementSpec(specs, item.modelId);
        return !device || !(multi ? isSonosAmpMulti(device) : isSonosAmp(device)) ||
          (capacity === 1 && isHalf(device) && item.side !== 'right');
      }))) {
        fits.push({ placementIds: [p.id, ...load.map(item => item.id)], message: name + ' does not fit this equipment' });
      }
      const lb = load.reduce((n, item) => n + (placementSpec(specs, item.modelId)?.weightLb ?? 0), 0);
      const tooDeep = load.filter(item => d.depthIn != null && (placementSpec(specs, item.modelId)?.depthIn ?? 0) > d.depthIn);
      if (tooDeep.length) {
        fits.push({ placementIds: [p.id, ...tooDeep.map(item => item.id)], message: `${name} is too shallow for its equipment` });
      }
      const limit = shelfCapacity(d);
      if (limit !== null && lb > limit) {
        fits.push({ placementIds: [p.id, ...load.map(item => item.id)], message: `${name} supports ${limit} lb, with ${lb} lb on it` });
      }
    }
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
      if ((a.p.shelfId === b.p.id && isShelf(b.d)) || (b.p.shelfId === a.p.id && isShelf(a.d))) continue;
      if ((a.p.face ?? 'front') !== (b.p.face ?? 'front')) {
        const front = a.p.face === 'rear' ? b : a;
        // A vent can cover rear hardware. For deeper devices require known,
        // compatible chassis depths instead of assuming both sides fit.
        if (isFiller(front.d) && !front.d.depthIn) continue;
        if (a.d.depthIn && b.d.depthIn && a.d.depthIn + b.d.depthIn <= depthIn) continue;
      }
      const clash = !a.side || !b.side || a.side === b.side;
      const key = [a.p.id, b.p.id].sort().join('|');
      if (clash && !reported.has(key)) {
        reported.add(key);
        fits.push({ placementIds: [a.p.id, b.p.id], message: `${label(a.p, a.d)} and ${label(b.p, b.d)} overlap` });
      }
    }
  }
  for (const p of doc.devices) {
    const d = placementSpec(specs, p.modelId);
    const ru = d ? placeableRu(d) : null;
    if (!d || ru == null) continue;
    const top = p.uBottom + ru - 1;
    if (isRearPower(d) && p.face === 'rear') {
      const bottom = p.uBottom - 1;
      for (let u = bottom; u <= top + 1; u += 2) {
        const panelRu = Math.min(2, top + 2 - u);
        if (!occupants.get(u)?.some(o => o.p.face !== 'rear' && o.p.uBottom === u && o.d.ru === panelRu && /vent/i.test(o.d.model))) {
          fits.push({ placementIds: [p.id], message: `Center ${label(p, d)} behind front vents from U${bottom} through U${top + 1}` });
          break;
        }
      }
      if ((doc.rack.wattBoxDisplay ?? settings.wattBoxDisplay ?? true) && supportsDisplay(d) &&
        !occupants.get(top + 2)?.some(o => o.p.face !== 'rear' && isFaceplate(o.d))) {
        vent.push({ placementIds: [p.id], message: `Add a compatible front display above the vents at U${top + 2}` });
      }
    }
    if ((isAmp(d) || receiver(d)) && settings.ventGapU > 0) {
      if (top + settings.ventGapU > heightU) vent.push({ placementIds: [p.id], message: `${label(p, d)} has no room for a ${settings.ventGapU}U vent above it` });
      else {
        const blocking = new Set<string>();
        for (let u = top + 1; u <= top + settings.ventGapU; u++)
          for (const o of occupants.get(u) ?? []) if (o.p.id !== p.id && o.p.id !== p.shelfId && !isFiller(o.d)) blocking.add(o.p.id);
        if (blocking.size) vent.push({ placementIds: [p.id, ...blocking], message: `Leave ${settings.ventGapU}U open (or a vent panel) above ${label(p, d)}` });
      }
    }
    if (d.weightLb != null && d.weightLb >= settings.heavyThresholdLb && top > Math.ceil(heightU / 2))
      heavy.push({ placementIds: [p.id], message: `${label(p, d)} (${d.weightLb} lb) should go in the lower half` });
  }
  return [
    { key: 'fits', label: 'Physical fit', ok: !fits.length, problems: fits },
    { key: 'vent', label: 'Cooling and panels', ok: !vent.length, problems: vent },
    { key: 'heavy', label: 'Heavy gear low', ok: !heavy.length, problems: heavy },
  ];
}

/** A U range is free for a device (full width, or one half). */
export function isFree(doc: RackDoc, specs: Map<string, DeviceSpec>, uBottom: number, ru: number, side?: Side, ignoreId?: string): boolean {
  if (uBottom < 1 || uBottom + ru - 1 > doc.rack.heightU) return false;
  for (const p of doc.devices) {
    if (p.id === ignoreId) continue;
    const d = placementSpec(specs, p.modelId);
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
  doc = { ...doc, devices: doc.devices.filter(p => !isCover(p)) };
  for (let u = 1; u + ru - 1 <= doc.rack.heightU; u++) {
    if (isHalf(d)) {
      for (const side of ['left', 'right'] as const) if (isFree(doc, specs, u, ru, side)) return { uBottom: u, side };
    } else if (isFree(doc, specs, u, ru)) return { uBottom: u };
  }
  return null;
}

export interface ArrangeResult { devices: Placement[]; unplaced: { placement: Placement; reason: string }[] }

/** A complete deterministic layout. Unknown height never defaults to one rack unit. */
export function autoArrange(doc: RackDoc, specs: Map<string, DeviceSpec>, settings: RackSettings = DEFAULT_SETTINGS,
  opts: { blank?: DeviceSpec; newId?: (n: number) => string; partial?: boolean } = {}): ArrangeResult {
  const result = arrangeRack(doc, specs, settings, opts);
  if (opts.partial || opts.blank || result.unplaced.length) return result;
  return { ...result, devices: finishFront({ ...doc, devices: result.devices }, specs) };
}

/** Pick the smallest standard size with the requested breathing room and expansion space. */
export function recommendRackSize(doc: RackDoc, specs: Map<string, DeviceSpec>, settings: RackSettings = DEFAULT_SETTINGS) {
  const rules = placementSettings(settings);
  for (const size of RACK_SIZES) {
    const rack = { ...doc.rack, heightU: size.heightU, depthIn: size.depthIn, type: size.type };
    const result = autoArrange({ ...doc, rack }, specs, rules, { partial: true });
    if (result.unplaced.length) continue;
    const placed = { ...doc, rack, devices: result.devices };
    if (!rackTotals(placed, specs, undefined, rules).expansion.ok) continue;
    if (rackChecks(placed, specs, rules).every(c => c.ok)) return size;
  }
  return null;
}

/** Tap/drop a new unit with its hardware, or translate a linked group without disturbing other placements. */
export function placeGroup(doc: RackDoc, specs: Map<string, DeviceSpec>, placement: Placement, settings: RackSettings = DEFAULT_SETTINGS): Placement[] | null {
  const existing = doc.devices.find(p => p.id === placement.id);
  const others = doc.devices.filter(p => !isCover(p) && p.id !== placement.id && (!existing?.groupId || p.groupId !== existing.groupId));
  const ids = new Set(others.map(p => p.id));
  let group: Placement[];
  if (existing?.groupId) {
    group = doc.devices.filter(p => p.groupId === existing.groupId);
  } else {
    const result = autoArrange({ ...doc, devices: [placement] }, specs, { ...settings, brandPanel: false, ventGapU: 0 }, { partial: true });
    if (result.unplaced.length) return null;
    const remap = new Map<string, string>();
    for (const p of result.devices) {
      let id = p.id;
      let i = 0;
      while (ids.has(id)) id = p.id + '-' + ++i;
      ids.add(id);
      remap.set(p.id, id);
    }
    group = result.devices.map(p => ({
      ...p, id: remap.get(p.id)!,
      ...(p.groupId ? { groupId: remap.get(p.groupId) } : {}),
      ...(p.shelfId ? { shelfId: remap.get(p.shelfId) } : {}),
    }));
  }
  const anchor = group.find(p => p.id === placement.id);
  if (!anchor) return null;
  const support = anchor.shelfId && group.find(p => p.id === anchor.shelfId);
  const supportSpec = support && placementSpec(specs, support.modelId);
  const fixedSide = supportSpec && sonosAmpMountCapacity(supportSpec) === 1;
  const delta = placement.uBottom - anchor.uBottom;
  const moved = group.map(p => ({
    ...p, uBottom: p.uBottom + delta,
    ...(p.id === placement.id && placement.side && !fixedSide ? { side: placement.side } : {}),
  }));
  const next = [...others, ...moved];
  const fits = rackChecks({ ...doc, devices: next }, specs, settings)[0];
  const moving = new Set(moved.map(p => p.id));
  if (fits.problems.some(issue => issue.placementIds.some(id => moving.has(id)))) return null;
  return doc.devices.some(isCover) ? finishFront({ ...doc, devices: next }, specs) : next;
}
