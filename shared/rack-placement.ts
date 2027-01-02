// A plan consists of indivisible groups. Each member has an offset measured from
// the lowest rail hole in its group, so a rear unit never consumes its vents twice.
import type { ArrangeResult, DeviceSpec, Placement, RackDoc, RackSettings } from './rackbuilder-rules';

export const RACK_GROUPS = ['router', 'switch', 'sources', 'nvr', 'audio'] as const;
export const MIN_RESERVE_PERCENT = 20;
export const MIN_RESERVE_U = 2;
export const PROTECH_SETTINGS: Required<RackSettings> = {
  ventGapU: 1, heavyThresholdLb: 30, spacingU: 1,
  reservePercent: MIN_RESERVE_PERCENT, reserveMinU: MIN_RESERVE_U, receiverShelfU: 2,
  brandPanel: true, wattBoxDisplay: true, groupOrder: [...RACK_GROUPS],
  cameraCat6Color: '', accessPointCat6Color: '',
};

export function placementSettings(input: RackSettings) {
  const result = { ...PROTECH_SETTINGS, ...input };
  // Older settings could request less room. Apply the minimum without rewriting saved layouts.
  result.reservePercent = Math.max(MIN_RESERVE_PERCENT, input.reservePercent ?? 0);
  result.reserveMinU = Math.max(MIN_RESERVE_U, input.reserveMinU ?? 0);
  if (result.groupOrder.length !== RACK_GROUPS.length || !RACK_GROUPS.every(g => result.groupOrder.includes(g))) {
    result.groupOrder = [...RACK_GROUPS];
  }
  return result;
}

export function requiredSpareU(heightU: number, input: RackSettings) {
  const { reserveMinU, reservePercent } = placementSettings(input);
  return Math.max(reserveMinU, Math.ceil(heightU * reservePercent / 100));
}

// Reserved model ids are independent of the editable library. They describe proposed
// hardware, not purchases. Use matching pieces from the job first.
function part(n: number, manufacturer: string, model: string, ru: number, depthIn: number | null = null, weightLb: number | null = null): DeviceSpec {
  return {
    id: '7261636b-0000-4000-8000-' + String(n).padStart(12, '0'), manufacturer, model, ru, depthIn, weightLb,
    width: 'full', category: 'accessories', watts: manufacturer === 'WattBox' ? null : 0,
    btuOverride: null, poeDrawW: null, poeBudgetW: null, networkPorts: null, outletCount: null,
  };
}

// Snap One specifications: Strong Fixed Rack Shelf, full depth (SR-SHELF-FIXED),
// WattBox WB-800-FP. The ProTech panel is a 1U design allowance.
const parts = {
  vent1: part(1, 'Strong', 'SR-VENT-1U', 1),
  vent2: part(2, 'Strong', 'SR-VENT-2U', 2),
  shelf1: part(3, 'Strong', 'SR-SHELF-FIXED-1U', 1, 14.75, 5.1),
  shelf2: part(4, 'Strong', 'SR-SHELF-FIXED-2U', 2, 14.75, 5.5),
  panel: part(5, 'ProTech', 'Branded panel', 1),
  faceplate: part(6, 'WattBox', 'WB-800-FP', 1, 3.2),
  shortShelf: part(7, 'Strong', 'SR-SHELF-FIXED-1U-9D', 1, 9, 3.3),
  shortShelf2: part(8, 'Strong', 'SR-SHELF-FIXED-2U-9D', 2, 9, 3.3),
};
type Part = keyof typeof parts;
export const BUILTIN_ACCESSORIES = Object.values(parts);
const builtins = new Map(BUILTIN_ACCESSORIES.map(d => [d.id, d]));
export const placementSpec = (specs: Map<string, DeviceSpec>, id: string) => specs.get(id) ?? builtins.get(id);

