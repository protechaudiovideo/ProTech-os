// Wire identifiers are distinct from icon artwork. A printed identifier is
// stable even after a device is moved, renamed or its neighbours are deleted.
import { DEVICES, DEVICE_MAP } from './devices';
import { roomOf } from './geometry';
import type { Device, PlanDoc } from './types';

const suffixes: Record<string, string> = {
  ceiling_speaker: 'SP', wall_speaker: 'SP', outdoor_speaker: 'SP', landscape_speaker: 'SP', wall_sub: 'SUB',
  tv: 'TV', soundbar: 'BAR', projector: 'PJ', screen: 'SCR',
  ap: 'AP', outdoor_ap: 'AP', data_jack: 'DATA', rack: 'RK',
  touchscreen: 'TS', tabletop_ts: 'TTS', keypad: 'KP', voice_mic: 'MIC',
  camera: 'C', doorbell: 'ECAM', smart_lock: 'LK', alarm_panel: 'ALM', alarm_repeater: 'RPT',
  smoke_co: 'S/CO', glass_break: 'GB', flood: 'FLD', door_sensor: 'DS', motion: 'MS',
  shade: 'SH', lighting_keypad: 'LKP', dimmer: 'DIM', lighting_processor: 'LP',
};

// Keep the full name independent of catalog model names and icon artwork.
const displayNames: Record<string, string> = {
  ceiling_speaker: 'Ceiling Speaker', wall_sub: 'Subwoofer', ap: 'AP', outdoor_ap: 'AP',
  rack: 'Equipment Rack', camera: 'Camera', smoke_co: 'Smoke and Carbon Monoxide Detector',
  glass_break: 'Glass Break', flood: 'Flood Sensor', dimmer: 'Dimmer',
};

const rooms: Record<string, string> = {
  foyer: 'FOY', entry: 'FOY', 'front door': 'FOY', 'front entry': 'FOY', 'living room': 'LR', 'family room': 'FR',
  'great room': 'GR', dining: 'DR', 'dining room': 'DR', 'sitting room': 'SIT', den: 'DEN',
  library: 'LIB', sunroom: 'SUN', conservatory: 'CONS', cove: 'COV',
  kitchen: 'KIT', breakfast: 'BRK', 'breakfast area': 'BRK', 'breakfast nook': 'BRK', pantry: 'PAN',
  'butlers pantry': 'BPAN', 'prep kitchen': 'PREP', scullery: 'PREP', bar: 'BAR', 'wet bar': 'BAR',
  'wine cellar': 'WINE', 'coffee station': 'COFF',
  'master bedroom': 'MBR', 'primary bedroom': 'MBR', 'master suite': 'MBR', 'primary suite': 'MBR',
  'master bathroom': 'MBA', 'primary bathroom': 'MBA', bedroom: 'BR1', bathroom: 'BATH1',
  'guest bedroom': 'GUEST1', 'guest bathroom': 'GBATH1', nursery: 'NURS', 'bunk room': 'BUNK',
  'powder room': 'PDR', 'walk in closet': 'WIC1', 'dressing room': 'DRESS', 'linen closet': 'LIN',
  'home theater': 'HT', 'home theatre': 'HT', theater: 'HT', theatre: 'HT', office: 'OFF', study: 'STDY',
  'media room': 'MR', 'kids media room': 'MR', playroom: 'PLAY', 'game room': 'GAME', 'bonus room': 'BONUS',
  loft: 'LOFT', gym: 'GYM', studio: 'STUDIO', 'music room': 'MUSIC', 'craft room': 'CRAFT',
  'golf simulator': 'GOLF', 'billiards room': 'BILL',
  basement: 'BSMT', 'first floor': '1F', 'second floor': '2F', 'third floor': '3F', attic: 'ATT',
  hallway: 'HALL1', hall: 'HALL1', stairs: 'STAIR', landing: 'LAND', elevator: 'ELEV',
  vestibule: 'VEST', breezeway: 'BREEZE',
  mudroom: 'MUD', laundry: 'LND', 'laundry room': 'LND', garage: 'GAR', 'detached garage': 'DGAR',
  workshop: 'SHOP', 'storage room': 'STOR', 'mechanical room': 'MECH', 'utility room': 'UTIL',
  'electrical room': 'ELEC', 'rack room': 'RACK', 'server room': 'SRVR', 'crawl space': 'CRAWL', 'safe room': 'SAFE',
  exterior: 'EXT', outdoor: 'EXT', outside: 'EXT', 'front porch': 'PORCH', 'screened porch': 'SCRN',
  patio: 'PAT', deck: 'DECK', terrace: 'TERR', balcony: 'BAL', 'outdoor kitchen': 'OKIT',
  'front yard': 'FYD', backyard: 'BYD', 'back yard': 'BYD', driveway: 'DRIVE', gate: 'GATE',
  courtyard: 'COURT', garden: 'GARD', pool: 'POOL', 'pool house': 'PH', cabana: 'CAB', spa: 'SPA',
  sauna: 'SAUNA', 'guest house': 'GH', dock: 'DOCK', boathouse: 'BOAT', barn: 'BARN',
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
  const code = suffixes[type];
  return code + (type !== 'camera' && unnumbered.has(code) ? '' : '1');
}

