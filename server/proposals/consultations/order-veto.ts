// Discussion can name an exact product, count and room without placing
// an order. A polite request ("Could you include one?") is still a request.
export function unconfirmedChoice(sentence: string) {
  const s = sentence.replace(/[’‘]/g, "'").replace(/\s+/g, ' ').toLowerCase();
  if (/\b(?:compare|comparing|comparison|versus|vs(?=\.? )|for (?:example|instance)|(?:an?|as an?) example|(?:just |only )?(?:thinking|talking) about (?:adding|ordering|buying|getting))\b/.test(s)) return true;
  if (/\b(?:separate (?:options?|alternatives?|quote|proposal|estimate)|(?:as|for) an? (?:upgrade only|(?:upgrade |backup )?(?:option|alternative))|(?:to|in|under|for) option (?:[a-z]|\d+|one|two|three|four))\b/.test(s)) return true;
  if (/\b(?:(?:i(?:'m| am)|we(?:'re| are)) (?:just |only )?considering|how much (?:to|would|will|does)|(?:is there|would there be) (?:enough )?room for)\b/.test(s)) return true;
  // A list of alternatives or a mention of earlier discussions is
  // not a purchase by itself. Keep an explicit decision in the same turn.
  if (!/\b(?:order|buy|include|provide|supply|decided|chose|selected|confirmed|want|need|agreed|go with)\b/.test(s) &&
      /^(?:[\w '-]{1,32}: )?(?:(?:we|i) (?:also |previously )?(?:discussed|considered|mentioned|talked about)|(?:it|that|there) (?:might|could|may) be (?:\d+|\w+) (?:or|to) (?:\d+|\w+))\b/.test(s)) return true;
  // Transcription can drop the question mark. Look for a device as
  // the subject, as opposed to "can you order one which fits ...?".
  const asksAboutItem = /\b(?:would|could|will|can|does|do|is|are) (?:an?|the|one|this|that|these|those) /.test(s);
  if ((asksAboutItem || s.includes('?')) &&
      /\b(?:would|could|will|can|does|do|is|are)\b(?! (?:you|we|i) ).+?\b(?:fit|work|compatible|suitable|better|support|enough)\b/.test(s)) return true;
  if (/\b(?:how many|quantity|number|count)\b.{0,48}\b(?:undecided|tbd|to be (?:determined|confirmed)|unknown|up in the air|not (?:set|decided|sure))\b/.test(s)) return true;
  return s.includes('?') && /\b(?:which (?:one|is|would|should|do|of)|or|choose between|decide between)\b/.test(s);
}

// A changed decision may refer to the preceding order without repeating
// the product. Match the entire reply so a different subject stays separate.
export function replyText(s: string) {
  return s.replace(/[’‘]/g, "'").toLowerCase().trim().replace(/[.!]+$/, '')
    .replace(/^(?:(?:on second thought|actually|instead|wait|no(?![, ]+thank)|never mind|please|let's|just(?! (?:install|the|charge|labor|(?:quote|include) (?:the )?(?:labor|installation))))[, ]+)+/, '')
    .replace(/,? (?:please|instead|after all)$/, '');
}
// Keep a named refusal or installation-only instruction attached to
// its own subject. The adjacent-reply path accepts only bare pronouns.
function installOnly(text: string) {
  if (!/\b(?:only|just)\b/.test(text)) return;
  return /^(?:(?:only|just) )?(?:quote |charge (?:us |me )?(?:for )?|include )?(?:only )?(?:the )?(?:labor|installation|install)(?: only)?(?: (?:for|on|of) (.+))?$/.exec(text);
}
export function declinedObject(sentence: string) {
  const text = replyText(sentence);
  return /^(?:(?:i|we)(?:'ll| will)? )?(?:decided against|pass(?:ed|ing)? on|declin(?:e|ed|ing)|reject(?:ed)?|(?:don't|do not) (?:need|want|buy|order|add|include)) (.+)$/.exec(text)?.[1] ??
    /^(?:only|just) (?:install|mount|connect) (.+)$/.exec(text)?.[1] ??
    installOnly(text)?.[1];
}
export function withdrawnReply(reply: string) {
  const labor = installOnly(reply);
  if ((labor && !labor[1]) || bareChange(reply.replace(/^but[, ]+/,''))) return true;
  if (/^(?:no(?:[, ]+thank(?:s| you))?|(?:i|we)(?:'ll| will) pass|only as an? (?:option|upgrade|alternative))$/.test(reply)) return true;
  if (/^(?:it|them|that|those|that one)$/.test(declinedObject(reply) ?? '') ||
      /^not (?:it|them|that|those|that one)$/.test(reply)) return true;
  if (/^(?:(?:cancel|stop|wait|hold off|pause)(?: for now)?|never mind|nevermind|i changed my mind)$/.test(reply)) return true;
  if (/^(?:cancel|drop|omit|skip|remove|forget|scratch|hold off on|(?:don't|do not) (?:add|buy|order|include)) (?:it|them|(?:that|those|this|these)(?: (?:ones?|orders?|purchases?|items?|lines?))?)$/.test(reply)) return true;
  return /^(?:(?:take|leave) (?:it|them|that|those) (?:out|off)(?: (?:of )?(?:the|this|our|my) (?:quote|order|estimate|proposal|list))?|(?:make|keep|change) (?:that|it|them|those) (?:(?:as|to) )?(?:optional|(?:labor|installation) only|an? (?:separate )?(?:option|alternative)))$/.test(reply);
}

// Apply only to speech about the purchase being considered. A veto can
// stop a sale. It is never positive evidence, even if the text was filtered.
// A real product can be discussed for a different client or property.
// This is negative context only. It never authorizes the product here.
export const differentJob = /\b(?:for|at|on|in|to) (?:another|(?:my |our |a |the |your )?(?:other|different|previous|last)) (?:client|customer|project|job|property|site|house|home)\b/i;
export function orderVeto(sentence: string) {
  const s = sentence.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
  const retained = /\b(?:keep|reuse|retain|current|existing|previous|already|bought|ordered|purchased|owned|by others|provided by|supplied by|(?:my|our|your) own|(?:is|are|was|were) (?:mine|ours|theirs))\b/;
  const self = /\b(?:i|we|owner|client|homeowner|customer|contractor|builder|electrician|they)(?:'ll|'ve|'m|'re| (?:am|are|is|will|can|have|already|just|still))? (?:have|has|own|owns|got|brought|furnish\w*|sourc\w+|suppl\w+|provid\w+|purchas\w+|buy\w*|bring\w*|order\w*)\b|\b(?:owner|client|customer)[ -](?:supplied|provided)\b/;
  const change = /\b(?:cancel\w*|scratch|nevermind|never mind|skip|remove|leave out|leave .{1,50} (?:off|out)|omit|decline|hold off|instead|stop|drop|exclude|change (?:it|that|the)|make (?:it|that)|only|no|not|never|don't|isn't|aren't|won't|wouldn't|can't)\b/;
  const undecided = /\?|\b(?:if|unless|or|later|maybe|might|could|future|next year|optional|options?|pre[ -]?wir\w*|wiring only|labor only|defer\w*|pending|provided that|wait|undecided)\b/;
  return differentJob.test(s) || retained.test(s) || self.test(s) || change.test(s) || undecided.test(s) || unconfirmedChoice(s);
}

// Keep literal counts like "only one" distinct from a different subject,
// such as "only one cable". A revised quantity or a partial supply makes
// the old price unsafe even when the owner doesn't repeat the noun.
const number = '(?:one|two|three|four|five|six|seven|eight|nine|ten|both|all|some|half|[0-9]+)';
const revised = new RegExp('^(?:(?:actually|on second thought)[ ,]+)?(?:only|just|actually,?|(?:i|we) meant(?: just| only)?|reduce (?:it|that|them) to) ' +
  number + '(?: of (?:those|these|them))?(?: please|, please| instead| for now| units?)?[ .!]*$', 'i');
const partial = new RegExp('(?:^| )(?:supply|provide|bring|buy|bought|own|have|ordered|purchase) ' +
  number + '(?: of (?:those|these|them))?(?: myself| ourselves| already)?[ .!]*$', 'i');

// Treat unnamed reversals as replies. "I will supply my own cable"
// names a different purchase and belongs to the item-specific check.
function bareChange(action:string) {
  return /^(?:just )?(?:joking|kidding)$/.test(action) ||
      /^use (?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)$/.test(action) ||
      /^(?:do not|don't|never) (?:order|add|include|buy|purchase|supply|provide)$/.test(action) ||
      /^not for (?:this|our|the) (?:job|project|property|house|home)$/.test(action) ||
      differentJob.exec(action)?.[0] === action ||
      /^(?:i|we)(?:'ll|'m|'re| (?:will|am|are|can))? (?:using|supplying|providing|buying|use|supply|provide|buy|bring) (?:my|our) own$/.test(action) ||
      /^(?:the |my )?(?:client|owner|customer|builder|electrician|contractor) (?:will |is )?(?:handling|handle|include|buy|provide|supply) (?:it|them|those|both)$/.test(action);
}

// Only a reply to the order can retract it without naming the item again.
// A different subject ("skip the television") leaves that order intact.
export function immediateVeto(sentence = '') {
  const s = spokenTurn(sentence).replace(/^\s*(?:[\w .'-]{1,30}:\s*)?/, '').replace(/[’‘]/g, "'").trim();
  if (/^(?:actually[, ]+)?(?:cancel|stop|wait|nevermind|never mind|hold off|no|scratch that|forget it|i changed my mind)[.! ]*$/i.test(s)) return true;
  const action = replyText(s.replace(/^but[, ]+/i,''));
  if (/^(?:only if|provided that|subject to|pending approval|unless)\b/.test(action) ||
      (/^(?:it|that|this|these|those|they|that (?:one|order|request)) (?:is|was|were|are|belongs?|goes?) /.test(action) &&
        differentJob.test(action))) return true;
  if (/^(?:for|at|in) (?:the )?[a-z-]+ instead[.!]*$/i.test(s) || withdrawnReply(action) || revised.test(s) || (partial.test(s) && orderVeto(s))) return true;
  const pronoun = /\b(?:them|they|it)\b|\b(?:those|these|both|either|neither|this|that)(?=$|[.!?,]| (?:is|are|were|was|will|would|aren't|isn't|myself|ourselves|ones?|already|instead|after all|any(?:more|way)|please|at|for|by|off|out|as|until|next|if|on|from|fit|in|now|later|too|also|of (?:them|those|these))\b)/i;
  if (/\b(?:make|change) (?:it|that)\b/i.test(s)) return true;
  // In “skip the speakers that were upstairs”, 'that' describes the
  // named item. Keep testing for an actual withdrawal elsewhere in the
  // reply. The caller still checks whether the item is the same one.
  const reply = s.replace(
    /\b((?:skip|remove|omit|drop|cancel|exclude) (?:the|our|my|a|an) (?:[a-z-]+ ){1,4})that (?=(?:is|was|are|were)\b)/gi,
    (phrase, subject: string) => /\b(?:orders?|purchases?|lines?|items?|ones?|packs?|pairs?|units?|sets?|quote|proposal|job|work|and|but|instead)\b/i.test(subject)
      ? phrase : subject + 'which ',
  );
  return (pronoun.test(reply) || /^(?:only if|unless|pending|maybe|provided|optional|next year)\b/i.test(s)) &&
    (orderVeto(s) || /\b(?:furnished by|supplied by|(?:is|are) (?:mine|ours)|forget|neither|reconsider|changed? my mind|don't need|(?:take care of|decided to) (?:buy|purchas|order)\w*)\b/i.test(s));
}

// Numbered lines may be a list of device counts. Treat bare identifiers
// as speakers only when the transcript returns to a previous voice.
export const turnPrefix = /^(?:speaker *(\d{1,2}) *:|\[speaker *(\d{1,2})\] *:?|\[([a-z]|\d{1,2})\](?=\s|$)|([a-z]):(?=\s|$))\s*/i;
export function turnId(s: string, conversation = true) {
  const m = turnPrefix.exec(s.trimStart());
  const id = m && (m[1] || m[2] || (conversation ? m[3] || m[4] : undefined));
  return id && (/^\d+$/.test(id) ? String(Number(id)) : id.toUpperCase());
}
export function dialogue(raw: string) {
  const labels = new Set<string>();
  let last = '';
  for (const line of raw.split(/\r?\n/)) {
    const id = turnId(line.replace(clockTag, ''));
    if (!id || id === last) continue;
    if (labels.has(id)) return true;
    labels.add(id);
    last = id;
  }
  return false;
}
const clockTag = /^\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?\s*/;

export function spokenTurn(line: string) {
  return line.trimStart().replace(clockTag, '').replace(turnPrefix, '');
}

function timedName(line:string) {
  const name = /^([A-Z][A-Za-z'.-]*(?: [A-Z][A-Za-z'.-]*){0,2})[ \t]+\d{1,2}:[0-5]\d(?::[0-5]\d)?$/.exec(line)?.[1];
  return name && !orderVeto(name) && !immediateVeto(name) ? name.toLowerCase() : undefined;
}

export function voiceAt(raw: string, index: number, sentence: string) {
  const start = raw.lastIndexOf('\n', index) + 1;
  const line = raw.slice(start, index + sentence.length).replace(clockTag, '');
  const anonymous = turnId(line);
  if (anonymous && !/[.!?]\s+[\w '-]{1,32}:/.test(line)) return 'speaker '+anonymous;
  const name = [...line.matchAll(/(?:^|[.!?]\s+)\s*(?:\[?[\d:.]+\]?\s+)?([\w '-]{1,32}):/g)].at(-1)?.[1].trim().toLowerCase();
  if (name || !start) return name;
  // Some recorders place the speaker and elapsed time above the speech.
  // Read only the immediately preceding header. Keep sentence IDs intact.
  const header = raw.slice(raw.lastIndexOf('\n', start - 2) + 1, start).trim();
  return timedName(header);
}

const nonBuyer = /\b(?:installer|consultant|designer|integrator|estimator|tech(?:nician)?|sales|salesperson|protech|builder|contractor|electrician)\b/;
export function sellerInstruction(raw: string, index: number, quote: string) {
  return nonBuyer.test(voiceAt(raw,index,quote) ?? '');
}

// A technician proposing equipment cannot also be its approving voice.
// Consult the original speaker labels, including numbered transcripts.
export function selfApproval(raw: string, offer: string, answer: string, requireSpeakers = false, purchase: 'offer' | 'answer' = 'answer') {
  const from = raw.indexOf(offer), to = raw.indexOf(answer);
  if (from < 0 || to <= from || raw.lastIndexOf(answer) !== to) return true;
  const first = voiceAt(raw, from, offer), last = voiceAt(raw, to, answer);
  if (requireSpeakers && (!first || !last)) return true;
  const buyer = purchase === 'answer' ? last : first;
  const seller = purchase === 'answer' ? first : last;
  if (purchase === 'offer' && /\b(?:client|owner|customer|homeowner|builder|contractor|electrician)\b/.test(seller ?? '')) return true;
  return !!buyer && (buyer === seller || nonBuyer.test(buyer));
}

// A missing or filtered sentence may contradict a proposed price. Only
// use the raw gap to disqualify it. Speaker markers are not statements.
export function adjacentTurns(raw: string, earlier: string, later: string) {
  const start = raw.indexOf(earlier), end = raw.indexOf(later, start + earlier.length);
  const gap = raw.slice(start + earlier.length, end);
  return start >= 0 && start === raw.lastIndexOf(earlier) && end >= 0 &&
    (!gap.replace(clockTag,'').trim().replace(turnPrefix,'') ||
      (/^\s*\n/.test(gap) && /\n[ \t]*$/.test(gap) && !!timedName(gap.trim())));
}

// Speaker headings stay numbered for source citations. For a short
// cancellation only, check the next spoken sentence across one header.
export function adjacentReply(raw: string, speech: string[], order: string) {
  const i = speech.indexOf(order);
  if (i < 0) return;
  const reply = speech[timedName(speech[i+1] ?? '') ? i+2 : i+1];
  return reply && adjacentTurns(raw, order, reply) ? reply : undefined;
}

// Late changes may be separated from an order by a walkthrough. Avoid
// unrelated purchases and generic "we already have" history elsewhere.
export function canceledLater(speech: string, subject: string, room: string) {
  if (!subject || !/^[a-z]{2,}$/i.test(subject)) return false;
  const target = new RegExp('\\b' + subject.replace(/s$/, '') + 's?\\b', 'i');
  return speech.split(/\r?\n|(?<=[.!?])\s+/).some(line => {
    if (!target.test(line) ||
        /\?|\b(?:do not|don't|never) (?:skip|remove|drop|omit|cancel|exclude|scratch|forget)\b/i.test(line)) return false;
    if (/\b(?:the|a) (?:other|second|additional|extra|spare|older|previous)\b/i.test(line)) return false;
    const global = /\b(?:all|both|every|entire|anywhere|throughout)\b/i.test(line);
    const here = room && (' ' + line.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ').includes(
      ' ' + room.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ');
    const cancel = /\b(?:cancel\w*|scratch|remove|skip|omit|leave out|forget|declin\w*|no (?:new |more )?|don't (?:want|need)|do not (?:want|need))\b/i.test(line);
    return cancel && (global || here || !/\b(?:in|for|by|at|on|to|outside|inside)\b/i.test(line));
  });
}
