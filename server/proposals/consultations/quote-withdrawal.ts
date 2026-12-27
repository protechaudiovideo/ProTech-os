// A withdrawal holds new work. A recorder recap, a product preference or
// a generic Retry is never permission to resume quoting.
const reason =
  'The entire quote request was withdrawn. No new estimate was started. Confirm the client wants a quote again before retrying.';
const bid = '(?:quote|estimate|proposal|bid)';
const request = `(?:(?:the|this|my|our|that|your|a|an|any) )?(?:(?:whole|entire|full|new) )?(?:${bid}(?: request)?|request for (?:a |an )?${bid})`;
const project = '(?:(?:the|this|that|our|my) )?(?:whole|entire|full) (?:project|job|scope)';
// A reference to the conversation can finish a whole-job instruction. Do not
// accept arbitrary trailing text such as a location, an exception or an "if".
const discussed = '(?:that )?we (?:were )?(?:just )?(?:discussed|discussing|talked about|talking about|went over|walked through|planned|agreed on)';
const whole = `(?:(?:${request}|${project})(?: ${discussed})?|all (?:of )?the work ${discussed})`;
const client = '(?:the )?(?:client|owner|customer|homeowner|buyer)';
const prepare = '(?:prepare|make|write(?: up)?|create|draw up|put together|draft) (?:me |us )?';
const anything = '(?:anything|any of (?:it|this|that))';
const noPricing = `(?:don't|do not) (?:even )?(?:quote|bid|price|estimate)(?: out)? ${anything}`;
const noDraft = `(?:don't|do not) (?:even )?${prepare}${request}(?: for ${anything})?`;
const noBid = `no ${bid} (?:at all|for ${anything})`;
// A delivery or ordering restriction only reinforces an existing whole-job
// cancellation. It cannot stop an estimate by itself.
const action = `(?:send (?:me |us )?${request}|(?:order|buy|install|mount|set up) ${anything})`;
const followUp = `(?:${noPricing}|${noDraft}|${noBid}|(?:don't|do not) ${action}(?: or ${action})?)`;
const proceed = '(?:go ahead|proceed|move forward) with';
const intent = "(?:(?:i|we) (?:want to |need to |would like to )?|let's |i'm |we're )?";
const calledOff = `${whole} (?:is|has been) (?:cancell?ed|withdrawn|called off)`;
const cancel = [
  `${intent}(?:cancel|cancell?ing|withdraw|withdrawing|call(?:ing)? off|drop|scrap|scratch) ${whole}(?:(?:,? and |, | [—-] )${followUp}){0,3}`,
  `${intent}call(?:ing)? ${whole} off`,
  `${client} (?:has )?(?:cancell?ed|withdrew|withdrawn|called off) ${whole}`,
  calledOff,
  `${project} is off`,
  `(?:i|we) (?:don't|do not|no longer) want to ${proceed} ${whole}`,
  `(?:i|we) (?:don't|do not|no longer) (?:want|need) ${request}(?: for ${anything})?`,
  noPricing,
  noDraft,
  noBid,
  // "The whole thing" may refer to one room. Require a whole-bid instruction.
  `(?:let's )?(?:cancel|drop|scrap|scratch) the (?:whole|entire) thing(?:, | and |, and | [—-] )(?:${noPricing}|${noDraft}|${noBid})`,
];
const reinstate = [
  `(?:reinstate|resume|restart|reopen|restore|${proceed}|(?:don't|do not) (?:cancel|call off|withdraw)) ${whole}`,
  `(?:go ahead and )?(?:${prepare}|send (?:me |us )?)${request}`,
  `(?:go ahead and )?(?:quote|price|bid|estimate) (?:everything|the whole thing|${project})`,
  `(?:i|we) (?:do |now |still )?(?:want|need) ${request}`,
  `${client} (?:called back and )?(?:(?:has )?(?:now |explicitly )?(?:reinstated|reopened|requested)|(?:confirmed (?:that )?(?:they )?)?(?:now )?wants?) ${request}`,
  `${client} (?:confirmed (?:that )?(?:they )?wants?|asked) us to (?:proceed with |go ahead with |${prepare})${request}`,
  `${whole} (?:is|has been) (?:back on|reinstated|reopened)`,
];

// Match complete instructions, not mentions inside stories, questions,
// conditions or narrower requests such as "cancel the quote for the patio".
const stop = new RegExp(`^(?:${cancel.join('|')})(?: at all| anymore| now| for now| please)?$`);
const resume = new RegExp(`^(?:${reinstate.join('|')})(?: again| after all| now| please)?$`);
// Explicitly retaining a smaller scope is still a request to quote. A product
// preference, a condition or work on a different job cannot lift the hold.
const item = "[a-z0-9][a-z0-9 &/'-]{0,90}";
const price = '(?:quote|price|bid|estimate)';
const retainScope = [
  `(?:just|only|still) ${price} ${item}`,
  `${price} (?:(?:just|only) ${item}|${item} instead)`,
  `keep ${item} (?:in|on) ${request}`,
  `(?:i|we) still (?:want|need) ${request} for ${item}`,
];
const retain = new RegExp(`^(?:${retainScope.join('|')})$`);
const uncertain = /\b(?:if|unless|until|once|when|later|maybe|perhaps|might|possibly|could|would|another|other|different|next|future|new (?:home|house|place|project|job|site|property|location)|no|none|nothing|not|never|don't|except|but|or)\b/;
// An order is not necessarily a request for a quote. These short reversals
// apply only to the same buyer's immediately preceding purchase instruction.
const purchase = /^(?:let's )?(?:supply|provide|order|include|install|add|put in|buy|get) .+/;
const otherOrder = /\b(?:existing|previous|prior|old|purchase order|vendor|supplier|from|comparison|labor only|price only)\b/;
const cancelOrder = new RegExp('^' + intent + '(?:cancel|call off|scratch|drop) (?:everything|(?:the|this|my|our) (?:whole|entire|full) order)(?: ' + discussed + ')?(?: now| for now| please)?$');
const keepPricing = [
  /^(?:still )?(?:quote|price|estimate|bid) .+$/,
  /^(?:compare (?:the )?prices|(?:give|show|send) (?:us|me) (?:a )?price comparison)$/,
  /^(?:we|i) (?:only |still |just )?(?:want|need) (?:just |only )?(?:the )?(?:labor|installation|a price comparison)(?: only)?$/,
];
const speaker =
  /^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s+)?(speaker[ _-]*\d*|[a-z][\w'-]{0,24}(?: [a-z][\w'-]{0,24})?):\s*/i;
