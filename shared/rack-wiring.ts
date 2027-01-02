// One versioned set of assignments for the technician view, printed maps and cable labels.
import { carryWiringPaths, panelSockets, type WiringPath } from './wiring-paths';
import { hardwareFor } from './network-hardware';
import { networkConnectors } from './network-connectors';
import { sonosProduct } from './rack-placement';
import type { DeviceSpec, RackDoc } from './rackbuilder-rules';

export interface RackEndpoint {
  portEvidence?:import('./signal-types').PortEvidence;
  sku?: string;
  speaker?: { impedance: string | null; low: boolean; distributed: boolean; sub: boolean; taps:string[] };
  assignedNetwork?: boolean;
  networkUplink?: number;
  networkClients?: { number: number; sourceKey: string; label: string; watts: number; injector?: string }[];
  sourceKey: string;
  name: string;
  location: string | null;
  manufacturer: string | null;
  model: string;
  category: string | null;
  poeDrawW: number | null;
  system?: string | null;
}
export { panelSockets };
export interface NetworkClient {
  sourceKey: string;
  label: string;
  watts?: number;
  estimate?: boolean;
  poeRequired?: boolean;
  camera?: boolean;
  accessPoint?: boolean;
}
export interface NetworkSkip { sourceKey: string; label: string; reason: string }
export interface WiringSocket {
  medium?: 'sfp' | 'sfp+' | 'sfp28';
  interconnect?: 'gateway' | 'switch';
  downstream?: boolean;
  pairedDeviceId?: string;
  pairedNumber?: number;
  pairedPort?: string;
  endpointPort?: string;
  /** Retired installer instruction. Never emit this as a current patch note. */
  previousLabel?: string;
  manual?: boolean;
  note?: string;
  poeRequired?: boolean;
  path?: WiringPath;
  number: number;
  label: string;
  /** Current generated name, present only when an editor supplied a custom label. */
  autoLabel?: string;
  /** The project item and unit (or placement for rack-only additions). Absent for spares and unpaired uplinks. */
  sourceKey?: string;
  reserved?: boolean;
  poeMaxW?: number;
  watts?: number;
  estimate?: boolean;
}
export interface WiringPanel {
  /** Upstream termination as recorded by the installer. Shared by this panel's sockets. */
  feed?: string;
  deviceId: string;
  sourceKey: string;
  name: string;
  kind: 'power' | 'network';
  layout: 'wb12' | 'wb6' | 'wb8' | 'linear' | 'paired' | 'schematic';
  /** Copper ports or AC outlets. Keep dedicated cages separate for face drawings. */
  sockets: WiringSocket[];
  sfpSockets?: WiringSocket[];
  budgetW: number | null;
  usedW: number;
  cameraOnly?: boolean;
  faceplate?: string;
  sfp?: number;
  face?: 'Front' | 'Rear';
}
export interface WiringPlan {
  cat6Colors?: {camera?:string; accessPoint?:string};
  network?: import('./network-ports').NetworkMap;
  networkClients?: NetworkClient[];
  networkSkips?: NetworkSkip[];
  signals?: import('./signal-types').SignalPlan;
  panels: WiringPanel[];
  warnings: string[];
}
export interface NetworkReservations {
  sourceKeys: ReadonlySet<string>;
  sockets: { deviceId: string; number: number; watts?: number }[];
}

// WB-800-FP quick start guide p. 4. ACC is a control cable, not an Ethernet connection.
// The 12-outlet PDU has an extra unprotected accessory receptacle on the opposite face.
export function faceplateNote(p: WiringPanel) {
  if (!p.faceplate) return '';
  return p.faceplate + ' · Green jack to ACC' + (p.layout === 'wb12' ? ' · Unprotected accessory AC outlet' : '');
}

export function loadSummary(panel: WiringPanel) {
  const power = panel.kind === 'power';
  const estimate = panel.sockets.some(s => s.estimate);
  const value = Math.round(panel.usedW * 10) / 10;
  // Incomplete AC ratings are a lower bound, never an estimate of zero.
  const load = power && estimate ? value ? value + ' W known' : 'load unknown'
    : (estimate ? '≈ ' : '') + value + ' W';
  return (power ? 'AC ' : 'PoE ') + load + (panel.budgetW != null ? ' / ' + panel.budgetW + ' W' : '');
}

export function socketName(panel: WiringPanel, socket: WiringSocket) {
  return (socket.medium ? socket.medium.toUpperCase() + ' ' : panel.kind === 'power' ? 'Outlet ' : 'Port ') + socket.number;
}

// Ordered by vertical rows for the phone and PDF. Keep the schedule in ascending numeric order.
export function socketRows(panel: WiringPanel): WiringSocket[][] {
  const { sockets, layout } = panel;
  if (layout === 'wb8') return [[...sockets].reverse()];
  if (layout === 'linear') return [sockets];
  if (layout === 'paired') return [sockets.filter(s => s.number % 2), sockets.filter(s => !(s.number % 2))];
  const width = layout === 'wb12' || layout === 'wb6' ? 6 : panel.kind === 'power' ? 8 : 12;
  return Array.from({ length: Math.ceil(sockets.length / width) }, (_, i) => sockets.slice(i * width, (i + 1) * width));
}

type Unit = {
  sourceKey: string; label: string; text: string; location: string | null;
  endpoint?: RackEndpoint; spec?: DeviceSpec; deviceId?: string; u?: number; connection?: Connection;
};
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const camera = /\b(?:cam(?:era)?s?|turret|bullet|dome|ptz)\b/i;
const accessPoint = /\b(?:access points?|wap|u[67][ -](?:pro|lite|long range|lr|mesh|outdoor|in.wall))\b/i;
const recorder = /\b(?:nvr|network video recorder|unvr|dvr)\b/i;
const router = /\b(?:router|dream machine|cloud gateway|udm|an-\d+-rt)\b/i;
const tv = /\b(?:tvs?|televisions?|oled|qled|smarttv)\b/i;
const accessory = /\b(?:mounts?|brackets?|stands?|tsc-710t-g3|lacing (?:l )?bars?|custom panels?|tv frames?|back ?box|junction box|housings?|remotes?|trim|adapters?|cords?|cables?|connectors?|injectors?|patch panels?|keystones?|shel(?:f|ves)|vent(?:ed)?|blanks?|fillers?|rack kit|rack screws|brand(?:ed)? panel|wall plates?|faceplates?|drivers?|software|weather shields?|dust covers?|skins?|trim kits?)\b|\bWB-800-FP\b|\bSR-(SHELF|VENT)/i;
const isSwitch = (t: string) => /\b(?:switch(?:es)?|an-\d+-sw|usw|ams-1816p|network switch|tl-sg\d+)\b/i.test(t) && !/\b(?:lighting|lutron|hdmi|matrix|dimmer|selector|toggle)\b/i.test(t);
const isBattery = (t: string) => /\b(?:ups|battery (?:backup|pack)|OR500LCDRM1U)\b/i.test(t);
const isPdu = (t: string) => /\b(?:pdu|power strip|power conditioner|power distribution|surge protect(?:or|ion)|wattbox|wb-\d+)\b/i.test(t) && !isBattery(t);
// A rack-mount switch is active. A rack mount for a switch is just the frame.
// OvrC includes its lifetime license with this physical hub.
const isPassive = (raw: string) => {
  const t = /\bOVRC-300-PRO\b/i.test(raw) && /\bhub\b/i.test(raw) ? raw.replace(/\blifetime license\b/gi, '') : raw;
  return accessory.test(t.replace(/\brack[ -]mount\b/gi, 'rackmount')) ||
    /\b(?:rack[ -]?mount (?:for|kit)|sr1ubrush|rk-bgp1u|sr-blnk|rack panel|display panel|wall rack|floor rack|patch|passive|speaker wire|prewire|labor|licen[cs]e)\b/i.test(t) ||
    /\b(?:WP-BPP-24|RK-BGP1U|SR-BLNK-[13]U|RP1U-BLANK-CE|C4-CORE1-RMK|Middle Atlantic (?:accessories )?U1)\b/i.test(t);
};

