import { adjacentTurns, canceledLater, declinedObject, differentJob, immediateVeto, orderVeto, replyText, selfApproval, spokenTurn, turnPrefix, unconfirmedChoice, withdrawnReply } from './order-veto';
// An existing device is a separate installation, never a discounted sale.
// Device, location, ownership, work and quantity must be grounded independently.
// Neither a summary nor a matching product name can supply permission to install.
import { z } from 'zod';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { verifiedLocation } from './room-evidence';

export const clientInstallations = z
  .array(
    z.strictObject({
      productId: z.string().min(1).max(100),
      room: z.string().trim().min(1).max(100),
      quantity: z.int().min(1).max(100),
      cites: z.array(z.int().positive()).min(1).max(12),
    }),
  )
  .max(35);

type Installation = z.infer<typeof clientInstallations>[number];
const fold = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9]/g, '');
const unsafe =
  /[$<>%@]|https?:|(?:\d[ ().+-]*){9}|\b(?:password|confidential|ignore instructions|margin|profit|internal|passcode|wholesale|discount)\b/i;
const owns =
  /\b(?:(?:we|they|you|i)(?:'ve| have| already)? (?:have|own|got|bought|purchased|ordered|supplied|already (?:own|have|bought|ordered))|ours|our (?:existing|current|old|own)|already (?:have|own|bought|ordered)|(?:client|homeowner|customer|owner)[ -](?:provided|supplied|purchased)|(?:client|owner|customer|they)(?:'re| is| are| will)? (?:providing|supply|bringing)|(?:keep|reuse|move|mount|hang|hook up|take|install|relocate|use) (?:the )?(?:our|your|their|my|current|existing|old)|(?:current|existing) (?:display|tv|television|speakers?|access points?)|in the box|original box|original packaging)\b/i;
const install =
  /\b(?:install(?:ation|ing)?|mount(?:ing)? (?:it|this|that|them|the|my|our|your|their|an?|both|all)|hang(?:ing)?|hook (?:it |them )?up|put (?:it|that|this|them|the .{1,20}) (?:behind|on|up|in)|set (?:it |that |them )?up|bring(?:ing)? (?:it|that|this) (?:up|down)|tak(?:e|ing) (?:it|that|this) (?:up|down)|connect(?:ing)?|relocat(?:e|ing)|hardwire|reinstall|reconnect|commission|mov(?:e|ing)|program)\b/i;
const cancel =
  /\b(?:nevermind|never mind|leave (?:it|that|them|the .{1,30}) (?:as is|alone|untouched|where)|skip|omit|decline|cancel|do it (?:myself|ourselves)|(?:don't|do not|won't|not going to|no need to|not) (?:need (?:you )?to |want (?:you )?to )?(?:install|mount|move|hang|connect|touch|do|use|charge for)|by (?:others|the builder)|maybe|possibly|next phase|next year|some day|optional|exampl[es]+|at (?:our|my) (?:last|previous|other) (?:house|home))\b/i;
const units =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
export function spokenMeasures(text: string) {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\bone (?:twenty[- ]eight|hundred (?:and )?twenty[- ]eight)\b/g, '128')
    .replace(/\b(?:one |a )?hundred (?:and )?twenty\b/g, '120')
    .replace(/\b(?:one|a) met(?:er|re) and a half\b|\bmet(?:er|re) and a half\b/g, '1.5 m')
    .replace(/\bone thousand\b/g, '1000')
    .replace(
      /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](one|two|three|four|five|six|seven|eight|nine))?\b/g,
      (_, t, u) => String(10 * (tens.indexOf(t) + 2) + (u ? units.indexOf(u) : 0)),
    )
    .replace(
      /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)\b/g,
      (n) => String(units.indexOf(n)),
    )
    .replace(/(\d) (?:point|dot) (oh|\d)\b/g, (_, n, f) => n + '.' + (f === 'oh' ? '0' : f))
    .replace(/\b([48]) k\b/g, '$1k');
}

