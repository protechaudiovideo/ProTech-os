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

// A room name can mention an outdoor feature even when the equipment
// goes inside. Require a statement about that exact space, not a nearby
// building, and keep the exterior restriction if exposure is mentioned.
export function indoorLocation(room: string, sentences: string[]) {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const name = clean(room).replace(/^the /, '');
  if (!name || !verifiedLocation(name, name)) return false;
  const match = new RegExp('\\b' + name + '\\b', 'g');
  let confirmed = false;
  for (const sentence of sentences) {
    const text = clean(sentence.replace(/^[\w '-]{1,32}:\s*/, ''));
    if (!(' ' + text + ' ').includes(' ' + name + ' ')) continue;
    const context = text.replace(match, 'space');
    if (/\b(?:outside|outdoors?|exterior|exposed|unconditioned|open air|rain|wet|humidity|not|isn t|never)\b/.test(context)) return false;
    if (!sentence.includes('?') && /^(?:(?:the|our|this) )?space (?:is|stays|remains) (?:fully |always |entirely )?(?:indoors?|air conditioned|climate controlled)(?: (?:all year|year round))?$/.test(context))
      confirmed = true;
  }
  return confirmed;
}

// An explicitly rejected arm is not the requested tilt. Only ignore that
// conflict when both the chosen tilt and a display dimension are supported.
export function tiltApplication(text: string, citations: string[]) {
  if (/\b(?:recessed|projector|outdoor|exterior|frame tv|motorized|motorised|mant[el]+[ -]?mount|pull[ -]?down|drop[ -]?down)\b/i.test(text)) return false;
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
  const request = dimensions(lanEvidence(text)).replace(/\baraknis (\d) hundred (?:and )?(\d\d)\b/g, 'araknis $1$2');
  // A final, discarded port count cannot compete with the selected
  // size. Keep both counts on questions and conditional comparisons.
  const spoken = /\b(?:want|choose|order|install|add|supply|provide|use|include)\b.+\b\d+ ports?\b.+\bswitch\b/.test(request) &&
    !/\?|\b(?:maybe|if|or|unless|might|could|never|not|no|don['’]t|example|existing|owned|instead of .*instead of)\b/.test(request)
    ? request.replace(/\b(?:instead of|rather than) (?:an? |the )?\d+ ports?(?: switch| 1)?[.! ]*$/, '') : request;
  // A six-port WattBox on the same rack list is a separate power item.
  // Keep every other count, including an unspecified second device.
  const switchText = spoken.replace(/\b\d+ ports? (?:\d+ )?(?:watt ?box|power strip)\b/g, '');
  // A switch family can follow the port count. In “16 port Araknis
  // 620 PoE” the second number identifies the hardware series.
  const ports = counts(switchText.replace(/\baraknis (?:series )?\d{3}\b/g, ''), /\b(\d+)\s*(?:ports?\b|poe\b)/g);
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
  if (series && !n) return null;
  if (series && n) {
    const id = (series[1] ?? series[2]).replace(' ', '');
    const side = /\bfront (?:ports?|facing)\b/.test(spoken) ? 'F' : 'R';
    const exact = hardwareFor('AN-' + id + '-SW-' + side + '-' + n + '-POE');
    return exact?.kind === 'switch' ? exact.sku : null;
  }
  return n ? n + ' ports' : text;
}

export function managedPower(text: string, model: string, loads: number) {
  // In "one WattBox with twelve outlets", one counts the strip, not its sockets.
  const requested = counts(text, /\b(?!1\s+wattbox\b)(\d+)\s*(?:outlets?\b|(?:on (?:the )?)?wattbox\b)/g);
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
// The Strong FS kits supply the same count of 2U shelves and 2U vents.
// https://www.snapav.com/shop/en/snapav/sr-fs-system-dc-42u
export const floorFrames = [[15, 2], [21, 3], [27, 5], [42, 8]].map(([u, included]) => ({
  u, included, sku: 'SR-FS-SYSTEM-DC-' + u + 'U',
}));

// A separate suggestion about wiring or another device doesn't make an
// earlier rack installation in the same sentence optional. Keep the full
// sentence for size, location, ownership and exclusion checks.
export function rackInstruction(sentence: string) {
  const at = sentence.search(/\b(?:and|but) (?:we|i|you) (?:could|might) (?:use|install|add|run|pull)\b/i);
  if (at < 0 || sentence.includes('?')) return sentence;
  const frame = sentence.slice(0, at), extra = sentence.slice(at);
  return /\b(?:install|order|include|add|set up|mount)\b.*\brack\b/i.test(frame) &&
    /\b(?:cables?|wires?|cameras?|speakers?|access points?)\b/i.test(extra) &&
    !/\b(?:rack|cabinet|it|instead|unless|if)\b/i.test(extra) ? frame : sentence;
}

export function rackRequest(text: string, model: string) {
  const measured = dimensions(text);
  if (/\b(?:don't|no|without|optional|reuse|existing|not|by others|skip|omit|cancel|defer)\b/.test(measured)) return null;
  const frame = resolveRack(measured, model);
  // A tentative discussion may precede an actual order. The later
  // sentence must independently specify the same frame. Keep conflicts
  // and ownership checks on the complete evidence.
  const parts = measured.split(/(?<=[.!?]) +/);
  const last = parts.findLastIndex(p => /\b(?:maybe|might|could|possibly|if needed|if requested)\b/.test(rackInstruction(p)));
  if (last < 0 || !frame) return frame;
  const confirmed = parts.slice(last + 1).some((p) =>
    !p.includes('?') && /\b(?:supply|install|include|order|buy|add|we['’]ll do|let['’]s do)\b.*\brack\b/.test(p) &&
    resolveRack(p, '')?.sku === frame.sku,
  );
  return confirmed && frame.sku ? frame : null;
}

function resolveRack(text: string, model: string) {
  // Keep accessory heights out of the frame measurement. Accept "you"
  // as a spoken U only in a rack measurement, never as a quantity.
  const measured = text
    .replace(/\b(\d{1,2}),? you(?= (?:or \d{1,2} (?:you|u) )?(?:\w+ ){0,3}rack\b)/g, '$1u')
    .replace(/\b\d+ *(?:r?u|spaces?|rack units?) (?:vent\w*|shel\w*|(?:patch |blank |vented )?panels?|power strip|ups)\b/g, '');
  const heights = counts(measured, /\b(\d+)\s*(?:u|ru|spaces?|rack units?)\b/g);
  if (/\b\d+ (?:or|to) \d+ *r?u\b/.test(measured)) return null;
  const exact = floorFrames.find((f) => f.sku === model.toUpperCase());
  const modelU = model.match(/-(\d+)U$/i)?.[1];
  const u = heights[0] ?? (modelU ? Number(modelU) : undefined);
  if (heights.length > 1 || (modelU && u !== Number(modelU)) || u === 0) return null;
  const rolling = /\b(?:(?:rolling|mobile) (?:\w+ ){0,3}rack|(?:on|with) (?:wheels|casters)|rack (?:that )?rolls)\b/.test(measured);
  const floor = !!exact || rolling || /\b(?:floor ?(?:standing|rack|mount)|free ?standing)\b/.test(measured);
  const wall = /\bwall ?(?:mount\w*|rack)|\bon (?:the )?wall\b/.test(measured);
  const locking = /\b(?:lockable|locking) (?:\w+ ){0,3}(?:rack|door|cabinet)|\brack (?:with (?:a )?lock|that locks|that (?:we|you) can lock|is lockable)\b/.test(measured);
  if (/\b(?:open frame|desktop|tabletop|outdoor|custom rack|middle atlantic|tripp lite|startech|slide out rack|pull out rack)\b/.test(measured)) return null;
  const swing = /\b(?:swing out|hinged)\b/.test(measured);
  if (/\benclosed\b/.test(measured) && !wall && !floor && !locking) return null;
  if (floor) {
    // Never infer a floor size from occupancy, cross brands or silently
    // substitute a wall unit. Keep larger systems tied to an explicit brand.
    const frame = floorFrames.find((f) => f.u === u);
    if (!frame || wall || swing || (model && !exact) || (!exact && !/\bstrong\b/.test(measured) && (!rolling || u === 42)))
      return null;
    return { floor, ...frame };
  }
  // Only cataloged WMS frames have verified locking doors and swing kits.
  // https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Racks/Cutsheets/StrongWallMountCutSheet.pdf
  if (locking || swing || (wall && /\bstrong\b/.test(measured) && (u === 12 || u === 18)) || /\benclosed\b/.test(measured)) {
    const sku = 'SR-WMS-' + (u ?? 12) + 'U';
    if ((u && u !== 12 && u !== 18) || (model && model.toUpperCase() !== sku)) return null;
    return { floor, sku, u, enclosed: true };
  }
  return { floor, sku: model || (u ? u + 'U' : ''), u };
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