const text = (d: DeviceSpec) => [d.manufacturer, d.model, d.category].join(' ');
type Product = { manufacturer?: string | null; brand?: string | null; model?: string | null; sku?: string | null; name?: string | null };
// Use the same product identities for proposal review, rack supports and artwork.
// The catalog's plain "Amp Rack Mount" is a single-Amp kit. Sonos's own kit is for Multi.
export function sonosProduct(d: Product) {
  const value = [d.manufacturer ?? d.brand, d.model, d.sku, d.name].join(' ');
  if (/\b(?:cable|cord|adapter|cover|replacement|remote|license)\b/i.test(value)) return;
  if (/\b4S-RKMTAWW1BLK\b/i.test(value)) return 'multiMount';
  if (/\b(?:RSHA-SONOS-AMP2|NO-SONOSAMP2|656747375453)\b/i.test(value)) return 'dualMount';
  if (/\b4S-AMPLTIUS1BLK\b/i.test(value)) return 'multi';
  if (/\bRackStackMount\s+Amp Rack Mount\b/i.test(value)) return 'singleMount';
  if (!/\bsonos\b/i.test(value)) return;
  const multi = /\bamp[- ]?multi\b/i.test(value);
  if (/\b(?:rack[- ]?mount|rack kit|custom shelf)\b/i.test(value)) {
    if (multi) return 'multiMount';
    if (/\b(?:2|two|dual)\b\)?\s*(?:sonos[- ]+)?amps?\b|\bsonos[- ]+amps?\s*(?:x\s*2|pair)\b/i.test(value)) return 'dualMount';
    if (/\bamp\b/i.test(value)) return 'singleMount';
  }
  if (/\b(?:mount|stand|bracket|connect|shelf|kit)\b/i.test(value)) return;
  if (multi) return 'multi';
  if (/\bsonos[- ]+amp\b/i.test(value)) return 'amp';
}
export const isSonosAmp = (d: Product) => sonosProduct(d) === 'amp';
export const isSonosAmpMulti = (d: Product) => sonosProduct(d) === 'multi';
export const isSonosAmpMultiMount = (d: Product) => sonosProduct(d) === 'multiMount';
export function sonosAmpMountCapacity(d: Product) {
  const kind = sonosProduct(d);
  return kind === 'dualMount' ? 2 : kind === 'singleMount' ? 1 : 0;
}
export const isSonosAmpMount = (d: Product) => sonosAmpMountCapacity(d) > 0;
export function isCore3(d: Product) {
  const value = [d.manufacturer ?? d.brand, d.model, d.sku, d.name].join(' ');
  if (/\b(?:bracket|mount|kit|stand|ear|ears|cable|cord|adapter|cover|replacement|remote|license)\b/i.test(value)) return false;
  return /\b(?:C4|Control4)[- ]+CORE[- ]?3\b/i.test(value) ||
    (!(d.manufacturer ?? d.brand) && /^CORE[- ]?3(?: controller)?$/i.test(d.model ?? ''));
}
// Early library rows recorded the bare controller width. The included ears occupy the full rail.
export const isHalf = (d: DeviceSpec) => d.width === 'half' && !isCore3(d) && !isSonosAmpMulti(d);
export const isAmp = (d: DeviceSpec) => /amplif|\bamp\b/i.test(text(d)) && !isShelf(d);
const isBrandPanel = (d: DeviceSpec) => d.ru === 1 && /protech/i.test(text(d)) && /panel|blank/i.test(text(d));
export const isFiller = (d: DeviceSpec) => !isBrandPanel(d) && !/patch/i.test(text(d)) && /\b(blank|vent|filler|sr-blnk)/i.test(text(d));
export const isShelf = (d: DeviceSpec) => /\bshel(f|ves)\b|\bMiddle Atlantic U1\b/i.test(text(d)) || isSonosAmpMount(d) || isSonosAmpMultiMount(d);
export const isUps = (d: DeviceSpec) => /\bups\b|batter(y|ies)|uninterruptible/i.test(text(d));
export const isFaceplate = (d: DeviceSpec) => /face\s*plate|\bWB-\w+-FP\b|rack display/i.test(text(d));
export const isRearPower = (d: DeviceSpec) => /watt\s*box|\bWB-\d/i.test(text(d)) &&
  !isFaceplate(d) && !isUps(d) && !/power cord|cable/i.test(text(d));
