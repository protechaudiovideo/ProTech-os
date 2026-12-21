import { arrangeRack, placementSpec, PROTECH_SETTINGS } from '@shared/rack-placement';
import { MAX_HEIGHT_U, rackTotals, type DeviceSpec, type RackDoc } from '@shared/rackbuilder-rules';

type Item = { sku: string; quantity: number; name?: string };
const key = (line: Item) => line.sku.trim().toUpperCase();
const isPower = (sku: string) => /^WB-800-IPVM-(6|12)$/.test(sku);

// Snap One Araknis 220 Switches, pp. 1-3. All copper ports support 30 W
// 802.3at, subject to the shared budget. Match shared/rack-wiring.ts.
// https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Networking/Cutsheets/AN-220-SW-R-16-POE_Compare.pdf
// https://www.snapav.com/dx/api/dam/v1/collections/8f4e6cee-8bea-4c66-8333-cbd19114b123/items/15e0d816-c8af-49b8-b518-b168f58884b0/renditions/180b1421-9481-484b-ac7b-f5b5a67e3b9e?binary=true#page=3
// The separate SFP cages are not free copper ports or assumed uplinks.
const switches = [
  { sku: 'AN-220-SW-R-16-POE', ports: 16, watts: 130 },
  { sku: 'AN-220-SW-R-24-POE', ports: 24, watts: 190 },
];

// Published PoE draw (hundredths of watts). No AP pass-through assumed.
// Snap One product specifications, "PoE Consumption" for the exact AP
// https://www.snapav.com/shop/en/snapav/access-points/an-520-ap-o
// https://www.snapav.com/shop/en/snapav/an-520-ap-i
// https://www.snapav.com/shop/en/snapav/an-320-ap-i
// https://www.snapav.com/shop/en/snapav/access-points/an-820-ap-i
// https://www.snapav.com/shop/en/snapav/an-530-ap-i
// https://techspecs.ui.com/unifi/physical-security/uvc-g6-turret
// https://techspecs.ui.com/unifi/physical-security/uvc-g6-pro-turret
// https://techspecs.ui.com/unifi/door-access/uvc-g6-entry
const field = new Map([
  ['AN-320-AP-I', 1528],
  ['AN-520-AP-I', 1528],
  ['AN-520-AP-O', 1528],
  ['AN-820-AP-I', 2522],
  ['AN-530-AP-I', 2856],
  ['UVC-G6-TURRET-W', 1250],
  ['UVC-G6-TURRET-B', 1250],
  ['UVC-G6-TURRET', 1250],
  ['UVC-G6-PRO-TURRET', 1500],
  ['UVC-G6-ENTRY', 1600],
]);
const fieldWatts = (s: string) =>
  // https://www.control4.com/docs/product/t4-touchscreen-in-wall/dealer-installation-guide/english/latest/
  /^C4-T4IW(?:8|10)-(?:WH|BL)$/.test(s) ? 1300 : field.get(s);

// Use one LAN port per device, even for models that offer daisy chaining.
// Controllers in the powered rack use AC. An uplink to the router is counted
// once, whether the router is being supplied or is already installed.
const wired = /^(?:UNVR|C4-CORE(?:1|3|5|-LITE-(?:TS-)?V-BL)|PROA125\.4|SONOS-(?:AMP|PORT)|OVRC-300-PRO)$/;
const unsupportedPoe = /^(?:AN-\d+-AP-|UVC-|UAP-|C4-T4IW|U[67]-)/;
type SwitchOptions = { extraDrops?: number; requested?: string; wattBox?: boolean };

