// Reserve catalog space for the application, including spoken numbers and
// common transcription variants. These are retrieval rules, never purchase
// evidence. Existing, declined and optional mentions can also score here.
import { conditionalPurchase, spokenMeasures, displayTierComment, separatePackageOrder, orderReply, withdrawnLater } from './installation-ownership';
import { adjacentReply, adjacentTurns, immediateVeto, orderVeto, selfApproval, sellerInstruction, spokenTurn } from './order-veto';
import { verifiedLocation } from './room-evidence';
import type { DraftLine } from '@shared/schema/consultations';
import { fractionalLengths, withoutDimensions } from './order-units';

const applications: [RegExp, RegExp][] = [
  [/\b(?:column (?:line array|speaker)|line[ -]?array)s?\b/, /\b(?:column (?:array |line array )?(?:loud)?speaker|line[ -]?array|cbt 70)s?\b/],
  [/\b(?:outdoor|terrace|exterior|weatherproof) sound[ -]?bars?\b/, /\b(?:terrace|outdoor|weatherproof) (?:outdoor )?sound[ -]?bars?\b/],
  [/\b(?:modem|comcast|xfinity|docsis)\b/, /\b(?:modem|docsis)\b/],
  [/\b(?:dream machine|udm)\b/, /\bdream machine\b/],
  [/\b(?:mini|5[ -]port) switch/, /\b(?:switch flex|5[ -]port switch|flex mini)\b/],
  [/\b(?:mant[el]+[ -]?mount|motorized (?:tv )?mount|pull[ -]?down mount)/, /\bmantelmount\b/],
  [/\bprojector/, /\bprojector\b/],
  [/\b(?:sonos|wireless sub|sound ?bar)/, /\bsonos (?:sub|amp|port|arc|beam|era)\b/],
  [/\b(?:control ?4|halo remote|core [135])\b/, /\bcontrol4 (?:core|halo|t[45])/],
  [/\b(?:theta|dual[ -](?:lens|sensor|dome)|multi[ -]?sensor|panoramic|g6[ -]180|180[° -]+(?:degree )?camera)/, /\b(?:theta|dual[ -](?:lens|sensor|dome)|multi[ -]?sensor|panoramic|g6[ -]180|180[° -]+(?:degree )?camera)/],
  [/\b(?:outdoor|patio|deck|pool)\b/, /\boutdoor speakers?\b/],
  [/\b(?:projection|projector|theat(?:er|re)|cinema)/, /\b(?:projection screen|fixed frame|projector mount)\b/],
];

