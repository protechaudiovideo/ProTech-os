import { calculateNetwork, hardwareFor } from '@shared/network-planner';
import { networkCoverage } from '@shared/network-coverage';
import type { NetworkNode } from '@shared/network-types';
import type { DraftPlan } from '@shared/schema/consultations';
import { connectNetwork, dataDrops } from '../../engineering/network-map';
import { localCoaxKit } from './design-capacity';
import { spokenMeasures } from './installation-ownership';
import { lanEvidence, switchRequest, verifiedLocation } from './room-evidence';
import type { Requirement } from './design';

type Order = Requirement & { quote: string; text: string };
const veto = /\b(?:skip|defer|cancel|scratch|omit|leave out|hold off|drop|decline|keep|retain|reuse|supplied|provided by|by others|own|already|existing|instead|don't|do not|no|not|only|same|move|relocate|previous|example|originally|told|said|discussed|used to|last (?:time|job|project|house)|(?:owner|client|customer|builder|electrician) (?:will )?(?:provide|suppl|buy|install)\w*|(?:i|we) (?:have|bought|will buy)|(?:i|we)'ll buy)\b/i;
const conditional = /\?|\b(?:unless|if|maybe|might|probably|possibly|would|could|consider|option\w*|later|pending|or|future|unmanaged|non[ -]?poe)\b/i;
const site = (room: string) => room.trim().toLowerCase().replace(/ (?:equipment )?rack$/, '').replace(/ closet$/, '');
const identifies = (room: string, text: string) => verifiedLocation(room, text) ||
  (site(room) !== room.toLowerCase() && verifiedLocation(site(room), text) && /\b(?:rack|closet)\b/i.test(text));

