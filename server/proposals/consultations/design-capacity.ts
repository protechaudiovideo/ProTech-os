import { floorFrames } from './room-evidence';
import { proASizes } from './audio-matching';
import { arrangeRack, isSonosAmp, isSonosAmpMount, placementSpec, PROTECH_SETTINGS, sonosAmpMountCapacity, sonosProduct } from '@shared/rack-placement';
import { starters } from '@shared/rack-models';
import { buildsRack } from './installation-rack';
import { MAX_HEIGHT_U, RACK_REFERENCE, rackTotals, type DeviceSpec, type RackDoc } from '@shared/rackbuilder-rules';

import { calculateNetwork, hardwareFor, NETWORK_HARDWARE } from '@shared/network-planner';
import type { NetworkNode, NetworkPlan } from '@shared/network-types';
import { inWallT5, networkCoverage } from '@shared/network-coverage';
import { connectNetwork } from '../../engineering/network-map';

type Item = { sku: string; quantity: number; name?: string; model?: string; category?: string; manufacturer?: string };
const key = (line: Item) => line.sku.trim().toUpperCase();
const isPower = (sku: string) => /^WB-800-IPVM-(6|12)$/.test(sku);

const switches = ['AN-220-SW-R-16-POE', 'AN-220-SW-R-24-POE'].map((sku) => ({ sku }));
const mainModels = NETWORK_HARDWARE.filter(
  (h) => h.kind === 'switch' && h.feed === 'AC' && h.ports!.filter((p) => p.media === 'copper').length >= 16,
);
export const networkSkus = NETWORK_HARDWARE.filter((h) => h.brand === 'UniFi' || h.kind === 'switch').flatMap((h) => [
  h.sku,
  ...(h.aliases ?? []),
]);
type SwitchOptions = {
  extraDrops?: number;
  rackLinks?: number;
  requested?: string;
  wattBox?: boolean;
  brand?: NetworkPlan['brand'];
  catalog?: readonly Item[];
};

// KB-M3-03 feeds PoE OUT at the far end. Both adapters use local
// power. Reserve a rack LAN port per kit and leave downstream endpoint
// loads in the budget until the final port map is confirmed.
// https://kiwee-broadband.com/moca-2-5-adapter-2-5ge-and-poe/
export function localCoaxKit(item: Item) {
  return /^kiwee$/i.test(item.manufacturer ?? '') &&
    /^(?:KB-M3-03|MoCA 2\.5 Adapter Kit with 2\.5G Ethernet Port and PoE\+ 30W for Ethernet Over Coax)$/i.test(item.sku) &&
    (!item.model || !/\bKB-/i.test(item.model) || /^KB-M3-03$/i.test(item.model));
}

