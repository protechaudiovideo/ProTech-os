// Wire identifiers are distinct from icon artwork. A printed identifier is
// stable even after a device is moved, renamed or its neighbours are deleted.
import { DEVICES } from './devices';
import { roomOf } from './geometry';
import type { PlanDoc } from './types';

const suffixes: Record<string, string> = {
  ceiling_speaker: 'SP', wall_speaker: 'SP', outdoor_speaker: 'SP', landscape_speaker: 'SP', wall_sub: 'SUB',
  tv: 'TV', soundbar: 'BAR', projector: 'PJ', screen: 'SCR',
  data_jack: 'DATA', rack: 'RK',
  touchscreen: 'TS', tabletop_ts: 'TTS', keypad: 'KP', voice_mic: 'MIC',
  camera: 'C', doorbell: 'ECAM', smart_lock: 'LK', alarm_panel: 'ALM', alarm_repeater: 'RPT',
  smoke_co: 'SCO', glass_break: 'GB', flood: 'FLD', door_sensor: 'DS', motion: 'MS',
  shade: 'SH', lighting_keypad: 'LKP', dimmer: 'DIM', lighting_processor: 'LP',
};

const rooms: Record<string, string> = {
  'home theater': 'HT', 'home theatre': 'HT', theater: 'HT', theatre: 'HT',
  'family room': 'FR', 'living room': 'LR', 'great room': 'GR', 'dining room': 'DR',
  'media room': 'MR', 'kids media room': 'MR', 'media room hallway': 'MRH',
  kitchen: 'KIT', dining: 'DR', breakfast: 'BRK', 'breakfast area': 'BRK', 'breakfast nook': 'BRK',
  foyer: 'FOY', entry: 'FOY', 'front door': 'FOY', 'front entry': 'FOY', garage: 'GAR', mudroom: 'MUD',
  basement: 'BSMT', 'basement walkout': 'BSMW', 'rack room': 'RACK', cove: 'COV', gym: 'GYM',
  'master bedroom': 'MBR', 'master bathroom': 'MBA', 'master bedroom hallway': 'MBH', 'master bedroom entry': 'MBE',
  'primary bedroom': 'PBR', 'primary bathroom': 'PBA', 'primary suite': 'PBR', 'master suite': 'MBR',
  'rear bedroom': 'RBR', 'front bedroom': 'FBR', 'front left bedroom': 'FLBR',
  office: 'OFF', 'office hallway': 'OFH', study: 'STU', 'stair hallway': 'STH', loft: 'LOFT',
  'basement right': 'BSR', 'basement center': 'BSC', 'basement front left': 'BSFL', 'basement front right': 'BSFR',
  'basement rear left': 'BSRL', 'basement rear right': 'BSRR',
  'first floor': '1F', 'second floor': '2F', 'third floor': '3F', 'second floor hallway': '2FH',
  patio: 'PAT', exterior: 'EXT', outside: 'EXT', outdoor: 'EXT', laundry: 'LND', 'laundry room': 'LND',
};
const channels: Record<string, string> = {
  'atmos front left': 'ATFL', 'atmos front right': 'ATFR', 'atmos back left': 'ATBL', 'atmos back right': 'ATBR',
  'surround back left': 'SBL', 'surround back right': 'SBR', 'surround left': 'SL', 'surround right': 'SR',
  'rear left': 'RL', 'rear right': 'RR', 'front left': 'FL', 'front right': 'FR', center: 'C', left: 'L', right: 'R',
};
const unnumbered = new Set(['PJ', 'SC', 'ECAM', 'REX', ...Object.values(channels)]);
export function isAccessPoint(type: string) {
  return type === 'ap' || type === 'outdoor_ap';
}

export function wireExample(type: string) {
  if (isAccessPoint(type)) return 'AP - Room Name';
  const code = suffixes[type];
  return code + (type !== 'camera' && unnumbered.has(code) ? '' : '1');
}

export const WIRE_STANDARD = {
  format: 'AREA-DEVICE followed by a number where applicable. Use a unique code across the plan. Keep full names in label. Indoor and outdoor access points use AP - Room Name for both label and wireLabel, e.g. AP - Gym. Append 2, 3, etc. only for repeats in the same location.',
  areas: rooms,
  devices: DEVICES.map(({ type, name }) => ({ type, name, example: wireExample(type) })),
  audioChannels: channels,
  special: { SB1: 'Set-top box', SC: 'Spare Cat6', ECAM: 'Entry camera', OC1: 'Outdoor camera',
    FD1: 'Front door', BD1: 'Back door', GD1: 'Garage door', REX: 'Request to exit' },
  hagenLighting: { 'HT-F1L': 'Front shelf 1 left', 'HT-F1R': 'Front shelf 1 right', 'HT-L1': 'Left shelf 1',
    'HT-R1': 'Right shelf 1', 'HT-B1': 'Back shelf 1', 'HT-CM1': 'Crown molding 1' },
};