const narrative = /\b(?:said|asked|thought|example|story|hypothetical|recap|summary|if|unless|not|never|don't|maybe|system|assistant|private|internal)\b/;
const seller = /^(?:ben(?:jamin)?(?: longjohn)?|pro ?tech(?: av)?|installer|salesperson|estimator|integrator)$/;
const buyer = new RegExp(`^${client}$`);
const report = new RegExp(`^(?:${client} (?:called back|confirmed|(?:has )?(?:now |explicitly )?(?:reinstated|reopened|cancell?ed|withdrew|withdrawn|called off)) |${calledOff}$)`);
const quoted = /(?<!\w)"[^"]*"|“[^“”]*”|(?<!\w)'(?:[^']|(?<=\w)'(?=\w))*'(?!\w)/g;
const preface =
  /^(?:(?:actually|wait|please|instead|but|well|okay|ok|so|on second thought|i changed my mind|we changed our minds),? |(?:no|nope)(?:, | ?[—–-] ?))+/;

export function quoteWithdrawalReason(transcript: string, operatorNotes?: string | null): string | null {
  let withdrawnBy: string | null = null;
  let orderOnly = false;
  for (const [source, staff] of [[transcript, false], [operatorNotes, true]] as const) {
    if (!source) continue;
    let orderBy = '';
    // Mask quoted examples before splitting so their interior sentences
    // cannot be mistaken for new instructions.
    const text = source.toLowerCase().replace(/[’‘]/g, "'").replace(quoted, '[quoted]');
    for (const line of text.split(/\r?\n/)) {
      let voice = '';
      for (const sentence of line.replace(/\s+/g, ' ').match(/[^.!?;]+[.!?;]*/g) ?? []) {
        const priorOrder = orderBy;
        orderBy = '';
        const words = sentence.trim();
        const label = speaker.exec(words);
        if (label) voice = label[1];
        if (narrative.test(voice)) break;
        if (sentence.includes('?')) continue;
        const instruction = words
          .slice(label?.[0].length ?? 0)
          .replace(/[.!;]+$/, '')
          .trim()
          .replace(preface, '')
          .replace(/, please$/, '');
        // An installer can report a client decision. Their own suggestion or
        // a different anonymous speaker cannot undo the client's instruction.
        const reported = report.test(instruction);
        if (seller.test(voice) && !reported) continue;
        if (!staff && (buyer.test(voice) || /^speaker[ _-]*\d+$/.test(voice)) &&
            purchase.test(instruction) && !uncertain.test(instruction) && !otherOrder.test(instruction)) orderBy = voice;
        const reversal = withdrawnBy === null && priorOrder === voice && !!voice && cancelOrder.test(instruction);
        if (reversal || stop.test(instruction)) {
          orderOnly = reversal;
          withdrawnBy = voice;
          continue;
        }
        if (withdrawnBy === null) continue;
        const authorized = staff || reported || buyer.test(voice) || !voice || !withdrawnBy || voice === withdrawnBy;
        const smallerScope = retain.test(instruction) || (orderOnly && keepPricing.some(p => p.test(instruction)));
        if (authorized && (resume.test(instruction) || (smallerScope && !uncertain.test(instruction)))) {
          withdrawnBy = null;
        }
      }
    }
  }
  if (withdrawnBy === null) return null;
  // Only describe an advice visit after a full withdrawal. Advice alone
  // cannot cancel a quote or waive a fee.
  const dialogue = transcript.toLowerCase().replace(/[’‘]/g,"'").replace(/\s+/g,' ');
  const advice = /\b(?:buyer|client|homeowner|owner|customer):[^:]{0,230}\b(?:only (?:wanted|needed|looking for) (?:some |your )?advice|help me (?:think about|decide) what to ask)\b/.test(dialogue);
  const declined = /\b(?:do i owe you|should i pay you|what do i owe you)\b[^?]{0,50}\?\s*(?:\[[\d:]+\] )?(?:ben|installer|protech): (?:no,? you're good|no charge|nothing)\b/.test(dialogue);
  return advice && declined && !/\b(?:invoice|agreed fee|consultation fee|charge (?:for|you)|i'll pay|send a bill)\b/.test(dialogue)
    ? reason + ' The client asked for advice only. The installer declined payment for the visit.' : reason;
}
