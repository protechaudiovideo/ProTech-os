import type { Requirement } from './design';
import { hardwareFor } from '@shared/network-planner';
import { roomLimits, verifiedLocation } from './room-evidence';
import { immediateVeto, orderVeto, withdrawnLater } from './order-veto';
import { acceptedOffer } from './design-agreement';
import { networkReply } from './design-named-network';
import { unitsForRoom } from './design-standard-orders';

// Distinguish a direction to use a particular product from a description
// of what the customer uses now. A placement can follow a withdrawal.
function instruction(sentence: string) {
  return spoken(sentence.trim())
    .replace(/^\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s+/, '')
    .replace(/^(?:speaker \d+|[a-z][\w'-]*(?: [a-z][\w'-]*)?):\s*/, '')
    .replace(/^(?:(?:yes|okay|ok|actually|please|so|then|now|instead|you know what)[, ]+)+/, '')
    .replace(/[.!]+$/, '');
}
function orderClause(sentence: string) {
  const target = instruction(sentence).replace(/^take [^,;.!?]+ off and /, '');
  // Keep the whole location for verification if an explanation
  // precedes the imperative. Neither a suggestion nor a question qualifies.
  const clause = target.split(/\bso (?:please )?(?=(?:put|install|add|supply|order|use)\b)/).at(-1)!.replace(/^(?:in|for|at|on) [^,;.!?]+,\s*/, '');
  // "Fit" and "give" are also installation directions. Scope the
  // destination before any exclusion, and require “each” when a
  // single radio count follows a list of rooms.
  if (/^(?:fit|give) (?:the |an? |one |[1-9] |new )/.test(clause) &&
      /\b(?:w?aps?|access points?)\b/.test(clause) &&
      !/\b(?:into|could|would|might|price|budget|example|quote for|idea|estimate of|can|later|possible|cost)\b/.test(clause)) {
    const order = clause.split(/\band leave\b/)[0];
    if (/\band\b/.test(order) && !/\beach\b/.test(order)) return;
    return order;
  }
  if (
    /^(?:(?:let's|let us|(?:i|we)(?:'d|'ll|'re going to|'m going to| are going to| am going to| will| would| want to| need to| would like to)) )?(?:add|install|quote|order|buy|supply|provide|include|put|mount|use|choose|go ahead with)\b/.test(
      clause,
    ) ||
    /^(?:i|we) (?:recommend|want|need) (?:an?|the|one|two|three|four|five|six|new|araknis|indoor|outdoor|\d+)\b/.test(
      clause,
    )
  )
    return target;
}
const uncertain =
  /\?|\b(?:if|unless|example|sample|or|previous|old|own|already|(?:we|i|they|you) (?:have|use|usually|typically|normally)|avoid|instead of|declined|cancel|skip|remove|exclude|optional|don['’]t|by others|supplied by|provided by)\b/i;
const ownerModel =
  /\b(?:my|our|your|their|his|her|client's|owner's) (?:own |current |existing |old )?(?:araknis|an-\d{3}|\d{3}s?|indoor|outdoor|access points?|aps?)\b/;
const namedAP = /\b(?:w?aps?|access points?|wi[ -]?fi)\b/i;
const digits = 'zero one two three four five six seven eight nine'.split(' ');
const spoken = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine)[ -](twenty|thirty)\b/g,
      (_, digit, tens) => String(digits.indexOf(digit)) + (tens === 'twenty' ? '20' : '30'),
    );

// A model number is meaningful beside an AP, rating, or product family.
// A switch series, cable tag, room dimension or price cannot select a radio.
function models(sentence: string) {
  const text = spoken(sentence);
  return [...text.matchAll(/\b(?:an[ -](\d{3})[ -]ap[ -]([io])|(\d{3})s?)\b/g)].flatMap((m) => {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index! + m[0].length);
    if (
      !m[1] &&
      (/^[ -]+(?:square|sq|feet|foot|ft|meters?|watts?|mbps|gbps|dollars?|ports?|switch|router)\b/.test(
        after,
      ) ||
        (/\b(?:switch|router|gateway)\b/.test(text) && !namedAP.test(text)) ||
        (!/\b(?:araknis(?: networks)?|indoor|outdoor|ap|access point|model|series) $/.test(before) &&
          !(namedAP.test(before) && /\banother $/.test(before) && /^ (?:in|for|at|on) /.test(after)) &&
          !/^[, -]+(?:indoor|outdoor|series|w?aps?|wi[ -]?fi|access points?)\b/.test(after)))
    )
      return [];
    const side =
      m[2] ??
      /\b(indoor|outdoor)(?: version of(?: the)?)?(?: araknis)? $/.exec(before)?.[1]?.[0] ??
      /^[, -]+(?:series )?(indoor|outdoor)\b/.exec(after)?.[1]?.[0];
    return [{ series: m[1] ?? m[3], side, sentence, exact: !!m[1] }];
  });
}

export function withoutAccessPointModels(text: string) {
  return spoken(text).replace(/\b(?:an[ -]\d{3}[ -]ap[ -][io]|\d{3}s?)\b/g, '');
}

const place = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/^the /, '')
    .replace(/\bhallway\b/g, 'hall')
    .replace(/\bmaster bedroom\b/g, 'primary bedroom');

// Require a whole-room instruction. "Leave the study TV alone" does not
// cancel a radio there, nor does declining the upstairs hall affect the hall.
export function roomSetAside(sentence: string, room: string) {
  const match = /^(?:let's )?(?:leave (.+?) alone|skip (.+?))(?: for now| please)?$/.exec(
    instruction(sentence),
  );
  return !!match && place(match[1] || match[2]) === place(room);
}

function countPhrase(sentence: string) {
  return instruction(sentence)
    .replace(/\b(two|three|four|five|six|seven|eight|nine)\b/g, (word) => String(digits.indexOf(word)))
    .replace(/\bboth\b/g, '2');
}

