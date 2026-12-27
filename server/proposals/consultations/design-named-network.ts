import { NETWORK_HARDWARE, hardwareFor } from '@shared/network-planner';
import { spokenMeasures } from './installation-ownership';
import { adjacentTurns, immediateVeto, orderVeto, selfApproval, withdrawnLater } from './order-veto';
import { verifiedLocation } from './room-evidence';
import type { Requirement } from './design';

const words = (s:string) => spokenMeasures(s).replace(/^(?:[\w '-]{1,30}:\s*)?/, '').replace(/[- ]+/g, ' ').trim();
const models = NETWORK_HARDWARE.filter(h => h.brand === 'UniFi' && h.source.includes('/unifi/wifi/'))
  .flatMap(h => [h.sku,...(h.aliases ?? [])].map(code => ({ sku:h.sku, name:words(code) })))
  .sort((a,b) => b.name.length - a.name.length);
const modelMention = new RegExp('\\b(?:' + models.map(m=>m.name.replace(/\+/g,'\\+')).join('|') + ')(?=$|[ ,.?!])');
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

// Resolve a catalog designation even when the buyer never says "access
// point". Read the longest designation first. A bracket, room number or
// camera count in the same sentence cannot supply the order quantity.
export function namedRadioOrder(row:Requirement, speech:string[], raw:string, generic = false, rows = [row]) {
  const refs = row.cites.map(n=>speech[n-1]);
  const matches = refs.filter(s=>modelMention.test(words(s)));
  if (!matches.length) return;
  const quote = matches[0];
  const offer = /^(?:i|we)(?:'d| would| could| can) /;
  const proposed = offer.test(words(quote));
  if (proposed) {
    const response = networkReply(row, speech, raw, quote);
    if (!response || !networkRoom(row, rows, speech, quote) ||
        !/^(?:(?:yeah|yes|okay|ok)[, ]+)?(?:please )?(?:add|include|install|order|do|use|supply|go with) (?:the|this|that) (?:radio|ap|access point)[.!]*$/.test(response.reply) ||
        response.between.some(s => immediateVeto(s) || modelMention.test(words(s)) || /\b(?:radio|aps?|access points?)\b/i.test(s))) return null;
  }
  const line = radioSelection(words(quote).replace(offer, ''));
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
  const at = raw.indexOf(end);
  if (at < 0 || at !== raw.lastIndexOf(end)) return null;
  const tail = raw.slice(at+end.length);
  const later = tail.trim().split(/\r?\n|(?<=[.!?])\s+/);
  if (immediateVeto(later[0]) || ['point','ap','radio'].some(noun=>withdrawnLater(tail, noun, row.room)) ||
      later.some(s => {
        const text = radioSelection(words(s));
        if (!orderVeto(text) || (!modelMention.test(text) && !/\b(?:access points?|aps?|radios?)\b/.test(text))) return false;
        const location = /\b(?:in|at) the ([a-z ]+)[.!]?$/.exec(text)?.[1];
        return !location || verifiedLocation(row.room, location) || /\b(?:all|both|every|instead)\b/.test(text);
      })) return null;
  return {quote,sku:model.sku};
}

const backup = /\b(?:ups|battery backups?)\b/i;
const brand = /\b(?:uni[ -]?fi|ubiquiti)\b/i;
const conflicting = /\b(?:watt[ -]?box|apc|cyberpower|tripp[ -]?lite|tower|desktop|surge|strip|replacement|packs?|batteries|mounting|kits?|rails?|cables?|cards?|expanders?)\b/i;
export const rackBackup = 'UPS 2U';

// Keeping the power strip does not provide the separately ordered UPS.
// A general power hold, or a hold on the backup itself, still applies.
type Order = Requirement & { text: string };
export function retainedStrip(held: Order, rows: Order[], room?: string) {
  return held.role === 'power' && held.state === 'existing' && held.room === room &&
    !held.model && /\b(?:power|surge) strip\b/i.test(held.text) && !backup.test(held.text) &&
    rows.some(r => r.role === 'power' && r.state === 'include' && r.room === room && r.model === rackBackup);
}

// A named battery backup is separate from managed power. "Their" can
// carry forward an explicit manufacturer within the same uninterrupted
// purchase instruction. Rack height by itself cannot identify a backup.
export function rackBackupOrder(row: Requirement, speech:string[], raw:string, rows = [row]) {
  const refs = row.cites.map(n=>speech[n-1]);
  const candidates = refs.filter(q=>backup.test(q));
  if (!candidates.length) return;
  if (row.quantity !== 1 || candidates.length !== 1) return null;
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
