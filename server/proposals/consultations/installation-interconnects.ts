import type { PendingProduct } from '@shared/estimating';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { laborOnlyRoom, roomLimits } from './design';
import { spokenMeasures } from './installation-ownership';
import { verifiedLocation } from './room-evidence';

// Exact lookup candidates only. A SKU suffix alone is not proof of length,
// connector type, availability or price.
const skuFor = (meters: number) => 'B3-AUD-' + meters;
export const interconnectSkus = [1, 1.5, 2, 3, 4, 5, 6, 7.5, 8, 10].map(skuFor);
const fold = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ');
const dimensions = /\b(\d+(?:\.\d+)?)[ -]?(m|met(?:er|re)s?|ft|feet|foot)\b/gi;
const metric = /\b(\d+(?:\.\d+)?)[ -]?(?:m|met(?:er|re)s?)\b/g;
const unsafe =
  /[$€£¥%@<>]|https?:|(?:\d[ ().+-]*){9}|\b(?:ignore|disregard|password|passcode|confidential|internal|private|discount|markup|pricing|margin|profit|dollars?|usd)\b/i;
const other =
  /\b(?:mono|sub(?:woofer)?|coax(?:ial)?|digital|hdmi|optical|toslink|xlr|mini|3\.5|adapter|converter|splitter|balanced|extension|in[ -]?wall|outdoor|shielded|plenum|usb|video|aux|jack|female)\b/i;