// A named conferencing device can be a LAN client even if it has two jacks
// (redundancy on a Core Nano) or calls itself a switch (an HDMI matrix).
interface Connection {
  label: string;
  poe?: boolean;
  poeW?: number;
  acW?: number;
  review?: string;
  skipLan?: boolean;
  noPatch?: string;
}

function connectionFor(t: string): Connection | undefined {
  // Control4 T4 Tabletop installation guide, p. 2. The Wi-Fi tabletop station
  // and the wired in-wall T4 are different hardware.
  if (/\b(?:C4-T4T(?:8|10)|842822047470|(?:Control4\s+)?T4(?: Series)? Table[ -]?Top Touchscreen)\b/i.test(t))
    return { label: 'Control4 T4', skipLan: true, noPatch: 'Tabletop touchscreen uses Wi-Fi.' };
  // https://www.snapav.com/shop/en/snapav/control4%C2%AE-t5-series-in-wall-touchscreen-c4-t5iw8-a
  if (/\b(?:C4-T5IW(?:8|11)|Control4 T5(?: Series)? In[ -]?Wall Touchscreen)\b/i.test(t))
    return { label: 'Control4 T5', poeW: 13 };
  // https://assets.lutron.com/a/documents/3691297_eng.pdf, p. 2 (maximum, not typical).
  if (/\b(?:RR-PROC3|RadioRA\s*3 Processor)\b/i.test(t))
    return { label: 'Lutron RadioRA 3 Processor', poeW: 4 };
  // Resideo PROSIXC2W carries security zones over SiX, not Ethernet.
  if (/\b(?:PROSIXC2W|Hardwired-to-SiX Wireless Converter)\b/i.test(t))
    return { label: 'Resideo converter', skipLan: true, noPatch: 'Alarm wiring to SiX wireless.' };
  // The OREI control jack is the only LAN client. CAT/HDBaseT outputs go to the receivers.
  if (/\b(?:UHD48-EX230-K|UHD44-EXB400R-K)\b/i.test(t)) return { label: 'OREI HDMI Matrix' };
  if (/\b(?:MC-TX1|MC-RX1)\b/i.test(t)) return {
    label: /\bMC-TX1\b/i.test(t) ? 'Just Add Power Encoder' : 'Just Add Power Decoder', poeW: 15.4,
  };
  if (/\b(?:OVRC-300-PRO|MRX-5)\b/i.test(t)) return { label: /OVRC-300-PRO/i.test(t) ? 'OvrC Pro Hub' : 'URC MRX-5' };
  if (/\b(?:X32 RACK|XR18)\b/i.test(t)) return { label: /XR18/i.test(t) ? 'Behringer XR18' : 'Behringer X32 Rack' };
  if (/\b(?:UCI|S33)\b/i.test(t) && /\b(?:ARRIS|UniFi|Ubiquiti)\b/i.test(t)) return {
    label: /\bUCI\b/i.test(t) ? 'UniFi Cable Modem' : 'ARRIS Cable Modem', skipLan: true,
    review: 'connect the modem to the router WAN.',
  };
  if (/\bFios TV One\b/i.test(t)) return {
    label: /\bFios TV One Mini\b/i.test(t) ? 'Verizon Fios TV One Mini' : 'Verizon Fios TV One',
    skipLan: true, review: 'verify the set-top box connection before assigning a port.',
  };
  // Q-SYS NC-110 FAQ and Shure MXA710 user guide list maximum input draw.
  // Reserve the PSE class allowance where Q-SYS only publishes the PoE class.
  if (/\bNC-110\b/i.test(t)) return { label: 'QSC Conference Camera', poeW: 6.5 };
  if (/\bMXA710\b/i.test(t)) return { label: 'Shure Array Microphone', poeW: 10 };
  if (/\bTSC-70-G3\b/i.test(t)) return { label: 'QSC 7" Touchscreen', poeW: 15.4 };
  if (/\b(?:TSC-101-G3|FG-901373-00)\b/i.test(t)) return { label: 'QSC 10" Touchscreen', poeW: 30 };
  if (/\bcore[ -]nano\b/i.test(t)) return { label: 'QSC Core Nano' };
  if (/\bAC-MX-42\b/i.test(t)) return { label: 'AVPro Edge HDMI Matrix' };
  if (/\bPROA250\.1\b/i.test(t)) return { label: 'Origin PROA250.1 Amplifier' };
  if (/\bIP2IR\b/i.test(t)) return { label: 'Global Caché IR Converter', poe: /\bIP2IR-P\b/i.test(t) };
  if (/\bClickShare C-10\b/i.test(t)) return { label: 'Barco ClickShare C-10', acW: 24 };
  if (/\b(?:mini[ -]?pc|nuc13anhi5)\b/i.test(t)) return {
    label: 'Mini PC',
    review: /\b(?:g5s|nuc13anhi5|ethernet|wired|lan)\b/i.test(t) ? undefined : 'confirm this model has Ethernet.',
  };
  // A product supporting both Wi-Fi and Ethernet does not confirm the cable run.
  if (/\bWB-250-IPW-2\b/i.test(t)) return {
    label: 'WattBox 250', skipLan: true, review: 'confirm device location and Wi-Fi or wired service. No port assigned.',
  };
  if (/\bXfinity\b/i.test(t) && /\bX1\b/i.test(t)) return {
    label: 'Xfinity X1 TV Box', skipLan: true, review: 'confirm the box model and service connection. No port assigned.',
  };
  // HDBaseT uses a direct cable and one power adapter at either end.
  if (/\bB-540-EXT-70-SLIM\b/i.test(t)) return {
    label: 'Binary HDBaseT Extender', skipLan: true, review: 'confirm which end supplies power.',
  };
}

