import type { Requirement } from './design';
import { verifiedLocation } from './room-evidence';

const bell = /\b(?:door ?bell|ring|video entry)\b/i;
const entrance = /\b(?:front|side|garage|back|rear) (?:door|entrance|entry)\b/i;
const declined = /\b(?:skip|cancel|omit|hold off|scratch|no (?:new |replacement )?door ?bell|don't (?:buy|supply|install|replace|add)|do not|defer|instead|leave|keep|reuse|retain|optional|next phase|later|(?:i|we)(?:'ll| will) (?:buy|supply|provide)|already (?:ordered|bought|own)|supplied|by others)\b/i;
const yes = /^(?:yes|yeah|yep|please|sure)(?:[, ]+(?:please|that|a|one|new|wired|video|doorbell))*[.!]?$/i;
// Read the whole adjacent statement. A citation to "broken" alone can
// refer to a different device, a negation or a repair that already worked.
const failure = /^(?:(?:yes|yeah|yep|no)[, ]+)?(?:(?:it|that|this|(?:(?:the|my|our) )?(?:old )?(?:ring|(?:video )?door ?bell))(?:'s| is)? )?(?:broken|failed|doesn't work|does not work|stopped working)(?: anymore)?[.!]?$/i;
const words = (s: string) => s.replace(/^[\w '-]{1,32}:\s*/, '').replace(/’/g, "'").trim();

// An explanation of app features cannot turn a tentative suggestion into an order.
export function tentativeDoorbell(citations: string[], affirmed: string[]) {
  if (affirmed.length && affirmed.every(s => s.includes('?')) && !citations.some(s => yes.test(words(s)))) return true;
  return citations.some(s => bell.test(s) && /\b(?:could|maybe|might|possibly|optional|perhaps)\b/i.test(s)) &&
    !affirmed.some(s => !/\?|\b(?:perhaps|your|my|ours|their)\b/i.test(s) &&
      /\b(?:order|install|replace|want|add|include|buy|supply|provide|need|getting|we'll do)\b/i.test(s));
}

// Reconcile an existing device only with a distinct, cited replacement
// decision at the same entrance. The priced catalog still controls the sale.
export function doorbellReplacement(input: Requirement[], sentences: string[]) {
  const rows = input.filter(r => r.role === 'doorbell');
  const order = rows.find(r => r.state === 'include');
  const old = rows.find(r => r.state === 'existing');
  if (!old || !order || order.quantity !== 1 || order.model || old.room.toLowerCase() !== order.room.toLowerCase()) return;
  if (rows.some(r => r.cites.some(n => !sentences[n - 1]))) return;

  const here = (s: string) => verifiedLocation(order.room, s);
  const named = (s: string) => bell.test(s) && here(s);
  const speech = (r: Requirement) => r.cites.map(n => words(sentences[n - 1]));
  const retained = speech(old);
  if (!retained.some(named) || !speech(order).some(named)) return;
  const others = rows.filter(r => r !== old && r !== order);
  // Declining additional entrances is compatible with replacing this one.
  if (!others.every(r => r.state === 'exclude' && !speech(r).some(here) &&
      speech(r).some(s => bell.test(s) && /\b(?:anywhere else|any other (?:doors?|entrances?|locations?))\b/i.test(s)))) return;
  if (rows.flatMap(speech).some(s => declined.test(s) ||
      /\b(?:battery only|unifi|poe|nest|arlo|wyze|blink|eufy|logitech|another|two doorbells)\b/i.test(s))) return;

  const issued = order.cites.find(n => {
    const offer = words(sentences[n - 1]);
    if (/^(?:please )?replace\b[^?.!]*\bwith (?:a |one |the |new )*(?:ring )?(?:hard[ -]?)?wired (?:video )?door ?bell[.!]?$/i.test(offer))
      return named(offer) && !/\b(?:if|unless|or|maybe|only|might|would|could|and|another|two)\b/i.test(offer);

    // “A wired one?” needs an immediately preceding failed bell and a
    // direct yes, without a change of subject or another location.
    if (!/^(?:do |would )?you (?:want|like) (?:a |one |the |new )*(?:hard[ -]?)?wired (?:one|(?:video )?door ?bell)(?: (?:out |in )?(?:here|there))?\?$/i.test(offer) ||
        !order.cites.includes(n + 1) || !yes.test(words(sentences[n]))) return false;
    const place = old.cites.find(k => k < n && n - k <= 10 && named(sentences[k - 1]));
    if (!place || !order.cites.includes(place)) return false;
    const context = sentences.slice(place, n - 1).map(words);
    return retained.some(s => bell.test(s) && /\b(?:there's|there is|have|now|old|existing|current|installed)\b/i.test(s)) &&
      failure.test(context.at(-1) ?? '') &&
      !context.some(s => declined.test(s) || (entrance.test(s) && !here(s)) ||
        /\b(?:camera|lock|sensor|keypad|switch|access point|thermostat|alarm|intercom|if|unless|optional|transformer|chime|wifi|ethernet)\b/i.test(s));
  });
  if (!issued) return;
  const decision = sentences[issued - 1].includes('?') ? issued + 1 : issued;
  if (/^(?:only |but )?(?:if|unless|provided that)\b/i.test(words(sentences[decision] ?? ''))) return;
  // Also respect a later, uncited withdrawal at this entrance.
  if (sentences.slice(decision).some((s, i) => declined.test(words(s)) &&
      (bell.test(s) || (i < 4 && /\b(?:it|that|one|this)\b/i.test(s))) && (!entrance.test(s) || here(s)))) return;
  return { order, superseded: new Set([old, ...others]), proof: sentences[decision - 1] };
}
