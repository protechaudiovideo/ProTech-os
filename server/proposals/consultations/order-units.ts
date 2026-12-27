import { adjacentTurns, immediateVeto, orderVeto, selfApproval } from './order-veto';
import { installerTurn, spokenMeasures, withdrawnLater } from './installation-ownership';

// Resolve measurements before splitting on "and". Keep a real extra
// purchase separate, and leave part numbers and bare fractions alone.
const fractions: Record<string, number> = { '¼': .25, '½': .5, '¾': .75, '⅛': .125, '⅜': .375, '⅝': .625, '⅞': .875 };
const unitsPerLength: Record<string, number> = { half: 2, quarter: 4, eighth: 8, sixteenth: 16 };
export function fractionalLengths(text: string) {
  return text
    .replace(/(\d*)([¼½¾⅛⅜⅝⅞])(?=[ -]?(?:inch(?:es)?\b|in\.|["″]))/g,
      (_, whole, part) => String(Number(whole) + fractions[part]))
    .replace(/\b(?:(\d+)[ -])?(\d+)\/(2|4|8|16)(?=[ -]?(?:inch(?:es)?\b|in\.|["″]))/g,
      (_, whole, n, d) => String(Number(whole || 0) + Number(n) / Number(d)))
    .replace(/\b(?:(\d+)[ -]and[ -])?(?:(a|an|\d+)[ -])?(half|quarters?|eighths?|sixteenths?)(?: of an?)?(?=[ -](?:inch(?:es)?|feet|foot|met(?:er|re)s?)\b)/g,
      (original, whole, n, part: string) => {
        const denominator = unitsPerLength[part.replace(/s$/, '')];
        const numerator = !n || n === 'a' || n === 'an' ? 1 : Number(n);
        // "Four half-inch" is a quantity of four, not two inches.
        if (numerator >= denominator || numerator % 2 === 0)
          return whole || part.endsWith('s') ? original : n + ' ' + 1 / denominator;
        return String(Number(whole || 0) + numerator / denominator);
      });
}
const inches = (text: string) => [...text.matchAll(/\b(\d+(?:\.\d+)?)(?:[ -]?inch(?:es)?\b|\s*(?:["″]|in\.))/g)]
  .map(m => Number(m[1]));

// Measurements describe a product, never how many to buy. The original
// words remain available to every other check and to the reviewer.
export function withoutDimensions(sentence: string) {
  return fractionalLengths(spokenMeasures(sentence)).replace(
    /\b\d+(?:\.\d+)?(?:[ -]?(?:inches|inch|feet|foot|ft|yards?|met(?:er|re)s?|mm|cm|m|watts?|w|volts?|v|ports?|ghz|tb|terabytes?|gb|gigabytes?|u)\b|\s*(?:["'′″°]|in\.))|\b\d+\.\d+\b/g,
    ' ',
  );
}

type Stock = { name: string; sku: string; model: string; manufacturer: string; unit: string };
type Count = { sales: number; physical: number; quote: string };
type Scope = { room: string; byQuote: Map<string, Set<string>>; transcript?: string[]; raw?: string };
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hardware = /\b(?:bars|screws|anchors|inserts|blanks|jacks|connectors|couplers|couplings|straps|blocks|cards|brackets|tiles|cables|channels)\b/i;
const channel = /^(?:(?:front|rear|side|back|height|center|surround|atmos) ){0,2}(?:fronts?|surrounds?|heights?|rears?|channels?|center|left and right)$/;
const uncertain = /\?|\b(?:if|or|unless|maybe|might|could|would|example|per|each|already|existing|reuse|optional|later|instead of)\b|\b\d+ to \d+\b/i;

const wordsOf = (s: string) => spokenMeasures(s.replace(/^[\w '-]{1,32}:\s*/, '')).replace(/[.!]$/, '').trim();

// Hidden speech can disqualify a decision but cannot supply the offer,
// acceptance or count. Compare voices before stripping role labels.
function withdrawnDecision(raw: string, exchange: string[], model: string, choice?: string) {
  const offer = exchange[0], answer = exchange.at(-1)!;
  const from = raw.indexOf(offer), to = raw.indexOf(answer);
  if (from < 0 || to <= from || raw.lastIndexOf(offer) !== from || raw.lastIndexOf(answer) !== to) return true;
  if (choice) {
    const prior = raw.indexOf(choice);
    if (prior < 0 || prior >= from || raw.lastIndexOf(choice) !== prior || orderVeto(raw.slice(prior, from))) return true;
  }
  if (selfApproval(raw, offer, answer) || orderVeto(answer)) return true;
  let gap = raw.slice(from, to);
  for (const visible of exchange.slice(0, -1)) gap = gap.replace(visible, '');
  if (orderVeto(gap)) return true;

  // A bare pronoun can revise the immediately preceding purchase.
  // After the subject changes, require the same product by name.
  const later = raw.slice(to + answer.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
  const family = model.split(' ').at(-1) + ' speakers';
  return later.some((sentence, i) => {
    const s = wordsOf(sentence.replace(/^\s*\[?[\d:.]+\]?\s+/, ''));
    // A lead or a stand for the speakers is its own purchase.
    if (!/[,;]|\b(?:and|but)\b/.test(s) &&
        /\b(?:stands?|brackets?|mounts?|wires?|wiring|cables?|leads?|amps?) for (?:them|those|these|the|this|that)(?: [\w -]{0,50}?(?:speakers?|pair))?\??$/.test(s)) return false;
    const text = ' ' + normalize(s).replace(/(\d)s\b/g, '$1') + ' ';
    const named = model.length >= 3 && text.includes(' ' + model + (/\d/.test(model) ? ' ' : ' speakers '));
    if (named && orderVeto(s)) return true;
    if (i) return false;
    const change = s.replace(/^(?:(?:actually|please|well|instead|on second thought)[, ]+)*/, '');
    if (/^(?:change the count|(?:add|order|get) (?:another|a second|\d+ more) (?:pairs?|speakers?))\b/.test(change)) return true;
    const article = /\b(?:the|these|those|both|that) (?:speakers|pairs?)\b|\b(?:my own|our own)$/;
    return immediateVeto(change) ||
      ((article.test(change) || text.includes(' ' + family + ' ')) && orderVeto(change));
  });
}

// Resolve a proposed pair or room distribution against its cited reply.
// Only normalize the count for the regular package and destination checks.
// Preserve the original product offer, even if the reader cited it last.
function confirmedDistribution(stock: Stock, quotes: string[], scope: Scope, head: string, series: string) {
  const { transcript, byQuote } = scope;
  const pair = /^(?:(?:how|what) about|would you like|should we (?:use|order|get)) (?:a|1) pair of /;
  const described = /^(.+?) would be (?:a|1) (?:single )?pair of (.+)$/;
  const suggest = /^(?:(?:how|what) about|we could (?:put|use|place|install)) /;
  const offers = quotes.filter(q => {
    const s = wordsOf(q);
    return pair.test(s) || described.test(s) || (/^\d+ (?:of those|of these|speakers|in|for|on|at)\b/.test(s.replace(suggest, '')) &&
      (suggest.test(s) || /\bwould\b/.test(s)));
  });
  if (!offers.length) return;
  const [quote] = offers;
  const proposal = wordsOf(quote).replace(/\?$/, '');
  const rooms = byQuote.get(quote);
  if (!transcript || offers.length !== 1 || !rooms?.has(scope.room) ||
      quotes.some(q => rooms.size !== byQuote.get(q)?.size || [...rooms].some(r => !byQuote.get(q)?.has(r)))) return null;
  const start = transcript.indexOf(quote);
  if (start < 0 || start !== transcript.lastIndexOf(quote)) return null;
  const assigned = described.exec(proposal);
  const raw = scope.raw ?? transcript.join('\n');
  // A reply that names the exact model can follow other items in the
  // same offer. An unnamed assent can only follow placement or wiring.
  const position = /^1 (?:speaker )?(?:on|at|by) each (?:of )?(?:(?:these|those|the|side) )*(?:shelf|shelves|stands?|built-ins?|bookcases?|cabinets?|sides?)(?: (?:just )?(?:behind|beside|near) (?:your|the) (?:seat|sofa|couch))?$/;
  const wiring = /^(?:the |those )?(?:old |existing )?speaker (?:wires?|wiring|leads?|cables?) (?:come up|end|are|is) (?:right |already )?(?:here|there|in place)$/;
  let end = start + 1;
  while (end <= start + 2 && transcript[end] && (position.test(wordsOf(transcript[end])) || wiring.test(wordsOf(transcript[end])))) end++;
  if (assigned) {
    const replies = quotes.filter(q => /\b(?:this|that|the) pair of /.test(wordsOf(q)));
    if (replies.length !== 1) return null;
    end = transcript.indexOf(replies[0]);
    const gap = raw.slice(raw.indexOf(quote) + quote.length, raw.indexOf(replies[0])).trim();
    if (end <= start || selfApproval(raw, quote, replies[0], true) ||
        /\n|\b(?:speakers|pairs?|packs?|additional|another|more|instead|(?:just|only|at most) \d+)\b/.test(spokenMeasures(gap)) ||
        (' ' + normalize(gap) + ' ').includes(' ' + series + ' ')) return null;
  }
  const answer = transcript[end];
  if (!answer || !quotes.includes(answer) || transcript.indexOf(answer) !== transcript.lastIndexOf(answer)) return null;
  const name = normalize(spokenMeasures(stock.name.split(/[([]/)[0]));
  const maker = normalize(spokenMeasures(stock.manufacturer));
  // Catalog titles can use a shorter brand than the supplier record.
  // Still require every word of the title in the product citation.
  const brand = name.startsWith(maker + ' ') ? maker : maker.split(' ')[0];
  if (!brand || !name.startsWith(brand + ' ')) return null;
  const model = name.slice(brand.length + 1).replace(/ (?:loud)?speakers?$/, '');
  const onePair = !!assigned || pair.test(proposal);
  if (onePair && (rooms.size !== 1 || quotes.some(q => !transcript.slice(start, end + 1).includes(q)))) return null;
  const choice = onePair ? undefined : transcript[start - 1];
  if (withdrawnDecision(raw, assigned ? [quote, answer] : transcript.slice(start, end + 1), assigned ? series : model, choice)) return null;
  const finish = /\b(?:black|white|walnut|oak|silver|gr[ae]y)\b/;
  const color = finish.exec((stock.name + ' ' + stock.model).toLowerCase())?.[0];
  const matchesTitle = (title: string) => normalize(title.replace(finish, '')) === name && (!color || title.split(' ').includes(color));
  const reply = wordsOf(answer).replace(/^(?:yes|okay|ok|(?:those|these|that) (?:will|would) (?:fit|work)),? /, '');
  if (assigned) {
    const place = normalize(spokenMeasures(scope.room)).replace(/^the /, '');
    const role = normalize(assigned[1]).replace(/^(?:for|in|at) (?:the )?/, '');
    const title = assigned[2];
    const order = /^(?:please )?(?:order|get|bring|supply|provide|buy|include) (?:this|that|the) pair of (.+?)(?: and (?:the )?(?:1|a) ([a-z][\w-]*\d[\w-]*) [a-z-]+)?$/.exec(reply);
    if (!order || orderVeto(quote) || !matchesTitle(title) || !place || !role.startsWith(place + ' ') ||
        !channel.test(role.slice(place.length + 1).replace(/^the /, '')) ||
        !/[a-z]/.test(series) || !/\d/.test(series) || (order[2] && series.split(' ').includes(order[2]))) return null;
    const chosen = normalize(order[1]);
    // A spoken model name can be plural. A suffix on a part number
    // could instead be a different model revision.
    const plural = / [a-z]{2,}$/.test(series);
    if (![series, brand + ' ' + series].some(id => chosen === id || (plural && chosen === id + 's'))) return null;
    return { quote, order: '1 pair of ' + head, approval: answer };
  }
  const decision = /^(?:(?:let's|we'll|please) )?(?:go ahead with|do|order|get|take|buy|use|include) (.+)$/.exec(reply)?.[1];
  if (!decision) return null;
  if (pair.test(proposal)) {
    const subject = proposal.replace(pair, '');
    const title = subject.split(/ (?:in|on|at|for) /)[0];
    if (uncertain.test(subject) || /[,;]|\b(?:not|instead|plus|but|and|my|our|skip|cancel|only)\b/.test(subject) ||
        !/^(?:that|those|them|that pair|those speakers)$/.test(decision) ||
        !matchesTitle(title)) return null;
    return { quote, order: '1 pair of ' + head + subject.slice(title.length) };
  }

  // A shorthand model in the final count needs the full catalog name
  // immediately before the suggested split, with matching finishes.
  const total = /^(?:those |these |the )?([1-9]\d{0,2}) (.+?)(?: (?:exactly |just )?(?:where|as) (?:you |we )?(?:said|suggested|planned|discussed|proposed))?$/.exec(decision);
  if (!choice || !total || rooms.size < 2 || !quotes.includes(choice) || transcript.indexOf(choice) !== transcript.lastIndexOf(choice) ||
      quotes.some(q => !transcript.slice(start - 1, end + 1).includes(q)) || !/\d/.test(model) || !/[a-z]/.test(model) ||
      (color && ![choice, answer].every(q => normalize(q).split(' ').includes(color))) ||
      !(' ' + normalize(wordsOf(choice)) + ' ').includes(' ' + name + ' ') || uncertain.test(wordsOf(choice)) ||
      /\b(?:not|own|my|our|have|instead|skip|cancel|another|and|but)\b/.test(wordsOf(choice))) return null;
  const item = normalize(total[2].replace(finish, '')).replace(/ speakers?$/, '').replace(/(\d)s$/, '$1');
  if (item !== model && item !== brand + ' ' + model) return null;
  const parts = proposal.replace(suggest, '').split(/[,;]\s*(?:(?:with|and|plus) )?| (?:with|and|plus) /);
  if (parts.length !== rooms.size) return null;
  const counts = [total[1] + ' ' + head];
  for (const clause of parts) {
    const part = /^([1-9]\d{0,2}) (?:more )?(?:of (?:those|these) )?(?:speakers )?(?:(?:spread|placed|spaced) )?(?:in|for|on|at|along|across|around|throughout) (.+?)(?: would (?:give|allow|let|help) ([a-z ]{1,50}))?$/.exec(clause);
    if (!part || (part[3] && (uncertain.test(part[3]) || /\b(?:not|own|have|except|but|instead|buy|cancel|skip|speakers?|pairs?)\b/.test(part[3])))) return null;
    counts.push(part[1] + ' ' + head + ' in ' + part[2]);
  }
  return { quote, order: counts.join(', ') };
}

// Respect explicit catalog packaging, including products whose sales
// unit is "Each" because each sale contains a pair or a whole pack.
// Undefined leaves normal evidence checks alone. Null holds a conflict.
const salesBundle = /[([](?:[^()[\]]{1,32}, *)?(pair|(\d{1,3})[ -]pack)[)\]]$/i;
export function packageSize(stock: Pick<Stock, 'name' | 'unit'>) {
  // A catalog can sell one boxed pair as "Each". A bare "Pack" without
  // contents establishes no conversion between installations and sales.
  const bundle = salesBundle.exec(stock.name.trim());
  if (!bundle && !/^pair$/i.test(stock.unit)) return /^pack$/i.test(stock.unit) ? null : undefined;
  if (!/^(?:ea|each|pair|pack)$/i.test(stock.unit)) return null;
  const size = bundle?.[2] ? Number(bundle[2]) : 2;
  return size < 2 || (size !== 2 && /^pair$/i.test(stock.unit)) ? null : size;
}

export function packagedQuantity(
  stock: Stock, quantity: number, quotes: string[],
  scope?: Scope,
) {
  const packaging = packageSize(stock);
  if (packaging == null) return packaging;
  const size = packaging;
  const bundle = salesBundle.exec(stock.name.trim());
  const models = [stock.sku, stock.model.split('(')[0]].map(s => s.trim().toLowerCase())
    .filter(m => /^[a-z][a-z0-9-]*\d[a-z0-9-]*$/.test(m));
  const head = normalize(stock.name.split(/[([]|\bwith\b/i)[0]).split(' ').at(-1)!;
  // A singular noun after a larger number often modifies a system
  // description (e.g. a seven speaker layout), not a direct count.
  const singular = (w: string) => w + 's' === head ||
    (head.endsWith('ies') && w === head.slice(0, -3) + 'y');
  const article = (w: string) => w === head || w === head + 's';
  const sizes = new Set(inches(fractionalLengths(spokenMeasures(stock.name))));
  if (!sizes.size) inches(fractionalLengths(spokenMeasures(stock.model))).forEach(n => sizes.add(n));
  const label = ' ' + normalize(withoutDimensions([stock.name.slice(0, bundle?.index), stock.model, stock.manufacturer].join(' '))) + ' ';
  const inLabel = (term: string) => label.includes(' ' + normalize(term) + ' ');

  // A literal catalog title ending in "(Pair)" or "(N-Pack)" names
  // the selling unit. Preserve the original citation and all qualifications.
  const title = bundle && head ? spokenMeasures(stock.name.trim()) : '';
  const roomName = (room: string) => normalize(spokenMeasures(room)).replace(/^the /, '');
  const place = roomName(scope?.room ?? '');

  // "In here" needs the last spoken location. An abbreviated destination
  // also needs a nearby reference to the full room as the current one.
  function localRoom(quote: string, room: string) {
    if (place && room === place) return true;
    // A role can follow the entire room name, e.g. “the den rear channels”.
    if (place && /^(?:loud)?speakers?$/.test(head) && room.startsWith(place + ' ') &&
        channel.test(room.slice(place.length + 1))) return true;
    const speech = scope?.transcript;
    const i = speech?.indexOf(quote) ?? -1;
    if (!scope || !place || !speech || i < 0 || i !== speech.lastIndexOf(quote)) return false;
    const before = speech.slice(Math.max(0, i - 3), i).reverse();
    if (room === 'here' || room === 'this room') {
      const last = before.find(s => /\b(?:in|into|at|to|this is) /.test(roomName(s)));
      if (!last || !new RegExp('\\b(?:in|into|at|over to|across to|this is) (?:the )?' + place +
          '(?:$| (?:here|now|already|is|has|we|i)\\b)').test(roomName(last))) return false;
      // A room change hidden by filtering still breaks the reference.
      const raw = scope.raw ?? speech.join('\n');
      const start = raw.indexOf(last), end = raw.indexOf(quote);
      return start >= 0 && start === raw.lastIndexOf(last) && start < end &&
        !/\b(?:in|into|at|to|this is) /i.test(raw.slice(start + last.length, end));
    }
    if (!place.startsWith(room + ' ') || !/\bhere (?:in|at)\b/.test(wordsOf(quote))) return false;
    const sites = [...scope.byQuote.values()].flatMap(group => [...group].map(roomName));
    if (sites.some(site => site !== place && (site === room || site.startsWith(room + ' ')))) return false;
    const nearby = before.concat(speech.slice(i + 1, i + 4)).map(roomName);
    return nearby.some(s => new RegExp('\\b(?:here (?:in|at) (?:the )?' + place + '$|(?:in|at) (?:the )?' + place + ' here\\b)').test(s));
  }

  const recapOf = (s: string) =>
    /^(?:that(?:'s|'ll be| will be)|(?:this|that|which) (?:is|makes|leaves|gives)(?: us| you)?|so) (\d+|a) (\w+)\b(?: (?:in )?total)?/.exec(s);
  const packageRecap = (s: string) => {
    const recap = recapOf(s);
    return recap && /^(?:pairs?|packs?|cartons?|box(?:es)?)$/.test(recap[2]) ? recap : null;
  };

  const packDescription = /^(?:the )?(.+?) (?:comes?|ships?|(?:is|are) sold) in (pairs|packs(?: of (\d+))?|(?:an? )?(\d+)[ -]packs?)$/;
  // A second sentence can supply the number of complete packages when
  // its immediate predecessor names the exact product and how it is sold.
  function packageOrder(quote: string): Count | null | undefined {
    const order = /^(?:(?:please|let's|we'll|we will) )?(?:get|order|supply|provide|include|quote|install|add|use) (?:just )?([1-9]\d{0,2}|a) (?:of (?:those|these|the) )?(pairs?|packs?) (?:here )?(?:for|at|in|on) (?:the )?([a-z0-9 -]+)$/.exec(wordsOf(quote));
    if (!order) return;
    const speech = scope?.transcript;
    const i = speech?.indexOf(quote) ?? -1;
    if (!speech || i < 1) return;
    const source = speech[i - 1];
    const pack = packDescription.exec(wordsOf(source));
    // The short order interpretation applies only to a just-described
    // sales unit. Otherwise let the regular product/count checks run.
    if (!pack) return;
    const raw = scope?.raw ?? speech.join('\n');
    const firm = /^we(?:'ll| will) /.test(wordsOf(quote));
    const supplier = firm && installerTurn(quote, raw);
    if (firm && !supplier && /^(?:owner|client|customer|builder|electrician|contractor):/i.test(quote)) return null;
    if (i !== speech.lastIndexOf(quote) || scope?.byQuote.get(quote)?.size !== 1 ||
        !scope.byQuote.get(quote)?.has(scope.room) ||
        !localRoom(quote, roomName(order[3])) ||
        orderVeto(supplier ? wordsOf(quote).replace(/^we(?:'ll| will) /, '') : quote)) return null;
    if (!quotes.includes(source) || orderVeto(source) || (pack[2] === 'pairs') !== order[2].startsWith('pair') ||
        (pack[2] === 'pairs' ? 2 : Number(pack[3] ?? pack[4] ?? size)) !== size) return null;
    if (!adjacentTurns(raw, source, quote)) return null;
    const finish = /^(black|white|oak|walnut|silver|gr[ae]y) /;
    const color = finish.exec(pack[1])?.[1];
    if (color && !normalize(stock.name + ' ' + stock.model).split(' ').includes(color)) return null;
    const subject = normalize(pack[1].replace(finish, '').replace(/(\d)s\b/g, '$1'));
    const id = subject.endsWith(' ' + head) ? subject.slice(0, -head.length - 1) : subject;
    const maker = normalize(stock.manufacturer);
    const exact = [stock.model.split(/[|([]/)[0], stock.sku].map(normalize)
      .some(m => /[a-z]/.test(m) && /\d/.test(m) && (id === m || id === maker + ' ' + m));
    if (!exact && subject !== normalize(stock.name.split(/[([]/)[0])) return null;
    const sales = Number(order[1]) || 1, physical = sales * size;
    // A speaker explaining a pack cannot approve their own suggestion.
    // They can restate an agreed physical count in complete sales units.
    if (selfApproval(raw, source, quote)) {
      const stated = speech[i-2];
      if (!stated || !quotes.includes(stated) || !adjacentTurns(raw, stated, source) ||
          !supplier || orderVeto(stated) || uncertain.test(stated) ||
          (withoutDimensions(stated).match(/\b\d+\b/g) ?? []).join(' ') !== String(physical)) return null;
    }
    // The reader may cite an earlier physical count as well as a sales
    // recap. Neither is an additional order.
    if (quotes.some(q => q !== source && q !== quote && !(q === speech[i + 1] && packageRecap(wordsOf(q))) &&
        (withoutDimensions(q).match(/\b\d+\b/g) ?? []).some(n => Number(n) !== physical))) return null;
    return { sales, physical, quote };
  }

  // Cross-check a direct package order against the number of groups
  // times the units needed per group. Never bill a rate on its own.
  function groupedOrder(): Count | null | undefined {
    if (!scope?.transcript || !quotes.some(q => /\bper\b/i.test(q))) return;
    const cited = scope.transcript.filter(q => quotes.includes(q));
    if (!cited.length) return;
    const quote = cited.at(-1)!;
    const [request, ...rest] = wordsOf(quote).split(/[,;]\s*/);
    const order = /^(?:please )?(?:bring|buy|get|order|supply|provide|include|add|quote) (?:the |those |these )?([1-9]\d{0,2}) (box(?:es)?|packs?|cartons?)$/.exec(request);
    if (!order) return;
    const context = ' ' + normalize(cited.slice(0, -1).map(wordsOf).join(' ')) + ' ';
    const rate = new RegExp('\\b(\\d+) ' + head + ' per ([a-z]+)\\b').exec(context);
    if (!rate) return;
    const carton = order[2].replace(/(?:es|s)$/, '');
    const contents = new RegExp('\\b(\\d+) (?:to a|in (?:a|each)|per) ' + carton + '\\b').exec(context);
    const groups = new RegExp('\\b(\\d+) ' + rate[2] + '(?:es|s)\\b').exec(context);
    const sales = Number(order[1]), physical = sales * size;
    const product = ' ' + normalize(spokenMeasures(stock.name.split(/[([]/)[0])) + ' ';
    if (!groups || !contents || Number(contents[1]) !== size || Number(groups[1]) * Number(rate[1]) !== physical ||
        !context.includes(product) || /\b\d+\b/.test(context.replace(product, ' ').replace(groups[0], '').replace(rate[0], '').replace(contents[0], '')) ||
        cited.length !== quotes.length || cited.some(q => scope.byQuote.get(q)?.size !== 1 || !scope.byQuote.get(q)?.has(scope.room))) return null;
    const raw = scope.raw ?? scope.transcript.join('\n');
    const start = raw.indexOf(cited[0]), end = raw.indexOf(quote);
    if (start < 0 || start >= end || start !== raw.lastIndexOf(cited[0]) || selfApproval(raw, cited[0], quote) ||
        orderVeto(raw.slice(start, end)) || uncertain.test(quote)) return null;
    const gap = wordsOf(cited.slice(0, -1).reduce((s, q) => s.replace(q, ''), raw.slice(start, end)).trim());
    if (gap && (!new RegExp('\\b' + rate[2] + '(?:es|s)\\b').test(gap) || /\b\d+\b/.test(gap) ||
        (/\bboth\b/.test(gap) && Number(groups[1]) !== 2))) return null;
    // A trailing clause must have its own subject and no reference
    // to the ordered goods, an alternative, a condition or another count.
    if (rest.some(s => !/^(?:i|we|you|they)(?:'ll| will| can| are| am) /.test(s) ||
        orderVeto(s.replace(/^\S+ /, '')) || /\b(?:\d+|boxes|cartons?|packs?|it|them|those|these|all|both|except|additional)\b/.test(s) ||
        normalize(s).split(' ').some(article))) return null;
    return { sales, physical, quote };
  }

  // Never create an order from a recap. Use it to reject inconsistent
  // quantities and check withdrawals, including filtered speech.
  function consistent(quote: string, sales: number) {
    const raw = scope?.raw ?? scope?.transcript?.join('\n') ?? quote;
    const colors = /\b(?:black|white|oak|walnut|silver|gr[ae]y)\b/g;
    const finish = normalize(stock.name + ' ' + stock.model).match(colors);
    if (finish && wordsOf(quote).match(colors)?.some(color => !finish.includes(color))) return false;
    const i = raw.indexOf(quote);
    if (i < 0 || i !== raw.lastIndexOf(quote)) return false;
    if (withdrawnLater(raw.slice(i + quote.length), head, scope?.room ?? '')) return false;
    const [next, after] = raw.slice(i + quote.length).trim().split(/\r?\n\s*|(?<=[.!?])\s+/, 2).map(wordsOf);
    // Installation and spare quantities describe the contents of the
    // ordered packs. A conflicting split cannot substantiate the sale.
    const split = /^(?:install|use|fit) (\d+) and (?:leave|save|keep) (?:the (?:other|remaining) )?(\d+)(?: (?:as )?(?:spares|extras))?$/.exec(next);
    if (split && Number(split[1]) + Number(split[2]) !== sales * size) return false;
    const recap = packageRecap(next);
    if (recap && (recap[0] !== next || (recap[1] === 'a' ? 1 : Number(recap[1])) !== sales ||
        (recap[2].startsWith('pair') && size !== 2))) return false;
    const follow = ((recap ? after : next) ?? '').replace(/\bget\b/, 'buy');
    const same = /\b(?:pairs?|packs?|cartons?|box(?:es)?)\b/.test(follow) || normalize(follow).split(' ').some(article);
    const count = /\b(a|\d+) (?:pairs?|packs?|cartons?|box(?:es)?)\b/.exec(follow);
    const sides = /^(?:a|\d+) (?:pairs?|packs?) (?:down |on |at )?(?:either|each) (?:side|end)$/.test(follow);
    const revision = /^(?:actually[, ]+)?(?:only|just|at most|no more than) \d+(?: ([a-z]+))?$/.exec(follow);
    if (revision && (!revision[1] || article(revision[1]) || singular(revision[1]))) return false;
    return (!count || (Number(count[1]) || 1) * (sides ? 2 : 1) === sales) &&
      !immediateVeto(follow.replace(/^\w+ (?=(?:only|just) \d+$)/, '')) &&
      !(same && (orderVeto(follow) || /\b(?:another|additional|more)\b/.test(follow)));
  }

  // A model and carton size can be cited in several rooms. Confirm the
  // physical order only in the room with its own placement and agreement.
  // Two sides or ends corroborate a total, never create one on their own.
  function placedOrder() {
    if (!scope?.transcript || !place) return;
    const { transcript, byQuote, room } = scope;
    const layout = /^([1-9]\d{0,2}) (?:(?!on |at |down |along )([a-z]+) )?(?:(?:on|at|down|along) )?(?:each|either) (?:side|end) (?:of|in|at) (?:the )?([a-z0-9 -]+)(?:, (?:aim|turn|point|tilt)ed [a-z' -]+)?$/;
    const carton = /^(?:they|these|those) (?:come|ship|are sold) (\d+) (?:to a|per|in a|in each) (?:box|carton|pack)$/;
    const unit = quotes.find(q => carton.test(wordsOf(q)));
    const location = quotes.find(q => layout.test(wordsOf(q)));
    if (!location || !unit) return;
    const cited = transcript.filter(q => quotes.includes(q));
    const [quote, first, second, answer] = cited;
    if (!answer || cited.length !== quotes.length || cited.length !== 4 ||
        ![first, second].every(q => q === location || q === unit) ||
        cited.some(q => !byQuote.get(q)?.has(room) || orderVeto(q)) ||
        byQuote.get(location)?.size !== 1 || byQuote.get(answer)?.size !== 1 ||
        !/^(?:yes|okay|ok|good|great|perfect|sounds good|let's do (?:it|that)|go ahead)$/.test(wordsOf(answer))) return null;

    // Match plural number words without stripping a real revision letter.
    const spoken = wordsOf(quote.replace(/\b([a-z]+)s\b/gi, (word, base) => /^\d+$/.test(spokenMeasures(base)) ? base : word));
    const order = /^(?:(?:(?:i|we)(?:'d| would| can)|let's|please) )?(?:use|get|add|order|install|place|put|supply) (\d+) (?:of )?(?:the )?(.+)$/.exec(spoken);
    const split = layout.exec(wordsOf(location))!;
    const physical = Number(order?.[1]), sales = physical / size;
    if (!order || !physical || !Number.isInteger(sales) || Number(carton.exec(wordsOf(unit))![1]) !== size ||
        (split[2] && !article(split[2]) && !singular(split[2])) ||
        physical !== 2 * Number(split[1]) || roomName(split[3]) !== place) return null;

    const model = stock.model.split(/[|([]/)[0].trim().toLowerCase();
    const brand = stock.manufacturer.toLowerCase().split(' ')[0];
    const color = /\b(?:in )?(white|black|silver|oak|walnut|gr[ae]y)\b/;
    const label = order[2].replace(/,? (?:on|at) (?:the )?(?:walls?|ceiling|shelves|stands?)(?: (?:out |in )?here)?$/, '')
      .replace(color, '').trim().replace(/ *,? (?:the )?(?:dash|hyphen) (\d+) (?:model|version)$/, '-$1').replace(/ +/g, ' ');
    const named = brand + ' ' + model;
    if (!brand || !/\d/.test(model) || (label !== named && label !== named+' '+head) ||
        color.exec(order[2])?.[1] !== color.exec((stock.name+' '+stock.model).toLowerCase())?.[1]) return null;

    const raw = scope.raw ?? transcript.join('\n');
    if (selfApproval(raw, quote, answer, true) || withdrawnDecision(raw, cited, model) ||
        !adjacentTurns(raw, quote, first) || !adjacentTurns(raw, first, second) || !consistent(answer, sales)) return null;
    // Omitted speech cannot provide a count or an approval. Even a
    // recap between the offer and reply can veto a conflicting quantity.
    const gap = wordsOf(raw.slice(raw.indexOf(second) + second.length, raw.indexOf(answer)).trim());
    if (gap) {
      const recap = packageRecap(gap);
      if (!recap || (recap[1] === 'a' ? 1 : Number(recap[1])) !== sales || (recap[2].startsWith('pair') && size !== 2) ||
          !/^(?: (?:out |in )?here)?$/.test(gap.slice(recap[0].length))) return null;
    }
    return { quote, physical, sales, confirmedOffer: quote, rounding: undefined };
  }

  // A short reply can confirm the identified package only once and in
  // one room. Check the full exchange for a competing order or withdrawal.
  function agrees(offer: string, answer: string, sales: number) {
    const raw = scope?.raw ?? scope?.transcript?.join('\n');
    if (!raw || orderVeto(answer) || selfApproval(raw, offer, answer, true) ||
        !consistent(answer, sales) || raw.indexOf(offer) !== raw.lastIndexOf(offer)) return false;
    const offered = installerTurn(offer, raw) ? wordsOf(offer).replace(/^(?:i|we) (?:will|can) /, '') : offer;
    if (orderVeto(offered)) return false;
    const gap = raw.slice(raw.indexOf(offer) + offer.length, raw.indexOf(answer));
    return !gap.split(/\r?\n|(?<=[.!?])\s+/).some(s => {
      if (immediateVeto(s) || /\b(?:pairs?|packs?|cartons?|box(?:es)?|add|order|suppl\w*|provid\w*|sourc\w*|purchas\w*|bring\w*|buy\w*|include|substitute|example|belongs?|owns?|yours)\b/i.test(s) ||
          /\b(?:different|other|old|previous|last|another) (?:job|project|property|site|order|home|house)\b/i.test(s)) return true;
      if (normalize(s).split(' ').some(w => article(w) || singular(w)))
        return orderVeto(s) || !/\b(?:all|total|altogether|individual)\b/.test(s);
      // Distinguish a placement instruction from a refusal of the order.
      return orderVeto(wordsOf(s).replace(/^(?:no [a-z]+s|keep the (?:first|second|third) 1) (?=(?:in|on|at) the )/, ''));
    });
  }

  const placement = placedOrder();
  if (placement !== undefined)
    return placement && (quantity === placement.sales || quantity === placement.physical) ? placement : null;

  // Reusing the connecting wire is independent of buying a new device.
  const orderPart = (s: string) => /^(?:cables?|wires?|wiring)$/.test(head) ? s :
    s.replace(/ using (?:the |our |your )?(?:cables?|wires?|wiring) (?:that(?:'s| is| are) )?(?:already )?(?:there|in place)[.! ]*$/, '');

  // Only a destination belongs in the room comparison. Speakers also
  // have channel assignments, mounting surfaces and a signal source.
  // Start at the article so a later preposition cannot hide a wrong room.
  function destinationOf(text: string, order: string) {
    const words = text.split(' ');
    const i = words.findIndex((w, n) => article(w) && /^(?:in|for|on|at)$/.test(words[n + 1]));
    if (i === -1) return;
    // A mounting position can precede the location, and a purpose or
    // signal source can follow it. Keep the full noun, not a substring.
    const speaker = /^(?:loud)?speakers?$/.test(head);
    const detail = words.slice(i + 2).join(' ').replace(/ for (?:those|these|this|that) .+$/, '');
    const site = speaker ? detail.replace(
      / (?:from|fed by|connected to|powered by|driven by) (?:(?:this|that|our|the|an?|existing|new) )*(?:amp|amplifier|receiver|avr)(?: (?:in|at) .+)?$/, '',
    ) : detail;
    const where = (['on', 'for'].includes(words[i + 1]) ? site.replace(/^.+ (?:in|at) /, '') : site).replace(/^the /, '');
    if (where === 'total') return;
    if (!speaker) return where;
    if (channel.test(where) ||
        /^(?:top of )?(?:(?:this|that|these|those|the|both|\d+) )*(?:cabinets?|towers?|stands?|bookshelves|shelves|shelf|ledges?|sides?|walls?|ceiling)$/.test(where))
      return orderVeto(order) ? where : undefined;
    const surface = /^(?:(this|that) )?(.+) (?:ceiling|wall)$/.exec(where);
    if (surface) {
      if (surface[2] === place) return place;
      if (surface[1] && place.endsWith(' ' + surface[2]) &&
          quotes.some(q => (' ' + roomName(q) + ' ').includes(' ' + place + ' '))) return place;
    }
    return where;
  }

  // Count the article immediately after the number. Do not jump over a
  // different purchase, a second quantity or an unrelated location.
  let unresolved = false;
  function countFor(clause: string, quote: string, continuation?: string): Count | undefined | null {
    // “Replace six in the hall with ...” still gives a physical count.
    // Only cross the verified destination, never an arbitrary description.
    const replacement = clause.replace(
      /\b((?:replace|swap out|change out) (?:all )?\d+) (?:in|at|on) (?:the )?([a-z0-9 -]{1,60}?) (?:with|for) (?:the )?/,
      (whole, order, room) => place && normalize(room) === place ? order + ' ' : whole,
    );
    // “Two packs” counts sales. “Two eight-packs” states both a sale count and a package size.
    const words = withoutDimensions(orderPart(replacement))
      .replace(/\banother (?=pairs?\b|packs?\b)/g, 'a ')
      .replace(/\b(\d+) more\b/g, '$1')
      .replace(/\b(\d+|an?)\s+(\d+)[ -]packs?\b/g, '$1 $2pack')
      .replace(/\b(?:box(?:es)?|cartons?) of (\d+)\b/g, '$1pack')
      .replace(/\b(packs?) of (\d+)\b/g, '$2$1')
      .replace(/\b(\d+)-(packs?)\b/g, '$1$2')
      .replace(/\b([2-9]|\d{2,}) pack\b/g, '$1pack')
      .trim().split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const standalone = /^(\d+)packs?$/.exec(words[i]);
      if ((!standalone && !/^(?:[1-9]\d{0,2}|an?)$/.test(words[i])) || (i && inLabel(words[i-1]+' '+words[i]))) continue;
      let j = i + 1;
      // Color and finish may qualify the package or its contents.
      while (/^(?:new|single|black|white|oak|walnut|silver|gray|grey)$/.test(words[j])) j++;
      const pack = standalone ?? /^(?:(\d+)?packs?|pairs?)$/.exec(words[j]);
      // An unrecognized qualifier cannot erase an explicit count and
      // turn a request for several units into an assumed single sale.
      if (pack && words.slice(j, j+10).some(w => article(normalize(w)))) unresolved = true;
      if (Number(words[i]) > 1 && (pack || words.slice(j, j+6).some(w => {
        const term = normalize(w);
        return article(term) || models.includes(term);
      }))) unresolved = true;
      if (pack && !standalone) j++;
      for (; j < words.length && j - i <= 9; j++) {
        const word = words[j].replace(/[.,!?;:]$/, '');
        // A later room may omit only the already identified article,
        // e.g. "two speakers for the den and two for the loft".
        const tail = continuation && /^(?:in|for)$/.test(word) &&
          normalize(words.slice(j+1).join(' ')).replace(/^the /, '') === continuation;
        const suffix = article(word) || singular(word) ? /^(?:(\d+)?packs?|pairs?)[.!]?$/.exec(words[j+1]) : null;
        if (models.some(m => word === m || word === m + 's') || article(word) || tail || suffix ||
            (singular(word) && /^(?:1|an?)$/.test(words[i]))) {
          const unit = pack ?? suffix;
          if (standalone?.[0].endsWith('s') || (pack && suffix) || unit?.[1] === '0') return null;
          // A size cannot be used as a count or silently changed to fit a different item.
          if (uncertain.test(words.join(' ')) || (sizes.size === 1 && inches(clause).some(n => !sizes.has(n)))) return null;
          const n = Number(words[i]) || 1;
          if (unit) {
            const stated = unit[0].startsWith('pair') ? 2 : Number(unit[1]) || size;
            return stated === size ? { sales: n, physical: n * size, quote } : null;
          }
          // Round up consumables only. Never silently add a spare device.
          if (n % size && (size === 2 || !hardware.test(stock.name))) return null;
          return { sales: Math.ceil(n / size), physical: n, quote };
        }
        if (/^(?:of|the|those|these|new|individual|smaller|larger|white|black)$/.test(word)) continue;
        // Model and brand names can contain numbers. Only cross a
        // separate number when its preceding word names the same series.
        if (!inLabel(/^\d+$/.test(word) ? words[j-1]+' '+word : word)) break;
      }
    }
  }

  // A room tally describes the whole system. Only a separately named
  // product with its own physical count can stand apart from that tally.
  // Use the model words shared by the catalog title and model field.
  const series = normalize(stock.model.split(/[|([]/)[0]).split(' ');
  const catalogName = ' ' + normalize(stock.name.split(/[([]/)[0]) + ' ';
  while (series.length && !catalogName.includes(' ' + series.join(' ') + ' ')) series.pop();
  const model = series.join(' ');
  // A pluralized numbered catalog title names the individual units.
  // Require the complete title up to the omitted article, including maker.
  const noun = normalize(stock.name.split(/[([]/)[0]).split(' ').slice(0,-1).join(' ');
  const plural = /\D \d+$/.test(noun) && noun.startsWith(normalize(stock.manufacturer).split(' ')[0] + ' ')
    ? new RegExp('\\b' + noun + 's(?= (?:in|for|at) |[.!]?$)') : undefined;
  const decision = scope && size === 2 && /^(?:loud)?speakers?$/.test(head)
    ? confirmedDistribution(stock, quotes, scope, head, model) : undefined;
  const grouped = groupedOrder();
  if (decision === null || grouped === null || (decision?.approval && !consistent(decision.approval, 1))) return null;
  const names = models.map(normalize);
  if ((series.length > 1 || /\d/.test(model)) && /[a-z]/.test(model)) names.push(model);
  const named = names.length ? new RegExp('(?:^| )(?:' + names.join('|') + ')s?(?: ' + head + ')?$') : undefined;
  let tally: { count: number; source: string } | undefined;
  let placementCount: number | undefined;
  let recapSales: number | undefined;
  let accepted: Count | undefined;
  const allocations = new Map<string, Count>();
  const required = new Set<string>();
  const selected = grouped ?? decision;
  for (const quote of selected ? [selected.quote] : quotes) {
    // A stocking description states the size of a package. It needs
    // independent purchase evidence and cannot recap a sales count.
    if (packDescription.test(wordsOf(quote))) {
      unresolved = true;
      continue;
    }
    // Normalize compound spoken numbers before breaking up an order.
    let spoken = decision?.order ?? quote.split(/\bhundred\b/i).map(spokenMeasures).join('hundred')
      .replace(/\b([1-9]|a) hundred(?: (?:and )?(\d{1,2}))?\b/g,
        (_, n, rest) => String((Number(n) || 1) * 100 + Number(rest || 0)));
    if (title && spoken.includes(title)) {
      spoken = spoken.replaceAll(title, (_, offset) =>
        /\b(?:[1-9]\d{0,2}|an?) $/.test(spoken.slice(0, offset)) ? size + '-pack ' + head : title);
    }
    spoken = fractionalLengths(spoken);
    const modelCount = plural?.test(spoken);
    if (modelCount && plural) {
      if (orderVeto(quote) || !/\b(?:buy|order|install|add|include|supply|provide|use|go with)\b/.test(spoken)) return null;
      spoken = spoken.replace(plural, noun + ' ' + head);
    }
    // “Three full packs …, eight in a pack” states both how many
    // sales and how many pieces per sale. Keep the original evidence.
    const whole = /\b(\d+|an?) (?:full|whole|complete) (?:packs?|cartons?|box(?:es)?) of\b/;
    const contents = /[,;]\s*(\d+) (?:to a|per|in (?:a|each)) (?:pack|carton|box)(?:,? please)?[.! ]*$/;
    const statedSize = contents.exec(spoken);
    const complete = whole.test(spoken) || !!statedSize;
    if (complete) {
      if ((statedSize && Number(statedSize[1]) !== size) || orderVeto(spoken)) return null;
      spoken = spoken.replace(contents, '').replace(whole, '$1 packs of');
      if (/[,;]|\b(?:and|but|then|plus)\b/.test(spoken)) return null;
    }
    const locations = scope?.byQuote.get(quote);
    const rooms = locations && locations.size > 1 ? [...new Set([...locations].map(roomName))] : [];
    // A location question can check the final quantity but never supply it.
    const where = /^where (?:do|will|should) (?:the |those |these )?(\d+) ([a-z ]+?) go\?$/.exec(wordsOf(quote));
    if (where && !rooms.length && where[2].split(' ').every(inLabel) && where[2].endsWith(head)) {
      if (placementCount && placementCount !== +where[1]) return null;
      placementCount = +where[1];
      continue;
    }
    if (!decision && !rooms.length && size === 2 && named) {
      const text = wordsOf(quote);
      const recap = recapOf(text);
      // A bare total may correct the model count. Only a separate,
      // qualified group count is context for the named purchase.
      if (recap && article(recap[2]) && !text.startsWith('so ') &&
          /^ (?:at|on|in|across|throughout) [a-z-]+(?: [a-z-]+){0,2}$/.test(text.slice(recap[0].length))) {
        const source = quotes.find(q => named.test(normalize(wordsOf(q).split(',')[0])) && !orderVeto(q));
        if (tally || !source || orderVeto(text) || /\b(?:and|plus|more|another)\b/.test(text)) return null;
        tally = { count: Number(recap[1]) || 1, source };
        continue;
      }
      // One at either end (or on each side) gives a physical count,
      // even if the sentence names just the model, without its noun.
      const unitPlacement = /^(.+? pair), ([\w-]+)s?, 1 ([a-z]+) (?:on|at|for) (?:either|each) (?:side|end)$/.exec(text);
      if (unitPlacement && singular(unitPlacement[3])) {
        const color = /\b(white|black|oak|walnut|silver|gr[ea]y)\b/.exec(unitPlacement[1])?.[1];
        const code = unitPlacement[2].replace(/(\d)s$/, '$1');
        const id = models.some(m => m === code || (color && m === code + color[0] && normalize(stock.name).split(' ').includes(color)));
        if (!id || !place || !(' ' + normalize(unitPlacement[1]) + ' ').includes(' ' + place + ' ') ||
            /\b(?:\d+|another|second|additional|extra)\b/.test(unitPlacement[1]) ||
            !consistent(quote, 1) || !quotes.some(q => /\b(?:get|order|add|take|do|use|include) (?:those|both|that|the) pairs?\b/.test(wordsOf(q)) &&
              agrees(quote, q, 1))) return null;
        spoken = '2 ' + head;
      }
      const split = /^([^,;]+),\s*1 (?:on|at|for) (?:either|each) (?:side|end)(?: of (?:the )?[a-z-]+)?$/.exec(text);
      if (split && named.test(normalize(split[1]))) {
        const subject = split[1].split(/\b(?:order|want|need|add|include|get|install|buy|supply|provide) /);
        if (subject.length !== 2 || orderVeto(text) || /\b(?:\d+|for|with|and|of|in|on|at)\b/.test(withoutDimensions(subject[1])) ||
            !consistent(quote, 1)) return null;
        spoken = '2 ' + head;
      }
    }
    // A new pack and a final physical count can revise an earlier
    // order. Verify the arithmetic and destination before superseding it.
    if (accepted && !rooms.length && /\b(?:another|a second|1 more) (?:pack|pair)\b/.test(spoken)) {
      const addition = /^([^,;]+)[,;]\s*(\d+ [a-z -]+ (?:in )?total)[.! ]*$/.exec(spoken);
      if (!addition || !/\b(?:put|add|quote|supply|buy|include|provide|order|install|use|need) (?:another|a second|1 more) (?:pack|pair)\b/.test(addition[1]) ||
          /\b(?:not|no|don't|skip|leave out|instead|cancel|except|remove|without|pending|future|optional|example)\b/.test(spoken)) return null;
      const here = (s: string) => {
        const sentence = normalize(orderPart(spokenMeasures(s))).replace(/\bthe /g, '').replace(/ (?:too|as well)$/, '');
        return ['in', 'on', 'for', 'at'].some(prep => sentence.endsWith(' ' + prep + ' ' + place));
      };
      const extra = countFor(addition[1].replace(/\b(?:a second|another|1 more) /, '1 '), quote);
      const final = countFor(addition[2], quote);
      if (!place || !here(accepted.quote) || !here(addition[1]) || !extra || !final ||
          extra.physical !== size || final.physical !== accepted.physical + size ||
          (addition[1].includes('a second ') && accepted.physical !== size)) return null;
      accepted = final;
      continue;
    }
    const standalone = grouped ?? packageOrder(quote);
    if (standalone === null || (standalone && !consistent(quote, standalone.sales))) return null;
    let total: Count | undefined = standalone;
    let packOrder = false;
    let placed = false;
    const local = new Map<string, Count>();
    // A first-person "would like" immediately followed by a count is
    // a request. Check the whole sentence before splitting purchases,
    // so a trailing condition or change still holds the order.
    const direct = spoken.replace(/^(?:[\w -]{1,32}:\s*)?(?:i|we) would like (?=(?:an?|\d+)\b)/, '');
    const order = direct !== spoken && !uncertain.test(direct) &&
      !/\b(?:but|option|pending|future|instead|when|until|assuming|provided|cancel|skip|omit|no|not|don't|own|wait|hold|never mind|additional|extra)\b/.test(direct) &&
      !/\b(?:i|we)(?:'ll| will| can)\b/.test(direct)
      ? direct : spoken;
    if (rooms.length && uncertain.test(order)) return null;
    const clauses = standalone ? [] : order.split(/[,;]|\b(?:and|but|then|plus)\b/i);
    // A total and a package breakdown must agree exactly. Never merge
    // two orders, a rounded count or allocations for different rooms.
    const sized = /\b\d+ (?:packs?|box(?:es)?|cartons?) of \d+\b/.test(order);
    const breakdown = sized && !rooms.length && clauses.length === 2 && /[,;]\s*\d+ /.test(order) &&
      clauses.some(c => /\btotal[.! ]*$/.test(c));
    // “Order a pack ... to keep the leads organized” describes the
    // purpose. Standalone retention or a condition still blocks a sale.
    const commitment = /\b(?:order|buy|get|provide|supply|add|include) \d+ (?:packs?|box(?:es)?|cartons?) of \d+\b/.test(order);
    if (sized && orderVeto(commitment ? order.replace(/\bto keep (?=(?:the|our|those|these) )/, '') : order)) return null;
    for (const clause of clauses) {
      // A named destination must match in full, including when one room
      // name is part of another. Keep room-first phrasing as a fallback.
      const text = normalize(orderPart(clause));
      const destination = destinationOf(text, order);
      const targets = rooms.filter(room => destination ? destination === room : (' ' + text + ' ').includes(' ' + room + ' '));
      // Do not silently lose a second purchase that omits the noun.
      if (!targets.length && (placed || local.size || (total && rooms.length)) &&
          /^(?:another|an?|\d+)(?: more)?(?: (?:pairs?|packs?))? (?:for|in|on|at) (?!each\b|every\b|all\b)/.test(text)) return null;
      const follow = packOrder && targets.length ? clause.replace(/^\s*another (?=(?:for|in) )/, 'a pack ') : clause;
      const result = countFor(follow, quote, total || local.size ? targets[0] : undefined);
      if (result === undefined && !breakdown) continue;
      if (!result || targets.length > 1) return null;
      // Even a model with just one line cannot borrow another room's count.
      if (destination && locations?.size && !targets.length && destination !== place &&
          (locations.size !== 1 || !localRoom(quote, destination) || orderVeto(quote) || !consistent(quote, result.sales))) return null;
      packOrder = /\b(?:pairs?|packs?)\b/.test(follow);
      if (targets.length) {
        if (local.has(targets[0])) return null;
        local.set(targets[0], result);
      } else {
        if (total && (!breakdown || total.physical !== result.physical)) return null;
        total = result;
        placed = /\b(?:for|in|on|at)\b/.test(clause);
      }
    }
    // In “order the eight pack”, eight is the size and the singular
    // article denotes one pack. The offered contents must agree as well.
    const single = !rooms.length && !total && /\b(?:get|buy|order|include|add|supply|provide|take) (?:that|the|this|a|1) (\d+)[ -]pack[.! ]*$/.exec(spoken);
    if (single) {
      const offer = quotes.filter(q => q!==quote && /\b(?:a|1) \d+[ -]pack\b/.test(wordsOf(q)));
      const named = offer[0] && ' ' + normalize(wordsOf(offer[0])) + ' ';
      if (Number(single[1]) !== size || offer.length !== 1 ||
          !model || !named.includes(' ' + model + ' ') || !named.includes(' ' + normalize(stock.manufacturer) + ' ') ||
          !named.includes(' ' + size + ' pack ') || !agrees(offer[0], quote, 1)) return null;
      total = { quote, sales: 1, physical: size };
    }
    // A second position can repeat the same unit without naming the
    // product again. Count it only with an independent order for both.
    const extension = /\b(?:1|a) (pair|pack) of (.+) (?:a second|another) \1\b/.exec(spoken);
    if (!rooms.length && total && extension) {
      const answer = quotes.filter(q => /\b(?:get|buy|take|order|supply|include|use|add) (?:both|2) (?:packs|pairs)$/.test(wordsOf(q)));
      const second = normalize(spoken.slice(extension.index + extension[0].length)).replace(/^(?:up|down) /, '');
      const where = destinationOf(head + ' ' + second.replace(/ (?:above|over|behind) (?:the )?(.+)$/, (all, role) => channel.test(role) ? '' : all), spoken);
      if (total.sales !== 1 || answer.length !== 1 || !wordsOf(answer[0]).endsWith(extension[1] + 's') ||
          !extension[2].includes(noun + ' ' + head) || (second && !/^on /.test(second)) || (where && where !== place) ||
          !agrees(quote, answer[0], 2)) return null;
      total = { quote, sales: 2, physical: size * 2 };
    }
    const recapUnits = !rooms.length && !total && /\b(\d+) (cartons?|box(?:es)?|packs?|pairs?)[.! ]*$/.exec(spoken);
    if (recapUnits) {
      if (orderVeto(spoken) || /\b(?:add|extra|more|another)\b/.test(spoken) || (size !== 2 && recapUnits[2].startsWith('pair')) ||
          (recapSales !== undefined && recapSales !== Number(recapUnits[1]))) return null;
      recapSales = Number(recapUnits[1]);
    }
    if (complete && !total) return null;
    if (modelCount && !total) return null;
    if ((sized || complete || modelCount) && total && !consistent(quote, total.sales)) return null;
    const stated = /\b(\d+) (?:cartons?|box(?:es)?|packs?|pairs?) (?:in )?total\b/.exec(spoken);
    if (total && stated && Number(stated[1]) !== total.sales) return null;
    const recap = /[,;]\s*(?:that(?:'s| is)|which (?:is|makes)|so) (\d+) (packs?|pairs?)(?: (?:in )?total)?[.! ]*$/.exec(spoken);
    if (recap && (!total || Number(recap[1]) !== total.sales || (recap[2].startsWith('pair') && size !== 2))) return null;
    // A shared quote cannot sell the same pack once in each room.
    // Require separate allocations, and reconcile a stated overall total.
    if (rooms.length && (total || local.size)) {
      for (const room of rooms) required.add(room);
      const physical = [...local.values()].reduce((n, item) => n + item.physical, 0);
      if (total && physical !== total.physical) return null;
      // Rounding each room separately can bill the same spare parts twice.
      const sales = [...local.values()].reduce((n, item) => n + item.sales, 0);
      if (sales > Math.ceil(physical / size) || (stated && Number(stated[1]) !== sales)) return null;
      for (const [room, item] of local) {
        if (allocations.has(room) && allocations.get(room)!.physical !== item.physical) return null;
        allocations.set(room, item);
      }
    }
    const result = rooms.length ? local.get(place) : total;
    if (result && accepted && accepted.physical !== result.physical) return null;
    accepted = result ?? accepted;
  }
  if (tally) {
    const raw = scope?.raw ?? scope?.transcript?.join('\n') ?? '';
    if (!accepted || tally.count < accepted.physical || !consistent(accepted.quote, accepted.sales) ||
        (accepted.quote !== tally.source && !adjacentTurns(raw, tally.source, accepted.quote))) return null;
  }
  if (placementCount !== undefined && placementCount !== accepted?.physical) return null;
  if (recapSales !== undefined && recapSales !== accepted?.sales) return null;
  if ([...required].some(room => !allocations.has(room))) return null;
  // An unrelated number in a citation cannot verify a multi-pack sale.
  if (!accepted && (quantity > 1 || unresolved || (scope && quotes.every(q => (scope.byQuote.get(q)?.size ?? 0) > 1)))) return null;
  // A correct sales count is already converted. A third, unsubstantiated
  // number cannot be repaired by guessing which units the reader used.
  if (accepted && quantity !== accepted.physical && quantity !== accepted.sales) return null;
  if (!accepted) return;
  const spare = accepted.sales * size - accepted.physical;
  return { ...accepted, ...(decision && { confirmedOffer: decision.quote }), rounding: spare ? { spare, size } : undefined };
}

// Several rooms can each require part of a stock pack. Count spare parts
// across independently cited purchases, even if no two rooms share a
// sentence. An explicitly ordered full pack never contributes spare parts.
export type PackRounding = { spare: number; size: number };

export function sharedPackConflicts(
  lines: readonly { key: string; productId?: string | null }[],
  evidence: readonly { lineKey: string; rounding?: PackRounding }[],
  priorCount: number,
) {
  const counts = new Map(evidence.map(e => [e.lineKey, e.rounding]));
  const products = new Map<string, { spare: number; size: number; keys: string[] }>();
  lines.forEach(({ key, productId }, index) => {
    const count = counts.get(key);
    if (!count || !productId) return;
    const group = products.get(productId) ?? { spare: 0, size: count.size, keys: [] };
    group.spare += count.spare;
    // A correction can only add to an earlier sale. Never remove that
    // earlier purchase or guess how to divide its unused contents.
    if (index >= priorCount) group.keys.push(key);
    products.set(productId, group);
  });
  return new Set([...products.values()].flatMap(g => g.spare >= g.size ? g.keys : []));
}