export const WIRE_STANDARD = {
  format: 'Device - Room (Position) in label. Spell out names except TV and AP. Use a separate, unique ROOM-DEVICE# wireLabel, e.g. GYM-AP1 or BSMT-S/CO1. Keep positions out of room codes. Number distinct bedrooms and hallways within the plan.',
  areas: rooms,
  devices: DEVICES.map(({ type, name }) => ({ type, name, displayName: displayNames[type] ?? name, example: wireExample(type) })),
  audioChannels: channels,
  special: { SB1: 'Set-top box', SC: 'Spare Cat6', ECAM: 'Entry camera', OC1: 'Outdoor camera',
    FD1: 'Front door', BD1: 'Back door', GD1: 'Garage door', REX: 'Request to exit' },
  hagenLighting: { 'HT-F1L': 'Front shelf 1 left', 'HT-F1R': 'Front shelf 1 right', 'HT-L1': 'Left shelf 1',
    'HT-R1': 'Right shelf 1', 'HT-B1': 'Back shelf 1', 'HT-CM1': 'Crown molding 1' },
};

function normalize(name: string) {
  return name.trim().toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

const roomKeys = Object.keys(rooms).sort((a, b) => b.length - a.length);
function inferredArea(label: string) {
  const named = label.match(/^(.+? (?:hallway|hall|bedroom)|bedroom|bathroom|hallway|hall)(?: \d+)?\b/);
  if (named) return named[0];
  return roomKeys.find(k => label === k || label.startsWith(k + ' '));
}

function title(value: string) {
  const name = value.trim().replace(/\s+/g, ' ');
  return name === name.toUpperCase() || name === name.toLowerCase()
    ? name.toLowerCase().replace(/(^|[\s-])[a-z]/g, word => word.toUpperCase()) : name;
}

type Drawing = Pick<PlanDoc, 'devices' | 'floors' | 'rooms'>;

const direction = /\b((?:front |rear |back )?(?:left|right)|center|walkout|entry)$/;
function locationOf(d: Device, doc: Drawing, area?: string) {
  const label = d.label?.trim() ?? '';
  const name = normalize(label);
  const explicit = label.split(' - ')[1]?.trim();
  const apRoom = isAccessPoint(d.type) && label.replace(/\b(?:(?:outdoor|wireless|wi-?fi)\s+)*(?:access point|wap|ap)\s*#?\d*\b/i, '').trim();
  const candidate = area?.trim() || explicit || roomOf(d, doc.rooms)?.name.trim() || apRoom || inferredArea(name)
    || (d.type === 'camera' ? 'Exterior' : doc.floors.find(f => f.id === d.floorId)?.name.trim()) || 'Plan';
  let room = candidate.replace(/\s*\([^()]+\)$/, '');
  const key = normalize(room);
  const suffix = key.match(direction)?.[1];
  const split = suffix && !Object.hasOwn(rooms, key) && key !== suffix;
  if (split) room = room.slice(0, -suffix.length).trim();
  const detail = name.replace(normalize(room), '').trim();
  const position = label.match(/\(([^()]{1,32})\)$/)?.[1] || candidate.match(/\(([^()]{1,32})\)$/)?.[1]
    || (split ? suffix : '') || detail.match(/^(?:front |rear |back )?(?:left|right|center|walkout|entry|main)\b/)?.[0]
    || detail.match(direction)?.[1];
  const expanded = position?.replace(/\bL$/i, 'Left').replace(/\bR$/i, 'Right');
  return { room: title(room), position: expanded ? title(expanded) : '' };
}

// Reuse the room number assigned by an earlier proposal batch. Reserve explicit
// room numbers before allocating any for named bedrooms and hallways.
function areaCodes(doc: Drawing, areas: Map<string, string>) {
  const saved = new Map<string, string>();
  const reserved = new Set<string>();
  for (const d of doc.devices) {
    const code = d.wireLabel?.split('-')[0];
    if (code && /^(BR|HALL|BATH|GUEST|GBATH|WIC)\d+$/.test(code)) {
      reserved.add(code);
      saved.set(normalize(locationOf(d, doc).room), code);
    }
  }
  for (const area of areas.values()) {
    const key = normalize(area);
    const match = key.match(/^(.*) (\d{1,4})$/);
    if (match && Object.hasOwn(rooms, match[1]) && rooms[match[1]].endsWith('1')) reserved.add(rooms[match[1]].slice(0, -1) + match[2]);
  }
  return (name: string) => {
    const key = normalize(name);
    if (saved.has(key)) return saved.get(key)!;
    const match = key.match(/^(.*) (\d{1,4})$/);
    if (match && Object.hasOwn(rooms, match[1])) return rooms[match[1]].replace(/1$/, '') + match[2];
    const base = Object.hasOwn(rooms, key) ? rooms[key] : (/\bhall(?:way)?$/.test(key) ? 'HALL1' : /\bbedroom$/.test(key) ? 'BR1' : '');
    if (base && /1$/.test(base)) {
      let code = base;
      let n = 1;
      while (reserved.has(code)) code = base.slice(0, -1) + (++n);
      reserved.add(code);
      saved.set(key, code);
      return code;
    }
    if (/^exterior corner\b/.test(key)) return 'EXT';
    return base || key.replaceAll(' ', '').toUpperCase().slice(0, 12) || 'PLAN';
  };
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

// Preview legacy AP names as room-first codes without mutating the drawing.
export function wireLabels(doc: Drawing, areas = new Map<string, string>()) {
  const used = new Set(doc.devices.flatMap(d => d.wireLabel ? [d.wireLabel.toUpperCase()] : []));
  const areaCode = areaCodes(doc, areas);
  const result = new Map<string, string>();
  const next = new Map<string, number>();
  for (const d of doc.devices) {
    if (d.wireLabel && !(isAccessPoint(d.type) && d.wireLabel.startsWith('AP - '))) {
      result.set(d.id, d.wireLabel);
      continue;
    }
    const name = normalize(d.label ?? '');
    const area = locationOf(d, doc, areas.get(d.id)).room;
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

function fullName(d: Device, doc: Drawing, area: string, wire: string) {
  const { room, position } = locationOf(d, doc, area);
  const name = normalize(d.label ?? '');
  if (d.type === 'camera' && /^(exterior|outside|outdoor|exterior corner \d+)$/i.test(room)) {
    return 'Camera ' + (wire.match(/\d+$/)?.[0] ?? '1');
  }
  let device = displayNames[d.type] ?? DEVICE_MAP[d.type].name;
  let detail = position;
  if (d.type.endsWith('_speaker')) {
    const channel = Object.entries(channels).find(([, code]) => wire.endsWith('-' + code));
    if (channel) detail = title(channel[0]);
  }
  if (d.type === 'data_jack' && wire.includes('-SB')) device = 'Set-Top Box';
  if (d.type === 'data_jack' && wire.includes('-SC')) device = 'Spare Category 6 Cable';
  if (d.type === 'door_sensor' && wire.includes('-REX')) device = 'Request to Exit';
  if (d.type === 'shade' && /\bshade wiring\b/.test(name)) device = 'Shade Wiring';
  const suffix = detail ? ' (' + detail.slice(0, 32) + ')' : '';
  return (device + ' - ' + room).slice(0, 80 - suffix.length).trimEnd() + suffix;
}

export function assignWireLabels(doc: Drawing, areas: Map<string, string>, fullNames = false) {
  const labels = wireLabels(doc, areas);
  const groups = new Map<string, Device[]>();
  const used = new Set<string>();
  for (const d of doc.devices) {
    if (!areas.has(d.id) || d.wireLabel) {
      if (d.label) used.add(d.label);
      continue;
    }
    d.wireLabel = labels.get(d.id)!;
    if (!fullNames) continue;
    const label = fullName(d, doc, areas.get(d.id)!, d.wireLabel);
    const group = groups.get(label) ?? [];
    group.push(d);
    groups.set(label, group);
  }
  for (const [label, group] of groups) {
    for (const d of group) {
      let value = label;
      if (group.length > 1 || used.has(value)) {
        let n = Number(d.wireLabel?.match(/\d+$/)?.[0]) || 1;
        do {
          const suffix = ' (' + n++ + ')';
          value = label.slice(0, 80 - suffix.length).trimEnd() + suffix;
        } while (used.has(value));
      }
      d.label = value;
      used.add(value);
    }
  }
}
