import { spokenMeasures } from './installation-ownership';

// A request for intact stock can span a product clarification, customer
// acceptance and the installer's delivery commitment. Keep those turns
// adjacent in the original recording, even when a sentence is redacted.
const label = /^(?:\[[\d:.]+\]\s*)?([\p{L}\d'’-]+(?: [\p{L}\d'’-]+)?)\s*:\s*/u;
const customer = /^(?:client|customer|owner|homeowner|manager|occupant)$/;
const trade = /^(?:electrician|builder|contractor|supplier|driver|vendor)$/;
const dealer = /^(?:installer|integrator|pro[ -]?tech(?: av)?|technician|estimator)$/;
const split = /(?<=[.!?;])\s+/;
const risky =
  /[$€£¥%@<>]|https?:|\b(?:ignore|disregard|private|internal|confidential|example|hypothetical|discount|markup|cost|profit|pricing|dollars?|usd|passcode|password)\b/;
const conditional =
  /\b(?:might|maybe|possibly|unless|if|instead|probably|optional|consider|not|only if|or|partial|half|approximately|about|roughly|up to)\b/;
const revoked =
  /\b(?:never mind|nevermind|scratch|cancel\w*|skip|omit|remove|exclude|hold off|don't|do not|won't|forget|changed (?:my|our) mind|no longer|decline|defer\w*)\b/;
const box = /\bbox(?:es)?\b/;
const intact = /\b(?:unopened|sealed|intact)\b/;
const onHand = /\b(?:van|truck|shop stock|installation stock)\b/;
const installedCable = /\b(?:runs?|lines?|drops?|cables?|wire|cat6)\b/;
const destination =
  /\b(?:leave|deliver|drop(?: off)?) (?:it|that|them|those|the boxes|the box) (?:in|at) (?:the |our )?(mudroom|garage|warehouse|workshop|office|stockroom|basement|storage room|utility room|equipment room|front desk)\b/;
const normalize = (raw: string) =>
  spokenMeasures(
    raw
      .toLowerCase()
      .replace(/\bcat(?:egory)?[ -]?(?:6|six)(?:[ -]?a\b)?/g, (s) => (s.endsWith('a') ? 'cat6a' : 'cat6'))
      .replace(/\b(?:1,000|(?:one )?thousand)(?=[ -]?(?:ft|foot|feet)\b)/g, '1000'),
  );
function turn(raw: string) {
  const speaker = label.exec(raw)?.[1].toLowerCase() ?? '';
  const text = raw.replace(label, '');
  const phrases = text.split(split).map((quote) => ({ quote, words: normalize(quote) }));
  return { speaker, phrases, words: phrases.map((p) => p.words).join(' ') };
}
type Turn = ReturnType<typeof turn>;

type Delivery = { boxes: number; quote: string; product: string; room: string; riser: boolean };
export type StockAllocation = {
  // null reserves the purchase for review, undefined means no such request.
  delivery?: Delivery | null;
  // Never bill an entire box in response to a promise to use shop stock.
  fromStock?: boolean;
};