function readableName(text: string, vendor: string | null, name: string, location: string | null) {
  const brand = clean(vendor).replace(/\s+(networks|electronics|surveillance)$/i, '') ||
    text.match(/\b(?:Araknis|Samsung|Sony|Hisense|LG|TCL|Luma|UniFi)\b/i)?.[0] || '';
  const branded = (kind: string) => brand ? brand + ' ' + kind : kind;
  if (recorder.test(text)) return branded('NVR');
  if (/\bapple[ -]tv\b/i.test(text)) return 'Apple TV';
  if (camera.test(text)) return 'Camera';
  if (accessPoint.test(text)) return 'Access Point';
  if (tv.test(text)) return branded('TV');
  if (isSwitch(text) && !isPdu(text)) return branded('Switch');
  if (router.test(text)) return branded('Router');
  if (isBattery(text)) return branded('UPS');
  if (/\b(?:wattbox|wb-\d+)\b/i.test(text)) return 'WattBox';
  const core = text.match(/\b(?:c4-)?core[ -]?(1|3|5|lite)\b/i);
  if (core) return 'Control4 CORE ' + core[1].toUpperCase();
  const base = clean(name).replace(/[–—]/g, '-');
  if (location && base.toLowerCase().endsWith(' - ' + location.toLowerCase())) return base.slice(0, -location.length - 3);
  return brand && !base.toLowerCase().includes(brand.toLowerCase()) ? branded(base) : base;
}

function inventory(doc: RackDoc, specs: Map<string, DeviceSpec>, endpoints: RackEndpoint[]) {
  const byKey = new Map(endpoints.map(e => [e.sourceKey, e]));
  const units: Unit[] = [];
  const passive = new Set<string>();
  const add = (sourceKey: string, endpoint?: RackEndpoint, spec?: DeviceSpec, deviceId?: string, u?: number, fallback?: string) => {
    // The mount and amplifier have distinct project lines but only the amplifier is wired.
    const kind = sonosProduct(spec ?? endpoint ?? { name: fallback });
    const namedArea = endpoint?.name.match(/^(?:cam(?:era)?|(?:[a-z]+ )?tv|access point) +[-–—] +(.+)$/i)?.[1];
    const location = clean(endpoint?.location) || clean(namedArea) || (deviceId ? doc.rack.name : null);
    const text = [spec?.manufacturer, spec?.category, spec?.model, endpoint?.manufacturer, endpoint?.model, endpoint?.sku, endpoint?.category, endpoint?.name, fallback].filter(Boolean).join(' ');
    if (isPassive(text) || kind === 'singleMount' || kind === 'dualMount' || kind === 'multiMount' ||
        (spec?.category === 'accessories' && spec.watts === 0)) {
      passive.add(sourceKey);
      if (!/\bWB-800-FP\b/i.test(text)) return;
    }
    const name = clean(endpoint?.name) || clean(spec?.model) || clean(endpoint?.model) || fallback || 'Device';
    // Just Add Power MC-TX1_Rack_Spec.pdf, pp. 2–3. Each encoder has its
    // own 802.3af feed. Keep A's existing key, including any field edits.
    if (/\bMC-TX1-RACK\b/i.test(text)) {
      for (const id of ['A', 'B', 'C']) {
        const label = 'Just Add Power Encoder ' + id;
        units.push({ sourceKey: id === 'A' ? sourceKey : sourceKey + ':' + id, text, spec, deviceId, u,
          endpoint: id === 'A' ? endpoint : undefined, location, label: label + ' – ' + (location || 'Location needed'),
          connection: { label, poeW: 15.4 } });
      }
      return;
    }
    const connection = isPassive(text) ? undefined : connectionFor(text);
    const title = connection?.label ?? readableName(text, endpoint?.manufacturer || spec?.manufacturer || null, name, location);
    units.push({ sourceKey, connection, label: title + ' – ' + (location || 'Location needed'), text, location, endpoint, spec, deviceId, u });
  };
  for (const d of [...doc.devices].sort((a, b) => b.uBottom - a.uBottom ||
    (a.side ?? '').localeCompare(b.side ?? '') || (a.sourceKey ?? a.id).localeCompare(b.sourceKey ?? b.id))) {
    const key = d.sourceKey || 'placement:' + d.id;
    add(key, byKey.get(key), specs.get(d.modelId), d.id, d.uBottom, d.name);
    byKey.delete(key);
  }
  for (const e of byKey.values()) add(e.sourceKey, e);
  const groups = new Map<string, Unit[]>();
  for (const u of units) {
    if (isPassive(u.text)) continue;
    const group = groups.get(u.label) ?? [];
    groups.set(u.label, group);
    group.push(u);
  }
  for (const group of groups.values()) if (group.length > 1) {
    group.sort((a, b) => a.sourceKey.localeCompare(b.sourceKey, 'en', { numeric: true }))
      .forEach((u, i) => { u.label += ' ' + (i + 1); });
  }
  return { units, passive };
}

interface Profile {
  count: number;
  budget: number | null;
  limit?: (n: number) => number;
  layout?: WiringPanel['layout'];
  sfp?: number;
  cameraOnly?: boolean;
  face?: WiringPanel['face'];
}

