import type { DraftLine } from '@shared/schema/consultations';
import { hardwareFor } from '@shared/network-hardware';
import type { Requirement } from './design';
import { spokenMeasures, withdrawnPurchase } from './installation-ownership';
import { verifiedLocation } from './room-evidence';
import { orderVeto, selfApproval } from './order-veto';

const words = (s: string): string[] => spokenMeasures(s)
  .replace(/\b(uni|wi)[ -]fi\b/g, '$1fi')
  .replace(/\bpro[ -]series\b/g, 'proseries')
  .replace(/\bpro[ -]?a[ -]?7[ -]?(?:plus\b|\+)/g, 'proa7plus')
  .replace(/\bat(?:&| and )t\b/g, 'att')
  .replace(/\btouch[ -]?screen\b/g, 'touch')
  .replace(/\bglass[ -]?breaks?\b/g, 'glassbreak')
  .replace(/\bg[ -]([456])\b/g, 'g$1')
  .replace(/\b((?:junction|camera) )boxes\b/g, '$1box')
  .replace(/\b(outlet|sensor|camera|point|detector|contact|turret|speaker|panel)s\b/g, '$1')
  .match(/[a-z0-9]+/g) ?? [];

// A reader may put the manufacturer's spoken description in the model
// field. This validates a choice already made by the device-specific rules.
// It never picks a product from a partial name or relaxes a conflicting SKU.
export function matchesDesignation(model: string, product: DraftLine, quote: string) {
  if (!model || model.toUpperCase() === product.sku.toUpperCase()) return true;
  const spec = hardwareFor(product.sku);
  const label = new Set(words([product.manufacturer, product.name, product.model, spec?.name, spec?.brand].join(' ')));
  // Internal distributor codes often contain the only copy of the model.
  // Match entire model tokens, never a number inside a longer designation.
  for (const token of words(product.sku)) if (/[a-z]/.test(token) && /\d/.test(token)) label.add(token);
  const said = new Set(words(quote));
  // "D87s" can be the plural of D87 in a speaker order. Do not strip
  // an S from the requested model itself or from a catalog variant.
  if (label.has('speaker'))
    for (const token of said) if (/^[a-z]+\d+s$/.test(token)) said.add(token.slice(0, -1));
  const terms = words(model);
  // A model number spoken in full can establish the manufacturer when
  // the reader added the brand to the model field. Never infer a suffix,
  // size or variant, or match a number in the middle of a different SKU.
  const code = product.sku.toLowerCase();
  const maker = new Set(words(product.manufacturer));
  const named = /^[a-z]+\d+[a-z]*$/.test(code) && said.has(code) && terms.includes(code);
  return terms.length > 0 && terms.every(t => label.has(t) && (said.has(t) || named && maker.has(t)));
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
  alarm: /\b(?:alarm (?:panel|system)|pro[ -]?a[ -]?7(?:plus)?|proseries panel)\b/,
  cellular: /\b(?:cellular|lte|communicator)\b/,
  keypad: /\b(?:keypads?|wireless (?:touch[ -]?screen )?panel|prowl(?:touch)?)\b/,
  motion: /\b(?:motion (?:sensor|detector)s?|pir)\b/,
  contact: /\b(?:contacts?|(?:door|window) sensors?)\b/,
  glass: /\bglass[ -]?breaks?\b/,
  power: /\bwatt[ -]?box\b/,
  camera: /\b(?:cameras?|turrets?)\b/,
  junction: /\b(?:junction|camera) box(?:es)?\b/,
};
const plain = (s: string) => spokenMeasures(s.replace(/^[^:]{1,32}:\s*/, '').trim());
const veto = /\?|\b(?:if|unless|maybe|might|could|would|optional|pending|later|or|example|no|not|skip|cancel|don't|do not|won't|reuse|owner[ -]supplied|by others|already|my|our own|supplied by|provided by)\b/;
const withdrawn = /\b(?:skip|omit|cancel|scratch|defer|remove|exclude|drop|leave out|hold off|don't (?:need|want|include|buy|install)|do not (?:buy|add|install|order)|i'll buy|(?:we|i)(?:'ll| will) (?:supply|provide)|owner[ -]supplied)\b/;
const retained = /\b(?:keep|retain|existing|current|purchased|bought|(?:install|use|mount) (?:our|their)|(?:i|we) (?:have|own|use|get|ordered|will buy|will order)|(?:customer|owner|client) supplies)\b/;
const revised = /\b(?:make (?:that|it)|change (?:that|it) to|correct (?:that|it) to) (\d{1,2})\b/;

// These are two distinct catalog products. The Plus includes its radio.
// A family default cannot change an explicitly specified base panel.
const proSeries = /\bpro[ -]?a[ -]?7([ -]?plus\b|\+)?(?:-fa)?(?![a-z0-9+-])/i;
export function namedPanel(row: Requirement, citations: string[], sentences: string[]) {
  const named = citations.filter(s => proSeries.test(s));
  if (!named.length) return;
  const version = (s: string) => proSeries.exec(s)?.[1] ? 'QC-PROA7PLUS-FA' : 'PROA7-FA';
  const sku = version(named[0]);
  if (row.model && (!/^(?:(?:first alert|honeywell|resideo) )?(?:qc-)?pro[ -]?a[ -]?7(?:[ -]?plus|\+)?(?:-fa)?(?: (?:alarm )?panel)?$/i.test(row.model.trim()) ||
      version(row.model) !== sku)) return null;

  const order = /\b(?:install|provide|supply|include|add|buy|order|quote|we(?:'ll| will| are going to|'re going to) (?:do|use|get)|let's (?:do|use))\b/i;
  // A direct request can name the panel without using an install verb.
  // Require the product as the object, so "need information about" does
  // not place an order. Ownership, alternatives and withdrawals still win.
  const selects = (s: string) => {
    const before = plain(s).split(proSeries, 1)[0];
    return /\b(?:(?:i|we) (?:want|need)|put(?: in)?|set up|place) (?:(?:an?|the|1) )?(?:new )?(?:(?:first alert|honeywell|resideo) )?(?:qc-)?$/.test(before);
  };
  const clear = (s: string) => {
    const text = plain(s);
    return !veto.test(text) && !retained.test(text) && !withdrawn.test(text) &&
      !/\b(?:[2-9]|\d{2,}|each|multiple|alternative|another|instead|previous|upgrade from)\b/.test(text);
  };
  if (!named.every(s => version(s) === sku && clear(s) && !proSeries.test(s.replace(proSeries,'')))) return null;
  // A model and the instruction to install it may be separate statements.
  const quote = named.find(s => order.test(s) || selects(s)) ?? named.find(s =>
    /\bwe do\b/i.test(s) && citations.some(c => order.test(c) && clear(c) &&
      /\b(?:an?|one|the) (?:alarm )?panel\b/i.test(c) &&
      sentences.indexOf(c) > sentences.indexOf(s) && sentences.indexOf(c) - sentences.indexOf(s) <= 6));
  if (!quote || sentences.slice(sentences.indexOf(quote)+1).some((s, index) =>
    (proSeries.test(s) && version(s) !== sku) ||
    ((/\b(?:panel|alarm)\b/i.test(s) || (index < 2 && /\b(?:that|it)\b/i.test(s))) && withdrawn.test(plain(s))))) return null;
  return { sku, quote };
}

// Protecting a connection does not mean retaining the box. Preserve every
// other word, including any separate instruction to keep existing hardware.
export function cameraMountIntent(s: string) {
  return s.replace(/\bkeep (?:the )?(?:connections?|connectors?|wiring|cables?) (?:dry|protected|out of (?:the )?(?:rain|weather))\b/gi, 'protect connections');
}

// A color must belong to the box, not a wall, door or camera in the room.
export function junctionSku(text: string) {
  const s = cameraMountIntent(plain(text));
  if (veto.test(s) || retained.test(s) || withdrawn.test(s) || /\b(?:compact|mini|reader|door ?bell|direct mount)\b/.test(s)) return null;
  if (/\bwhite\b/.test(s) && /\bblack\b/.test(s)) return null;
  const codes = [...s.matchAll(/\buacc[ -]camera[ -]jb[ -]([wb])\b/g)].map(m => m[1]);
  if (codes.length) {
    if (new Set(codes).size !== 1 || (codes[0] === 'b' ? /\bwhite\b/ : /\bblack\b/).test(s)) return null;
    return 'UACC-Camera-JB-' + codes[0].toUpperCase();
  }
  const color = /\b(black|white) (?:full[ -]size |uni[ -]?fi |camera )*(?:junction |camera )box(?:es)?\b/.exec(s)?.[1];
  return color ? 'UACC-Camera-JB-' + color[0].toUpperCase() : null;
}

// Distributive wording ("one above each of four doors") describes four
// purchases. A view covering four doors or a camera's generation does not.
function orderCount(order: string, row: Requirement, subject: RegExp) {
  const count = unitsForRoom(order, row.room,
    /\b(an?|\d{1,2}) (?:new |replacement |wireless |black |white |full[ -]size )*(?:uni[ -]?fi|g6|watt[ -]?box|resideo|honeywell|pro[ -]?series|prosix\w*)\b/g,
    subject);
  if (count === null || !['camera', 'contact', 'junction'].includes(row.role)) return count;
  const each = /\b(?:at|over|above|in|on|by|outside|inside|behind|under|for|next to) each of (?:the |our |these |those )?(\d{1,2}) (?:\w+ ){0,2}(?:bays|doors|windows|entrances|openings|gates|cameras)\b/.exec(order);
  const both = row.role === 'junction' && /\b(?:at|for|on|behind|under|above) both (?:\w+ ){0,3}cameras\b/.test(order);
  if (!each && !both) return count;
  if (count !== undefined && count !== 1) return null;
  return each ? Number(each[1]) : 2;
}

// A proposal for one box at each camera can inherit a location and count
// only from the immediately preceding camera order. Require a separate
// cited instruction approving those boxes, even for an unnamed item.
function acceptedBoxOffer(row: Requirement, quote: string, sentences: string[], transcript?: string) {
  const i = sentences.indexOf(quote);
  if (i < 0 || i !== sentences.lastIndexOf(quote) || !row.cites.includes(i + 1) ||
      !row.cites.includes(i + 2) || !row.quantity) return false;
  const offer = cameraMountIntent(plain(quote));
  const reply = sentences[i + 1] ?? '';
  const consent = /^(?:(?:(?:yes|okay|sure)[, ]+)?(?:please )?(?:include|add|order|supply|install|quote)|yes to) (?:the|those|these) (?:matching |camera |junction )*(box(?:es)?)(?: too| as well)?[.! ]*$/.exec(plain(reply));
  if (!consent || (consent[1] === 'box') !== (row.quantity === 1) ||
      /^(?:installer|integrator|designer|estimator|ben|protech):/i.test(reply) ||
      /\b(?:your|their|our|used|supplied|provided|owned|separately|instead|extra)\b/.test(offer)) return false;
  const qty = orderCount(offer, row, device.junction);
  if (/\b1 (?:for|under|behind|at|above|on) each camera\b/.test(offer)) {
    const cameras = plain(sentences[i - 1] ?? '');
    if (!row.cites.includes(i) || !device.camera.test(cameras) || !verifiedLocation(row.room, cameras) ||
        orderVeto(cameras) || veto.test(cameras) || retained.test(cameras) || withdrawn.test(cameras) ||
        orderCount(cameras, row, device.camera) !== row.quantity || (qty !== undefined && qty !== row.quantity) ||
        (/\b(?:in|at|for|under|behind|on|above) (?!each camera\b)/.test(offer) && !verifiedLocation(row.room, offer)))
      return false;
  } else if (!verifiedLocation(row.room, offer) || qty === null || (qty ?? 1) !== row.quantity) return false;
  let later = sentences.slice(i + 2);
  if (transcript !== undefined) {
    // Filtering private details must neither create assent nor lose a veto.
    const at = transcript.indexOf(quote);
    const after = transcript.slice(at + quote.length).trimStart().replace(/^Speaker\s*\d+\s*:\s*/i, '');
    if (selfApproval(transcript, quote, reply) || !after.startsWith(reply)) return false;
    later = after.slice(reply.length).trim().split(/\r?\n|(?<=[.!?])\s+/).filter(Boolean);
  }
  return !later.some((raw, offset) => {
    const s = plain(raw);
    if (/\bthe (?:camera |junction )*box(?:es)? in the \w+/.test(s) && !verifiedLocation(row.room, s)) return false;
    const subject = /\b(?:(?:junction|camera|those|these|the|that|this|\d+) box(?:es)?|direct mount\w*)\b/.test(s) ||
      (!offset && /\b(?:(?:want|need|buy|supply|order|include|provide|skip|cancel|leave|own|bought) (?:it|that|them|those|these)|never mind)\b/.test(s));
    return subject && (orderVeto(s) || withdrawn.test(s) || retained.test(s) ||
      /\b(?:no|reuse|direct mount\w*|leave .+ out|never mind|instead|by others|decided against|do not include|(?:we|i)(?:'ll| will) buy)\b/.test(s));
  });
}

export function orderedCameraBox(row: Requirement & { quote: string }, sentences: string[], transcript: string) {
  const sku = junctionSku(row.quote);
  if (!sku || !/\b(?:we|i) can\b/i.test(row.quote)) return sku;
  return acceptedBoxOffer(row, row.quote, sentences, transcript) ? sku : null;
}

// A monitoring goal can depend on an event. Only separate the reason
// from a following direct command. Keep conditions on the purchase itself.
export function cameraInstruction(text: string) {
  const s = text.replace(/^[^:]{1,32}:\s*/, '').trim();
  const event = /^(if .{2,95}\b(?:i|we) (?:need|want) to (?:see|record|capture|watch)\b.{0,42}\bso )((?:put|install|add|supply|place) .+)$/i.exec(s);
  if (!event || /\?|\b(?:budget|cost|price|approv\w*|permission|depends?|power|wiring|available|possible|works?|can|fits?|camera|turret)\b/i.test(event[1])) return text;
  return event[2];
}

function purchase(row: Requirement, product: DraftLine, quote: string, sentences: string[]) {
  if (!Object.hasOwn(device, row.role)) return;
  const subject = device[row.role as keyof typeof device];
  const speech = plain(row.role === 'camera' ? cameraInstruction(quote) : row.role === 'junction' ? cameraMountIntent(quote) : quote);
  if (row.role === 'junction' && /\b(?:we|i) can\b/.test(speech) && acceptedBoxOffer(row, quote, sentences)) {
    if (junctionSku(quote) !== product.sku || !matchesDesignation(row.model, product, quote)) return;
    return { quote, count: row.quantity };
  }
  const atRack = row.role === 'power' && /^rack$/i.test(row.room) && /\brack\b/.test(speech);
  if (!subject.test(speech) || (!atRack && !verifiedLocation(row.room, speech)) || veto.test(speech) ||
      withdrawnPurchase(product, [quote], row.room, sentences)) return;
  const replacement = /\breplace\b[^.!?]*?\bwith (.+)/.exec(speech);
  const order = replacement?.[1] ?? speech;
  if (retained.test(order) || withdrawn.test(order)) return;
  if (row.role === 'alarm' && /\bpro[ -]?a[ -]?7\b(?![ -]?(?:plus\b|\+))/.test(order)) return;
  if (!replacement && !revised.test(order) && !/\b(?:install|supply|put|provide|include|order|add|need|want|quote|get|use|place|give (?:me|us))\b/.test(speech)) return;
  const i = sentences.indexOf(quote);
  if (i < 0) return;
  // "We can supply ..." needs assent. A reason following a direct
  // order ("... so I can see the door") is not a tentative offer.
  if (/\bcan\b/.test(speech.split(/\bso (?:that )?(?:i|we|they|you) can\b/)[0])) {
    const next = plain(sentences[i + 1] ?? '');
    if (!row.cites.includes(i + 2) || !/^(?:yes|agreed|approved|go ahead)\b/.test(next) ||
        !subject.test(next) || veto.test(next)) return;
  }
  let model = row.model;
  if (row.role === 'camera') {
    if (!/\bg[ -]?6[ -]turrets?\b/.test(order) || /\b(?:pro|black|bullet|dome|ring|instant)\b/.test(order)) return;
  } else if (row.role === 'junction') {
    if (junctionSku(order) !== product.sku) return;
    // The full-size camera box is the standard part, distinct from a Mini.
    if (/\bfull[ -]size\b/.test(order)) model = model.replace(/\bfull[ -]size\b/i, '');
  } else if (row.role === 'power') {
    const series = /\bwatt[ -]?box (?:series )?(\d{3})\b/.exec(order);
    const outlets = /\b(6|12)[ -]outlets?\b/.exec(order)?.[1];
    if (!outlets || !product.sku.endsWith('-' + outlets) || (series && series[1] !== '800')) return;
  } else if (row.role === 'cellular') {
    if (!/\b(?:at&t|prolte-a2)\b/.test(order) || /\b(?:verizon|t-mobile|poor|prolte-v)\b/.test(order)) return;
  } else if (!/\b(?:resideo|honeywell|pro[ -]?series|pro[ -]?a[ -]?7(?:plus)?|prosix\w*)\b/.test(order) ||
      /\b(?:wired|recessed|outdoor|qolsys|ring|dsc|adt)\b/.test(order)) return;
  if (!matchesDesignation(model, product, order)) return;
  const count = orderCount(order, row, subject);
  if (count === null || count === 0) return;
  const change = revised.exec(order);
  if (change) {
    const target = order.slice(change.index);
    if (count !== Number(change[1]) || !subject.test(target) || !verifiedLocation(row.room, target) ||
        /\b(?:and|plus|another|additional|more|instead of)\b/.test(target)) return;
  }
  if (sentences.slice(i + 1).some((s, offset) => {
    const tail = plain(s);
    if (!offset && /\b(?:scratch that|never mind|cancel that|leave (?:it|those) out)\b/.test(tail)) return true;
    if ((!withdrawn.test(tail) && !revised.test(tail)) || !subject.test(tail)) return false;
    return verifiedLocation(row.room, s) || !/\b(?:in|at|for|by) (?:the )?\w+/.test(tail);
  })) return;
  return { quote, count };
}

// A count change must name the device and its room in the revised order.
// The model's count alone can neither authorize nor override a purchase.
export function standardOrder(row: Requirement, product: DraftLine, asserted: string[], sentences: string[]) {
  if (row.state !== 'include' || !Object.hasOwn(device, row.role)) return;
  const subject = device[row.role as keyof typeof device];
  const candidates = new Set(asserted);
  // A citation may end at the first takeoff. One later explicit revision
  // of this device in this room can supersede it, even when uncited.
  const start = sentences.findIndex(s => candidates.has(s) && subject.test(plain(s)));
  if (start < 0) return;
  const changes = sentences.slice(start + 1).filter(s =>
    revised.test(plain(s)) && subject.test(plain(s)) && verifiedLocation(row.room, s));
  if (changes.length > 1) return;
  if (changes.length) {
    const after = sentences.slice(sentences.lastIndexOf(changes[0]) + 1);
    if (after.some(s => subject.test(plain(s)) && verifiedLocation(row.room, s) &&
      /\b(?:order|add|include|provide|supply|install|quote|keep|reuse|instead)\b/.test(plain(s)))) return;
    candidates.add(changes[0]);
  }
  const orders = [...candidates].map(quote => purchase(row, product, quote, sentences)).filter(o => !!o);
  if (orders.length !== 1) return;
  const { quote, count } = orders[0];
  if (count && revised.test(plain(quote))) return { quote, quantity: count };
  if ((count ?? 1) === (row.quantity ?? 1)) return { quote, quantity: row.quantity };
}