function installationCount(phrase: string) {
  const order =
    /^(?:let's (?:just )?)?(?:do|install|include|quote|add) (?:the other |the |all |those )?([2-9])(?: together| for me)?$/;
  const recap = /^all ([2-9]),? (?:done|installed) together$/;
  const commitment =
    /^(?:i|we)(?:'ll| will) (?:send|prepare|write) (?:you )?(?:a |an |the )?(?:proposal|quote|estimate) for (?:the |all )?([2-9]) installed$/;
  return (order.exec(phrase) ?? recap.exec(phrase) ?? commitment.exec(phrase))?.[1];
}

// A proposal for several rooms can start with a recommendation and a
// conditional extension. A counted recap followed immediately by the complete
// list binds one indoor unit to each confirmed room. A label, inventory list,
// or recommendation by itself is never a purchase.
function indoorRecap(
  citations: string[],
  requirement: Requirement,
  series: string,
  positive: (s: string) => boolean,
) {
  const { room, quantity, cites } = requirement;
  const phrases = citations.map(countPhrase);
  const recap =
    /^([2-9]) (?:of (?:those|the|these) )?(?:araknis(?: networks)? )?(\d{3})s?(?: (?:indoor )?(?:access points|aps))?$/;
  const i = phrases.findLastIndex((s) => recap.test(s));
  if (i < 0) return;
  const [, count, model] = recap.exec(phrases[i])!;
  if (
    quantity !== 1 ||
    series !== model ||
    cites[i + 1] !== cites[i] + 1 ||
    !verifiedLocation(place(room), place(citations[i + 1]))
  )
    return null;
  const destinations = instruction(citations[i + 1])
    .split(/,\s*(?:and )?|\s+and\s+/)
    .map(place);
  if (
    destinations.length !== Number(count) ||
    new Set(destinations).size !== destinations.length ||
    !destinations.includes(place(room)) ||
    !destinations.every((s) => /^[a-z][a-z0-9 '-]*$/.test(s) && !uncertain.test(s) && positive(s))
  )
    return null;

  // A question asking for a quote or the installer merely naming a model
  // is insufficient. Require a local confirmation of the same count.
  const approvals = [-1, 2].flatMap((offset) => {
    if (cites[i + offset] !== cites[i] + offset) return [];
    const n = installationCount(phrases[i + offset]);
    return n ? [n] : [];
  });
  if (!approvals.length || approvals.some((n) => n !== count)) return null;
  const recommended = citations
    .slice(0, i)
    .some(
      (s) =>
        models(s).some((l) => l.side === 'i' && l.series === model) &&
        namedAP.test(s) &&
        positive(s) &&
        !uncertain.test(s) &&
        (!!orderClause(s) || /^(?:i|we)(?:'d| would) do (?:an?|one|1) /.test(instruction(s))),
    );
  return recommended ? citations[i] : null;
}

// A conditional choice to add the same product can be superseded by the
// confirmed order. Conditions about access, cost or other trades still hold.
const optionalExtension =
  /^(?:the )?same (?:araknis )?\d{3} indoor(?: (?:access point|ap))? if (?:you|we)(?:'re doing| are doing| do| add| include| want) (?:it|that|that one|that room|this room)$/;

// Use the raw transcript only for vetoes. Filtering price or contact details
// must never turn a later cancellation into a purchase. Nothing from this
// scan can become quote text, a positive model match, or catalog evidence.
export function withdrawnAccessPoint(
  raw: string,
  room: string,
  outdoor: boolean,
  sku: string | undefined,
  quote: string,
) {
  const decision = raw.indexOf(quote);
  const series = sku?.split('-')[1];
  const side = outdoor ? 'outdoor' : 'indoor';
  const otherSide = outdoor ? /\bindoor\b|-ap-i\b/ : /\boutdoor\b|-ap-o\b/;
  for (const line of raw.matchAll(/[^\n.!?;]+[.!?;]?/g)) {
    if (line.index! > decision && roomSetAside(line[0], room)) return true;
    const sentence = spoken(line[0]).replace(/\b(indoor|outdoor) (?:version|unit|model)\b/g, '$1 one');
    if (!sentence.includes(side + ' one') && (!series || !sentence.includes(series))) continue;
    if (
      /\?|\b(?:if|maybe|could|might|optional|(?:don't|do not|never) (?:skip|remove|take|drop|omit|cancel))\b/.test(
        sentence,
      )
    )
      continue;
    for (const clause of sentence.split(/\s+(?:and|but)\s+/)) {
      const stop =
        /\b(?:take|leave(?: out)?|skip|drop|remove|omit|cancel|exclude|scratch|defer|never mind|hold off on|no(?: new| more)?|(?:do not|don't) (?:add|include|install|put|order|quote|want|need)) /.exec(
          clause,
        );
      const owner =
        /\b(?:(?:owner|client|customer|homeowner|builder|electrician)(?: will| is| has|'ll)? (?:suppl(?:y|ies|ying|ied)|provid(?:e|es|ing|ed)|buy(?:s|ing)?|bring(?:s|ing)?|purchas(?:e|es|ing|ed))|(?:i|we)(?:'ll| will| can) (?:buy|purchase|supply|provide|bring|order)|(?:i|we|they)(?:'ve| have)? (?:already )?(?:own|have|bought|ordered|paid for|purchased)) /.exec(
          clause,
        );
      const supplied =
        /\b(?:is |will be )?(?:(?:provided|supplied|purchased) by (?:the )?(?:homeowner|customer|owner|client|builder|electrician)|(?:client|owner|homeowner|customer)[ -](?:provided|supplied))\b/.exec(
          clause,
        );
      if (!owner && !supplied && (!stop || line.index! + stop.index < decision)) continue;
      const verb = owner ?? stop;
      const subject = verb
        ? clause.slice(verb.index + verb[0].length)
        : clause.slice(0, supplied!.index).replace(/^.*?:\s*/, '');
      const target =
        /^(?:(?:the|our|a|an|my|that|own|those|both) )*((?:indoor|outdoor) one|(?:(?:indoor|outdoor|araknis) )*(?:an-)?(\d{3})(?:-ap-[io]|s)?(?: (?:indoor|outdoor|access points?|aps?))*)\b(.*)$/.exec(
          subject.trim(),
        );
      if (!target || otherSide.test(target[1])) continue;
      if (target[2] ? target[2] !== series : target[1] !== side + ' one') continue;
      if (stop?.[0] === 'take ' && !/\boff\b/.test(target[3])) continue;
      if (stop?.[0] === 'leave ' && !/\b(?:off|out)\b/.test(target[3])) continue;
      // A declined cable, bracket or unit in another room cannot cancel this one.
      const tail = target[3]
        .trim()
        .split(/[,;]|\bnot\b/)[0]
        .replace(/^(?:off |off$)/, '');
      if (/^(?:for|at) (?:[$€£]|a cost of\b)|^(?:on|from) the (?:quote|estimate|proposal)\b/.test(tail))
        return true;
      if (/^(?:in|on|at|for) /.test(tail)) {
        if (!verifiedLocation(room, tail)) continue;
      } else if (
        /^\w/.test(tail) &&
        !/^(?:off|out|myself|ourselves|instead|after all|because|please|online|from|due to|now|yesterday)\b/.test(
          tail,
        )
      )
        continue;
      return true;
    }
  }
  return false;
}

// A closing equipment list can name one family for the house, then
// enumerate the total inside and outside separately from the room walk.
// Require a matched total on both sides, a cited recap and a single
// verified model. Do not treat a model number as a purchase count.
export function countedRadios(rows: Requirement[], sentences: string[]) {
  const included = rows.filter(r => r.state === 'include' && (r.role === 'ap' || r.role === 'outdoorAP'));
  if (!included.length || included.some(r => !r.quantity)) return;
  const list = /^(?:(?:we'll|we will|let's) (?:do|use|install) )?(?:araknis|arachn(?:us|is|os|ids)) (\d{3}) (?:aps|access points)(?: in the (?:house|home|building))?$/;
  const totals = /^(?:i think )?(?:we counted |we'll do |we need )?([1-9]\d?) (?:inside|indoors?) and ([1-9]\d?) (?:outside|outdoors?)$/;
  const index = sentences.findLastIndex((s, i) => list.test(instruction(s)) &&
    i + 1 < sentences.length && totals.test(countPhrase(sentences[i + 1]).replace(/\bone\b/g,'1')));
  if (index < 0) return;
  const series = list.exec(instruction(sentences[index]))![1];
  const [, indoor, outdoor] = totals.exec(countPhrase(sentences[index+1]).replace(/\bone\b/g,'1'))!;
  const total = (role: Requirement['role']) => included.filter(r => r.role === role).reduce((n,r) => n + r.quantity!,0);
  if (total('ap') !== Number(indoor) || total('outdoorAP') !== Number(outdoor) ||
    !hardwareFor('AN-' + series + '-AP-I') || !hardwareFor('AN-' + series + '-AP-O') ||
    sentences.flatMap(models).some(m => m.series !== series) ||
    sentences.slice(index+2).some(s => namedAP.test(s) && /\b(?:cancel|instead|skip|optional|decline|keep|reuse|suppl(?:y|ied)|owner|scratch that|no|not|later|defer|only)\b/i.test(s))) return;
  return { index, series, quote: sentences[index] };
}

// The point serving a yard may mount on the building. A coverage remark
// cannot place an order. A physical installation and an independent,
// balanced inside/outside count can agree on one unit without a precise pin.
export const outside = /\b(?:outdoors?|outside|exterior|deck|porch|patio|back ?yard|pool|garden|terrace|driveway)\b/i;

const exposure = /\b(?:roof(?:top|line)?|eaves?|soffit)\b/i;
const exteriorSite = (s: string) => outside.test(s) || exposure.test(s);
export function exteriorPlacement(row: Requirement, citations: string[], rows: Requirement[], raw: string, total: string) {
  if (row.role !== 'outdoorAP' || row.quantity !== 1 || !exteriorSite(row.room) ||
      rows.filter(r => r.role === 'outdoorAP').length !== 1 ||
      citations.some(s => /\b(?:unifi|ubiquiti|ruckus|omada|meraki|wi[ -]?fi (?:7|seven))\b/i.test(s))) return;
  const orders = citations.filter(s => {
    // Match a complete placement. The area must belong to the point,
    // not to another device or to a view through a window.
    const text = instruction(s);
    if (uncertain.test(s) || orderVeto(text.replace(/\bwe(?:'ll| will) have (?=(?:an?|one|1) )/g, 'install '))) return false;
    const part = text.split(/,? (?:and|but) /)[0];
    const order = /\b(?:install|add|mount|put|place|include|(?:we're going to|we are going to|we will|we'll) have) (?:one|1|an?) (?:new )?(?:outdoor )?(?:wi\s*-?\s*fi |wireless )?(?:ap|access point)\b/;
    const pieces = part.split(order);
    if (pieces.length !== 2) return false;
    const [before, after] = pieces.map(t => t.trim().replace(/,$/,''));
    const location = before || after;
    return (!before || !after || after === 'there') && exteriorSite(location) &&
      /^(?:(?:up|out) here )?(?:at|by|under|over|on|in|above) (?:the )?[a-z]+(?: [a-z]+)?$/.test(location);
  });
  const order = orders[0];
  if (orders.length !== 1) return;
  const at = raw.indexOf(order);
  if (at < 0 || at !== raw.lastIndexOf(order) || at >= raw.indexOf(total)) return;
  const tail = (from: string) => raw.slice(raw.indexOf(from) + from.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
  const after = tail(order);
  const reverses = (s: string) => immediateVeto(s) ||
    /^(?:no\b|wait\b|mine\b|ours\b|wrong\b|hold on\b|not yet\b)/.test(instruction(s));
  if (reverses(after[0]) || reverses(tail(total)[0]) || after.some(s => {
    const area = exteriorSite(s) && !otherEquipment.test(s.toLowerCase()) &&
      /\b(?:unit|one|it|radio|device|work|anything|nothing|no|cancel|skip|leave out|scratch|drop|omit|remove|without|instead)\b/i.test(s);
    return (area || namedAP.test(s)) && (orderVeto(s.replace(/\bdrop[ -]ceiling\b/gi, 'ceiling')) ||
      /\b(?:change|move|later|phase|defer|hold|postpone|remove|suppl\w+|buy\w*|provid\w+|purchas\w+)\b/i.test(s));
  })) return;
  const retained = raw.split(/[.!?\n]/).some(s => (exteriorSite(s) || namedAP.test(s)) &&
    /\b(?:owner[- ]supplied|supplied by|already (?:have|own)|ours|mine|by others|labor only|prewire only|(?:buy|supply|provide) (?:it|the (?:outside|outdoor) one))\b/i.test(s));
  if (!retained) return { order, samePlace:verifiedLocation(row.room,order) };
}

// Only the wire is existing. Keep all other caveats and the original evidence.
export function radioInstruction(s: string) {
  if (!/\b(?:install|add|put|include|supply|mount)\b/i.test(s) || !namedAP.test(s) ||
      ownerModel.test(spoken(s)) || /\?|\b(?:if|unless|or|can|already|owned|provided)\b/i.test(s)) return s;
  return s.replace(/\b(on|using|via|to) (?:the )?existing (?=(?:cables?|wires?|wiring|drops?|feeds?|jacks?)\b)/gi, '$1 ');
}

const floorNames = ['Basement', 'First Floor', 'Second Floor', 'Third Floor', 'Fourth Floor', 'Fifth Floor'];
const floorNumber = (room: string) => floorNames.findIndex(name => new RegExp('\\b' + name + '\\b', 'i').test(room));
const floorCount = /\b([1-9]) (?:in|on|for) (?:the |that )?(basement|(?:first|second|third|fourth|fifth|next|this) floor)\b/g;
const otherEquipment = /\b(?:cameras?|sensors?|alarms?|speakers?|switch(?:es)?|detectors?|televisions?|tvs?|shades?|doorbells?|thermostats?|contacts?|drops?|outlets?)\b/i;
const changedOrder = /\b(?:skip|omit|cancel|leave out|scratch|exclude|defer|not doing|hold off|do not|don't|no more|fewer|instead|remove|supplied|provide[ds]? by)\b/i;

// Downgrade unsupported placement detail to independently counted coverage
// areas. Never add a unit, convert an option or infer a new destination.
// Relative floors must fit exactly between two numbered floors.
export function reconcileRadioFloors(input: Requirement[], sentences: string[], transcript: string): Requirement[] {
  const radio = (r: Requirement) => r.role === 'ap' || r.role === 'outdoorAP';
  const orders = input.filter(r => radio(r) && r.state === 'include');
  if (orders.length < 2 || orders.some(r => !r.quantity)) return input;
  if (new Set(orders.map(r => place(r.room))).size !== orders.length) return input;
  const recap = countedRadios(input, sentences);
  if (orders.some(r => r.model && (!recap || r.model.toUpperCase() !==
      'AN-' + recap.series + '-AP-' + (r.role === 'ap' ? 'I' : 'O')))) return input;
  const outdoor = orders.filter(r => r.role === 'outdoorAP');
  const indoor = orders.filter(r => r.role === 'ap');
  if (!indoor.length || (!recap && outdoor.length) || outdoor.length > 1) return input;

  const allocation = new Map<number, Requirement[]>();
  for (const r of indoor) {
    const floor = floorNumber(r.room);
    if (floor < 0 || /\b(?:outdoors?|exterior|outside)\b/i.test(r.room)) return input;
    allocation.set(floor, [...(allocation.get(floor) ?? []), r]);
  }
  if (allocation.size < (recap ? 2 : 3)) return input;

  // Without a numbered model recap require an explicit AP installation,
  // a complete network order and confirmation following the walkthrough.
  const at = recap?.index ?? sentences.findLastIndex(s =>
    /\b(?:install|add|put|include|supply|mount) (?:the |our |new )*(?:access points|aps)\b/i.test(s) &&
    !changedOrder.test(s) && !/\?|\b(?:if|or|maybe|could|existing|only|already|example|reuse|might|later|optional|not|no|never|unless|instead of)\b/i.test(
      radioInstruction(s).replace(/\bcables? already (?:run|installed|pulled)\b/gi, '')));
  if (at < 0 || (!recap && (!input.some(r => r.role === 'network' && r.state === 'include') ||
    sentences.some(s => models(s).length || /\b(?:wi[ -]?fi (?:7|seven)|unifi|ubiquiti|ruckus|omada|meraki|araknis)\b/i.test(s))))) return input;

  const start = at + (recap ? 2 : 1);
  const counts = new Map<number, { n: number; cite: number }>();
  const standby = new Set<Requirement>();
  let previous = -1;
  let relative = false;
  let last = -1;
  for (let i = start; i < sentences.length && i < start + (recap ? 3 : 28); i++) {
    const clause = countPhrase(sentences[i]).replace(/\bone\b/g, '1').split(/,? and (?:then )?(?=(?:an? |the )?(?:alarm|camera|speaker|switch|shade)\b)/)[0];
    if (otherEquipment.test(clause)) break;
    // An extra unit on standby is never part of the base count.
    if (/\b(?:spare|another|extra)\b/.test(clause) && /\b(?:in case|if needed|if necessary|as a spare)\b/.test(clause)) {
      // A spare can share the base unit's room. Separate it only when
      // independently cited after an explicit count for that very floor.
      const floor = floorNumber(clause);
      if (counts.has(floor) && !changedOrder.test(clause)) {
        for (const extra of input) {
          if (extra.role === 'ap' && extra.state === 'optional' && extra.quantity === 1 && extra.cites.includes(i + 1) &&
              floorNumber(extra.room) === floor && !extra.cites.includes(counts.get(floor)!.cite) &&
              allocation.get(floor)?.some(r => place(r.room) === place(extra.room))) standby.add(extra);
        }
      }
      continue;
    }
    const placements = [...clause.matchAll(floorCount)];
    if (!placements.length) continue;
    if (/\?|\b(?:if|maybe|could|or|might|option\w*|pending|later|already|existing|reuse|future|no|not|wire|cable)\b/.test(clause) ||
        changedOrder.test(clause)) return input;
    for (const [, count, label] of placements) {
      const absolute = floorNumber(label);
      if (absolute < 0 && previous < 0) return input;
      if (relative && absolute >= 0 && absolute !== previous + 1) return input;
      if (label === 'this floor' && previous !== 0) return input;
      relative = absolute < 0;
      previous = relative ? previous + 1 : absolute;
      const rows = allocation.get(previous);
      if (!rows || counts.has(previous) || rows.reduce((n, r) => n + r.quantity!, 0) !== Number(count)) return input;
      counts.set(previous, { n: Number(count), cite: i + 1 });
      last = i;
    }
    if (counts.size === allocation.size) break;
  }
  if (relative || counts.size !== allocation.size ||
      (!recap && !sentences.slice(last + 1, last + 6).some(s => /^(?:sounds good|approved|let's do (?:it|that)|go ahead|great|perfect)$/.test(instruction(s))))) return input;

  const limits = roomLimits(transcript);
  const ownership = /\b(?:(?:owner|client|customer|homeowner|builder|electrician)(?: will| is| has|'ll)? (?:buy|install|supply|supplie[ds]|provid\w*|bring|purchas\w*)|(?:i|we)(?:'ll| will| can) (?:buy|provide|purchase|supply|bring|order)|already (?:have|bought|own|ordered)|own (?:the|our)|owner[- ]supplied|provided by|reus\w*|provided elsewhere|by others)\b/i;
  if (transcript.split(/[.!?\n]/).some(s => /\b(?:w?aps?|access points?|indoor ones?|outdoor ones?|outside ones?)\b/i.test(s) && ownership.test(s))) return input;
  if (sentences.slice(at, last + 1).some(s => namedAP.test(s) && changedOrder.test(s))) return input;
  const held = input.filter(r => radio(r) && r.state !== 'include' && !standby.has(r));
  if (orders.some(r => limits.prewire(r.room) || limits.declined(r.room, r.role) ||
      held.some(h => h.role === r.role && (place(h.room) === place(r.room) || /^(?:whole home|whole house|all|site|project)$/i.test(h.room))) ||
      withdrawnAccessPoint(transcript, r.room, r.role === 'outdoorAP',
        recap ? 'AN-' + recap.series + '-AP-' + (r.role === 'ap' ? 'I' : 'O') : undefined, sentences[at]))) return input;
  const offset = transcript.indexOf(sentences[last]);
  if (offset < 0 || offset !== transcript.lastIndexOf(sentences[last])) return input;
  const tail = transcript.slice(offset + sentences[last].length);
  if (tail.split(/[.!?\n]/).some(s => ((changedOrder.test(s) || ownership.test(s) ||
      /\b(?:if needed|if necessary|optional|pending|on hold|unless)\b/i.test(s)) &&
      (namedAP.test(s) || floorNumber(s) >= 0 || /\b(?:indoor|outdoor|outside|one|those|them)\b/i.test(s))) ||
      (namedAP.test(s) && /\b(?:fewer|additional|more|another|only|change|instead|extra|owner|optional|if|maybe|unless)\b/i.test(s)) ||
      /\b(?:make (?:it|that)|actually|instead|change (?:it|that) to)\b/i.test(s) && floorNumber(s) >= 0)) return input;

  const grouped: Requirement[] = [];
  const cites = recap ? [at + 1, at + 2] : [at + 1];
  for (const [floor, { n, cite }] of counts) {
    grouped.push({ role: 'ap', room: floorNames[floor], state: 'include', quantity: n,
      model: '', anchor: sentences[at], cites: [...cites, cite] });
  }
  if (outdoor.length) grouped.push({ ...outdoor[0], room: 'Exterior', anchor: sentences[at], cites });
  return [...input.filter(r => !orders.includes(r) && !standby.has(r)), ...grouped];
}

// A single accepted offer may name the family once and place another
// unit of that series indoors or outdoors. Check both placements, the
// explicit rating and the common reply. Never infer a second unit.
function companionRadio(row: Requirement, rows: Requirement[], speech: string[], raw: string,
    quote: string, series: string, outdoor: boolean) {
  const designation = instruction(quote);
  if (row.quantity !== 1 || outdoor !== (row.role === 'outdoorAP') ||
      !/\bsame\b/.test(designation) || !/\b(?:indoor|outdoor) (?:version|model|unit|ap|access point)\b/.test(designation) ||
      (outdoor ? /\bindoor\b/ : /\boutdoor\b/).test(designation) ||
      orderVeto(designation) || /\b(?:bracket|mount|cover|kit)\b/.test(designation)) return;
  const peers = rows.filter(r => r.state === 'include' && (r.role === 'ap' || r.role === 'outdoorAP') && r.room !== row.room);
  const source = peers.flatMap(p => p.cites.map(n => speech[n - 1]).filter(s =>
    s && namedAP.test(s) && verifiedLocation(p.room, s) && /\baraknis\b/i.test(s) &&
    models(s).some(m => m.series === series) && orderClause(s) && !uncertain.test(s) && !ownerModel.test(spoken(s)))
    .map(s => networkReply(p, speech, raw, s)));
  if (source.length !== 1) return;
  const [exchange] = source;
  if (!exchange || !/^(?:yes|fine|agreed|perfect|approved|okay|go ahead|do it)[.!]*$/.test(exchange.reply) ||
      exchange.between.at(-1) !== quote || !row.cites.includes(exchange.index + 1) ||
      exchange.between.some(s => orderVeto(s) || otherEquipment.test(s) || (s !== quote && models(s).length))) return;
  const places = exchange.between.filter(s => row.cites.includes(speech.indexOf(s) + 1) && verifiedLocation(row.room, s) &&
    /\b(?:another|(?:second|other) new) (?:one|unit|ap|access point)\b/i.test(s));
  return places.length === 1 && !['point','ap','radio'].some(noun => withdrawnLater(exchange.tail, noun, row.room));
}

// undefined leaves an unnamed AP with the existing platform defaults. Null
// is an explicit but unresolved selection and must never fall back to stock.
export function accessPointChoice(
  citations: string[],
  requirement: Requirement,
  outdoor: boolean,
  positive: (s: string) => boolean,
  rows: Requirement[], speech: string[], raw: string,
) {
  const { room, quantity } = requirement;
  const labels = citations.flatMap(models);
  if (!labels.length) return;
  const { series } = labels[0];
  const sku = 'AN-' + series + '-AP-' + (outdoor ? 'O' : 'I');
  if (
    !hardwareFor(sku) ||
    labels.some((l) => l.series !== series || (l.side && l.side !== (outdoor ? 'o' : 'i')))
  )
    return null;
  const context = citations.join(' ');
  const recap = outdoor ? undefined : indoorRecap(citations, requirement, series, positive);
  const companion = labels.length === 1 && companionRadio(requirement, rows, speech, raw, labels[0].sentence, series, outdoor);
  if (
    (!companion && !labels.some((l) => l.exact || namedAP.test(l.sentence) || (l.side && /\baraknis\b/i.test(context)))) ||
    labels.some(
      (l) =>
        ownerModel.test(spoken(l.sentence)) ||
        !positive(l.sentence) ||
        (uncertain.test(l.sentence) &&
          !(
            recap &&
            citations.indexOf(l.sentence) < citations.indexOf(recap) &&
            optionalExtension.test(instruction(l.sentence))
          )),
    ) ||
    (/\bwi[ -]?fi (?:7|seven)\b/i.test(context) && series !== '530') ||
    (/\bwi[ -]?fi (?:6|six)\b/i.test(context) && series === '530')
  )
    return null;
  if (companion) return { sku, quote: labels[0].sentence };
  // A named, counted offer can be confirmed with the rest of an installation.
  // A nearby location is evidence only when the same offer points back to it.
  if (labels.length===1 && quantity===1) {
    const quote=labels[0].sentence;
    const at=speech.indexOf(quote);
    const device=instruction(quote);
    const placed=verifiedLocation(room,quote) || (/\b(?:here|there)[.!]?$/.test(device) && at>0 &&
      requirement.cites.includes(at) && verifiedLocation(room,speech[at-1]) &&
      !orderVeto(speech[at-1]));
    if (placed && namedAP.test(device) && !orderVeto(quote) &&
        /^(?:(?:i|we)(?:'d| can| will| would) (?:give you|add|supply|install|use|provide|put(?: in)?) )?(?:one|a single|1|an?) (?:new |indoor |outdoor )*(?:araknis |an[ -])\d{3}\b/.test(device) &&
        !/\b(?:only|per|each|more|other|extra|kit|cover|bracket|injector|mounting|switch|and)\b/.test(device) &&
        acceptedOffer(requirement,speech,raw,quote,/^(?:that|the) (?:access point|radio|w?ap)$/,true))
      return {sku,quote};
  }
  if (recap !== undefined) return recap ? { sku, quote: recap } : null;
  // A later, explicit model and location are stronger proof than the earlier
  // product description. A bare model on an existing unit is not an order.
  const model = new RegExp('\\b' + series + '\\b');
  const order = (s: string) => (positive(s) && !uncertain.test(s) && !/^(?:i|we) recommend\b/.test(instruction(s))
    ? orderClause(s) : undefined);
  const selected = citations.findLast((s) => {
    const target = order(s);
    return !!target && verifiedLocation(room, target) && model.test(target);
  });
  // The quantity attached to the model wins over any other count in
  // a compound instruction. A survey can also be accepted in the next
  // sentence ("order those two"), without repeating the entire model.
  const units = (s: string) => unitsForRoom(countPhrase(s).replace(/\bone\b/g, '1'), room,
    /\b(\d+|an?) (?:new |more |additional |indoor |outdoor )*(?:araknis |an[ -])\d{3}\b/g, model);
  if (selected) {
    const n = units(selected);
    return n === null || (n !== undefined && quantity !== n) ? null : { sku, quote: selected };
  }
  for (let i = 0; i + 1 < citations.length; i++) {
    const current = citations[i], next = citations[i + 1];
    if (requirement.cites[i + 1] !== requirement.cites[i] + 1 || !order(next) || !quantity ||
        !verifiedLocation(room, current) || !namedAP.test(current) || units(current) !== quantity ||
        !positive(current) || uncertain.test(current) || !model.test(spoken(current)) ||
        !/\b(?:recommend|propos\w*|calls? for|specif\w*|plan for|suggest)\b/i.test(current)) continue;
    const approval = /^(?:install|order|include|supply|add|provide|quote) (?:those |these |the )?(\d+)(?: (?:indoor |outdoor )?(?:w?aps?|access points?))?(?:$|[,;]| (?:and|please)\b)/.exec(countPhrase(next));
    if (approval && Number(approval[1]) === quantity && /\b(?:those|these|both)\b/i.test(next)) return { sku, quote: current };
  }

  // A model can be followed by "put that in the ..." or repeated in a
  // counted recap naming all the rooms after the individual placements.
  const separate = citations.some(
    (s) =>
      order(s) &&
      verifiedLocation(room, s) &&
      /\b(?:put|install|include|add) (?:that|it|this one|that one)\b/i.test(s),
  );
  const counted =
    quantity === 1 &&
    citations.some(
      (s) =>
        positive(s) &&
        !uncertain.test(s) &&
        verifiedLocation(room, s) &&
        /\b(?:one|1) (?:in|on|at|for) (?:the )?/i.test(s),
    );
  const label = labels.find(
    (l) =>
      (l.exact || namedAP.test(l.sentence)) &&
      (separate ||
        (order(l.sentence) && !/\b(?:in|at|on|for) (?:the )?\w/i.test(l.sentence)) ||
        (counted && verifiedLocation(room, l.sentence) && /\b(?:access points|w?aps)\b/i.test(l.sentence))),
  );
  if (label) return { sku, quote: label.sentence };

  // A replacement order is distinct from identifying an existing unit.
  // Require the actual order and a single, named destination.
  if (
    outdoor ||
    quantity !== 1 ||
    !labels.some((l) => l.exact || l.side === 'i') ||
    citations.some((s) =>
      /\b(?:cancel|scratch that|no replacement|no new|do not replace|don['’]t replace|not replacing|never mind|owner supplied|by others|outdoor|unifi)\b/i.test(
        s,
      ),
    ) ||
    !citations.some((s) =>
      /(?:^|:\s*)(?:please )?(?:put the new one up|install (?:the |a )?new one|replace (?:that one|it))[.!]?$/i.test(
        s.trim(),
      ),
    )
  )
    return null;
  const placement = citations.find(
    (s) =>
      positive(s) &&
      !uncertain.test(s) &&
      !/\b(?:instead|other|sample)\b/i.test(s) &&
      /\b(?:one|a|1) replacement (?:in|for) (?:the )?([^,.!?]+)/i.exec(s)?.[1].trim().toLowerCase() ===
        room.toLowerCase(),
  );
  return placement ? { sku, quote: placement } : null;
}

// A replacement walk can identify the family on the one AP that stays.
// A final counted order then names only the series and the supplying party.
// Verify the group before attaching that decision to any single room.
const replacement =
  /^([2-9]) (?:(?:new|white|indoor|replacement|araknis) )*(\d{3})s?(?: (?:indoor )?(?:aps?|access points?))? from (?:us|pro ?tech)$/;
const technician = /^(?:ben(?:jamin)?(?: longjohn)?|pro ?tech(?: av)?|installer|estimator|integrator|technician|tech):/;
const buyer = /^(?:home ?owner|client|customer|owner|manager):/;
function apRoom(text: string) {
  return place(text)
    .replace(/\b(?:landing (?:up top|at the top)|top of (?:the )?stairs|upstairs landing)\b/g, 'upper landing')
    .replace(/\b(?:little )?hall (?:back )?(?:to|outside) (?:the )?([a-z]+(?: bedroom)?)\b/g, '$1 hall');
}

function disputedSource(raw: string, later: string, series: string) {
  const provided =
    /\b(?:i|we|they)(?:(?:'ll|'ve| have| will| already| still| can| just| are going to| did)){0,3} (?:buy|provide|supply|order|ordered|bought|purchased|have|own) (?:all |the |those |my |our |new |replacement |other |white |indoor )*(?:them|these|those|aps?|access points?|own|\d{3}s?|araknis|all|two|three|four|five|six|seven|eight|nine)\b/;
  return (
    /\b(?:owner|customer|client|they|i|we) (?:already )?(?:have|own)(?: the)?(?: new| replacement)? (?:ones|units|aps|access points)\b/.test(
      raw,
    ) ||
    [...later.matchAll(/\b(\d{3})s?\b/g)].some((m) => m[1] !== series) ||
    /\b(?:owner|homeowner|customer|client|builder|electrician)[ -](?:(?:has|will|is) )?(?:suppl\w*|provid\w*|purchas\w*|buy\w*)\b/.test(
      raw,
    ) ||
    raw.split(/\r?\n/).some((t) => buyer.test(t.replace(/^\s*\[?[\d:.]+\]?\s*/, '')) && provided.test(t))
  );
}

function speakerAt(voice: string[], j: number) {
  return (
    voice
      .slice(Math.max(0, j - 6), j + 1)
      .reverse()
      .find((s) => /^[a-z '-]{1,34}:/.test(s)) ?? ''
  );
}

// The room list, the installer's model and the client's approval often
// occur on different turns. Tie each included row to the same order and
// confirmation. Never allocate unnamed units to fill out the count.
function indoorBundle(
  input: Requirement[],
  active: Requirement[],
  sentences: string[],
  transcript: string,
  choices: Map<Requirement, { sku: string; quote: string } | null>,
) {
  const phrases = sentences.map(countPhrase);
  const group = /\baraknis(?: networks)? (\d{3}) indoor (?:(?:access point|ap) (?:at|in|for|on) each\b|units?\b)/;
  const orders = phrases.flatMap((s, i) => (group.test(s) && active.some((r) => r.cites.includes(i + 1)) ? [i] : []));
  if (!orders.length) return;
  for (const r of active) choices.set(r, null);
  const at = orders[0];
  const order = phrases[at];
  const quote = sentences[at];
  const series = group.exec(order)![1];
  const sku = 'AN-' + series + '-AP-I';
  const voice = sentences.map(spoken);
  const installer = (i: number) => technician.test(speakerAt(voice, i));
  const number = /\b(?:put(?: in)?|install|mount|add|supply|use|provide) (an?|one|[1-9]) (?:new )?araknis\b/.exec(order)?.[1];
  const each = /\beach\b/.test(order);
  if (
    orders.length !== 1 ||
    !installer(at) ||
    !number ||
    !hardwareFor(sku) ||
    active.length < 2 ||
    active.length > 9 ||
    (each ? !/^(?:an?|one|1)$/.test(number) : Number(number) !== active.length) ||
    !/^(?:(?:i|we)(?:'ll|'d| will| would| can) |let's )?(?:(?:use|reuse|keep) (?:those|these|the existing|the same) (?:lines?|cables?|wires?)(?: again)? and )?(?:put|install|mount|add|supply|use|provide)\b/.test(
      order,
    ) ||
    uncertain.test(order) ||
    /\b(?:wouldn't|never|may|might|maybe|could|not|normally|instead|option|pending|don't|only|later|consider|previously)\b/.test(
      order,
    ) ||
    new Set(active.map((r) => apRoom(r.room))).size !== active.length ||
    active.some(
      (r) =>
        !r.cites.includes(at + 1) ||
        r.quantity !== 1 ||
        (r.model && r.model.toUpperCase() !== sku) ||
        /\b(?:outdoors?|outside|exterior|deck|porch|patio|yard|pool|garden|terrace|driveway)\b/i.test(r.room),
    ) ||
    input.some((r) => r.role === 'ap' && r.state !== 'include' && active.some((a) => apRoom(a.room) === apRoom(r.room)))
  )
    return;
  if (
    !each &&
    /^(?:yes|all right|sounds good|perfect)$/.test(phrases[at + 1] ?? '') &&
    !phrases.some(
      (s, i) =>
        i > at + 1 &&
        i <= at + 7 &&
        installer(i) &&
        /\b(?:schedule|book|allow|put (?:me|us) down|plan on)\b/.test(s) &&
        /\b(?:hours?|minutes?|crew|visit|install\w*)\b/.test(s) &&
        !uncertain.test(s),
    )
  )
    return;
  const count =
    /^(?:let's |just )?(?:give (?:me|us)|install|add|include|do|quote|go with|order|put in|use) (?:(?:those|the|these|all|just) )*([2-9]) (?:inside|indoors?|indoor (?:units|aps|access points)|(?:access points|aps) inside)$/;
  const approvals = phrases.flatMap((s, i) => {
    if (i <= at || i > at + 20 || !buyer.test(speakerAt(voice, i))) return [];
    const n = count.exec(s)?.[1];
    if (n) return [{ i, n: Number(n) }];
    // A precise quantity in a replacement order may be accepted immediately.
    if (!each && i === at + 1 && /^(?:yes|approved|please do|go ahead|sounds good|all right|that's right|perfect)$/.test(s))
      return [{ i, n: Number(number) }];
    return [];
  });
  const approved = approvals.at(-1)?.i;
  if (approved == null || approvals.some((a) => a.n !== active.length) || active.some((r) => !r.cites.includes(approved + 1)))
    return;

  // "Leave that out" must be tied to an independently named, non-ordered
  // accessory. An unbound reversal invalidates the whole grouped purchase.
  if (
    phrases.some(
      (s, i) =>
        i > at &&
        /\b(?:leave that out|pass on that|not that one)\b/.test(s) &&
        !input.some(
          (r) =>
            r.role !== 'ap' &&
            (r.state === 'optional' || r.state === 'exclude') &&
            r.cites.includes(i + 1) &&
            r.cites.some(
              (j) =>
                j > at + 1 &&
                j <= i &&
                i - j <= 2 &&
                /\b(?:patio|outdoor|outside|exterior|backup|ups|battery|rack|camera|speaker|switch)\b/i.test(
                  sentences[j - 1] ?? '',
                ),
            ),
        ),
    )
  )
    return;

  // Counted indoor "units" must refer to an identified inventory of APs.
  // Reusing tested wiring does not authorize reusing (or selling) radios.
  const start = Math.max(0, at - 8);
  const inventory = phrases.findIndex(
    (s, i) =>
      i >= start &&
      i < at &&
      installer(i) &&
      new RegExp('\\b' + number + ' (?:are |were )?(?:the )?(?:old |existing |current )?(?:access points|aps)\\b').test(s) &&
      !uncertain.test(s.replace(/\bold /g, '')),
  );
  if (
    !each &&
    (inventory < 0 ||
      active.some((r) => !r.cites.includes(inventory + 1)) ||
      phrases.slice(inventory + 1, at).some((s) => /\b(?:switch|router|cameras?|speakers?|sensors?|detectors?)\b/.test(s)))
  )
    return;

  const extra = /^((?:the )?same (?:araknis )?(\d{3})(?: indoor)?(?: access point| ap)?) (?:in|for|by|at|on) (.+)$/;
  const extensions = phrases.flatMap((s, i) => {
    const match = extra.exec(s);
    return i > at && i < approved && match ? [{ i, series: match[2], room: apRoom(match[3]) }] : [];
  });
  if (extensions.some((e) => !each || e.series !== series || !installer(e.i))) return;
  const list = phrases.findLastIndex(
    (s, i) =>
      i >= start &&
      i < at &&
      buyer.test(speakerAt(voice, i)) &&
      /\b(?:one|1) .+(?:,| and) (?:another |one |1 )/.test(s) &&
      !uncertain.test(s),
  );
  if (list < 0 || (!each && list >= inventory)) return;
  const places = phrases[list]
    .split(/,\s*(?:and )?|\s+and\s+/)
    .map(
      (s) =>
        /^(?:(?:there's|there is|we have|i see) )?(?:one|1|another(?: one)?) (?:right )?(?:(?:at|in|on|by|over|near) )?(.+)$/.exec(
          s,
        )?.[1],
    );
  if (places.some((s) => !s)) return;
  // A pointed-out detector is neither a billable radio nor a free slot.
  const known = places
    .map((s) => apRoom(s!))
    .filter(
      (room) =>
        !phrases.some(
          (s, i) =>
            i > list &&
            i < inventory &&
            installer(i) &&
            /\b(?:is|that's) (?:a |the )?(?:smoke detector|smoke alarm|sensor|speaker)\b/.test(s) &&
            verifiedLocation(room, apRoom(s)),
        ),
    );
  if (known.length < 2 || known.length + extensions.length !== active.length) return;
  const matched = new Set<Requirement>();
  for (const { room, i } of [...known.map((room) => ({ room, i: list })), ...extensions]) {
    const matches = active.filter(
      (r) =>
        r.cites.includes(i + 1) &&
        (apRoom(r.room) === room ||
          (!each &&
            /^(?:here|there)$/.test(room) &&
            /^existing (?:ap|access point)(?: location)?(?: (?:by|at|near) (?:the )?(?:equipment|rack|switch|router))?$/.test(
              apRoom(r.room),
            ) &&
            input.some((w) => w.role === 'dataWire' && w.state === 'existing' && apRoom(w.room) === apRoom(r.room)))),
    );
    if (matches.length !== 1 || matched.has(matches[0])) return;
    matched.add(matches[0]);
  }
  // The raw source can veto the purchase even when its price or contact
  // details were filtered out. It can never supply positive evidence.
  const where = transcript.indexOf(quote);
  if (where < 0 || where !== transcript.lastIndexOf(quote)) return;
  const raw = spoken(transcript);
  const later = spoken(transcript.slice(where + quote.length));
  if (
    disputedSource(raw, later, series) ||
    raw.split(/[\n.!?]/).some((s) => models(s).some((m) => m.series !== series || m.side === 'o')) ||
    /\b(?:leave .{0,40} (?:alone|as is|off)|stays?|staying|retained|remain|mine|ours|ourselves|myself|in place|take .{0,40} off|(?:keep|retain) (?:that|this|one|the old|the existing)|future phase|(?:we|i) (?:will|can) (?:provide|install|order)|new count|change (?:it|that)|except|not sure|never mind|might|deferr?\w*|make (?:it|that)|not included|on hold|put off|one fewer|alternative|pending approval|uncertain)\b/.test(
      later,
    ) ||
    /\b(?:owner|customer|client|builder|homeowner|electrician|contractor)[ -](?:(?:has|will|is|already) )?(?:provid\w*|suppl\w*|buy\w*|purchas\w*|install\w*)\b|\b(?:provided by|supplied by|by others|labor[ -]only|bought|ordered|we own|i own|already have|i'll provide|we'll provide|we'll supply|i'll supply|i'll buy|we'll buy)\b/.test(
      raw,
    ) ||
    /\b(?:keep|retain|reuse|leave|using|stay\w*)\b.{0,22}\b(?:aps?|access points?|radios?|units?|\d{3}s?)\b/.test(raw) ||
    /\b(?:cancel\w*|forget|scratch|skip|omit|withdraw\w*|leave (?:it|them|one|those|these) (?:out|alone)|no (?:more|new)|do not|don't|not yet|not now|hold off|reduce|except|instead|only one|one less|drop|decline\w*|undecided|provided|already own|hold on|pending|buy|supply|own|maybe|wait|change the|labor only|switch to|unless)\b/.test(
      later,
    ) ||
    /\b(?:unifi|ubiquiti|eero|omada|mesh|meraki|ruckus)\b/.test(raw) ||
    (/\bwi[ -]?fi (?:7|seven)\b/.test(raw) && series !== '530') ||
    (/\bwi[ -]?fi (?:6|six)\b/.test(raw) && series === '530')
  )
    return;
  for (const r of matched) choices.set(r, { sku, quote });
}

export function replacementOrder(input: Requirement[], sentences: string[], transcript: string) {
  const choices = new Map<Requirement, { sku: string; quote: string } | null>();
  const alternatives = new Set<Requirement>();
  const result = { choices, alternatives };
  const active = input.filter((r) => r.role === 'ap' && r.state === 'include');
  if (!active.length) return result;
  indoorBundle(input, active, sentences, transcript, choices);
  if (choices.size) return result;
  if (!sentences.some((s) => /\bfrom (?:us|pro ?tech)\b/i.test(s))) return result;
  const phrases = sentences.map(countPhrase);
  const orders = phrases.flatMap((s, i) => (replacement.test(s) ? [i] : []));
  if (!orders.length) return result;
  const at = orders[0];
  const included = active.filter((r) => orders.some((index) => r.cites.includes(index + 1)));
  if (!included.length) return result;
  // A partial, contradictory or imprecise recap cannot fall back to a
  // generic platform choice, even on a row where the model is unnamed.
  for (const r of included) choices.set(r, null);
  const [, n, series] = replacement.exec(phrases[at])!;
  const sku = 'AN-' + series + '-AP-I';
  if (
    orders.length !== 1 ||
    included.length !== Number(n) ||
    !hardwareFor(sku) ||
    new Set(included.map((r) => apRoom(r.room))).size !== included.length
  )
    return result;
  const voice = sentences.map(spoken);
  const speaker = (j: number) => speakerAt(voice, j);
  const seriesLabel = new RegExp('\\baraknis(?: networks)? ' + series + 's?\\b');
  const each = new RegExp('^(?:(?:include|do|replace) )?all ' + n + '\\b');
  const tentative =
    /\?|\b(?:if|unless|old|prior|used to|only|declin\w*|previous\w*|might|maybe|not|except|cancel\w*|hold|skip|don't|wait|optional|instead|or|provided by|example|exclude|other house)\b/;
  const differentOrder =
    /\b(?:cameras?|orders?|phones?|speakers?|switch(?:es)?|screens?|tvs?|cables?|routers?|computers?|displays?|bids?|quotes?|alternatives?|choices?|work(?:ing)?|stay(?:ing)?|fine|okay|broken|come with|bundled|remain)\b/;
  const confirmed = phrases.findLastIndex(
    (s, i) =>
      i < at && at - i <= 10 && buyer.test(speaker(i)) && each.test(s) && !tentative.test(s) && !differentOrder.test(s),
  );
  const supplier =
    /^(?:(?:i'll|we'll) have |have |i want |we want |i'd like |we'd like )?(?:you|pro ?tech) (?:to )?(?:supply|provide|order|bring) (?:them|those|these|the (?:new |replacement )?(?:units?|access points?|aps?))\b/;
  const consent = included.every((r) =>
    r.cites.some(
      (j) =>
        j >= 1 &&
        j - 1 <= confirmed &&
        confirmed - (j - 1) <= 24 &&
        buyer.test(speaker(j - 1)) &&
        supplier.test(phrases[j - 1]) &&
        !tentative.test(phrases[j - 1]) &&
        !differentOrder.test(phrases[j - 1]),
    ),
  );
  const ap = phrases.findIndex(
    (s, i) =>
      i >= at &&
      i <= at + 2 &&
      technician.test(speaker(i)) &&
      /\b(?:access points?|aps?)\b/.test(s) &&
      !tentative.test(s),
  );
  const agreed = voice.findIndex((s, i) => i > at && i <= at + 6 && buyer.test(s));
  if (
    !consent ||
    confirmed < 0 ||
    ap < at ||
    agreed <= ap ||
    !technician.test(speaker(at)) ||
    !/^(?:great|perfect|yes|go ahead|sounds good|that's right|approved|absolutely|please do)[.!]?$/.test(
      voice[agreed].split(/:\s*/)[1],
    ) ||
    phrases
      .slice(at, agreed)
      .some((s) =>
        /\b(?:conditional|possible|instead|excluded?|unconfirmed|in case|maybe|pending|if|undecided|tentative|except|unless|supply only|not included|assumption|might)\b/.test(
          s,
        ),
      ) ||
    !phrases
      .slice(at, agreed)
      .some((s) => /\b(?:replac\w*|swap\w*|taking (?:them|those|these) down|remov\w*)\b/.test(s) && !tentative.test(s))
  )
    return result;
  const quote = sentences[at];
  const where = transcript.indexOf(quote);
  if (where < 0 || where !== transcript.lastIndexOf(quote)) return result;
  // Consult unfiltered sentences for vetoes only. Prices, filtered notes and
  // identifying data never become proposal evidence.
  const raw = spoken(transcript);
  const later = spoken(transcript.slice(where + quote.length));
  if (
    disputedSource(raw, later, series) ||
    /\b(?:reschedule|not anymore|stop|hesitate|leave .{0,45} (?:off|out|alone|as is)|we'll supply|on our own|scratch that|bought|own|ordered|order elsewhere|labor[ -]only|no (?:new|more)|do not|wouldn't|can't|reduce|drop|tentative|switch to|reuse the|abandon|not doing)\b/.test(
      later,
    ) ||
    /\b(?:labor only|customer[- ]provided|owner[- ]provided|by others)\b/.test(raw) ||
    /\b(?:cancel\w*|withdraw\w*|forget|hold off|leave out|except|omit|remove|scratch|skip|don't|no longer|not now|later|defer\w*|optional|willing|instead|change|cheaper|hold on|unless|only|supplied by|provided by|already have|provide|buy|labor only|not (?:yet|all)|on hold|maybe|wait|one less|take [^\n.!?]{1,55} off|mine|ours|(?:i|we)(?:'ll| will| can) (?:install|mount|replace)|not included|pending|think about it|supply only|by another|somebody else|until next|do it (?:myself|ourselves))\b/.test(
      later,
    )
  )
    return result;
  const references = (r: Requirement) => r.cites.map((j) => j - 1).filter((i) => i >= 0 && i < sentences.length);
  for (const r of included) {
    const refs = references(r);
    const locations = refs.filter(
      (i) => i < confirmed && !tentative.test(phrases[i]) && verifiedLocation(apRoom(r.room), apRoom(sentences[i])),
    );
    if (
      r.quantity !== 1 ||
      (r.model && r.model.toUpperCase() !== sku) ||
      /\b(?:outdoor\w*|outside|exterior|deck|porch|patio|yard|pool|garden|terrace|driveway|garage exterior)\b/i.test(
        r.room,
      ) ||
      !refs.includes(confirmed) ||
      !refs.includes(ap) ||
      !locations.length ||
      !refs.some(
        (i) =>
          i <= at &&
          technician.test(speaker(i)) &&
          seriesLabel.test(phrases[i]) &&
          !tentative.test(phrases[i]) &&
          !/\b(?:switch|router|gateway|outdoor)\b/.test(phrases[i]),
      ) ||
      refs.some((i) => models(sentences[i]).some((m) => m.series !== series || m.side === 'o'))
    )
      return result;
  }
  // Only discard a declined *different* series when the dealer explicitly
  // rejected that alternative and the owner confirmed the final group later.
  const overlaps = input.filter(
    (r) => r.role === 'ap' && r.state !== 'include' && included.some((a) => apRoom(a.room) === apRoom(r.room)),
  );
  for (const r of overlaps) {
    const candidate = /^the (?:araknis )?(\d{3})\?$/.exec(spoken(r.anchor ?? ''));
    if (
      r.state !== 'exclude' ||
      !candidate ||
      candidate[1] === series ||
      !references(r).some(
        (i) =>
          i + 1 < confirmed &&
          technician.test(speaker(i)) &&
          instruction(sentences[i]) === spoken(r.anchor!) &&
          r.cites.includes(i + 2) &&
          technician.test(speaker(i + 1)) &&
          /^i wouldn't (?:do|recommend|use) (?:it|that)\b/.test(phrases[i + 1]),
      )
    )
      return result;
  }
  for (const r of overlaps) alternatives.add(r);
  for (const r of included) choices.set(r, { sku, quote });
  return result;
}