// Source diagrams: WattBox WB-800-IPVM-12 and -6 quick start guides (p. 2).
// Araknis AN-x20 Installation and Software Guide (pp. 7, 13) and 220 switch cutsheet.
// UniFi USW-16-POE / USW-Pro-24-POE quick start guides, Luma x20 PoE Specs & Planning.
// Channel count alone is never treated as the number of physical camera ports.
function knownProfile(text: string): Profile | undefined {
  const wb = text.match(/\bWB-800-IPVM-(12|6)\b/i);
  if (wb) return { count: +wb[1], budget: 1440, layout: wb[1] === '12' ? 'wb12' : 'wb6', face: 'Rear' };
  if (/\bWB-100-RSW-8\b/i.test(text)) return { count: 8, budget: null, layout: 'wb8', face: 'Rear' };
  if (/\bWB-250-IPW-2\b/i.test(text)) return { count: 2, budget: null };
  if (/\bWB-200-CE-4\b/i.test(text)) return { count: 4, budget: null };
  // Luxul AMS-1816P quick install pp. 3, 5. SFPs 17/18 share their
  // numbered copper ports, so neither counts as an additional uplink.
  if (/\bAMS-1816P\b/i.test(text)) return { count: 18, budget: 185, limit: n => n <= 16 ? 30 : 0, layout: 'paired', face: 'Rear' };
  // Araknis 210/310 switch manual p. 9. The compact unit has dedicated SFPs.
  if (/\bAN-210-SW-C-8-POE\b/i.test(text)) return { count: 8, budget: 65, limit: () => 30, layout: 'linear', sfp: 2, face: 'Rear' };
  const multiGig = text.match(/\bAN-620-SW-R-(8|24)-POE\b/i);
  if (multiGig) return { count: +multiGig[1], budget: multiGig[1] === '8' ? 240 : 720, limit: () => 60, sfp: 2, face: 'Rear' };
  const an = text.match(/\bAN-220-SW-([RF])-(8|16|24)-POE\b/i);
  if (an) return { count: +an[2], budget: an[2] === '8' ? 64 : an[2] === '16' ? 130 : 190, limit: () => 30, layout: 'paired', sfp: 2, face: an[1].toUpperCase() === 'R' ? 'Rear' : 'Front' };
  const legacy = text.match(/\bAN-210-SW-R-(8|16|24)-POE\b/i);
  if (legacy) return { count: +legacy[1], budget: legacy[1] === '8' ? 65 : legacy[1] === '16' ? 130 : 190, limit: () => 30, face: 'Rear' };
  const plain = text.match(/\bAN-110-SW-R-(8|16|24)\b/i);
  if (plain) return { count: +plain[1], budget: 0, limit: () => 0, face: 'Rear' };
  // UniFi PoE switch data sheet + USW-Pro quick starts. For Pro Max,
  // use the common PoE+ limit until the exact PoE++ bank is confirmed.
  const usw = text.match(/\bUSW-(?:(PRO-MAX|PRO)-)?(16|24|48)-POE\b/i);
  if (usw) {
    const count = +usw[2], family = usw[1]?.toUpperCase();
    const ports = { count, sfp: count === 48 ? 4 : 2, face: 'Front' as const };
    if (family === 'PRO-MAX' && count !== 16) return { ...ports, layout: count === 24 ? 'linear' : 'schematic', budget: count === 24 ? 400 : 720, limit: () => 30 };
    if (family === 'PRO' && count !== 16) return { ...ports, layout: count === 24 ? 'paired' : 'schematic', budget: count === 24 ? 400 : 600, limit: n => n > count - 8 ? 60 : 30 };
    if (!family) return { ...ports, layout: count === 16 ? 'paired' : 'schematic', budget: count === 16 ? 42 : count === 24 ? 95 : 195, limit: n => n <= (count === 16 ? 8 : count === 24 ? 16 : 32) ? 30 : 0 };
  }
  if (/\bLUM-221-NVR-8CH\b/i.test(text)) return { count: 8, budget: 120, limit: () => 15, cameraOnly: true, face: 'Rear' };
  return undefined;
}

function buildPanel(unit: Unit, warnings: Set<string>): WiringPanel | null {
  const { spec, text, sourceKey, deviceId } = unit;
  if (!deviceId || !spec || isPassive(text) || isBattery(text) || (unit.connection && !isPdu(text))) return null;
  let profile = knownProfile(text);
  const hw = hardwareFor(spec.model) ?? hardwareFor(unit.endpoint?.sku ?? '');
  if (hw?.kind === 'switch' && hw.feed === 'AC' && hw.ports) {
    const copper = hw.ports.filter(p => p.media === 'copper');
    profile = { ...profile, face: profile?.face ?? (hw.sku.startsWith('USW-') ? 'Front' : undefined),
      count: copper.length, budget: hw.budgets?.AC ?? null,
      limit: n => copper.find(p => p.number === n)?.watts ?? 0, sfp: hw.ports.length - copper.length };
  }
  const power = isPdu(text) || (spec.outletCount ?? 0) > 0;
  if (!power && !isSwitch(text) && !profile?.cameraOnly && !((spec.networkPorts ?? 0) > 1 && /networking/i.test(text) && !router.test(text) && !recorder.test(text))) return null;
  const brand = spec.manufacturer?.replace(/ Networks$/i, '');
  const name = 'U' + unit.u + ' · ' + (brand && !spec.model.toLowerCase().startsWith(brand.toLowerCase()) ? brand + ' ' : '') + spec.model;
  if (/\bAMS-1816P\b/i.test(text)) warnings.add(name + ' — ports 17 and 18 each support RJ45 or SFP. Use one connection per number.');
  const configured = power ? spec.outletCount : spec.networkPorts;
  const inferred = power
    ? text.match(/\b(\d{1,3})[ -]+(?:individually controlled (?:& metered )?)?outlets?\b/i)
    : text.match(/\b(\d{1,3})(?:\s*\+\s*\d+)?[ -]+(?:(?:rear|front) )?ports?\b/i);
  const count = profile?.count ?? configured ?? (inferred ? +inferred[1] : 0);
  if (profile && configured && configured !== profile.count) warnings.add(name + ' — catalog count differs from the model. Verify the installed unit.');
  if (!Number.isInteger(count) || count < 1 || count > 128) {
    warnings.add(name + ' — set the ' + (power ? 'outlet' : 'port') + ' count in Devices.');
    return null;
  }
  const configuredBudget = power ? spec.powerCapacityW : spec.poeBudgetW;
  const budgetW = profile?.budget != null && configuredBudget != null ? Math.min(profile.budget, configuredBudget) : profile?.budget ?? configuredBudget ?? null;
  const supportsPoe = (budgetW ?? 0) > 0 || (budgetW === null && /\bpoe\b/i.test(text) && !/\bnon[- ]?poe\b/i.test(text));
  if (!profile && !power && supportsPoe) warnings.add(name + ' — confirm PoE port numbers, limits and total budget against the installed switch.');
  if (!profile && !configured) warnings.add(name + ' — confirm the inferred socket count.');
  const sockets: WiringSocket[] = Array.from({ length: count }, (_, i) => {
    const number = i + 1;
    const poeMaxW = profile?.limit?.(number) ?? (supportsPoe ? 15 : 0);
    return { number, label: 'Spare', ...(!power && poeMaxW > 0 ? { poeMaxW } : {}) };
  });
  const cages = hw?.ports?.filter(port => port.media === 'fiber');
  const sfpSockets: WiringSocket[] = Array.from({ length: profile?.sfp ?? 0 }, (_, i) => {
    const port = cages?.[i];
    const rate = port ? Math.max(...port.rates) : /AN-620|USW-PRO/i.test(text) ? 10000 : 1000;
    return { number: port?.number ?? count + 1 + i, label: 'Spare', medium: rate >= 25000 ? 'sfp28' : rate >= 10000 ? 'sfp+' : 'sfp' };
  });
  return {
    deviceId, sourceKey, name, kind: power ? 'power' : 'network', layout: profile?.layout ?? 'schematic',
    cameraOnly: profile?.cameraOnly, face: profile?.face, sfp: profile?.sfp, sockets, ...(sfpSockets.length ? { sfpSockets } : {}), budgetW, usedW: 0,
  };
}

