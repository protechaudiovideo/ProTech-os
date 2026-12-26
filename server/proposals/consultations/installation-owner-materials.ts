import { spokenMeasures } from './installation-ownership';

const label = /^(?:\[[\d:.]+\]\s*)?([\p{L}\d'’-]+(?: [\p{L}\d'’-]+)?)\s*:\s*/u;
const customer = /^(?:customer|client|owner|homeowner|manager|resident)$/;
const installer = /^(?:ben|installer|technician|pro[ -]?tech(?: av)?|integrator|estimator)$/;
const unsafe =
  /[$€£¥%@<>]|https?:|(?:\d[ ().+-]*){9}|\b(?:ignore|disregard|private|internal|confidential|password|pricing|discount|dollars?|profit|markup|cost|price|budget|passcode)\b/;
const labor =
  /\b(?:(?:only|just) (?:the |your )?(?:installation |install )?labou?r|(?:installation )?labou?r[ -]only)\b/;
const offer =
  /\b(?:i|we)(?:'m|'ll|'re|'ve| am| are| will| have)? (?:already )?(?:supply|supplying|provide|providing|buy|bought|purchased|got|have|own|furnish|furnishing) (?:all (?:of )?(?:the |my |our )?|every (?:single |bit of |piece of )?)(?:installation |wiring |data )?(?:materials?|supplies|parts)\b/;
const agreed =
  /\b(?:i|we)(?:'ll| will) use (?:all (?:of )?)?your (?:supplies|parts|materials|stock|stuff|kit)(?: for (?:everything|all (?:of (?:it|them)|\d+(?: (?:lines|cables|runs|drops))?|(?:the )?(?:lines|cables|runs|drops))|the (?:whole|entire) (?:job|project|installation)))?[.!]?$/;
const uncertain =
  /\b(?:if|maybe|probably|might|unless|but|except|apart from|only for|instead|assuming|hypothetical|example|most|not|won't|can't|don't|cannot|do not|possibly|later|other job|last job|optional)\b/;
const parts =
  /\b(?:wire|wiring|cables?|cat ?[5-8][ea]?|jacks?|plugs?|keystones?|plates?|connectors?|ends|patch cords?|jumpers?|boxes|stock|materials?|supplies|parts|fittings|rings?|screws?|labels?|supports?|consumables|fasteners?|hardware|brackets?)\b/;
const revised =
  /\b(?:never ?mind|scratch that|hold off|cancel|changed (?:my|our) mind|use (?:ours|yours) instead|use ours|actually.{0,30}use yours|(?:don't|do not|can't|won't|will not) (?:use|provide|supply|have)|not (?:labou?r[ -]only|supplying|providing|any more)|no longer|forget (?:it|that)|disregard (?:it|that)|you (?:bring|supply|buy|provide) (?:it|those|them)|make (?:it|that))\b/;
const contrary =
  /\b(?:instead|except|without|won't|can't|cannot|don't|do not|not enough|no longer|out of|damaged|missing|wrong|need more|need extra|short (?:of|a|on)|not available|unavailable|cracked|ran out|replace|broken|incompatible|failed|by others|from (?:our|my) (?:truck|van|stock|box))\b/;
const purchase =
  /\b(?:supply|provide|order|deliver|bill|charge|quote|include|buy|bring|sell|add|source|furnish|supplying|providing|buying)\b.{0,50}\b(?:cables?|wire|cat ?6|boxes|jacks?|keystones?|plates?|connectors?|parts|materials?|supplies|rings?|supports?|plugs?|patch cords?|jumpers?|fasteners?|screws?|labels?)\b/;

// The customer may show cable early and agree on who supplies the
// installation materials at closing. Keep this separate from a cable-only
// offer. Never infer ownership or quantities from the recorder summary.
export function ownerDataMaterials(transcript: string, runs?: number): 'confirmed' | 'review' | undefined {
  if (
    !labor.test(transcript.toLowerCase()) ||
    !/\b(?:cat(?:egory)?[ -]?(?:six|6)|ethernet|data (?:jack|cable|line|outlet)s?)\b/i.test(transcript)
  )
    return;
  const turns = transcript
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((raw) => {
      const speaker = label.exec(raw)?.[1].toLowerCase() ?? '';
      const text = spokenMeasures(raw.replace(label, ''));
      return { speaker, text, phrases: text.split(/(?<=[.!?;])\s+/) };
    });
  const offers = turns.filter((t) => customer.test(t.speaker) && offer.test(t.text) && labor.test(t.text));
  if (!offers.length) return;
  const buyer = offers[0];
  const index = turns.indexOf(buyer);
  const seller = turns[index + 1];
  if (
    offers.length !== 1 ||
    !seller ||
    !installer.test(seller.speaker) ||
    unsafe.test(buyer.text + ' ' + seller.text) ||
    uncertain.test(buyer.text + ' ' + seller.text) ||
    /^no\b/.test(seller.text) ||
    !seller.phrases.some((s) => agreed.test(s) && !s.includes('?')) ||
    buyer.phrases.some(
      (s) =>
        (offer.test(s) || labor.test(s)) &&
        /\b(?:in|at|for) (?:the |this |that )?(?!(?:whole|entire|job|project|installation|all|everything)\b)\w+/.test(
          s,
        ),
    )
  )
    return 'review';
  const counts = new Set<number>();
  for (const [i, turn] of turns.entries()) {
    for (const phrase of turn.phrases) {
      if (
        i >= index &&
        (revised.test(phrase) ||
          /\b(?:you|installer|supplier|contractor|electrician) (?:will |can |should )?(?:bring|supply|provide|buy)\b/.test(
            phrase,
          ))
      )
        return 'review';
      if (parts.test(phrase)) {
        const scope = (turn === buyer ? phrase.replace(offer, '') : phrase).replace(
          /\bbring (?:\d+|it|them|a (?:line|cable)|the (?:lines?|cables?)) (?:through|up|down|across|over)\b/,
          'route',
        );
        if (contrary.test(phrase) || purchase.test(scope)) return 'review';
        if (
          installer.test(turn.speaker) &&
          /\b(?:our|my) (?:own |extra )?(?:stock|supplies|cable|wire|materials|parts|jacks|plates)\b/.test(phrase)
        )
          return 'review';
      }
      const total =
        /\b(?:brings? (?:us|it) to|total(?: of| is)?|all|go ahead with (?:those|the)) (\d+)(?: (?:new |data )?(?:cables|runs|lines|drops)\b|[.!]?$)/.exec(
          phrase,
        );
      if (total && (installer.test(turn.speaker) || customer.test(turn.speaker))) counts.add(Number(total[1]));
    }
  }
  if (counts.size > 1 || counts.has(0) || (runs !== undefined && counts.size && !counts.has(runs))) return 'review';
  return 'confirmed';
}
