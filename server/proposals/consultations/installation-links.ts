import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { cleanTranscript, laborOnlyRoom, roomLimits, suppliedEquipmentOnly, wiringOnly } from './design';
import { spokenMeasures } from './installation-ownership';
import { addStereoInterconnects, interconnectSkus } from './installation-interconnects';

const leads: Record<string, string> = {
  '1.5m': 'B6-4K2-1.5',
  '2m': 'B6-4K2-2',
  '3m': 'B6-4K2-3',
  '7.5m': 'B6-4K2-7.5',
  '20ft': 'Highwings-HDMI-20FT-8K',
};
const extender = 'B-660-EXT-444-40';
const overhead = 'SM-PROJ2-L-BLK';
export const linkSkus = [...Object.values(leads), extender, overhead, ...interconnectSkus];
const unsafe =
  /[$€£¥%@<>]|https?:|(?:\d[ ().+-]*){9}|\b(?:ignore|disregard|password|passcode|confidential|internal|private|discount|markup|pricing|margin|profit|dollars?|usd)\b/i;
const excluded =
  /\b(?:no|never|not|without|skip|omit|cancel|drop the|defer\w*|remove|exclude|forget|leave out|hold off|don['’]t|won['’]t|reuse|existing|already|by others|(?:my|our|your|(?:we|i)(?:['’]ve)? (?:have|own|got)) (?:\S+ ){0,4}(?:hdmi|extender|cable|mount)|(?:owner|client|customer|electrician|builder|contractor)[ -](?:will |is )?(?:provid|own|ha[sv]|bring|suppl|buy|handl)\w*|(?:supplied|provided) by|comes with|included with)\b/i;
const tentative =
  /\?|\b(?:maybe|might|could|possibly|would|should we|if|or|future|later|eventually|optional|alternate|separately|as an option|example|last job|next phase|consider\w*|pending|approximately|up to|about|at least)\b/i;
const ordered =
  /\b(?:include|bring|order|install|provide|add|supply|pull|run|put in|(?:we|i)(?:['’]ll| will) (?:do|get|use)|gets an? (?:hd[ -]?base[ -]?t|extender))\b/i;
const hdmi = /\bhdmi(?:s| cables?| leads?| cords?)?\b/i;
const hdbaset = /\bhd[ -]?base[ -]?t\b/i;
const mount = /\b(?:projector (?:ceiling )?(?:mount|bracket)|(?:mount|bracket) for (?:the |a )?projector)\b/i;
const measures = /\b(\d+(?:\.\d+)?)[ -]?(m|met(?:er|re)s?|feet|foot|ft)\b/g;
const words = (s: string) =>
  ' ' +
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim() +
  ' ';
const same = (a: string, b: string) => words(a) === words(b);
const leadSku = (length: RegExpMatchArray) => leads[length[1] + (/^m/.test(length[2]) ? 'm' : 'ft')];
const isLead = (l: DraftLine) => Object.values(leads).includes(l.sku);
const topicOf = (l: DraftLine) =>
  isLead(l) ? hdmi : l.sku === extender ? hdbaset : l.sku === overhead || mount.test(l.name) ? mount : null;

type Proof = { lineKey: string; quote: string };
type Choice = { room: string; sku: string; quantity: number; quote: string; counted?: boolean };

// A measured path is not a sale unit. Only recover an agreed cable length or
// an explicit point-to-point kit. Never price a matrix, a pole or a bundled lead.
export function addInstallationLinks(plan: DraftPlan, inventory: DraftLine[], transcript: string, evidence: Proof[]) {
  const speech = cleanTranscript(transcript);
  if (!speech.length || !plan.lines.length || suppliedEquipmentOnly(transcript) || wiringOnly(speech)) return;
  const review = (reason: string) => {
    const q = 'Design review · ' + reason;
    if (!plan.openQuestions.includes(q)) plan.openQuestions.push(q);
    plan.finished = false;
  };
  const raw = transcript.split(/\n|(?<=[.!?])\s+/);
  const limits = roomLimits(transcript);
  const rooms = (test: RegExp) => [...new Set(plan.lines.filter((l) => test.test(l.name)).map((l) => l.room))];
  const projectors = rooms(/\bprojector\b/i);
  const displays = rooms(/\b(?:television|tv|display|projector)\b/i);
  const location = (candidates: string[], quote: string) => {
    const named = candidates.filter((r) => words(quote).includes(words(r)));
    if (named.length === 1) return named[0];
    const specified =
      /\b(?:in|for|to|at) (?:the )?(?:\w+ ){0,2}(?:room|bedroom|den|office|theat(?:er|re)|studio|library|gym|kitchen|patio|porch|garage|basement|loft)\b/i;
    if (plan.rooms.some((r) => words(quote).includes(words(r)))) return '';
    return candidates.length === 1 && !specified.test(quote) ? candidates[0] : '';
  };
  // Include refusals in redacted sentences too, but never use them as evidence.
  const veto = (topic: RegExp, room: string) =>
    raw.some(
      (s) =>
        topic.test(s) &&
        (excluded.test(s) || /\b(?:deferred|optional|price separately|next phase)\b/i.test(s)) &&
        (!plan.rooms.some((r) => words(s).includes(words(r))) || words(s).includes(words(room))),
    );
  const responseTo = (quote: string, check: (response: string) => boolean) =>
    raw.some((s, i) => s.includes(quote) && raw.slice(i + 1, i + 4).some(check));
  const withdrawn = (quote: string) =>
    responseTo(
      quote,
      (response) =>
        /\b(?:it|that|those|this|them|the (?:cables?|leads?|kit|mount))\b/i.test(response) &&
        (/\b(?:skip|omit|cancel|forget|hold off|optional|separately|next phase|defer\w*|maybe later|leave .{1,25} (?:off|out)|don['’]t|do not|never mind|not now)\b/i.test(
          response,
        ) ||
          /\b(?:owner|client|customer|electrician|builder|contractor) (?:will )?(?:suppl|provid|bring|handl)\w*\b/i.test(
            response,
          )),
    );

  // An earlier model selection cannot override a later, room-specific
  // cancellation. A pronoun alone or an unrelated room cannot remove a sale.
  for (const line of [...plan.lines]) {
    const topic = topicOf(line);
    if (!topic || line.clientSupplied || line.priceCents <= 0 || unsafe.test(line.room)) continue;
    const local = raw.filter((s) => topic.test(s) && words(s).includes(words(line.room)));
    const latest = local.at(-1);
    if (!latest || /\?|\b(?:and|but|if|maybe|could|do not skip|don['’]t skip|except)\b/i.test(latest)) continue;
    const text = spokenMeasures(latest);
    const lengths = [...text.matchAll(measures)];
    if (lengths.length && (lengths.length !== 1 || line.sku !== leadSku(lengths[0]))) continue;
    const direct =
      /\b(?:skip|cancel|omit|exclude|remove|drop|leave out|do not (?:add|include|supply)|don't (?:add|include|supply)) (?:the |all |both |any |new |short |in-wall |\d+(?:\.\d+)?[ -]?(?:m|meters?|ft|feet|foot) ){0,4}(?:hdmi|hd[ -]?base[ -]?t|projector (?:ceiling )?mount)\b/i.test(
        text,
      );
    const changed =
      ordered.test(latest) &&
      responseTo(latest, (s) =>
        /\b(?:(?:skip|cancel|omit|do not add|don't add|leave) (?:it|that|those)(?: cable| lead| kit| mount)?(?: out)?|it is optional)[.! ]*$/i.test(
          s,
        ),
      );
    if (!direct && !changed) continue;
    const unique = plan.lines.filter(
      (l) => same(l.room, line.room) && topicOf(l) === topic && (!lengths.length || l.sku === line.sku),
    );
    if (unique.length !== 1 || (line.quantity > 1 && !/\b(?:all|cables|leads|cords)\b/i.test(latest))) {
      review('Confirm which video links remain in ' + line.room + ' after the change.');
      continue;
    }
    plan.lines.splice(plan.lines.indexOf(line), 1);
    const index = evidence.findIndex((e) => e.lineKey === line.key);
    if (index >= 0) evidence.splice(index, 1);
    review('Check the remaining video path in ' + line.room + ' after excluding the withdrawn item.');
  }

  const options = new Map<string, Choice | null>();
  const propose = (kind: string, choice: Choice) => {
    const { room, quote, sku, quantity } = choice;
    if (!room || unsafe.test(room) || unsafe.test(quote) || quote.length > 400 || quantity < 1 || quantity > 99) {
      review('Confirm the location and count for the video connection.');
      return;
    }
    if (laborOnlyRoom(transcript, room) || limits.prewire(room)) return;
    const key = words(room) + kind;
    const prior = options.get(key);
    if (prior !== undefined && (prior?.sku !== sku || prior.quantity !== quantity)) {
      review('Resolve different video connection lengths or counts in ' + room + '.');
      options.set(key, null);
    } else options.set(key, choice);
  };

  for (const [i, quote] of speech.entries()) {
    if (unsafe.test(quote) || excluded.test(quote) || tentative.test(quote)) continue;
    if (!(hdmi.test(quote) || hdbaset.test(quote) || mount.test(quote) || /\bmet(?:er|re)s?\b/i.test(quote))) continue;
    if (withdrawn(quote)) continue;
    const before = speech.slice(Math.max(0, i - 4), i).join(' ');
    const after = speech.slice(i + 1, i + 9).join(' ');
    if (hdbaset.test(quote) && ordered.test(quote) && /\b(?:kit|pair|set|extender|transmitter)\b/i.test(quote)) {
      const room = location(projectors, quote);
      if (!room) review('Identify the display and equipment location for HDBaseT.');
      if (room && !veto(hdbaset, room) && !laborOnlyRoom(transcript, room)) {
        const context = [before, quote, after].join(' ');
        if (
          /\b(?:matrix|orei|audio only|usb|8k|4k120|120\s*hz|fiber|extenders|kits|sets|pairs)\b/i.test(quote) ||
          !/\b(?:install|add|supply|include|provide|get|gets|order|bring|do|use) (?:an? |one |1 |new |the |binary |4k |hdr |extender,? ){0,6}hd[ -]?base[ -]?t\b/i.test(
            quote,
          ) ||
          !/\b4k\b/i.test(context) ||
          !/\bcat(?:egory)?[ -]?(?:6|six)(?:es|a)?\b/i.test(context)
        ) {
          review('Verify the HDBaseT format, quantity and dedicated cable before pricing.');
          continue;
        }
        propose('extender', { room, quote, sku: extender, quantity: 1 });
        const source = plan.lines.some(
          (l) =>
            /apple tv 4k/i.test(l.name) &&
            plan.lines.some((r) => same(r.room, l.room) && /\b(?:receiver|avr)\b/i.test(r.name)),
        );
        review(
          'Check 4K HDBaseT distance and format on a dedicated cable outside the switch. Confirm ' +
            (source ? 'three HDMI connections (streamer to receiver and both extender ends)' : 'both HDMI ends') +
            ', included leads and patch lengths.',
        );
      }
      continue;
    }
    if (mount.test(quote) && ordered.test(quote)) {
      const room = location(projectors, quote);
      if (
        !veto(mount, room) &&
        /\b(?:install|add|supply|include|provide|order|bring|do|use) (?:a |the |one |1 |new |strong ){0,4}black ceiling projector mount\b/i.test(
          quote,
        )
      )
        propose('mount', { room, quote, sku: overhead, quantity: 1 });
      else if (!plan.lines.some((l) => mount.test(l.name)))
        review('Confirm the projector mount type, attachment and finish.');
      continue;
    }
    const text = spokenMeasures(quote.replace(/\bone and a half met(?:er|re)s?\b/gi, '1.5 m'));
    const lengths = [...text.matchAll(measures)];
    if (!lengths.length) {
      if (
        hdmi.test(quote) &&
        ordered.test(quote) &&
        !plan.lines.some(isLead) &&
        /\b(?:short|long|new) hdmi\b|\bhdmi (?:cable|lead|cord)\b/i.test(quote)
      )
        review('Confirm the requested HDMI lead length and check for an included cable.');
      continue;
    }
    // The final length can be stated separately while checking the swing
    // of the screen. Require the cable, TV and HDMI return in the same exchange.
    const arc =
      /\bcable\b/i.test(before) &&
      /\bTV\b/i.test(before) &&
      hdmi.test(after) &&
      /\be?arc\b/i.test(after) &&
      /\b(?:i|we)(?:'ll| will) do the \d+(?:\.\d+)?[ -]?(?:m|met(?:er|re)s?)[.! ]*$/.test(text);
    if (!hdmi.test(quote) && !arc) continue;
    const route = plan.prewire?.find((r) => r.evidence.length >= 8 && quote.includes(r.evidence));
    if (route && route.status !== 'new' && !(arc && route.status === 'unknown')) continue;
    if (
      !ordered.test(quote) &&
      !(route && /\b(?:i|we)'d do\b/.test(text) && /\b(?:do that|go ahead|let['’]s do it)\b/i.test(after))
    )
      continue;
    const room = location(displays, quote);
    if (veto(hdmi, room)) continue;
    const [length] = lengths;
    const inWall = /\bin[ -]?wall\b/i.test(quote);
    const sku = leadSku(length);
    const prefix = text.slice(0, length.index);
    const suffix = text.slice((length.index ?? 0) + length[0].length);
    const count = /\b(\d+)\s+(?:new |binary |highwings )?$/.exec(prefix);
    const unit =
      /(?:^|\s)hdmi(?: cable| lead| cord)?[, ]+(?:at |in |of )?$/.test(prefix) ||
      (/\b(?:install|include|bring|provide|add|order|supply|pull|run|put in|do|get|use) (?:an? |the |only |just |new |in[ -]wall |binary |b6 |4k |highwings |\d+ ){0,6}$/.test(
        prefix,
      ) &&
        /^[ -](?:in[ -]?wall |binary |4k |8k |highwings |short ){0,2}hdmi\b/.test(suffix));
    if (
      !sku ||
      (!unit && !arc) ||
      lengths.length !== 1 ||
      inWall !== (sku === leads['20ft']) ||
      /\b(?:optical|fiber|active|plenum|shielded|outdoor|directional|micro|mini|usb|extender|matrix|conduit|path|distance|hdmi over|monoprice|audioquest)\b/i.test(
        quote,
      ) ||
      (!inWall && /\b(?:8k|2\.1|120\s*hz|highwings)\b/i.test(quote)) ||
      (inWall && /\bbinary\b/i.test(quote)) ||
      /\b(?:pair|each|both|per)\b/i.test(quote) ||
      (!count && /\b(?:cables|leads|cords|hdmis)\b/i.test(quote))
    ) {
      review('Verify the HDMI cable length, count and rating against the chosen path.');
      continue;
    }
    if (arc) review('Verify the HDMI path and cable rating, allowing slack through the full travel of the display.');
    propose(inWall ? 'in-wall' : 'patch', { room, quote, sku, quantity: Number(count?.[1] ?? 1), counted: !!count });
  }

  for (const choice of options.values()) {
    if (!choice) continue;
    const { room, sku, quantity, quote } = choice;
    const equivalent = (l: DraftLine) =>
      sku === overhead
        ? mount.test(l.name)
        : sku === extender
          ? hdbaset.test(l.model) || /\b(?:extender|balun)\b/i.test(l.name)
          : /\bhdmi\b/i.test(l.name) &&
            /\b(?:cable|lead|cord)\b/i.test(l.name) &&
            /\bin[ -]?wall\b/i.test(l.name) === (sku === leads['20ft']);
    const prior = plan.lines.filter((l) => same(l.room, room) && (l.sku === sku || equivalent(l)));
    if (!prior.length && !words(quote).includes(words(room)) && plan.lines.some((l) => l.sku === sku)) {
      review('Confirm whether the existing video connection already covers ' + room + '.');
      continue;
    }
    if (prior.length) {
      if (
        prior.length === 1 &&
        prior[0].sku === sku &&
        prior[0].quantity > quantity &&
        choice.counted &&
        words(quote).includes(words(room)) &&
        !prior[0].clientSupplied &&
        prior[0].priceCents > 0
      ) {
        prior[0].quantity = quantity;
        const proof = evidence.find((e) => e.lineKey === prior[0].key);
        if (proof) proof.quote = quote;
        else evidence.push({ lineKey: prior[0].key, quote });
        review('Check the reduced HDMI quantity in ' + room + ' against the final connections.');
      }
      if (prior.length !== 1 || prior[0].sku !== sku || prior[0].quantity !== quantity)
        review('Verify the existing video item and quantity in ' + room + ' before changing any parts.');
      continue;
    }
    const parts = inventory.filter((l) => l.sku.toLowerCase() === sku.toLowerCase());
    const p = parts[0];
    if (
      parts.length !== 1 ||
      !p.productId ||
      p.clientSupplied ||
      !Number.isSafeInteger(p.priceCents) ||
      p.priceCents <= 0 ||
      !Number.isFinite(p.laborHoursPerUnit) ||
      p.laborHoursPerUnit < 0 ||
      plan.lines.length >= 100
    ) {
      review('Verify a unique active priced catalog item for ' + sku + '.');
      continue;
    }
    let n = 1;
    while (plan.lines.some((l) => l.key === 'V' + n)) n++;
    const key = 'V' + n;
    plan.lines.push({ ...p, key, room, quantity, system: 'Video' });
    if (!plan.rooms.includes(room)) plan.rooms.push(room);
    evidence.push({ lineKey: key, quote });
  }
  addStereoInterconnects(plan, inventory, transcript, speech, evidence, review);
  if (plan.lines.some((l) => l.sku === overhead || mount.test(l.name)))
    review('Check projector mount load, attachment pattern, ceiling support, lens position and required drop.');
}