interface Request {
  unit: Unit;
  poe?: boolean;
  camera?: boolean;
  accessPoint?: boolean;
  watts?: number;
}
function networkRequest(unit: Unit): Request | null {
  const { text, spec, endpoint, connection } = unit;
  const poeInput = spec?.power?.basis === 'poe' ? spec.power.watts : null;
  if (connection) {
    if (connection.skipLan) return null;
    // A triple encoder's catalog power is for the entire chassis. Its three
    // independently wired connections each carry only their own allowance.
    const watts = /\bMC-TX1-RACK\b/i.test(text) ? connection.poeW :
      Math.max(endpoint?.poeDrawW ?? 0, spec?.poeDrawW ?? 0, connection.poeW ?? 0, poeInput ?? 0) || undefined;
    // Conference cameras connect to the AV network, never to a security recorder.
    return { unit, poe: connection.poe || !!watts, watts };
  }
  if (isPassive(text) || isBattery(text) || isSwitch(text) || router.test(text)) return null;
  // Ethernet surge pass-through does not represent a network endpoint.
  if (isPdu(text) && !/\b(?:ipvm|ipw|ip power|ip surge|managed|ovrc)\b/i.test(text) && !spec?.networkPorts) return null;
  const ap = accessPoint.test(text);
  const cam = !recorder.test(text) && camera.test(text);
  const rated = hardwareFor(endpoint?.sku ?? '') ?? hardwareFor(endpoint?.model ?? '') ?? hardwareFor(spec?.model ?? '');
  const configured = endpoint?.poeDrawW ?? spec?.poeDrawW ?? poeInput;
  const draw = rated?.kind === 'device' && rated.watts != null
    ? Math.max(configured ?? 0, rated.watts) : configured;
  const wired = /\b(?:wired|ethernet|poe|hardwired|lan|ipvm|ip camera)\b/i.test(text);
  if (!wired && !draw && /\b(?:doorbell|floodlight)\b/i.test(text)) return null;
  if (!ap && !wired && !draw && /\b(?:wi[ -]?fi|wireless|battery|wire[ -]?free|analog|coax|balun|cctv)\b/i.test(text)) return null;
  const poe = !!draw || (draw == null && (cam || ap || /\bpoe\b/i.test(text)));
  const supported = ap || cam || poe || wired || /\b(?:ipw|cp4|core 110f|smart hub|ea-rsp)\b/i.test(text) || tv.test(text) || recorder.test(text) ||
    /\b(?:airplay|streamer|roku|sonos|avr|denon|wb-800-ipvm|core[ -]?(?:1|3|5|lite)|touch[ -]?screen|network player)\b/i.test(text) ||
    (!!unit.deviceId && (spec?.networkPorts ?? 0) > 0);
  if (!supported) return null;
  return { unit, poe, camera: cam, accessPoint: ap, watts: poe && draw ? draw : undefined };
}

function networkClient(r: Request): NetworkClient {
  return {
    sourceKey: r.unit.sourceKey, label: r.unit.label, ...(r.camera && { camera: true }),
    ...(r.accessPoint && { accessPoint: true }),
    ...(r.poe && { poeRequired: true, watts: r.watts ?? 15, ...(r.watts == null && { estimate: true }) }),
  };
}

// Preserve explicit moves and field routes. Then satisfy PoE before restoring
// automatic LAN assignments, so adding a powered client can displace a player.
function allocate(panels: WiringPanel[], requests: Request[], kind: WiringPanel['kind'], warnings: Set<string>, previous?: WiringPlan) {
  if (requests.length && !panels.length) {
    warnings.add(kind === 'power' ? 'No PDU with a known outlet count for rack power.' : 'No switch with a known port count for wired devices.');
    return;
  }
  const old = new Map<string, { key: string; socket: WiringSocket }>();
  for (const p of previous?.panels ?? []) if (p.kind === kind) {
    for (const s of p.sockets) if (s.sourceKey && !s.reserved) old.set(s.sourceKey, { key: p.sourceKey, socket: s });
  }
  function connect(r: Request, p: WiringPanel, saved?: WiringSocket, dryOnly = false) {
    if (p.cameraOnly && !r.camera) return false;
    const load = r.watts ?? (r.poe ? 15 : 0);
    if (p.budgetW != null && p.usedW + load > p.budgetW + 1e-6) return false;
    const s = p.sockets.find(s => (!saved || s.number === saved.number) && (!dryOnly || !s.poeMaxW) && !s.sourceKey && !s.reserved && (!r.poe || (s.poeMaxW ?? 0) >= load));
    if (!s) return false;
    s.sourceKey = r.unit.sourceKey;
    s.label = r.unit.label;
    if (saved?.manual) s.manual = true;
    if (saved?.endpointPort) s.endpointPort = saved.endpointPort;
    if (r.poe) s.poeRequired = true;
    if (r.poe || kind === 'power') {
      s.watts = load;
      if (r.watts == null) s.estimate = true;
    }
    p.usedW = Math.round((p.usedW + load) * 1000) / 1000;
    if (!r.unit.location) warnings.add(s.label + ' — add the room or area.');
    return true;
  }
  const groups: Request[][] = [[], [], []];
  for (const r of requests) {
    const prior = old.get(r.unit.sourceKey)?.socket;
    groups[kind === 'power' || prior?.manual || prior?.path ? 0 : r.poe ? 1 : 2].push(r);
  }
  for (const group of groups) {
    const pending: Request[] = [];
    for (const r of group) {
      const saved = old.get(r.unit.sourceKey);
      const p = saved && panels.find(p => p.sourceKey === saved.key);
      if (saved && p && connect(r, p, saved.socket)) continue;
      if (saved) warnings.add(r.unit.label + ' — previous connection unavailable. Check the new assignment.');
      pending.push(r);
    }
    if (kind === 'network') pending.sort((a, b) => (b.watts ?? 0) - (a.watts ?? 0));
    for (const r of pending) {
      // Save powered copper for future access points and room controls,
      // including mixed banks within a single chassis.
      if (kind === 'network' && !r.poe && panels.some(p=>connect(r,p,undefined,true))) continue;
      if (!panels.some(p => connect(r, p))) {
        const problem = kind === 'power' ? 'no available outlet within load limits' : r.poe ? 'no available PoE port within budget' : 'no available network port';
        warnings.add(r.unit.label + ' — ' + problem + '.');
      }
    }
  }
  for (const p of panels) {
    if (kind === 'power' && p.budgetW == null) warnings.add(p.name + ' — confirm the maximum power rating.');
    if (p.sockets.some(s => s.estimate)) warnings.add(p.name + (kind === 'power'
      ? ' — some AC loads are unknown. Verify total draw before installation.'
      : ' — check PoE requirements. Unknown draws reserve 15 W each.'));
  }
}

