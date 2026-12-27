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

// Only a reply to the order can retract it without naming the item again.
// A different subject ("skip the television") leaves that order intact.
export function immediateVeto(sentence = '') {
  const s = sentence.replace(/^\s*(?:\[[\d:.]+\]\s*)?(?:[\w .'-]{1,30}:\s*)?/, '').replace(/[’‘]/g, "'").trim();
  if (/^(?:actually[, ]+)?(?:cancel|stop|wait|nevermind|never mind|hold off|no|scratch that|forget it|i changed my mind)[.! ]*$/i.test(s)) return true;
  const pronoun = /\b(?:them|they|it)\b|\b(?:those|these|both|either|neither|this|that)(?=$|[.!?,]| (?:is|are|were|was|will|would|aren't|isn't|myself|ourselves|ones?|already|instead|after all|any(?:more|way)|please|at|for|by|off|out|as|until|next|if|on|from|fit|in|now|later|of (?:them|those|these))\b)/i;
  if (/\b(?:make|change) (?:it|that)\b/i.test(s)) return true;
  return (pronoun.test(s) || /^(?:only if|unless|pending|maybe|provided|optional|next year)\b/i.test(s)) &&
    (orderVeto(s) || /\b(?:forget|neither|reconsider|changed? my mind|don't need)\b/i.test(s));
}

// A technician proposing equipment cannot also be its approving voice.
// Consult the original speaker labels, including numbered transcripts.
export function selfApproval(raw: string, offer: string, answer: string) {
  const from = raw.indexOf(offer), to = raw.indexOf(answer);
  if (from < 0 || to <= from || raw.lastIndexOf(answer) !== to) return true;
  const voice = (index: number, sentence: string) => {
    const line = raw.slice(raw.lastIndexOf('\n', index) + 1, index + sentence.length);
    return [...line.matchAll(/(?:^|[.!?]\s+)\s*(?:\[?[\d:.]+\]?\s+)?([\w '-]{1,32}):/g)].at(-1)?.[1].trim().toLowerCase();
  };
  const role = voice(to, answer);
  return !!role && (role === voice(from, offer) ||
    /\b(?:installer|designer|integrator|estimator|tech(?:nician)?|sales|salesperson|protech)\b/.test(role));
}
