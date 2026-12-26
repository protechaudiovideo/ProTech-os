import type { Requirement } from './design';
import { hardwareFor } from '@shared/network-planner';
import { verifiedLocation } from './room-evidence';

// Distinguish a direction to use a particular product from a description
// of what the customer uses now. A placement can follow a withdrawal.
function orderClause(sentence: string) {
  const target = spoken(sentence)
    .replace(/^\s*(?:speaker \d+|[a-z][\w'-]*(?: [a-z][\w'-]*)?):\s*/, '')
    .replace(/^(?:(?:yes|okay|ok|actually|please|so|then|now|instead)[, ]+)+/, '')
    .replace(/^take [^,;.!?]+ off and /, '');
  const clause = target.replace(/^(?:in|for|at|on) [^,;.!?]+,\s*/, '');
  if (
    /^(?:(?:let's|let us|(?:i|we)(?:'d|'ll| will| would| want to| need to| would like to)) )?(?:add|install|quote|order|buy|supply|provide|include|put|mount|use|choose|go ahead with)\b/.test(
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
  /\b(?:my|our|your|their|his|her|client's|owner's) (?:own |current |existing |old )?(?:araknis|an-\d{3}|\d{3}|indoor|outdoor|access point|ap)\b/;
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
  return [...text.matchAll(/\b(?:an[ -](\d{3})[ -]ap[ -]([io])|(\d{3}))\b/g)].flatMap((m) => {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index! + m[0].length);
    if (
      !m[1] &&
      (/^[ -]+(?:square|sq|feet|foot|ft|meters?|watts?|mbps|gbps|dollars?|ports?|switch|router)\b/.test(after) ||
        (/\b(?:switch|router|gateway)\b/.test(text) && !namedAP.test(text)) ||
        (!/\b(?:araknis(?: networks)?|indoor|outdoor|ap|access point|model|series) $/.test(before) &&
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
  return spoken(text).replace(/\b(?:an[ -]\d{3}[ -]ap[ -][io]|\d{3})\b/g, '');
}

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
    const sentence = spoken(line[0]);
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
        /^(?:(?:the|our|a|an|my|that|own) )*((?:indoor|outdoor) one|(?:(?:indoor|outdoor|araknis) )*(?:an-)?(\d{3})(?:-ap-[io])?(?: (?:indoor|outdoor|access point|ap))*)\b(.*)$/.exec(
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

// undefined leaves an unnamed AP with the existing platform defaults. Null
// is an explicit but unresolved selection and must never fall back to stock.
export function accessPointChoice(
  citations: string[],
  { room, quantity }: Requirement,
  outdoor: boolean,
  positive: (s: string) => boolean,
) {
  const labels = citations.flatMap(models);
  if (!labels.length) return;
  const { series } = labels[0];
  const sku = 'AN-' + series + '-AP-' + (outdoor ? 'O' : 'I');
  if (!hardwareFor(sku) || labels.some((l) => l.series !== series || (l.side && l.side !== (outdoor ? 'o' : 'i'))))
    return null;
  const context = citations.join(' ');
  if (
    !labels.some((l) => l.exact || namedAP.test(l.sentence) || (l.side && /\baraknis\b/i.test(context))) ||
    labels.some(
      (l) => uncertain.test(l.sentence) || ownerModel.test(spoken(l.sentence)) || !positive(l.sentence),
    ) ||
    (/\bwi[ -]?fi (?:7|seven)\b/i.test(context) && series !== '530') ||
    (/\bwi[ -]?fi (?:6|six)\b/i.test(context) && series === '530')
  )
    return null;
  // A later, explicit model and location are stronger proof than the earlier
  // product description. A bare model on an existing unit is not an order.
  const model = new RegExp('\\b' + series + '\\b');
  const order = (s: string) => (positive(s) && !uncertain.test(s) ? orderClause(s) : undefined);
  const selected = citations.findLast((s) => {
    const target = order(s);
    return !!target && verifiedLocation(room, target) && model.test(target);
  });
  if (selected) return { sku, quote: selected };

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
