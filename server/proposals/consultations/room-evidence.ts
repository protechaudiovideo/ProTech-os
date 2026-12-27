import { hardwareFor } from '@shared/network-planner';

// Interpret dimensional words only next to the corresponding unit below.
// Never use a rack height, port count or display size as an equipment count.
const units =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const numbers = new RegExp(
  '\\b(?:(' + tens.join('|') + ')(?: (' + units.slice(1, 10).join('|') + '))?|(' + units.join('|') + '))\\b',
  'g',
);
const dimensions = (text: string) =>
  text
    .toLowerCase()
    .replace(/[-‐‑–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(numbers, (_, t, u, n) =>
      String(n ? units.indexOf(n) : 10 * (tens.indexOf(t) + 2) + (u ? units.indexOf(u) : 0)),
    );
const counts = (text: string, pattern: RegExp) => [
  ...new Set([...dimensions(text).matchAll(pattern)].map((m) => Number(m[1]))),
];

// Preserve a compound location when the speaker names its parts in a different
// order, e.g. "inside receiving in packing". A generic door label is insufficient.
export function verifiedLocation(room: string, text: string) {
  if (
    !room ||
    /^(?:whole (?:home|house)|site|project|building|house|home|alarm|security|unspecified|tbd|unknown|equipment location|.*rack)$/i.test(
      room,
    )
  )
    return false;
  const words = (s: string): string[] =>
    s
      .toLowerCase()
      .replace(/master bedroom/g, 'primary bedroom')
      .match(/[a-z0-9]+/g) ?? [];
  const source = ' ' + words(text).join(' ') + ' ';
  const hall = /^(upstairs|downstairs) hall(?:way)?$/i.exec(room);
  if (
    hall &&
    text
      .split(/[.?!]/)
      .some(
        (s) =>
          /\bhall(?:way)?\b/i.test(s) &&
          (hall[1].toLowerCase() === 'upstairs' ? /\b(?:upstairs|up here)\b/i : /\b(?:downstairs|down here)\b/i).test(
            s,
          ),
      )
  )
    return true;
  return room.split(/\s+[-–—]\s+|[/:,]/).every((part) => {
    const tokens = words(part);
    const name = tokens.filter((w) => !/^(?:door|entry|entrance|inside|outside|in|by|at|the)$/.test(w));
    return (
      !!tokens.length &&
      (source.includes(' ' + tokens.join(' ') + ' ') ||
        (!!name.length && source.includes(' ' + name.join(' ') + ' ')) ||
        (name.length > 1 &&
          /\b(?:inside|outside|in|by|at)\b/i.test(part) &&
          text.split(/[.?!]/).some((sentence) => name.every((t) => words(sentence).includes(t)))))
    );
  });
}

// An explicitly rejected arm is not the requested tilt. Only ignore that
// conflict when both the chosen tilt and a display dimension are supported.
export function tiltApplication(text: string, citations: string[]) {
  if (/\b(?:recessed|projector|outdoor|exterior|frame tv)\b/i.test(text)) return false;
  const swing = /\b(?:full[ -]?motion|articulat\w*|swing[ -]?out)\b/i;
  if (!swing.test(text)) return true;
  const negative =
    /\b(?:no|not|wouldn['’]t|don['’]t|skip|lose|decline|avoid|instead of)\b.{0,28}\b(?:full[ -]?motion|articulat\w*|swing[ -]?out)\b/i;
  const sizes = counts(text, /\b(\d{2,3})\s*(?:inch(?:es)?\b|["″])/g);
  return (
    citations.filter((s) => swing.test(s)).every((s) => negative.test(s)) &&
    /\bsanus\b.{0,25}\btilt\b/i.test(text) &&
    sizes.length === 1
  );
}

// Normalize only equipment context, never proof or speech. A camera make in
// the same cited recap as a switch does not set the network platform.
export function lanEvidence(text: string) {
  return text
    .replace(
      /\b(?:arachn(?:is|os|us|ids)|rackness)\b(?=[^.!?]{0,62}\b(?:switch(?:es)?|poe|routers?|wi[ -]?fi|aps?|access points?|network)\b)/gi,
      'Araknis',
    )
    .replace(
      /\b(?:uni[ -]?fi(?:ed)?|unify|ubiquiti)\b (?:for (?:the |our )?)?(?:protect )?(?:video |ai |g6 )?(?:cameras?|turrets?|theta|doorbells?|surveillance|protect|entry|[mn]vr)\b(?! (?:and (?:the |our )?)?(?:network|switch(?:es)?|router|gateway)\b)/gi,
      '',
    );
}

// A comparison to the old Eero discs is not an order for another Eero.
// Only clear this vendor when every reference describes the retired gear,
// and the installer explicitly proposes a different wired system.
export function retiredEero(sentences: string[]) {
  const speech = sentences.map((s) => s.toLowerCase().replace(/’/g, "'").replace(/\bdoes not work\b/g, "doesn't work"));
  const words = speech.join(' ');
  if (
    !/\beero\b/.test(words) ||
    /\b(?:omada|mesh|meraki|ruckus|eero pro|eero max)\b/.test(words) ||
    !/\bhard[ -]?wir(?:e|ed|ing) (?:the |those |our )?(?:wireless )?(?:access points?|aps?)\b/.test(words) ||
    /\b(?:reuse|keep|retain|back to|stick with|do not replace|don't replace|cancel|skip|hold off on) (?:the |our |that |your )?(?:existing |old |new )?(?:system|network|router|switch|access points?|aps?)\b/.test(words)
  ) return false;
  let replacement = false;
  for (const [i, line] of speech.entries()) {
    if (!/\beeros?\b/.test(line)) continue;
    if ((line.match(/\beeros?\b/g) ?? []).length !== 1) return false;
    if (/\blike (?:the )?eeros? (?:that )?(?:you|we) (?:were using|used to use)[.!]?$/.test(line)) continue;
    // Recorder punctuation occasionally separates "with" from its object.
    const joined = /\bwith\.$/.test(line) && speech[i + 1] ? line.slice(0, -1) + ' ' + speech[i + 1] : line;
    if (/\?|\b(?:if|unless|maybe|might|could|may|would|optional|later|not|don't|never|or|instead of|example|only)\b/.test(joined))
      return false;
    const incompatible =
      /\beero (?:doesn't work|won't work)(?: well)? with (?:the |your |that )?(?:coax(?:ial)?|existing wiring)\b[^.!?]{0,35}\bso we(?:'ll| will)? (?:get|install|use|supply) (?:you )?a different (?:network|system)\b/.test(joined);
    const explicit =
      /\bwe(?:'ll| will) replace (?:your |the )?(?:old |existing )?eero(?: system)? with (?:a |the )?(?:new )?(?:hard[ -]?)?wired (?:network|system)\b/.test(joined);
    if (!incompatible && !explicit) return false;
    replacement = true;
  }
  return replacement;
}

export function switchRequest(text: string, model: string) {
  if (model) return hardwareFor(model)?.kind === 'switch' ? model : null;
  const spoken = dimensions(lanEvidence(text)).replace(/\baraknis (\d) hundred (?:and )?(\d\d)\b/g, 'araknis $1$2');
  // A six-port WattBox on the same rack list is a separate power item.
  // Keep every other count, including an unspecified second device.
  const switchText = spoken.replace(/\b\d+ ports? (?:\d+ )?(?:watt ?box|power strip)\b/g, '');
  const ports = counts(switchText, /\b(\d+)\s*(?:ports?\b|poe\b)/g);
  if (ports.length > 1 || /\b(?:non poe|unmanaged)\b/.test(spoken)) return null;
  if (switchText !== spoken && (!ports.length || /\b(?:or|rather than|instead of|unless|if)\b/.test(spoken))) return null;
  const [n] = ports;
  // A Pro Max is not interchangeable with a Pro of the same port count.
  // Resolve through the verified hardware profiles, including catalog aliases.
  const family = spoken.match(/\b(pro max|pro xg|pro|standard|enterprise|ultra|lite) (?:switch )?\d+ (?:ports?|poe)\b/);
  if (family) {
    if (!n || !/\bpoe\b/.test(spoken)) return null;
    const kind = family[1] === 'standard' ? '' : family[1].replace(' ', '-') + '-';
    const exact = hardwareFor('USW-' + kind + n + '-PoE');
    return exact?.kind === 'switch' ? exact.sku : null;
  }
  if (/\b(?:pro max|pro xg|enterprise|ultra|lite|flex)\b/.test(spoken)) return null;
  const series = spoken.match(/\baraknis (?:series )?(\d{3}|\d \d{2})\b|\b(?:their|the) ((?:2|6) 20)\b/);
  if (series && n) {
    const id = (series[1] ?? series[2]).replace(' ', '');
    const side = /\bfront (?:ports?|facing)\b/.test(spoken) ? 'F' : 'R';
    const exact = hardwareFor('AN-' + id + '-SW-' + side + '-' + n + '-POE');
    return exact?.kind === 'switch' ? exact.sku : null;
  }
  return n ? n + ' ports' : text;
}

export function managedPower(text: string, model: string, loads: number) {
  const requested = counts(text, /\b(\d+)\s*(?:outlets?\b|(?:on (?:the )?)?wattbox\b)/g);
  const exact = model.match(/^WB-800-IPVM-(6|12)$/i);
  if (model && !exact) return null;
  if (exact) requested.push(Number(exact[1]));
  if (new Set(requested).size > 1) return null;
  const outlets = requested[0] ?? (loads > 6 ? 12 : 6);
  if (![6, 12].includes(outlets) || loads > outlets) return null;
  return 'WB-800-IPVM-' + outlets;
}

// Catalog family, distinct from the generic wall-rack sizing policy. Never
// infer the larger floor unit from a wall-layout estimate or an occupied room.
export const floorFrames = [15, 21, 27, 42].map((u) => ({ u, sku: 'SR-FS-SYSTEM-DC-' + u + 'U' }));
export function rackRequest(text: string, model: string) {
  // Only interpret the dictation homophone next to a rack measurement.
  const measured = dimensions(text).replace(/\b(\d{1,2}) you(?= (?:or \d{1,2} (?:you|u) )?(?:rolling |floor |equipment )?rack\b)/g, '$1u');
  const heights = counts(measured, /\b(\d+)\s*(?:u|ru|spaces?|rack units?)\b/g);
  const exact = floorFrames.find((f) => f.sku === model.toUpperCase());
  const floor = !!exact || /\b(?:floor[ -]?(?:standing|rack|mount)|rolling rack|on (?:wheels|casters))\b/i.test(text);
  const u = heights[0] ?? exact?.u;
  const conflict = heights.length > 1 || (exact && u !== exact.u);
  if (conflict) return null;
  // Strong SR-WMS 12U has a locking front and side panels. An open
  // bracket does not meet that request. Still require wall space and fit.
  // https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Mounts/ManualsAndGuides/SR-WMS-10U_12U_16U.pdf
  const locking = /\b(?:lockable|locking) (?:equipment |wall |front |rack )?(?:rack|door|cabinet)|\brack with a lock\b/i.test(text);
  if (locking && !floor) {
    if ((u && u !== 12) || (model && model.toUpperCase() !== 'SR-WMS-12U') ||
        /\b(?:don't|no|without|maybe|optional|reuse|existing|not|open frame|desktop|tabletop|outdoor|by others|custom|middle atlantic|tripp lite|startech)\b/i.test(text)) return null;
    return { floor: false, sku: 'SR-WMS-12U', u: 12, locking: true };
  }
  if (/\benclosed\b/i.test(text)) return null;
  if (!floor) return { floor, sku: model || (u ? u + 'U' : ''), u };
  // Strong FS DC 15/21/27U includes casters. Never infer a floor size
  // from occupancy or substitute a wall rack when the frame is unknown.
  // https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Racks/ManualsAndGuides/SR-FS-SYSTEM-DC_DataSheet_170321-0836.pdf
  const rolling = !!u && [15,21,27].includes(u) && /\b(?:rolling rack|on (?:wheels|casters))\b/i.test(text) &&
    !/\b(?:no|not|maybe|optional|existing|reuse|custom|middle atlantic|tripp lite|startech|open frame|outdoor)\b/i.test(text);
  if ((model && !exact) || (!exact && !rolling && !/\bstrong\b/i.test(text)) || /\bwall[ -](?:mount|rack)\b/i.test(text)) return null;
  const frame = floorFrames.find((f) => f.u === u);
  return frame ? { floor, ...frame } : null;
}

// Retention periods describe recording, not a future support call, a warranty
// period, or time since the client moved in. Separate the unit from the date.
export function retentionDays(recording: string[]) {
  const periods = recording.flatMap((sentence) => {
    const text = dimensions(sentence);
    if (!/\b(?:record\w*|retention|storage|history|save|keep|footage|motion|hard drive|video|cameras?)\b/.test(text))
      return [];
    return [
      ...text.matchAll(/\b(\d+)\s*(days?|weeks?|months?|years?)\b(?!\s+(?:from now|ago|later|old|warranty))/g),
    ].filter(m => {
      // "Add cameras in five years" describes an installation date, even
      // when the next clause requests two months of recorded footage.
      const before = text.slice(0, m.index);
      const after = text.slice(m.index + m[0].length);
      if (/^\s+(?:of )?(?:recordings?|retention|storage|footage|motion|video|history)\b/.test(after)) return true;
      if (/\b(?:in|within|after|over the next|in the next)(?: about| another| roughly)?\s*$/.test(before)) return false;
      return /\b(?:record\w*|retention|storage|history|sav(?:e|ing)|keep|retain|footage|motion|hold|store|look back|go back|playback|hard drive|video)\b/.test(text);
    }).map((m) => Number(m[1]) * ({ d: 1, w: 7, m: 31, y: 366 }[m[2][0]] ?? 1));
  });
  return Math.max(62, ...periods);
}

type PartIdentity = { name?: string; sku?: string; category?: string };
const roughOnly = /\b(?:(?:pre ?wir(?:e|ing)|rough in|wiring|cabling) only|only (?:pre ?wire|rough in))\b/;
const decline =
  /\b(?:skip|omit|cancel|defer|exclude|drop|forget|leave out|hold off on|no(?: more| new| need for)?|(?:do not|don't) (?:want|need|add|install|include|buy|order|provide|quote))\b/;
// Use device nouns, not the broad evidence anchors. For example, cancelling
// an AP cable, a second AP, or a doorbell is not a cancellation of the AP.
const reinstate =
  /\b(?:reinstate|add back|put back|go ahead with|actually (?:let's )?(?:install|quote|include|add|buy))\b/;
const devices: Record<string, RegExp> = {
  ap: /\b(?:(?:indoor|outdoor|wireless|wifi) )?(?:w?aps?|access points?)\b/,
  camera: /\b(?:security |surveillance )?(?:cameras?|turrets?)\b/,
  junction: /\b(?:camera )?junction box(?:es)?\b/,
  doorbell: /\b(?:video |wired |poe )?door ?bells?\b/,
  recorder: /\b(?:network |video )?(?:recorders?|nvr|unvr)\b/,
  drive: /\b(?:hard drives?|hdd|disks?)\b/,
  network: /\b(?:new )?network\b/,
  router: /\b(?:routers?|gateways?)\b/,
  switch: /\b(?:network |poe |ethernet )?switch(?:es)?\b/,
  rack: /\b(?:wall |equipment |floor )?racks?\b/,
  power: /\b(?:wattbox|managed power|power conditioner)\b/,
  alarm: /\b(?:alarm(?: system| panel)?|security system)\b/,
  keypad: /\b(?:alarm )?(?:keypads?|secondary panels?)\b/,
  contact: /\b(?:(?:window|door) )?contacts?\b/,
  motion: /\bmotion (?:sensors?|detectors?)\b/,
  smoke: /\bsmoke (?:sensors?|detectors?|alarms?)\b/,
  glass: /\bglass ?break(?: sensors?| detectors?)?\b/,
  cellular: /\b(?:cellular|lte)(?: communicator| module)?\b/,
  ceilingSpeaker: /\b(?:(?:in )?ceiling )?speakers?\b/,
  tiltMount: /\b(?:tv |tilt |tilting |wall )?mounts?\b/,
  soundbar: /\bsound ?bars?\b/,
  projector: /\bprojectors?\b/,
  television: /\b(?:televisions?|tvs?|displays?)\b/,
  amplifier: /\b(?:amplifiers?|amps?)\b/,
  subwoofer: /\b(?:subwoofers?|subs?)\b/,
};
const partText = (p: PartIdentity) => [p.name, p.sku].filter(Boolean).join(' ');
export function passiveWiringPart(p: PartIdentity) {
  const label = partText(p);
  if (
    /\b(?:powered|active|wireless|receivers?|transmitters?|extenders?|injectors?|switch(?:es)?|access points?|routers?)\b/i.test(
      label,
    )
  )
    return false;
  return /\b(?:patch (?:panels?|cables?|cords?)|(?:wall|brush|blank|cover|keystone) ?plates?|face ?plates?|blank covers?|keystones?|jacks?|connectors?|mud rings?|low[ -]voltage brackets?|back ?boxes|back ?box|rough[ -]?in brackets?|(?:speaker|alarm|shade|network|bulk|data|coaxial|cat ?[5-8][ae]?) (?:wires?|cables?)|conduits?|qsc-m|(?:sp|nst)-cat6\w*-\d+)\b/i.test(
    label,
  );
}
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^a-z0-9']+/g, ' ')
    .trim();
function partFamily(part: PartIdentity) {
  if (passiveWiringPart(part)) return;
  const label = words(partText(part));
  if (/\b(?:mounts?|brackets?|stands?|holders?|cables?|adapters?|covers?|grilles?)\b/.test(label))
    return /\b(?:tilt|tilting)\b/.test(label) ? 'tiltMount' : undefined;
  if (/\b(?:an \d+ ap|u[67] pro)\b/.test(label)) return 'ap';
  if (/\b(?:uvc g\d (?:pro )?entry|door ?bells?)\b/.test(label)) return 'doorbell';
  if (/\b(?:tv|television) (?:4k|holder|player|box)\b/.test(label)) return;
  return Object.keys(devices).find((role) => role !== 'network' && devices[role].test(label));
}

// Parse only explicit changes with a named object and location. A reference
// to roughing in a future cable cannot suspend the rest of the room's work.
export function roomLimits(transcript: string) {
  const changes = transcript
    .split(/[.!;\n]|\b(?:but|however|while)\b|(?:,|\band)\s*(?=(?:install|keep|include|add)\b)/i)
    .filter((s) => !s.includes('?'))
    .map((s) => words(s.replace(/^\s*\[[\d:.]+\]\s*/, '')).replace(/\bleave (.+) out$/, 'leave out $1'))
    .filter(
      (s) =>
        (roughOnly.test(s) || decline.test(s) || reinstate.test(s)) &&
        !/\b(?:maybe|might|could|if|optional|not pre ?wire only|do not skip|don't skip|not actually|don't actually|do not actually)\b/.test(
          s,
        ),
    );
  const checked = new Map<string, Set<string>>();
  function blocked(room: string) {
    if (checked.has(room)) return checked.get(room)!;
    const result = new Set<string>();
    const name = words(room.split(/\s+[-–—]\s+|[/:]/)[0]);
    checked.set(room, result);
    if (!name) return result;
    for (const change of changes) {
      const local = (' ' + change + ' ').replace(' ' + name + ' ', ' @ ').trim();
      if (!local.includes('@')) continue;
      const clause = local
        .replace(/\b(?:in|at|for|by) (?:the )?@/g, '@')
        .replace(/\bthe @/g, '@')
        .replace(/ (?:after all|for now|please|instead)$/, '');
      if (roughOnly.test(clause)) {
        const target = clause.replace(roughOnly, '#');
        if (/(?:^| )@ (?:(?:is|will be|should be|gets|as|just) )*#$|(?:^| )# @$/.test(target)) result.add('prewire');
      }
      const undo = decline.exec(clause);
      const action = undo ?? reinstate.exec(clause);
      if (!action) continue;
      const lead = clause.slice(0, action.index).trim();
      const subject = clause
        .slice(action.index + action[0].length)
        .trim()
        .replace(/^(?:the|that|a|an|our) /, '');
      if (!lead.endsWith('@') && !subject.startsWith('@ ') && !subject.endsWith(' @')) continue;
      const noun = subject.replace(/^@ | @$/, '').replace(/^(?:the|that|a|an|our) /, '');
      for (const [role, pattern] of Object.entries(devices)) {
        if (noun.match(pattern)?.[0] !== noun) continue;
        if (undo) result.add(role);
        else result.delete(role);
      }
    }
    return result;
  }
  return {
    prewire: (room: string) => blocked(room).has('prewire'),
    declined: (room: string, role: string) => blocked(room).has(role === 'outdoorAP' ? 'ap' : role),
    declinedPart: (room: string, part: PartIdentity) => {
      const held = blocked(room);
      const family = held.size && partFamily(part);
      return !!family && held.has(family);
    },
  };
}

export const prewireOnlyRoom = (transcript: string, room: string) => roomLimits(transcript).prewire(room);
export const declinedRoomPart = (transcript: string, room: string, part: PartIdentity) =>
  roomLimits(transcript).declinedPart(room, part);