function normalize(name: string) {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function areaCode(name: string) {
  const key = normalize(name);
  if (Object.hasOwn(rooms, key)) return rooms[key]!;
  if (/^exterior corner\b/.test(key)) return 'EXT';
  const words = key.split(' ');
  const code = words.length === 1 ? key.slice(0, 6) : words.map(w => /^\d/.test(w) ? w : w[0]).join('');
  return code.toUpperCase().slice(0, 12) || 'PLAN';
}

function inferredArea(label: string) {
  return Object.keys(rooms).filter(k => label === k || label.startsWith(k + ' ')).sort((a,b) => b.length - a.length)[0];
}

function deviceCode(type: string, label: string, area: string) {
  if (type.endsWith('_speaker')) {
    const role = label.replace(/\s+\d+$/, '').replace(/\s*speaker$/, '').trim();
    for (const [phrase, code] of Object.entries(channels)) {
      if (role === phrase || role.endsWith(' ' + phrase)) return code;
    }
  }
  const location = normalize(area + ' ' + label);
  if (type === 'camera') {
    if (/\b(entry|front door) camera\b/.test(location) || /^(entry|front door|front entry)$/.test(normalize(area))) return 'ECAM';
    if (/\b(exterior|outdoor|outside|ext)\b/.test(location)) return 'OC';
  }
  if (type === 'smart_lock' || type === 'door_sensor') {
    if (/\bgarage door\b/.test(location)) return 'GD';
    if (/\bfront (?:left |right )?door\b/.test(location)) return 'FD';
    if (/\b(back|rear) (?:left |right )?door\b/.test(location)) return 'BD';
  }
  if (type === 'door_sensor' && /\brequest to exit\b/.test(label)) return 'REX';
  if (type === 'data_jack') {
    if (/\bset top box\b/.test(label)) return 'SB';
    if (/\bspare cat ?6\b/.test(label)) return 'SC';
    if (/\b(television|tv) data\b/.test(label)) return 'TV';
  }
  return suffixes[type] ?? 'DEV';
}

type Drawing = Pick<PlanDoc, 'devices' | 'floors' | 'rooms'>;

// Older plans used "Gym Access Point", "AP1 - Gym", or a bare location.
function accessPointRoom(label: string) {
  return label.trim().replace(/^ap\s*-\s*/i, '')
    .replace(/\b(?:(?:outdoor|wireless|wi-?fi)\s+)*(?:access point|wap|ap)\s*#?\d*\b/i, '')
    .replace(/^[\s–—:-]+|[\s–—:-]+$/g, '');
}

function accessPointLabel(room: string, used: Set<string>) {
  const name = room.trim().replace(/\s+/g, ' ');
  const title = name === name.toUpperCase() || name === name.toLowerCase()
    ? name.toLowerCase().replace(/(^|[\s-])[a-z]/g, word => word.toUpperCase()) : name;
  const base = 'AP - ' + title;
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? '' : ' ' + i;
    const label = base.slice(0, 80 - suffix.length).trimEnd() + suffix;
    if (!used.has(label.toUpperCase())) return label;
  }
}

// Preserve assigned codes, except for legacy AP codes in the display preview. Older or manually placed devices can be
// previewed without changing the plan or adding an entry to undo history.
export function wireLabels(doc: Drawing, areas = new Map<string, string>()) {
  const used = new Set(doc.devices.flatMap(d => d.wireLabel ? [d.wireLabel.toUpperCase()] : []));
  const result = new Map<string, string>();
  const next = new Map<string, number>();
  for (const d of doc.devices) {
    if (isAccessPoint(d.type) && !d.wireLabel?.startsWith('AP - ')) {
      const room = areas.get(d.id)?.trim() || accessPointRoom(d.label ?? '') || roomOf(d, doc.rooms)?.name.trim()
        || doc.floors.find(f => f.id === d.floorId)?.name.trim() || 'Plan';
      const label = accessPointLabel(room, used);
      used.add(label.toUpperCase());
      result.set(d.id, label);
      continue;
    }
    if (d.wireLabel) {
      result.set(d.id, d.wireLabel);
      continue;
    }
    const name = normalize(d.label ?? '');
    const area = areas.get(d.id)?.trim() || roomOf(d, doc.rooms)?.name || inferredArea(name)
      || doc.floors.find(f => f.id === d.floorId)?.name || 'Plan';
    // A shelf/crown address is an explicit theater lighting circuit.
    // Never apply the Hagen convention to a generic dimmer or processor.
    const circuit = d.type === 'dimmer' && areaCode(area) === 'HT'
      ? Object.entries(WIRE_STANDARD.hagenLighting).find(([, desc]) => name === normalize(desc) || name.endsWith(' ' + normalize(desc)))?.[0]
      : undefined;
    if (circuit && !used.has(circuit)) {
      used.add(circuit);
      result.set(d.id, circuit);
      continue;
    }
    const code = deviceCode(d.type, name, area);
    const stem = areaCode(area) + '-' + code;
    const numbered = !unnumbered.has(code) || (code === 'C' && d.type === 'camera');
    const ordinal = name.match(/\b(?:speaker|camera|television|tv|subwoofer|sensor|touchscreen|soundbar|lock) (\d{1,4})$/)?.[1];
    let n = Number(ordinal) || (numbered ? 1 : 0);
    let wire = stem + (n || '');
    if (used.has(wire)) {
      n = next.get(stem) ?? (numbered ? 1 : 2);
      while (used.has(stem + n)) n++;
      next.set(stem, n + 1);
      wire = stem + n;
    }
    used.add(wire);
    result.set(d.id, wire);
  }
  return result;
}

export function assignWireLabels(doc: Drawing, areas: Map<string, string>) {
  const labels = wireLabels(doc, areas);
  for (const d of doc.devices) {
    if (!areas.has(d.id) || d.wireLabel) continue;
    d.wireLabel = labels.get(d.id)!;
    if (isAccessPoint(d.type)) d.label = d.wireLabel;
  }
}
