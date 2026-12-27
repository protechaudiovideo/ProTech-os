import type { DraftLine } from '@shared/schema/consultations';
import type { Requirement } from './design';
import { matchesDesignation } from './design-standard-orders';
import { spokenMeasures, withdrawnPurchase } from './installation-ownership';
import { verifiedLocation } from './room-evidence';
import { networkRoom } from './design-named-network';
import { acceptedOffer } from './design-agreement';
import { immediateVeto, orderVeto } from './order-veto';

// These have no load-based default. A local protector is a separate purchase
// from the managed 800 series rack assembly and its matching display.
export const roomPowerSkus = ['WB-250-IPW-2', 'WB-200-CE-4', '300 IP Compact Power Conditioner'];

// Normalize model speech before comparing it with the catalog. Socket count
// is part of the product name and never the number of units to order.
const words = (s: string) => spokenMeasures(s.replace(/\b(twen|thir|for|fif|six|seven|eigh|nine)ties\b/gi, '$1ty').replace(/\bhundreds\b/gi, 'hundred'))
  .replace(/\bwatt[ -]?box\b/g, 'wattbox')
  .replace(/\b(\d)[ -]hundred(?:[ -](?:and )?(\d\d))?\b/g, (_, hundreds, tens) => hundreds + (tens ?? '00'))
  .replace(/\bwattbox (\d)[ -](\d\d)\b/g, 'wattbox $1$2')
  .replace(/\b(\d+)[ -]outlets?\b/g, '$1 outlet')
  .trim();

function namesProduct(name: string, p: DraftLine) {
  if (words(p.manufacturer) !== 'wattbox') return false;
  const label = words(p.name);
  const sku = words(p.sku);
  if (name === label || name === sku || name === 'wattbox ' + sku) return true;
  const match = /^wb-(\d{3})-[a-z]+-(\d+)$/.exec(sku);
  if (!match) return false;
  const [, series, sockets] = match;
  const count = sockets + ' outlet';
  const model = 'wattbox ' + series;
  const normalized = name.replace(/ units?$/, '').replace(/ series\b/, '').replace(/ with (\d+ outlet)$/, ' $1');
  return (' ' + label + ' ').includes(' ' + count + ' ') && (normalized === count + ' ' + model || normalized === model + ' ' + count);
}

// undefined leaves an ordinary rack request alone. An incomplete room order
// returns null so it cannot silently become a six-outlet rack unit.
export function roomPowerOrder(row: Requirement, citations: string[], speech: string[], raw: string, catalog: DraftLine[], rows: Requirement[]) {
  const local = (s: string) => /\b(?:wb-(?!800-)\d{3}-|wattbox (?!800\b)\d{3}\b|[24] outlet wattbox|wattbox (?:with )?[24] outlet\b)/.test(words(s));
  const sources = citations.filter(local);
  if (!sources.length && !local(row.model) && !roomPowerSkus.includes(row.model)) return;
  const [quote, another] = sources;
  if (!quote || another || !row.quantity) return null;
  const text = words(quote.replace(/^[\w .'-]{1,32}:\s*/, '').replace(/[.!]$/, ''));
  // The seller can name and locate one protector and the buyer order it
  // by function or brand. Every descriptor must match one catalog record.
  const offer=/\b(?:can we|we can|i can|i'd|we'd) (?:add|supply|put|include|install|use|provide) (?:an?|1|the) (.+?) (?:back |up )?(?:there|here|in |at |for |on )/.exec(text);
  if (offer && row.quantity===1 && !orderVeto(text.replace(/\?$/,'')) &&
      !/\b(?:your|own|already|old|additional|another|extra|each|per|other|two units|not|later)\b/.test(text) &&
      networkRoom(row,rows,speech,quote) && (verifiedLocation(row.room,quote) ||
        /\b(?:there|here|on (?:the|this) shelf)(?: for just [\w ]+)?\??$/.test(text)) &&
      acceptedOffer(row,speech,raw,quote,/^(?:the|that) (?:wattbox|protection|conditioner|surge protector)$/)) {
    const description=(s:string)=>words(s).replace(/\bseries /,'').replace(/surge unit$/,'surge protector')
      .replace(/^(\d+ outlet) wattbox /,'wattbox $1 ');
    const [part,other]=catalog.filter(p=>roomPowerSkus.includes(p.sku) &&
      (namesProduct(offer[1],p) || description(offer[1])===description(p.name)));
    if (part && !other && matchesDesignation(row.model,part,quote) &&
        !withdrawnPurchase(part,[quote],row.room,speech,raw)) return {quote,sku:part.sku};
  }
  if (orderVeto(quote)) return null;
  const order = /^(?:(?:in|for|at) (?:the )?([\w '-]+?),? )?(?:please |(?:i|we)(?:'ll| will) |let's )?(?:add|supply|include|order|buy|provide|quote|install|put|get) (?:us |me )?(an?|\d+) (?:of (?:the|these|those) )?(?:new )?(.+)$/.exec(text);
  if (!order || (/^an?$/.test(order[2]) ? 1 : Number(order[2])) !== row.quantity || !verifiedLocation(row.room, quote)) return null;
  const end = /^(.+?) (?:for|in|at) (?:the )?(.+?)(?: for .+)?$/.exec(order[3]);
  if (!!order[1] === !!end || (order[1] ?? end?.[2]) !== words(row.room)) return null;
  const [part, other] = catalog.filter(p => roomPowerSkus.includes(p.sku) && namesProduct(end?.[1] ?? order[3], p));
  if (!part || other || !matchesDesignation(row.model, part, words(quote))) return null;
  const at = raw.indexOf(quote);
  if (at < 0 || at !== raw.lastIndexOf(quote) || withdrawnPurchase(part, [quote], row.room, speech, raw)) return null;
  const later = raw.slice(at + quote.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
  const differentRoom = (s: string) => !verifiedLocation(row.room, s) &&
    rows.some(r => r.role === 'power' && verifiedLocation(r.room, s));
  if (immediateVeto(later[0]) || later.some(s =>
    !differentRoom(s) && /\b(?:watt[ -]?box|surge protector|power conditioner)\b/i.test(s) && orderVeto(s))) return null;
  return { quote, sku: part.sku };
}