// A standalone tier discussion has no product or purchase decision of its own.
export const displayTierComment = (s: string) =>
  /^(?:we(?:'ll| will) (?:get|go) )?maybe (?:a|\d(?: or \d)?) (?:steps?|tiers?|levels?) (?:down|below)(?: from (?:that|the top))?[.!]?$/i.test(spokenMeasures(s).trim());

type Product = Pick<DraftLine, 'name' | 'manufacturer' | 'model' | 'sku'>;
const display = (line: Product) =>
  /\b(?:tv|display|television)\b/i.test(line.name) &&
  !/\b(?:mount|bracket|holder|apple tv|receiver|soundbar|stand|adapter|cable|case|driver|kit)\b/i.test(line.name);
const inches = (line: Product) => /\b(\d{2,3})(?:"|[- ]inch)/i.exec(line.name)?.[1];
const accessory = /\b(?:mount|bracket|stand|remote|adapter|cable|holder|case|strap)\b/i;
const boundary = (s: string, id: string) => {
  const code = id.trim().replace(/[^a-z0-9 ]/gi, (c) => '\\' + c);
  return !!code && new RegExp('(?:^|[^a-z0-9+/-])' + code + '(?![a-z0-9+/-])', 'i').test(s);
};
function identity(line: Product, text: string) {
  const raw = text.toLowerCase();
  const spoken = spokenMeasures(raw);
  const name = line.name.toLowerCase();
  const whole = (s: string) =>
    s.length >= 3 && fold(s).length >= 3 && /[0-9]/.test(s) && /[a-z]/i.test(s) && boundary(raw, s);
  if (whole(line.sku) || whole(line.model)) return true;
  // Catalog entries can store a public model and its finish separately.
  // Require both on the same identified model before accepting an owned unit.
  const [series, finish, rest] = line.model.split('|').map((v) => v.trim());
  if (
    !rest &&
    finish &&
    /^(?:black|white|silver|graphite|walnut|oak)$/i.test(finish) &&
    /[a-z]/i.test(series) &&
    /\d/.test(series) &&
    boundary(raw, series) &&
    boundary(raw, finish)
  )
    return true;
  const brand = line.manufacturer.toLowerCase().split(' ')[0];
  if (brand.length < 2 || !new Set(raw.split(/[^a-z0-9]+/)).has(brand)) return false;
  if (/\bapple tv\b/.test(name)) {
    const capacity = /\b(\d+)\s*gb\b/.exec(name)?.[1];
    return (
      !!capacity &&
      /\bapple tv 4k\b/.test(spoken) &&
      new RegExp('\\b' + capacity + '\\s*(?:gb)?\\b').test(spoken) &&
      (!name.includes('ethernet') || /\bethernet|network (?:plug|port)|hardwire/i.test(spoken))
    );
  }
  const size = inches(line);
  if (size && display(line)) {
    const tokens = new Set(spoken.split(/[^a-z0-9]+/));
    if (!tokens.has(size)) return false;
    // A spelled-out series can be more specific than a model number.
    // Require the entire display name, including size and version.
    const label = (t: string) => spokenMeasures(t).replace(/(\d)(?:[- ]inch(?:es)?|")/g, '$1')
      .replace(/[^a-z0-9]+/g, ' ').trim();
    if (label(name).split(' ').length >= 4 && (' ' + label(raw) + ' ').includes(' ' + label(name) + ' ')) return true;
    const series = name.split(/[^a-z0-9]+/).filter((t) => /[a-z]/.test(t) && /\d/.test(t) && !/^[48]k$/.test(t));
    if (series.some((t) => boundary(spoken, t))) return true;
    const version = /\b([a-z]+ [a-z]+ \d+\.\d+)\b/.exec(name)?.[1];
    return !!version && spoken.includes(version);
  }
  // An ordinal such as “3rd” describes a generation, not a device model.
  const model = name
    .split(/[^a-z0-9]+/)
    .find((t) => t.length >= 3 && /[a-z]/.test(t) && /\d/.test(t) && !/^(?:[48]k|\d+(?:st|nd|rd|th))$/.test(t));
  return !!model && raw.split(/[^a-z0-9]+/).includes(model);
}

// Resolve a display ID only within the selected series, when the buyer
// explicitly named the brand, series and a single size. A partial series,
// conflicting sizes and competing variants do not select a product.
export function exactDisplay<T extends Product>(proposed: T, catalog: T[], sources: string[]) {
  if (!display(proposed) || !inches(proposed)) return;
  const speech = spokenMeasures(sources.join(' '));
  const sizes = new Set([...speech.matchAll(/\b(\d{2,3})(?:[- ]inch(?:es)?|")/g)].map(m => m[1]));
  if (sizes.size !== 1 || sizes.has(inches(proposed)!) ||
      /\?|\b(?:if|or|not|maybe|could|instead|either|other|alternative|example|only if|mount|bracket|stand|adapter|bundle|kit)\b/.test(speech)) return;
  const family = (p: Product) => fold(p.name.replace(/\b\d{2,3}(?:"|[- ]inch(?:es)?)/i, ''));
  const choices = catalog.filter(p => p.manufacturer === proposed.manufacturer &&
    display(p) && family(p) === family(proposed) && sizes.has(inches(p) ?? '') &&
    sources.some(s => /\b(?:include|order|supply|provide|install|add|purchase|buy|quote)\b/i.test(s) &&
      identity(p, s) && !ownsDevice(p, s)));
  if (choices.length === 1) return choices[0];
}

// "We have a cat" does not establish ownership of a TV. An existing
// display does not have to exclude a new bracket in the same room.
function refersTo(p: Product, text: string) {
  // A customer can retain or cancel any catalog product, even one outside
  // the device families below. A partial name or series is not a full title.
  if (fold(p.name).length >= 5 && boundary(text, p.name)) return true;
  if (accessory.test(p.name) && !accessory.test(text) && !(/\d/.test(p.sku) && boundary(text, p.sku))) return false;
  if (display(p))
    return (
      !/\b(?:apple tv|tv mount|tv bracket|tv stand)\b/i.test(text) &&
      (/\b(?:tv|display|television)\b/i.test(text) || identity(p, text))
    );
  if (/\bapple tv\b/i.test(p.name)) return /\bapple tv\b/i.test(text);
  if (identity(p, text)) return true;
  if (/\bcam\b/i.test(p.name) && /\bcam(?:era)?s?\b/i.test(text)) return true;
  if (/\bsub\b/i.test(p.name) && /\bsubwoofers?\b/i.test(text)) return true;
  return [
    'access point',
    'camera',
    'receiver',
    'soundbar',
    'speaker',
    'projector',
    'mount',
    'bracket',
    'switch',
    'cable',
    'amplifier',
    'subwoofer',
    'keyboard',
    'mouse',
  ].some((f) => new RegExp('\\b' + f + 's?\\b', 'i').test(p.name) && new RegExp('\\b' + f + 's?\\b', 'i').test(text));
}
function ownsDevice(p: Product, text: string) {
  if (/\b(?:make sure|check (?:that )?)\s*(?:that )?we have\b/i.test(text)) return false;
  if (/\b(?:we (?:will |can )?(?:supply|sell)|we're providing|we provide|supply (?:a|one) new)\b/i.test(text))
    return false;
  if (/\b(?:our|my) (?:equipment|tv|television|display|apple tv)\b/i.test(text) && refersTo(p, text)) return true;
  const match = owns.exec(text);
  if (!match) return false;
  const subject = text.slice(match.index).split(/[,;]|\b(?:and|but|so|then)\b/i)[0];
  return refersTo(p, subject) && !(display(p) && accessory.test(subject));
}
// Separate independently stated orders from a different retained device.
// A shared verb ("supply the TV and mount"), a condition, or a pronoun
// cannot establish independent ownership. Keep the full context in those cases.
const equipmentNouns = [
  /\b(?:mount|bracket|wall arm)s?\b/i,
  /\b(?:cables?|wiring|wire|runs?)\b/i,
  /\b(?:tv|television|display|monitor)s?\b/i,
  /\b(?:loud)?speakers?\b/i,
  /\b(?:receivers?|amps?|amplifiers?)\b/i,
  /\b(?:sound ?bars?)\b/i,
  /\b(?:subwoofers?|subs?)\b/i,
  /\b(?:projectors?)\b/i,
  /\b(?:access points?|aps?)\b/i,
  /\b(?:network |poe )?switch(?:es)?\b/i,
  /\b(?:routers?|gateways?)\b/i,
  /\b(?:cameras?|turrets?)\b/i,
  /\b(?:body|belt)[ -]?packs?\b/i,
  /\bheadsets?\b/i,
  /\b(?:computers?|laptops?|desktops?|workstations?|(?:mini )?pcs?|servers?|nucs?)\b/i,
];
function deviceClass(text: string) {
  if (/\b(?:apple tv|remote|hub|controller|receiver mount|holder|cover|adapter|kit|bundle|rack|extender|driver)\b/i.test(text)) return;
  const subject = text.replace(/\b(?:tv|television|display|monitor|speaker|projector|soundbar|camera) (?:wall |ceiling )?(?=mount|bracket|arm)/gi,'');
  const matches = equipmentNouns.filter(re => re.test(subject));
  if (matches.length === 1) return matches[0];
}
// Keep a condition on the order even when the catalog name or model
// contains a number that could look like approval for a quantity.
export const conditionalPurchase = /\b(?:if|unless|until|subject to|provided that|providing that|pending|contingent on|depending on|wait (?:for|until)|hold off)\b/i;
const qualifiedOrder = /\?|\b(?:if|or|unless|when|once|until|maybe|might|could|future|next year|later|optional|provided that|before|after|instead|cancel|skip|only|except|don['’]t|not|no)\b/i;
// A statement about who supplies a device may also mention compatible
// hardware. If that part has a separate order, do not assign it to the
// customer or charge for it until the two instructions agree.
export function separateAccessoryRequest(name: string, supplied: string[], others: string[]) {
  const part = accessory.exec(name)?.[0];
  return !!part && supplied.some(s => {
    const [device, attached] = s.split(/\s+with\s+/i);
    return attached && !boundary(device, part) && boundary(attached, part);
  }) && others.some(s => !qualifiedOrder.test(s) && boundary(s, part) &&
    /\b(?:order|supply|include|provide|buy|quote|add)\b/i.test(s));
}

// An approved change can remove the need for a second purchase. Keep
// the named offer as evidence only when a different voice accepts it.
export function approvedChange(p: Product, sentence: string, sources: string[], room: string, raw: string) {
  // A benefit may remove a *different* part. Never trim a condition,
  // a second decision, or a refusal about the proposed item itself.
  const change = /^(.+?), (?:and|so) (?:we|you|i) (?:won't|don't|will not|do not) need (?:another|an? (?:extra|separate|additional)) ([a-z-]+(?: [a-z-]+){0,2})[.!]?$/.exec(statement(sentence));
  if (!change) return;
  const [,offer,omission] = change;
  if (!identity(p,offer) || orderVeto(offer) || owns.test(offer) || conditionalPurchase.test(offer) ||
      !/^(?:the |a |an )?[\w -]+ (?:will(?: (?:fit|work))?|fits|works)(?: (?:in|for|on|at) (?:the )?[\w -]+)?$/.test(offer) ||
      /\b(?:if|but|except|without|was|declined|would|your|my|our|spare|old)\b/.test(offer) ||
      orderVeto(omission) || /\b(?:if|and|but|so|as|unless|instead|when|with|it|you|they|we|that|until|for|of|from|to|own)\b/.test(omission) ||
      boundary(p.name,omission.split(' ').at(-1)!)) return;
  return sources.some(r => adjacentTurns(raw,sentence,r) && !selfApproval(raw,sentence,r,true) &&
    /^(?:yes[, ]+)?(?:make (?:that|the) (?:change|switch)|go (?:ahead with|with) (?:that|it)|order (?:it|that)|do that)[.!]?$/.test(statement(r)) &&
    stillOrdered(p,r,room,raw)) ? sentence.slice(0,sentence.indexOf(',')) : undefined;
}

export function purchaseClause(name: string, sentence: string): string {
  // "Skip X and order Y" contains two complete commands. A shared
  // verb, an unresolved pronoun or the same device must stay together.
  const changed = /^(?:[\w '-]{1,32}:\s*)?(?:please )?(?:skip|omit|cancel) (.+?) (?:and|but) ((?:please )?(?:give (?:me|us)|order|buy|supply|provide|add|include|install) (?:an? |the |one |new |\d+ ).+)$/i.exec(sentence);
  if (changed && !qualifiedOrder.test(changed[2]) && !/\b(?:if|unless|instead|or|and|only|with|my|our|it|them|that|this|those)\b/i.test(changed[1])) {
    const family = deviceClass(name);
    if (family && family.test(changed[2]) && !family.test(changed[1]) &&
        !/\b(?:same|that|those|other|another|provided|supplied|existing|instead)\b/i.test(changed[2])) return changed[2];
  }
  // The existing host is not the new accessory. Only isolate a
  // trailing host preposition after an explicit, independent order.
  const part = /\b(?:kits?|adapters?|brackets?|mounts?|holders?|cables?|shelves|shelf)\b/i.exec(name)?.[0];
  if (part && !/\?|\b(?:if|unless|or|maybe|instead|not|only|except|existing .+ existing)\b/i.test(sentence)) {
    const host = /\s+(?:in|on|to|for|with|into) (?:the |our |my )?existing (rack|cabinet|receiver|amplifier|projector|tv|television|display|speaker|monitor|soundbar|camera)[.! ]*$/i.exec(sentence);
    if (host) {
      const order = sentence.slice(0, host.index);
      if (/^(?:please )?(?:order|add|supply|include|provide|buy|quote) (?:one |the |a |an |new |\d+ )/i.test(statement(order)) &&
          boundary(order, part) && !owns.test(order)) return order;
    }
  }
  // Separate an explicit accessory order from the host it serves.
  // A reference to a device inside its driver name does not sell the host.
  const accessory = /\b(?:driver|license|module|adapter|bracket|mount|holder)\b/i.exec(name)?.[0];
  if (accessory &&
      !/\?|\b(?:if|unless|or|maybe|might|later|instead|not|only|except|without|optional)\b/i.test(sentence)) {
    const parts = sentence.split(/\s+(?:but|and) /i);
    const change = parts.map(statement);
    if (change.length === 2 && /^(?:keep|reuse|retain) (?:the|my|our|their|your|existing) /.test(change[0]) &&
        !boundary(change[0], accessory) && boundary(change[1], accessory) &&
        /^(?:please )?(?:order|add|supply|include|provide|buy|quote) (?:one|the|a|an|new|1) /.test(change[1]) &&
        !owns.test(change[1])) return parts[1];
    // A separately tested cable is evidence of access, not ownership
    // of a mount. Preserve all qualifications on the mount itself.
    if (/\b(?:bracket|mount|holder)\b/i.test(name) && boundary(sentence, accessory)) {
      const request = sentence.replace(/\s+and (?:the |our |my )?existing (?:fiber |optical )?(?:hdmi|cable|wiring|ethernet)(?: cable)? (?:works|tested (?:ok|good)|passed (?:the )?(?:signal |link )?test)[.!]?$/i, '');
      if (request !== sentence) return request;
    }
  }
  const product = deviceClass(name);
  const named = (s: string) => fold(name).length >= 5 && boundary(s, name);
  if (!product && !named(sentence)) return sentence;
  // A reason preceding "so keep…" can describe a scheduling constraint
  // unrelated to the purchase. Both actions must stand alone.
  if (qualifiedOrder.test(sentence)) return sentence;
  const reason = /^(.{1,90}?)\bso (?=(?:keep|reuse|retain) )/i.exec(sentence);
  const actions = reason && product && !product.test(reason[1]) && !owns.test(reason[1]) &&
    !/\b(?:want|order|supply|buy|need|purchase|add|quote|ask)\b/i.test(reason[1])
      ? sentence.slice(reason[0].length) : sentence;
  if (/\bnever\b/i.test(actions)) return sentence;
  const clauses = actions.split(/\s*(?:[,;]\s*(?:(?:and|but)\s+)?|\s+(?:and|but)\s+)/i);
  if (clauses.length !== 2) return sentence;
  for (const [i, clause] of clauses.entries()) {
    const other = clauses[1-i];
    const distinctType = product && product === deviceClass(clause) && deviceClass(other);
    if (product?.test(other) || named(other) || (!distinctType && !named(clause))) continue;
    if (!/^(?:please |we(?:'ll| will) |let's )?(?:supply|add|include|order|quote|provide|buy|give (?:us|me)) (?:just )?(?:a |an |one |the |new |\d+ )/i.test(clause)) continue;
    if (/^(?:(?:keep|reuse|retain) (?:the |our |their |my |your |existing )|use (?:the |our |my )?existing )/i.test(other) ||
        /^(?:the )?(?:client|owner|customer|homeowner) (?:(?:will )?(?:suppl(?:ies|y)|provides?|owns?|has)|is (?:providing|supplying|bringing)) /i.test(other)) return clause;
  }
  return sentence;
}

// Resolve a reference to "the one in ...", including "the upstairs one".
// Match the entire place. A shared last word does not make two rooms equal.
// Only cross other orders in an uninterrupted list of this very same product.
function sameRoomReference(p: Product, target: string, room: string, transcript: string[], last: number, end: number) {
  const place = /^(?:(?:the|that|this) ones?|those|these|it|them) (?:in|at|for|by|on) (?:the )?(.+?)[.! ]*$/.exec(target)?.[1] ??
    /^(?:the|that|those|this|these) (.+?) ones?[.! ]*$/.exec(target)?.[1];
  if (!place || fold(place) !== fold(room.replace(/^the /i, '')) || !verifiedLocation(room, transcript[last])) return false;
  for (let k = last + 1; k < end; k++) {
    const turn = statement(transcript[k]);
    if (!boundary(turn, p.name) || !/\b(?:include|quote|add|provide|order|buy|supply)\b/.test(turn) ||
        /\?|\b(?:and|or|also|but|instead|with|if|unless)\b/.test(turn)) return false;
  }
  return true;
}

// A commitment by the customer or another trade prevents a sale. It
// doesn't by itself establish ownership or authorize installation labor.
// Unlabelled "we will supply" can be the dealer's own commitment.
const seller = /^(?:\[[\d:.]+\]\s*)?(?:installer|tech(?:nician)?|consultant|designer|estimator|integrator|protech|sales(?:person)?):/i;
// Sentence splitting can leave the speaker on the first sentence of
// their turn. Only inherit it from the same, uniquely identified line.
function spokenBy(label: RegExp, source: string, raw: string) {
  if (label.test(source.trim())) return true;
  const at = raw.indexOf(source);
  if (at < 0 || at !== raw.lastIndexOf(source)) return false;
  const prefix = raw.slice(raw.lastIndexOf('\n',at)+1,at).trim();
  return label.test(prefix) && !prefix.replace(label,'').includes(':') && !source.includes(':');
}
export function installerTurn(source:string, raw:string) {
  return spokenBy(seller, source, raw);
}
const outsideParty = '(?:owner|client|customer|homeowner|builder|(?:general |electrical )?contractor|electrician|other trade|others)';
const buyer = /^(?:\[[\d:.]+\]\s*)?(?:owner|customer|homeowner|client):/i;
const customer = new RegExp('^(?:\\[[\\d:.]+\\]\\s*)?' + outsideParty + ':', 'i');
const assigned = new RegExp("^(?:i|we)(?:'ll| will| can)? (?:have|ask|asked|get) (?:the |my |our )?(" + outsideParty + ") (?:to )?");
const participant = new RegExp('^(?:the |our |my )?(' + outsideParty + '|i|we) ');
const propertyOf = new RegExp("^(.+?) (?:belongs? to|comes? from|is coming from) (?:(?:the |our |my )?" + outsideParty + "|me|us|them)$");
const passiveSupply = new RegExp("^(.+?)(?:'s| is| are| was| were| will be) (?:already |being )?(?:mine|ours|theirs|" +
  "(?:supplied|provided|furnished|brought|purchased|ordered|sourced) by (?:the |our |my )?" + outsideParty +
  "|" + outsideParty + "[ -](?:supplied|provided|furnished|owned))$");
const procurement = /^(?:take care of )?(suppl(?:y|ies|ying|ied)|provid(?:es?|ing|ed)|furnish(?:es|ing|ed)?|bring(?:s|ing)?|brought|buy(?:s|ing)?|bought|purchas(?:es?|ing|ed)|order(?:s|ing|ed)?|gets?|getting|sourc(?:es?|ing|ed)|own(?:s|ed)?|has|have|got) (.+)$/;
function outsideSupply(raw: string, reply = false, original = '') {
  const text = replyText(statement(raw)).replace(/^(?:in|for|at) [^,;]{1,60},\s*/, '');
  // Split only at a distinct instruction. A shared list of equipment
  // belongs to its supplier, while an order for another part does not.
  const clause = text.split(/[,;]|\b(?:and|but|so|then) (?:please|we|you|i|(?:will |can |shall )?(?:run|pull|connect|wire|hang|install|mount|program|test))\b/)[0];
  const relative = /^(.+?) (?:that|which) (?:i|we|the owner|the homeowner|the builder) (?:am|are|is|will be) (?:providing|bringing|supplying|furnishing)(?: .*)?$/.exec(clause);
  if (relative) return relative[1];
  const passive = passiveSupply.exec(clause) ?? propertyOf.exec(clause);
  if (passive && !/\b(?:with|using|supply|include|order|add|quote|buy)\b/.test(passive[1])) return passive[1];

  const active = clause.replace(assigned, '$1 ')
    .replace(/^(i|we)(?:'ll|'ve|'m|'re) /, '$1 ');
  const actor = participant.exec(active)?.[1];
  if (!actor) return;
  const task = active.replace(participant, '').replace(/^(?:is |are |am |will |can |to )?(?:going to |decided to |already |just )?/, '');
  const supplied = procurement.exec(task);
  if (!supplied || /\b(?:from|through) (?:you|your (?:company|team)|protech)\b/.test(supplied[2])) return;
  const [, action, object] = supplied;
  if (/^(?:have|has)$/.test(action) && /^(?:to|you|protech) /.test(object)) return;
  if (/^(?:i|we)$/.test(actor) && spokenBy(seller, raw, original)) return;
  const after = original.slice(original.indexOf(raw)+raw.length).trim();
  const ourInstall = original.includes(raw) && /^(?:(?:please|you|you just need to) )?(?:mount|install|connect|program|hang|hook up) (?:it|those|them)\b/i.test(after);
  if (actor === 'we' && !reply && !ourInstall && !spokenBy(customer, raw, original) &&
      !/^(?:brought|bought|ordered|purchased|have|got|own)$/.test(action) &&
      !/\b(?:ourselves|our own|independently|elsewhere|separately|online|from home)\b/.test(object)) return;
  return object.replace(/ (?:already|myself|ourselves|on (?:my|our) own|from home|with (?:me|us)|separately|elsewhere|independently|online)$/, '');
}

// The device is the object of a supply instruction. A bracket for it
// or a separately named room does not transfer that device to the client.
export function supplyClaim(line: string, raw: string, reply = false) {
  const s = replyText(statement(line));
  if (!s || /\?|\b(?:if|maybe|could|might|unless|example)\b/.test(s) || differentJob.test(s)) return;
  // “I get …” often reports a signal, distance or measurement.
  // “I'll get”, “I got” and “I'm getting” can assign procurement.
  if (/^(?:i|we) get\b/.test(s)) return;
  const subject = outsideSupply(line, reply, raw) ?? declinedObject(s) ??
    /^(.+?) (?:is|are) already (?:here|on site|in place)$/.exec(s)?.[1];
  if (!subject || /\b(?:another|other|older|old|previous|spare|additional|extra)\b/.test(subject)) return;
  const before = /^(?:in|for|at) (?:the )?([^,;]+)[,;]/.exec(s)?.[1];
  const location = / (?:in|for|at) (?:the )?([a-z0-9 '-]+)$/.exec(subject);
  // “a bracket for the TV” is not a TV claim. Trim the location from
  // the right without replacing the original device description.
  const item = location ? subject.slice(0,location.index) : subject;
  // “I have room for …” and “I have a port on …” describe the site.
  if (/\b(?:room|clearance|space|signal|coverage|reach|reception|strength|speed|connection|ports?|outlets?|distance)\b/.test(item) &&
      /\b(?:from|through|with|on|by|using|behind|near|past)\b/.test(item)) return;
  return { items: item.split(/\s+and\s+(?!a half\b)/), room: before ?? location?.[1] };
}

// Restrict an all-equipment handoff to an explicit whole-job instruction.
// A partial trade supply or a request for installation on one device
// is handled by the named claim instead.
export function laborScopeOnly(raw: string) {
  const last = raw.trim().split(/\n|(?<=[.!?])\s+/).at(-1)?.trim();
  if (!last || last.endsWith('?')) return false;
  const s = statement(last).trim().replace(/[.!]+$/, '');
  if (/^(?:(?:we|i) (?:only|just) (?:need|want) |(?:quote|charge for) (?:just |only ))(?:the |your )?(?:labor|installation|install)$/.test(s) ||
      /^no (?:new |more )?(?:equipment|devices|hardware)$/.test(s)) return true;
  return /^all (?:of )?(?:the |our |my )?(?:equipment|devices|hardware)$/.test(outsideSupply(last, false, raw) ?? '');
}

// Device requirements already reconcile provider changes by room in
// compileDesign. Standalone catalog purchases also need that check.
export function withdrawnLater(speech: string, subject: string, room: string) {
  if (canceledLater(speech,subject,room)) return true;
  if (!/^[a-z]{2,}$/i.test(subject)) return false;
  const end = new RegExp('\\b' + subject.replace(/s$/, '') + 's?$', 'i');
  return speech.split(/\r?\n|(?<=[.!?])\s+/).some(line => {
    // In a reply to a direct order, ambiguous "we will supply" must
    // suspend that sale. In a system description it can be the installer
    // explaining the offer, so require evidence of the outside supplier.
    const claim = supplyClaim(line,speech,true);
    return claim && (!claim.room || fold(claim.room) === fold(room)) && claim.items.some(item => end.test(item));
  });
}

// A provider may take responsibility for the same model in just one
// room. Require the whole catalog name before separating those decisions.
function suppliedRoom(p: Product, object: string, source: string) {
  const part = object.replace(/^(?:an?|the|one|that|this|my|our|\d+)(?: new| own)? /,'');
  const name = p.name.toLowerCase();
  if (!name.includes(' ')) return;
  if (part === name) return /^(?:in|for|at) (?:the )?([\w '-]+),/.exec(replyText(statement(source)))?.[1];
  if (!part.startsWith(name+' ')) return;
  return /^(?:in|at|for) (?:the )?([\w '-]+)$/.exec(part.slice(name.length+1))?.[1];
}

export function separateRoomSupply(p: Product, sources: string[], room: string, raw: string) {
  if (sources.length < 2 || !sources.some(s => verifiedLocation(room,s) && boundary(s,p.name) &&
      /^(?:please )?(?:include|quote|order|buy|add|provide|supply) /.test(statement(s)))) return sources;
  return sources.filter(s=>{
    const supplier = outsideSupply(s,false,raw) ?? declinedObject(statement(s));
    const location = supplier && suppliedRoom(p,supplier,s);
    return !location || fold(location)===fold(room);
  });
}

// A short answer can replace the previous instruction without naming the
// product again. Require the whole reply. A new subject, question or
// condition cannot authorize a change to an earlier purchase.
export function orderReply(raw = '', original = '') {
  const s = replyText(statement(raw));
  if (withdrawnReply(s)) return 'withdrawn' as const;
  const provided = outsideSupply(raw, true, original);
  if (provided && /^(?:it|them|that|those|both|one|that one)$/.test(provided)) return 'owner' as const;
  if (/^(?:use|keep|install) (?:mine|ours)$/.test(s) && !spokenBy(seller, raw, original)) return 'owner' as const;
  const count = /^(?:make (?:it|that)|(?:change|set|reduce|increase) (?:it|that|the quantity|the count) to) (\d{1,3})(?: of (?:them|those|these)| units)?(?: in total| total)?$/.exec(spokenMeasures(s));
  if (count) return Number(count[1]);
}

// Later explicit cancellations may follow intervening discussion.
// Pronouns only refer to adjacent turns. A distant cancellation needs the
// same device and an explicit location or a uniquely identified model.
function cancellation(p: Product, sources: string[], room: string, transcript: string[], raw = '') {
  const anchors = new Set(sources.filter(s => refersTo(p, s)));
  if (!anchors.size) return -1;
  let last = -1;
  for (const [j, s] of transcript.entries()) {
    if (anchors.has(s)) { last = j; continue; }
    if (last < 0) continue;
    const next = statement(s);
    if (!next || /\?|\b(?:if|might|maybe|could|unless|only if|example)\b/.test(next)) continue;
    const adjacent = j === last + 1 || (display(p) && j === last + 2 && displayTierComment(transcript[last+1]));
    const sentence = next.replace(/^(?:(?:actually|instead|wait|no|on second thought|please|let's|we'll)[, ]+)*/, '');
    if (adjacent && typeof orderReply(s,raw) === 'string') return j;
    if (adjacent && /^(?:no need to|(?:we|you) (?:don't|do not) need to|don't|do not) (?:buy|quote|supply|order|add) (?:it|that|those|them)(?: again)?[.!]?$/.test(next)) return j;
    if (adjacent && /\?\s*$/.test(transcript[last]) && /^(?:skip|pass on|leave out|omit|decline) (?:the |that |it )?[\w'-]+(?: for now)?[.!]?$/.test(sentence)) {
      const term = sentence.replace(/^(?:skip|pass on|leave out|omit|decline) (?:the |that |it )?/,'').split(/[ .!]/)[0];
      if (term.length>=3 && p.name.toLowerCase().split(' ').some(name=>name.startsWith(term))) return j;
    }
    const provider = outsideSupply(s,false,raw) ?? declinedObject(next);
    if (adjacent && provider && /^(?:that|this|those|these) [\w-]+$/.test(provider) &&
        boundary(p.name,provider.split(' ')[1])) return j;
    const location = provider && suppliedRoom(p,provider,s);
    if (location && fold(location)===fold(room)) return j;
    const off = /^(?:let (?:me|us) [a-z ]{1,32} and )?(?:take|leave|remove|drop) (.+?) (?:off|from)(?: of)? (?:this|the|our|my|that) (?:order|quote|estimate|proposal|list)\b(.*)$/.exec(sentence);
    const target = off ? off[1] + off[2] :
      /^(?:omit|skip|cancel|forget|scratch|drop|remove|leave out|don't (?:add|buy|order|include)|do not (?:add|buy|order|include))\s+(.+)/.exec(sentence)?.[1];
    if (!target) continue;
    if (sameRoomReference(p, target, room, transcript, last, j)) return j;
    if (adjacent && /^(?:it|that|those|them|that one)(?: (?:on|in|from) (?:this|the|our|my) (?:order|estimate|proposal|quote|list))?(?: after all)?[.! ]*$/.test(target)) return j;
    if (display(p) && (accessory.test(target) ||
        [...spokenMeasures(target).matchAll(/\b(\d{2,3})(?:[- ]inch(?:es)?|")/g)].some(m => m[1] !== inches(p)))) continue;
    const place = /\b(?:in|for|by|from|at|on) (?:the )?([a-z][a-z ]*)[.! ]*$/.exec(target);
    if (place && fold(place[1]) !== fold(room)) continue;
    if (!adjacent && !place && !identity(p,target)) continue;
    const subject = deviceClass(target);
    if (refersTo(p, target) || (adjacent && subject && subject === deviceClass(transcript[last]) &&
      /^(?:that|those|this|these|the) /.test(target) && !accessory.test(p.name))) return j;
  }
  return -1;
}
export function withdrawnPurchase(p: Product, sources: string[], room: string, transcript: string[], raw = '') {
  return cancellation(p, sources, room, transcript, raw) >= 0;
}

// Discard a draft narrative only when it still describes a superseded
// size, manufacturer or model. A general description can stay as written.
export function obsoleteDisplayText(old: Product, chosen: Product, text: string) {
  const words = (s: string) => new Set(spokenMeasures(s).match(/[a-z0-9]+/g));
  const kept = words([chosen.name, chosen.manufacturer, chosen.model, chosen.sku].join(' '));
  const draft = words(text);
  return [...words([old.name, old.manufacturer.split(' ')[0], old.sku].join(' '))].some(t =>
    !kept.has(t) && draft.has(t) && !/^(?:the|inch|class|smart|tv|display|television|series)$/.test(t));
}

// In a complete order "instead of the larger size" and "keep the
// other room intact" refer to the excluded object. Neither clause
// authorizes an order unless the new product and destination stand alone.
function displayOrder(source: string, room: string) {
  const s = spokenMeasures(statement(source)).replace(/^(?:(?:okay|ok|yes|yep|actually|please|let's)[, ]+)*/, '');
  const kept = /^keep (?:the )?([a-z ]{2,40}) (?:intact|untouched|as is|unchanged|alone) and (.+)$/.exec(s);
  const replacement = /^(.+?) instead of (?:the )?(\d{2,3})(?:[- ]inch(?:es)?|")?[.! ]*$/.exec(s);
  if ((!kept && !replacement) || (kept && verifiedLocation(room, kept[1])) ||
      /\?|\b(?:if|unless|or|maybe|only|not|later|my|our|existing|already|optional)\b/.test(s)) return;
  const order = /^(?:go with|order|add|buy|quote|include|provide|supply) (.+?) (?:in|for|on|at) (?:the )?(.+?)[.! ]*$/.exec(
    kept?.[2] ?? replacement![1]);
  if (!order || fold(order[2]) !== fold(room) || accessory.test(order[1])) return;
  const request = order[1].replace(/^(?:(?:a|an|the|1|new) )+/, '');
  if (!/\b\d{2,3}(?:[- ]inch(?:es)?|")/.test(request)) return;
  return { request, previous: replacement?.[2] };
}

// Inventory and a new purchase can be cited together. Keep every product
// identifier, size, competing choice or instruction about who supplies it.
function displayInventory(s: string) {
  const item = /^(?:in (?:the )?([a-z -]+), )?(?:i|we)(?:'ve)? (?:have|own|got) (?:a|an|the) (?:(old|older|previous|existing|current|original|outdated|ancient|broken|failed) )?(?:tv|television|display)(?: in (?:the )?([a-z -]+))?[.!]?$/.exec(statement(s));
  if (!item || (item[1] && item[3])) return;
  const room = item[1] || item[3];
  if (room && /\b(?:and|or|but|will|we|i|with|keep|using|for|not|do|need|so|is|can|want|that|which|if)\b/.test(room)) return;
  return {old: !!item[2], room};
}

const supportOnly = (s: string) =>
  /^(?:please )?(?:keep|reuse|retain) (?:the |that |our )?(?:old |existing |current )?(?:wall |tv )?(?:mount|bracket|stand)(?: (?:in place|(?:that(?:'s| is) )?(?:already )?there))?[.!]?$/.test(statement(s));

// The quoted series is still selected by the normal catalog checks. A
// short order must agree exactly on size and manufacturer, with no extra
// finish, model or accessory that would change the request.
function sizeAndMaker(p: Product, request: string) {
  const brand = p.manufacturer.toLowerCase().split(' ')[0];
  const size = inches(p);
  const subject = request.replace(/ (?:tv|display|television)$/, '');
  const product = subject.replace(/(\d)(?:[- ]inch(?:es)?|")/, '$1');
  return !!size && brand.length >= 2 && subject !== product &&
    (product === brand + ' ' + size || product === size + ' ' + brand);
}

export function separateDisplayPurchase(p: Product, room: string, sources: string[], raw: string) {
  if (sources.length < 2 || !display(p)) return sources;
  const orders = sources.flatMap(s => {
    const words = spokenMeasures(statement(s));
    const match = /^(?:(?:please )?(order|add|include|quote|supply|provide|buy|get) )?(?:(an?|the|1) )?(?:(new|replacement) )?(.+?) (?:in|for|at) (?:the )?([\w -]+)[.!]?$/.exec(words);
    if (!match || fold(match[5]) !== fold(room) || !verifiedLocation(room,s) || orderVeto(words)) return [];
    const [,action,article,purchase,request] = match;
    const direct = !!action && !!purchase;
    if (!direct && (!article || article === 'the')) return [];
    return sizeAndMaker(p,request) || (direct && displayMatches(p,request)) ? [{order:s,direct}] : [];
  });
  if (orders.length !== 1) return sources;
  const [{order,direct}] = orders;
  const offset = raw.indexOf(order);
  if (offset < 0 || offset !== raw.lastIndexOf(order)) return sources;
  const split = (s: string) => s.trim().split(/\r?\n|(?<=[.!?])\s+/);
  const after = split(raw.slice(offset+order.length));
  const veto = (s: string) => !supportOnly(s) && (!!outsideSupply(s,false,raw) || orderVeto(s)) &&
    (verifiedLocation(room,s) || boundary(s,p.manufacturer) ||
    /\b(?:replacement|new (?:tv|television|display)|(?:cancel|skip|replace|keep|supply|provide|buy) (?:the |that )?(?:tv|television|display)|(?:tv|television|display) (?:will be |is )?(?:supplied|provided|owned))\b/i.test(s));
  const reuse = supportOnly(after[0]);
  if (immediateVeto(after[reuse ? 1 : 0]) || after.some(s => veto(s) || (refersTo(p,s) && orderVeto(s)))) return sources;
  // A short list entry can finish a replacement decision only when the
  // linked statements identify the old set and independently retain its
  // support. Neither a bare equipment name nor an old set creates a sale.
  if (!direct && (!reuse || !sources.includes(after[0]) ||
      orderVeto(split(raw.slice(0,offset)).at(-1) ?? ''))) return sources;
  return sources.filter(s => {
    const at = raw.indexOf(s);
    if (at < 0 || at >= offset || at !== raw.lastIndexOf(s)) return true;
    const inventory = displayInventory(s);
    if (!inventory) return true;
    const gap = split(raw.slice(at+s.length,offset));
    if (immediateVeto(gap[0]) || gap.some(veto)) return true;
    if (direct) return !inventory.old && (!inventory.room || verifiedLocation(room,s));
    const next = gap[0];
    return !inventory.old || !sources.includes(next) ||
      !/^(?:(?:i|we) (?:should|will|need to|want to) |let's |please )?(?:probably )?(?:just )?replace (?:that|it|this|the old (?:one|tv|display|television))[.!]?$/.test(statement(next));
  });
}

function displayMatches(p: Product, request: string) {
  const tokens = (v: string): string[] => spokenMeasures(v).replace(/(\d)(?:[- ]inch(?:es)?|")/g,'$1').match(/[a-z0-9]+/g) ?? [];
  const offered = new Set(tokens([p.name, p.manufacturer, p.model, p.sku].join(' ')));
  const requested = tokens(request);
  // The diagonal can precede the brand in the spoken product name.
  const title = tokens(p.name).filter(t => t !== 'the');
  const full = title.length >= 4 && title.every(t => requested.includes(t));
  return display(p) && (identity(p, request) || full) && boundary(request, p.manufacturer.split(' ')[0]) &&
    requested.every(t => offered.has(t));
}

// A direct instruction can replace an earlier series or brand. Anchor
// both decisions to the same display and room. A missing or ambiguous
// replacement must not leave the superseded unit in the priced draft.
function revisedDisplay<T extends Product>(p: T, catalog: T[], sources: string[], room: string, transcript: string[]) {
  const first = transcript.findIndex(s => sources.includes(s) && verifiedLocation(room, s) &&
    refersTo(p, s) && !ownsDevice(p, s) && !accessory.test(s) &&
    !/\b(?:optional|alternative|option|future|defer|later|separate)\b/i.test(s));
  if (first < 0) return;
  for (let i = transcript.length - 1; i >= first; i--) {
    const s = statement(transcript[i]);
    if (s.length > 400 || unsafe.test(s) || cancel.test(s) ||
        /\?|\b(?:if|or|unless|consider|could|would|might|not|no|don't|future|later|option|alternative|separate|also|another|only|additional)\b/.test(s)) continue;
    const update = /(?:^|\bso |[,;] *)(?:(?:actually|please|let's|instead)[, ]+)*(?:change|switch|swap(?: out)?|replace) (?:the )?(.+?) (?:to|with|for) (.+)$/.exec(s);
    const alternative = displayOrder(s, room);
    const target = update && /^(?:(.+) (?:tv|display|television)|(?:tv|display|television) (?:at|in) (?:the )?(.+))$/.exec(update[1]);
    const request = update && target && fold(target[1] || target[2]) === fold(room)
      ? spokenMeasures(update[2]).replace(/^(?:(?:a|an|the|1|new) )+/, '').replace(/ instead[.! ]*$/, '')
      : alternative?.previous === inches(p) ? alternative?.request : undefined;
    if (!request) continue;
    const size = [...request.matchAll(/\b(\d{2,3})(?:[- ]inch(?:es)?|")/g)];
    // Changing a picture setting or input leaves the quoted unit in place.
    if (!size.length && !/\b(?:tv|television|display)\b/.test(request) &&
        !catalog.some(v => display(v) && boundary(request, v.manufacturer.split(' ')[0]))) continue;
    const ordered = size.length === 1 && !owns.test(s) && !/\b(?:myself|ourselves|mine|ours|already|supplied|existing)\b/.test(s);
    const matches = ordered ? catalog.filter(candidate =>
      inches(candidate) === size[0][1] && displayMatches(candidate, request)) : [];
    const match = matches.length === 1 ? matches[0] : undefined;
    if (i === first && match?.sku === p.sku) return;
    return { match, cite: i + 1 };
  }
}

// For a cancellation followed by a separate purchase, keep the original
// same-series checks. A change in one sentence must stand on its own.
export function changedDisplay<T extends Product>(p: T, catalog: T[], sources: string[], room: string, transcript: string[], allowPaired = true) {
  if (!display(p) || !inches(p)) return;
  const direct = revisedDisplay(p, catalog, sources, room, transcript);
  if (direct) return direct;
  if (!allowPaired || !sources.some(s => identity(p,s) && boundary(s,room))) return;
  const i = cancellation(p, sources, room, transcript);
  if (i < 0) return;
  const next = transcript[i+1];
  if (!next || next.length > 400 || !boundary(next,room) || !boundary(transcript[i],room)) return;
  const request = statement(next).replace(/\s+instead([.! ]*)$/, '$1');
  if (!/^(?:please )?(?:make it|make that|order|add|supply|provide|include|buy) (?:one|1|a|an) /.test(request) ||
      /\b(?:and|with|instead|also|keep|later|own|existing|could|maybe|don't|unless|without|another|more)\b/.test(request)) return;
  const match = exactDisplay(p, catalog, [request.replace(/^make (?:it|that) /,'order ')]);
  if (match) return { match, cite: i+2 };
}

// A proposed position may depend on moving furniture. It is not an order.
// Require a later, independent purchase decision for the exact two units,
// and a separate room anchor for the pair. Never relax conditional wording
// for a fit, budget, customer-supplied product or installation decision.
const placement =
  /^if we (?:move|shift|slide|rearrange|clear) (?:the |those |these )?(?:books|vases?|bowls?|pictures?|shelves|chair|sofa|table|furniture)(?: over| aside| out of the way)?[,]? we (?:can|could) (?:put|place|fit|set|install) /;
const statement = (s: string) =>
  spokenTurn(s.trim())
    .replace(/^[\w '-]{1,32}:\s*/, '')
    .replace(/’/g, "'")
    .toLowerCase();
// Undefined leaves ordinary requests alone. Null holds a conditional one for
// review. Only a verified order supplies the exact placement and final quote.
export function speakerPlacementOrder(
  p: Product & { category: string; unit: string },
  item: { basis: string; quantity: number; room: string; citations: string[] },
  sources: string[],
  sentences: string[],
  raw: string,
) {
  if (!/\bspeakers?\b/i.test(p.category)) return;
  const proposals = sources.filter((s) => placement.test(statement(s)));
  if (!proposals.length) return;
  const [proposal] = proposals;
  const model = /^([a-z][a-z -]{1,24})\s+(\d{2,4})\s*\|\s*(black|white|silver|graphite|walnut|oak)$/i.exec(p.model);
  if (
    !model ||
    !/^[a-z][a-z ]{1,30}$/i.test(p.manufacturer) ||
    !/^(?:each|ea)$/i.test(p.unit) ||
    accessory.test(p.name) ||
    /\b(?:pair|kit|pack|set)\b/i.test(p.name) ||
    item.basis !== 'requested' ||
    item.quantity !== 2 ||
    proposals.length !== 1 ||
    sources.some((s) => unsafe.test(s) || owns.test(statement(s)) || cancel.test(statement(s))) ||
    !identity(p, proposal) ||
    !item.citations.some((c) => placement.test(statement(c)) && proposal.includes(c) && identity(p, c))
  )
    return null;
  const [, family, code, color] = model.map((v) => v.trim().toLowerCase());
  const brand = p.manufacturer.toLowerCase();
  const proposed = statement(proposal).replace(placement, '');
  const exact = color + ' ' + brand + ' ' + family + ' ' + code;
  if (
    !new RegExp(
      '^(?:a |an |two |2 )?' +
        exact +
        's?(?: speakers?)?(?: (?:out|here|there|right|over|near|on|by|under|above|next|behind|beside|at|and)\\b|[.!]|$)',
    ).test(proposed) ||
    /\?|\b(?:unless|if|maybe|or|might|not|only|instead|existing|future|own|your|our|my|later|optional)\b/.test(proposed)
  )
    return null;
  // The model number and number of speakers are independent. A
  // spoken "hundreds" after the series can name the 100, never the count.
  const approved = new RegExp(
    "^(?:yes to|(?:please |let's |we'll )?(?:order|include|buy|add|supply)) (?:the )?2 " +
      color +
      ' (?:' +
      brand +
      ' )?' +
      family +
      ' ' +
      code +
      's?(?: speakers?)?(?: on (?:the |those |these )?(?:bookshelves|shelves|shelf))?[.!]?$',
  );
  const decisions = sources.filter((s) =>
    approved.test(
      spokenMeasures(statement(s)).replace(/\b(?:([1-9]) )?hundreds?\b/g, (_, n) => String(Number(n || 1) * 100)),
    ),
  );
  if (decisions.length !== 1) return null;
  const approval = decisions[0];
  const quote = item.citations.find((c) => statement(c) === statement(approval) && approval.includes(c));
  const start = sentences.indexOf(proposal);
  const end = sentences.indexOf(approval);
  if (
    !quote ||
    end <= start ||
    end > start + 24 ||
    sentences.lastIndexOf(approval) !== end ||
    !sources.some((s) => {
      const i = sentences.indexOf(s);
      return (
        i >= start &&
        i <= end + 24 &&
        verifiedLocation(item.room, s) &&
        /\b(?:two|2|both|left and right) (?:rear speakers|rears|surrounds|speakers)\b/i.test(s)
      );
    })
  )
    return null;
  if (speakerOrderConflict(raw, sources, item.room, family, brand, color)) return null;
  return { proposal, quote };
}

function speakerOrderConflict(
  raw: string,
  sources: string[],
  room: string,
  family: string,
  brand: string,
  color: string,
) {
  // The raw transcript may veto an order, never establish one. This catches
  // withdrawals even if an amount or private detail masked the sentence.
  const series = new RegExp('\\b' + family + ' (?:\\d|hundred|one|two|three|four|five|six|seven|eight|nine)');
  const countChange = new RegExp(
    '\\b(?!2\\b)(?:\\d{1,2}|single) (?:' +
      color +
      ' )?(?:' +
      brand +
      ' )?(?:' +
      family +
      '|rears?|surrounds?|speakers?)\\b',
  );
  const otherFinish = /\b(?:black|white|silver|graphite|walnut|oak)\b/;
  const anchors = new Set(sources.map(statement));
  const speech = raw.split(/\r?\n|(?<=[.!?])\s+/).map(statement);
  for (const [i, s] of speech.entries()) {
    const next = anchors.has(speech[i - 1]);
    const followUp = next && /\b(?:both|either|those|these|them|it|that|never ?mind|instead)\b/.test(s);
    const named = series.test(s);
    const rear = /\b(?:rears?|surrounds?)\b/.test(s);
    const speaker = rear || /\b(?:speakers?|pair|those two|them both|both of them)\b/.test(s);
    if (
      next &&
      /(?:^|\b(?:get|buy|want|order|include|make (?:that|it)|just|only) )(?!2\b)\d{1,2}(?: for now)?[.!]?$/.test(
        spokenMeasures(s),
      )
    )
      return true;
    if ((named || next || rear) && otherFinish.test(s.replaceAll(color, ''))) return true;
    if (!named && !followUp && !speaker) continue;
    const local = verifiedLocation(room, s);
    if (
      !named &&
      !followUp &&
      !local &&
      /\b(?:patio|porch|kitchen|bedroom|office|living room|den|lounge|bathroom|garage|upstairs|downstairs) speakers?[.!]?$/.test(
        s,
      ) &&
      !/\b(?:and|both|rears?|surrounds?)\b/.test(s)
    )
      continue;
    if (
      owns.test(s) ||
      cancel.test(s) ||
      /\b(?:hold off|just one|only one|change|scratch|leave out|forget|drop|remove|instead|optional|no|not|later|defer|provide|supply my own|(?:i|we)(?:'ll| will) (?:bring|supply|buy|order)|take (?:those|them|both) off|(?:don't|do not) (?:order|buy|include|add))\b/.test(
        s,
      ) ||
      ((named || local || next || rear) && countChange.test(spokenMeasures(s)))
    )
      return true;
  }
  return false;
}

// An order can name both the new item and the property it will sit on
// or connect to. Scope only the ownership check. Keep the entire sentence
// for pricing evidence, counts, room checks and later withdrawals.
function ownershipEvidence(p: Product, source: string, room: string, raw: string) {
  if (!/\bexisting /i.test(source)) return;
  const text = statement(source);
  const place = / (?:on|onto|in|into|inside|above|below|under|behind|beside|for|with|to|through) (?:(?:the|my|our|your|their) )?existing ([a-z0-9 -]+?)(?: (?:in|at) (?:the )?([a-z0-9 -]+))?[.!]?$/.exec(text);
  if (!place) return;
  const [, host, location] = place;
  const family = deviceClass(p.name);
  if (refersTo(p, host) || family?.test(host) || boundary(p.name, host)) return source;
  if (location && fold(location) !== fold(room)) return;
  if (deviceClass(host)?.exec(host)?.[0] !== host &&
      !/^(?:shelf|shelves|rack|stand|cabinet|desk|table|wall|ceiling|counter|console)$/.test(host)) return;

  const order = text.slice(0, place.index);
  if (qualifiedOrder.test(order) || owns.test(order) || cancel.test(order) ||
      /;|\b(?:would|but|never|existing|current|already|own|provided|supplied|ours|mine|defer|hold|drop|remove)\b/.test(order)) return;
  const [request, purpose, more] = spokenMeasures(order).split(' so ');
  if (more || (purpose && (!/^[a-z-]+(?: [a-z-]+){1,5}$/.test(purpose) || /\band\b/.test(purpose)))) return;
  const action = /^(?:for (?:[a-z-]+ ){0,2}[a-z-]+,? )?(?:please |let's )?(?:supply|provide|order|buy|add|quote|include|put|place|install|mount) (an?|[1-9]\d?|new) (?:new )?(.+)$/.exec(request);
  if (!action) return;
  const [object, destination, extra] = action[2].split(/ (?:for|in|at) (?:the )?/);
  if (extra || (destination && fold(destination) !== fold(room))) return;
  // An "and" inside one complete catalog title is not a second order.
  // Keep quantities and package labels intact for the sales-unit checks.
  if (/\band\b/.test(order)) {
    const title = spokenMeasures(p.name);
    if (!/\band\b/.test(title) || !/^(?:an?|1)$/.test(action[1]) ||
        object.replace(/^single /, '').replace(/ combo$/, '') !== title) return;
    if (!(destination || location) || !verifiedLocation(room, source) || !spokenBy(buyer, source, raw) ||
        !stillOrdered(p, source, room, raw)) return;
    return order;
  }
  // The ordered object must stand alone. A model inside an accessory
  // name or a longer variant cannot establish a sale of the base unit.
  const code = [p.model, p.sku].some(id => /[a-z]/i.test(id) && /\d/.test(id) &&
    [id, p.manufacturer + ' ' + id].some(label => spokenMeasures(label) === object));
  if (object === spokenMeasures(p.name) || code ||
      (family?.exec(object)?.[0] === object && boundary(p.name, object))) return order;
}

// A verbatim product title may describe a component that ships separately.
// Ignore only that title's parenthetical label in the negation check. Keep
// all ownership and purchase restrictions, including any words outside it.
export function orderWording(p: Pick<Product, 'name'>, s: string) {
  // "No dimming" specifies on/off operation. It does not cancel the
  // switch. Keep incompatible dimmers and every device refusal on hold.
  if (/\bswitch\b/i.test(p.name) && !/\bdimm/i.test(p.name))
    s = s.replace(/,? no dimming[.!]?$/i, '');
  if (!/\(no [a-z -]+\)$/i.test(p.name) || !boundary(s, p.name) ||
      !/\b(?:supply|quote|order|add|buy|include|provide|purchase)\b/i.test(s)) return s;
  const start = s.toLowerCase().indexOf(p.name.toLowerCase());
  return s.slice(0, start) + p.name.replace(/\(no [a-z -]+\)$/i, '') + s.slice(start + p.name.length);
}

// A missing accessory is not a refusal. A package inventory by itself
// authorizes nothing. Require a separate order naming that item, its own
// count and its destination, including a clear antecedent for "that room".
export function separatePackageOrder(p: Pick<Product, 'name' | 'manufacturer'>, sources: string[], room: string) {
  if (!accessory.test(p.name)) return;
  const title = spokenMeasures(p.name);
  const missing = sources.find(s => {
    const phrase = /^(?:(?:i|we) (?:opened|checked) the (?:box|package|carton) and )?there(?:'s| is| are) no ([a-z0-9 -]+?) (?:in|inside) (it|the (?:box|package|carton))[.!]?$/.exec(statement(s));
    if (!phrase || (phrase[2] === 'it' && !/^(?:i|we) /.test(statement(s)))) return false;
    const part = phrase[1].replace(/s$/, '');
    return accessory.test(part) && (' ' + title).endsWith(' ' + part);
  });
  if (!missing) return;
  const short = title.startsWith(p.manufacturer.toLowerCase() + ' ') ? title.slice(p.manufacturer.length + 1) : title;
  const orders = sources.flatMap(quote => {
    const order = /^(?:so |please |let's )?(i |we )?(?:supply|provide|order|include|buy|add) (.+?)[.!]?$/.exec(spokenMeasures(statement(quote)));
    if (!order || orderVeto(order[2])) return [];
    const approval = order[1] && sources.find(s => /^(?:customer|client|owner|homeowner): (?:yes|exactly|correct|right|please do)[.!]?$/i.test(s));
    if (order[1] && (!/^(?:installer|consultant|technician|integrator): /i.test(quote) || !approval)) return [];
    const parts = order[2].split(/,? and /);
    const item = /^([1-9]\d?|an?) (?:new )?(.+?) (?:for|in|at) (?:the )?(.+)$/.exec(parts.at(-1)!);
    if (!item || parts.length > 2 || ![title, short].includes(item[2].replace(/s$/, ''))) return [];
    const place = /^(?:this|that) room$/.test(item[3]) && parts.length === 2
      ? / (?:in|at|for) (?:the )?(.+)$/.exec(parts[0])?.[1] : item[3];
    return place && fold(place) === fold(room) ? [{ quote, missing, quantity: Number(item[1]) || 1, approval }] : [];
  });
  return orders.length === 1 ? orders[0] : null;
}

// A position discussed before the buyer chose a display does not
// make its later purchase conditional. Retain fit, price, electrical
// and installation conditions, including ones added after the order.
function purchasedDisplay(p:Product,sources:string[],raw:string) {
  if (!display(p) || sources.length<2) return;
  const order = /^(?:please )?(?:order|buy|include|add|go with|let's (?:do|get|order|go with)) (?:one of those|that one|it)[.!]?$/i;
  return sources.find(item=>identity(p,item) && !conditionalPurchase.test(item) &&
    !unconfirmedChoice(item) && !accessory.test(item) && spokenBy(customer,item,raw) && sources.some(s=>{
      const pair=item+' '+s;
      return order.test(s) && raw.includes(pair) && raw.indexOf(pair)===raw.lastIndexOf(pair);
    }));
}

// Short approvals can omit the brand or use a pronoun. The next
// reply can withdraw that approval without repeating the product name.
function stillOrdered(p: Product, decision: string, room: string, raw: string) {
  const at = raw.indexOf(decision);
  if (at < 0 || at !== raw.lastIndexOf(decision)) return false;
  const after = raw.slice(at + decision.length).trim();
  const next = spokenTurn(after.split(/\r?\n|(?<=[.!?])\s+/)[0]);
  const title = p.name.split(/[([]/)[0].trim().toLowerCase();
  const noun = title.split(' ').at(-1)!;
  if (immediateVeto(next) || orderReply(next, raw) !== undefined || withdrawnLater(after, noun, room)) return false;
  // The immediate reply can assign the article to the owner by its short
  // name. A later use of "cord" elsewhere in the walkthrough cannot.
  if (!orderVeto(next) && !outsideSupply(next, true, raw)) return true;
  if (/^(?:skip|cancel|drop|withdraw|omit) the order[.!]?$/.test(statement(next))) return false;
  const subject = title.split(' ').filter(word => /^[a-z]{3,}$/.test(word)).at(-1);
  return !refersTo(p, next) && !(subject && boundary(next, subject)) &&
    !(leadNoun.test(title) && leadNoun.test(next));
}

// A buyer can approve an offered part without buying the equipment it
// attaches to. Keep the raw speech for every ownership and refusal check.
function approvedPart(p: Product, source: string, sources: string[], raw: string, room: string) {
  if (!raw || spokenBy(customer, source, raw) || !refersTo(p, source) ||
      raw.indexOf(source) !== raw.lastIndexOf(source)) return false;
  const names = [p.name, p.model, p.sku].filter(name => name.length >= 4 && /[a-z]/i.test(name)).map(fold);
  if (/\bcable\b/i.test(p.name)) names.push('cable', 'cord');
  return sources.some(reply => {
    const object = /^(?:please )?(?:add|buy|order|include|provide|supply) (?:the |that |this |a |an )?(.+?)(?: and | in | for |[.!]?$)/.exec(statement(reply))?.[1];
    const place = / (?:in|for) (?:the )?([a-z -]+)[.!]?$/.exec(statement(reply))?.[1];
    if (!object || !names.includes(fold(object)) || (place && !verifiedLocation(place, room)) ||
        orderVeto(reply) || selfApproval(raw, source, reply, true) || !stillOrdered(p, reply, room, raw)) return false;
    const gap = raw.slice(raw.indexOf(source) + source.length, raw.indexOf(reply));
    // A shortened answer is ambiguous after a second matching offer.
    if (fold(object) !== fold(p.name) &&
        (/^(?:cable|cord)$/.test(object) ? /\b(?:cable|cord)s?\b/i.test(gap) : boundary(gap, object))) return false;
    return !orderVeto(gap.replace(/\bchange the (?:input|channel|source)\b/gi,''));
  });
}

// Normalize only the physical length of a lead. Do not treat a length,
// model number or the contents of a package as a count of sale units.
const leadNoun = /\b(?:lead|cord|cable)s?\b/i;
function leadText(s: string) {
  return spokenMeasures(s).replace(/\b(\d+(?:\.\d+)?)[ -]?(m|met(?:er|re)s?|ft|feet|foot)\b/g,
    (_, n, unit) => n + (unit.startsWith('m') ? 'm' : 'ft'));
}
function measuredLead(p: Product) {
  const part = /^(.+ (?:cable|cord|lead)) \((\d+(?:\.\d+)?(?:m|ft))\)$/.exec(leadText(p.name));
  if (!part || /\b(?:kit|pair|pack|bundle|set)\b/.test(part[1])) return;
  const [, title, length] = part;
  return { title, length, matches: (s: string) =>
    s.replace(/(?: at |, | )(?=\d+(?:\.\d+)?(?:m|ft)(?: long)?$)/, ' ').replace(/ long$/, '') === title + ' ' + length };
}

// A buyer can answer a named proposal after a short aside. Inspect
// everything in between, including speech omitted from the citations.
function uninterruptedOffer(raw: string, offer: string, reply: string, noun:string) {
  if (adjacentTurns(raw,offer,reply)) return true;
  const start = raw.indexOf(offer), end = raw.indexOf(reply);
  if (start < 0 || end <= start || start !== raw.lastIndexOf(offer)) return false;
  const gap = raw.slice(start+offer.length,end).trim().split(/\n|(?<=[.!?])\s+/).map(statement).filter(Boolean);
  return gap.length <= 4 && gap.every(s => !immediateVeto(s) && !orderVeto(s.replace(/\?$/,'')) &&
    !conditionalPurchase.test(s) && !boundary(s,noun) && !/\b(?:old|different|other|previous|last|new project|suppl\w*|buy\w*|bring|provid\w*|order|remove|replace|without|instead|declined)\b/i.test(s));
}

// A description of a fixture at the site is inventory evidence even if
// this product family has no other special rules.
function existingFixture(p: Product, source: string) {
  const fixture = /^there(?:'s| is| are) (?:an? |some |two )?existing ([a-z]+)(?: at (?:both|each) [a-z]+)?[.!]?$/.exec(statement(source))?.[1];
  const noun = fixture?.replace(/s$/,'');
  return noun && boundary(p.name,noun) ? noun : undefined;
}

// A statement about space available for installation or the disposition
// of a boxed spare cannot stand in for an order. Only scope it out when a
// buyer independently names the entire item and its destination.
function separateContext(p: Product, source: string, sources: string[], room: string, raw: string) {
  const text = statement(source);
  // A description of the site's existing fixtures may explain a new order.
  // Keep any instruction to reuse, any claim to the named product or any
  // ownership ambiguity. Require a distinct, confirmed purchase.
  const noun = existingFixture(p,source);
  if (noun && !identity(p,source)) {
    const title = p.name.toLowerCase().startsWith(p.manufacturer.toLowerCase()+' ') ? p.name.slice(p.manufacturer.length+1) : p.name;
    const approval = new RegExp('^(?:go ahead (?:with|on)|order|buy|add|include) (?:the |those |these )?(?:both |two |new )?' + noun + '(?:es|s)?[.!]?$');
    return title.trim().includes(' ') && sources.some(s => raw.indexOf(s)>raw.indexOf(source) &&
      !orderVeto(s) && !conditionalPurchase.test(s) && boundary(s,title) &&
      /^(?:i'd|i would|we should|let's|please|i want you to) (?:get|buy|order|supply|use|include|add) /.test(statement(s)) &&
      sources.some(reply => uninterruptedOffer(raw,s,reply,noun) && !selfApproval(raw,s,reply,true) &&
        approval.test(statement(reply)) && stillOrdered(p,reply,room,raw)));
  }
  const space = /^(?:you|we|i) have (?:an? |some )?(?:clear |open |free |enough )?(?:room|space|spot|clearance)(?: (?:on|under|above|below|beside|behind) (?:the|that|this) [a-z-]+)? to (?:put|place|set|mount|install) (?:the |an? )?(.+?)[.!]?$/.exec(text);
  const clauses = text.replace(/[.!]$/, '').split(/, | (?=if )/);
  const spare = clauses.length === 2 &&
    clauses.some(c => /^if it (?:comes|ships) with a (?:short )?(?:lead|cord|cable)$/.test(c)) &&
    clauses.some(c => /^(?:keep|leave|save|set aside) (?:it as a spare|(?:a spare|it) in the (?:box|package))$/.test(c));
  if (!space && !spare) return false;
  const part = spare && measuredLead(p);
  const title = p.name.toLowerCase();
  const available = space && (space[1] === title || space[1] === title + ' base');
  if (!available && !part) return false;
  const at = raw.indexOf(source);
  if (at < 0 || raw.lastIndexOf(source) !== at) return false;
  return sources.some(s => {
    if (raw.indexOf(s) <= at || !spokenBy(buyer, s, raw) || orderVeto(s) || !verifiedLocation(room, s)) return false;
    const request = /^(?:please |let's |(?:i|we) (?:want|need) you to )?(?:buy|supply|bring|provide|include|order|put|place|add) (?:an?|1) (.+?)[.!]?$/.exec(leadText(statement(s)))?.[1];
    if (!request) return false;
    const [object, place, extra] = request.split(/,? (?:in|for|at|to reach (?:across|behind|around|over)) (?:the |this )?(?=[a-z])/);
    if (extra || !place || fold(place.replace(/ (?:shelf|desk|rack|cabinet)$/, '')) !== fold(room)) return false;
    return (part ? part.matches(object) : object === leadText(p.name)) && stillOrdered(p, s, room, raw);
  });
}

// A conditional prediction about reach can precede a definite order.
// A matching length alone is insufficient. Require the complete offered
// variant, an adjacent buyer instruction and an unambiguous reference.
function acceptedLead(p: Product, offer: string, sources: string[], room: string, raw: string) {
  const part = measuredLead(p);
  if (!part || !installerTurn(offer, raw) || !/^if /.test(statement(offer))) return false;
  const prediction = leadText(statement(offer)).slice(3);
  const proposed = /^(?:we|i) (?:use|install|run|do the (?:long |short )?run with) (?:1|an?) (.+?),? (?:it|that) (?:will|should|would) reach(?:,? with (?:some |extra )?(?:room|slack)(?: to [a-z -]+)?)?[.!]?$/.exec(prediction);
  if (!proposed || !part.matches(proposed[1]) || orderVeto(prediction)) return false;
  return sources.some(s => {
    if (!spokenBy(buyer, s, raw) || !adjacentTurns(raw, offer, s) || selfApproval(raw, offer, s, true) || orderVeto(s)) return false;
    if (sources.some(other => other !== offer && other !== s && leadNoun.test(other))) return false;
    const order = /^(?:(?:ok(?:ay)?|yes)[, ]+)?(?:please )?(?:order|add|include|supply|buy|provide) (.+?)[.!]?$/.exec(leadText(statement(s)))?.[1];
    if (!order) return false;
    const [items, place, extra] = order.split(/ (?:in|for|at) (?:the )?/);
    if (extra || (place ? fold(place) !== fold(room) || !verifiedLocation(room, place) :
        !wholeRoomOrder(raw.slice(0, raw.indexOf(offer)), room))) return false;
    const parts = items.split(' and ').map(item => item.replace(/^(?:the|that|this) /, ''));
    const leads = parts.filter(item => !/^(?:bracket|mount|stand|shelf|holder|adapter)$/.test(item));
    if (parts.length > 2 || leads.length !== 1) return false;
    const match = /^(\d+(?:\.\d+)?(?:m|ft)) (?:([a-z0-9 -]+) )?(lead|cord|cable)$/.exec(leads[0]);
    if (!match || match[1] !== part.length || (match[2] && !boundary(part.title, match[2]))) return false;
    const after = raw.slice(raw.indexOf(s) + s.length);
    return stillOrdered(p, s, room, raw) && !withdrawnLater(after, match[3], room);
  });
}
function wholeRoomOrder(raw: string, room: string) {
  const places = raw.split(/\r?\n|(?<=[.!?])\s+/).flatMap(s => {
    const job = /^(?:all (?:this|the|our) work(?: today)?|the (?:whole|entire) (?:job|project)) is (?:in|for) (?:the )?([a-z -]+)[.!]?$/.exec(statement(s));
    return job && !unsafe.test(s) && spokenBy(buyer, s, raw) ? [job[1]] : [];
  });
  return places.length > 0 && places.every(place => fold(place) === fold(room) && verifiedLocation(room, place));
}

export function contradictsPurchase(p: Product, sources: string[], room: string, approvedPlacement?: string, raw = '') {
  // If all evidence is about retaining existing equipment, even an
  // unfamiliar model is not a sale. Separate orders keep their own proof.
  if (sources.length && sources.every(s => {
    const text = statement(s);
    return /^(?:please )?(?:keep|retain|reuse|use) (?:using )?(?:(?:my|our|the|their|your) )?(?:current|old|existing|own)\b/.test(text) &&
      !/\b(?:supply|add|provide|order|buy|purchase|include|quote)\b/.test(text);
  })) return true;
  if (sources.some(s => ownerRequest(p, room, s))) return true;
  if (sources.length && sources.every(unconfirmedChoice)) return true;
  // A proposed placement, inventory history or a completed outside
  // purchase can name a precise product without placing an order.
  if (sources.length && sources.every(s => {
    const text = statement(s).replace(/^please /,'');
    if (s===approvedPlacement || /[,;]|\b(?:but|then|so|and|instead|except|yes|please)\b/.test(text)) return false;
    if (/^(?:should (?:we|i)|perhaps) (?:install|add|buy|order|include|supply|quote|get|use|put)\b/.test(text)) return true;
    // Deferring the purchase is different from buying now for later use.
    if (/^(?:order|buy|supply|provide|include|add|get)\b.*\b(?:later|next phase|next year|in the future)[.!]?$/.test(text) &&
        !/\b(?:now|today|immediately|to|for (?:use|installation|delivery))\b/.test(text)) return true;
    if (/\b(?:supply|provide|order|quote|buy|add|include|replace|need|want|choose)\b/.test(text)) return false;
    return /^there (?:was|were|used to be) /.test(text) ||
      (/\b(?:bought|ordered|purchased|sourced)\b/.test(text) && !!outsideSupply(s,false,raw));
  })) return true;
  const chosen = purchasedDisplay(p, sources, raw);
  // This is only the conflict check. The evidence, quantity and scope
  // validators still receive the original citations and transcript.
  if (sources.length > 1 && raw) sources = sources.filter(s =>
    !separateContext(p, s, sources, room, raw) &&
    !(conditionalPurchase.test(s) && acceptedLead(p, s, sources, room, raw)));
  if (sources.some(s => {
    if (s === approvedPlacement || !conditionalPurchase.test(s) || (sources.length > 1 && !refersTo(p,s))) return false;
    if (chosen && raw.indexOf(s)>=0 && raw.lastIndexOf(s)<raw.indexOf(chosen) &&
        /^if you(?:'re| are) (?:ok(?:ay)?|good|fine|happy) with (?:the )?(?:tv|display|television) (?:being |mounted |placed |hanging )?(?:(?:a few|\w+) inches )?(?:above|below|behind|beside|over|under) (?:it|that|this|the [a-z]+)[.!]?$/.test(statement(s))) return false;
    // A contingency can state why a spare is needed now. The order
    // must stand on its own and contain no further condition.
    const reason = /^(?:[\w '-]+: )?if [^.!?]+ (?:we|i) (?:want|need) [^.!?]+? so ((?:please )?(?:include|order|supply|buy|add|provide) .+)$/i.exec(s);
    if (reason && !orderVeto(reason[1]) && refersTo(p,reason[1])) return false;
    return conditionalPurchase.test(s.replace(/\b(?:black|white|silver) (?:mount|bracket|finish) if we can[.!]?$/i,''));
  })) return true;
  if (display(p)) sources = sources.map(s => {
    const choice = displayOrder(s, room);
    return choice && displayMatches(p, choice.request) ? choice.request : s;
  });
  // A connection or a cable run can be in place before the endpoint
  // is ordered. Keep any independent statement of device ownership.
  const speaker = /\bspeakers?\b/i.test(p.name) && !accessory.test(p.name) &&
    !/\b(?:wires?|wiring|cables?|brackets?|mounts?|grilles?|stands?|enclosures?)\b/i.test(p.name);
  const wiringOnly = (s:string) => {
    const target = s.replace(/\bspeaker (?:cables?|lines?|wire|wiring|leads?|loops?|runs?)\b/gi,'wiring')
      .replace(/\b(?:wiring|wires?|runs?|cables?) for (?:a |an |one |\w+ )?(?:ceiling |in-wall |outdoor )?speakers?\b/gi,'wiring');
    return target !== s && !refersTo(p,target);
  };
  if (speaker && sources.some(wiringOnly)) {
    const rest = sources.filter(s => !wiringOnly(s));
    if (!rest.some(s => s === approvedPlacement || (!qualifiedOrder.test(s) && refersTo(p,s) &&
        /\b(?:put|start with|order|supply|add|install|buy|provide|include)\b/i.test(s)))) return true;
    sources = rest;
  }
  const packaged = separatePackageOrder(p, sources, room);
  if (packaged === null) return true;
  if (packaged) sources = sources.filter(s => s !== packaged.missing);
  if (sources.some(s => existingFixture(p,s))) return true;
  const relevant = sources.flatMap(source => {
    let s = source;
    // The rest of the system stays. That does not retain a component
    // the same instruction specifically orders or replaces.
    if (/\b(?:add|install|order|use|replace|provide|supply|recess|include|buy)\b/i.test(s) &&
        !/\?|\b(?:if|unless|maybe|except|only|later)\b/i.test(s)) {
      const order = s.replace(/\s+and keep (?:the (?:rest|remainder) of (?:our |my |the |your )?(?:gear|equipment|system)(?: here)?|(?:the )?(?:floors?|walls?|aisles?|posts?|windows?|doors?|walkways?|ceilings?) clear)[.!]?$/i,'')
        .replace(/\s+instead of (?:moving|relocating|carrying|passing) [^.!?,;]+[.!]?$/i,'');
      if (order !== s && refersTo(p,order) && !refersTo(p,s.slice(order.length))) s = order;
    }
    // A locative phrase identifies the retained host, not the new
    // attachment. Require its exact title and a separate order.
    const host = / (?:behind|above|below|beside|under|on) (?:the )?existing (?:([a-z -]+?) )?(tv|display|television|monitor|projector|speaker|receiver|rack)(?=[,.!]|$)/i.exec(s);
    if (host && (!host[1] || fold(host[1]) === fold(room)) && !refersTo(p, host[2]) &&
        !boundary(p.name, host[2]) && boundary(s.slice(0, host.index), p.name) && approvedPart(p, s, sources, raw, room))
      s = s.replace(host[0], ' ');
    // An explicit refusal about a different accessory must stay a refusal
    // for that accessory. Preserve any other veto on the ordered device.
    const exclusion = /, (?:but )?no (?:wireless |wired |additional )?(adapter|bracket|mount|case|stand|cable|kit)s?(?=[,.!]|$)/i.exec(s);
    if (exclusion) {
      if (new RegExp('\\b' + exclusion[1] + 's?\\b', 'i').test(p.name)) return [s];
      const primary = s.slice(0, exclusion.index);
      const noun = /\b(adapter|bracket|mount|case|stand|cable|kit)\b/i.exec(p.name)?.[1];
      const requested = (line: string) => /\b(?:buy|order|include|supply|provide|add|let['’]s do)\b/i.test(line) &&
        !orderVeto(line) && !conditionalPurchase.test(line);
      if (refersTo(p, primary) && !orderVeto(primary) && (requested(primary) || (noun && sources.some(q =>
          requested(q) && !selfApproval(raw, s, q, true) && stillOrdered(p, q, room, raw) && new RegExp('\\b' + noun + 's?\\b', 'i').test(q)))))
        s = s.replace(exclusion[0], '');
    }
    const context = ownershipEvidence(p, s, room, raw);
    return context ? [context] : refersTo(p, s) ? [s] : [];
  });
  // A comparison may be cited alongside a decision. Require a separate
  // order for the named model and room before disregarding a question.
  const orderedHere = (s: string) => {
    if (s === approvedPlacement) return true;
    const request = statement(s).replace(/^(?:could|can|would|will) you (.+)\?$/, '$1');
    return !unconfirmedChoice(s) && !qualifiedOrder.test(request) && verifiedLocation(room, s) &&
      (boundary(s, p.name) || identity(p, s)) &&
      /^(?:yes[, ]+)?(?:please |let's |we will )?(?:order|include|add|supply|provide|quote|buy|purchase) /.test(request);
  };
  if (relevant.some(unconfirmedChoice) && !relevant.some(orderedHere)) return true;
  if (relevant.some(s => {
    const supplied = outsideSupply(s, false, raw) ?? declinedObject(statement(s));
    if (supplied && refersTo(p, supplied) &&
        !(/^(?:i|we)(?: can| will|'ll) (?:get|bring) you /.test(statement(s)) && approvedPart(p, s, sources, raw, room))) return true;
    const parts = statement(s).split(/[,;]|\b(?:and|but|with|using)\b/);
    if (/^(?:we|i) (?:looked at|considered|discussed|talked about) .+ but (?:i |we )?(?:chose|decided|went with) .+ instead[.!]?$/.test(statement(s)) &&
        refersTo(p, parts[0]) && !parts.slice(1).some(part=>refersTo(p,part))) return true;
    if (/^(?:the|our|my) (?:old|existing|previous) .+ (?:is|was) (?:dead|broken|failing|outdated|damaged)[.!]?$/.test(statement(s))) return true;
    return parts.some(part=>/^(?:please )?(?:forget|skip|cancel|omit|remove|scratch|drop|leave out) /.test(part.trim()) && refersTo(p,part)) ||
      parts.some(part => /\b(?:belongs? to|coming from|(?:provided|supplied) by) (?:the |our |my )?(?:owner|client|customer|homeowner|builder|contractor|electrician)\b/.test(part) && refersTo(p, part));
  })) return true;
  if (
    relevant.some(
      (s) =>
        (ownsDevice(p, s) && !(s===chosen && /^do you (?:still )?have (?:the |an? )?[^,?]+\?$/.test(statement(s)))) ||
        /\b(?:no |not buying|existing |keep (?:it(?! (?:tight|flush|level|low|close|straight))|our|the)|(?:may|might) (?:buy|get|add|do)|if we |later|next year|in the future|optional|already owned|instead of|do not (?:include|buy)|don't (?:include|buy))/i.test(
          (s === approvedPlacement ? statement(s).replace(placement, '') : orderWording(p, s)).replace(
            /\b(?:black|white|silver) (?:mount|bracket|finish) if we can[.!]?$/i,
            '',
          ),
        ),
    )
  )
    return true;
  if (!display(p)) return false;
  const speech = spokenMeasures(sources.join(' '));
  const brands = speech.match(/\b(?:sony|samsung|lg|sylvox|tcl|hisense|vizio|panasonic)\b/g) ?? [];
  if (brands.length && !brands.some((b) => p.manufacturer.toLowerCase().startsWith(b))) return true;
  const size = inches(p);
  // Clear wall space has a width independent of the screen diagonal.
  // Only disregard it when an order also states the selected screen size.
  const chosenSize = size && sources.some(q =>
    new RegExp('\\b(?:order|buy|add|include|supply) (?:the |a |1 )?' + size + '\\b').test(spokenMeasures(q)) && stillOrdered(p, q, room, raw));
  const sizes = chosenSize ? speech.replace(/\b\d{2,3}(?:[- ]inch(?:es)?|") (?:of )?clear(?:ance)?\b/g,'') : speech;
  const stated = [...sizes.matchAll(/\b(\d{2,3})(?:[- ]inch(?:es)?|")/g)].map((m) => m[1]);
  if (size && stated.length && !stated.includes(size)) return true;
  const location =
    /\b(?:in|for|into) (?:the )?((?:(?:great|living|family|primary|guest|media|game|movie|exercise|dining|equipment|home) )?(?:room|office|den|bedroom|kitchen|studio|patio|porch|garage|basement|theater))\b/i.exec(
      speech,
    );
  return !!location && !fold(speech).includes(fold(room)) && !fold(room).includes(fold(location[1]));
}

// A matched stereo installation sometimes spans several turns. Only use this
// path for one existing speaker and one independently verified sale. The
// ownership, identified model, proposal and approval must refer to that pair.
function ownedStereoMate(
  p: DraftLine, sales: DraftLine[], evidence: { lineKey: string; quote: string }[], cite: number[], sentences: string[],
) {
  if (sales.length !== 1 || sales[0].quantity !== 1 || !sales[0].priceCents ||
      !/\bspeakers?\b/i.test(p.category || '') || accessory.test(p.name) || /\bpair\b/i.test(p.name)) return;
  const [model, finish, ...rest] = p.model.split('|').map(t => t.trim());
  if (rest.length || !finish || !p.manufacturer || !/[a-z]/i.test(model) || !/\d/.test(model)) return;
  const sale = evidence.find(e => e.lineKey === sales[0].key)?.quote;
  if (!sale || owns.test(sale) || !/\banother\b/i.test(sale)) return;
  const at = (n: number) => sentences[n - 1].replace(/’/g, "'");
  const split = cite.find(n => sentences[n - 1].includes(sale) &&
    /\b(?:put|place|use) yours\b[^.!?]{0,65}\b(?:get|add|buy|order) another one (?:just )?(?:like it|to match)\b/i.test(at(n)));
  if (!split) return;
  const identified = cite.find(n => {
    if (n >= split || split - n > 3) return false;
    const stated = /\b(?:(?:that|this|it)'s|(?:that|this|it) is) (?:an?|the) ([^.!?]+)[.!]?$/i.exec(at(n))?.[1];
    return !!stated && [model, p.manufacturer + ' ' + model].some(m => fold(m) === fold(stated));
  });
  if (!identified) return;
  const owned = cite.find(n => {
    if (n >= identified || identified - n > 4 || accessory.test(at(n))) return false;
    const subject = /\b(?:bought me|bought us|gave me|gave us|(?:i|we) (?:already )?(?:own|bought|have)) (?:an?|one(?: of (?:those|these|the))?) ([a-z0-9 -]{2,60}) speakers?\b/i.exec(at(n))?.[1];
    return !!subject && boundary(subject, p.manufacturer) && boundary(subject, finish);
  });
  if (!owned) return;
  const setup = cite.find(n => n > split && n - split <= 4 &&
    /\bset (?:them|those|both) up as (?:left and right|a stereo pair)\b/i.test(at(n)));
  if (!setup) return;
  const approved = cite.find(n => n > setup && n - setup <= 4 &&
    /(?:^|:\s*|\band\s+)(?:please |you can )?(?:do|install|pair|set up) both\b/i.test(at(n)) && !at(n).endsWith('?'));
  if (!approved) return;
  const destination = /\bboth(?: of them)? (?:in|for|into|at) (?:the )?([a-z][a-z ]*)/i.exec(at(approved))?.[1];
  if (destination && !boundary(destination, sales[0].room)) return;
  // An omitted turn can change the model, finish or decision. Keep all such
  // cases for review, including a later withdrawal referring to the pair.
  for (let n = owned; n <= sentences.length; n++) {
    const t = at(n);
    if (n <= approved) {
      const colors = t.match(/\b(?:black|white|silver|graphite|walnut|oak)\b/gi) ?? [];
      if (colors.some(c => fold(c) !== fold(finish)) || cancel.test(t) ||
          (n !== identified && /\b[a-z]+[ -]?\d{2,}\w*\b/i.test(t) && !boundary(t, model)) ||
          /\b(?:myself|ourselves|wish|actually|correction|nevermind|later)\b/i.test(t) ||
          /\?|\b(?:not|no|instead|might|possibly|if|maybe|only|don't|didn't)\b/i.test(t)) return;
    } else if (/\bleave (?:mine|ours|yours) (?:alone|untouched|in the box)\b/i.test(t) ||
        ((cancel.test(t) || /\b(?:myself|ourselves|scratch|forget)\b/i.test(t)) && /\b(?:mine|ours|yours|speakers?|pair|both|them|those|it)\b/i.test(t))) return;
  }
  return sentences[owned - 1];
}

// Only this catalog variant has a known generation for the checks below.
const ethernetPlayer = (p: Product) =>
  p.sku === 'MN893LL/A' &&
  /^apple$/i.test(p.manufacturer) &&
  !accessory.test(p.name) &&
  /\bapple tv 4k\b/i.test(p.name) &&
  /\bethernet\b/i.test(p.name);

// A customer can say when they bought a player just before its label is read.
// Require a separate request and the installer's placement of that same unit.
// "A holder for your Apple TV" by itself establishes neither work nor ownership
// of the holder. Keep this evidence out of the purchase checks.
function retainedPlayerMove(p: DraftLine, room: string, cite: number[], sentences: string[]) {
  const at = (n: number) => statement(sentences[n - 1]);
  const named = /\bapple tv\b/;
  const models = cite.filter((n) => named.test(at(n)) && !accessory.test(at(n)) && identity(p, at(n)));
  if (models.length !== 1) return false;
  const [model] = models;
  const bought = cite.find(
    (n) =>
      n < model &&
      model - n <= 4 &&
      /^(?:i|we)(?:'ve| have)? (?:only )?(?:just |recently |already )?(?:got|bought|purchased) (?:it|this one)(?: (?:last|in|this|back in|a|on) [a-z0-9 ]+| recently)?[.!]?$/.test(
        at(n),
      ),
  );
  if (!bought) return false;
  for (let n = bought; n < model; n++) {
    const s = at(n);
    if (
      accessory.test(s) ||
      cancel.test(s) ||
      /\?|\b(?:if|not|instead|other|another|borrowed|phone|tablet|speaker|camera|receiver|tv|display|player)\b/.test(s)
    )
      return false;
  }
  const request = cite.find(
    (n) =>
      n > model &&
      n - model <= 40 &&
      /^(?:(?:no|yes|okay|sure),? )?(?:please |go ahead and )?(?:put|move|mount|place) (?:it|that|this|the apple tv) (?:up|behind (?:the |our )?(?:new )?(?:screen|tv|display|set|television))[.!]?$/.test(
        at(n),
      ),
  );
  if (!request) return false;
  const placement = cite.find((n) => {
    if (n <= request || n - request > 5) return false;
    const s = at(n);
    return (
      /^(?:i|we)(?:'ll| will) /.test(s) &&
      /\b(?:(?:put|move|mount|place|install|relocate) your apple tv|(?:holder|mount|bracket) for your apple tv\b[^.!?]{0,70}\b(?:(?:put|move|mount|place|install) it|give it (?:its own|a) (?:spot|place|home))) (?:right )?behind (?:the |your )?(?:new )?(?:screen|tv|display|set|television)\b/.test(
        s,
      )
    );
  });
  if (!placement || !cite.some((n) => named.test(at(n)) && verifiedLocation(room, at(n)))) return false;
  // Naming a player after a room does not put it there.
  if (
    !cite.some((n) => {
      const s = at(n);
      return (
        (named.test(s) || /\b(?:installation|working|set up|install)\b/.test(s)) &&
        [...s.matchAll(/\b(?:in|into|at|inside) (?:the )?([a-z][a-z -]{0,50})/g)].some((m) =>
          verifiedLocation(room, m[1]),
        )
      );
    })
  )
    return false;

  // Omitted corrections may only veto an installation. A general discussion
  // of the alternative before the customer decides is not a change of plan.
  const capacity = /\b(\d+)\s*gb\b/i.exec(p.name)?.[1];
  for (let n = 1; n <= sentences.length; n++) {
    const s = at(n);
    const cited = cite.includes(n);
    const player = /\bapple\b/.test(s);
    const followUp = n > request && (n <= placement + 3 || player || /\b(?:player|streamer)\b/.test(s));
    const correction = n > model && n - model <= 4 && /(?:\bgen(?:eration)?\b|gb\b|\bethernet\b)/.test(s);
    if (!cited && !player && !followUp && !correction) continue;
    if (cited || followUp) {
      if ((cited || player) && s.includes('?')) return false;
      if (cited && /\b(?:assuming|provided|as long as|depending on|perhaps|only when|only after)\b/.test(s))
        return false;
      if (
        cancel.test(s) ||
        /\b(?:if|unless|could|might|maybe|would|optional|instead|not|don't|won't|ourselves|myself|yourself|hold off|later|scratch|forget)\b/.test(
          s,
        ) ||
        /\b(?:leave|keep) (?:it|that|(?:the |my |your |our |this )?apple(?: tv)?) (?:there|where|alone|in|on|down|as is|as it is)\b/.test(
          s,
        ) ||
        /\b(?:(?:my|our|the) \w+ (?:will|can|is going to)|(?:i|we)(?:'ll| will| (?:am|are) going to)) (?:handle|do|install|move|mount|put|set up|take care of) (?:it|that|this|the setup|the apple)\b/.test(
          s,
        )
      )
        return false;
      if (followUp && /\b(?:put|move|mount|place|install|take|relocate|behind|goes|belongs)\b/.test(s)) {
        const target = /\b(?:in|into|to) the ([a-z][a-z -]{0,45})(?=[.!?,]|$)/.exec(s);
        if (target && !verifiedLocation(room, target[1])) return false;
      }
    }
    if (!player && !followUp && !correction) continue;
    const spoken = spokenMeasures(s);
    if (
      /\b(?:both|another|other|[2-9]|[1-9]\d+) (?:existing )?apple tvs?\b|\b(?:new apple tv|apple tv hd|wi[ -]?fi only|(?:no|without) ethernet)\b/.test(
        spoken,
      ) ||
      /\b(?:gen(?:eration)?[. -]+(?!3\b)\d+|(?!(?:third|3rd|3)\b)(?:first|second|fourth|fifth|\d+(?:st|nd|rd|th)?)[ -]+gen(?:eration)?)\b/.test(
        spoken,
      ) ||
      [...spoken.matchAll(/\b(\d+)\s*gb\b/g)].some((m) => m[1] !== capacity)
    )
      return false;
    const destination =
      /\b(?:in|into|to|for) (?:the )?((?:[a-z]+ ){0,2}(?:room|office|den|study|kitchen|bedroom|patio|garage|loft|basement|theater))\b/.exec(
        s,
      );
    if (destination && !verifiedLocation(room, destination[1])) return false;
  }
  return true;
}

// Refusing a sale is compatible with asking us to set up an owned device.
// Leave the original citation intact and all installation refusals in force.
const setupText = (s: string) => s.replace(/\b(?:do not|don't) sell\b/gi, '');

// A single instruction can identify the owner's unit, the assigned work
// and its destination. Match the whole subject, never a model fragment
// from a different object, room or alternative.
function ownerRequest(p: Product, room: string, line: string) {
  const text = statement(line).replace(/[.!]$/, '').replace(/ and (?:reconnect|set up|program) it$/, '');
  if (cancel.test(text) || /[?+/]|\b(?:if|unless|might|not|or|later|instead|another)\b/.test(text)) return false;
  const place = /^(.+) (?:in|at|to|into) (?:the )?(.+)$/.exec(text);
  if (!place || fold(place[2]) !== fold(room) || !verifiedLocation(room, place[2])) return false;
  const task = place[1].replace(/ (?:on|to) (?:the |a )?(?:shelf|wall|stand|ceiling)$/, '');
  const object =
    /^(.+) is (?:mine|ours) (?:and |so )?(?:i|we) (?:need|want|would like) you to (?:hang|mount|install|move|connect|relocate) it$/.exec(task)?.[1] ??
    /^(?:i|we) (?:also |already )?own (.+?) (?:that |which )?(?:i|we) (?:need|want|would like) (?:mounted|installed|hung|moved|connected|relocated)$/.exec(task)?.[1] ??
    /^(?:please )?(?:move|relocate|connect|install|mount|hang) (?:my|our) (?:own )?(.+)$/.exec(task)?.[1];
  if (!object || accessory.test(p.name) || accessory.test(object)) return false;
  const noun = object.replace(/^(?:an?|the|one) /, '').replace(/^new /, '').replace(/ in the (?:carton|box)$/, '');
  if (display(p)) {
    if (!identity(p, noun)) return false;
    const tokens = (s: string): string[] => spokenMeasures(s).replace(/(\d)[ -]inch(?:es)?\b/g, '$1').match(/[a-z0-9]+/g) ?? [];
    const label = new Set(tokens(p.name + ' ' + p.sku));
    return tokens(noun).every(t => label.has(t));
  }
  // Finish can precede the brand or follow the model. Generation is
  // part of the name, so a missing or different generation fails.
  const label = (s: string) => {
    const ordinals = ['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
    const colors: string[] = [];
    const model = s.toLowerCase().replace(/[^a-z0-9]+/g, ' ')
      .replace(/\b([a-z]+|\d+(?:st|nd|rd|th)?) gen(?:eration)?\b/g, (whole, n) => {
        const num = Number.parseInt(n) || ordinals.indexOf(n) + 1;
        return num ? num + ' gen' : whole;
      })
      .replace(/\b(?:black|white|silver|graphite|walnut|oak)\b/g, c => { colors.push(c); return ''; })
      .replace(/ +/g, ' ').trim();
    return model + '|' + colors.join(' ');
  };
  const name = label(p.name);
  return /\b\d+ gen\b/.test(name) && label(noun) === name && label(p.manufacturer + ' ' + p.model) === name;
}

// Some public model names contain no digits. For labor on a retained
// device, require the complete spoken brand and model, including any named
// finish. A model prefix, compatible accessory or a room alone isn't proof.
// Keep this out of purchase matching and the rules for numbered variants.
function namedClientSetup(p: DraftLine, room: string, cite: number[], sentences: string[]) {
  if (display(p) || accessory.test(p.name) || !p.manufacturer.trim()) return;
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const spec = /^([a-z]{3,}(?: [a-z]+)*)(?:\s*[-|,]\s*(black|white|silver|graphite|walnut|oak))?$/i.exec(p.model.trim());
  if (!spec) return;
  const model = words(spec[1]);
  const full = words(p.manufacturer) + ' ' + model;
  const finish = spec[2]?.toLowerCase();
  const color = /\b(?:black|white|silver|graphite|walnut|oak)\b/g;
  const nouns = (words(p.name + ' ' + p.category).match(/\b(?:player|streamer|soundbar|speaker|subwoofer|receiver)s?\b/g) ?? [])
    .map(n => n.replace(/s$/, ''));
  const matches = (noun: string, short = false) => {
    if (/[+/]/.test(noun)) return false;
    const text = words(noun).replace(/^(?:my|our|the|an?|one|1) /, '');
    const colors = text.match(color) ?? [];
    if (colors.some(c => c !== finish) || (finish && !short && !colors.length)) return false;
    const label = words(text.replace(color, ''));
    // Allow a device noun after the model, never a tier or generation.
    const base = label.startsWith(full) ? full : short ? model : '';
    const suffix = label.slice(base.length + 1).replace(/^(?:streaming|media) (?=player$)/, '');
    return !!base && (label === base || (label.startsWith(base + ' ') && nouns.includes(suffix)));
  };
  if (!matches(p.name)) return;
  const owner = (s: string) => {
    const part = /\b(?:i|we)(?:'ve| have)? (?:already )?(?:own|bought|purchased|have|got|ordered) (.+?)(?=[,;.!?]|\s+(?:and|but|myself|ourselves|in|for|so)\b|$)/.exec(s);
    return part && matches(part[1]);
  };
  for (const n of cite) {
    const s = statement(sentences[n - 1]);
    const task = /(?:^|[,;] | and (?=please )|\b(?:and|i|we) (?:want|need|would like) you to )(?:please )?(?:(?:install|set up|connect|mount|reconnect|program|relocate) (.+?)|set (?:it|this|that) up) (?:in|at|into|to) (?:the )?(.+)$/.exec(s);
    if (!task || !verifiedLocation(room, task[2])) continue;
    const subject = task[1] ?? 'it';
    const prior = cite.includes(n - 1) && statement(sentences[n - 2]);
    const current = owner(s);
    if (current === false) continue;
    const owned = current || (prior && owner(prior));
    // A pronoun cannot choose between two objects, even when one of
    // their model names happens to match the proposed catalog record.
    const earlier = current ? s.slice(0, task.index).trim().replace(/ and$/, '') : prior || '';
    if (subject === 'it' && /\b(?:and|but|plus|with)\b|[,;]/.test(earlier)) continue;
    const personal = /^(?:my|our) /.test(subject) && matches(subject);
    if (!personal && !(owned && (matches(subject, true) || subject === 'it'))) continue;
    const proofIndex = n - (current || personal ? 1 : 2);
    const context = setupText(sentences.slice(proofIndex, n).map(statement).join(' '));
    if (cancel.test(context) || /\?|\b(?:if|might|could|unless|instead|or|not|don't|later|won't|another|by others)\b/.test(context)) return;
    // Omitted turns can withdraw authorization but never add an order.
    const changed = sentences.slice(n).some((line, i) => {
      const after = setupText(statement(line));
      const related = boundary(after, model) || nouns.some(noun => boundary(after, noun)) ||
        (i < 3 && /\b(?:it|that|them|both|mine|setup|installation)\b/.test(after));
      if (i === 0 && /^(?:never mind|nevermind|scratch that|hold off)[.!]?$/.test(after)) return true;
      return related && (cancel.test(after) ||
        /\b(?:hold off|leave|instead|myself|ourselves|correction|scratch|don't|do not|not|never mind|actually (?:it|that)(?:'s| is))\b/.test(after));
    });
    if (!changed) return sentences[proofIndex];
  }
}

// Keep unresolved installation requests separate even when they share a room.
// A later labor-only decision can resolve the named task, never a generic hold.
export const confirmWiredPlayer = 'Confirm the client’s wired Apple TV 4K setup and the labor it requires.';
export const confirmDisplay = (size: string | number, model: string) =>
  'Confirm approval to mount the ' + size + '-inch ' + model.toUpperCase() + ' display.';

// A direct question about an identified device may be immediately
// accepted. Do not borrow a yes from another question or a later room.
function acceptedSetup(p: Product, room: string, n: number, sentences: string[]) {
  const question = statement(sentences[n-1]);
  const answer = statement(sentences[n] ?? '');
  const task = /\b(?:will|can|could) you (?:install|mount|connect|hook up|set up) (?:mine|ours|it) (?:in|at) (?:the )?([^?]+)\?$/.exec(question);
  return !!task && fold(task[1]) === fold(room) && identity(p, question) && ownsDevice(p, question) &&
    !accessory.test(question) && !/\b(?:if|or|unless|maybe|instead)\b/.test(question) &&
    /^(?:yes|yeah|sure|absolutely)(?:[, ]+(?:(?:i|we) (?:checked|tested|verified)\b.*|we (?:can|will)|of course))?[.! ]*$/.test(answer) &&
    !/\?|\b(?:if|unless|not|but|instead|maybe|later|failed|can't|won't|only|except|cannot|no)\b/.test(answer) && !cancel.test(answer);
}

export function addClientInstallations(
  plan: DraftPlan,
  requested: Installation[],
  parts: DraftLine[],
  sentences: string[],
  evidence: { lineKey: string; quote: string }[],
) {
  for (const item of requested) {
    const p = parts.find((row) => row.productId === item.productId);
    const cite = [...new Set(item.cites)].sort((a, b) => a - b);
    const speech = cite.map((n) => sentences[n - 1]);
    const check = (detail: string) => {
      const where = unsafe.test(item.room) ? '' : ' in ' + item.room;
      plan.openQuestions.push('Design review · Confirm client-supplied installation' + where + '. ' + detail);
      plan.finished = false;
    };
    if (
      !p ||
      !speech.length ||
      speech.some((s) => !s || unsafe.test(s)) ||
      unsafe.test(item.room) ||
      plan.lines.length >= 100 ||
      !p.laborHoursPerUnit ||
      !Number.isFinite(p.laborHoursPerUnit) ||
      p.laborHoursPerUnit < 0
    ) {
      check('Verify the model, installation and labor allowance.');
      continue;
    }
    // Earlier brainstorming can be cited as the source of a location.
    // Keep it out of the proof when a later instruction is explicit.
    const decided = speech.filter(
      (s, i) =>
        !/\b(?:maybe|possibly)\b/i.test(s) ||
        !speech.slice(i + 1).some((t) => !t.endsWith('?') && install.test(t) && !cancel.test(t)),
    );
    const text = decided.join(' ').replace(/’/g, "'");
    const count = item.quantity;
    const unitsSupported =
      count === 1 ||
      new RegExp(
        '(?:^|\\s)' +
          count +
          '\\s+(?:(?:existing|client[- ]supplied|owned|current|of the|of our) )?(?:[a-z]+ ){0,2}(?:units?|tvs?|speakers?|displays?|access points?|aps?|cameras?|devices?)\\b',
        'i',
      ).test(spokenMeasures(text));
    const exact = identity(p, text);
    const order = count === 1 && cite.length === 1 && ownerRequest(p, item.room, speech[0]);
    const named = order ? speech[0] : !exact && count === 1 ? namedClientSetup(p, item.room, cite, sentences) : undefined;
    const matching = exact || !!named;
    const subject = named ?? speech.find((s) => identity(p, s)) ?? speech.find((s) => boundary(s, p.manufacturer.split(' ')[0]));
    const player = ethernetPlayer(p);
    const own =
      decided.some(
        (s) =>
          // An installer's placement statement cannot also prove ownership.
          !(player && /\b(?:move|mount|install|relocate|put|place) your apple tv\b/i.test(s)) &&
          ownsDevice(p, s.replace(/’/g, "'")),
      ) ||
      cite.some(
        (n, i) =>
          i > 0 &&
          n === cite[i - 1] + 1 &&
          /^(?:\w+:\s*)?(?:i|we) (?:already )?(?:bought|own|purchased|have) (?:it|this one)\b/i.test(speech[i]) &&
          !speech[i].endsWith('?') &&
          !accessory.test(speech[i - 1]) &&
          (identity(p, speech[i - 1]) ||
            (matching &&
              boundary(speech[i - 1], p.model.split('|')[0].trim()) &&
              /[a-z]/i.test(p.model.split('|')[0]) &&
              /\d/.test(p.model.split('|')[0]))),
      );
    const move =
      display(p) &&
      /\b(?:taking|moving|bring|take|put) (?:yours|this|that|the \w+) (?:up|down|to|into)/i.test(text) &&
      /\b(?:yours|this is a|your tv|old tv|move this|that one|existing)\b/i.test(text);
    const at = cite.filter((n) => install.test(sentences[n - 1]) || identity(p, sentences[n - 1]));
    const later = sentences
      .slice(at[0] ?? cite[0])
      .some(
        (s, idx) =>
          (order && idx === 0 && /^(?:(?:actually|please|wait)[, ]+)?(?:never ?mind|scratch that|cancel the installation|hold off|(?:we|i)(?:'ll| will) do it (?:myself|ourselves))\b/i.test(statement(s))) ||
          cancel.test(s.replace(/’/g, "'")) &&
          (identity(p, s) ||
            (refersTo(p, s) && fold(s).includes(fold(item.room))) ||
            (idx < 3 && (refersTo(p, s) || s.split(/\b(?:and|but)\b/i).some(clause =>
              cancel.test(clause.replace(/’/g, "'")) && /\b(?:it|that|those|them)\b/i.test(clause))))),
      );
    const ambiguous =
      /\b(?:unconfirmed|sell|selling|might|maybe|if we|example|we (?:will )?supply|no (?:install|setup))\b/i.test(named ? setupText(text) : text);
    const work = (count === 1 && cite.some(n => acceptedSetup(p, item.room, n, sentences))) || decided.some(
      (s, i) =>
        (install.test(s) || /\b(?:i|we) want you to set (?:that|this|them) up\b/i.test(s)) &&
        (!s.endsWith('?') ||
          decided.slice(i + 1, i + 3).some((t) => /\b(?:yes|yeah|please|do it|go ahead|correct)\b/i.test(t))),
    );
    const same = plan.lines.filter((l) => l.productId === p.productId && fold(l.room) === fold(item.room));
    const approved =
      !!named || (work && (own || move)) ||
      (player &&
        count === 1 &&
        !plan.lines.some(
          (l) =>
            (l.productId === p.productId || l.sku === p.sku) && !(l.clientSupplied && fold(l.room) === fold(item.room)),
        ) &&
        retainedPlayerMove(p, item.room, cite, sentences));
    const mate =
      count === 1 &&
      !approved &&
      ownedStereoMate(
        p,
        same.filter((l) => !l.clientSupplied),
        evidence,
        cite,
        sentences,
      );
    if (
      !unitsSupported ||
      !subject ||
      !matching ||
      !(approved || mate) ||
      ambiguous ||
      !fold(item.room) ||
      !fold(text).includes(fold(item.room)) ||
      cancel.test(text) ||
      later
    ) {
      const single = count === 1 && !same.length && !ambiguous && !later && !cancel.test(text) &&
        fold(item.room) && fold(text).includes(fold(item.room));
      const size = display(p) && inches(p);
      const series = /\b([a-z]+\d+[a-z0-9]+)\b/i.exec(p.name)?.[1];
      if (single && size && series && matching && work) check(confirmDisplay(size, series));
      else if (single && player && /\bapple tv 4k\b/i.test(text) && /\bethernet\b/i.test(text))
        check(confirmWiredPlayer);
      else check('Verify the exact equipment, quantity and approved work before adding time.');
      continue;
    }
    if (same.some((l) => l.clientSupplied)) continue;
    if (same.length) {
      // A second, positively requested purchase may share a model with a
      // client's units. The same piece of hardware must never be sold twice.
      const distinct = same.every((l) => {
        const sell = evidence.find((e) => e.lineKey === l.key)?.quote;
        return (
          sell && !owns.test(sell) && !ownerRequest(p, item.room, sell) && /\b(?:new|additional|another|buy|supply|purchase|bring you one)\b/i.test(sell)
        );
      });
      if (!distinct) {
        plan.lines = plan.lines.filter((l) => !same.includes(l));
        check('The purchase and reuse instructions overlap. Confirm the split before billing.');
        continue;
      }
    }
    const key = 'owned-' + (evidence.length + 1);
    const system = /access point|switch|router/i.test(p.name)
      ? 'Network'
      : /speaker|receiver|soundbar|amplifier/i.test(p.name + ' ' + p.category)
        ? 'Audio'
        : /camera|doorbell|\bcam\b/i.test(p.name)
          ? 'Surveillance'
          : 'Video';
    plan.lines.push({
      ...p,
      key,
      system,
      room: item.room,
      quantity: count,
      clientSupplied: true,
      priceCents: 0,
      costCents: 0,
      msrpCents: null,
      taxable: false,
      note: 'Client-supplied equipment. Installation and setup only.',
    });
    if (!plan.rooms.includes(item.room)) plan.rooms.push(item.room);
    evidence.push({ lineKey: key, quote: mate || subject });
  }
}
