import { normalizePart as key } from '@shared/proposals/catalogIdentity';
import { orderReply, spokenMeasures } from './installation-ownership';
import { adjacentTurns, immediateVeto, selfApproval } from './order-veto';

export type Article = { id:string; name:string; manufacturer:string; model:string; sku:string; category:string };

// Use whole model identifiers, including revision letters, pluses and
// punctuation. Descriptions can be shortened but cannot add attributes.
const identifier = /^(?=.{3,36}$)(?=.*[a-z])(?=.*\d)[a-z\d][a-z\d+.-]*$/;
function terms(text:string) {
  return key(text).replace(/(\d+)(?:[- ]?inch(?:es)?|["″])/g,'$1 inch')
    .replace(/\b(?:televisions?|tvs)\b/g,'tv').replace(/[(),]/g,' ').split(/\s+/).filter(Boolean);
}
const phrase = (s:string, word:string) => !!word && (' '+s+' ').includes(' '+word+' ');
function describes(word:string, allowed:Set<string>) {
  return allowed.has(word) || (/^[a-z]+s$/.test(word) &&
    (allowed.has(word.slice(0,-1)) || (/(?:ch|sh|x)es$/.test(word) && allowed.has(word.slice(0,-2)))));
}

// Letter-only stock numbers need every hyphen and plus. A power rating
// may be spoken with different unit spacing, but every other word and
// qualifier must still match the complete title or model.
const letterPart = /^[a-z]+(?:-[a-z]+)+\+*$/;
const watts = /(^|[ (])(\d+(?:\.\d+)?)[ -]?(?:w|watts?)(?=[ )]|$)/g;
const normalizedRating = (s:string) => key(s).replace(watts,'$1$2w');
const variant = (s:string) => s.replace(/\++$/,'').replace(watts,'$1#w');
export function articleIndex(products:Article[]) {
  const literals = new Map<string,Article[]>();
  const variants = new Set<string>();
  const models = new Map<string,Article[]>();
  const offers = new Map<string,Set<string>>();
  const makers = new Set<string>();
  const embedded = new Set<string>();
  for (const product of products) {
    const maker = key(product.manufacturer);
    if (maker) makers.add(maker);
    const sku = key(product.sku);
    const names = [product.name,product.model].map(normalizedRating)
      .filter(n=>n.includes(' ') && /(?:^|[ (])\d+(?:\.\d+)?w(?=[ )]|$)/.test(n));
    if (letterPart.test(sku)) names.push(sku,...(maker ? [maker+' '+sku] : []));
    for (const name of new Set(names)) {
      const stock = literals.get(name) ?? [];
      stock.push(product);
      literals.set(name,stock);
      variants.add(variant(name));
    }
    const ids = new Set([key(product.model),key(product.sku)].filter(id=>id.split(' ').some(w=>identifier.test(w))));
    for (const id of ids) {
      const selected = models.get(id) ?? [];
      selected.push(product);
      models.set(id,selected);
    }
    // A distributor may prefix a factory part or append its finish.
    // Such a fragment is evidence for neither an exact hit nor a miss.
    const words = terms([product.name,product.model,product.sku,maker].join(' '));
    for (const word of words) {
      const tokens = word.split('-');
      for (let i=0;i<tokens.length && i<8;i++) for (let j=i+1;j<=tokens.length && j<=8;j++)
        embedded.add(tokens.slice(i,j).join('-'));
    }
    const category = terms(product.category).flatMap(s=>[s,s.replace(/s$/,'')]);
    offers.set(product.id,new Set([...words,...category]));
  }

  // An identifier must be a model or stock number, not just a word in
  // the title. The longest complete identifier wins over its own base.
  return (label:string) => {
    const exact = normalizedRating(label);
    // Keep an unavailable variation for review. No dropping a plus,
    // swapping ratings or substituting the reader's original guess.
    if (variants.has(variant(exact))) return {code:exact, products:literals.get(exact) ?? []};
    const words = terms(label);
    const subject = words.join(' ');
    const matched = [...models].filter(([id])=>phrase(subject,id));
    const longest = matched.filter(([id])=>!matched.some(([other])=>other!==id && phrase(other,id)));
    if (longest.length!==1) {
      const code = words.filter(w=>identifier.test(w) && /^[a-z]/.test(w));
      if (matched.length || code.length!==1 || embedded.has(code[0])) return;
      // A previously unknown brand, part number and device noun are
      // enough for a lookup. Never turn that part into similar stock.
      const unfamiliar = words.length>=3 && words[1]===code[0] && /^[a-z]{2,}\d{2,}[a-z]*$/.test(code[0]) &&
        /^[a-z]{3,}$/.test(words[0]) && /^[a-z]{3,}$/.test(words.at(-1)!);
      if (!unfamiliar && !code[0].includes('-') && ![...makers].some(m=>phrase(subject,m))) return;
      return {code:code[0],products:[]};
    }
    const [code,stock] = longest[0];
    const candidates = stock.filter(p=>{
      const allowed = offers.get(p.id)!;
      return words.every(w=>describes(w,allowed) || /^(?:standard|basic)$/.test(w));
    });
    return {code,products:candidates};
  };
}

// Bind a count to the order, never to the digits of a device or room.
// Packages remain on the existing sales-unit path.
export function articleRequest(text:string) {
  const words = text.replace(/[.!]$/,'').trim()
    .replace(/ (?:down|(?:on|to) (?:the |our |this )?(?:quote|proposal|order|estimate)) (?=for |in )/i,' ');
  const order = /^(?:(?:in|for|at) (?:the )?([^,]+?),? )?(?:please )?(?:quote|order|buy|supply|provide|add|include|place|put|choose|get|give|install) (?:me |us )?(.+)$/i.exec(words);
  if (!order) return;
  const last = /^(.+?) (?:for|in|at|to) (?:the )?([^,]+)$/i.exec(order[2]);
  const place = /^(.+?) (?:on|to|in) (?:the |this |our |my )?(.+?) (?:order|proposal|quote|estimate)$/i.exec(order[2]);
  const target = place ?? last;
  if (!!order[1]===!!target) return;
  const raw = (target?.[1] ?? order[2]).replace(/ (?:to|on) (?:the|my|our|this) (?:order|proposal|quote|estimate)$/i,'');
  const room = (order[1] ?? target![2]).replace(/,? (?:please|too|as well|then)$/i,'')
    .replace(/ to replace (?:the |our )?(?:old|broken|existing|current) (?:one|ones)$/i,'');
  const units = /^([\w-]+) (.+)$/.exec(raw);
  if (!units) return;
  // A measured reel is a sale unit. Move only the stated dimension
  // into the catalog's suffix, keeping all other product words intact.
  const length = /^([a-z-]+|\d+(?:\.\d+)?)[ -](m|met(?:er|re)s?|feet|foot|ft) (?:(?:reel|roll|spool)s? of )?(.+)$/i.exec(units[2]);
  let description=units[2];
  if (length) {
    const size=spokenMeasures(length[1]);
    if (!/^\d+(?:\.\d+)?$/.test(size) || Number(size)<=0) return;
    description=length[3]+' ('+size+' '+(/^m/i.test(length[2])?'m':'ft')+')';
  }
  if (/\b(?:of|as|and|or|with|using|that|instead|from|on|by|except|into|for|pair|pairs|pack|packs)\b/i.test(description)) return;
  const count = spokenMeasures(units[1]);
  const quantity = /^(?:an?|the|another)$/.test(count) ? 1 : /^\d+$/.test(count) ? Number(count) : 0;
  if (!quantity || quantity>999) return;
  const query = key(description.replace(/^(?:new|additional|more|second) /i,''));
  if (query.length<3 || query.length>100 || !/^[a-z\d .()+/"-]+$/.test(query)) return;
  return {query,quantity,room,measured:!!length};
}

// Keep a question and the buyer's order together. The words must resolve
// one individual article, one location and one quantity. A general "yes"
// to a question about fit does not authorize an equipment purchase.
export function orderedAnswer(raw:string, speech:string[], at:number) {
  const offer = speech[at-1], answer = speech[at];
  if (!offer?.endsWith('?') || offer.length+answer.length>360 || !adjacentTurns(raw,offer,answer) ||
      immediateVeto(speech[at+1]) || orderReply(speech[at+1])!==undefined) return;
  const said = (s:string) => s.replace(/^[\w '-]{1,32}:\s*/,'').replace(/[.!?]$/,'');
  const question = said(offer);
  const reply = said(answer);
  const howMany = /^how many (.+?) (?:should|do|shall) (?:we|i) (?:order|buy|include|supply|add) ((?:for|in|at) .+)$/i.exec(question);
  const number = /^(\d{1,2}),? please$/.exec(spokenMeasures(reply))?.[1];
  const order = /^(?:yes[, ]+)?(?:please )?(?:put|add|include|order) (that one|both(?: [a-z]+)?) (?:to|in|on) (?:the |my |our )?([\w '-]+?) (?:quote|proposal|order|estimate)$/i.exec(reply);
  const proposed = /^(?:would|will|could) (?:one|an?) (.+?) (?:be enough|work|fit)$/i.exec(question);
  const requested = /^(?:can|will) you (?:please )?(?:include|order|add|supply) (?:a pair of|two) (.+?) (?:in|at|for) (?:the )?([\w '-]+)$/i.exec(question);
  // A one-device request and a direction to purchase it in the
  // same room must also agree on the kind of device.
  const single = /^(?:can|will) you (?:please )?((?:order|supply|add|include|get) (?:an?|one) .+)$/i.exec(question);
  const confirm = /^(?:yes[, ]+)?(?:please )?(?:order|buy|add|include) (?:that|the) ([a-z]+) (?:in|for|at) (?:the )?([\w '-]+)$/i.exec(reply);
  if (single && confirm && !selfApproval(raw,offer,answer)) {
    const request=articleRequest(single[1]);
    if (request && key(request.room)===key(confirm[2])) return {...request,subject:key(confirm[1])};
  }
  // Without speaker labels both an explicit request and the corresponding
  // purchase instruction are necessary. Reject a seller approving himself.
  if (selfApproval(raw,offer,answer,!requested)) return;
  if (howMany && number) return articleRequest('order '+number+' '+howMany[1]+' '+howMany[2]);
  if (!order) return;
  if (proposed && /^that one$/i.test(order[1]))
    return articleRequest('order one '+proposed[1]+' for '+order[2]);
  if (requested && /^both\b/i.test(order[1]) && key(order[2])===key(requested[2])) {
    const noun = key(order[1]).split(' ')[1];
    if (noun && !key(requested[1]).endsWith(' '+noun)) return;
    return articleRequest('order two '+requested[1]+' for '+requested[2]);
  }
}