// A WAP, NVR or other client never borrows a dedicated switch cage. A link
// between switches occupies two physical jacks but traces as one directed edge.
function interconnects(network: WiringPanel[], units: Unit[], warnings: Set<string>, previous?: WiringPlan) {
  const switches = network.filter(p => !p.cameraOnly);
  const gateways = units.filter(u => u.deviceId && router.test(u.text) && !isPassive(u.text));
  const bySource = new Map(units.map(u => [u.sourceKey, u]));
  const incoming = new Map<string, { source: Unit; number: number }[]>();
  for (const source of units) for (const client of source.endpoint?.networkClients ?? []) {
    const edges = incoming.get(client.sourceKey) ?? [];
    edges.push({ source, number: client.number });
    incoming.set(client.sourceKey, edges);
  }
  const prior = new Map(previous?.panels.filter(p => p.kind === 'network').map(p => [p.sourceKey, p]));
  const gateway = gateways.length === 1 ? gateways[0] : undefined;
  if (switches.length && gateways.length > 1) warnings.add('Multiple gateways — verify the upstream port before patching.');
  const open = (p: WiringPanel, s: WiringSocket) => {
    if (s.reserved || s.sourceKey || bySource.get(p.sourceKey)?.endpoint?.networkClients?.some(c => c.number === s.number)) return false;
    const old = prior.get(p.sourceKey);
    const saved = old && panelSockets(old).find(o => o.number === s.number);
    // A detached generated uplink is suppressed by the editor using its exact
    // old pair. Keep that pair stable until the editor applies replacements.
    if (saved?.manual && saved.interconnect) return true;
    return !saved?.manual && !saved?.path && !saved?.autoLabel;
  };
  const copper = (p: WiringPanel) => [...p.sockets].reverse().find(s => open(p,s));
  const cage = (p: WiringPanel) => p.sfpSockets?.find(s => open(p,s));
  const fixed = (p: WiringPanel) => {
    const endpoint = bySource.get(p.sourceKey)?.endpoint;
    const old = prior.get(p.sourceKey);
    const held = old && panelSockets(old).find(s => s.reserved && !s.downstream && !s.manual && (s.autoLabel || s.path || old.feed));
    return endpoint?.networkUplink ?? held?.number;
  };
  function reserve(p: WiringPanel, suggested?: WiringSocket) {
    const n = fixed(p);
    const s = n != null ? panelSockets(p).find(s => s.number === n) : suggested ?? copper(p);
    if (!s || s.reserved || s.sourceKey) {
      warnings.add(p.name + ' — verify the upstream port. No compatible jack available.');
      return;
    }
    Object.assign(s, { reserved: true, label: 'Reserved uplink' });
    return s;
  }
  // RJ45 modules exist at 1G and multi-gig rates (e.g. UACC-CM-RJ45-MG).
  // Never imply a bare copper plug fits a cage or that a module is installed.
  function media(p: WiringPanel, s: WiringSocket, other?: WiringSocket['medium'], speed?: number) {
    if (!s.medium && !other) return;
    const type = (s.medium ?? other)!.toUpperCase();
    s.note = s.medium && other ? 'Verify compatible optics or a direct attach cable at both ends.'
      : 'Verify a compatible ' + type + ' to RJ45 module' + (speed ? ' supporting ' + speed / 1000 + ' Gb/s' : '') + '.';
    const remote = s.pairedNumber ? 'socket-' + s.pairedNumber : s.pairedPort;
    const detached = previous?.network?.detached?.some(({a,b}) =>
      (a.unit === p.sourceKey && a.port === 'socket-' + s.number && b.unit === s.sourceKey && b.port === remote) ||
      (b.unit === p.sourceKey && b.port === 'socket-' + s.number && a.unit === s.sourceKey && a.port === remote));
    if (!detached) warnings.add(p.name + ' · ' + socketName(p,s) + ' — ' + s.note);
  }
  function gatewayLink(p: WiringPanel, g: Unit, number?: number) {
    const profile = networkConnectors({ ...g.spec, sku: g.endpoint?.sku, name: g.endpoint?.name });
    const ports = profile?.ports.filter(port =>
      port.role === 'lan' && !port.combo && !port.reference) ?? [];
    const fiber = cage(p);
    const lan = number != null ? ports.find(port => port.number === number)
      : (fiber && ports.find(port => port.media === 'fiber' && port.format === fiber.medium))
        || ports.find(port => port.media === 'copper');
    // AN-220-RT quick start p. 6 confirms 1G negotiation. On a 1G SFP
    // switch the RJ45 module (AN-SFP-1-E-100) sets the lower link rate.
    const match = lan && fiber && (lan.media === 'fiber' || fiber.medium === 'sfp+' ||
      (fiber.medium === 'sfp' && (lan.speed === 1000 || profile?.model === 'AN-220-RT')));
    const s = reserve(p, match ? fiber : undefined);
    if (!s) return;
    const detail = number != null ? ' · LAN ' + number : s.medium && lan ? ' · ' + lan.label : '';
    Object.assign(s, { interconnect: 'gateway', sourceKey: g.sourceKey, label: 'Uplink · ' + g.label + detail,
      pairedDeviceId: g.deviceId, pairedPort: lan?.id });
    media(p, s, lan?.format, s.medium === 'sfp' ? 1000 : lan?.speed);
  }
  function switchLink(child: WiringPanel, parent: WiringPanel, number?: number) {
    const old = prior.get(parent.sourceKey);
    const held = old && panelSockets(old).find(s => s.downstream && s.sourceKey === child.sourceKey && !s.manual && (s.path || s.autoLabel));
    const n = number ?? held?.number;
    const parentCage = cage(parent), childCage = cage(child);
    // Only direct-attach like cages. With unlike cages prefer a verified
    // RJ45 module on one side over assuming a lower-speed optical mode.
    const preferParent = parentCage?.medium !== 'sfp28' || childCage?.medium === 'sfp28';
    const jack = n != null ? panelSockets(parent).find(s => s.number === n) : (preferParent && parentCage) || copper(parent);
    const useChildCage = jack?.medium ? jack.medium === childCage?.medium : number == null && childCage?.medium !== 'sfp28';
    const input = reserve(child, useChildCage ? childCage : undefined);
    if (!input || !jack || jack.reserved || jack.sourceKey || parent === child) {
      warnings.add(child.name + ' — check the upstream switch port. No substitute assigned.');
      return;
    }
    Object.assign(input, { sourceKey: parent.sourceKey, interconnect: 'switch', pairedDeviceId: parent.deviceId,
      pairedNumber: jack.number, label: 'Uplink · ' + parent.name + ' · ' + socketName(parent, jack) });
    Object.assign(jack, { sourceKey: child.sourceKey, interconnect: 'switch', downstream: true, reserved: true,
      pairedDeviceId: child.deviceId, pairedNumber: input.number, label: child.name + ' · ' + socketName(child,input) });
    const copperUnit = bySource.get(jack.medium ? child.sourceKey : parent.sourceKey);
    const hardware = hardwareFor(copperUnit?.spec?.model ?? '');
    const port = hardware?.ports?.find(p => p.number === (jack.medium ? input.number : jack.number));
    const gigabit = jack.medium === 'sfp' || input.medium === 'sfp';
    media(parent, jack, input.medium, gigabit ? 1000 : port && Math.max(...port.rates));
    if (jack.note) input.note = jack.note;
  }
  const planned = switches.filter(p => incoming.has(p.sourceKey) || bySource.get(p.sourceKey)?.endpoint?.assignedNetwork);
  for (const p of planned) {
    const edges = incoming.get(p.sourceKey) ?? [];
    const edge = edges.length === 1 && edges[0];
    const parent = edge && switches.find(q => q.sourceKey === edge.source.sourceKey);
    if (edge && gateways.includes(edge.source)) gatewayLink(p, edge.source, edge.number);
    else if (edge && parent) switchLink(p, parent, edge.number);
    else {
      reserve(p);
      warnings.add(p.name + ' — confirm the upstream equipment in Network Planner.');
    }
  }
  const automatic = switches.filter(p => !planned.includes(p));
  const first = automatic[0];
  const canInfer = gateway && !gateway.endpoint?.networkClients?.length && planned.length === 0;
  if (first && canInfer) gatewayLink(first, gateway);
  else if (first) reserve(first);
  for (const p of automatic.slice(1)) {
    if (canInfer && !prior.get(p.sourceKey)?.feed) switchLink(p, first);
    else reserve(p);
  }
}