export function switchCapacity(lines: readonly Item[], options: SwitchOptions = {}) {
  const issues = new Set<string>();
  const brand = options.brand ?? 'Araknis';
  let poePorts = 0,
    unknown = 0,
    draw = 0,
    lan = 0;
  const loads: NetworkNode[] = [];
  const power: Item[] =
    options.wattBox && !lines.some((l) => isPower(key(l))) ? [{ sku: 'WB-800-IPVM-6', quantity: 1 }] : [];
  for (const l of [...lines, ...power]) {
    if (l.quantity <= 0) continue;
    const sku = localCoaxKit(l) ? 'LAN' : networkCoverage({ ...l, sku: key(l) })?.sku;
    if (!sku) continue;
    const spec = hardwareFor(sku);
    if (spec && spec.kind !== 'device') continue;
    const n = Math.ceil(l.quantity);
    if (!spec || spec.watts == null) {
      issues.add('Missing PoE specification for ' + sku + '.');
      unknown += n;
      poePorts += n;
    } else if (spec.watts > 0) {
      draw += Math.round(spec.watts * 100) * n;
      poePorts += n;
    } else lan += n;
    for (let i = 0; i < n && loads.length < 50; i++) loads.push({ id: String(loads.length), sku });
  }
  const extra = Math.max(0, Math.ceil(options.extraDrops ?? 0));
  const rackLinks = Math.max(0, Math.ceil(options.rackLinks ?? 0));
  for (let i = 0; i < extra + rackLinks && loads.length < 50; i++) loads.push({ id: String(loads.length), sku: 'LAN' });
  const ports = lan + poePorts + extra + rackLinks + 1,
    poeWatts = draw / 100,
    budgetWatts = Math.ceil((draw * 12) / 10) / 100;
  const requested = options.requested?.trim() ?? '';
  const exact = hardwareFor(requested);
  const count = Number(requested.match(/\b(\d+)[ -]*ports?\b/i)?.[1] ?? requested.match(/^(16|24|48)$/)?.[1] ?? 0);
  if (!exact && (/\bnon[ -]?poe\b/i.test(requested) || /\b(?:AN-\d+-SW-|USW-)/i.test(requested)))
    issues.add('Verify the specified switch before substitution.');
  // Keep automatic sizing at 16+ ports. Only an explicit, powered Araknis
  // compact model can enter the same load, uplink and headroom checks, and
  // only with a single priced catalog match (the SKU can be a verified alias).
  const compact =
    exact?.brand === 'Araknis' &&
    exact.kind === 'switch' &&
    exact.feed === 'AC' &&
    exact.ports?.filter((p) => p.media === 'copper').length === 8 &&
    exact.ports.some((p) => p.watts > 0) &&
    options.catalog?.filter((p) => hardwareFor(p.sku) === exact).length === 1;
  const candidates = (compact ? [exact] : mainModels)
    .filter(
      (h) =>
        h.brand === brand &&
        (!exact || h.sku === exact.sku) &&
        (exact ||
          brand === 'UniFi' ||
          switches.some((s) => s.sku === h.sku) ||
          (options.catalog && h.sku === 'AN-620-SW-R-24-POE')) &&
        (!count || h.ports!.filter((p) => p.media === 'copper').length === count) &&
        (exact || h.budgets!.AC),
    )
    .flatMap((h) => {
      const rows = options.catalog?.filter((x) => hardwareFor(x.sku)?.sku === h.sku);
      if (rows && !rows.length) return [];
      const sku =
        rows?.find((x) => x.sku === requested)?.sku ??
        rows?.find((x) => key(x) === h.sku.toUpperCase())?.sku ??
        rows?.[0]?.sku ??
        h.sku;
      const plan = connectNetwork([{ id: 'switch', sku }, ...loads.map((n) => ({ ...n }))]);
      const result = calculateNetwork(plan);
      return [{ sku, result, sw: result.switches[0] }];
    })
    .sort((a, b) => a.sw.capacity - b.sw.capacity || a.sw.budget - b.sw.budget);
  const choice = candidates.find((x) => x.result.status === 'pass');
  // A missing endpoint rating can never certify a switch. Keep the exact
  // ordered model under review only if every other documented check fits.
  const ordered = exact && candidates.length === 1 ? candidates[0] : undefined;
  const unknownPanel = unknown > 0 && loads.filter((l) => inWallT5(l.sku)).length === unknown;
  const conflict = ordered?.result.issues.find(
    (i) => i.level !== 'info' && !['missing-spec', 'unknown-load'].includes(i.code),
  );
  if (unknownPanel && conflict) issues.add(conflict.message);
  const review =
    ordered && unknownPanel && !conflict && ordered.result.status === 'review' &&
    ports <= ordered.sw.limit && poePorts <= (exact?.ports?.filter((p) => p.media === 'copper' && p.watts > 0).length ?? 0)
      ? ordered
      : undefined;
  if (!choice && !issues.size) {
    const problem = candidates.at(-1)?.result.issues.find((i) => i.level !== 'info');
    issues.add(
      'Need ' +
        ports +
        ' occupied ports and ' +
        budgetWatts +
        ' W with reserve. ' +
        (problem?.message ?? 'No verified priced switch fits this design.'),
    );
    if (loads.some((n) => n.sku === 'AN-530-AP-I')) issues.add('AN-530-AP-I needs a 60 W port for full operation.');
  }
  const selected = issues.size ? null : choice;
  const summary =
    'Network · ' +
    ports +
    (selected ? '/' + selected.sw.capacity : review ? '/' + review.sw.capacity : '') +
    ' ports (' +
    poePorts +
    ' PoE, ' +
    (lan + rackLinks) +
    ' LAN, ' +
    extra +
    ' extra drops, 1 uplink). Known PoE ' +
    poeWatts +
    ' W, ' +
    budgetWatts +
    (selected ? '/' + selected.sw.budget : '') +
    ' W with 20% allowance.';
  return { sku: selected?.sku ?? null, reviewSku: review?.sku, ports, poeWatts, budgetWatts, poePorts, summary, issues: [...issues] };
}

