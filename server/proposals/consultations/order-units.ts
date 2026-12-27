import { spokenMeasures } from './installation-ownership';

// Measurements describe a product, never how many to buy. The original
// words remain available to every other check and to the reviewer.
export function withoutDimensions(sentence: string) {
  return spokenMeasures(sentence).replace(/\d*[¼½¾]"/g, ' ').replace(
    /\b\d+(?:\.\d+)?(?:[ -]?(?:inches|inch|feet|foot|ft|yards?|met(?:er|re)s?|mm|cm|m|watts?|w|volts?|v|ports?|ghz|tb|terabytes?|gb|gigabytes?|u)\b|\s*(?:["'′″°]|in\.))|\b\d+\.\d+\b/g,
    ' ',
  );
}

type Stock = { name: string; sku: string; model: string; manufacturer: string; unit: string };
type Count = { sales: number; physical: number; quote: string };
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hardware = /\b(?:bars|screws|anchors|inserts|blanks|jacks|connectors|couplers|couplings|straps|blocks|cards|brackets|tiles|cables|channels)\b/i;
const uncertain = /\?|\b(?:if|or|unless|maybe|might|could|would|example|per|each|already|existing|reuse|optional|later|instead of)\b|\b\d+ to \d+\b/i;

// Respect explicit catalog packaging, including products whose sales
// unit is "Each" because each sale contains a pair or a whole pack.
// Undefined leaves normal evidence checks alone. Null holds a conflict.
export function packagedQuantity(
  stock: Stock, quantity: number, quotes: string[],
  scope?: { room: string; byQuote: Map<string, Set<string>> },
) {
  const bundle = /[([](?:[^()[\]]{1,32}, *)?(pair|(\d{1,3})[ -]pack)[)\]]$/i.exec(stock.name.trim());
  if ((!bundle && !/^pair$/i.test(stock.unit)) || !/^(?:ea|each|pair|pack)$/i.test(stock.unit)) return;
  const size = bundle?.[2] ? Number(bundle[2]) : 2;
  if (size < 2 || (size !== 2 && /^pair$/i.test(stock.unit))) return null;
  const models = [stock.sku, stock.model.split('(')[0]].map(s => s.trim().toLowerCase())
    .filter(m => /^[a-z][a-z0-9-]*\d[a-z0-9-]*$/.test(m));
  const head = normalize(stock.name.split(/[([]|\bwith\b/i)[0]).split(' ').at(-1)!;
  // A singular noun after a larger number often modifies a system
  // description (e.g. a seven speaker layout), not a direct count.
  const singular = (w: string) => w + 's' === head ||
    (head.endsWith('ies') && w === head.slice(0, -3) + 'y');
  const article = (w: string) => w === head || w === head + 's';
  const label = ' ' + normalize(withoutDimensions([stock.name.slice(0, bundle?.index), stock.model, stock.manufacturer].join(' '))) + ' ';
  const inLabel = (term: string) => label.includes(' ' + normalize(term) + ' ');

  // A literal catalog title ending in "(Pair)" or "(N-Pack)" names
  // the selling unit. Preserve the original citation and all qualifications.
  const title = bundle && head ? spokenMeasures(stock.name.trim()) : '';
  const roomName = (room: string) => normalize(spokenMeasures(room)).replace(/^the /, '');
  const place = roomName(scope?.room ?? '');
  // Reusing the connecting wire is independent of buying a new device.
  const orderPart = (s: string) => /^(?:cables?|wires?|wiring)$/.test(head) ? s :
    s.replace(/ using (?:the |our |your )?(?:cables?|wires?|wiring) (?:that(?:'s| is| are) )?(?:already )?(?:there|in place)[.! ]*$/, '');

  // Only a destination belongs in the room comparison. Speakers also
  // have channel assignments, mounting surfaces and a signal source.
  // Start at the article so a later preposition cannot hide a wrong room.
  function destinationOf(text: string) {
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
    if (/^(?:(?:front|rear|side|back|height|center|surround|atmos) ){0,2}(?:fronts?|surrounds?|heights?|rears?|channels?|center)$/.test(where) ||
        /^(?:top of )?(?:(?:these|those|the|both|\d+) )*(?:cabinets?|towers?|stands?|bookshelves|shelves|shelf|sides?|walls?|ceiling)$/.test(where)) return;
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
      .replace(/\bbox(es)? of (\d+)\b/g, '$2pack')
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
          if (uncertain.test(words.join(' '))) return null;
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

  let accepted: Count | undefined;
  const allocations = new Map<string, Count>();
  const required = new Set<string>();
  for (const quote of quotes) {
    // Normalize compound spoken numbers before breaking up an order.
    let spoken = quote.split(/\bhundred\b/i).map(spokenMeasures).join('hundred')
      .replace(/\b([1-9]|a) hundred(?: (?:and )?(\d{1,2}))?\b/g,
        (_, n, rest) => String((Number(n) || 1) * 100 + Number(rest || 0)));
    if (title && spoken.includes(title)) {
      spoken = spoken.replaceAll(title, (_, offset) =>
        /\b(?:[1-9]\d{0,2}|an?) $/.test(spoken.slice(0, offset)) ? size + '-pack ' + head : title);
    }
    const locations = scope?.byQuote.get(quote);
    const rooms = locations && locations.size > 1 ? [...new Set([...locations].map(roomName))] : [];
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
    let total: Count | undefined;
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
    for (const clause of order.split(/[,;]|\b(?:and|but|then|plus)\b/i)) {
      // A named destination must match in full, including when one room
      // name is part of another. Keep room-first phrasing as a fallback.
      const text = normalize(orderPart(clause));
      const destination = destinationOf(text);
      const targets = rooms.filter(room => destination ? destination === room : (' ' + text + ' ').includes(' ' + room + ' '));
      // Do not silently lose a second purchase that omits the noun.
      if (!targets.length && (placed || local.size || (total && rooms.length)) &&
          /^(?:another|an?|\d+)(?: more)?(?: (?:pairs?|packs?))? (?:for|in|on|at) (?!each\b|every\b|all\b)/.test(text)) return null;
      const follow = packOrder && targets.length ? clause.replace(/^\s*another (?=(?:for|in) )/, 'a pack ') : clause;
      const result = countFor(follow, quote, total || local.size ? targets[0] : undefined);
      if (result === undefined) continue;
      if (!result || targets.length > 1) return null;
      // Even a model with just one line cannot borrow another room's count.
      if (destination && locations?.size && !targets.length && destination !== place) return null;
      packOrder = /\b(?:pairs?|packs?)\b/.test(follow);
      if (targets.length) {
        if (local.has(targets[0])) return null;
        local.set(targets[0], result);
      } else {
        if (total) return null;
        total = result;
        placed = /\b(?:for|in|on|at)\b/.test(clause);
      }
    }
    const stated = /\b(\d+) (?:boxes|packs?|pairs?) (?:in )?total\b/.exec(spoken);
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
  if ([...required].some(room => !allocations.has(room))) return null;
  // An unrelated number in a citation cannot verify a multi-pack sale.
  if (!accepted && (quantity > 1 || unresolved || (scope && quotes.every(q => (scope.byQuote.get(q)?.size ?? 0) > 1)))) return null;
  // A correct sales count is already converted. A third, unsubstantiated
  // number cannot be repaired by guessing which units the reader used.
  if (accepted && quantity !== accepted.physical && quantity !== accepted.sales) return null;
  if (!accepted) return;
  const spare = accepted.sales * size - accepted.physical;
  return { ...accepted, rounding: spare ? { spare, size } : undefined };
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
