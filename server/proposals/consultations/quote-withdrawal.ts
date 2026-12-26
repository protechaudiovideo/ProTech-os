// A withdrawal holds new work. A recorder recap, a product preference or
// a generic Retry is never permission to resume quoting.
const reason =
  'The entire quote request was withdrawn. No new estimate was started. Confirm the client wants a quote again before retrying.';
const bid = '(?:quote|estimate|proposal|bid)';
const request = `(?:(?:the|this|my|our|that|your|a|an|any) )?(?:(?:whole|entire|full|new) )?(?:${bid}(?: request)?|request for (?:a |an )?${bid})`;
const project = '(?:the |this |our )?(?:whole|entire|full) (?:project|job|scope)';
const client = '(?:the )?(?:client|owner|customer|homeowner)';
const prepare = '(?:prepare|make|write(?: up)?|create|draw up|put together|draft) (?:me |us )?';
const anything = '(?:anything|any of (?:it|this|that))';
const noPricing = `(?:don't|do not) (?:even )?(?:quote|bid|price|estimate)(?: out)? ${anything}`;
const noDraft = `(?:don't|do not) (?:even )?${prepare}${request}(?: for ${anything})?`;
const noBid = `no ${bid} (?:at all|for ${anything})`;
const cancel = [
  `(?:(?:i|we) (?:want to |need to |would like to )?|let's |i'm |we're )?(?:cancel|cancell?ing|withdraw|withdrawing|call off|drop|scrap|scratch) (?:${request}|${project})(?:(?:, | and |, and )${noPricing})?`,
  `${client} (?:has )?(?:cancell?ed|withdrew|withdrawn) ${request}`,
  `${request} (?:is|has been) (?:cancell?ed|withdrawn)`,
  `(?:i|we) (?:don't|do not|no longer) (?:want|need) ${request}(?: for ${anything})?`,
  noPricing,
  noDraft,
  noBid,
  // "The whole thing" may refer to one room. Require a whole-bid instruction.
  `(?:let's )?(?:cancel|drop|scrap|scratch) the (?:whole|entire) thing(?:, | and |, and | [—-] )(?:${noPricing}|${noDraft}|${noBid})`,
];
const reinstate = [
  `(?:reinstate|resume|restart|reopen|restore|go ahead with|proceed with|move forward with) ${request}`,
  `(?:go ahead and )?(?:${prepare}|send (?:me |us )?)${request}`,
  `(?:go ahead and )?(?:quote|price|bid|estimate) (?:everything|the whole thing|${project})`,
  `(?:i|we) (?:do |now |still )?(?:want|need) ${request}`,
  `${client} (?:called back and )?(?:(?:has )?(?:now |explicitly )?(?:reinstated|reopened|requested)|(?:confirmed (?:that )?(?:they )?)?(?:now )?wants?) ${request}`,
  `${client} (?:confirmed (?:that )?(?:they )?wants?|asked) us to (?:proceed with |go ahead with |${prepare})${request}`,
  `${request} (?:is|has been) (?:back on|reinstated|reopened)`,
];

// Match complete instructions, not mentions inside stories, questions,
// conditions or narrower requests such as "cancel the quote for the patio".
const stop = new RegExp(`^(?:${cancel.join('|')})(?: at all| anymore| now| for now| please)?$`);
const resume = new RegExp(`^(?:${reinstate.join('|')})(?: again| after all| now| please)?$`);
const speaker =
  /^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s+)?(?:speaker[ _-]*\d*|[a-z][\w'-]{0,24}(?: [a-z][\w'-]{0,24})?):\s*/i;
const narrative = /^(?:(?:[a-z]+ )?(?:said|asked|thought|example|story|hypothetical|recap|summary)|what if):/;
const preface =
  /^(?:(?:actually|wait|please|instead|well|okay|ok|so|on second thought|i changed my mind|we changed our minds),? )+/;

export function quoteWithdrawalReason(transcript: string, operatorNotes?: string | null): string | null {
  let withdrawn = false;
  for (const source of [transcript, operatorNotes]) {
    if (!source) continue;
    for (const line of source.split(/\r?\n/)) {
      const text = line.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
      if (narrative.test(text)) continue;
      for (const sentence of text.match(/[^.!?;]+[.!?;]*/g) ?? []) {
        if (sentence.includes('?') || narrative.test(sentence.trim())) continue;
        const instruction = sentence
          .trim()
          .replace(speaker, '')
          .replace(/[.!;]+$/, '')
          .trim()
          .replace(preface, '')
          .replace(/, please$/, '');
        if (stop.test(instruction)) withdrawn = true;
        else if (withdrawn && resume.test(instruction)) withdrawn = false;
      }
    }
  }
  if (!withdrawn) return null;
  // Only describe an advice visit after a full withdrawal. Advice alone
  // cannot cancel a quote or waive a fee.
  const dialogue = transcript.toLowerCase().replace(/[’‘]/g,"'").replace(/\s+/g,' ');
  const advice = /\b(?:buyer|client|homeowner|owner|customer):[^:]{0,230}\b(?:only (?:wanted|needed|looking for) (?:some |your )?advice|help me (?:think about|decide) what to ask)\b/.test(dialogue);
  const declined = /\b(?:do i owe you|should i pay you|what do i owe you)\b[^?]{0,50}\?\s*(?:\[[\d:]+\] )?(?:ben|installer|protech): (?:no,? you're good|no charge|nothing)\b/.test(dialogue);
  return advice && declined && !/\b(?:invoice|agreed fee|consultation fee|charge (?:for|you)|i'll pay|send a bill)\b/.test(dialogue)
    ? reason + ' The client asked for advice only. The installer declined payment for the visit.' : reason;
}