// Keep a firm correction separate from a tentative follow-up cable
// pull. Preserve ownership, existing equipment and conditional language.
export function switchInstruction(quote: string) {
  return spokenMeasures(lanEvidence(quote)).replace(/^[\w '-]{1,32}:\s*/, '')
    .replace(/\bnon[ -]?poe\b(?:[, ]+(?:actually|or|yes|yeah|i guess|no))*[, ]+(?:we'll|we will|let's) make (?:it|that) poe\b/, 'poe')
    .replace(/\band (?:then )?(?:we'll |we will )?(?:probably |maybe )?(?:just )?(?:run|pull) [^.!?]*\bcables?\b[^.!?]*\.?$/i,
      end => /\b(?:if|unless|switch|instead)\b/i.test(end) ? end : '');
}

// A port count is not a number of switches. Require an independent
// purchase for one powered rack switch, with its own location and size.
function decision(row: Order, sentences: string[]) {
  if (row.quantity !== 1) return;
  const choices = row.cites.flatMap(n => {
    const quote = sentences[n - 1];
    if (!quote) return [];
    const words = switchInstruction(quote);
    if (veto.test(words) || conditional.test(words)) return [];
    const exact = row.model && hardwareFor(row.model);
    const named = /\b(?:install|provide|supply|order|quote|add|include|get|use|put(?: in)?) (?:an? |the |1 |another |additional |new |separate |brand )*/;
    const tail = named.exec(words);
    const product = tail ? words.slice(tail.index + tail[0].length) : words.replace(/^(?:an? |1 )?brand new /, '');
    const requested = switchRequest(words, row.model);
    if (!requested) return [];
    const spec = hardwareFor(requested);
    // Manufacturers often put the word “switch” before the series
    // and port count. Accept a full catalog designation only when the
    // existing profile resolver independently chose that exact model.
    const title = spec && (spec.brand + ' Switch ' + spec.name).toLowerCase();
    const literal = (exact && product.startsWith(row.model.toLowerCase())) ||
      (title && product.startsWith(title) && /^(?:$|[,.!]| (?:in|at|for|by|to)\b)/.test(product.slice(title.length)));
    if (!literal && (words.match(/\bswitch\b/g) ?? []).length !== 1) return [];
    if (!tail && !(product !== words && /\brack\b.*\b(?:include|hold|have|get)\b/i.test(sentences[n - 2] ?? ''))) return [];
    const ports = /^(?:(?:araknis|ubiquiti|uni[ -]?fi|series|\d{3}|pro|max|standard|managed|poe|network|ethernet) )*(16|24|48)[ -]ports? (?:poe |network |managed |ethernet )*switch\b/.exec(product);
    if (!literal && (!ports || !/\bpoe\b/.test(words))) return [];
    if (spec) {
      const copper = spec.ports?.filter(p => p.media === 'copper').length ?? 0;
      if (spec.kind !== 'switch' || spec.feed !== 'AC' || !spec.budgets?.AC || copper < 16 ||
          (ports && copper !== Number(ports[1]))) return [];
    } else if (!ports || requested !== ports[1] + ' ports' || /\b(?:front|multi[ -]?gig|enterprise|\d{3}|pro|max)\b|poe\+/i.test(words)) return [];
    // In a rack walkthrough the installer can name the closet just before
    // its equipment list or label the rack immediately afterwards.
    const local = identifies(row.room, quote) || (/(?:\b(?:here|there)\b|^\s*(?:an? |1 )?brand new )/i.test(words) &&
      row.cites.some(k => Math.abs(k - n) <= 8 && identifies(row.room, sentences[k - 1] ?? '') &&
        !sentences.slice(Math.min(k, n), Math.max(k, n) - 1).some(s => /\bswitch(?:es)?\b/i.test(s))));
    if (!local) return [];
    return [{ row, quote, requested, n }];
  });
  if (!choices.length || choices.some(c => c.requested !== choices[0].requested)) return;
  const choice = choices.at(-1)!;
  if (sentences.slice(choice.n).some((s, i) =>
    (i === 0 && /\b(?:scratch that|never mind|cancel that|leave that out|make that a)\b/i.test(s)) ||
    (/\bswitch(?:es)?\b/i.test(s) && (identifies(row.room, s) || /\b(?:both|all) switches\b/i.test(s)) &&
      (veto.test(s) || conditional.test(s) || (/\bports?\b/i.test(s) && switchRequest(s, '') !== choice.requested))))) return;
  return choice;
}

export function rackSwitchOrders(rows: Order[], sentences: string[], rackRoom: string, transcript: string) {
  // Redacted details (e.g. a price) can remove a sentence from the
  // citation list. Unfiltered speech may veto a sale, never justify one.
  const holds = transcript.split(/[.!?\n]/).filter(s => /\bswitch(?:es)?\b/i.test(s) && veto.test(switchInstruction(s)));
  const approved = rows.filter(r => !holds.some(s => identifies(r.room, s) || /\b(?:all|both) switches\b/i.test(s)))
    .flatMap(r => decision(r, sentences) ?? []);
  // An alternate room label, overlapping evidence, or a repeated recap
  // cannot authorize a second sale. Conflicting sizes need review.
  const sites = approved.filter((o, i) =>
    !approved.some(p => site(o.row.room) === site(p.row.room) && p.requested !== o.requested) &&
    !approved.slice(0, i).some(p => p.n === o.n || site(p.row.room) === site(o.row.room)));
  const rank = (o: typeof sites[number]) => Number(site(o.row.room) !== site(rackRoom));
  sites.sort((a, b) => rank(a) - rank(b) || a.n - b.n);
  return sites.filter((order, i) => !i || !sentences.slice(order.n).some(s =>
    /\b(?:second|additional|extra|other) switch\b/i.test(s) && veto.test(s)));
}

// A PoE-fed edge switch consumes power and has its own output limits.
// Check one possible feed using the same planner as the installation map.
// Passing here does not establish the final cable routing.
export function edgeFeedFits(main: string, edge: { room: string; sku: string }, area: DraftPlan, links: number, power: boolean) {
  const nodes: NetworkNode[] = [{ id: 'source', sku: main }, { id: 'edge', sku: edge.sku, parent: 'source' }];
  const plug = (sku: string, room = '') => nodes.push({
    id: String(nodes.length), sku, parent: room.toLowerCase() === edge.room.toLowerCase() ? 'edge' : 'source',
  });
  for (const line of area.lines) {
    const sku = localCoaxKit(line) ? 'LAN' : networkCoverage(line)?.sku;
    if (!sku || hardwareFor(sku)?.kind !== 'device') continue;
    for (let i = 0; i < line.quantity; i++) plug(sku, line.room);
  }
  for (const drop of dataDrops(area)) if (!drop.dark) plug('LAN', drop.room);
  if (power && !area.lines.some(l => /^WB-800-IPVM-(6|12)$/i.test(l.sku))) plug('LAN');
  for (let i = 0; i < links; i++) plug('LAN');
  return calculateNetwork(connectNetwork(nodes)).status === 'pass';
}