export function switchCapacity(lines: readonly Item[], options: SwitchOptions = {}) {
  const issues = new Set<string>();
  let poePorts = 0;
  let draw = 0;
  let lan = 0;
  let hasPower = false;
  for (const line of lines) {
    const sku = key(line);
    const n = line.quantity;
    if (n <= 0) continue;
    const watts = fieldWatts(sku);
    const name = line.name ?? '';
    if (watts !== undefined) {
      draw += watts * n;
      poePorts += n;
      if (sku === 'AN-530-AP-I')
        issues.add('AN-530-AP-I needs 60 W 802.3bt for full operation. The 220 series only offers 30 W PoE+.');
    } else if (wired.test(sku) || isPower(sku)) {
      lan += n;
      hasPower ||= isPower(sku);
    } else if (
      unsupportedPoe.test(sku) ||
      (/\bPoE\b/i.test(name) && !/switch|injector|splitter|adapter|cable|mount/i.test(name))
    ) {
      poePorts += n;
      issues.add('Missing PoE specification for ' + sku + '.');
    }
  }
  if (options.wattBox && !hasPower) lan++;
  const extra = Math.max(0, Math.ceil(options.extraDrops ?? 0));
  const ports = lan + poePorts + extra + 1;
  const poeWatts = draw / 100;
  // Planning allowance, not a manufacturer rating. Round up to cents of a
  // watt and compare against the aggregate power budget before selecting.
  const budgetWatts = Math.ceil((draw * 12) / 10) / 100;
  const requested = options.requested?.trim() ?? '';
  const exact = switches.find((s) => s.sku === requested.toUpperCase());
  const requestedPorts =
    exact?.ports ?? Number(requested.match(/\b(\d+)[ -]*ports?\b/i)?.[1] ?? requested.match(/^(16|24)$/)?.[1] ?? 0);
  const candidate = switches.find(
    (s) => (!requestedPorts || requestedPorts === s.ports) && s.ports >= ports && s.watts >= budgetWatts,
  );
  if (/\bnon[ -]?poe\b/i.test(requested) || (!exact && /\bAN-\d+-SW-/i.test(requested)))
    issues.add('The specified switch is outside the supported Araknis 220 PoE+ models.');
  if (!candidate)
    issues.add(
      `Need ${ports} ports and ${budgetWatts} W PoE budget. ${requestedPorts ? 'The requested ' + requestedPorts + '-port model' : 'One standard 220 switch'} cannot cover this design.`,
    );
  const selected = issues.size ? null : candidate;
  const summary =
    `Network · ${ports}${selected ? '/' + selected.ports : ''} ports (${poePorts} PoE, ${lan} LAN, ${extra} extra drops, 1 uplink). ` +
    `Known PoE ${poeWatts} W, ${budgetWatts}${selected ? '/' + selected.watts : ''} W with 20% allowance.`;
  return { sku: selected?.sku ?? null, ports, poeWatts, budgetWatts, poePorts, summary, issues: [...issues] };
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
const rackUnits = new Map([
  ['AN-220-RT', 1],
  ...switches.map(({ sku }) => [sku, 1] as const),
  ['AN-110-SW-R-16', 1],
  ['AN-110-SW-R-24', 1],
  ['UNVR', 1],
  ['WB-800-IPVM-6', 1],
  ['WB-800-IPVM-12', 2],
  ['C4-CORE1', 1],
  ['C4-CORE3', 1],
  ['C4-CORE5', 1],
  ['PROA125.4', 1],
]);
const frames = new Map([
  ['0E-WMR8RMS', 8],
  ['SR-WM-10U', 10],
  ['SR-WMS-12U', 12],
  ['SR-WMS-18U', 18],
]);
type RackOptions = { customPanel?: boolean; existingPower?: boolean; requested?: string; useTwoUnitVents?: boolean };

export function rackCapacity(lines: readonly Item[], options: RackOptions = {}) {
  // Simulate a roomy wall rack first. A trial fit in a small rack can silently
  // collapse optional spaces, so measure the full layout before sizing.
  const doc: RackDoc = {
    version: 1,
    rack: { id: 'estimate', name: 'Estimate', type: 'wall', heightU: MAX_HEIGHT_U, depthIn: 14 },
    devices: [],
  };
  const specs = new Map<string, DeviceSpec>();
  const issues = new Set<string>();
  let devices = 0;
  const add = (sku: string, ru: number, n: number) => {
    specs.set(sku, {
      id: sku,
      model: sku,
      manufacturer: null,
      ru,
      category: sku === 'PROA125.4' ? 'amplifier' : null,
      width: /^(?:C4-CORE[13]|PROA125\.4)$/.test(sku) ? 'half' : 'full',
      depthIn: null,
      weightLb: null,
      watts: null,
      btuOverride: null,
      poeDrawW: null,
      poeBudgetW: null,
      networkPorts: null,
      outletCount: null,
    });
    devices += n;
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
    if (ru) {
      add(sku, ru, line.quantity);
      if (isPower(sku)) power += line.quantity;
    } else if (sku === 'WB-800-FP') displays += line.quantity;
    else if (sku === 'RP1U-BLANK-CE') panels += line.quantity;
    else if (
      /^(?:AN-\d+-(?:RT|SW)|UNVR|WB-\d+-IPVM|C4-CORE|PROA125|AVR-|SR-SHELF)/.test(sku) ||
      (/\b(?:amplifier|receiver|rack[ -]?mount(?:able)?|rack shelf|patch panel|UPS)\b/i.test(line.name ?? '') &&
        !frames.has(sku))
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
  if (layout.unplaced.length || devices > MAX_HEIGHT_U) issues.add('Equipment exceeds one standard wall rack.');
  // Count priced displays independently (power units may outnumber displays).
  let occupied = rackTotals({ ...doc, devices: layout.devices }, specs).ruUsed + displays;
  if (!devices) occupied += Math.max(Number(!!options.customPanel), panels);
  else occupied += Math.max(0, panels - 1);
  let vents = 0;
  let vents2 = 0;
  for (const item of layout.devices) {
    const model = placementSpec(specs, item.modelId)?.model;
    if (model === 'SR-VENT-1U') vents++;
    if (model === 'SR-VENT-2U') {
      if (options.useTwoUnitVents === false) vents += 2;
      else vents2++;
    }
  }
  const minU = Math.ceil((occupied * 5) / 4);
  const requested = options.requested?.trim().toUpperCase();
  const requestedU = requested?.match(/\b(\d+)\s*U\b/)?.[1];
  const frame = [...frames].find(
    ([sku, u]) =>
      (!requested || requested === sku || (requestedU === String(u) && !requested.includes('-'))) && u >= minU,
  );
  if (!frame)
    issues.add(
      `Need at least ${minU}U to keep 20% empty. ${requested ? 'Requested rack does not qualify.' : 'Select a larger enclosure.'}`,
    );
  const selected = issues.size ? null : frame;
  const summary = selected
    ? `Rack · ${occupied}/${selected[1]}U occupied including ${vents + 2 * vents2}U of vents. ${selected[1] - occupied}U empty (${Math.floor((100 * (selected[1] - occupied)) / selected[1])}%).`
    : `Rack · ${occupied}U known, including ventilation. At least ${minU}U required with 20% empty.`;
  return { sku: selected?.[0] ?? null, devices, occupied, vents, vents2, summary, issues: [...issues] };
}