export const supportsDisplay = (d: DeviceSpec) => /\bWB-800-IPVM-(6|12)\b/i.test(d.model);
export const receiver = (d: DeviceSpec) => /\bAVR\b|\bAVR[- ]?[SX]\d|denon\s+[SX]\d{3,4}|\b(?:AV|A\/V|Denon|Yamaha|Marantz)\s+receiver|Marantz (?:STEREO 70s|CINEMA 50|AV (?:20|30))/i.test(text(d));
// Small AV sources can share a two-unit shelf bay. Keep full-width matrix
// allocations separate and never stack receivers or hot amplifiers.
export const compactShelfDevice = (d: DeviceSpec) => d.width === 'half' && d.ru === 1 &&
  /^(?:ClickShare C-10|IP2IR|Mini PC|X1 TV Box|Fios TV One Mini)$/i.test(d.model);
const loose = (d: DeviceSpec) => !isCore3(d) && !isSonosAmpMulti(d) && (isSonosAmp(d) ||
  compactShelfDevice(d) || /^(?:AC-MX-42|DP-UB820-K|UBPX700U|Fios TV One|AN-210-SW-C-8-POE|A1842|Connect:Amp|G5S|NUC13ANHi5|HEOS Link HS2|EA-MINI-5\.1D-200|EA-300-LYNK|HEOS AMP HS2|B100S|KA02 I|KA04|AU-AMB-1|AU-MMS-1E|NVR-EG08POE-1U4K1|NVR-MX08POE-1U16MP1-10TB)$/i.test(d.model) || /apple\s*tv|MN893LL|sonos\s+port|\bCORE[- ]?(1|LITE)\b|\bloose\b|shelf.mount/i.test(text(d)) &&
  !/rack (kit|mount)|\bRMK\b/i.test(text(d)));

export function shelfCapacity(d: DeviceSpec): number | null {
  if (!/strong/i.test(d.manufacturer ?? '')) return null;
  if (/^SR-SHELF-FIXED-[12]U-9D$/i.test(d.model)) return 35;
  if (/^SR-SHELF-FIXED-1U$/i.test(d.model)) return 36;
  if (/^SR-SHELF-(?:FIXED-)?2U$/i.test(d.model)) return 51;
  return null;
}

// Removable front covers have stable IDs. Unlike required cooling vents, they
// may be displaced by equipment and never consume the expansion allowance.
export function isCover(p: Placement) {
  return p.id.startsWith('accessory-cover-') && !p.sourceKey && !p.groupId && !p.shelfId &&
    p.face !== 'rear' && (p.modelId === parts.vent1.id || p.modelId === parts.vent2.id);
}

export function finishFront(doc: RackDoc, specs: Map<string, DeviceSpec>): Placement[] {
  const fixed = doc.devices.filter(p => !isCover(p));
  if (!fixed.length) return fixed;
  const occupied = new Set<number>();
  const ids = new Set(fixed.map(p => p.id));
  for (const p of fixed) {
    const d = placementSpec(specs, p.modelId);
    if (!d?.ru) return doc.devices; // Resolve unknown heights before covering any opening.
    for (let i = 0; i < d.ru; i++) occupied.add(p.uBottom + i);
  }
  for (let u = doc.rack.heightU; u > 0;) {
    if (occupied.has(u)) { u--; continue; }
    const d = u > 1 && !occupied.has(u - 1) ? parts.vent2 : parts.vent1;
    u -= d.ru!;
    let id = 'accessory-cover-' + (u + 1);
    while (ids.has(id)) id += '-';
    fixed.push({ id, uBottom: u + 1, name: 'Strong ' + d.model, modelId: d.id });
  }
  return fixed.sort((a, b) => a.uBottom - b.uBottom || (a.side ?? '').localeCompare(b.side ?? '') || a.id.localeCompare(b.id));
}

export function ventCounts(devices: Placement[], specs: Map<string, DeviceSpec>) {
  let one = 0, two = 0;
  for (const p of devices) {
    const d = placementSpec(specs, p.modelId);
    if (!d || p.face === 'rear') continue;
    const part = accessory(d);
    if (part === 'vent1') one++;
    if (part === 'vent2') two++;
  }
  return { one, two };
}

const generatedPart = (p: Placement) => !p.sourceKey && builtins.has(p.modelId) && p.id.startsWith('accessory-');

export function canAddDisplay(doc: RackDoc, specs: Map<string, DeviceSpec>) {
  let available = 0;
  for (const p of doc.devices) {
    const d = placementSpec(specs, p.modelId);
    if (!d) continue;
    if (supportsDisplay(d)) available++;
    if (accessory(d) === 'faceplate' && !generatedPart(p)) available--;
  }
  return available > 0;
}

