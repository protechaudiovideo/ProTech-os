import type { ManufacturerSpecs, PortEvidence, PortReview } from '@shared/catalog-specs';

// A group is evidence for a reviewer, never a numbered set of physical
// terminals. E.g. "4 (eARC)" says nothing about which HDMI jack has eARC.
type Fields = Record<string, string>;
type Kind = PortEvidence['kind'];
const ports: readonly [RegExp, Kind, string][] = [
  [/^hdmi(?: type a)?$/, 'hdmi', 'HDMI'],
  [/^(?:hdbaset|hdbt)$/, 'hdmiCat', 'HDBaseT'],
  [/^(?:digital audio )?(?:optical|toslink)(?: audio)?$/, 'optical', 'Optical'],
  [/^(?:digital coaxial|coaxial digital)(?: audio)?$/, 'coax', 'Digital coax'],
  [/^(?:analog(?:ue)? audio|line(?: level)?(?: audio)?)$/, 'analog', 'Analog audio'],
  [/^balanced (?:analog )?audio$/, 'balanced', 'Balanced audio'],
  [/^speaker(?: terminals?)?$/, 'speaker', 'Speaker'],
  [/^subwoofer(?: pre)?$/, 'sub', 'Subwoofer'],
  [/^(?:rs[ -]?232|serial)$/, 'serial', 'Serial'],
  [/^(?:ir|infrared)$/, 'ir', 'IR'],
  [/^(?:12 ?v )?trigger$/, 'trigger', 'Trigger'],
  [/^relay$/, 'relay', 'Relay'],
  [/^usb$/, 'usb', 'USB'],
  [/^usb[ -](?:type[ -]?)?a$/, 'usb', 'USB-A'],
  [/^usb[ -](?:type[ -]?)?b$/, 'usb', 'USB-B'],
  [/^usb[ -](?:type[ -]?)?c$/, 'usb', 'USB-C'],
  [/^(?:ethernet|lan|gigabit ethernet)$/, 'network', 'Ethernet'],
  // A count of RJ45 connectors alone cannot distinguish data from extenders,
  // control, or a proprietary link. Never turn it into a network assignment.
  [/^rj[ -]?45$/, 'other', 'RJ45'],
  [/^ac outlets?$/, 'power', 'AC outlet'],
  [/^antenna$/, 'antenna', 'Antenna'],
  [/^(?:aes(?:\/ebu)?|aes3)$/, 'aes', 'AES'],
  [/^composite video$/, 'video', 'Composite video'],
  [/^component video$/, 'video', 'Component video'],
];
const direction = (role: string): PortEvidence['direction'] =>
  /^in(?:put)?s?$/.test(role) ? 'in' : /^out(?:put)?s?$/.test(role) ? 'out' : 'unknown';

function parseGroup(field: string, value: string, source: PortEvidence['source']): PortEvidence | undefined {
  let key = field.toLowerCase().replace(/\s+/g,' ').trim().replace(/^(?:number of |total )/, '');
  let reading = value.toLowerCase().replace(/\s+/g,' ').trim();
  const faces = new Set<'front' | 'rear' | 'side'>();
  const stripFace = (s: string) => s.replace(/(?:^|\s)\(?(front|rear|side)(?: panel)?\)?(?=\s|$)/g,
    (_, face) => { faces.add(face); return ''; }).trim();
  key = stripFace(key).replace(/^rf input \(antenna\/cable\)$/, 'antenna input');
  reading = stripFace(reading);
  if (faces.size > 1) return;

  // Require an explicit count. Never interpret a version, pin count, jack
  // number, signal capability, wattage, or "up to N" as a quantity.
  // Some displays use "ea" after the count and put capabilities in
  // parentheses. Retain those words as evidence, never assign them to a jack.
  const each = /^(\d{1,3})\s*ea(?:\s+\((?:supports |v ?\d|e?arc).*\))?$/.exec(reading);
  if (each) reading = each[1];
  const match = /^(\d{1,3})(?:\s*[×x]\s*(.+))?(?:\s*\((?:e?arc|total|hdmi [12]\.\d)\))?$/.exec(reading);
  if (!match || Number(match[1]) > 128) return;
  const roleOnly = /^(?:(?:audio|video|digital|control) )?(inputs?|outputs?|ports?|connectors?)$/.exec(key);
  if (roleOnly && match[2]) {
    // Keep native connector details in the evidence. A pin count is never a
    // socket count. Do not consume an open-ended description or mixed row.
    const item = match[2].replace(/\s*\[(?:type[- ]a,? 19[- ]pin female|rj-?45|3[.]5 ?mm)\]$/, '');
    key = item + ' ' + roleOnly[1];
  } else if (match[2]) return;
  const role = / (in(?:put)?s?|out(?:put)?s?|ports?|connectors?)$/.exec(key)?.[1] ?? '';
  const type = role ? key.slice(0, -role.length - 1) : key;
  const spec = ports.find(([pattern])=>pattern.test(type));
  if (!spec) return;
  const [, kind, label] = spec;
  const face = [...faces][0];
  return { kind, label, count: Number(match[1]), direction: direction(role), ...(face && {face}), source, field, value };
}