// Rack Builder starter specs and product sheets. UNVR is 1U, IPVM-6 is 1U
// horizontal, IPVM-12 is 2U. The shared arranger places power behind vents,
// shares shelf space and inserts the brand panel as a spacer when possible.
// Lacing bars attach behind the devices and consume no additional front U.
// https://techspecs.ui.com/unifi/physical-security/unvr
// https://www.snapav.com/shop/en/snapav/an-220-rt
// https://www.snapav.com/shop/en/snapav/ovrc-power/wb-800-ipvm-6
// https://www.snapav.com/shop/en/snapav/wb-800-ipvm-12
// https://www.snapav.com/shop/en/snapav/wb-800-fp
// https://www.snapav.com/shop/en/snapav/sr-lacebar-h-off2
// https://www.control4.com/docs/product/core-3/data-sheet/english/latest/
// https://originacoustics.com/product/proa125-4-amplifier/
// These Denon receivers are 6.6 in tall (antennas horizontal), 13.4 in deep.
// Rack Builder puts each on a dedicated shelf and reserves ventilation.
// https://www.denon.com/en-us/product/av-receivers/avr-x2800h/300610.html
// https://www.denon.com/en-us/product/av-receivers/avr-s970h/300612-01-00-101.html
// https://www.denon.com/en-us/product/av-receivers/avr-s980h/301130.html
const receiver = /^(?:DEN-)?AVR-(?:X2800H|S970H|S980H)$/;
const shelf = 'SR-SHELF-2U';
const shortShelf = 'SR-SHELF-FIXED-2U-9D';
const sonosProfiles = new Map(starters.flatMap(profile => {
  const kind = sonosProduct(profile);
  return kind ? [[kind, profile] as const] : [];
}));
const standardShelf = (line: Item) => {
  if (key(line) === shortShelf) return false;
  if (/^SR-SHELF-(?:FIXED-)?2U$/i.test(key(line))) return true;
  const text = [line.name, line.model].join(' ');
  return /\bshel(?:f|ves)\b/i.test(text) && /\b2\s*R?U\b/i.test(text) &&
    !/\b(?:custom|half[ -]depth|short|for|mount)\b/i.test(text) && !isSonosAmpMount(line);
};

// https://www.sonos.com/en-us/guides/amp — two standard Amps side by side in 2U.
// Credit dedicated mounts and compatible half-depth shelves first. Full-depth
// shelves must also cover the receivers, which cannot use a 9-inch shelf.
function ampShelfCount(lines: readonly Item[]) {
  let seats = 0;
  for (const line of lines) {
    if (line.quantity <= 0) continue;
    if (key(line) === shortShelf) seats -= line.quantity * 2;
    else if (isSonosAmpMount(line)) seats -= line.quantity * sonosAmpMountCapacity(line);
    else if (isSonosAmp(line)) seats += line.quantity;
  }
  return Math.max(0, Math.ceil(seats / 2));
}
// Each of these LEA Connect models takes one full-width unit, 14.25 in deep.
// https://leaprofessional.com/wp-content/uploads/2021/10/Spec-Sheet_Connect-Series_354.pdf
// https://leaprofessional.com/wp-content/uploads/2021/09/Network-Connect-Series-Manual.pdf
// https://leaprofessional.com/wp-content/uploads/2021/09/Dante-Connect-Series-Manual-1.pdf
const lea = new Set(['CS168','LEA-CONNECT-168D','LEA-CONNECT-354']);
// Count receiver hardware by kit. Two SLXD4 units can use the included
// joining hardware. A dual receiver gets the full rack position.
// https://pubs.shure.com/view/guide/SLXD/en-US.pdf#page=35
const singleRadio = 'SLXD24/B58-H55';
const radio = new Set([singleRadio,'SLXD14D-H55']);
// https://support.sonos.com/en/article/set-up-your-sonos-port
// Keep separate shelf positions for each pair rather than stacking.
const port = 'SONOS-PORT';
export const audioRackLoad = (sku:string) => lea.has(sku) || radio.has(sku) || sku === port;
const rackUnits = new Map([
  ...[...lea, ...radio, port].map(sku => [sku, 1] as const),
  ['AN-220-RT', 1],
  ...NETWORK_HARDWARE.filter((h) => h.kind === 'gateway' || mainModels.includes(h)).flatMap((h) =>
    [h.sku, ...(h.aliases ?? [])].map((s) => [s.toUpperCase(), 1] as const),
  ),
  ['AN-110-SW-R-16', 1],
  ['AN-110-SW-R-24', 1],
  ['UNVR', 1],
  // Includes its rear management bar. It does not supply a second front panel.
  // https://store.ui.com/us/en/category/accessories-modules-fiber/products/uacc-rack-panel-patch-blank-24
  ['UACC-RACK-PANEL-PATCH-BLANK-24', 1],
  ['WB-800-IPVM-6', 1],
  ['WB-800-IPVM-12', 2],
  ['C4-CORE1', 1],
  ['C4-CORE3', 1],
  ['C4-CORE5', 1],
  ...proASizes,
]);
const frames = new Map([
  ['0E-WMR8RMS', 8],
  ['SR-WM-10U', 10],
  ['SR-WMS-12U', 12],
  ['SR-WMS-18U', 18],
]);

