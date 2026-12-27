import { NETWORK_HARDWARE, hardwareFor } from '@shared/network-planner';
import { spokenMeasures } from './installation-ownership';
import { adjacentTurns, immediateVeto, orderVeto, withdrawnLater } from './order-veto';
import { verifiedLocation } from './room-evidence';
import type { Requirement } from './design';

const words = (s:string) => spokenMeasures(s).replace(/^(?:[\w '-]{1,30}:\s*)?/, '').replace(/[- ]+/g, ' ').trim();
const models = NETWORK_HARDWARE.filter(h => h.brand === 'UniFi' && h.source.includes('/unifi/wifi/'))
  .flatMap(h => [h.sku,...(h.aliases ?? [])].map(code => ({ sku:h.sku, name:words(code) })))
  .sort((a,b) => b.name.length - a.name.length);
const modelMention = new RegExp('\\b(?:' + models.map(m=>m.name.replace(/\+/g,'\\+')).join('|') + ')(?=$|[ ,.?!])');
const uncertain = /\b(?:would|may|probably|possibly|can|proposed|consider|plan to|should|might|own|quote separately|declined|supplied|provided|example)\b/i;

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
export function namedRadioOrder(row:Requirement, speech:string[], raw:string, generic = false) {
  const refs = row.cites.map(n=>speech[n-1]);
  const matches = refs.filter(s=>modelMention.test(words(s)));
  if (!matches.length) return;
  const quote = matches[0];
  const line = radioSelection(words(quote));
  const text = line.split(/\s+(?:and|but)\s+/).find(s=>modelMention.test(s)) ?? '';
  const pos = text.search(modelMention);
  const before = text.slice(0,pos).trim();
  const select = /^(?:please )?(?:use|install|add|supply|order|include|provide) (?:(?:it|that|this) for )?the(?: (?:standard|regular|new|unifi))*$/.test(before);
  const command = /^(?:please )?(?:(we need|we want|install|put|supply|use|add|order|include|get|mount) )?(\d+|an?) (?:new )?(?:ceiling |outdoor |indoor )?(?:ubiquiti )?(?:unifi )?$/.exec(before+' ');
  // Leave compound placements to the existing room-aware flow. A clause
  // split off from its destination cannot verify that room independently.
  if (generic && (text !== line || (!select && !command?.[1]))) return;
  if (matches.length !== 1 || !row.quantity || orderVeto(line) || uncertain.test(line) ||
      !refs.some(s=>verifiedLocation(row.room,s))) return null;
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
  const here = /^(?:in |at )?here$/.test(site);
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
  if (immediateVeto(later[0]) || ['point','ap'].some(noun=>withdrawnLater(tail, noun, row.room)) ||
      later.some(s => {
        const text = radioSelection(words(s));
        if (!orderVeto(text) || (!modelMention.test(text) && !/\b(?:the|those|these) (?:access points?|aps?)\b/.test(text))) return false;
        const location = /\b(?:in|at) the ([a-z ]+)[.!]?$/.exec(text)?.[1];
        return !location || verifiedLocation(row.room, location) || /\b(?:all|both|every|instead)\b/.test(text);
      })) return null;
  return {quote,sku:model.sku};
}

const backup = /\b(?:ups|battery backups?)\b/i;
const brand = /\b(?:uni[ -]?fi|ubiquiti)\b/i;
const conflicting = /\b(?:watt[ -]?box|apc|cyberpower|tripp[ -]?lite|tower|desktop|surge|strip|replacement|packs?|batteries|mounting|kits?|rails?|cables?|cards?|expanders?)\b/i;
export const rackBackup = 'UPS 2U';

// A named battery backup is separate from managed power. "Their" can
// carry forward an explicit manufacturer within the same uninterrupted
// purchase instruction. Rack height by itself cannot identify a backup.
export function rackBackupOrder(row: Requirement, speech:string[], raw:string) {
  const refs = row.cites.map(n=>speech[n-1]);
  const candidates = refs.filter(q=>backup.test(q));
  if (!candidates.length) return;
  if (row.quantity !== 1 || candidates.length !== 1 || !refs.some(q=>verifiedLocation(row.room,q))) return null;
  const quote = candidates[0];
  const text = spokenMeasures(quote);
  if ((row.model && words(row.model) !== words(rackBackup)) || orderVeto(quote) || uncertain.test(quote) ||
      conflicting.test(quote) || !/\b2[ -]?(?:u|rack spaces?|rack units?)\b/.test(text) ||
      !/\b(?:rack|2[ -]?u)\b/.test(text) || !/\b(?:1|an?) (?:of )?(?:their |the )?(?:new |uni[ -]?fi |ubiquiti |2[ -]?(?:u|rack[ -](?:space|unit)) |rack(?:mount)? )*(?:ups|battery backups?)\b/.test(text)) return null;
  const at = raw.indexOf(quote);
  if (at < 0 || raw.lastIndexOf(quote)!==at) return null;
  const preceding = raw.slice(0,at).split(/\r?\n/).at(-1)?.trim().split(/(?<=[.!?])\s+/) ?? [];
  const previous = preceding.slice(-3).reverse().find(q=>brand.test(q) || !/^(?:it|they|these|those) (?:go|belong|sit|fit) /i.test(q)) ?? '';
  const linked = /\btheir\b/.test(text) && !/^[^:]{1,32}:/.test(quote) &&
    !conflicting.test(previous) && !orderVeto(previous) &&
    /\b(?:order|supply|include|add|start with|install|use|provide|take|get|buy) (?:the |an? |\d+ |of |new )*(?:uni[ -]?fi|ubiquiti)\b/.test(spokenMeasures(previous)) &&
    !/\b(?:and|plus|with a|with an)\b/i.test(previous);
  if (!linked && !/\b(?:order|supply|include|add|install|use|provide|take|get|buy|want|need) (?:an?|1) (?:new |rack |2[ -]?u )*(?:uni[ -]?fi|ubiquiti)\b/.test(text)) return null;
  const location = /\b(?:in|at|for) (?:the )?([\w -]+)[.! ]*$/.exec(words(quote));
  if (location && location[1] !== words(row.room)) return null;
  const later = raw.slice(at+quote.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
  // A direction to keep a newly ordered set together in a named room
  // clarifies placement. "Keep the existing one" still vetoes the sale.
  const placement = /^keep (?:that|this|the|it|them|these|those)(?: (?:whole |entire )?(?:setup|system|equipment))? (?:in|at) (?:the )?([\w -]+)[.!]?$/.exec(words(later[0]));
  if (/\b(?:reusing|keeping|transfer|spare|in stock|move|ours|mine)\b/.test(text) ||
      (immediateVeto(later[0]) && placement?.[1] !== words(row.room)) || raw.split(/[.!?\n]/).some(s=>backup.test(s) && !s.includes(quote.replace(/[.!?]$/,'')))) return null;
  return quote;
}
