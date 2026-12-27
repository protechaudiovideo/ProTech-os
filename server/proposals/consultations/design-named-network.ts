import { NETWORK_HARDWARE, hardwareFor } from '@shared/network-planner';
import { UPS_PROFILES } from '@shared/network-power';
import { spokenMeasures } from './installation-ownership';
import { adjacentTurns, canceledLater, immediateVeto, orderVeto, selfApproval } from './order-veto';
import { verifiedLocation } from './room-evidence';
import type { Requirement } from './design';

const words = (s:string) => spokenMeasures(s).replace(/^(?:[\w '-]{1,30}:\s*)?/, '').replace(/[- ]+/g, ' ').trim();
const models = NETWORK_HARDWARE.filter(h => h.brand === 'UniFi' && h.source.includes('/unifi/wifi/'))
  .flatMap(h => [h.sku,...(h.aliases ?? [])].map(code => ({ sku:h.sku, name:words(code) })))
  .sort((a,b) => b.name.length - a.name.length);
const modelNames = '\\b(?:' + models.map(m=>m.name.replace(/\+/g,'\\+')).join('|') + ')';
const modelMention = new RegExp(modelNames + '(?=$|[ ,.?!])');
const uncertain = /\b(?:would|may|probably|possibly|can|proposed|consider|plan to|should|might|own|quote separately|declined|supplied|provided|example)\b/i;

// "Here" belongs to the last named stop on the walk. Don't borrow the
// location of another order or cross a change of room.
export function networkRoom(row: Requirement, rows: Requirement[], speech: string[], quote: string) {
  const rooms = [...new Set(rows.map(r => r.room))];
  for (let i = speech.indexOf(quote); i >= 0; i--) {
    const s = speech[i];
    const names = rooms.filter(room => verifiedLocation(room, s));
    if (names.length) return names.length === 1 && names[0] === row.room &&
      !/\b(?:not|avoid|skip|previous|old job|another site)\b/i.test(s);
    if (/\b(?:(?:we're|we are|now|this is) in (?:the |a )|(?:move|walk|go|head|come|back) (?:over |back )?(?:to|into|outside|upstairs|downstairs)\b)/i.test(s)) return false;
  }
  return false;
}

// A decision must come from the other party on the very next turn.
// Only use the original recording to reject gaps or a later withdrawal.
const voice = /^[\w .'-]{1,32}:/;
const seller = /^(?:installer|integrator|pro ?tech|tech(?:nician)?|estimator):/i;
const buyer = /^(?:client|customer|owner|homeowner|manager):/i;
export function networkReply(row: Requirement, speech: string[], raw: string, quote: string, buyerFirst = false) {
  const i = speech.indexOf(quote);
  const turn = speech.slice(0, i + 1).findLastIndex(s => voice.test(s));
  const j = speech.findIndex((s, n) => n > i && voice.test(s));
  const reply = speech[j];
  const [from, to] = buyerFirst ? [buyer, seller] : [seller, buyer];
  if (!from.test(speech[turn]) || !to.test(reply) || !row.cites.includes(j + 1) ||
      !row.cites.includes(i + 1) || raw.indexOf(reply) !== raw.lastIndexOf(reply)) return;
  for (let n = turn; n < j; n++)
    if (!adjacentTurns(raw, speech[n], speech[n+1])) return;
  const tail = raw.slice(raw.indexOf(reply) + reply.length).trim();
  if (immediateVeto(tail.split(/\r?\n|(?<=[.!?])\s+/, 1)[0])) return;
  return { reply:words(reply), between:speech.slice(i + 1, j), tail, index:j };
}

// An acknowledgement may precede the actual order in the same reply.
// Require the buyer's instruction itself to be cited and contiguous.
export function buyerSelection(row: Requirement, speech: string[], raw: string, quote: string, rows = [row]) {
  const at = speech.indexOf(quote);
  if (at < 0 || !row.cites.includes(at + 1) || at !== speech.lastIndexOf(quote)) return;
  for (let j = at + 1; j < speech.length && j <= at + 6; j++) {
    const source = speech[j];
    if (!adjacentTurns(raw,speech[j-1],source) || raw.indexOf(source) !== raw.lastIndexOf(source)) return;
    if (selfApproval(raw,quote,source,true)) {
      if (voice.test(source)) return;
      continue;
    }
    if (!row.cites.includes(j + 1)) return;
    const reply = words(source).replace(/[.!]+$/, '');
    if (/^(?:yes|okay|ok|great|i like it|that works|that's right|sounds good)$/.test(reply)) continue;
    const tail = raw.slice(raw.indexOf(source) + source.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
    const nextRoom = rows.some(r => r.room !== row.room && verifiedLocation(r.room,tail[0])) &&
      !verifiedLocation(row.room,tail[0]) && !immediateVeto(tail[0].replace(/\bexisting\b/i,''));
    if (orderVeto(reply) || (!nextRoom && immediateVeto(tail[0]))) return;
    return { reply, source, between: speech.slice(at+1,j), tail };
  }
}

// Compare the entire exchange so a filtered price condition or refusal
// cannot be hidden by otherwise valid citations at either end.
export function recordedExchange(speech: string[], raw: string, start: string, end: string, limit: number) {
  const first = speech.indexOf(start), last = speech.indexOf(end);
  if (first < 0 || last <= first || last-first > limit || raw.indexOf(start) !== raw.lastIndexOf(start) ||
      raw.indexOf(end) !== raw.lastIndexOf(end)) return;
  const span = speech.slice(first,last+1);
  if (raw.slice(raw.indexOf(start),raw.indexOf(end)+end.length).replace(/\s+/g,' ') === span.join(' '))
    return span.slice(1,-1);
}

// A complete, independently counted purchase can follow a tentative
// proposal. Resolve every noun phrase against the hardware list, never
// match a product by a prefix or a number taken from its companion.
export function rackPurchase(row: Requirement, quote: string) {
  if (!quote || row.quantity !== 1 || orderVeto(quote) || !verifiedLocation(row.room,quote)) return;
  const full = /^(?:please |let's )?(?:order|buy|include|supply|provide|add|install|use) (.+) (?:in|for|at) (?:the )?([\w ]+)[.!]?$/.exec(words(quote));
  if (!full || full[2] !== words(row.room)) return;
  const items = full[1].split(/,? and /);
  if (items.length > 2) return;
  const parts = items.map(item => {
    const label = /^(?:1|an?) (?:new )?(.+)$/.exec(item)?.[1].replace(/\bspecial edition\b/, 'se');
    if (!label) return;
    const [part, other] = NETWORK_HARDWARE.filter(h => {
      if (h.kind !== 'gateway' && h.kind !== 'switch') return false;
      const name = words(h.name);
      const type = h.kind === 'switch' ? 'switch ' : '';
      return [h.sku,...(h.aliases ?? [])].some(code => words(code) === label) ||
        label === words(h.brand) + ' ' + type + name || label === type + name;
    });
    return !other ? part : undefined;
  });
  if (parts.some(p => !p) || new Set(parts.map(p=>p?.kind)).size !== parts.length) return;
  const part = parts.find(p => p?.kind === (row.role === 'router' ? 'gateway' : 'switch'));
  if (part && (!row.model || hardwareFor(row.model) === part)) return part;
}

// "Not the other model" qualifies the selection only when it names a
// different, known radio in the same series. Keep every other negation.
function radioSelection(line: string) {
  const contrast = /, not (?:the )?([a-z0-9+ ]+)[.!]?$/.exec(line);
  if (!contrast) return line;
  const first = line.slice(0, contrast.index);
  const name = modelMention.exec(first)?.[0];
  const selected = models.find(m => m.name === name);
  if (!selected) return line;
  const series = selected.name.split(' ')[0] + ' ';
  return models.some(m => m.sku !== selected.sku && m.name.startsWith(series) &&
    (m.name === contrast[1] || m.name === series + contrast[1])) ? first : line;
}

// A surveyed position can be specified before or after the device.
// A short order by mounting style must match the model itself as well
// as its indoor/outdoor rating. A location alone is never consent.
function radioProposal(row: Requirement, rows: Requirement[], speech: string[], raw: string, quote: string) {
  const text = words(quote);
  const name = modelMention.exec(text)?.[0];
  const part = models.find(m => m.name === name);
  if (!part || !name || !networkRoom(row,rows,speech,quote) || !verifiedLocation(row.room,quote) ||
      (row.model && hardwareFor(row.model) && hardwareFor(row.model) !== hardwareFor(part.sku)) ||
      /\boutdoor\b/.test(name) !== (row.role === 'outdoorAP') || orderVeto(text) ||
      /\b(?:spare|bracket|adapter|instead|example|second|another|each|old|replace|move|only)\b/.test(text)) return;
  const [before,after,...again] = text.split(name);
  if (again.length) return;
  const count = /(?:^| )(\d+|an?) (?:ubiquiti |uni fi |unifi )?$/.exec(before);
  if (!count || (/^an?$/.test(count[1]) ? 1 : Number(count[1])) !== row.quantity) return;
  const lead = before.slice(0,count.index).trim();
  const site = words(row.room);
  const place = after.replace(/[.!]+$/, '').trim().replace(/^(?:here |there )?in (?:the )?/, '');
  const coverage = /^(?:i|we)(?:'d| would| can) (?:cover|serve|reach) (.+) with$/.exec(lead);
  if (coverage) {
    if (place || !(coverage[1] === site || (' '+coverage[1]).endsWith(' the ' + site))) return;
  } else {
    if (lead && !/^(?:i|we)(?:'d| would| can) (?:install|add|use|place|suggest|put)$/.test(lead)) return;
    if (place.replace(/ would (?:face|point|cover|serve|reach|fit) [\w ]+$/, '') !== site) return;
  }
  const answer = buyerSelection(row,speech,raw,quote,rows);
  if (!answer || answer.between.some(s => {
    const line = words(s);
    // A description of the sightline can explain placement. Never
    // carry a change, option, competing unit or supply past the offer.
    const description = (/^it (?:faces|points|looks|aims) /.test(line) &&
      !/\b(?:suppl\w+|install\w*|provid\w+|add\w*|includ\w+|order\w*|purchas\w*|buy\w*|us\w*d)\b/.test(line) &&
      !orderVeto(line.replace(/ won't be /,' will be '))) ||
      (/^is (?:this|that) the (?:spot|position|location)\b/.test(line) && !orderVeto(line.replace(/\?$/,'')));
    return modelMention.test(line) || /\b(?:radio|aps?|access points?|units?|switch|camera|instead|unless|maybe)\b/.test(line) ||
      (!description && orderVeto(line));
  })) return;
  const choice = /^(?:please |let's )?(?:add|order|install|include|use|do|go with) (?:the|that) (wall|outdoor|indoor|ceiling) (?:unit|1|ap|access point|radio)(?: (?:in|at|on|for) (?:the )?(.+))?$/.exec(answer.reply);
  if (!choice || !name.split(' ').includes(choice[1]) || (choice[2] && choice[2] !== site)) return;
  if (answer.tail.some(s => (modelMention.test(words(s)) || /\b(?:wall|outdoor|indoor|ceiling) (?:unit|one)\b/i.test(s)) &&
      (orderVeto(s) || /\b(?:cancel|change|instead|different|another|supplied)\b/i.test(s))) ||
      ['point','ap','radio'].some(noun=>canceledLater(answer.tail.join('\n'), noun, row.room))) return;
  return {quote,sku:part.sku};
}

const plural = new RegExp('(' + modelNames + ')s?(?=$|[ ,.?!])', 'g');
// Counted orders can pluralize a product name. Keep other references
// available to the ordinary room and continuation checks.
function radioWords(s:string) {
  const text=words(s);
  return /^(?:please )?(?:we need|we want|install|put|supply|use|add|order|include|get|mount|buy) (?:the )?\d+ /.test(text)
    ? text.replace(plural,'$1') : text;
}

function stillOrdered(raw:string, end:string, row:Requirement,sku:string) {
  const at = raw.indexOf(end);
  if (at < 0 || at !== raw.lastIndexOf(end)) return false;
  const tail = raw.slice(at+end.length);
  const later = tail.trim().split(/\r?\n|(?<=[.!?])\s+/);
  if (immediateVeto(later[0]) || ['point','ap','radio'].some(noun=>canceledLater(tail, noun, row.room)) ||
      later.some(s => {
        const text = radioSelection(words(s));
        const name = modelMention.exec(text)?.[0];
        if (!orderVeto(text)) return false;
        if (!name && !/\b(?:access points?|aps?|radios?)\b/.test(text)) {
          const pluralName = modelMention.exec(text.replace(plural,'$1'))?.[0];
          if (!pluralName || !models.some(m=>m.name===pluralName && m.sku===sku)) return false;
        }
        // A line terminating at an AP belongs to a different order.
        if (!name && !/\b(?:access points?|aps?|radios?)\b.+\b(?:access points?|aps?|radios?)\b/.test(text) &&
            /\b(?:line|jack|drop|cable|outlet|mbps|gbps|gigabit|ethernet|poe)(?: marked| labeled| ready)? (?:to|for) (?:an? |the |those |each )?(?:access points?|aps?|radios?)[.!?]?$/.test(text) &&
            !/\b(?:no|not|cancel|only|skip|instead|don.t|unless|without|rather|remove|except|limit|replace|if)\b/.test(text)) return false;
        const location = /\b(?:in|at) the ([a-z ]+)[.!]?$/.exec(text)?.[1];
        return !location || verifiedLocation(row.room, location) || /\b(?:all|both|every|instead)\b/.test(text);
      })) return false;
  return true;
}

// A cited order and the named device may be in different sentences.
// Use a complete profile and a confirmed room. The count and approval
// must refer to that radio, never to an accompanying accessory.
function radioExchange(row:Requirement, rows:Requirement[], speech:string[], raw:string, matches:string[]) {
  const quote = matches.at(-1)!;
  const line = radioWords(quote);
  const name = modelMention.exec(line)?.[0];
  const model = models.find(m=>m.name===name);
  if (!row.quantity || !name || !model || /outdoor/.test(name) !== (row.role==='outdoorAP') ||
      row.model && hardwareFor(row.model) && hardwareFor(row.model) !== hardwareFor(model.sku) ||
      matches.some(s => [...radioWords(s).matchAll(new RegExp(modelMention,'g'))].some(m=>m[0]!==name)) ||
      !networkRoom(row, rows, speech, quote) || speech.indexOf(quote)!==speech.lastIndexOf(quote)) return;
  const [before,after,repeat] = line.split(name);
  if (repeat !== undefined) return;
  const choice = (end:string) => stillOrdered(raw,end,row,model.sku) ? {quote,sku:model.sku} : undefined;
  const site = words(row.room);
  if (matches.length===1 && row.quantity===1 && !orderVeto(line) && !uncertain.test(line.replace('its own ',''))) {
    const proposal = /^(?:let's |(?:i|we)(?:'d| would| can) )?give (?:the )?(.+?) (?:its own|an?|1) (?:unifi |ubiquiti )?$/.exec(before);
    if (proposal?.[1]===site && /^(?: (?:under|on|above|by) (?:the|this|that) [a-z]+)?[.!]?$/.test(after)) {
      const answer = buyerSelection(row,speech,raw,quote,rows);
      if (answer && /^(?:please )?(?:include|add|order|use|install) (?:it|that|that 1)$/.test(answer.reply) &&
          answer.between.every(s=>!orderVeto(s) && !modelMention.test(radioWords(s)) &&
            /\b(?:cover(?:age|s)?|reach(?:es)?|signal|survey|range|walk|tests?|testing|verify|measure|check)\b/.test(words(s)) &&
            !/\b(?:other|another|also|add|buy|include|supply|install|[2-9])\b/.test(words(s)))) return choice(answer.source);
    }
    const index=speech.indexOf(quote), next=speech[index+1];
    if (/^(?:an?|1) (?:unifi |ubiquiti )?$/.test(before) &&
        /^(?: from (?:unifi|ubiquiti))? is (?:enough|plenty|sufficient|fine|right)(?: in)?(?: here| there)?[.!]?$/.test(after) &&
        next && row.cites.includes(index+2) && adjacentTurns(raw,quote,next) && !orderVeto(next)) {
      const order=/^(?:please |go ahead and )?(?:add|install|put|order|buy|supply|include) (?:1|it|that|that 1) (?:in|above|by|at|on|for) (?:the )?(.+?)(?: for (?:me|us)| please)?[.!]?$/.exec(words(next));
      if (order?.[1]===site) return choice(next);
    }
  }
  // A final counted instruction can refer back to individually named
  // placements. The previous count must agree with the new order.
  const order=/^(?:please )?(?:put|install|add|include|buy|order) (?:the )?(\d+) new (?:unifi |ubiquiti )?$/.exec(before);
  if (matches.length!==2 || Number(order?.[1])!==row.quantity ||
      !/^(?: and (?:the )?\d+ [a-z ]+)?(?: in| up)?(?:, and (?:would|could|can) you .+\?)?[.!]?$/.test(after) ||
      orderVeto(line.replace(/\?$/,'')) || modelMention.test(after) ||
      /\b(?:for|by|from|at|instead|except|only|brackets?|mounts?|cables?|injectors?|covers?|return|adjust|change|different|price)\b/.test(after)) return;
  const placement=radioWords(matches[0]);
  if (orderVeto(placement) || !networkRoom(row,rows,speech,matches[0]) ||
      placement.split(name).length-1!==row.quantity) return;
  return choice(quote);
}

// Keep an older, separately identified unit on the inventory side.
// The new order needs its own confirmed model, count and destination.
type RadioRow = Requirement & {quote:string};
export function priorRadioInventory(held:RadioRow, rows:RadioRow[], room:string|undefined, speech:string[], catalog:{sku:string;name:string}[]) {
  if (!room || held.room!==room || !['ap','outdoorAP'].includes(held.role) ||
      !['existing','exclude','unknown'].includes(held.state) || !held.anchor ||
      !held.quote.toLowerCase().includes(held.anchor.toLowerCase()) || !verifiedLocation(room,held.quote)) return false;
  const [order,other] = rows.filter(s=>s.role===held.role && s.state==='include' && s.room===room);
  if (!order || other || !hardwareFor(order.model) || !/\bnew\b/i.test(order.quote) ||
      !held.cites.every(n=>n<speech.indexOf(order.quote)+1 || speech[n-1]===order.quote)) return false;
  const owned = /^(?:\d+ (?:of )?)?(?:my|our|your|existing|old) (.+?)(?: units?| access points?| aps?)?$/.exec(words(held.anchor))?.[1];
  if (!owned) return false;
  const previous = catalog.filter(p=>hardwareFor(p.sku)?.source.includes('/unifi/wifi/') && words(p.name)===owned);
  return previous.length===1 && hardwareFor(previous[0].sku)!==hardwareFor(order.model) &&
    !held.cites.some(n=>speech[n-1]!==order.quote && /\b(?:new|all access points|cancel|skip|remove|only|instead|replace|supply|provide|purchase)\b/i.test(speech[n-1]));
}

// Resolve a catalog designation even when the buyer never says "access
// point". Read the longest designation first. A bracket, room number or
// camera count in the same sentence cannot supply the order quantity.
export function namedRadioOrder(row:Requirement, speech:string[], raw:string, generic = false, rows = [row]) {
  const refs = row.cites.map(n=>speech[n-1]);
  const matches = refs.filter(s=>modelMention.test(radioWords(s)));
  if (!matches.length) return;
  const exchange = radioExchange(row,rows,speech,raw,matches);
  if (exchange) return exchange;
  const quote = matches[0];
  if (matches.length === 1 && row.quantity === 1) {
    const accepted = radioProposal(row,rows,speech,raw,quote);
    if (accepted) return accepted;
  }
  const offer = /^(?:i|we)(?:'d| would| could| can) /;
  const proposed = offer.test(words(quote));
  if (proposed) {
    const response = networkReply(row, speech, raw, quote);
    if (!response || !networkRoom(row, rows, speech, quote) ||
        !/^(?:(?:yeah|yes|okay|ok)[, ]+)?(?:please )?(?:add|include|install|order|do|use|supply|go with) (?:the|this|that) (?:radio|ap|access point)[.!]*$/.test(response.reply) ||
        response.between.some(s => immediateVeto(s) || modelMention.test(words(s)) || /\b(?:radio|aps?|access points?)\b/i.test(s))) return null;
  }
  const line = radioSelection(radioWords(quote).replace(offer, ''));
  const text = line.split(/\s+(?:and|but)\s+/).find(s=>modelMention.test(s)) ?? '';
  const pos = text.search(modelMention);
  const before = text.slice(0,pos).trim();
  const select = /^(?:please )?(?:use|install|add|supply|order|include|provide) (?:(?:it|that|this) for )?the(?: (?:standard|regular|new|unifi))*$/.test(before);
  const command = /^(?:please )?(?:(we need|we want|install|put|supply|use|add|order|include|get|mount) )?(\d+|an?) (?:new )?(?:ceiling |outdoor |indoor )?(?:ubiquiti )?(?:unifi )?$/.exec(before+' ');
  // Leave compound placements to the existing room-aware flow. A clause
  // split off from its destination cannot verify that room independently.
  if (generic && !proposed && (text !== line || (!select && !command?.[1]))) return;
  if (matches.length !== 1 || !row.quantity || orderVeto(line) || uncertain.test(line) ||
      (!proposed && !refs.some(s=>verifiedLocation(row.room,s)))) return null;
  if ((line.match(new RegExp(modelMention,'g')) ?? []).length !== 1 ||
      /\b(?:old|mine|ours|existing|counted|listed|left over|discussed|example|moves?|repairs?|replace|reinstall|relocat\w*|work on|are there|service)\b/.test(line)) return null;
  const name = modelMention.exec(text)?.[0];
  const model = models.find(m=>m.name === name);
  if (row.model && model && hardwareFor(row.model) && hardwareFor(row.model) !== hardwareFor(model.sku)) return null;
  if (!model || /outdoor/.test(model.name) !== (row.role==='outdoorAP') ||
      (row.role==='ap' && /\boutdoor\b/.test(line)) || (row.role==='outdoorAP' && /\bindoor\b/.test(line))) return null;
  const index = speech.indexOf(quote);
  const next = speech[index+1];
  const after = text.slice(pos+model.name.length).replace(/[.!]+$/, '').trim();
  const place = after.replace(/^(?:access points?|aps?)\b/, '').trim();
  // A named order may give the count and place in the very next sentence.
  // Neither an accessory nor an intervening turn can lend its quantity.
  const placement = select && !place && next && /^(\d+)(?: of (?:those|these|them))? ((?:in|at|on|for) .+?)[.!]?$/.exec(words(next));
  if (placement && (!refs.includes(next) || !adjacentTurns(raw, quote, next) || orderVeto(next) ||
      !verifiedLocation(row.room, next) || /\b(?:and|but)\b/.test(line))) return null;
  if (!command && !placement && !(select && place)) return null;
  const count = Number(placement ? placement[1] : command?.[2]) || 1;
  const site = placement ? placement[2] : place;
  const each = /^(?:at|on|in|for) each (?:1|spot|drop|position|location|site|outlet)$/.test(site);
  const here = /^(?:in |at )?here$/.test(site) ||
    (proposed && /^(?:right )?on this (?:wall|ceiling|post|beam)(?:, facing [\w ]+)?$/.test(site));
  const explicit = /^(?:in|at|on|for) (?:the )?(.+)$/.exec(site);
  if (select && !placement && (here || each || !verifiedLocation(row.room, site))) return null;
  if (site && !each && !here && explicit?.[1] !== words(row.room)) return null;
  const prior = speech[index-1];
  if (command && !command[1] && (!here || !prior || !refs.includes(prior) ||
      !verifiedLocation(row.room,prior) || !adjacentTurns(raw,prior,quote) ||
      !/^(?:this is|we.re (?:here )?in|here.s|in) /.test(words(prior)))) return null;
  if (each) {
    if (count !== 1 || !prior || !refs.includes(prior) || orderVeto(prior) ||
        !adjacentTurns(raw,prior,quote) ||
        !new RegExp('^'+row.quantity+'(?:[,!.]| (?:spots?|locations?|positions?|drops?)\\b|$)').test(words(prior))) return null;
  } else if (count !== row.quantity) return null;
  const end = placement ? next : quote;
  if (!stillOrdered(raw,end,row,model.sku)) return null;
  return {quote,sku:model.sku};
}

const backup = /\b(?:ups|battery backups?)\b/i;
const brand = /\b(?:uni[ -]?fi|ubiquiti)\b/i;
const conflicting = /\b(?:watt[ -]?box|apc|cyberpower|tripp[ -]?lite|tower|desktop|surge|strip|replacement|packs?|batteries|mounting|kits?|rails?|cables?|cards?|expanders?)\b/i;
export const rackBackup = 'UPS 2U';

// The manufacturer, rack size and electrical rating may be in adjacent
// sentences. Bind them to the same offered and ordered backup before
// using the catalog profile. Do not infer battery runtime from its VA.
function selectedBackup(row: Requirement, rows: Requirement[], speech: string[], raw: string, offer: string, order: string) {
  if (row.model && hardwareFor(row.model) !== hardwareFor(rackBackup)) return;
  const answer = buyerSelection(row,speech,raw,offer);
  if (!answer || answer.source !== order || !networkRoom(row,rows,speech,offer) || !verifiedLocation(row.room,order)) return;
  const label = (s: string) => words(s).replace(/\bbattery backups?\b/g,'ups').replace(/\b(?:ubiquiti|uni fi)\b/g,'unifi');
  const name = label(offer).replace(/[.!]+$/, '').replace(/^(?:there's |there is |i'd (?:use|install|add) )?(?:the |an? |1 )?/, '');
  if (!/^unifi rack(?:mount)? ups$/.test(name)) return;
  const request = /^((?:please )?(?:add|supply|include|order|install|use) )?1 (?:of (?:these|those|the) )?(.+?) (goes )?(?:in|at|for) (?:the )?(.+?)(?: too)?$/.exec(label(answer.reply));
  if (!request || !(request[1] || request[3]) || request[2] !== name || request[4] !== words(row.room)) return;
  const profile = hardwareFor(rackBackup);
  const rating = profile && UPS_PROFILES[profile.sku as keyof typeof UPS_PROFILES];
  const [detail, other] = answer.between.filter(s=>/\b(?:\d+(?:\.\d+)? ?k?va|\d+u)\b/i.test(s));
  const spec = detail && /^(?:the )?(\d+)(?: ?u| (?:rack )?(?:unit|space)) (?:1 |unit |model )?(?:rated (?:at )?)?(\d+(?:\.\d+)?) ?(k?va)[.!]?$/.exec(words(detail));
  if (!rating || !spec || other || !row.cites.includes(speech.indexOf(detail)+1) || !words(rating.name).split(' ').includes(spec[1]+'u') ||
      Number(spec[2]) * (spec[3] === 'kva' ? 1000 : 1) !== rating.va ||
      answer.between.some(s => orderVeto(s) || conflicting.test(s) || backup.test(s)) ||
      answer.tail.some(s => /\b(?:ups|battery backup|rack (?:model|unit))\b/i.test(s)) ||
      raw.slice(0,raw.indexOf(offer)).split(/\n/).some(s=>backup.test(s))) return;
  return order;
}

const distribution = /\b(?:power distribution|pdu)\b/i;
export const rackDistributor = (model: string) => distribution.test(hardwareFor(model)?.name ?? '');

// A distribution unit and a battery serve different purposes. Match each
// ordered name independently, even when both refer to a single sentence.
// Neither the rack height nor the VA rating is a device count.
export function namedRackPower(row: Requirement, rows: Requirement[], speech: string[], raw: string) {
  const [quote, more] = row.cites.map(n => speech[n-1]).filter(s => distribution.test(s));
  if (!quote) return;
  if (more || row.quantity !== 1 || orderVeto(quote) || uncertain.test(quote) ||
      !networkRoom(row, rows, speech, quote) || !brand.test(quote)) return null;
  const command = /\b(?:include|supply|provide|order|add|install|buy|get|want|need) (.+?)(?: (?:in|for|at) (?:the )?([\w ]+))?[.!]?$/.exec(words(quote));
  if (!command || (command[2] && command[2] !== words(row.room))) return null;
  const parts = command[1].split(/,? and /);
  const at = speech.indexOf(quote);
  const next = speech[at+1];
  const each = parts.length === 2 && !!next && row.cites.includes(at+2) && adjacentTurns(raw,quote,next) &&
    /^1 (?:of )?each[.!]?$/.test(words(next));
  const orders = rows.filter(t => t.role === 'power' && t.state === 'include' && t.cites.includes(at+1));
  if (parts.length !== orders.length || parts.length > 2 ||
      orders.some(t => t.room !== row.room || t.quantity !== 1)) return null;
  const label = (part: string) => {
    const stripped = part.replace(/^(?:an?|1) /,'');
    if (stripped === part && !each) return;
    const model = stripped.replace(/^(?:the |their )?(?:matching |new )?(?:uni ?fi |ubiquiti )?/,'');
    const unit = hardwareFor(model);
    if (unit && (rackDistributor(model) || unit === hardwareFor(rackBackup))) return unit;
    const battery = /^(\d+) ?u (?:rack(?:mount)? )?(?:ups|battery backup)(?:,? (?:the |rated at )?(\d+(?:\.\d+)?) ?(k?va))?$/.exec(model);
    if (!battery) return;
    const device = hardwareFor('UPS ' + battery[1] + 'U');
    if (!device || device !== hardwareFor(rackBackup)) return;
    const rating = UPS_PROFILES[device.sku as keyof typeof UPS_PROFILES];
    if (battery[2] && Number(battery[2]) * (battery[3] === 'kva' ? 1000 : 1) !== rating?.va) return;
    return device;
  };
  const devices = parts.map(label);
  if (devices.some(d => !d) || new Set(devices).size !== devices.length) return null;
  const picked = orders.map(t => {
    if (devices.length === 1) return devices[0];
    const anchor = t.anchor;
    if (!anchor || !(backup.test(anchor) || distribution.test(anchor)) || !quote.toLowerCase().includes(anchor.toLowerCase())) return;
    const [device, other] = devices.filter((d,i) => parts[i].includes(words(anchor)));
    return other ? undefined : device;
  });
  if (picked.some((d,i) => !d || (orders[i].model && hardwareFor(orders[i].model) !== d)) ||
      new Set(picked).size !== devices.length) return null;
  const selected = picked[orders.findIndex(t => t.anchor === row.anchor)];
  if (!selected || (row.model && hardwareFor(row.model) !== selected)) return null;
  const end = each ? next : quote;
  const index = raw.indexOf(quote);
  if (index < 0 || index !== raw.lastIndexOf(quote)) return null;
  const later = raw.slice(raw.indexOf(end,index) + end.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
  if (immediateVeto(later[0]) || /^\d+ (?:of )?each\b/.test(words(later[0])) ||
      later.some(s => (distribution.test(s) || backup.test(s)) && (orderVeto(s) || uncertain.test(s)))) return null;
  return { quote, selected };
}

// A named battery backup is separate from managed power. "Their" can
// carry forward an explicit manufacturer within the same uninterrupted
// purchase instruction. Rack height by itself cannot identify a backup.
export function rackBackupOrder(row: Requirement, speech:string[], raw:string, rows = [row]) {
  const refs = row.cites.map(n=>speech[n-1]);
  const candidates = refs.filter(q=>backup.test(q));
  if (!candidates.length) return;
  if (row.quantity !== 1) return null;
  if (candidates.length === 2)
    return selectedBackup(row,rows,speech,raw,candidates[0],candidates[1]) ?? null;
  if (candidates.length !== 1) return null;
  const quote = candidates[0];
  const response = quote.endsWith('?') && networkReply(row, speech, raw, quote, true);
  const confirmed = response && /^(?:yes[, ]+)?(?:we|i)(?:'ll| will) (?:supply|provide|order|include) (?:the |that )?(?:rack(?:mount)? (?:version|model|unit)|it)[.!]*$/.test(response.reply) &&
    !response.between.some(s => immediateVeto(s) || backup.test(s) || /\b(?:rack|instead|optional|cancel)\b/i.test(s));
  const request = confirmed ? words(quote).replace(/^(?:and )?(?:can|could|would) you (?:please )?/, '').replace(/\?$/, '') : words(quote);
  const text = request.replace(/\b2 (?:rack )?(?:units?|spaces?)\b/g, '2u');
  if ((row.model && words(row.model) !== words(rackBackup)) || orderVeto(text) || uncertain.test(text) ||
      conflicting.test(text) || !/\b2 ?u\b/.test(text) ||
      !/\b(?:1|an?|that|the) (?:of )?(?:their |the )?(?:new |uni ?fi |ubiquiti |2 ?u |rack(?:mount)? )*(?:ups|battery backups?)\b/.test(text)) return null;
  const at = raw.indexOf(quote);
  if (at < 0 || raw.lastIndexOf(quote)!==at) return null;
  const preceding = raw.slice(0,at).split(/\r?\n/).at(-1)?.trim().split(/(?<=[.!?])\s+/) ?? [];
  const previous = preceding.slice(-3).reverse().find(q=>brand.test(q) || !/^(?:it|they|these|those) (?:go|belong|sit|fit) /i.test(q)) ?? '';
  const linked = /\btheir\b/.test(text) && !/^[^:]{1,32}:/.test(quote) &&
    !conflicting.test(previous) && !orderVeto(previous) &&
    /\b(?:order|supply|include|add|start with|install|use|provide|take|get|buy) (?:the |an? |\d+ |of |new )*(?:uni[ -]?fi|ubiquiti)\b/.test(spokenMeasures(previous)) &&
    !/\b(?:and|plus|with a|with an)\b/i.test(previous);
  if (!linked && !/\b(?:order|supply|include|add|install|use|provide|take|get|buy|want|need) (?:an?|1|that|the) (?:new |rack |2 ?u )*(?:uni ?fi|ubiquiti)\b/.test(text)) return null;
  const location = /\b(?:in|at|for) (?:the )?([\w -]+)[.! ]*$/.exec(text)?.[1];
  const here = confirmed && location?.startsWith('this ') && words(row.room).split(' ').at(-1) === location.slice(5) &&
    networkRoom(row, rows, speech, quote);
  if (!here && (!refs.some(q=>verifiedLocation(row.room,q)) || (location && location !== words(row.room)))) return null;
  const later = raw.slice(at+quote.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
  // A direction to keep a newly ordered set together in a named room
  // clarifies placement. "Keep the existing one" still vetoes the sale.
  const placement = /^keep (?:that|this|the|it|them|these|those)(?: (?:whole |entire )?(?:setup|system|equipment))? (?:in|at) (?:the )?([\w -]+)[.!]?$/.exec(words(later[0]));
  if (/\b(?:reusing|keeping|transfer|spare|in stock|move|ours|mine)\b/.test(text) ||
      (immediateVeto(later[0]) && placement?.[1] !== words(row.room)) ||
      later.some(s => /\brack(?:mount)? (?:version|model|unit)\b/i.test(s) && (!response || response.reply !== words(s)) && orderVeto(s)) ||
      raw.split(/[.!?\n]/).some(s=>backup.test(s) && !s.includes(quote.replace(/[.!?]$/,'')))) return null;
  return quote;
}

// A buyer may repeat a model or its distinguishing series in the next
// turn. Resolve the entire model in the offer first. A short reply can
// confirm a single offer, never select a variant or place two orders.
export function confirmsNetworkModel(row: Requirement, rows: Requirement[], speech: string[], raw: string,
  offer: string, resolved: string | null) {
  const part = resolved && hardwareFor(resolved);
  if (!part || row.state!=='include' || !['router','switch'].includes(row.role) ||
      row.quantity !== 1 || !row.model || hardwareFor(row.model) !== part ||
      part.kind !== (row.role === 'router' ? 'gateway' : 'switch') ||
      rows.some(r => r!==row && r.role===row.role && r.state==='include') ||
      !networkRoom(row, rows, speech, offer)) return false;
  // A planning goal can mention keeping space. Retained equipment
  // and every other condition still disqualify an offer.
  const proposal = words(offer).replace(/\bkeep (?:some |enough )?(?:room|space|headroom) for\b/,'allow space for');
  const name = words(part.name);
  const at = speech.indexOf(offer);
  const topic = part.kind==='gateway' ? /\b(?:gateway|router|dream machine|udm)\b/ : /\b(?:switch(?:es)?|usw)\b/;
  if (!name || at<0 || !row.cites.includes(at+1) || !(' '+proposal+' ').replace(/[.,!]/g,' ').includes(' '+name+' ') ||
      orderVeto(proposal) || /\b(?:another|either|plus|maybe|upgrade|used|old|example|available|option|additional|[2-9] units?)\b/.test(proposal) ||
      !topic.test(proposal) || /\b(?:switches|routers|gateways|two|both|additional|another)\b|\b(?:add|put|order|install|use|supply|provide|get) \d+\b/.test(proposal)) return false;
  const subject = name.replace(/\b(?:dream machine|router|gateway|switch)\b/g,'').trim();
  for (const n of row.cites) {
    const reply = speech[n-1];
    if (n-1<=at || n-1>at+8 || !reply || selfApproval(raw,offer,reply,true)) continue;
    const action = /^(?:(?:yes|and|ok|so|please|do|let's)[ ,]+)*(?:go with|get|choose|include|order|buy|supply|use|take) (?:the |that )?([a-z0-9 +]+?)(?:,? please)?[.!]?$/.exec(words(reply));
    if (!action) continue;
    const ref = action[1].replace(/^(?:unifi|ubiquiti) /,'');
    const hardware = / (gateway|router|switch)$/.exec(ref);
    if (hardware && (hardware[1]==='switch') !== (part.kind==='switch')) continue;
    const label = ref.slice(0,hardware?.index);
    const short = label!==name;
    if (short && label!==subject &&
        !(hardware && part.kind==='switch' && label===subject.replace(/ \d+ poe$/,''))) continue;
    const span = speech.slice(at,n);
    if (span.slice(1).some((s,i)=> !adjacentTurns(raw,span[i],s))) continue;
    // A switch on an appliance is not a second networking offer.
    const competing = (s:string) => topic.test(words(s)) && !(part.kind==='switch' &&
      /\b(?:outlet|power|strip)\b.*\b(?:with|has) switches\b/i.test(s) &&
      !/\b(?:network|poe|uplink|ports?|usw|ethernet)\b/i.test(s));
    const repeats = (s:string) => (' '+words(s).replace(/[.,!?]/g,' ')+' ').includes(' '+label+' ');
    // An abbreviated series is ambiguous after competing model offers.
    // A bare 'Pro' is also ambiguous across different device families.
    if (span.slice(1,-1).some(s=>competing(s) || repeats(s)) ||
        (short && speech.slice(0,at).some(s=>repeats(s) && (competing(s) || !hardware)))) continue;
    const rest = raw.slice(raw.indexOf(reply)+reply.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
    // Treat only a complete noun phrase as a reference back to a
    // shortened name. A different model may share the same adjective.
    const referred = (s:string) => {
      const [start, end] = (' '+words(s)+' ').split(' '+label);
      return end!==undefined && / (?:the|that|this|our|my)$/.test(start) &&
        /^(?:[.!?,]|\s*(?:$|(?:off|out|after all|instead|for now|is|was|as|anymore)\b))/.test(end);
    };
    if (!immediateVeto(rest[0]) && !rest.some(s => (competing(s) || referred(s)) && orderVeto(s))) return true;
  }
  return false;
}
