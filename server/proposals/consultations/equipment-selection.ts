// Reserve catalog space for the application, including spoken numbers and
// common transcription variants. These are retrieval rules, never purchase
// evidence. Existing, declined and optional mentions can also score here.
import { spokenMeasures } from './installation-ownership';

const applications: [RegExp, RegExp][] = [
  [/\b(?:modem|comcast|xfinity|docsis)\b/, /\b(?:modem|docsis)\b/],
  [/\b(?:dream machine|udm)\b/, /\bdream machine\b/],
  [/\b(?:mini|5[ -]port) switch/, /\b(?:switch flex|5[ -]port switch|flex mini)\b/],
  [/\b(?:mant[el]+[ -]?mount|motorized (?:tv )?mount|pull[ -]?down mount)/, /\bmantelmount\b/],
  [/\bprojector/, /\bprojector\b/],
  [/\b(?:sonos|wireless sub|sound ?bar)/, /\bsonos (?:sub|amp|port|arc|beam|era)\b/],
  [/\b(?:control ?4|halo remote|core [135])\b/, /\bcontrol4 (?:core|halo|t[45])/],
  [/\b(?:theta|dual[ -](?:lens|sensor|dome)|panoramic)/, /\b(?:theta|dual[ -](?:lens|sensor|dome)|panoramic)/],
  [/\b(?:outdoor|patio|deck|pool)\b/, /\boutdoor speakers?\b/],
  [/\b(?:projection|projector|theat(?:er|re)|cinema)/, /\b(?:projection screen|fixed frame|projector mount)\b/],
];

export function catalogPriorities(speech: string) {
  const text = spokenMeasures(speech);
  const active = applications.filter(([pattern]) => pattern.test(text));
  const sizes = new Set([...text.matchAll(/\b(\d{2,3})(?:[ -]?inch(?:es)?\b|"| (?:(?:samsung|sony|lg) )?(?:tv|television)\b)/g)].map(m => m[1]));
  return (name: string) => {
    const label = name.toLowerCase();
    if (/\b(?:drivers?|adapters?|cases?|cables?|covers?|kits?|straps?|stands?)\b/.test(label)) return 0;
    const size = /\b(\d{2,3})(?:[ -]?inch(?:es)?\b|")/.exec(label)?.[1];
    if (size && sizes.has(size) && /\b(?:tv|oled|qled|television)\b/.test(label) &&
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