type LocatedItem = Item & { room?: string; location?: string; system?: string };
const roomKey = (line: LocatedItem) => (line.room ?? line.location)?.trim().toLowerCase() ?? '';
const isFrame = (line: Item) => frames.has(key(line)) || floorFrames.some(f => f.sku === key(line)) ||
  buildsRack({ name: line.name ?? '', category: line.category ?? '' });

export function excludeStandaloneAmps<T extends LocatedItem>(lines: readonly T[]) {
  const locations = new Set(lines.filter(l => l.quantity > 0 &&
    (isFrame(l) || /\bracks?\b/i.test([l.room ?? l.location, l.system].join(' ')))).map(roomKey));
  return lines.filter(item => !sonosProduct(item) || locations.has(roomKey(item)));
}

// Drafts and saved proposals name the room differently. Never borrow a shelf
// from a different enclosure location or assume a standalone Amp is racked.
export function sonosShelfReviews(lines: readonly LocatedItem[]) {
  const rooms = new Map<string, LocatedItem[]>();
  for (const line of excludeStandaloneAmps(lines)) {
    if (line.quantity <= 0) continue;
    const room = roomKey(line);
    const items = rooms.get(room) ?? [];
    items.push(line);
    rooms.set(room, items);
  }
  const reviews: string[] = [];
  for (const items of rooms.values()) {
    const bays = ampShelfCount(items);
    if (!bays) continue;
    const spares = items.reduce((n, line) => {
      const sku = key(line);
      const supplied = floorFrames.find(f => f.sku === sku)?.included ?? Number(standardShelf(line));
      return n + line.quantity * (supplied - Number(receiver.test(sku)));
    }, 0);
    const missing = bays - Math.max(0, spares);
    if (missing <= 0) continue;
    const label = (items[0].room ?? items[0].location)?.trim();
    reviews.push((label ? label + ' · ' : '') + 'Recommend ' + missing +
      ' × Strong 2U rack shelf (SR-SHELF-2U) for Sonos Amp. Verify spare shelves, mounts and depth before quoting.');
  }
  return reviews;
}

type RackOptions = { enclosed?: boolean; customPanel?: boolean; existingPower?: boolean; requested?: string; useTwoUnitVents?: boolean };