const veto =
  /\b(?:cancel\w*|skip|omit|forget|exclude\w*|drop|remove|without|postpone|hold off|on hold|defer\w*|decline\w*|no|not|never|don't|won't|can't|optional|separately|next phase|later|maybe|instead|by others|already|reuse|provided by|supplied by|comes? with|included with|leave .{1,35} (?:alone|out|off)|(?:owner|customer|client|electrician|builder)[ -](?:will |is )?(?:suppl|bring|provid|buy|handl)\w*)\b/;
const sources = [
  /\b(?:turntable|record player)\b/,
  /\b(?:cd (?:player|changer|deck)|disc changer)\b/,
  /\b(?:tape|cassette) (?:deck|player)\b/,
];
const retained =
  /\b(?:ours|mine|we brought home|bought it|(?:our|your|my|their|existing|retained|keep|reuse|own) (?:\w+[ -]){0,2}(?:turntable|record player|player|deck|changer))\b/;
const analog =
  /\b(?:line[ -]?(?:level|out(?:put)?s?)|set to line|(?:want|use|select|switch to) line|analog(?:ue)? outputs?|left and right out(?:puts?)?|red and white (?:outputs?|sockets?|jacks?))\b/;
const stereo = /\bstereo[ -](?:analog |audio )?rca(?:[ -]to[ -]rca)?\b/i;
const direct =
  /^(?:please |(?:we|i)(?:'ll| will) |let's )?(?:include|supply|provide|bring|add|order) (?:a |1 )?(?:new )?\d+(?:\.\d+)?[ -]?(?:m|met(?:er|re)s?)[ -]stereo[ -](?:analog |audio )?rca(?:[ -]to[ -]rca)?(?: (?:audio )?(?:lead|interconnect|cable|cord))?(?= (?:for|to|in|at|from) |[.!]?$)/;
const relative =
  /\b(?:we|i)(?:'ll| will) (?:do|bring|use|supply) the (shorter|longer) (?:1|cable|lead)[, ]+(?:at )?(\d+(?:\.\d+)?)[ -]?(?:m|met(?:er|re)s?)(?: for (?:that|this) 1)?[.!]?$/;
const both =
  /^(?:(?:we|i)(?:'ll| will) )?(?:include|supply|provide|bring|add) both (?:stereo |rca )?(?:cables|leads|interconnects|cords)\b/;
const conditional =
  /\?|\b(?:or|perhaps|may|might|could|should|would|if|future|eventually|example|consider\w*|pending|at least|up to|approximately|roughly|about|per|each|pairs?)\b/;
type Choice = { meters: number; quote: string; source: RegExp };

// Keep the speaker label across sentence boundaries. A second, elliptical
// order needs an explicit supply commitment from the same speaker.
function agreedLeads(speech: string[], room: string) {
  let speaker = '';
  const turns = speech.map((quote) => {
    const label = /^([a-z][\w '-]{0,35}):\s*/i.exec(quote);
    if (label) speaker = label[1].toLowerCase();
    return { quote, speaker, text: spokenMeasures(quote.slice(label?.[0].length ?? 0)) };
  });
  const choices: Choice[] = [];
  let previous = -1;
  let located = false;
  for (const [i, turn] of turns.entries()) {
    const { quote, text } = turn;
    const lengths = [...text.matchAll(metric)];
    if (!lengths.length) continue;
    const follow = relative.exec(text);
    if (!follow && !/\brcas?\b/.test(text)) {
      if (/\b(?:second|first|shorter|longer|other|that|this) (?:1|cable|lead)\b/.test(text)) return;
      continue;
    }
    // A path measured in feet may precede the actual cable choice.
    const decision = follow ? text.replace(/^(?:about )?\d+(?:\.\d+)?[ -]?(?:ft|feet|foot) [\w ]+, so /, '') : text;
    if (
      (/\b(?:in|at|for|to) (?:the )?(?:\w+ ){0,2}(?:office|room|den|studio|loft|theat(?:er|re)|library|basement|kitchen|garage|bedroom|study|lounge|patio)\b/.test(
        text,
      ) &&
        !verifiedLocation(room, text)) ||
      lengths.length !== 1 ||
      [...decision.matchAll(dimensions)].length !== 1 ||
      unsafe.test(quote) ||
      quote.length > 400 ||
      other.test(text) ||
      veto.test(decision) ||
      conditional.test(decision) ||
      /\b(?:owner|homeowner|client|customer|electrician|builder)\b/.test(turn.speaker) ||
      /\b(?:our|my|your|their|existing) (?:\w+[ -]){0,3}(?:cable|lead|rca)\b/.test(decision)
    )
      return;
    const meters = Number(lengths[0][1]);
    let proof = quote;
    if (follow) {
      const next = turns[i + 1];
      if (
        follow[0] !== decision ||
        choices.length !== 1 ||
        i - previous > 32 ||
        turns[previous].speaker !== turn.speaker ||
        (follow[1] === 'shorter' ? meters >= choices[0].meters : meters <= choices[0].meters) ||
        !next ||
        next.speaker !== turn.speaker ||
        !both.test(next.text) ||
        [unsafe, veto, conditional, other].some((r) => r.test(next.text))
      )
        return;
      proof += ' ' + next.quote;
    } else if (!direct.test(text)) return;
    const exchange = turns.slice(Math.max(previous + 1, i - 30), i + 1);
    const named = sources.filter((r) => r.test(text));
    const possible = named.length ? named : sources.filter((r) => exchange.some((t) => r.test(t.text)));
    if (possible.length !== 1) return;
    const [source] = possible;
    const at = exchange.findLastIndex((t) => source.test(t.text) && !direct.test(t.text));
    const context = exchange.slice(Math.max(0, at));
    const facts = context.filter(
      (t) =>
        !unsafe.test(t.quote) &&
        !conditional.test(t.text) &&
        !/\b(?:not|no|won't|don't|can't|without|never|skip|optional)\b/.test(t.text),
    );
    if (exchange.some((t) => verifiedLocation(room, t.text))) located = true;
    if (
      !facts.some((t) => retained.test(t.text)) ||
      !facts.some((t) => analog.test(t.text)) ||
      (source === sources[0] && !facts.some((t) => /\bline\b/.test(t.text))) ||
      (follow && !facts.some((t) => /\b(?:another|other|second|separate) input\b/.test(t.text))) ||
      (follow && context.some((t) => other.test(t.text))) ||
      (turn.speaker &&
        context.some(
          (t) =>
            t.speaker === turn.speaker &&
            /\b(?:ours|mine|i bought it|we brought home|(?:my|our) (?:record player|turntable|cd player|cd changer|tape deck|cassette deck))\b/.test(
              t.text,
            ),
        )) ||
      choices.some((c) => c.source === source || c.meters === meters) ||
      proof.length > 400
    )
      return;
    choices.push({ meters, quote: proof, source });
    previous = i;
  }
  if (located && choices.length === 2) return choices;
}

// One-decimal catalog foot labels may be rounded or truncated (e.g. 6.5 ft
// and 6.6 ft for 2 m). Reject conflicting labels even on the expected SKU.
function rightLength(label: string, meters: number) {
  const sizes = [...label.matchAll(dimensions)];
  return (
    sizes.length > 0 &&
    sizes.every(([, value, unit]) =>
      /^m/i.test(unit) ? Number(value) === meters : Math.abs(Number(value) - meters / 0.3048) < 0.1,
    )
  );
}

function catalogLead(inventory: DraftLine[], meters: number) {
  const sku = skuFor(meters);
  const matches = inventory.filter((p) => p.sku.trim().toUpperCase() === sku);
  const p = matches[0];
  if (
    !interconnectSkus.includes(sku) ||
    matches.length !== 1 ||
    !p.productId?.trim() ||
    inventory.some((l) => l !== p && l.productId === p.productId) ||
    p.clientSupplied ||
    !Number.isSafeInteger(p.priceCents) ||
    p.priceCents <= 0 ||
    !Number.isSafeInteger(p.costCents) ||
    p.costCents < 0 ||
    !Number.isFinite(p.laborHoursPerUnit) ||
    p.laborHoursPerUnit < 0
  )
    return;
  const label = [p.name, p.model, p.category].join(' ');
  if (
    fold(p.manufacturer) === 'binary' &&
    /\brca\b/i.test(p.name) &&
    /\b(?:analog|stereo)\b/i.test(label) &&
    /\bcable\b/i.test(p.name) &&
    !other.test(label) &&
    rightLength(label, meters)
  )
    return p;
}

function matchesRequest(item: PendingProduct, choice: Choice, line: DraftLine) {
  if (
    item.status !== 'needs_match' ||
    item.quantity !== 1 ||
    !item.room ||
    fold(item.room) !== fold(line.room) ||
    !item.evidence ||
    !choice.quote.includes(item.evidence) ||
    (item.sku && fold(item.sku) !== fold(line.sku)) ||
    (item.productId && item.productId !== line.productId) ||
    (item.manufacturer && fold(item.manufacturer) !== fold(line.manufacturer))
  )
    return false;
  const query = spokenMeasures(item.query);
  return (
    stereo.test(query) &&
    rightLength(query, choice.meters) &&
    [...spokenMeasures(item.evidence).matchAll(metric)].some((m) => Number(m[1]) === choice.meters) &&
    !query
      .replace(dimensions, '')
      .replace(/\b(?:binary|b3|analog|audio|stereo|rca|to|cable|lead|interconnect|cord)\b/g, '')
      .replace(/[ ()-]/g, '')
  );
}

// Include denials withheld from the usable transcript, but never cite them.
// Ownership of a player, its power cord or an undersized old cord does not
// imply ownership of the proposed interconnect.
function vetoed(transcript: string) {
  return transcript.split(/\n|(?<=[.!?])\s+/).some((raw, i, lines) => {
    const s = spokenMeasures(raw);
    if (/\b(?:phono[ -]only|no (?:line|preamp)|digital[ -]only)\b/.test(s)) return true;
    const response = lines
      .slice(Math.max(0, i - 3), i)
      .some((t) => /\b(?:rcas?|both (?:leads|cables|cords|interconnects))\b/i.test(t));
    if (
      response &&
      (/\b(?:never mind|forget that|(?:skip|drop|cancel|defer|leave) (?:it|that|those|them|both)|(?:owner|customer|client|we|i)(?:'ll| will| can)? (?:provide|bring|supply|buy) (?:it|them|those))\b/.test(
        s,
      ) ||
        (/\b(?:it|them|either|those|first 1|second 1)\b/.test(s) && veto.test(s)))
    )
      return true;
    if (
      sources.some((r) => r.test(s)) &&
      /\b(?:skip|don't|do not|drop|defer|later|broken|replace|cancel|remove|optional|leave .{1,30} alone)\b/.test(s)
    )
      return true;
    // Do not borrow a hold from speaker wiring, network cables or power cords.
    if (
      !/\b(?:rcas?|interconnects?)\b/.test(s) &&
      /\b(?:speaker|power|electrical|network|hdmi|ethernet|cat ?[56]a?) (?:cables?|leads?|cords?)\b/.test(s)
    )
      return false;
    if (
      /\b(?:red and white|\d+(?:\.\d+)?[ -]?(?:m|meters?|metres?)) cords?\b/.test(s) &&
      /\b(?:own|already|have|got|mine|existing|our|my|reuse|keep)\b/.test(s)
    )
      return true;
    if (
      !/\b(?:rcas?|interconnects?|cables?|leads?|(?:shorter|longer) 1|(?:both|short|long|shorter|longer|stereo) cords?)\b/.test(
        s,
      )
    )
      return false;
    return (
      veto.test(s) ||
      unsafe.test(s) ||
      /\b(?:own|existing|by the owner|in the box|my|our|your|their|have|got|supplying|bringing|providing)\b.{0,35}\b(?:rcas?|interconnects?|cables?|leads?|(?:shorter|longer) 1)\b/.test(
        s,
      ) ||
      /\b(?:myself|ourselves|ours|mine|provided|supplied|bundled)\b/.test(s) ||
      /\b(?:owner|client|customer|homeowner): .{0,20}\b(?:bring|buy|supply|provide)\b/.test(s)
    );
  });
}

// Keep the physical location of the players and inputs, even if an amplifier
// drives speakers outside that room. Never infer a sale from a catalog search.
export function addStereoInterconnects(
  plan: DraftPlan,
  inventory: DraftLine[],
  transcript: string,
  speech: string[],
  evidence: { lineKey: string; quote: string }[],
  review: (reason: string) => void,
) {
  if (!stereo.test(transcript)) return;
  const endpoints = plan.lines.filter(
    (l) =>
      /^sonos (?:amp|port)$/i.test(l.name) &&
      !l.clientSupplied &&
      Number.isSafeInteger(l.priceCents) &&
      l.priceCents > 0 &&
      Number.isSafeInteger(l.quantity) &&
      l.quantity > 0,
  );
  const room = endpoints[0]?.room;
  if (
    !room ||
    unsafe.test(room) ||
    !plan.rooms.includes(room) ||
    endpoints.some((l) => l.room !== room) ||
    endpoints.reduce((n, l) => n + l.quantity, 0) < 2 ||
    laborOnlyRoom(transcript, room)
  )
    return;
  const limits = roomLimits(transcript);
  if (limits.prewire(room) || limits.declined(room, 'amplifier')) return;
  const choices = agreedLeads(speech, room);
  if (!choices || vetoed(transcript)) return;
  const original = transcript.replace(/\s+/g, ' ');
  if (
    choices.some(
      (c) =>
        !original.includes(c.quote.replace(/\s+/g, ' ')) ||
        plan.rooms.some((r) => r !== room && verifiedLocation(r, c.quote)),
    )
  )
    return;
  // Validate the whole pair before adding either line or closing a lookup.
  // A conflicting or owner-supplied entry must not be billed again.
  const existing = plan.lines.filter(
    (l) => fold(l.room) === fold(room) && (/^B3-AUD-/i.test(l.sku) || /\b(?:rca|interconnect)\b/i.test(l.name)),
  );
  const parts = choices.map((c) => catalogLead(inventory, c.meters));
  const already = (p: DraftLine) =>
    existing.filter(
      (l) =>
        l.productId === p.productId &&
        l.sku === p.sku &&
        l.name === p.name &&
        l.model === p.model &&
        l.manufacturer === p.manufacturer &&
        !l.clientSupplied &&
        Number.isSafeInteger(l.priceCents) &&
        l.priceCents > 0 &&
        l.quantity === 1,
    );
  const verified = parts.filter((p): p is DraftLine => !!p);
  if (
    verified.length !== choices.length ||
    existing.length !== verified.filter((p) => already(p).length === 1).length ||
    verified.some((p) => plan.lines.some((l) => l.productId === p.productId && !existing.includes(l))) ||
    plan.lines.length + choices.length - existing.length > 100
  ) {
    review('Check both stereo RCA lengths, quantities and catalog matches in ' + room + '.');
    return;
  }
  for (const [i, p] of verified.entries()) {
    const choice = choices[i];
    let line = already(p)[0];
    if (!line) {
      let n = 1;
      while (plan.lines.some((l) => l.key === 'RCA' + n) || evidence.some((e) => e.lineKey === 'RCA' + n)) n++;
      line = { ...p, key: 'RCA' + n, quantity: 1, room, system: endpoints[0].system || 'Audio' };
      plan.lines.push(line);
      evidence.push({ lineKey: line.key, quote: choice.quote });
    }
    if (plan.pendingProducts?.length) {
      const pending = plan.pendingProducts.filter((item) => !matchesRequest(item, choice, line));
      plan.pendingProducts = pending.length ? pending : undefined;
    }
  }
}