function accessory(d: DeviceSpec): Part | 'ampMount' | 'multiMount' | undefined {
  if (isSonosAmpMount(d)) return 'ampMount';
  if (isSonosAmpMultiMount(d)) return 'multiMount';
  if (isFiller(d) && /vent/i.test(text(d))) return d.ru === 1 ? 'vent1' : d.ru === 2 ? 'vent2' : undefined;
  if (isShelf(d)) return d.ru === 1 ? 'shelf1' : d.ru === 2 ? 'shelf2' : undefined;
  if (isFaceplate(d) && d.ru === 1 && /WB-800-FP|WattBox/i.test(text(d))) return 'faceplate';
  if (isBrandPanel(d)) return 'panel';
  return undefined;
}

export const placeableRu = (d: DeviceSpec) => d.ru != null && Number.isInteger(d.ru) && d.ru >= 1 ? d.ru : null;

type Item = { p: Placement; d: DeviceSpec; ru: number };
type Block = { height: number; items: Placement[]; amp: boolean; ups: boolean; low: boolean; active: boolean };
const identifier = (a: Placement, b: Placement) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
function group(d: DeviceSpec, settings: Required<RackSettings>) {
  const t = text(d);
  const order = settings.groupOrder;
  if (isUps(d)) return order.length + 1;
  if (isRearPower(d) || /\bpdu\b|surge|conditioner/i.test(t)) return order.indexOf('audio') - 0.5;
  if (receiver(d) || isAmp(d) || (d.weightLb ?? 0) >= settings.heavyThresholdLb) return order.indexOf('audio');
  if (/router|gateway|firewall|dream machine|\bUDM\b|\bRT\b/i.test(t)) return order.indexOf('router');
  if (/NVR|DVR|recorder/i.test(t)) return order.indexOf('nvr');
  if (/switch|network|patch|\bSW\b/i.test(t)) return order.indexOf('switch');
  return order.indexOf('sources');
}