export function catalogPriorities(speech: string) {
  const text = spokenMeasures(speech);
  const active = applications.filter(([pattern]) => pattern.test(text));
  const sizes = new Set([...text.matchAll(/\b(\d{2,3})(?:[ -]?inch(?:es)?\b|"| (?:(?:samsung|sony|lg) )?(?:tv|television)\b)/g)].map(m => m[1]));
  // Walkthroughs often discuss a diagonal without saying "inch" each
  // time. Rank the matching sizes, while leaving the order to its evidence.
  const mentions = new Map<string, number>();
  if (/\b(?:television|tv|display)s?\b/.test(text)) {
    for (const [n] of text.matchAll(/\b\d{2,3}\b(?![- ]?(?:ft|feet|ports?|volt|watt|hz|gb|tb|minutes?|hours?)\b)/g))
      mentions.set(n, 1 + (mentions.get(n) ?? 0));
  }
  return (name: string) => {
    const label = name.toLowerCase();
    if (/\b(?:brackets?|drivers?|adapters?|cases?|cables?|covers?|kits?|straps?|stands?)\b/.test(label)) return 0;
    const size = /\b(\d{2,3})(?:[ -]?inch(?:es)?\b|")/.exec(label)?.[1];
    if (size && (sizes.has(size) || (mentions.get(size) ?? 0) >= 2) && /\b(?:tv|oled|qled|television)\b/.test(label) &&
        !/\b(?:mount|frame kit|bracket|bezel)\b/.test(label)) return 185;
    return active.some(([, match]) => match.test(label)) ? 125 : 0;
  };
}

// Each pointer resolves to exactly one server-side sentence, before the
// normal evidence checks. Do not let a repeated fragment elsewhere in the
// conversation change ownership or turn a base unit into an option.
export function citedSpeech(citations: string[], transcript: string[], numbered: boolean) {
  const quotes: string[] = [];
  const sources = new Set<string>();
  for (const citation of citations) {
    const pointer = numbered && /^\[([1-9]\d{0,5})\]$/.exec(citation);
    if (pointer) {
      const sentence = transcript[Number(pointer[1]) - 1];
      if (!sentence || sentence.length < 4 || sentence.length > 400) return;
      quotes.push(sentence);
      sources.add(sentence);
    } else {
      quotes.push(citation);
      if (citation.length >= 4) for (const s of transcript) if (s.includes(citation)) sources.add(s);
    }
  }
  return { quotes, sources: [...sources] };
}

// Only resolve an earlier "maybe" against an independent, later order
// from the same cited exchange. Keep true alternatives, separate phases,
// declined purchases and mixed ownership out of the included list.
export function decidedSources(
  product: { name:string; sku:string; category?:string }, sources:string[], transcript:string[], optional:RegExp,
) {
  const label = product.name.toLowerCase();
  const projector = (/\bprojector\b/.test(label) || /(?:^|>\s*)projectors?$/i.test(product.category?.trim() ?? '')) &&
    !/driver|cage|lens|kit|bracket|screen|filter|cable|lamp|adapter/.test(label);
  const display = /\b(?:tv|television|oled|qled)\b/.test(label) && !/mount|bracket|apple tv|frame kit/.test(label);
  if (!projector && !display) return sources;
  const mount = projector && /mount/.test(label);
  const size = /\b(\d{2,3})(?:[ -]?inch|")/.exec(label)?.[1];
  const match = projector ? (mount ? /\bprojector (?:ceiling )?mount\b/ : /\bprojector\b(?! mount)/) :
    size ? new RegExp('\\b' + size + '(?:[ -]?inch(?:es)?|") (?:[a-z0-9]+ ){0,4}(?:tv|television)\\b') : null;
  if (!match || !sources.some(s => optional.test(s))) return sources;
  // A tentative tier is distinct from a tentative purchase. Ignore only
  // standalone grade comments alongside a firm, size-matched display order.
  // Keep every device, ownership, alternative and withdrawal sentence.
  if (display && sources.some(s => {
    const words = spokenMeasures(s);
    return match.test(words) && /^(?:we(?:'re| are) looking at a new|please (?:include|order|supply)|we (?:need|will buy)) /.test(words) &&
      !optional.test(words) && !/\?|\b(?:if|unless|or|instead|might|not|existing|already|later|example|except|without)\b/.test(words);
  })) {
    sources = sources.filter(s => !displayTierComment(s));
  }
  const decision = sources.find(s => {
    const words = spokenMeasures(s);
    return match.test(words) && /\b(?:we need|we will (?:do|add|buy|supply)|please (?:order|add|include)|let's (?:order|add|do))\b/.test(words) &&
      !optional.test(words) && !/\?|\b(?:might|if|unless|instead|no|not|later|existing|already|by others|or|except|example|could|don't|won't)\b/.test(words);
  });
  if (!decision || transcript.indexOf(decision) !== transcript.lastIndexOf(decision)) return sources;
  const end = transcript.indexOf(decision);
  return sources.filter(s => {
    if (!optional.test(s) || !/\bmaybe\b/i.test(s) || optional.test(s.replace(/\bmaybe\b/ig, '')) ||
        /\b(?:no|not|never|already|own|keep|cancel|skip|existing|provided|supplied|instead|without)\b/i.test(s)) return true;
    const from = transcript.indexOf(s);
    return from < 0 || from !== transcript.lastIndexOf(s) || from >= end || end - from > 2 ||
      !(projector ? /\bprojector\b/i.test(s) : match.test(spokenMeasures(s)));
  });
}

// An exact catalog purchase is stronger evidence than an unrelated digit
// elsewhere in the same sentence. This is a veto, never a way to infer a
// sale. Keep package counts and explicitly shared orders on their own path.
export function conflictsWithCount(
  product: { name: string; manufacturer: string; sku: string; model: string },
  item: { room: string; quantity: number }, quotes: string[], raw?: string,
) {
  const fold = (s: string) => spokenMeasures(s).replace(/[^a-z0-9]+/g, ' ').trim();
  const maker = fold(product.manufacturer);
  const title = fold(product.name.split(/[([]/)[0]);
  const labels = new Set([title]);
  // A buyer can repeat a complete model and finish without the make.
  // Only use this as a count when both catalog fields establish the
  // same identity and the cited introduction names the full product.
  const series = maker && title.startsWith(maker+' ') && title.slice(maker.length+1);
  const finish = series && fold(product.model).slice(series.length+1);
  if (series && series.includes(' ') && finish && /^(?:black|white)$/.test(finish) &&
      fold(product.model) === series+' '+finish &&
      quotes.some(q => (' '+fold(q)+' ').includes(' '+title+' '))) {
    const variant = finish+' '+series;
    const buy = /(?:^| )(?:please |(?:i|we) (?:want|need) you to )?(?:order|supply|get|provide|include|add|buy) (?:\d+|an?) (?:new )?$/;
    if (quotes.some(q => {
      const speech=fold(q);
      const at=speech.indexOf(' '+variant+' ');
      return at>0 && buy.test(speech.slice(0,at)+' ') && !orderVeto(q) && !conditionalPurchase.test(q) &&
        !/\b(?:consider|could|might|may|example|instead|thinking|would|not|don't|no)\b/i.test(q);
    })) labels.add(variant);
  }
  for (const code of [product.model,product.sku].map(fold)) {
    if (code.length < 3 || !/[a-z]/.test(code) || !/\d/.test(code)) continue;
    labels.add(code);
    if (maker) labels.add(maker + ' ' + code);
  }
  const names = [...labels].filter(s=>s !== maker && s.length >= 3 && /[a-z]/.test(s)).sort((a,b)=>b.length-a.length);
  if (!names.length) return false;
  const label = '(?:' + names.join('|') + ')(?:es|s)?(?= |$)';
  const count = new RegExp('(?:^| )(\\d+|an?) (?:new |additional |black |white )*' + label);
  // Preserve a descriptor (including a hyphenated adjective) on an
  // independent order. Do not borrow a quantity across a preposition.
  const described = new RegExp('^(?:please )?(?:order|put|supply|install|provide|add|include) (\\d+|an?) (?!for |with |of |in |on |to )[a-z]+(?:-[a-z]+)? ' + label);
  const local = fold(item.room).replace(/^the /, '');
  const claims: { amount: number; place?: string; inventory: boolean; source:string }[] = [];
  const noun = title.split(' ').at(-1)!;
  const article = new Set(fold([product.name,product.model,product.sku].join(' ')).split(' '));
  const competing = maker.length > 2 && new RegExp('^(?:please )?(?:order|supply|provide|include|add|install|buy) (?:an?|\\d+) (?:new )?' + maker + ' ([a-z]+)(?: (?:for|in|at) the [a-z0-9 ]+)?$');
  let other = false;
  for (const quote of quotes) {
    const speech = quote.replace(/^[\w '-]{1,32}:\s*/, '');
    if (/\?|\b(?:if|maybe|each|every|per|both|instead|total|in all|altogether)\b/i.test(speech)) continue;
    const ordered = competing && competing.exec(fold(speech));
    if (ordered && !article.has(ordered[1]) && !article.has(ordered[1].replace(/s$/,''))) other = true;
    // A spoken length such as "two and a half feet" is one detail,
    // not the end of a destination followed by a second order.
    const clauses = fractionalLengths(spokenMeasures(speech)).split(/[,;]|\b(?:and|with)\b/);
    for (const clause of clauses) {
      const text = fold(clause);
      const match = count.exec(text) ?? described.exec(withoutDimensions(clause).trim().replace(/[.!]$/, ''));
      if (!match) continue;
      const prefix = text.slice(0,match.index).trim();
      const another = clauses.some(q=>q !== clause && (' '+fold(q)+' ').includes(' '+local+' ') &&
        new RegExp('^' + item.quantity + ' (?:of )?(?:the |those |these )?(?:same |more )?(?:[a-z]+ )?(?:in|for|at) ').test(fold(q)));
      if (/^(?:next year|someday|later|eventually|sometime|future phase|as an? option)[ ,]/i.test(speech) ||
          /\b(?:mounts?|brackets?|stands?|holders?|cables?|adapters?|cases?|covers?) (?:for|on|to)$/.test(prefix) ||
          /\b(?:contractor|owner|builder|electrician|client|customer|homeowner) (?:will |is |already )?(?:suppl\w+|provid\w+|buy\w*|bring\w*|purchase\w*)\b/.test(prefix)) return true;
      const tail = text.slice(match.index + match[0].length).trim();
      // A named device can qualify an accessory. Its count belongs to
      // the mount. An independent purchase elsewhere can still qualify.
      const object = /^(?:wall |ceiling |rack |replacement |mounting )*(mounts?|brackets?|plates?|stands?|holders?|cables?|adapters?|grilles?|cases?|covers?|straps?|remotes?)\b/.exec(tail);
      // "Two X remotes" can identify the remotes themselves. A remote
      // for a receiver still cannot authorize two receivers.
      if (object && object[1].replace(/s$/,'')!==noun.replace(/s$/,'')) {
        other = true;
        continue;
      }
      const edition = /^(pro|max|plus|ultra|mini|lite|standard|touch|xl|se)\b/.exec(tail);
      if (edition && !article.has(edition[1])) return true;
      // Reject a different explicit destination, without treating a
      // mounting surface, purpose or continuation as a room name.
      const head = tail.split(' ')[0];
      const place = head.replace(/s$/,'')===noun.replace(/s$/,'') ? tail.slice(head.length).trim() : tail;
      const site = /^(?:in|at|for) the ([a-z0-9]+(?: [a-z0-9]+){0,2})$/.exec(place)?.[1];
      if (site && another && site !== local) continue;
      const elsewhere = site && !(' '+text+' ').includes(' '+local+' ') &&
        !/\b(?:existing|our|rack|wall|ceiling|screen|monitor|receiver|display|system|fronts?|surrounds?|center|corner|rear|sides?)\b/.test(site);
      // Inventory can give the original count before a replacement.
      // It does not override a separately cited purchase.
      if (/^(?:is|are|was|were)\b/.test(tail)) continue;
      const inventory = /\b(?:there (?:are|is)|(?:we|i) (?:own|have|already have|bought|purchased)|(?:they|you) have)$/.test(prefix);
      claims.push({amount:Number(match[1]) || 1, place:elsewhere ? site : undefined, inventory, source:quote});
    }
  }
  if (!claims.length) return other;
  const targets = claims.filter(x=>!x.place && !x.inventory);
  if (!targets.length) return true;
  if (targets.some(x=>x.amount !== item.quantity)) {
    // A later, explicit buyer confirmation can supersede an earlier
    // quantity. Require the cited quantity against the same article.
    if (!raw || !/^[a-z]{3,}$/.test(noun)) return true;
    const first = Math.max(...targets.map(q=>raw.lastIndexOf(q.source)));
    const accepted = new RegExp('^(?:yes|correct|right) '+item.quantity+' '+noun+'s?\\b');
    if (!quotes.some(q=>raw.indexOf(q)>first && accepted.test(fold(q.replace(/^[\w '-]{1,32}:\s*/, ''))) &&
        !orderVeto(q))) return true;
  }
  if (!raw) return false;
  const at = Math.max(...targets.map(q=>raw.lastIndexOf(q.source)));
  const source = targets.find(q=>raw.indexOf(q.source) === at)?.source;
  if (!source || at < 0) return false;
  return revisedOrder(raw.slice(at+source.length).trim(), noun, item.room, item.quantity);
}

function revisedOrder(later: string, noun: string, room: string, quantity?: number) {
  const [turn, next] = later.split(/\r?\n|(?<=[.!?])\s+/, 2).map(spokenTurn);
  const reply = turn.replace(/^[\w '-]{1,32}:\s*/, '');
  // Limit pronoun-only corrections to direct replies. "Put it on
  // the existing shelf" is installation context, not client ownership.
  if (orderReply(turn) !== undefined || /^(?:it is|it's|those are|both are|they're|they are) (?:mine|ours)[.! ]*$/i.test(reply)) return true;
  const correction = /^(?:actually[, ]+)?(?:just|only|cancel|forget|scratch|make|change|never mind|no|stop|wait|hold off|skip|remove|unless|do not|don't)\b/i.test(reply)
    || /^(?:i|we)(?:'|’)ll (?:supply|buy|provide|bring|order|purchase) (?:one|1)(?:[ .!]*| of (?:them|those|these)[ .!]*)$/i.test(reply)
    || /\b(?:will|can|already) (?:supply|buy|provide|bring|have|own)\b/i.test(reply);
  // A bare limit can repeat the exact quantity already requested. It
  // cannot set a new count or cancel a later refusal.
  const limit = /^(?:just|only) (\d+)(?: units?)?(?:,? please)?[.!]?$/.exec(spokenMeasures(reply));
  const changed = Number(limit?.[1]) === quantity
    ? immediateVeto(next) || orderReply(next) !== undefined : correction && immediateVeto(reply);
  return changed || withdrawnLater(later, noun, room);
}

const words = (s: string) => spokenMeasures(s.replace(/^[\w '-]{1,32}:\s*/, '')).replace(/[.!]$/, '');

// Validate a proposed count, never create an item. Two individual units
// can be ordered as a pair. "Both rooms" or "power at both ends" by
// itself says nothing about how many devices the customer will buy.
export function pairedOrder(
  product: {name:string; model:string}, room:string, sources:string[], transcript:string[], raw:string, priced:DraftLine[],
) {
  // A technician's offer still needs an independent acceptance. Leave
  // customer-supply statements and conditional language intact.
  const offer = /^(?:installer|consultant|integrator|technician|protech): (?:we|i) (?:can|could|will|would) (?:supply|provide|order|include) /i;
  if (!sources.length) return false;
  const wrongRoom = (text:string) => {
    const place = /\b(?:in|at|for) the ([a-z][a-z -]*)$/.exec(text);
    return place && !verifiedLocation(room, text) && !/\b(?:end|rack|wall|ceiling|front|rear|corner|side)s?\b/.test(place[1]);
  };
  const tokens = (s:string) => (words(s).match(/[a-z0-9]+/g) ?? []).map(w => w.replace(/s$/, ''));
  const names = new Set(tokens(product.name + ' ' + product.model));
  const matches = (phrase:string, entire=false) => {
    const terms = tokens(entire ? phrase : phrase.split(/[,;]|\b(?:in|at|on|by|and|with|for|to|from)\b/)[0])
      .filter(t => !/^(?:a|the|new|smart|white|black)$/.test(t));
    return terms.length >= 2 && terms.every(t => names.has(t));
  };
  // "Order both ceiling speakers" counts two units. An earlier offer
  // or question is context. The order itself must name the product,
  // survive corrections and refer to individual units rather than kits.
  const explicit = sources.some(quote => {
    const s = words(quote);
    const at = raw.indexOf(quote);
    if (at < 0 || at !== raw.lastIndexOf(quote) || sellerInstruction(raw,at,quote) || orderVeto(s) || conditionalPurchase.test(s) || wrongRoom(s)) return false;
    const target = /^(?:and |then )?(?:please )?(?:order|include|buy|supply|provide|add|get) (?:(?:us|them) )?both (?:of (?:the|those|these) )?([a-z0-9 -]+?)(?:,? please)?$/.exec(s)?.[1];
    if (!target || !matches(target,true) || /\b(?:and|or|with|for|in|instead|except|plus|per|each|share|between|extra|additional|kit|bundle|set)\b/.test(target)) return false;
    const preceding = raw.slice(0,at).trim().split(/\n|(?<=[.!?])\s+/).at(-1) ?? '';
    if (conditionalPurchase.test(preceding) || wrongRoom(words(preceding)) || immediateVeto(preceding)) return false;
    const after = raw.slice(at+quote.length).trim();
    return !immediateVeto(adjacentReply(raw,transcript,quote) ?? after.split(/\n|(?<=[.!?])\s+/)[0]) &&
      !revisedOrder(after, tokens(target).at(-1)!, room, 2);
  });
  if (explicit) return true;
  if (sources.some(s => conditionalPurchase.test(s) || orderVeto(s.replace(offer,'')))) return false;
  for (const quote of sources) {
    const s = words(quote);
    const at = transcript.indexOf(quote);
    if (at < 0 || at !== transcript.lastIndexOf(quote) || wrongRoom(s)) continue;
    const reply = sources.find(other => transcript.indexOf(other) > at && /^(?:please do|do both|order both|buy both|yes please|let's do both)(?: now)?$/.test(words(other)));
    const approved = reply && !selfApproval(raw, quote, reply, true) &&
      transcript.slice(at+1, transcript.indexOf(reply)).every(line => {
        if (sources.includes(line)) return !orderVeto(line) &&
          !/\b(?:order|supply|provide|purchase|include|buy|add|instead|another)\b/.test(words(line));
        // The last question can be about the quantity itself, without
        // introducing a new article ("one or both?", "try one first?").
        const q = words(line);
        return words(reply).includes('both') && transcript[transcript.indexOf(reply)-1] === line &&
          q.endsWith('?') && /\b(?:1|both)\b/.test(q) &&
          !q.replace(/\b(?:do|want|you|we|me|to|that|it|or|try|just|1|both|first|now)\b|[\s,?]/g,'');
      });
    const end = approved ? transcript.indexOf(reply) : at;
    if ((!approved && offer.test(quote)) || immediateVeto(transcript[end+1]) ||
        orderReply(transcript[end+1]) !== undefined) continue;
    const pair = /\b(?:a|1) pair of (.+)/.exec(s);
    if (pair && matches(pair[1]) && (approved ||
        /^(?:please )?(?:order|include|supply|provide|buy|add|install) (?:a|1) pair of /.test(s))) return true;
    const both = /\bboth (.+)/.exec(s);
    if (both && matches(both[1]) && approved && /\bboth\b/.test(words(reply))) return true;

    // One accessory per device can be checked against an existing order
    // for that device. Never multiply a cable by a length, box or room.
    const part = /\b(?:bring|order|supply|add|include|provide) 1 (?:of (?:those|these|them) )?for each ([a-z]+)(?: in |$)/.exec(s);
    if (part && verifiedLocation(room, s)) {
      const noun = part[1] === 'sub' ? 'subwoofer' : part[1];
      const parents = priced.filter(p => !p.clientSupplied && p.room === room && tokens(p.name).at(-1) === noun);
      if (parents.length === 1 && parents[0].quantity === 2 && names.has(noun) &&
          !/\b(?:pack|case|pair|set|bundle|kit|carton|box)\b/i.test(parents[0].name)) return true;
    }
    // Each of two retained devices may need a separate new component.
    const each = /\b(?:supply|include|order|add|provide|install) 1 (.+) for each$/.exec(s);
    if (each && matches(each[1]) && sources.some(line => {
      const target = /\bboth ([a-z]+)s\b/.exec(words(line))?.[1];
      return target && transcript.indexOf(line) >= 0 && transcript.indexOf(line) < at &&
        !wrongRoom(words(line)) && names.has(target) && target !== tokens(product.name).at(-1);
    })) return true;
  }
  return false;
}

// A proposed unit at a location can be confirmed across turns. A second
// placement counts only with a cited answer about the same named product.
// A shared model reference establishes identity, never the number of rooms.
function placedOrder(
  product: { name: string; manufacturer: string; model: string; unit: string },
  item: { quantity: number; room: string; basis: string }, sources: string[],
  byQuote: Map<string, Set<string>>, transcript: string[], raw: string,
) {
  const title = spokenMeasures(product.name);
  const maker = spokenMeasures(product.manufacturer);
  const short = title.startsWith(maker + ' ') ? title.slice(maker.length + 1) : title;
  const model = product.model.toLowerCase().trim();
  const code = / ([a-z]+-?\d+[a-z]?)$/.exec(model)?.[1];
  for (const quote of sources) {
    // A second placement can refer to the preceding model without
    // repeating its name. Require a shared room and independent approval.
    const pair = /^(?:we|i)(?:'d| would| could| can) (?:do|put|use|suggest|install) (?:an?|1) (.+?) for (?:the )?([a-z-]+)(?:,? and|,) another for (?:the )?([a-z-]+)(?= and |$)/.exec(words(quote));
    if (pair && [title, short].includes(pair[1])) {
      const at = transcript.indexOf(quote);
      const reply = sources.find(s => /^(?:please )?(?:order|include|add|buy|get)(?: us| me)? (?:both|those|them)(?: and |$)/.test(words(s)));
      const together = sources.some(s => /\b(?:both|all \d+)\b/.test(words(s)) && verifiedLocation(item.room, s));
      if (!reply || selfApproval(raw, quote, reply, true) || at < 0 || at !== transcript.lastIndexOf(quote) ||
          !together || pair[2] === pair[3] || /\b(?:another|third|extra|more)\b/.test(words(quote).slice(pair[0].length)) ||
          item.quantity !== 2 || item.basis !== 'requested' || !/^(?:each|ea)$/i.test(product.unit) ||
          /\b(?:pair|pack|kit|set|bundle)\b/.test(title) || byQuote.get(quote)?.size !== 1 ||
          !byQuote.get(quote)?.has(item.room) || sources.some(s => orderVeto(s)) ||
          orderVeto(raw.slice(raw.indexOf(quote) + quote.length, raw.indexOf(reply)))) return null;
      // “Buy both” cannot select this pair after a competing count.
      const between = transcript.slice(at + 1, transcript.indexOf(reply));
      if (between.some(s => /\b(?:\d+|another|pair|couple|set of)\b/.test(words(s).replace(/^all \d+ /, '')))) return null;
      const tail = raw.slice(raw.indexOf(reply) + reply.length).trim();
      return revisedOrder(tail, title.split(' ').at(-1)!, item.room) ? null : quote;
    }
    const place = /^(?:an?|1)(?: of the)? (.+?) (?:down |up )?(by|at|above|below|over|under|beside|near|in|on|for) (.+)$/.exec(words(quote));
    if (!place) continue;
    const start = transcript.indexOf(quote);
    const rooms = byQuote.get(quote);
    const each = place[3].startsWith('each ');
    const shared = each && code === place[1] && rooms && rooms.size > 1;
    if (!shared && ![title, short].some(name => place[1] === name || place[1] === name+'s')) continue;
    const reply = sources.find(s => each ? /\bboth\b/.test(words(s)) :
      /^(?:yes|right|correct|ok(?:ay)?),? (?:plus|and) (?:1(?: more)?|another) (?:at|by|above|below|beside|near|in|on|under|over) /.test(words(s)));
    if (!reply) continue;
    if (item.basis !== 'requested' || !/^(?:each|ea)$/i.test(product.unit) || /\b(?:pair|pack|kit|set|bundle)\b/.test(title) ||
        item.quantity !== (shared ? 1 : 2) || rooms?.size !== (shared ? 2 : 1) || !rooms.has(item.room) ||
        start < 0 || start !== transcript.lastIndexOf(quote) || orderVeto(quote.replace(/\?$/, ''))) return null;

    const noun = (shared ? model.slice(0, model.lastIndexOf(' ')) : title).split(' ').at(-1)!;
    if (!/^[a-z]{3,}$/.test(noun)) return null;
    if (shared) {
      // The order for both rooms may shorten a catalog model named on
      // only one line. Require its full name in this product's evidence.
      if (!adjacentTurns(raw, reply, quote) || orderVeto(quote) || orderVeto(reply) ||
          !/\b(?:do|equip|order|supply|include|add|buy) both\b/.test(words(reply)) ||
          ![...rooms].every(room => verifiedLocation(room, sources.join(' '))) ||
          ![...byQuote].some(([s, locations]) => [...locations].some(room => rooms.has(room)) &&
            !orderVeto(s) && transcript.indexOf(s) >= 0 && transcript.indexOf(s) < start &&
            (' '+s.toLowerCase().replace(/[.,!]/g,' ')+' ').includes(' '+model+' '))) return null;
    } else {
      if (selfApproval(raw, quote, reply, true)) return null;
      if (!each) {
        if (!adjacentTurns(raw, quote, reply) || orderVeto(reply) || !verifiedLocation(item.room, reply) ||
            (/^(?:in|for)$/.test(place[2]) && !verifiedLocation(item.room, place[3]))) return null;
      } else {
        // An installation choice alone is not permission to sell. Require
        // the buyer to request the named item as well as place both.
        const gap = raw.slice(raw.indexOf(quote)+quote.length,raw.indexOf(reply)).trim();
        const answer = words(reply);
        const count = /^(?:great,? |yes,? |please )?(?:order|supply|add|buy|include|provide) both ([a-z]+)s with (?:the )?2 ([a-z]+)s$/.exec(answer);
        const counted = count && count[2] === noun && count[1] !== noun;
        // A no-wiring instruction is independent of an explicit
        // accessory purchase. Do not skip any other intervening words.
        const prior = transcript[transcript.indexOf(reply) - 1];
        const separate = counted && /^(?:bracket|mount|holder|stand|clip|adapter)$/.test(noun) && prior &&
          /^no (?:new )?(?:wire|wiring)(?: is needed| needed| to (?:either|both)(?: of)? (?:them|1))?$/.test(words(prior)) &&
          adjacentTurns(raw, quote, prior) && adjacentTurns(raw, prior, reply);
        if (gap && !separate && !adjacentTurns(raw, quote, reply) &&
            (!/^we can \w+ (?:those|them) [^.!?]+[.!]$/i.test(gap) || orderVeto(gap.replace(/ or /i,' ')))) return null;
        const purchase = counted || /^(?:please )?(?:buy|order|supply|include|provide|add) both(?: of (?:them|those|these))?(?: please)?$/.test(answer);
        const placement = /^(?:please )?(?:install|fix|mount|put|place) both (?:of (?:them|those|these) |on |in |at |to )/.test(answer);
        const separatePurchase = placement && sources.some(s =>
          transcript.indexOf(s) > transcript.indexOf(reply) && !orderVeto(s) && !selfApproval(raw, quote, s, true) &&
          /^(?:i|we) (?:want|need) .+ from you\b/.test(words(s)) && words(s).split(' ').includes(noun + 's'));
        if ((!purchase && !separatePurchase) || orderVeto(answer.replace(/ or (?=\w+(?:'ll| will) )/, ' '))) return null;
      }
    }
    const last = shared ? quote : reply;
    const tail = raw.slice(raw.indexOf(last) + last.length).trim();
    return revisedOrder(tail, noun, item.room) ? null : quote;
  }
}

// When several counts share a citation, the order must identify its own
// quantity. Return the original instruction, never a placement or inventory.
// Undefined leaves other speech alone. Null holds an unsupported claim.
export function linkedSupply(
  product: { name: string; manufacturer: string; model: string; unit: string },
  item: { quantity: number; room: string; basis: string }, sources: string[],
  byQuote?: Map<string, Set<string>>, transcript?: string[], raw?: string,
) {
  const parts = separatePackageOrder(product, sources, item.room);
  if (parts === null) return null;
  const pairs = sources.filter(s => /\b(?:supply|provide|order|buy|include|add) both(?: of (?:them|these|those))?,? 1 /.test(words(s)));
  if (!parts && !pairs.length) return byQuote && transcript && raw
    ? placedOrder(product, item, sources, byQuote, transcript, raw) : undefined;
  const quote = parts?.quote ?? pairs[0];
  const rooms = byQuote?.get(quote);
  if (!raw || !transcript || item.basis !== 'requested' || !/^(?:each|ea)$/i.test(product.unit) ||
      /\b(?:pair|pack|kit|set|bundle)\b/i.test(product.name) || item.quantity !== (parts?.quantity ?? 2) ||
      rooms?.size !== 1 || !rooms.has(item.room) || pairs.length !== (parts ? 0 : 1)) return null;
  const start = transcript.indexOf(quote);
  if (start < 0 || start !== transcript.lastIndexOf(quote)) return null;
  const noun = product.name.toLowerCase().match(/[a-z]+$/)?.[0];
  const mentions = (s: string) => noun && new RegExp('\\b' + noun + 's?\\b', 'i').test(s);
  if (sources.some(s => s !== quote && s !== parts?.missing && mentions(s) && orderVeto(s))) return null;
  let end = start;
  if (parts) {
    if (parts.approval) {
      // An identical reply to a previous question cannot accept this order.
      end = transcript.indexOf(parts.approval, start + 1);
      if (end <= start || end > start + 2) return null;
      // Only an explicit assignment of a different item may intervene.
      if (end === start + 2 && (mentions(transcript[start + 1]) ||
          !/^you (?:provide|supply|bring) (?:the |your )?(?:other )?[a-z -]+$/.test(words(transcript[start + 1])))) return null;
    }
  } else {
    // "Both" counts the products only when the buyer orders both, names
    // one per destination, and locates both units together in the next turn.
    const order = /^(?:please |let's |(?:i|we) (?:need|want) you to )?(?:supply|provide|order|buy|include|add) both(?: of (?:them|these|those))?,? 1 (?:new |standard )?(.+?) (?:for each|per) [a-z-]+(?: [a-z-]+){0,2}$/.exec(words(quote));
    if (/^(?:installer|consultant|technician|integrator): (?:i|we) (?:need|want) you to /i.test(quote)) return null;
    const place = transcript[++end];
    if (!order || order[1] !== spokenMeasures(product.name) || orderVeto(quote) || !place ||
        !sources.includes(place) || orderVeto(place)) return null;
    const location = /^both (?:will |should )?(?:go|live|stay|be (?:mounted|installed|placed)) (?:in|at|on|inside) (?:(?:the|this|that|our|my) )?(.+?)(?: too| as well)?$/.exec(words(place))?.[1];
    const room = spokenMeasures(item.room).replace(/^the /, '');
    if (!location || (location !== room && location.replace(/ (?:shelf|wall|rack|ceiling|cabinet)$/, '') !== room)) return null;
  }
  const offset = raw.indexOf(quote);
  const last = raw.indexOf(transcript[end], offset);
  if (offset < 0 || offset !== raw.lastIndexOf(quote) || last < offset ||
      (end > start && orderVeto(raw.slice(offset + quote.length, last)))) return null;
  const tail = raw.slice(last + transcript[end].length);
  if (noun && withdrawnLater(tail, noun, item.room)) return null;
  const next = tail.trim().split(/\r?\n|(?<=[.!?])\s+/)[0];
  const change = mentions(next) || /\b(?:one|1|another|mine|ours)\b/i.test(next);
  return immediateVeto(next) || (change && orderVeto(next)) ? null : quote;
}

// Several zones can share one rack. Only combine split rows if their
// common final order explicitly confirms both the model and the total.
// Never add up repetitions, alternatives, packages or competing counts.
export function verifiedTotals<T extends {
  productId:string; quantity:number; citations:string[]; room:string; system:string; basis:string; reason:string;
}>(orders:T[], catalog:Map<string,{name:string;manufacturer:string}>, transcript:string[], safe:(s:string)=>boolean) {
  const groups = new Map<string,T[]>();
  const words = (s:string) => spokenMeasures(s).replace(/[^a-z0-9]+/g, ' ').trim();
  for (const row of orders) {
    const key = JSON.stringify([row.productId,words(row.room)]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(row);
  }
  return [...groups.values()].flatMap(rows => {
    const first = rows[0];
    const product = catalog.get(first.productId);
    if (!product || rows.length < 2 || rows.some(row => row.system !== first.system ||
        row.basis !== first.basis || row.basis === 'recommendation' || row.quantity !== 1)) return rows;
    const name = words(product.name);
    if (!words(product.manufacturer) || !name.startsWith(words(product.manufacturer)+' ') ||
        /\b(?:pair|pack|kit|bundle|set|two)\b/.test(name)) return rows;
    const evidence = rows.map(row => citedSpeech(row.citations,transcript,true)?.sources ?? []);
    if (evidence.some(src => src.length < 2 || src.some(s => !safe(s) || /\?|\b(?:if|or|earlier|already|existing|own|keep|not|no|later|instead)\b/i.test(s)))) return rows;
    const final = evidence[0].filter(s => evidence.every(src => src.includes(s)) &&
        transcript.indexOf(s) === transcript.lastIndexOf(s) && s.length <= 400 &&
        new RegExp('\\b(?:order|include|supply|provide|buy|add) '+rows.length+' '+name+'(?:s|es)? (?:in total|total|altogether|in all)\\b').test(words(s)) &&
        (' '+words(s)+' ').includes(' '+words(first.room)+' '));
    if (final.length !== 1) return rows;
    const pos = transcript.indexOf(final[0]);
    const separate = evidence.map(src => src.filter(s => transcript.indexOf(s) < pos &&
        (' '+words(s)+' ').includes(' '+name+' ') && (' '+words(s)+' ').includes(' '+words(first.room)+' ')));
    if (separate.some(src => src.length !== 1) || new Set(separate.flat()).size !== rows.length ||
        evidence.some(src => src.some(s => transcript.indexOf(s)>pos))) return rows;
    return [{ ...first, quantity:rows.length, basis:'requested', reason:'', citations:['['+(pos+1)+']'] }];
  });
}
