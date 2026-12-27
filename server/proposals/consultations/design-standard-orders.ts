import type { DraftLine } from '@shared/schema/consultations';
import { hardwareFor } from '@shared/network-hardware';
import type { Requirement } from './design';
import { spokenMeasures, withdrawnPurchase } from './installation-ownership';
import { verifiedLocation } from './room-evidence';

const words = (s: string) => spokenMeasures(s)
  .replace(/\b(uni|wi)[ -]fi\b/g, '$1fi')
  .replace(/\bpro[ -]series\b/g, 'proseries')
  .replace(/\bg[ -]([456])\b/g, 'g$1')
  .replace(/\b(outlet|sensor|camera|point|detector)s\b/g, '$1')
  .match(/[a-z0-9]+/g) ?? [];

// A reader may put the manufacturer's spoken description in the model
// field. This validates a choice already made by the device-specific rules.
// It never picks a product from a partial name or relaxes a conflicting SKU.
export function matchesDesignation(model: string, product: DraftLine, quote: string) {
  if (!model || model.toUpperCase() === product.sku.toUpperCase()) return true;
  const spec = hardwareFor(product.sku);
  const label = new Set(words([product.manufacturer, product.name, product.model, spec?.name, spec?.brand].join(' ')));
  const said = new Set(words(quote));
  const terms = words(model);
  return terms.length > 0 && terms.every(t => said.has(t) && label.has(t));
}

// Repeated products can have different counts in one instruction.
// Keep each number with its own model and destination. No usable count
// (undefined) differs from conflicting or unassigned counts (null).
export function unitsForRoom(text: string, room: string, pattern: RegExp, subject: RegExp) {
  const counts = [...text.matchAll(pattern)];
  if (!counts.length) return undefined;
  const local = counts.length === 1 ? counts : counts.filter((m, i) => {
    const part = text.slice(m.index, counts[i + 1]?.index);
    return subject.test(part) && verifiedLocation(room, part);
  });
  if (local.length !== 1) return null;
  return /^an?$/.test(local[0][1]) ? 1 : Number(local[0][1]);
}

const device = {
  motion: /\b(?:motion (?:sensor|detector)s?|pir)\b/,
  contact: /\b(?:contacts?|(?:door|window) sensors?)\b/,
  glass: /\bglass[ -]?breaks?\b/,
  power: /\bwatt[ -]?box\b/,
  camera: /\b(?:cameras?|turrets?)\b/,
};
const plain = (s: string) => spokenMeasures(s.replace(/^[^:]{1,32}:\s*/, '').trim());
const veto = /\?|\b(?:if|unless|maybe|might|could|would|optional|pending|later|or|example|no|not|skip|cancel|don't|do not|won't|reuse|owner[ -]supplied|by others|already|my|our own|supplied by|provided by)\b/;
const withdrawn = /\b(?:skip|omit|cancel|scratch|defer|remove|exclude|drop|leave out|hold off|don't (?:need|want|include|buy|install)|do not (?:buy|add|install|order)|i'll buy|we'll supply|owner[ -]supplied)\b/;

// Only an explicit order establishes a sale in the stated room. A model
// hint, a retained unit, or a superseded count is insufficient.
export function standardPurchase(row: Requirement, product: DraftLine, quote: string, sentences: string[]) {
  if (!Object.hasOwn(device, row.role) || !matchesDesignation(row.model, product, quote)) return false;
  const subject = device[row.role as keyof typeof device];
  const speech = plain(quote);
  const atRack = row.role === 'power' && /^rack$/i.test(row.room) && /\brack\b/.test(speech);
  if (!subject.test(speech) || (!atRack && !verifiedLocation(row.room, quote)) || veto.test(speech) ||
      withdrawnPurchase(product, [quote], row.room, sentences)) return false;
  const replacement = /\breplace\b[^.!?]*?\bwith (.+)/.exec(speech);
  const order = replacement?.[1] ?? speech;
  if (/\b(?:keep|retain|existing|use my|our current|we have|we own|customer supplies)\b/.test(order)) return false;
  if (!replacement && !/\b(?:install|supply|put|provide|include|order|add|need|want|quote)\b/.test(speech)) return false;
  const i = sentences.indexOf(quote);
  if (i < 0) return false;
  if (/\bcan\b/.test(speech)) {
    const next = plain(sentences[i + 1] ?? '');
    if (!row.cites.includes(i + 2) || !/^(?:yes|agreed|approved|go ahead)\b/.test(next) ||
        !subject.test(next) || veto.test(next)) return false;
  }
  if (row.role === 'camera') {
    if (!/\bg[ -]?6[ -]turrets?\b/.test(order) || /\b(?:pro|black|bullet|dome|ring|instant)\b/.test(order)) return false;
  } else if (row.role === 'power') {
    const series = /\bwatt[ -]?box (?:series )?(\d{3})\b/.exec(order);
    if (!/\b(?:6|12)[ -]outlets?\b/.test(order) || (series && series[1] !== '800')) return false;
  } else if (!/\b(?:resideo|honeywell|pro[ -]?series|prosix\w*)\b/.test(order) ||
      /\b(?:wired|recessed|outdoor|qolsys|ring|dsc|adt)\b/.test(order)) return false;
  const count = unitsForRoom(order, row.room,
    /\b(an?|\d{1,2}) (?:new |replacement |wireless |black |white )*(?:uni[ -]?fi|g6|watt[ -]?box|resideo|honeywell|pro[ -]?series|prosix\w*)\b/g,
    subject);
  if (count === null || (count ?? 1) !== (row.quantity ?? 1)) return false;
  return !sentences.slice(i + 1).some((s, offset) => {
    const tail = plain(s);
    if (!offset && /\b(?:scratch that|never mind|cancel that|leave (?:it|those) out)\b/.test(tail)) return true;
    if (!withdrawn.test(tail) || !subject.test(tail)) return false;
    return verifiedLocation(row.room, s) || !/\b(?:in|at|for|by) (?:the )?\w+/.test(tail);
  });
}
