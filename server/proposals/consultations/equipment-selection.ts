// Reserve catalog space for the application, including spoken numbers and
// common transcription variants. These are retrieval rules, never purchase
// evidence. Existing, declined and optional mentions can also score here.
import { spokenMeasures, displayTierComment } from './installation-ownership';

const applications: [RegExp, RegExp][] = [
  [/\b(?:column (?:line array|speaker)|line[ -]?array)s?\b/, /\b(?:column (?:array |line array )?(?:loud)?speaker|line[ -]?array|cbt 70)s?\b/],
  [/\b(?:outdoor|terrace|exterior|weatherproof) sound[ -]?bars?\b/, /\b(?:terrace|outdoor|weatherproof) (?:outdoor )?sound[ -]?bars?\b/],
  [/\b(?:modem|comcast|xfinity|docsis)\b/, /\b(?:modem|docsis)\b/],
  [/\b(?:dream machine|udm)\b/, /\bdream machine\b/],
  [/\b(?:mini|5[ -]port) switch/, /\b(?:switch flex|5[ -]port switch|flex mini)\b/],
  [/\b(?:mant[el]+[ -]?mount|motorized (?:tv )?mount|pull[ -]?down mount)/, /\bmantelmount\b/],
  [/\bprojector/, /\bprojector\b/],
  [/\b(?:sonos|wireless sub|sound ?bar)/, /\bsonos (?:sub|amp|port|arc|beam|era)\b/],
  [/\b(?:control ?4|halo remote|core [135])\b/, /\bcontrol4 (?:core|halo|t[45])/],
  [/\b(?:theta|dual[ -](?:lens|sensor|dome)|multi[ -]?sensor|panoramic|g6[ -]180|180[° -]+(?:degree )?camera)/, /\b(?:theta|dual[ -](?:lens|sensor|dome)|multi[ -]?sensor|panoramic|g6[ -]180|180[° -]+(?:degree )?camera)/],
  [/\b(?:outdoor|patio|deck|pool)\b/, /\boutdoor speakers?\b/],
  [/\b(?:projection|projector|theat(?:er|re)|cinema)/, /\b(?:projection screen|fixed frame|projector mount)\b/],
];

export function catalogPriorities(speech: string) {
  const text = spokenMeasures(speech);
  const active = applications.filter(([pattern]) => pattern.test(text));
  const sizes = new Set([...text.matchAll(/\b(\d{2,3})(?:[ -]?inch(?:es)?\b|"| (?:(?:samsung|sony|lg) )?(?:tv|television)\b)/g)].map(m => m[1]));
  // Walkthroughs often discuss a diagonal without saying "inch" each
  // time. Rank the matching sizes, while leaving the order to its evidence.
  const mentions = new Map<string, number>();
  if (/\b(?:television|tv|display)s?\b/.test(text)) {
    for (const [n] of text.matchAll(/\b\d{2,3}\b(?![- ]?(?:ft|feet|ports?|volt|watt|hz|gb|tb|minutes?|hours?)\b)/g))
      mentions.set(n, 1 + (mentions.get(n) ?? 0));
  }
  return (name: string) => {
    const label = name.toLowerCase();
    if (/\b(?:brackets?|drivers?|adapters?|cases?|cables?|covers?|kits?|straps?|stands?)\b/.test(label)) return 0;
    const size = /\b(\d{2,3})(?:[ -]?inch(?:es)?\b|")/.exec(label)?.[1];
    if (size && (sizes.has(size) || (mentions.get(size) ?? 0) >= 2) && /\b(?:tv|oled|qled|television)\b/.test(label) &&
        !/\b(?:mount|frame kit|bracket|bezel)\b/.test(label)) return 185;
    return active.some(([, match]) => match.test(label)) ? 125 : 0;
  };
}

// Each pointer resolves to exactly one server-side sentence, before the
// normal evidence checks. Do not let a repeated fragment elsewhere in the
// conversation change ownership or turn a base unit into an option.
export function citedSpeech(citations: string[], transcript: string[], numbered: boolean) {
  const quotes: string[] = [];
  const sources = new Set<string>();
  for (const citation of citations) {
    const pointer = numbered && /^\[([1-9]\d{0,5})\]$/.exec(citation);
    if (pointer) {
      const sentence = transcript[Number(pointer[1]) - 1];
      if (!sentence || sentence.length < 4 || sentence.length > 400) return;
      quotes.push(sentence);
      sources.add(sentence);
    } else {
      quotes.push(citation);
      if (citation.length >= 4) for (const s of transcript) if (s.includes(citation)) sources.add(s);
    }
  }
  return { quotes, sources: [...sources] };
}

// Only resolve an earlier "maybe" against an independent, later order
// from the same cited exchange. Keep true alternatives, separate phases,
// declined purchases and mixed ownership out of the included list.
export function decidedSources(
  product: { name:string; sku:string }, sources:string[], transcript:string[], optional:RegExp,
) {
  const label = product.name.toLowerCase();
  const projector = /\bprojector\b/.test(label) && !/driver|cage|lens|kit/.test(label);
  const display = /\b(?:tv|television|oled|qled)\b/.test(label) && !/mount|bracket|apple tv|frame kit/.test(label);
  if (!projector && !display) return sources;
  const mount = projector && /mount/.test(label);
  const size = /\b(\d{2,3})(?:[ -]?inch|")/.exec(label)?.[1];
  const match = projector ? (mount ? /\bprojector (?:ceiling )?mount\b/ : /\bprojector\b(?! mount)/) :
    size ? new RegExp('\\b' + size + '(?:[ -]?inch(?:es)?|") (?:[a-z0-9]+ ){0,4}(?:tv|television)\\b') : null;
  if (!match || !sources.some(s => optional.test(s))) return sources;
  // A tentative tier is distinct from a tentative purchase. Ignore only
  // standalone grade comments alongside a firm, size-matched display order.
  // Keep every device, ownership, alternative and withdrawal sentence.
  if (display && sources.some(s => {
    const words = spokenMeasures(s);
    return match.test(words) && /^(?:we(?:'re| are) looking at a new|please (?:include|order|supply)|we (?:need|will buy)) /.test(words) &&
      !optional.test(words) && !/\?|\b(?:if|unless|or|instead|might|not|existing|already|later|example|except|without)\b/.test(words);
  })) {
    sources = sources.filter(s => !displayTierComment(s));
  }
  const decision = sources.find(s => {
    const words = spokenMeasures(s);
    return match.test(words) && /\b(?:we need|we will (?:do|add|buy|supply)|please (?:order|add|include)|let's (?:order|add|do))\b/.test(words) &&
      !optional.test(words) && !/\?|\b(?:might|if|unless|instead|no|not|later|existing|already|by others|or|except|example|could|don't|won't)\b/.test(words);
  });
  if (!decision || transcript.indexOf(decision) !== transcript.lastIndexOf(decision)) return sources;
  const end = transcript.indexOf(decision);
  return sources.filter(s => {
    if (!optional.test(s) || !/\bmaybe\b/i.test(s) || optional.test(s.replace(/\bmaybe\b/ig, '')) ||
        /\b(?:no|not|never|already|own|keep|cancel|skip|existing|provided|supplied|instead|without)\b/i.test(s)) return true;
    const from = transcript.indexOf(s);
    return from < 0 || from !== transcript.lastIndexOf(s) || from >= end || end - from > 2 ||
      !(projector ? /\bprojector\b/i.test(s) : match.test(spokenMeasures(s)));
  });
}