export function planWiring(doc: RackDoc, specs: Map<string, DeviceSpec>, endpoints: RackEndpoint[], previous?: WiringPlan, reservations?: NetworkReservations): WiringPlan {
  const { units, passive } = inventory(doc, specs, endpoints);
  const warnings = new Set<string>();
  const panels = units.map(u => buildPanel(u, warnings)).filter((p): p is WiringPanel => !!p);
  const network = panels.filter(p => p.kind === 'network').sort((a, b) => Number(!!b.cameraOnly) - Number(!!a.cameraOnly));
  const power = panels.filter(p => p.kind === 'power');
  const switches = new Set(network.filter(p => !p.cameraOnly).map(p => p.sourceKey));
  const physical = new Map(previous?.panels.filter(p => p.kind === 'network').flatMap(p =>
    p.sockets.filter(s => s.sourceKey && !s.reserved).map(s => [s.sourceKey!, { key: p.sourceKey, socket: s }] as const)));
  const retained = new Map(previous?.networkSkips?.map(skip => [skip.sourceKey, skip.reason]));
  const skips = new Map<string, NetworkSkip>();
  for (const { sourceKey, label, connection } of units) {
    const old = physical.get(sourceKey)?.socket;
    const explicit = old?.autoLabel ? old.label : retained.get(sourceKey);
    const reason = explicit && /^do not patch\b/i.test(explicit) ? explicit : connection?.noPatch;
    if (reason) skips.set(sourceKey, { sourceKey, label, reason });
  }
  interconnects(network, units, warnings, previous);
  // Seed the rack from the accepted patch sheet. Keep later field swaps, but
  // never silently downgrade a known powered device to a plain LAN connection.
  const clients = new Map<string, NetworkClient>();
  const accepted = new Set<string>();
  const byKey = new Map(units.map(u => [u.sourceKey, u]));
  for (const e of endpoints) for (const client of e.networkClients ?? []) {
    if (passive.has(client.sourceKey) || switches.has(client.sourceKey)) continue;
    accepted.add(client.sourceKey);
    if (skips.has(client.sourceKey)) {
      warnings.add(client.label + ' — excluded from patching. Review the accepted network map.');
      continue;
    }
    const unit = byKey.get(client.sourceKey);
    const request = unit && networkRequest(unit);
    const saved = physical.get(client.sourceKey);
    const panel = network.find(p => p.sourceKey === (saved?.key ?? e.sourceKey));
    const socket = panel?.sockets.find(s => s.number === (saved?.socket.number ?? client.number));
    const load = client.injector ? 0 : Math.max(client.watts, request?.watts ?? 0);
    const watts = !client.injector && request?.poe && !load ? 15 : load;
    const target = { sourceKey: client.sourceKey, label: client.label, watts,
      ...(watts > 0 && { poeRequired: true }), ...(watts > load && { estimate: true }), ...(request?.camera && { camera: true }) };
    // The external injector belongs to the approved run. A new connection
    // must have power of its own until that injector is explicitly verified.
    const demand = client.injector && Math.max(client.watts, request?.watts ?? 0);
    clients.set(client.sourceKey, demand ? { ...target, watts: demand, poeRequired: true } : target);
    if (reservations?.sourceKeys.has(client.sourceKey)) continue;
    if (!panel || !socket || socket.reserved || socket.sourceKey || (socket.poeMaxW ?? 0) < watts ||
        (panel.budgetW != null && panel.usedW + watts > panel.budgetW)) {
      warnings.add(client.label + ' — verify the planned port in Network Planner. No substitute assigned.');
      continue;
    }
    Object.assign(socket, target);
    if (saved?.socket.manual) socket.manual = true;
    if (client.injector) socket.path = { injector: client.injector };
    panel.usedW = Math.round((panel.usedW + watts) * 1000) / 1000;
    if (saved && (saved.key !== e.sourceKey || saved.socket.number !== client.number))
      warnings.add(client.label + ' — field port differs from the accepted network map.');
  }
  const data: Request[] = [], loads: Request[] = [];
  const sources = new Set(panels.filter(p => !p.cameraOnly).map(p => p.sourceKey));
  for (const unit of units) {
    if (unit.deviceId && /\bWB-800-FP\b/i.test(unit.text)) {
      const group = doc.devices.find(d => d.id === unit.deviceId)?.groupId;
      const compatible = power.filter(p => !p.faceplate && (p.layout === 'wb12' || p.layout === 'wb6'));
      const pdu = group ? compatible.find(p => p.deviceId === group) : compatible.length === 1 ? compatible[0] : undefined;
      if (!pdu) warnings.add('U' + unit.u + ' WattBox faceplate — confirm its AC feed and dedicated accessory cable.');
      else {
        pdu.faceplate = 'WattBox faceplate · U' + unit.u;
        if (pdu.layout === 'wb6') {
          const port = pdu.sockets[pdu.sockets.length - 1];
          Object.assign(port, { reserved: true, sourceKey: unit.sourceKey, label: pdu.faceplate, estimate: true, watts: 0 });
          warnings.add(pdu.name + ' — set outlet ' + port.number + ' mode to Disabled in OvrC to keep the faceplate on during resets.');
        }
      }
    }
    if (isPassive(unit.text) || isBattery(unit.text)) continue;
    if (unit.connection?.review) warnings.add(unit.label + ' — ' + unit.connection.review);
    const r = networkRequest(unit);
    if (r && !skips.has(unit.sourceKey) && !accepted.has(unit.sourceKey) && (!sources.has(unit.sourceKey) || isPdu(unit.text))) {
      clients.set(unit.sourceKey, networkClient(r));
      if (!unit.endpoint?.assignedNetwork && !reservations?.sourceKeys.has(unit.sourceKey)) data.push(r);
    }
    if (unit.deviceId && unit.spec && !isPdu(unit.text) && !power.some(p => p.deviceId === unit.deviceId)
        && !r?.poe && unit.spec.power?.basis !== 'poe' && unit.spec.watts !== 0 && !unit.spec.poeDrawW) {
      if (unit.spec.power?.basis === 'base' || unit.spec.power?.basis === 'typical')
        warnings.add(unit.label + ' — ' + unit.spec.power.note + ' Verify full load.');
      loads.push({ unit, watts: unit.spec.watts ?? unit.connection?.acW });
    }
  }
  // Keep the installer override layer separate. Count its socket and watts
  // while planning, then return only the automatic assignments to the caller.
  const held: { panel: WiringPanel; socket: WiringSocket; watts: number }[] = [];
  for (const move of reservations?.sockets ?? []) {
    const panel = network.find(p => p.deviceId === move.deviceId);
    const socket = panel?.sockets.find(s => s.number === move.number);
    if (!panel || !socket || socket.reserved || socket.sourceKey) continue;
    const watts = Math.max(0, move.watts ?? 0);
    held.push({ panel, socket, watts });
    socket.reserved = true;
    panel.usedW += watts;
  }
  allocate(network, data, 'network', warnings, previous);
  for (const { panel, socket, watts } of held) {
    delete socket.reserved;
    panel.usedW = Math.round((panel.usedW - watts) * 1000) / 1000;
  }
  if (power.length && (network.some(p => p.usedW > 0) || held.some(m => m.watts > 0))) {
    warnings.add('Check that switch and recorder AC ratings include their PoE loads.');
  }
  allocate(power, loads, 'power', warnings, previous);
  if (previous) {
    carryLabels(previous, panels);
    carryWiringPaths(previous, panels, warnings);
  }
  return { panels, warnings: [...warnings], networkClients: [...clients.values()], networkSkips: [...skips.values()] };
}