// The exact pair of headings determines the meaning of the two values.
// Reject merged cells, optional variants and counts with extra columns.
function groupsFor(field: string, value: string, source: PortEvidence['source']) {
  const key = field.trim().toLowerCase().replace(/\s+/g, ' ');
  const pair = key === 'hdmi in, out' ? ['HDMI input','HDMI output']
    : key === 'analog in, out' ? ['Analog audio input','Analog audio output']
    : key === 'digital in: optical, coaxial' ? ['Optical input','Digital coaxial input']
    : /^hdmi inputs: (?:back|rear), front$/.test(key) ? ['Rear HDMI input','Front HDMI input'] : null;
  if (!pair) {
    const group = parseGroup(field, value, source);
    return group ? [group] : [];
  }
  const parts = value.toLowerCase().split(',').map(s=>s.trim());
  if (parts.length !== 2 || parts.some(s => !/^(?:no|\d{1,3})$/.test(s) || Number(s) > 128)) return [];
  return pair.map((role,i) => ({ ...parseGroup(role, parts[i] === 'no' ? '0' : parts[i], source)!, field, value }));
}

export function reviewPorts(fields: Fields, sheet?: Fields, legacyMerged = false): PortReview | undefined {
  const groups = new Map<string,PortEvidence>();
  const conflicts = new Set<string>();
  const collect = (entries: Fields, source: PortEvidence['source']) => {
    for (const [field, value] of Object.entries(entries)) {
      if (typeof value !== 'string') continue;
      for (const g of groupsFor(field, value, source)) {
        const key = [g.label, g.direction === 'unknown' ? '' : g.direction, g.face].filter(Boolean).join(' ');
        const prior = groups.get(key);
        if (prior && prior.count !== g.count) conflicts.add(key);
        else if (!prior) groups.set(key, g);
      }
    }
  };
  collect(fields, legacyMerged ? 'unresolved' : 'page');
  if (sheet) collect(sheet, 'sheet');
  // Keep a front/rear breakdown instead of double-counting a total.
  const total = groups.get('HDMI in');
  const front = groups.get('HDMI in front'), rear = groups.get('HDMI in rear');
  if (total && front && rear) {
    groups.delete('HDMI in');
    if (total.count !== front.count + rear.count || [...conflicts].some(k=>k.startsWith('HDMI in'))) {
      conflicts.add('HDMI in');
      groups.delete('HDMI in front');
      groups.delete('HDMI in rear');
    }
  }
  const distinct = [...groups].flatMap(([key, group]) =>
    !group.count || conflicts.has(key) ? [] : [group]);
  if (!distinct.length && !conflicts.size) return;
  return { status:'review', groups:distinct, conflicts:[...conflicts] };
}

// Old records may combine two documents without per-field provenance. Keep
// that uncertainty visible without scheduling an import or mutating records.
export function withPortReview(specs?: ManufacturerSpecs | null) {
  if (!specs?.url || specs.status === 'pending' || specs.portReview) return specs;
  const portReview = reviewPorts(specs.fields, undefined, !!specs.dataSheetUrl);
  return portReview ? {...specs,portReview} : specs;
}