export function rackCapacity(lines: readonly Item[], options: RackOptions = {}) {
  // Engineering review may provide the selected frame as a priced line.
  const quoted = lines.filter(l => l.quantity > 0 && floorFrames.some(f => f.sku === key(l)));
  const requested = options.requested?.trim().toUpperCase() || (quoted.length === 1 ? key(quoted[0]) : undefined);
  const floor = floorFrames.find((f) => f.sku === requested);
  // Strong WMS front rail to wall is 19 in, not the 14 in between rails.
  // Only consider this deeper wall enclosure with a 14.76 in front shelf.
  // https://www.snapav.com/shop/en/snapav/sr-wms-18u
  // https://www.snapav.com/shop/en/snapav/sr-shelf-2u
  const ampShelves = ampShelfCount(lines);
  const fullDepth = ampShelves > 0 || lines.some((l) => l.quantity > 0 && (receiver.test(key(l)) || lea.has(key(l)) || standardShelf(l)));
  const depthIn = floor ? RACK_REFERENCE.floor.depthIn : fullDepth ? 19 : RACK_REFERENCE.wall.depthIn;
  // Simulate a roomy rack first. A trial fit in a small rack can silently
  // collapse optional spaces, so measure the full layout before sizing.
  const doc: RackDoc = {
    version: 1,
    rack: { id: 'estimate', name: 'Estimate', type: floor ? 'floor' : 'wall', heightU: MAX_HEIGHT_U, depthIn },
    devices: [],
  };
  const specs = new Map<string, DeviceSpec>();
  const issues = new Set<string>();
  let devices = 0;
  const add = (sku: string, ru: number, n: number, profile?: typeof starters[number]) => {
    specs.set(sku, {
      id: sku,
      model: profile?.model ?? (sku === port ? 'Sonos Port' : sku),
      manufacturer: profile?.manufacturer ?? (sku === shelf ? 'Strong' : null),
      ru,
      category: profile?.category ?? (proASizes.has(sku) || lea.has(sku) ? 'amplifier' : null),
      width: profile?.width ?? (sku === singleRadio || sku === port || /^(?:C4-CORE1|PROA125\.4)$/.test(sku) ? 'half' : 'full'),
      depthIn: profile?.depthIn ?? (lea.has(sku) ? 14.25 : radio.has(sku) ? 5.98 : sku === port ? 5.43 :
        sku === shelf ? 14.76 : receiver.test(sku) ? 13.4 : null),
      weightLb: profile?.weightLb ?? null,
      watts: profile?.watts ?? null,
      btuOverride: null,
      poeDrawW: null,
      poeBudgetW: null,
      networkPorts: null,
      outletCount: null,
    });
    if (sku !== shelf && profile?.category !== 'accessories') devices += n;
    for (let i = 0; i < n && doc.devices.length < MAX_HEIGHT_U; i++)
      doc.devices.push({ id: String(doc.devices.length), modelId: sku, name: sku, uBottom: 1 });
  };
  let displays = 0;
  let panels = 0;
  let power = 0;
  for (const line of lines) {
    if (line.quantity <= 0) continue;
    const sku = key(line);
    const ru = rackUnits.get(sku);
    const kind = sonosProduct(line);
    const profile = kind ? sonosProfiles.get(kind) :
      sku === shortShelf ? starters.find(d => d.model === shortShelf) : undefined;
    if (receiver.test(sku)) add(sku, 4, line.quantity);
    else if (profile?.ru) add(profile.model, profile.ru, line.quantity, profile);
    else if (standardShelf(line)) add(shelf, 2, line.quantity);
    else if (ru) {
      add(sku, ru, line.quantity);
      if (isPower(sku)) power += line.quantity;
    } else if (sku === 'WB-800-FP') displays += line.quantity;
    else if (sku === 'RP1U-BLANK-CE') panels += line.quantity;
    else if (
      /^(?:AN-\d+-(?:RT|SW)|UNVR|WB-\d+-IPVM|C4-CORE|PROA125|(?:DEN-)?AVR-|SR-SHELF)/.test(sku) ||
      (/\b(?:amplifier|receiver|rack[ -]?mount(?:able)?|rack shelf|patch panel|UPS)\b/i.test(line.name ?? '') &&
        !frames.has(sku) && !floorFrames.some((f) => f.sku === sku))
    )
      issues.add('Missing rack size or placement for ' + sku + '.');
  }
  if (!power && options.existingPower) {
    issues.add('Existing WattBox model needed to reserve its rear mounting space.');
  }
  if (displays > power) issues.add('WattBox displays exceed the available compatible power units.');
  const layout = arrangeRack(
    doc,
    specs,
    {
      ...PROTECH_SETTINGS,
      reservePercent: 20,
      brandPanel: !!options.customPanel || !!panels,
      wattBoxDisplay: false,
    },
    {},
  );
  if (layout.unplaced.length || devices > MAX_HEIGHT_U) issues.add('Equipment exceeds one standard rack.');
  // Count priced displays independently (power units may outnumber displays).
  let occupied = rackTotals({ ...doc, devices: layout.devices }, specs).ruUsed + displays;
  if (!devices) occupied += Math.max(Number(!!options.customPanel), panels);
  else occupied += Math.max(0, panels - 1);
  let shelves = 0;
  const sourceShelves = new Map<string, number>();
  let vents = 0;
  let vents2 = 0;
  for (const item of layout.devices) {
    const model = placementSpec(specs, item.modelId)?.model;
    // Only generated 2U shelves remain to be supplied. A quoted shelf
    // already used by the layout carries its original model id.
    if (model === 'SR-SHELF-FIXED-2U' && item.modelId !== model) shelves++;
    if ((model === 'SR-SHELF-FIXED-1U' || model === 'SR-SHELF-FIXED-1U-9D') && item.modelId !== model &&
        layout.devices.some(d => d.shelfId === item.id && d.modelId === port))
      sourceShelves.set(model, (sourceShelves.get(model) ?? 0)+1);
    if (model === 'SR-VENT-1U') vents++;
    if (model === 'SR-VENT-2U') vents2++;
  }
  // Rack Builder suggests ventilation. A specifically requested panel
  // is already in the order. Do not charge an additional layout on top
  // of it. Keep any larger spacing requirement in the capacity check.
  const ordered = lines.filter(l => /^SR-VENT-[12]U$/.test(key(l)) && l.quantity > 0);
  const ventU = vents + 2 * vents2;
  const orderedU = ordered.reduce((n,l) => n + (key(l) === 'SR-VENT-2U' ? 2 : 1) * l.quantity, 0);
  occupied += Math.max(0, orderedU - ventU);
  const minU = Math.ceil((occupied * 5) / 4);
  // Only receiver shelves feed automatic hardware selection. Sonos support
  // is sized here but remains a recommendation until confirmed on the job.
  shelves = Math.max(0, shelves - (floor?.included ?? 0) - ampShelves);
  vents2 = Math.max(0, vents2 - (floor?.included ?? 0));
  if (options.useTwoUnitVents === false) {
    vents += vents2 * 2;
    vents2 = 0;
  }
  const checkVents = orderedU > 0 && (ordered.filter(l => key(l) === 'SR-VENT-1U').reduce((n,l) => n+l.quantity,0) !== vents ||
    ordered.filter(l => key(l) === 'SR-VENT-2U').reduce((n,l) => n+l.quantity,0) !== vents2);
  if (orderedU) vents = vents2 = 0;
  const requestedU = requested?.match(/\b(\d+)\s*U\b/)?.[1];
  const choices = floor ? new Map([[floor.sku, floor.u]]) : frames;
  const frame = [...choices].find(
    ([sku, u]) =>
      (floor || !(fullDepth || options.enclosed) || sku.startsWith('SR-WMS-')) &&
      (!requested || requested === sku || (requestedU === String(u) && !requested.includes('-'))) && u >= minU,
  );
  if (!frame)
    issues.add(
      `Need at least ${minU}U to keep 20% empty. ${requested ? 'Requested rack does not qualify.' : 'Select a larger enclosure.'}`,
    );
  const selected = issues.size ? null : frame;
  if (checkVents) issues.add('Check the requested vent panels (' + orderedU + 'U) against the planned spacing (' + ventU + 'U).');
  // Removable front covers are a parts recommendation only. Never increase
  // the enclosure or add unapproved hardware to a priced consultation.
  const spare = selected ? selected[1] - occupied : 0;
  const covers = selected && devices ? ' Removable covers · ' + (spare % 2) + ' × 1U and ' +
    Math.floor(spare / 2) + ' × 2U. Check included and quoted stock first.' : '';
  const summary = selected
    ? `Rack · ${occupied}/${selected[1]}U occupied including ${Math.max(ventU, orderedU)}U ${checkVents ? 'reserved for ventilation' : 'of vents'}. ${selected[1] - occupied}U empty (${Math.floor((100 * (selected[1] - occupied)) / selected[1])}%).` + covers
    : `Rack · ${occupied}U known, including ventilation. At least ${minU}U required with 20% empty.`;
  return { sku: selected?.[0] ?? null, devices, occupied, shelves, sourceShelves, vents, vents2, summary, issues: [...issues] };
}
