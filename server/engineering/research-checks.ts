// Deterministic checks only verify the named dimension. A VESA or weight match
// can never clear hardware, wall conditions, synchronization or an entire design.
import { networkCoverage } from '@shared/network-coverage';
import { createHash } from 'node:crypto';
import type { EngineeringContext, EngineeringLine as Line, EngineeringSource as Source, Evidence, Finding, ReviewResult } from '@shared/engineering';
import { normalizePart } from '@shared/proposals/catalogIdentity';
import { amplifiers, speakers, calculateMatch } from '../kgear/engine';
import { toAmplifierData, toSpeakerData, checkMatching } from '../origin/engine';
import amps from '../origin/data/amps_seed.json';
import drivers from '../origin/data/speakers_seed.json';

export function key(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}

const identify = (line: Line) => [line.manufacturer, line.model || line.sku].filter(Boolean).join(' ') || line.name;
type Model = Pick<Line, 'manufacturer' | 'model' | 'sku' | 'category' | 'name' | 'description'>;
const label = (l: Model) => [l.name, l.category, l.manufacturer, l.model].join(' ');
const known = (l: Model) => !!l.manufacturer.trim() && !/^(?:|unknown|custom|generic|n\/?a|tbd|tbc|none|various|other)$/i.test((l.model || l.sku).trim());
const audio = /\b(?:audio|speakers?|amplifiers?|amps?|sonos|episode l[iy]nk|streamer|receiver|soundbar|control\s?4 core)\b/i;
const distribution = /\b(?:whole[ -](?:house|home) (?:music|sound|audio|speakers?)|distributed audio|synchroni[sz]\w*|episode l[iy]nk|group(?:ing|ed)? zones?|multi[- ]?room)\b/i;
const wireless = /\b(?:wireless|unwired|without (?:\w+ ){0,5}(?:cables?|wiring|wires?)|no (?:\w+ ){0,3}(?:cables?|wiring|wires?))\b/i;
const mount = /\b(?:mounts?|wall bracket|brackets?)\b/i;
const tv = /\b(?:tv|television|display|oled|qled)s?\b/i;
const lock = /\b(?:deadbolts?|locks?|locksets?)\b/i;
const unclear = /\b(not|unconfirmed|unsupported|except|exclude[sd]?|approx\w*|unknown|or|without|may|estimate\w*|maybe)\b|\?|~/i;
const grade = (x: boolean) => x ? 'verified' : 'incompatible';