// Keep equipment above the expansion space, except a UPS which sits at the base.
// Heavy assemblies start no higher than mid-rack when that can be achieved.
export function arrangeRack(doc: RackDoc, specs: Map<string, DeviceSpec>, input: RackSettings,
  opts: { blank?: DeviceSpec; newId?: (n: number) => string }): ArrangeResult {
  const settings = placementSettings(input);
  const addDisplay = doc.rack.wattBoxDisplay ?? settings.wattBoxDisplay;
  const { heightU, depthIn } = doc.rack;
  const devices: Placement[] = [];
  const unplaced: ArrangeResult['unplaced'] = [];
  const gear: Item[] = [], stock: Item[] = [];
  const usedIds = new Set<string>();
  for (const p of doc.devices) {
    const d = placementSpec(specs, p.modelId);
    // Generated parts are rebuilt on every pass. Job parts keep their own ids.
    if (generatedPart(p)) continue;
    usedIds.add(p.id);
    if (!d) { unplaced.push({ placement: p, reason: 'Not in the device list' }); continue; }
    const ru = placeableRu(d);
    if (!ru) { unplaced.push({ placement: p, reason: 'Rack units not set' }); continue; }
    if (d.depthIn != null && d.depthIn > depthIn) { unplaced.push({ placement: p, reason: 'Too deep for this rack' }); continue; }
    const pool = accessory(d) || isFiller(d) ? stock : gear;
    pool.push({ p, d, ru });
  }
  // In a wall rack the rear conditioner can sit behind the bottom vents.
  // Keep the usual low position for heavy receivers and amplifiers.
  const bottomPower = doc.rack.type === 'wall' && !gear.some(({ d }) =>
    receiver(d) || (d.weightLb ?? 0) >= settings.heavyThresholdLb);
  const rank = (d: DeviceSpec) => bottomPower && isRearPower(d) ? settings.groupOrder.length : group(d, settings);
  gear.sort((a, b) => rank(a.d) - rank(b.d) ||
    Number(receiver(a.d)) - Number(receiver(b.d)) ||
    Number(compactShelfDevice(a.d)) - Number(compactShelfDevice(b.d)) ||
    (a.d.weightLb ?? 0) - (b.d.weightLb ?? 0) || identifier(a.p, b.p));
  stock.sort((a, b) => identifier(a.p, b.p));
  const clean = (p: Placement, offset = 0): Placement => {
    const { side, face, groupId, shelfId, spareVent, ...rest } = p;
    return { ...rest, uBottom: offset };
  };
  let seq = 0;
  const take = (key: Part, offset = 0, minDepth = 0): Placement => {
    const index = stock.findIndex(it => accessory(it.d) === key && (!it.d.depthIn || it.d.depthIn >= minDepth));
    if (index >= 0) return clean(stock.splice(index, 1)[0].p, offset);
    const shallow = depthIn < parts.shelf1.depthIn! && minDepth <= 9;
    const d = shallow && key === 'shelf1' ? parts.shortShelf : shallow && key === 'shelf2' ? parts.shortShelf2 : parts[key];
    let id: string;
    do { id = 'accessory-' + key + '-' + ++seq; } while (usedIds.has(id));
    return { id, modelId: d.id, name: d.manufacturer + ' ' + d.model, uBottom: offset };
  };
  const blocks: Block[] = [];
  for (let i = 0; i < gear.length; i++) {
    const { p, d, ru } = gear[i];
    const block: Block = {
      items: [], height: ru, amp: isAmp(d) || receiver(d), ups: isUps(d),
      low: (d.weightLb ?? 0) >= settings.heavyThresholdLb || receiver(d) || isAmp(d), active: true,
    };
    if (isRearPower(d)) {
      // 2U conditioner centered behind two 2U panels, with the control head above.
      block.items.push({ ...clean(p, 1), face: 'rear', groupId: p.id });
      block.height = ru + 2;
      for (let n = 0; n < block.height; n += 2) {
        block.items.push({ ...take(n + 1 < block.height ? 'vent2' : 'vent1', n), groupId: p.id });
      }
      if (supportsDisplay(d) && (addDisplay || stock.some(it => accessory(it.d) === 'faceplate'))) {
        block.items.push({ ...take('faceplate', block.height++), groupId: p.id });
      }
      block.active = false;
    } else {
      // Keep the job's mount (and its source key) with the unit on the same rails.
      // A Multi uses its own 2U kit. It can never consume a standard Amp support.
      const standard = isSonosAmp(d);
      const mountType = standard ? 'ampMount' : isSonosAmpMulti(d) ? 'multiMount' : undefined;
      const mountIndex = mountType ? stock.findIndex(it => accessory(it.d) === mountType && it.ru === 2 &&
        (it.d.depthIn ?? depthIn) >= (d.depthIn ?? 0)) : -1;
      const mount = mountIndex >= 0 ? stock.splice(mountIndex, 1)[0] : undefined;
      const single = mount && sonosAmpMountCapacity(mount.d) === 1;
      const buddy = gear[i + 1];
      const pair = !single && isHalf(d) && buddy && isHalf(buddy.d) && !isRearPower(buddy.d) &&
        standard === isSonosAmp(buddy.d) &&
        group(d, settings) === group(buddy.d, settings) && ru === buddy.ru &&
        receiver(d) === receiver(buddy.d) && loose(d) === loose(buddy.d);
      let shelf: Placement | undefined;
      const members = pair ? [gear[i], buddy] : [gear[i]];
      if (mount) {
        shelf = clean(mount.p);
        block.height = Math.max(ru, mount.ru);
      } else if (receiver(d) || loose(d)) {
        // Use a second row only when the job includes a suitable 2U shelf.
        // Its upper attachments are provisional and called out for review.
        const bay = gear.slice(i, i + 4);
        const end = bay.findIndex(it => !compactShelfDevice(it.d) || rank(it.d) !== rank(d));
        if (end >= 0) bay.length = end;
        const twoRows = bay.length >= 3 && pair &&
          stock.some(it => accessory(it.d) === 'shelf2' && (it.d.depthIn ?? depthIn) <= depthIn &&
            Math.max(...bay.map(b => b.d.depthIn ?? 0)) <= (it.d.depthIn ?? depthIn));
        if (twoRows) members.push(...bay.slice(2));
        const reuseTall = compactShelfDevice(d) && stock.some(it => accessory(it.d) === 'shelf2') &&
          !stock.some(it => accessory(it.d) === 'shelf1');
        const size = receiver(d) ? settings.receiverShelfU : (standard || ru >= 2 || twoRows || reuseTall ? 2 : 1);
        const minDepth = Math.max(...members.map(it => it.d.depthIn ?? 0));
        shelf = take(size === 2 ? 'shelf2' : 'shelf1', 0, minDepth);
        block.height = Math.max(ru, size);
      }
      if (shelf) block.items.push({ ...shelf, groupId: shelf.id });
      i += members.length - 1;
      members.forEach(({ p: item, d: spec }, index) => {
        block.items.push({
          ...clean(item, Math.floor(index / 2)), ...(isHalf(spec) ? { side: single || index % 2 ? 'right' : 'left' } : {}),
          ...(shelf ? { shelfId: shelf.id, groupId: shelf.id } : {}),
        });
        block.amp ||= receiver(spec) || isAmp(spec);
        block.low ||= (spec.weightLb ?? 0) >= settings.heavyThresholdLb;
      });
    }
    blocks.push(block);
  }
  const reject = (p: Placement, reason = 'No room left in the rack') => {
    const original = doc.devices.find(item => item.id === p.id);
    if (original && (!builtins.has(p.modelId) || original.sourceKey || !original.id.startsWith('accessory-'))) {
      unplaced.push({ placement: original, reason });
    }
  };

  // Keep the UPS low. An assembly that does not fit stays entirely off the rack.
  let free = heightU;
  const kept: Block[] = [];
  // Rear power is inset by 1U. Only that unobstructed bottom U can
  // contribute to cooling, even on racks configured for a larger gap.
  const cooling = (b: Block, above?: Block) =>
    b.amp ? Math.max(0, settings.ventGapU - Number(!!above?.items.some(p => p.face === 'rear' && p.uBottom === 1))) : 0;
  for (const b of [...blocks].sort((a, b) => Number(b.ups) - Number(a.ups))) {
    const required = b.height + cooling(b, kept.at(-1));
    const tooDeep = b.items.some(p => (placementSpec(specs, p.modelId)?.depthIn ?? 0) > depthIn);
    if (tooDeep || required > free) {
      for (const p of b.items) reject(p, tooDeep ? 'Shelf or accessories too deep for this rack' : undefined);
      continue;
    }
    kept.push(b);
    free -= required;
  }
  kept.sort((a, b) => Number(a.ups) - Number(b.ups));

  const suppliedPanel = stock.find(it => accessory(it.d) === 'panel');
  const includePanel = suppliedPanel || (settings.brandPanel && kept.length > 0);
  const panel = includePanel ? take('panel') : null;
  // Give cooling gaps priority over leftover filler.
  // The WattBox has already reserved its required front panels.
  const stockHeight = stock.reduce((sum, item) => sum + (isFiller(item.d) || isFaceplate(item.d) ? 0 : item.ru), 0);
  // Required amp ventilation and the rear power assembly are already budgeted.
  // An ordinary spacing U can carry the logo without reserving a second hole.
  const requiredGaps = kept.map((b, i) => cooling(b, kept[i - 1]));
  const gaps = kept.map((block, i) => {
    const desired = block.active && kept[i - 1]?.active ? settings.spacingU : 0;
    const extra = Math.min(Math.max(free - stockHeight, 0), Math.max(desired - requiredGaps[i], 0));
    free -= extra;
    return requiredGaps[i] + extra;
  });
  const shareGap = panel && gaps.some((gap, i) => gap > requiredGaps[i]);
  const standalone = panel && !shareGap && free > stockHeight;
  if (standalone) free--;
  else if (panel && !shareGap) reject(panel);
  const reserve = requiredSpareU(heightU, settings);
  let lowReserve = Math.min(free, reserve);
  const starts = kept.map(() => 0);
  let cursor = heightU;
  // Spend excess room above the first heavy unit only as needed to keep it low.
  // The remaining room stays at the bottom, immediately above a UPS if present.
  kept.forEach((b, i) => {
    const rear = b.items.find(p => p.face === 'rear');
    const offset = rear ? b.height - rear.uBottom - placementSpec(specs, rear.modelId)!.ru! : 0;
    const needed = Math.max(0, cursor - offset - gaps[i] - Math.ceil(heightU / 2));
    const heavy = b.items.some(p => (placementSpec(specs, p.modelId)?.weightLb ?? 0) >= settings.heavyThresholdLb);
    const sharedVent = b.amp && requiredGaps[i] < settings.ventGapU;
    const lower = b.ups ? free : b.low && (!sharedVent || heavy) ? Math.min(heavy ? free : free - lowReserve, needed) : 0;
    lowReserve = Math.min(lowReserve, free - lower);
    free -= lower;
    cursor -= lower + gaps[i] + b.height;
    starts[i] = cursor + 1;
  });
  let panelU: number | undefined;
  if (panel && shareGap) {
    const spacers = kept.flatMap((b, i) => Array.from({ length: gaps[i] - requiredGaps[i] },
      (_, n) => starts[i] + b.height + requiredGaps[i] + n));
    const mid = (heightU + 1) / 2;
    // Keep a manually positioned job panel when its U still serves as a spacer.
    const previous = suppliedPanel?.p.uBottom;
    panelU = previous && spacers.includes(previous) ? previous :
      spacers.reduce((a, b) => Math.abs(a - mid) <= Math.abs(b - mid) ? a : b);
    devices.push({ ...panel, uBottom: panelU });
  } else if (panel && standalone) {
    // One U is still unallocated. Move the suffix down by one U at a boundary
    // nearest the midpoint, never cutting through a shelf, vents or controller.
    const mid = (heightU + 1) / 2;
    let best = kept.at(-1)?.ups ? -Infinity : Math.min(Math.ceil(mid), cursor);
    let index = kept.length;
    for (let i = 0; i < kept.length; i++) {
      if (kept[i].amp && requiredGaps[i] < settings.ventGapU) continue;
      const below = starts[i] + kept[i].height + gaps[i] - 1;
      const above = i === 0 ? heightU : starts[i - 1] - 1;
      const at = Math.max(below, Math.min(above, Math.ceil(mid)));
      if (at <= above && Math.abs(at - mid) < Math.abs(best - mid)) { best = at; index = i; }
    }
    for (let i = index; i < starts.length; i++) starts[i]--;
    devices.push({ ...panel, uBottom: best });
  }
  kept.forEach((b, i) => {
    const start = starts[i];
    for (const p of b.items) devices.push({ ...p, uBottom: p.uBottom + start });
    for (let n = 0; n < gaps[i]; n++) {
      const u = start + b.height + n;
      if (u !== panelU) devices.push(take('vent1', u));
    }
  });
  const occupied = new Set<number>();
  const mark = (p: Placement, ru: number) => {
    for (let u = p.uBottom; u < p.uBottom + ru; u++) occupied.add(u);
  };
  devices.forEach(p => mark(p, placementSpec(specs, p.modelId)?.ru ?? 1));
  // Use a contiguous opening for a 2U plate before filling it with a spare 1U vent.
  stock.sort((a, b) => Number(isFiller(a.d)) - Number(isFiller(b.d)) || b.ru - a.ru);
  for (const { p, d, ru } of stock) {
    if (isFaceplate(d)) {
      reject(p, 'No matching WattBox for this display');
      continue;
    }
    let run = 0;
    for (let u = 1; u <= heightU; u++) {
      run = occupied.has(u) ? 0 : run + 1;
      if (run === ru) {
        const next = clean(p, u - ru + 1);
        if (/^SR-VENT-[12]U$/i.test(d.model)) next.spareVent = true;
        devices.push(next);
        mark(next, ru);
        break;
      }
    }
    if (run < ru) reject(p);
  }
  if (opts.blank?.ru === 1) {
    let n = 0;
    for (let u = 1; u <= heightU && heightU - occupied.size - n > reserve; u++) {
      if (occupied.has(u)) continue;
      const d = opts.blank;
      devices.push({ id: opts.newId?.(n) ?? 'blank-' + u, modelId: d.id, name: [d.manufacturer, d.model].join(' ').trim(), uBottom: u });
      n++;
    }
  }
  devices.sort((a, b) => a.uBottom - b.uBottom || (a.side ?? '').localeCompare(b.side ?? '') || a.id.localeCompare(b.id));
  return { devices, unplaced };
}