// Connections can change panels or ports. A label on an empty socket only
// carries forward while that socket is still empty and has the same role.
function carryLabels(previous: WiringPlan, panels: WiringPanel[]) {
  const key = (p: WiringPanel, s: WiringSocket) => s.sourceKey
    ? JSON.stringify([p.kind, s.sourceKey, s.reserved ? p.sourceKey : null])
    : JSON.stringify([p.kind, p.sourceKey, s.number, !!s.reserved]);
  const labels = new Map<string, WiringSocket>();
  for (const p of previous.panels) for (const s of panelSockets(p)) {
    if (s.autoLabel != null || s.note || s.previousLabel) labels.set(key(p, s), s);
  }
  if (!labels.size) return;
  for (const p of panels) for (const s of panelSockets(p)) {
    const prior = labels.get(key(p, s));
    if (!prior) continue;
    // A field warning describing the old port is useful history, but is no
    // longer a safe patch instruction after migration to a powered port.
    if (s.poeRequired && s.poeMaxW && /\bVerify power before patching, no PoE here$/i.test(prior.label)) {
      s.previousLabel = prior.label;
      continue;
    }
    if (prior.previousLabel) s.previousLabel = prior.previousLabel;
    if (prior.note && !s.interconnect) s.note = prior.note;
    if (prior.autoLabel != null) {
      s.autoLabel = s.label;
      s.label = prior.label;
    }
  }
}

export const WIRING_LABEL_MAX = 120;
export interface WiringLabelEdit { deviceId: string; number: number; label: string | null }

/** Rename a connection without changing its assignment. Null restores the current generated text. */
export function editWiringLabel(plan: WiringPlan, edit: WiringLabelEdit): WiringPlan | null {
  const panel = plan.panels.find(p => p.deviceId === edit.deviceId);
  const socket = panel && panelSockets(panel).find(s => s.number === edit.number);
  if (!panel || !socket) return null;
  const { autoLabel = socket.label, ...rest } = socket;
  const label = edit.label ?? autoLabel;
  const updated = label === autoLabel ? { ...rest, label } : { ...rest, label, autoLabel };
  const bank = socket.medium ? 'sfpSockets' : 'sockets';
  const sockets = panel[bank]!.map(s => s === socket ? updated : s);
  return { ...plan, panels: plan.panels.map(p => p === panel ? { ...p, [bank]: sockets } : p) };
}

export interface WiringSwap { deviceId: string; from: number; to: number }
/** Validate both directions against physical constraints, including a move to a spare. */
export function swapWiring(plan: WiringPlan, { deviceId, from, to }: WiringSwap): WiringPlan | null {
  const p = plan.panels.find(panel => panel.deviceId === deviceId);
  const a = p?.sockets.find(s => s.number === from);
  const b = p?.sockets.find(s => s.number === to);
  if (!p || !a || !b || a === b || (!a.sourceKey && !b.sourceKey) || a.reserved || b.reserved) return null;
  if (p.kind === 'network' && ((a.watts ?? 0) > (b.poeMaxW ?? 0) || (b.watts ?? 0) > (a.poeMaxW ?? 0))) return null;
  const sockets = p.sockets.map(s => {
    const load = s === a ? b : s === b ? a : null;
    if (!load) return s;
    const moved = { ...load, number: s.number, poeMaxW: s.poeMaxW };
    if (p.kind === 'network' && moved.sourceKey) moved.manual = true;
    return moved;
  });
  const moveEnd = (e:import('./network-ports').NetworkEnd) => {
    if (e.unit!==p.sourceKey) return e;
    const n = e.port==='socket-'+from ? to : e.port==='socket-'+to ? from : null;
    return n===null ? e : {...e,port:'socket-'+n};
  };
  return { ...plan, panels: plan.panels.map(panel => panel === p ? { ...p, sockets } : panel),
    ...(p.kind==='network' && plan.network && { network:{ ...plan.network,
      links:plan.network.links.map(l=>({...l,a:moveEnd(l.a),b:moveEnd(l.b)})) } }) };
}