function pattern(description: string) {
  if (unclear.test(description) || /\b(?:up to|between|range|max(?:imum)? vesa|vesa max(?:imum)?)\b/i.test(description)) return;
  const matches = [...description.matchAll(/\b(\d{2,4})\s*(?:mm)?\s*[×x]\s*(\d{2,4})\b/gi)];
  if (matches.length !== 1 || !/\bvesa(?:\s+pattern)?\s*[:=]?\s*$/i.test(description.slice(0, matches[0].index))) return;
  if (/^\s*(?:in\b|cm\b|["″]|-|–|to\b)/i.test(description.slice(matches[0].index! + matches[0][0].length))) return;
  return matches[0][1] + ' × ' + matches[0][2];
}

const number = '(?:\\d+[ -])?\\d+\\/\\d+|\\d+(?:\\.\\d+)?';
const lengthUnit = '(?:mm\\b|cm\\b|in(?:ch(?:es)?)?\\b|["″])';
function quantity(value: string, unit: string) {
  const parts = /^(?:(\d+)[ -])?(\d+)\/(\d+)$/.exec(value);
  const amount = parts ? Number(parts[1] ?? 0) + Number(parts[2]) / Number(parts[3]) : Number(value);
  if (!(amount > 0 && Number.isFinite(amount))) return;
  const factor = /^lb/i.test(unit) ? 0.45359237 : /^cm/i.test(unit) ? 10 : /^(?:in|["″])/i.test(unit) ? 25.4 : 1;
  return { value: amount * factor, text: value + ' ' + unit };
}

function weight(description: string, rating: boolean) {
  if (unclear.test(description)) return;
  const prefix = rating ? /\b(?:max(?:imum)? (?:load|weight)|weight capacity|load capacity|rated (?:weight|load)|supports(?: up to)?)\s*[:=]?\s*$/i
    : /\b(?:tv weight|weight(?: without stand)?|weighs)\s*[:=]?\s*$/i;
  const matches = [...description.matchAll(/\b(\d+(?:\.\d+)?)\s*(lbs?|pounds?|kg)\b/gi)];
  if (matches.length !== 1 || !prefix.test(description.slice(0, matches[0].index))) return;
  return quantity(matches[0][1], matches[0][2].replace(/^pounds?$/i, 'lb'));
}

// Presentation checks compare hypothetical option pairs with these same
// rules. Only an unambiguous measurement can establish an incompatibility.
export function displayEquipment<T extends Model>(lines: T[]) {
  // An Apple TV is a source. A rack display and a bracket attached to
  // the television are not a display/mount pair. Keep the real TV and
  // load-bearing mount in the fit check even when sold with accessories.
  const parts = lines.filter(l => !/\b(?:apple tv|fire tv stick|roku (?:stick|player)|rack display|wattbox|soundbar|sonos (?:beam|arc)|speaker mount|projector mount|camera mount)\b/i.test(l.name) ||
    /\b(?:wall mount with soundbar|tv with (?:a )?soundbar|oled|qled)\b/i.test(l.name));
  const displays = parts.filter(l => tv.test(label(l)) && !mount.test(label(l)) &&
    !/\b(?:cables?|remotes?|adapters?|drivers?|holders?|power kits?|splitters?)\b/i.test(l.name));
  const mounts = parts.filter(l => mount.test(label(l)) && (tv.test(label(l)) ||
    (displays.length > 0 && !/speaker|camera|soundbar|projector|rack|ceiling light/i.test(label(l)))));
  return { displays, mounts };
}

export function displayComparison(display: Model, bracket: Model) {
  const identified = known(display) && known(bracket);
  return {
    a: identified ? pattern(display.description) : undefined,
    b: identified ? pattern(bracket.description) : undefined,
    weightTV: identified ? weight(display.description, false) : undefined,
    max: identified ? weight(bracket.description, true) : undefined,
  };
}

// Require explicit measurement names and units. Do not estimate from a photo.
function doorMeasure(text: string, dimension: string) {
  if (unclear.test(text)) return;
  const rx = new RegExp('\\b' + dimension + '\\s*(?:is|of|:|=)?\\s*(' + number + ')\\s*(' + lengthUnit + ')', 'gi');
  const m = [...text.matchAll(rx)];
  if (m.length !== 1 || /^(?:\s*(?:-|to\b|–|,?\s*\d))/i.test(text.slice(m[0].index! + m[0][0].length))) return;
  return quantity(m[0][1], m[0][2]);
}

function supportedRange(text: string, dimension: string) {
  if (unclear.test(text)) return;
  const rx = new RegExp('\\b' + dimension + '\\s*[:=]?\\s*(' + number + ')\\s*(' + lengthUnit + ')?\\s*(?:-|to|–)\\s*(' + number + ')\\s*(' + lengthUnit + ')', 'gi');
  const m = [...text.matchAll(rx)];
  if (m.length !== 1) return;
  const min = quantity(m[0][1], m[0][2] || m[0][4]), max = quantity(m[0][3], m[0][4]);
  if (min && max && min.value <= max.value) return { min, max };
}

function calculator(lines: Line[]) {
  const model = (l: Line) => normalizePart(l.model || l.sku);
  const gear = lines.filter(l => normalizePart(l.manufacturer) === 'kgear');
  const ka = amplifiers.filter(a => gear.some(l => model(l) === normalizePart(a.name)));
  const ks = speakers.filter(s => gear.some(l => model(l) === normalizePart(s.name)));
  const origin = lines.filter(l => normalizePart(l.manufacturer) === 'origin acoustics');
  const oa = amps.filter(a => origin.some(l => model(l) === normalizePart(a.model)));
  const os = drivers.filter(s => origin.some(l => model(l) === normalizePart(s.name)));
  if (ka.length === 1 && ks.length === 1) {
    const candidates = calculateMatch(ka[0], ks[0], 'background-music');
    const note = candidates.map(c => c.impedanceSetting + ' Ω, up to ' + c.maxByImpedance + ' per channel by impedance').join(' / ');
    return 'KGEAR background music calculator • ' + ka[0].name + ' + ' + ks[0].name + ' • ' + (note || 'No matching load');
  }
  if (oa.length === 1 && os.length === 1 && os[0].has_low_z && os[0].impedance_ohms && os[0].power_watts) {
    const a = oa[0], s = os[0];
    const amp = toAmplifierData({
      ...a, id: 0, price: null, formFactor: a.form_factor, lowZChannels: a.low_z_channels, hiZChannels: a.hi_z_channels,
      danteBaseModel: a.dante_base_model, wattsPerChannel2Ohm: a.watts_per_channel_2ohm, wattsPerChannel4Ohm: a.watts_per_channel_4ohm,
      wattsPerChannel8Ohm: a.watts_per_channel_8ohm, wattsPerChannelHiZ: a.watts_per_channel_hiz, totalSystemPower: a.total_system_power,
      btlWatts4Ohm: a.btl_watts_4ohm, btlWatts8Ohm: a.btl_watts_8ohm, btlWattsHiZ70V: a.btl_watts_hiz_70v, btlWattsHiZ100V: a.btl_watts_hiz_100v,
    });
    const speaker = toSpeakerData({ ...s, id: 0, powerWatts: s.power_watts, impedanceOhms: s.impedance_ohms, frequencyResponse: s.frequency_response,
      hasLowZ: s.has_low_z, hasHiZ: s.has_hi_z, hiZTaps: [], isSubwoofer: s.is_subwoofer, speakerType: s.speaker_type });
    return 'Origin low impedance calculator • ' + s.name + ' + ' + a.model + ' • ' + checkMatching(speaker, amp, 'lowZ', null).notes;
  }
}

const audioTests = [
  ['Source selection', 'Choose the intended music source from Control4 without relying on a separate phone stream.'],
  ['Audio transport', 'Confirm the source reaches the remote amplifier across the proposed signal path without any unplanned cabling.'],
  ['Synchronization', 'Play the same source in both zones and check synchronization during grouping and playback.'],
  ['Zone volume', 'Change the remote volume independently and confirm the original zone is unchanged.'],
  ['Equalization', 'Confirm the required EQ adjustments apply to the remote speakers.'],
];

export function sortFindings(result: ReviewResult) {
  const rank = (f: Finding) => f.status === 'verified' ? 4 : (f.critical ? 0 : 2) + (f.status === 'incompatible' ? 0 : 1);
  result.findings.sort((a, b) => rank(a) - rank(b));
  return result;
}

export function localReview(context: EngineeringContext): ReviewResult {
  const result: ReviewResult = { requirements: [], findings: [], warnings: [...context.warnings] };
  const checkedAt = new Date().toISOString();
  const selected = context.lines.filter(l => l.selected && l.quantity > 0);
  const usable = context.sources.filter(s => !s.leadOnly && !s.id.startsWith('answer:') &&
    ['scope', 'designer', 'consultation', 'transcript', 'intake', 'service', 'opportunity'].includes(s.kind));
  if (usable.length > 100) result.warnings.push('Local checks used the first 100 design sources. Review remaining evidence separately.');
  const sources = usable.slice(0, 100);
  const answers = new Map(context.sources.filter(s => s.kind === 'designer').map(s => [s.id, s]));
  const groups = new Map<string, Line[]>();
  for (const line of selected) {
    const room = line.location.trim() || 'Whole project';
    if (!groups.has(room)) groups.set(room, []);
    groups.get(room)!.push(line);
  }
  if (!groups.size) groups.set('Whole project', []);

  // Split multi-room scopes before assigning a signal or measurement. A shared
  // sentence is useful for tracing audio paths but cannot prove a specific door fit.
  const fragments = sources.flatMap(s => s.text.split(/\n|(?<=[.!?])\s+/).slice(0, 100).map(text => ({ ...s, text })));
  const rooms = [...groups.keys()].map(name => {
    const match = new RegExp('(?:^|[^a-z0-9])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9])', 'i');
    return [name, match] as const;
  });
  const byRoom = fragments.map(s => ({ s, rooms: rooms.filter(([, match]) => match.test(s.text)).map(([r]) => r) }));
  const isLynk = (l: Line) => /\bepisode l[iy]nk\b/i.test(label(l)) || (l.manufacturer.trim().toLowerCase() === 'episode' &&
    /^(?:l[iy]nk|ea-300-lynk)$/i.test((l.model || l.sku).trim()));
  const componentsIn = (lines: Line[]) => lines.filter(l => audio.test([l.name.replace(l.manufacturer, ''), l.category, l.model].join(' ')) || isLynk(l));
  const audioRooms = rooms.filter(([room]) => componentsIn(groups.get(room)!).length > 0);
  for (const [room, lines] of groups) {
    const scoped = byRoom.filter(f => groups.size === 1 || f.rooms.includes(room)).map(f => f.s);
    const covered = new Set<string>();
    function group(items: Line[], objective: string, references: Source[], essential = true) {
      const lineIds = items.map(l => l.id);
      for (const id of lineIds) covered.add(id);
      const refs = references.slice(0, 8);
      const id = key([room, objective, ...items.map(l => key([l.id, l.manufacturer, l.model, l.sku, l.description, String(l.quantity), l.system])).sort(),
        ...refs.map(s => key([s.id, s.text]))]);
      const critical = essential && (!items.length || items.some(l => !l.optional));
      const sourceIds = [...new Set(refs.map(s => s.id))];
      const text = refs[0] ? objective + ' “' + refs[0].text.trim().slice(0, 250) + '”' : objective;
      result.requirements.push({ id, text, room, sourceIds, lineIds, critical });
      const issueId = (title: string) => key([id, title]);
      const answer = (title: string) => answers.get('answer:' + issueId(title));
      function add(title: string, status: Finding['status'], detail: string, nextStep: string, alternatives: string[] = [], evidence: Evidence[] = [], core = true) {
        const response = answer(title);
        if (response) {
          evidence.push({ title: response.title, sourceId: response.id, excerpt: response.text.slice(0, 450), checkedAt });
          if (status === 'needs_information') nextStep = 'Review the saved answer against the exact configuration.';
        }
        result.findings.push({ id: issueId(title), requirementId: id, lineIds, status, title, detail, nextStep, alternatives, evidence,
          critical: status === 'incompatible' || (core && critical) });
      }
      const specs = () => items.map(l => ({ title: identify(l), excerpt: l.description.slice(0, 420) || l.name, checkedAt }));
      const incomplete = items.filter(l => !known(l));
      if (incomplete.length) add('Confirm equipment identity', 'needs_information', incomplete.map(l => l.name).join(', '),
        'Confirm the manufacturer, exact model, variant and any relevant firmware.');
      return { add, answer, specs };
    }

    for (const line of lines) {
      const profile = networkCoverage(line);
      if (!profile?.missing.length) continue;
      const { add } = group([line], 'Establish network capacity for ' + identify(line) + '.', []);
      add('Network profile', 'needs_information', profile.missing.join('. ') + '.',
        'Check the manufacturer specifications for this exact revision. Recheck the network and recording plan before presentation.');
    }
    const { displays, mounts } = displayEquipment(lines);
    if (displays.length || mounts.length) {
      const pair = [...displays, ...mounts];
      const { add, specs } = group(pair, 'Fit the display to the intended mounting location.', scoped.filter(s => tv.test(s.text) || mount.test(s.text)));
      if (displays.length !== 1 || mounts.length !== 1 || displays[0].quantity !== mounts[0].quantity || !pair.every(known)) {
        add('Pair each TV with its mount', 'needs_information', 'The room does not identify a unique TV and mount combination in matching quantities.',
          'Match exact models and quantities, including existing or client-supplied equipment. Confirm whether mounting is required.');
      } else {
        const { a, b, weightTV, max } = displayComparison(displays[0], mounts[0]);
        add('VESA pattern', a && b ? grade(a === b) : 'needs_information',
          'Display ' + (a || 'unknown') + ' · Mount ' + (b || 'unknown'),
          a && a === b ? 'Confirm hardware separately.' : 'Check the complete supported pattern list and adapters.',
          a && b && a !== b ? ['Select a mount supporting ' + a + ' mm at the required load.'] : [], specs());
        add('Display weight', weightTV && max ? grade(weightTV.value <= max.value) : 'needs_information',
          'Display ' + (weightTV?.text || 'unknown') + ' · Mount capacity ' + (max?.text || 'unknown'),
          'Confirm rated capacity including attached accessories.', [], specs());
      }
      add('Hardware and clearance', 'needs_information', 'Matching specifications alone do not establish physical fit.',
        'Confirm screw type, mounting surface, outlet or recessed box position, plate clearance and any spacers.', [], [],
        scoped.some(s => /recess|clearance|outlet|power box|in.wall box/i.test(s.text)));
    }

    const locks = lines.filter(l => lock.test(label(l)));
    for (const door of locks) {
      const { add, answer, specs } = group([door], 'Match the door preparation to ' + identify(door) + '.', scoped.filter(s => /door|lock|backset/i.test(s.text)));
      for (const title of ['Door thickness', 'Backset', 'Bore diameter']) {
        const dimension = title === 'Bore diameter' ? 'bore(?: diameter)?' : title;
        const supplied = answer(title);
        const candidates = byRoom.filter(f => (groups.size === 1 || (f.rooms.length === 1 && f.rooms[0] === room)) &&
          ['designer','intake'].includes(f.s.kind) && !/requires?|template|specification|minimum|maximum/i.test(f.s.text) && doorMeasure(f.s.text, dimension));
        const site = supplied ?? (candidates.length === 1 && locks.length === 1 && door.quantity === 1 ? candidates[0].s : undefined);
        const actual = site && (doorMeasure(site.text, dimension) || (supplied && doorMeasure(title + ' ' + site.text, dimension)));
        const exact = doorMeasure(door.description, dimension);
        const range = supportedRange(door.description, dimension) ?? (exact && { min: exact, max: exact });
        const supported = range && (range.min === range.max ? range.min.text : range.min.text + ' to ' + range.max.text);
        const measured = site && !supplied ? [{ sourceId: site.id, title: site.title, excerpt: site.text.slice(0, 420), checkedAt }] : [];
        add(title, actual && range && known(door) ? grade(actual.value >= range.min.value && actual.value <= range.max.value) : 'needs_information',
          'Door ' + (actual?.text || 'unmeasured') + ' · Lock ' + (supported || 'specification missing'),
          actual ? 'Confirm fit against the exact lock and trim template.' : 'Measure and record ' + title.toLowerCase() + ' with units. A photo alone cannot establish fit.',
          [], [...specs(), ...measured]);
      }
      add('Door trim and clearance', 'needs_information', 'Check the actual door edge, jamb and surrounding hardware.',
        'Compare handing, trim clearance and strike preparation with the installation template.', [], [],
        scoped.some(s => /trim|clearance|strike|jamb|handing/i.test(s.text)));
    }

    const components = componentsIn(lines);
    const signals = byRoom.filter(f => (f.rooms.includes(room) || (!f.rooms.length && audioRooms.length === 1)) &&
      (distribution.test(f.s.text) || /control\s?4/i.test(f.s.text) || (wireless.test(f.s.text) && audio.test(f.s.text)))).map(f => f.s);
    const link = components.some(isLynk);
    if (components.length && (link || signals.some(s => distribution.test(s.text) || wireless.test(s.text)))) {
      const from = signals.some(s => /control\s?4/i.test(s.text)) ? 'Control4' : 'the selected source';
      const path = signals.some(s => wireless.test(s.text)) ? ' without adding a new cable' : '';
      const { add } = group(components, 'Verify audio from ' + from + ' to the remote zone' + path + '.', signals);
      for (const [title, step] of audioTests) {
        const core = title === 'Equalization' ? scoped.some(s => /\b(?:eq|equali[sz]\w*|tuning)\b/i.test(s.text))
          : title === 'Zone volume' ? scoped.some(s => /\bvolume\b/i.test(s.text))
          : title !== 'Synchronization' || signals.some(s => distribution.test(s.text));
        add(title, 'testing_required', 'An integration label alone cannot prove this step. Confirm the intended behavior and check the driver and firmware.',
          step.replace('Control4', from === 'Control4' ? from : 'the intended music interface'),
          title === 'Audio transport' ? ['Compare an endpoint with documented support for the required source and grouping. Check wiring and commissioning labor.'] : [],
          [], core);
      }
    }
    const projection = calculator(lines);
    if (projection) {
      const { add } = group(components.length ? components : lines, 'Confirm amplifier loading for the planned wiring.', []);
      add('Channel capacity', 'needs_information', projection, 'Provisional catalog calculation. Confirm actual channel allocation, load, tap and application.');
    }
    for (const line of lines.filter(l => !covered.has(l.id))) {
      const { add } = group([line], 'Confirm the intended use of ' + identify(line) + '.', scoped, false);
      if (known(line)) add('Verify equipment application', 'needs_information',
        'Confirm the function, interfaces and required accessories for ' + identify(line) + '.', 'Review the exact manual and configuration against the scope.');
    }
    if (!lines.length) group([], 'Identify equipment and the customer’s intended outcome.', scoped).add(
      'No selected equipment', 'needs_information', 'No active proposal lines to compare.', 'Save the intended equipment or confirm the existing system.');
  }
  if (context.sources.some(s => s.leadOnly)) result.warnings.push('Unconfirmed notes are leads only. Confirm any changes against this proposal.');
  return sortFindings(result);
}
