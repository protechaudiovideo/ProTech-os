import { spokenMeasures } from './installation-ownership';

const label = /^(?:\[[\d:.]+\]\s*)?([\p{L}\d'’-]+(?: [\p{L}\d'’-]+)?)\s*:\s*/u;
const seller = /^(?:ben|installer|integrator|technician|pro[ -]?tech(?: av)?|estimator)$/i;
const cable = /\bcat6\b/;
const supply =
  /\b(?:from|off(?: of)?|out of) (?:our|my|the) (?:own |bulk |open |shop |van |truck |cable |wire |cat6 )*(?:box|roll|spool|reel|stock|truck|van)\b/;
const measured = /\b\d+[ -]?(?:ft|feet|foot)\b/;
const tentative =
  /\?|\b(?:if|unless|assuming|probably|maybe|possibly|might|could|roughly|about|approximately|around|up to|at least|over|under|or|each|apiece|per|plus|excluding|extra|without|example|hypothetical|instead|optional|another job|last (?:house|job)|later|half|inches?|yards?|meters?)\b/;
const revoked =
  /\b(?:never mind|nevermind|scratch|cancel\w*|skip|omit|remove|exclude|hold off|don't|do not|won't|forget|no longer|not|decline|defer\w*|changed (?:my|our) mind|no new)\b/;
const other =
  /\b(?:speaker|alarm|coax|hdmi|patch|conduit|trench|cat6a|cat ?[578][ea]?|access cut|drywall|opening|hole)\b/;

// Preserve compound hundreds until the digit and tens words have been
// normalized. Never read the tail of "a hundred and five" as five feet.
function words(s: string) {
  return spokenMeasures(
    s
      .toLowerCase()
      .replace(/\bcat(?:egory)?[ -]?(?:6|six)(?:[ -]?a\b)?/g, (x) => (x.endsWith('a') ? 'cat6a' : 'cat6'))
      .replace(/\b(?:a |one )?hundred(?: and)?\b/g, (x) => (x.startsWith('hundred') ? 'hundreds' : '1 hundreds')),
  )
    .replace(/\b([1-9]) hundreds(?: (\d{1,2})\b)?/g, (_, h, rest) => String(100 * Number(h) + Number(rest || 0)))
    .replace(/(\d)['′](?=\s|[.,;!]|$)/g, '$1 ft');
}

// A single installer cut identifies a piece of cable, not a sale unit.
// undefined means ordinary stock rules still apply. null blocks an unsafe
// whole-box fallback without promoting an ambiguous measurement to fact.
export function installationStockCut(transcript: string) {
  if (!/\bcat(?:egory)?[ -]?(?:six|6)\b/i.test(transcript) || !/(?:feet|foot|ft)\b|\d['’′]/i.test(transcript)) return;
  const phrases = transcript.split(/\r?\n/).flatMap((line) => {
    const text = line.trim();
    const speaker = label.exec(text)?.[1] ?? '';
    return text
      .replace(label, '')
      .split(/(?<!\bft\.)(?<=[.!?;])\s+/i)
      .map((quote) => ({ speaker, quote, text: words(quote) }));
  });
  const cuts = phrases.filter(
    ({ text }) =>
      cable.test(text) &&
      measured.test(text) &&
      (/\bcut(?:ting)?\b/.test(text) || (supply.test(text) && /\b(?:pull|take|run|use|supply|provide)\b/.test(text))) &&
      !/\b(?:access cuts?|cut (?:a |the )?(?:hole|opening|drywall)|cut sheet|cut list|(?:foot|feet|ft) (?:box|spool|roll|reel)s?)\b/.test(
        text,
      ),
  );
  if (!cuts.length) return;
  const cut = cuts[0];
  const s = cut.text;
  const lengthFirst =
    /\b(?:i|we)(?:'ll| will) (?:cut|take|pull|run|use|provide|supply) (?:off )?(?:a )?(\d{1,3})[ -]?(?:ft\.?|feet|foot)\s+(?:(?:piece|length|section|run|cut) )?(?:of )?(?:bulk |blue |solid )*cat6\b/.exec(
      s,
    );
  const cableFirst =
    /\b(?:i|we)(?:'ll| will) cut (?:the |our )?cat6(?: cable| wire)? to (\d{1,3})[ -]?(?:ft|feet|foot)\b/.exec(s);
  const amount = lengthFirst ?? cableFirst;
  if (
    cuts.length !== 1 ||
    !seller.test(cut.speaker) ||
    !amount ||
    !Number(amount[1]) ||
    (!/\bcut\b/.test(s) && !supply.test(s)) ||
    /\b(?:your|their|his|her|customer|owner|builder|electrician|thousand|hundreds)\b|\d[.,/-]\d/.test(s) ||
    (s.match(new RegExp(measured, 'g')) ?? []).length !== 1 ||
    revoked.test(s) ||
    tentative.test(s) ||
    other.test(s)
  )
    return null;

  // Corrections, including those in redacted speech, can invalidate a cut.
  // Neither an earlier reuse decision nor an unrelated device is a revision.
  for (const phrase of phrases) {
    if (phrase === cut) break;
    if (cable.test(phrase.text) && measured.test(phrase.text) && /\b(?:total|altogether|combined)\b/.test(phrase.text))
      return null;
  }
  for (const { text } of phrases.slice(phrases.indexOf(cut) + 1)) {
    if (
      /\b(?:scratch that|never ?mind|cancel (?:that|it)|hold off|make (?:that|it)|change (?:that|it)|correction|forget (?:that|it))\b/.test(
        text,
      )
    )
      return null;
    if (measured.test(text) && (!other.test(text) || cable.test(text))) return null;
    if (
      /\b(?:cat6a?|wire|cable|cut|stock|run|drop|line|loop|slack|that|it)\b/.test(text) &&
      (revoked.test(text) || /\b(?:instead|replace|longer|shorter|extra|plus|supply|provide|reuse|cat6a)\b/.test(text))
    )
      return null;
  }
  return { feet: Number(amount[1]), quote: cut.quote };
}