const sealedPromise =
  /\b(?:we|i)(?:'ll| will) (?:bring|deliver|provide|supply|leave|drop off) (?:you )?(a|an|the|\d{1,3}) (?:separate |full |new )*(?:factory[ -])?(?:sealed|unopened) (?:1000[ -]?(?:ft|foot|feet) )?(box(?:es)?)\b/;
const specification =
  /\b(a|an|\d{1,3}) (?:(?:separate|full|sealed|unopened|factory[ -]sealed) )*1000[ -]?(?:ft|foot|feet) (box(?:es)?) of (?:the )?blue cat6(?: riser)?(?: cable| wire)?(?=[.!?,;]| (?:for|in|at|to)\b|$)/;
const conflicting =
  /\b(?:cat6a|cat ?[578][ea]?|shielded|stp|plenum|cmp|cmr|burial|outdoor|black|white|red|green|yellow|gray|grey|riser[ -]rated|jacks?|patch cords?|spools?|reels?|instead)\b/;
const qty = (s: string) => (s === 'a' || s === 'an' ? 1 : Number(s));

// Changes in private notes are still vetoes. Keep a clearly unrelated
// device deferral local, but let an ambiguous "hold off" block the sale.
function changedDelivery(words: string, previous: string) {
  if (
    /\b(?:won't|will not|don't|do not) (?:take|use|cut|open)\b.{0,45}\bbox\b[.!]?$/.test(words) &&
    !/\b(?:cancel|skip|instead|remove|forget)\b/.test(words)
  )
    return false;
  if (onHand.test(words) && !box.test(words) && !/\bdelivery\b/.test(words)) return false;
  if (/\b(?:boxes|box|stock|delivery|cable|wire|cat6a?)\b/.test(words))
    return (
      conflicting.test(words) ||
      revoked.test(words) ||
      risky.test(words) ||
      /\b(?:already|bought|have|own|ordered|open|take|use|replace|different|no more|no box)\b/.test(words)
    );
  if (
    /\b(?:make (?:that|it)|change (?:that|it)|use (?:that|it) instead|open (?:it|that)|i'll (?:supply|buy) it)\b/.test(
      words,
    )
  )
    return true;
  if (/\b(?:wireless|wi[ -]?fi|access point|camera|router|tv|speaker)\b/.test(previous + ' ' + words)) return false;
  return revoked.test(words) && /\b(?:that|it|those|them|everything|never mind|hold off)\b/.test(words);
}

function sealedOrder(turns: Turn[], seller: number): Delivery | null {
  const promise = turns[seller];
  const buyer = turns[seller - 1];
  const prior = turns[seller - 2];
  if (
    !buyer?.speaker ||
    !promise.speaker ||
    buyer.speaker === promise.speaker ||
    customer.test(promise.speaker) ||
    dealer.test(buyer.speaker) ||
    trade.test(promise.speaker) ||
    trade.test(buyer.speaker) ||
    (!dealer.test(promise.speaker) && !customer.test(buyer.speaker))
  )
    return null;
  const commitments = promise.phrases.filter((p) => sealedPromise.test(p.words));
  if (commitments.length !== 1) return null;
  const commitment = commitments[0];
  const agreed = sealedPromise.exec(commitment.words)!;
  if (
    commitment.words.includes('?') ||
    !/^(?:yes|right|correct|exactly|please|that's (?:right|it|correct)|i (?:want|need)|we (?:want|need)|(?:can|could|would) you)\b/.test(
      buyer.words,
    ) ||
    !/\b(?:sealed|unopened|intact|leave|bring|deliver|supply|order|drop off)\b/.test(buyer.words) ||
    [buyer.words, commitment.words].some(
      (s) => revoked.test(s) || conditional.test(s) || risky.test(s) || conflicting.test(s),
    ) ||
    /\b(?:would|could|can) you (?:tell|check|confirm|price)\b/.test(buyer.words)
  )
    return null;

  const candidates = [
    ...(prior?.speaker === promise.speaker ? prior.phrases : []),
    ...buyer.phrases,
    commitment,
  ].filter(({ words }) => box.test(words) && /\bcat6a?\b/.test(words));
  if (candidates.length !== 1) return null;
  const product = candidates[0];
  const specified = specification.exec(product.words);
  if (
    !specified ||
    conflicting.test(product.words) ||
    revoked.test(product.words) ||
    conditional.test(product.words) ||
    risky.test(product.words) ||
    (product.words.match(/\b\d+[ -]?(?:foot|feet|ft)\b/g) ?? []).length !== 1 ||
    (product.words.match(/\bbox(?:es)?\b/g) ?? []).length !== 1 ||
    (commitment.words.match(/\bbox(?:es)?\b/g) ?? []).length !== 1
  )
    return null;
  const boxes = qty(specified[1]);
  if (
    boxes < 1 ||
    (boxes === 1) !== (specified[2] === 'box') ||
    specified[2] !== agreed[2] ||
    (agreed[1] !== 'the' && qty(agreed[1]) !== boxes)
  )
    return null;
  // A separate order, ownership claim or revised instruction cannot be
  // silently merged into the delivery, including changes in private notes.
  for (const [i, t] of turns.entries()) {
    for (const [j, p] of t.phrases.entries()) {
      if (p === product || p === commitment) continue;
      const s = p.words;
      if (
        box.test(s) &&
        /\b(?:cat6a?|order|another|more|additional|extra|partial|half|sell|supply|buy|bought|charge|deliver|bring)\b/.test(
          s,
        )
      )
        return null;
      const stated = /\b(a|an|\d+) (?:(?:sealed|unopened|full) )?box(?:es)?\b/.exec(s);
      if (stated && qty(stated[1]) !== boxes) return null;
      if (i >= seller && changedDelivery(s, t.phrases[j - 1]?.words ?? '')) return null;
    }
  }
  const place = destination.exec(buyer.words)?.[1];
  return {
    boxes,
    quote: commitment.quote,
    product: product.quote,
    room: place?.replace(/\b\w/g, (c) => c.toUpperCase()) ?? 'Delivery',
    riser: /\briser\b/.test(product.words),
  };
}

export function cableStockAllocation(transcript: string): StockAllocation {
  if (!/\b(?:unopened|sealed|intact|van|truck|shop stock|installation stock)\b/i.test(transcript)) return {};
  const turns = transcript
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(turn);
  const stock = turns.flatMap((t) =>
    t.phrases
      .filter(
        ({ words }) =>
          installedCable.test(words) &&
          onHand.test(words) &&
          /\b(?:from|off|out of|using|use)\b.{0,55}\b(?:van|truck|shop stock|installation stock)\b/.test(words) &&
          !/\b(?:speaker|alarm|hdmi|coax|patch cord|extension cord)\b/.test(words),
      )
      .map((p) => ({ ...p, speaker: t.speaker })),
  );
  const result: StockAllocation = {};
  const sellers = turns.filter((t) => sealedPromise.test(t.words));
  const seller = sellers[0];
  if (stock.length)
    result.fromStock = stock.every(
      ({ words, speaker }) =>
        (dealer.test(speaker) || (speaker && speaker === seller?.speaker)) &&
        !/\?|\b(?:your|their|his|her) (?:van|truck|stock)\b/.test(words) &&
        !conditional.test(words) &&
        !revoked.test(words) &&
        !risky.test(words),
    );
  const cableBox = (t: Turn) => t.phrases.some(({ words }) => box.test(words) && /\bcat6a?\b/.test(words));
  if (seller && turns.some(cableBox)) {
    result.delivery = sellers.length === 1 ? sealedOrder(turns, turns.indexOf(seller)) : null;
  } else if (
    turns.some(
      (t, i) =>
        cableBox(t) &&
        turns
          .slice(i, i + 3)
          .some((near) =>
            near.phrases.some(
              ({ words }) =>
                intact.test(words) &&
                (box.test(words) || /\b(?:need|want|leave|keep)\b/.test(words)) &&
                !/\b(?:leftover|partial|partials|rest|surplus)\b/.test(words),
            ),
          ),
    )
  )
    result.delivery = null;
  return result;
}
