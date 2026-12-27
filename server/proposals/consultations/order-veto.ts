// Apply only to speech about the purchase being considered. A veto can
// stop a sale. It is never positive evidence, even if the text was filtered.
export function orderVeto(sentence: string) {
  const s = sentence.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
  const retained = /\b(?:keep|reuse|retain|current|existing|previous|already|bought|ordered|purchased|owned|by others|provided by|supplied by|(?:my|our|your) own|(?:is|are|was|were) (?:mine|ours|theirs))\b/;
  const self = /\b(?:i|we|owner|client|homeowner|customer|contractor|builder|electrician|they)(?:'ll|'ve|'m|'re| (?:am|are|is|will|can|have|already|just|still))? (?:have|own|owns|got|suppl\w+|provid\w+|purchas\w+|buy\w*|bring\w*|order\w*)\b|\b(?:owner|client|customer)[ -](?:supplied|provided)\b/;
  const change = /\b(?:cancel\w*|scratch|nevermind|never mind|skip|remove|leave out|leave .{1,50} (?:off|out)|omit|decline|hold off|instead|stop|drop|exclude|change (?:it|that|the)|make (?:it|that)|only|no|not|never|don't|isn't|aren't|won't|wouldn't|can't)\b/;
  const undecided = /\?|\b(?:if|unless|or|later|maybe|might|could|future|next year|optional|options?|pre[ -]?wir\w*|wiring only|labor only|defer\w*|pending|provided that|wait|undecided)\b/;
  return retained.test(s) || self.test(s) || change.test(s) || undecided.test(s);
}

// Keep literal counts like "only one" distinct from a different subject,
// such as "only one cable". A revised quantity or a partial supply makes
// the old price unsafe even when the owner doesn't repeat the noun.
const number = '(?:one|two|three|four|five|six|seven|eight|nine|ten|both|all|some|half|[0-9]+)';
const revised = new RegExp('^(?:(?:actually|on second thought)[ ,]+)?(?:only|just|reduce (?:it|that|them) to) ' +
  number + '(?: of (?:those|these|them))?(?: please|, please| instead| for now| units?)?[ .!]*$', 'i');
const partial = new RegExp('(?:^| )(?:supply|provide|bring|buy|bought|own|have|ordered|purchase) ' +
  number + '(?: of (?:those|these|them))?(?: myself| ourselves| already)?[ .!]*$', 'i');

// Only a reply to the order can retract it without naming the item again.
// A different subject ("skip the television") leaves that order intact.
export function immediateVeto(sentence = '') {
  const s = sentence.replace(/^\s*(?:\[[\d:.]+\]\s*)?(?:[\w .'-]{1,30}:\s*)?/, '').replace(/[’‘]/g, "'").trim();
  if (/^(?:actually[, ]+)?(?:cancel|stop|wait|nevermind|never mind|hold off|no|scratch that|forget it|i changed my mind)[.! ]*$/i.test(s)) return true;
  if (revised.test(s) || (partial.test(s) && orderVeto(s))) return true;
  const pronoun = /\b(?:them|they|it)\b|\b(?:those|these|both|either|neither|this|that)(?=$|[.!?,]| (?:is|are|were|was|will|would|aren't|isn't|myself|ourselves|ones?|already|instead|after all|any(?:more|way)|please|at|for|by|off|out|as|until|next|if|on|from|fit|in|now|later|of (?:them|those|these))\b)/i;
  if (/\b(?:make|change) (?:it|that)\b/i.test(s)) return true;
  return (pronoun.test(s) || /^(?:only if|unless|pending|maybe|provided|optional|next year)\b/i.test(s)) &&
    (orderVeto(s) || /\b(?:forget|neither|reconsider|changed? my mind|don't need)\b/i.test(s));
}

// A technician proposing equipment cannot also be its approving voice.
// Consult the original speaker labels, including numbered transcripts.
export function selfApproval(raw: string, offer: string, answer: string, requireSpeakers = false) {
  const from = raw.indexOf(offer), to = raw.indexOf(answer);
  if (from < 0 || to <= from || raw.lastIndexOf(answer) !== to) return true;
  const voice = (index: number, sentence: string) => {
    const line = raw.slice(raw.lastIndexOf('\n', index) + 1, index + sentence.length);
    return [...line.matchAll(/(?:^|[.!?]\s+)\s*(?:\[?[\d:.]+\]?\s+)?([\w '-]{1,32}):/g)].at(-1)?.[1].trim().toLowerCase();
  };
  const role = voice(to, answer);
  if (requireSpeakers && (!role || !voice(from, offer))) return true;
  return !!role && (role === voice(from, offer) ||
    /\b(?:installer|consultant|designer|integrator|estimator|tech(?:nician)?|sales|salesperson|protech)\b/.test(role));
}

// A missing or filtered sentence may contradict a proposed price. Only
// use the raw gap to disqualify it. Speaker markers are not statements.
export function adjacentTurns(raw: string, earlier: string, later: string) {
  const start = raw.indexOf(earlier), end = raw.indexOf(later, start + earlier.length);
  return start >= 0 && start === raw.lastIndexOf(earlier) && end >= 0 &&
    /^\s*(?:\[?[\d:.]+\]?\s+)?(?:Speaker\s*\d+\s*:\s*)?$/i.test(raw.slice(start + earlier.length, end));
}

// Late changes may be separated from an order by a walkthrough. Avoid
// unrelated purchases and generic "we already have" history elsewhere.
export function withdrawnLater(speech: string, subject: string, room: string) {
  if (!subject || !/^[a-z]{2,}$/i.test(subject)) return false;
  const target = new RegExp('\\b' + subject.replace(/s$/, '') + 's?\\b', 'i');
  return speech.split(/\r?\n|(?<=[.!?])\s+/).some(line => {
    if (!target.test(line) || !orderVeto(line) ||
        /\?|\b(?:do not|don't|never) (?:skip|remove|drop|omit|cancel|exclude|scratch|forget)\b/i.test(line)) return false;
    if (/\b(?:the|a) (?:other|second|additional|extra|spare|older|previous)\b/i.test(line)) return false;
    const global = /\b(?:all|both|every|entire|anywhere|throughout)\b/i.test(line);
    const here = room && (' ' + line.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ').includes(
      ' ' + room.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ');
    const cancel = /\b(?:cancel\w*|scratch|remove|skip|omit|leave out|forget|declin\w*|no (?:new |more )?|don't (?:want|need)|do not (?:want|need))\b/i.test(line);
    const assigned = /\b(?:i|we|owner|client|homeowner|customer|builder|electrician|contractor|they)(?:(?:'|’)ll| (?:will|can|are|is|shall|already|have))? (?:supp\w+|provide\w*|bring\w*|purchas\w+|buy\w*|bought|ordered)\b/i.test(line);
    return (cancel || assigned) && (global || here || !/\b(?:in|for|by|at|on|to|outside|inside)\b/i.test(line));
  });
}
