import type { Requirement } from './design';
import { orderReply, spokenMeasures } from './installation-ownership';
import { adjacentTurns, immediateVeto, orderVeto, selfApproval, spokenTurn } from './order-veto';

const statement = (s:string) => spokenMeasures(spokenTurn(s).replace(/^[\w '-]{1,32}:\s*/, '')).replace(/[.!]+$/, '').trim();
const offeredConnection = [
  /\b(?:[1-9]\d?[ -]port [\w -]*switch|network switch|ethernet switch)\b/,
  /\b(?:poe|power over ethernet)\b[^,.!?]*\binjector\b/,
  /\b(?:access point|(?:indoor|outdoor) [\w -]*wi[ -]?fi|[a-z]*\d+ [\w -]*wi[ -]?fi|w?ap)\b/,
];

// A buyer can approve the proposed connection as a group. Require distinct
// singular devices on the same turn and an exact total if the buyer gives one.
function connectionGroup(speech:string[], raw:string, start:number, finish:number, reply:string) {
  const count = /^(?:add|order|install|use|supply|include|take care of) (?:(?:the|that|this) (?:whole |entire )?(?:run|job|connection|setup|installation)(?: for (?:us|me))? with )?(?:those|these|all) (\d+) (?:pieces|devices|items|parts)$/.exec(reply);
  if (!count && !/^(?:add|order|install|use|supply|include) (?:both|those|these)(?: of them)?$/.test(reply)) return false;
  let from = start;
  while (from > 0 && finish-from < 8 && adjacentTurns(raw,speech[from-1],speech[from]) &&
    !raw.slice(raw.indexOf(speech[from-1]),raw.indexOf(speech[from])).includes('\n')) from--;
  const components = new Set<number>();
  for (let i=from;i<finish;i++) {
    const s = statement(speech[i]);
    const kind = offeredConnection.findIndex(p=>p.test(s));
    if (kind<0) {
      if (i>=start && /\b(?:supply|add|order|install|include|instead|maybe|unless|if|cancel|skip|optional)\b|\?/.test(s)) return false;
      continue;
    }
    if (components.has(kind) || offeredConnection.filter(p=>p.test(s)).length!==1 ||
        /\b(?:if|maybe|or|unless|own|already|existing|instead|optional|skip|leave out|cancel|reuse|used to|spare|my|your|our)\b|\?/.test(s) ||
        !/\b(?:add|put|move|install|give you|supply|provide|use|then) (?:[^,.?]* )?(?:an?|1|single|the) /.test(s) ||
        /\b(?:[2-9]|\d\d) (?:indoor|outdoor|switches|injectors|access points?)\b/.test(s)) return false;
    components.add(kind);
  }
  return components.size>=2 && offeredConnection.some(p=>p.test(statement(speech[start]))) &&
    (!count || Number(count[1])===components.size) && (!/\bboth\b/.test(reply) || components.size===2);
}

// Use the same product vocabulary to reject competing offers. A short
// "the switch" cannot choose between two switches, but an injector or
// a radio offered alongside it is a separate decision.
function mentions(subject:RegExp, s:string) {
  // Connection endpoints are not additional offers for those devices.
  const main=s.replace(/ between (?:that|the|this) [\w-]+(?: [\w-]+){0,2} and (?:the |this |that )?[\w-]+(?: [\w-]+){0,2}$/, '')
    .replace(/ (?:for|behind|connected to) (?:that|the|this) [\w-]+(?: [\w-]+){0,2}$/, '');
  const words=main.match(/[\w-]+/g) ?? [];
  return words.some((_,at) => {
    let name='';
    for (const word of words.slice(at,at+3)) {
      name=name ? name+' '+word : word;
      const singular=name.replace(/(ch|sh|x)es$|s$/,'$1');
      if (subject.test('the '+name) || subject.test('that '+name) ||
          subject.test('the '+singular) || subject.test('that '+singular)) return true;
    }
    return false;
  });
}

// A later decision does not have to repeat the part number. Hold an
// altered scope or count for review instead of billing the original.
function changesOrder(s:string, subject:RegExp) {
  if (immediateVeto(s) || orderReply(s)!==undefined ||
      /\b(?:changed (?:my|our) mind|instead$|(?:price|quote|list) (?:it|that|this|those|them) separately$|(?:labou?r|installation|install) only$|only (?:for )?(?:labou?r|installation|install)$)/.test(s)) return true;
  // A bare second instruction revises this line. Require a full reply
  // so a number attached to an independent item never changes the order.
  if (/^(?:(?:actually|please|instead|wait)[, ]+)*(?:order|supply|buy|add|include|provide|give (?:us|me)) (?:\d+|another|(?:a second|another|an extra|the other) 1|\d+ (?:units?|of (?:them|these|those)))(?:(?: in| right| over)? (?:here|there))?(?:,? please)?$/.test(s)) return true;
  if (/\b(?:cancel|drop|scratch|swap|change|replace|remove|skip|hold|hold off on) (?:that|this|it|them|those|the 1)(?:[, ]+(?:and|then|please|for now|for the)\b|$)/.test(s) ||
      /\b(?:(?:paid for|bought|purchased|own) (?:everything|1)|(?:suppl\w+|provid\w+|furnish\w+) everything)(?: already| myself| ourselves)?$/.test(s)) return true;
  const refers = /\b(?:that|this|those|these) (?:items?|units?|orders?|lines?)\b|\ball (?:the )?(?:equipment|gear)\b/.test(s);
  return (refers || mentions(subject,s)) && (orderVeto(s) ||
    /\b(?:order|add|provid\w+|suppl\w+|furnish\w*|handl\w+|buy|install|use|have|own|change|revise|update|make|different|another|separately|\d+)\b/.test(s));
}

// The model must cite both the proposal and its uptake. A change in voice
// only identifies a reply. The words in that reply must place an order.
export function acceptedOffer(row: Pick<Requirement,'cites'|'room'>, speech:string[], raw:string, quote:string, subject:RegExp, allowConnectionGroup=false) {
  const at = speech.indexOf(quote);
  if (at<0 || !row.cites.includes(at+1) || at!==speech.lastIndexOf(quote)) return;
  for (let i=at+1; i<speech.length && i<=at+6; i++) {
    const reply = speech[i];
    if (!adjacentTurns(raw,speech[i-1],reply)) return;
    const s = statement(reply);
    if (selfApproval(raw,quote,reply,true)) {
      // Lack of port power describes a connection requirement, not
      // a refusal to buy the device at the end of the connection.
      const scope = allowConnectionGroup
        ? s.replace(/\b(?:(?:feed|give|supply) (?:it|them) (?:enough )?(?:power|poe)|power (?:it|them))\b/g,'provide poe')
          .replace(/\b(?:that|it|this) (?:isn't|is not) (?:poe |power over ethernet |power(?:ed)? for )/g,'no port power for ')
        : s;
      if (mentions(subject,s) || immediateVeto(scope) || /\b(?:if|unless|maybe|cancel|skip|instead|optional|exclude|wait|hold off|not sure)\b|\?/.test(s)) return;
      continue;
    }
    if (/^(?:yes|great|right|agreed|that works|sounds good|okay|ok|fine)$/.test(s)) continue;
    if (!row.cites.includes(i+1) || orderVeto(s) ||
        /\b(?:when|would|could|might|extra|another|except|but|instead|later|alternative|separately|myself|ourselves|labou?r only)\b/.test(s)) return;
    const order = s.replace(/^(?:(?:yes|great|sure|okay|ok|perfect|go ahead(?: and)?|please|let's)[, ]+)+/,'');
    if (!/^(?:add|order|install|use|supply|get|put|provide|include|take care of) /.test(order)) return;
    // "A cable for the switch" does not authorize buying the switch.
    const verb = /^(?:add|order|install|use|supply|get|put|provide|include) /;
    const objects = order.replace(/,? then$/,'').split(/,? and /);
    const ordered = objects.some((part,index) =>
      (!index || verb.test(part) || !/\b(?:between|for|to|with|of|from|by|near)\b/.test(objects[index-1])) &&
      subject.test(part.replace(verb,'')));
    if (!ordered && !(allowConnectionGroup && connectionGroup(speech,raw,at,i,order))) return;
    const end = raw.indexOf(reply)+reply.length;
    const tail = raw.slice(end).trim().split(/\r?\n|(?<=[.!?])\s+/);
    const next = statement(tail[0] ?? '').replace(/,? actually$/,'').replace(/\bthat 1$/,'that one');
    const additional = /^(?:do (?:we|i) need|what about) (?:the |an? )?(?:second|additional|extra|another) [\w ',-]+\?$/.test(next);
    if ((!additional && changesOrder(next,subject)) || (additional && orderVeto(next.slice(0,-1))) ||
        tail.some(change=>{
          const s = statement(change);
          const withdrawal = orderVeto(s) || /\b(?:on hold|myself|ourselves|(?:i|we) want to (?:provide|supply|buy|order))\b/.test(s);
          return withdrawal && subject.test(s.replace(/^.*?\b(?=the |that )/,'')
            .replace(/,? (?:out|off|please|myself|ourselves|actually|on hold|after all)$/,''));
        })) return;
    return reply;
  }
}
