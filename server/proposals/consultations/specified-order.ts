import type { PendingProduct } from '@shared/estimating';
import { normalizePart as key } from '@shared/proposals/catalogIdentity';
import { mentionsTitle, titleOrder } from './estimate-requests';
import { articleIndex, articleRequest, orderedAnswer, type Article as Stock } from './catalog-orders';
import { exactDisplay, orderReply, orderWording, spokenMeasures, withdrawnPurchase } from './installation-ownership';
import { citedSpeech } from './equipment-selection';
import { adjacentTurns, orderVeto, unconfirmedChoice } from './order-veto';

type Choice = {
  productId:string; room:string; quantity:number; citations:string[]; system:string; reason:string; lookup?:string;
  basis:'requested'|'recommendation'|'dependency';
};
type Order = { approval?:string; product:Stock; room:string; quantity:number; index:number; change:boolean; cites?:number[]; clause?:string };

// A complete title, including size and finish, can correct a proposed ID.
// A model prefix, a manufacturer or a shared device type cannot.
const code = /\b[a-z]{1,8}[a-z0-9]*-?\d{2,}[a-z0-9+-]*(?=\s|[,.!)]|$)/i;
function labels(p: Pick<Stock,'manufacturer'|'name'>) {
  const name = key(p.name);
  const maker = key(p.manufacturer);
  const short = maker && name.startsWith(maker + ' ') ? name.slice(maker.length + 1) : '';
  const names = [name];
  if (short && code.test(short)) {
    names.push(short);
    // A dimension can be spoken before the brand or after the model.
    const dimension = / \d{2,3}-inch /.exec(short);
    if (dimension) names.push(dimension[0].trim()+' '+name.replace(dimension[0],' '));
  }
  // Keep every qualifier. Inflect the noun, never the part number.
  // A parenthesized finish can also be spoken before the product.
  const variants = new Set(names);
  for (const title of names) {
    if (!short && !code.test(title)) continue;
    const finish = / \((black|white|grey|gray|silver|blue|red|green|walnut|oak)\)$/.exec(title);
    const plain = finish ? title.slice(0,finish.index) : title;
    const forms = [plain];
    const noun = /\b([a-z]{3,})(?= with |$)/.exec(plain);
    if (noun && !/s$/.test(noun[1])) {
      // Catalog-generated quantities can append a literal "s".
      // Preserve that spelling alongside normal English inflection.
      const end=noun.index+noun[1].length;
      const head=plain.slice(0,end), tail=plain.slice(end);
      forms.push(head+'s'+tail);
      if (/(?:sh|ch|x|z)$/.test(noun[1])) forms.push(head+'es'+tail);
      if (/[^aeiou]y$/.test(noun[1])) forms.push(head.slice(0,-1)+'ies'+tail);
      if (noun[1]==='shelf') forms.push(head.slice(0,-1)+'ves'+tail);
    }
    for (const form of forms) {
      variants.add(form+(finish?.[0] ?? ''));
      if (finish) variants.add(finish[1]+' '+form).add(form+' '+finish[1]);
    }
  }
  return [...variants];
}

export function spokenOrderCount(product: Pick<Stock,'manufacturer'|'name'>, room:string, evidence:string) {
  for (const query of labels(product)) {
    const order=titleOrder({query,evidence});
    if (order?.room===key(room) && order.explicit) return order.quantity;
  }
}

// The buyer can select the ordinary model while declining an upgrade.
// Only detach a rejected qualifier that actually distinguishes another
// model in the offered family. Never remove a condition or cancellation.
function declinedVariant(words:string,products:Stock[]) {
  const match = /^(.+?), (?:but )?(?:no|skip|without|omit|exclude) (?:the )?([a-z][a-z0-9-]+)(?: (?:model|edition|version|finish))?[.!]?$/i.exec(words);
  if (!match) return;
  const text = ' '+key(match[1])+' ';
  const trait = key(match[2]);
  if (text.includes(' '+trait+' ')) return;
  const related = products.some(p => code.test(p.model) && text.includes(' '+key(p.model)+' ') &&
    products.some(alt=>alt.manufacturer===p.manufacturer && key(alt.model).startsWith(key(p.model)+' ') &&
      key(alt.name).split(' ').includes(trait) && !key(p.name).split(' ').includes(trait)));
  return related ? match[1] : undefined;
}

function instruction(sentence:string) {
  const words = sentence.replace(/^[\w '-]{1,32}:\s*/, '').replace(/[’‘]/g,"'");
  const replacement = /^replace (?:that|it) with /i;
  const clean = words
    .replace(/^(?:(?:yes|okay|ok|actually|well|also|final (?:decision|choice|order)|to confirm|(?:so )?to be clear|while (?:we are|we're|you are|you're) (?:here|there|at it)|go ahead(?! with)(?: and)?|on second thought|i changed my mind|scratch that)[, ]+)+/i,'')
    .replace(/^(?:i|we) (?:have decided|changed (?:my|our) mind|agree|am sure|are sure|(?:forgot|missed|left out) (?:one (?:more )?(?:thing|item)|something)), (?=please (?:order|add|include|supply|quote|buy|provide) )/i,'')
    .replace(/^(?:just )?(?=(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) .+, please[.!]?$)/i,'order ')
    .replace(replacement,'order ')
    .replace(/^((?:please )?(?:order|include|supply|add|buy|provide|quote)) just (?=(?:one|\d+) )/i,'$1 ')
    .replace(/^(?:go (?:ahead )?with|pick up|let's (?:order|buy|include)) /i,'order ')
    .replace(/^(?:i(?:'ve| have) (?:decided|made up my mind),\s+)?(?:let's|we(?:'ll| will)) (?:go with|choose|do) /i,'order ')
    .replace(/^(?:(?:i|we) (?:also )?(?:want|need|would like)(?: you to (?:supply|provide|buy|order))?|now it(?:'s| is)(?: just)?) /i,'order ')
    .replace(/^you (?:supply|provide) /i,'order ')
    .replace(/^(?:the )?([\w '-]+) needs? (an? |one |two )(.+)$/i,'order $2$3 for $1')
    .replace(/^the (new .+?) goes (in .+?), (?:please )?(?:buy|order|include|add) it[.!]?$/i,'order one $1 $2')
    .replace(/^(?:we|i) (?:picked|chose|selected) (.+?), (?:please )?(?:buy|order|include|add) (?:it|those|them)[.!]?$/i,'order $1')
    .replace(/ (?:as well|too|then|,? please)[.!]?$/i,'')
    .replace(/, please[.!]?$/i,'')
    .replace(/ on (?:this|the|our) (?:proposal|quote|order)([.!]?)$/i,'$1');
  return {change:/\breplace (?:that|it) with /i.test(words), clean:clean===words ? clean : clean.replace(/^order the /i,'order one ')};
}

function destination(text:string, room:string) {
  if (room.length > 80 || !/^[\w '-]+$/.test(room) || /^(?:i|we|you|he|she|they|it|customer|client|owner|installer)$/.test(room) ||
      /\b(?:channels?|signal|speakers?|watching|listening|coverage|screens?|connection|system|use|racks?|receivers?|gear)$/.test(room) ||
      /\b(?:in|for|to|with|at|except|including|total|from|but|only|where|which|when|after|before|through|until|because|so|beside|near|under|above|next|behind|then|and|or|on|by|using|into|per|that|this|same|here|there|our|your|my|as|too|please|still|plus|quote|order|proposal|estimate)\b/.test(room)) return;
  const start = key(text).lastIndexOf(room);
  const label = text.slice(start,start+room.length);
  return key(label) === room ? label : undefined;
}

// A customer can accept the installer's offer in the next turn. Keep
// the source of each fact together and never treat interest as assent.
// A bare model cannot choose a finish, size, upgrade or alternative.
function acceptedOffer(products:Stock[], transcript:string[], at:number, safe:(s:string)=>boolean) {
  const turns = transcript.slice(at-2,at+1);
  if (at<2 || turns.some(s=>!safe(s) || unconfirmedChoice(s) || s.length>400 || /[?;]|\b(?:if|or|and|maybe|but|only|unless|instead)\b/i.test(s))) return;
  const [name,offer,yes] = turns.map(s=>s.replace(/[’‘]/g,"'").replace(/[.!]$/,''));
  const agreement = /^(?:customer|owner|client|homeowner): (?:yes[, ]+)?(?:please )?(?:put|add|include|order) (an?|[1-9]\d?)(?: of (?:them|those))?(?: (?:on|to|in) (?:the|our|my) (?:order|proposal|quote))?$/.exec(spokenMeasures(yes));
  const location = /^(?:installer|protech|consultant|integrator|technician): (?:i|we) (?:can|will) (?:supply|provide|order|add|include) (?:it|that|one|those|them) (?:in|for|at) (?:the )?(.+)$/i.exec(offer);
  if (!agreement || !location) return;
  const room = destination(offer,key(location[1]));
  const buyer = /^(?:owner|customer|client|homeowner): (?:(?:it's|it is) |(?:i|we) (?:like|want|prefer|choose) )(?:the )?(.+?)(?: (?:i|we) (?:like|want|prefer))?$/i.exec(name);
  if (!room || !buyer) return;
  const [product,more] = products.filter(p => {
    if (key(p.name)===key(buyer[1])) return true;
    return code.test(p.model) && key(p.manufacturer+' '+p.model)===key(buyer[1]) &&
      !/\(|\d[- ]?inch|\b(?:black|white|silver|gold|gray|grey|red|blue|green|finish|pair|kit|pack|bundle)\b/i.test(p.name);
  });
  if (product && !more) return {product,room,quantity:Number(agreement[1])||1,index:at,change:false,cites:[at-2,at-1,at]};
}

// Split only complete catalog orders. Keep the exact affirmative words
// from the recording for each piece, never a reconstructed quotation.
type Clause = { text:string; clause?:string; change?:boolean };
function clauses(text:string, names:Map<string,Stock|null>, prior?:Order): Clause[] | undefined {
  const product = (s:string) => names.get(key(s.replace(/[.!]$/,'')));
  const chosen = /^(?:actually[, ]+)?(?:please )?(?:change|switch) (?:the )?([\w '-]+?) to (?:the )?(.+?)(?: instead)?[.!]?$/i.exec(text);
  if (chosen && prior && !prior.change && prior.quantity===1 &&
      (/^(?:it|that)$/i.test(chosen[1]) || key(chosen[1])===key(prior.room))) {
    return [{text:'order one '+chosen[2]+' for '+prior.room,clause:text.replace(/ instead[.!]?$/i,''),change:true}];
  }
  const contrast = /^((?:please )?(?:include|order|supply|provide|buy|quote|add) .+?) (?:instead|in place) of (?:the )?(.+?)( (?:in|for|at) .+)$/i.exec(text);
  if (contrast && product(contrast[2])) return [{text:contrast[1]+contrast[3],clause:contrast[1]}];
  const replace = /^((?:in|for|at) [^,]+, )(?:(?:please|let's) )?replace (?:the )?(?:(?:old|existing) )?(.+?) with (an? new .+)$/i.exec(text);
  if (replace && product(replace[2])) return [{text:replace[1]+'order '+replace[3],clause:replace[3]}];
  const common = /^((?:for|in|at) (?:the )?[\w '-]+?,? )((?:please )?(?:include|order|supply|provide|buy|quote|add|put|place)) (.+?) and (.+)$/i.exec(text);
  if (common) return [common[3],common[4]].map(clause => ({text:common[1]+common[2]+' '+clause,clause}));
  const pair = /^((?:please )?(?:include|order|supply|provide|buy|quote|add|put|place|get me|give me)) (.+? (?:for|in|at) .+?) and (.+? (?:for|in|at) .+)$/i.exec(text);
  if (!pair) return;
  const first = pair[1]+' '+pair[2];
  const next = /^(\w+) ((?:for|in|at) .+)$/i.exec(pair[3]);
  const shared = next && articleRequest(first);
  if (next && shared) return [{text:first},{text:pair[1]+' '+next[1]+' '+shared.query+' '+next[2]}];
  return [{text:first,clause:first},{text:pair[1]+' '+pair[3],clause:pair[3]}];
}

// A recommendation may cite a parent to supply its mount or cabling.
// Giving the same article a different model is not an accessory. Compare
// complete descriptions after removing only the two catalog identifiers.
function articleType(p:Stock) {
  let label = ' '+key(p.name)+' ';
  for (const part of [p.manufacturer,p.model,p.sku]) {
    if (part) label = label.replace(' '+key(part)+' ',' ');
  }
  const description = label.trim();
  return /(?:^| )[a-z]{3,}$/.test(description) ? description : undefined;
}

// An adjacent placement list can confirm a separately ordered quantity.
// Require the full breakdown to agree. A layout alone never places an order.
function placementTotal(source:string) {
  if (orderVeto(source)) return;
  const text=spokenMeasures(source.replace(/^[\w '-]{1,32}:\s*/, '')).replace(/[.!]$/, '');
  const placements=text.split(/,? (?:and then |and |then )|, /);
  if (placements.length<2) return;
  let sum=0;
  for (const part of placements) {
    const place=/^(?:that )?([1-9]\d?) ((?:at|on|by|above|over|below|under|near|down|along|beside) )?((?:each|either) (?:side|end) of )?(?:the )?(?!(?:each|either|every|all) )[a-z-]+(?: [a-z-]+){0,3}$/.exec(part);
    if (!place || (!place[2] && !place[3])) return;
    sum+=Number(place[1])*(place[3]?2:1);
  }
  return sum;
}

export function specifiedOrders(
  products:Stock[], items:Choice[], transcript:string[],
  {raw,recover,requests,eligible,safe,conflict,individual}: {
    raw:string;
    recover:boolean; requests:PendingProduct[]; eligible:(p:Stock,index:number,room:string)=>boolean;
    individual:(p:Stock)=>boolean; safe:(s:string)=>boolean; conflict:(i:Choice,cites:number[])=>void;
  },
) {
  const identify = articleIndex(products);
  const names = products.flatMap(product => labels(product).map(name => ({product,name})));
  const spoken = new Map<string,Stock|null>();
  for (const {name,product} of names) spoken.set(name, spoken.has(name) ? null : product);
  const titles = new Map<string,Stock|null>();
  for (const p of products) titles.set(key(p.name), titles.has(key(p.name)) ? null : p);
  const orders = new Map<number,Order[]>();
  const clauseFor = (id:string,room:string,s:string) => orders.get(transcript.indexOf(s))
    ?.find(o=>o.product.id===id && key(o.room)===key(room))?.clause;
  const blocked = new Set<number>();
  const moved = new Set<string>();
  const position = (at:number,id:string,room:string) => JSON.stringify([at,id,key(room)]);
  const retired = (o:Order) => blocked.has(o.index) || moved.has(position(o.index,o.product.id,o.room));
  const uncertain = new Set<Order>();
  const unresolved:PendingProduct[] = [];
  for (const [index,sentence] of transcript.entries()) {
    const decision = orderedAnswer(raw,transcript,index);
    if (decision && safe(transcript[index-1]) && safe(sentence) && destination(decision.room,key(decision.room))) {
      const label = spoken.get(decision.query);
      const [product,other] = label ? [label] : identify(decision.query)?.products ?? [];
      const subject = 'subject' in decision ? decision.subject : undefined;
      if (product && !other && individual(product) && (!subject ||
          key(product.name+' '+product.category).split(/[^a-z]+/).some(w=>w.replace(/s$/,'')===subject))) {
        orders.set(index,[{product,room:decision.room,quantity:decision.quantity,index,change:false,
          cites:[index-1,index],approval:transcript[index-1]}]);
        continue;
      }
    }
    if (/^(?:customer|owner|client|homeowner):/i.test(sentence)) {
      const accepted = acceptedOffer(products,transcript,index,safe);
      if (accepted) { orders.set(index,[accepted]);continue; }
    }
    // Trade inventory and a new order can share one sentence. Only split
    // a factual inventory count from a complete additional purchase.
    const additional = /^(?:[\w '-]+: )?(?:the |our )?(?:electrician|contractor|builder|owner|client|customer|homeowner|we|i) (?:already )?(?:has|have|owns?|bought) [\w .'-]+, (?:so |and )?((?:please )?(?:buy|include|order|supply|add|provide) (?:only )?[\w-]+ (?:more|additional) .+)$/i.exec(sentence)?.[1];
    if (sentence.length>400 || !/\b(?:supply|include|provide|buy|install|quote|order|add|replace|change|switch|go with|choose|do|want|need|like|now|get|give|put|place|pick up|go ahead|please|needs)\b/i.test(sentence) ||
        /\?|\b(?:only|option|maybe|future|example|later|if|unless|except|sample|compare|either|cancel|wait|would you|can you)\b/i.test(additional ? sentence.replace(/ only /i," ") : sentence) ||
        unconfirmedChoice(sentence)) continue;
    const base = declinedVariant(sentence,products);
    const corrected = /^(?:[\w '-]+: )?(?:(?:actually|please)[, ]+)?(?:change|revise|reduce|increase|update) (?:that|the|my|our) (?:order|quantity|count) to (.+)$/i.exec(sentence);
    const action = instruction(additional?.replace(/ only /i,' ') ?? (corrected ? 'order '+corrected[1] : base ?? sentence));
    const previous = orders.get(index-1);
    const prior = previous?.length===1 ? previous[0] : undefined;
    const relocation = /^(?:correction[, ]+)?((?:please )?(?:order|buy|include|add|supply) (?:that|the|one|an?) [\w.+-]+(?: [\w.+-]+){0,10}? (?:for|in) (?:the )?[\w '-]+?) (?:instead of|and leave|and none (?:in|for|at)) (?:the )?([\w '-]+?)(?: alone| unchanged)?[.!]?$/i.exec(action.clean);
    const split = additional ? [{text:action.clean,clause:additional}] : relocation ? [{text:relocation[1].replace(/ that /i,' one '),clause:relocation[1],change:false}] :
      clauses(action.clean,titles,prior);
    const found:Order[] = [];
    let unavailable = 0;
    const parts = split ?? [{text:action.clean,clause:base,change:action.change}];
    for (const part of parts) {
      const text = key(part.text);
      const matching = names.flatMap(({product,name}) => {
        if (!text.includes(name)) return [];
        const sale = titleOrder({query:name, evidence:part.text});
        if (!sale || (!sale.explicit && !(parts.length>1 && name===key(product.name))) ||
            !safe(orderWording(product,part.text))) return [];
        const room = destination(part.text,sale.room);
        return room ? [{product,room,quantity:sale.quantity,index,change:!!part.change,clause:part.clause}] : [];
      });
      if (matching.length) {
        if (matching.length===1) found.push(matching[0]);
        else blocked.add(index);
        continue;
      }
      // The customer may say the model without reciting the distributor's
      // title. The stock number and any qualifiers still have to agree.
      if (!safe(part.text) || (!split && !safe(base ?? sentence))) continue;
      const request = articleRequest(part.text);
      if (!request || !destination(request.room,key(request.room))) continue;
      const {query,quantity,room} = request;
      // The catalog title can be a word name without a part number.
      // It must still be the whole title, including brand and finish.
      const match = spoken.get(query);
      const stock = match ? {products:[match],code:match.sku} :
        request.measured ? undefined : identify(query);
      if (!stock) continue;
      if (stock.products.length===1) {
        if (!individual(stock.products[0])) continue;
        found.push({product:stock.products[0],room,quantity,index,change:!!part.change,clause:part.clause});
        continue;
      }
      unavailable++;
      const partInfo = {sku:stock.code,model:stock.code,name:query,manufacturer:''};
      if (recover && safe(sentence) && requests.length+unresolved.length<20 && !requests.some(r=>r.evidence===sentence) &&
          !unresolved.some(r=>r.query===query && key(r.room)===key(room)) &&
          !withdrawnPurchase(partInfo,[sentence],room,transcript))
        unresolved.push({name:query,query,quantity,evidence:sentence,room,status:'needs_match'});
    }
    if (!found.length && unavailable) blocked.add(index);
    if (!found.length || found.length+unavailable!==parts.length ||
        new Set(found.map(o=>JSON.stringify([o.product.id,key(o.room)]))).size!==found.length) continue;
    // A revision can follow a discussion. Supersede only the *same*
    // named article in the same room. Other decisions stay intact.
    if (corrected && found.length===1) {
      const next=found[0];
      const existing=[...orders.values()].flat().filter(o=>!retired(o) &&
        o.product.id===next.product.id && key(o.room)===key(next.room));
      if (!existing.length || !individual(next.product)) continue;
      for (const o of existing) moved.add(position(o.index,o.product.id,o.room));
    }
    if (found[0].change && prior) {
      if (prior.change || key(prior.room)!==key(found[0].room)) {
        blocked.add(prior.index);
        blocked.add(index);
        continue;
      }
      blocked.add(prior.index);
    }
    if (relocation) {
      const rejected = key(relocation[2]);
      const [o] = found;
      if (rejected===key(o.room) || !individual(o.product)) continue;
      for (const prev of [...orders.values()].flat()) {
        if (prev.product.id===o.product.id && key(prev.room)===rejected) moved.add(position(prev.index,prev.product.id,prev.room));
      }
      for (const item of items) {
        if (item.productId!==o.product.id || key(item.room)!==rejected) continue;
        for (const source of citedSpeech(item.citations,transcript,true)?.sources ?? []) {
          const at = transcript.indexOf(source);
          if (at<index && key(source).includes(key(o.product.model)) && key(source).includes(rejected)) moved.add(position(at,item.productId,item.room));
        }
      }
    }
    // A whole stock number need not resemble the display title. The
    // buyer can still withdraw that single order in the very next reply.
    const next = transcript[index+1];
    if (found.length===1 && next && adjacentTurns(raw,sentence,next) && typeof orderReply(next,raw)==='string')
      blocked.add(index);
    orders.set(index,found);
  }
  // Follow a revision of the order, never a request to move an
  // existing device. The original purchase still supplies its full
  // identity. A delayed count change must be independently restated.
  const changed = new Map<number,Order>();
  for (const [at,group] of [...orders]) {
    const [old,second]=group;
    if (second || old.clause || old.cites || retired(old) || !individual(old.product)) continue;
    const source=transcript[at];
    for (const n of [at+1,at+2]) {
      if (!transcript[n] || orders.has(n) || !adjacentTurns(raw,transcript[n-1],transcript[n])) break;
      const next=transcript[n].replace(/^[\w '-]+: /,'');
      const move=/^(?:please )?(?:move|transfer|reassign) (?:the|that|this) order (?:to|into) (?:the )?([\w '-]+?)(?: instead)?[.!]?$/i.exec(next);
      const count=/^(?:please )?(?:change|set|reduce|increase) (?:the|that|this) (?:quantity|count) to (\d{1,3})[.!]?$/.exec(spokenMeasures(next));
      if (!move && !count) {
        if (/\?|\b(?:add|include|need|want|buy|purchase|order|supply|own|keep|cancel|skip|instead|only|if|unless|also)\b/i.test(next) || !safe(next)) break;
        continue;
      }
      let room=old.room,quantity=old.quantity;
      if (move) {
        if ((n>at+1 && !key(transcript[n-1]).includes(key(old.room))) || !destination(move[1],key(move[1])) ||
            !safe(move[1]) || key(move[1])===key(old.room)) break;
        room=move[1];
      } else {
        const confirm=transcript[n+1] ?? '';
        const sale=confirm.replace(/^(?:we|i) (?:are|am) (?:buying|ordering|getting) (?:just )?/i,'order ');
        if (n===at+1 || !safe(confirm) || !adjacentTurns(raw,transcript[n],confirm) || sale===confirm ||
            spokenOrderCount(old.product,room,sale)!==Number(count![1])) break;
        quantity=Number(count![1]);
      }
      const index=count ? n+1 : n;
      if (orders.has(index) || [...orders.values()].flat().some(o=>o!==old && o.product.id===old.product.id &&
          [key(room),key(old.room)].includes(key(o.room)))) break;
      const revision={...old,index,room,quantity,approval:source,cites:[at,index],change:true};
      moved.add(position(at,old.product.id,old.room));
      orders.set(index,[revision]);
      changed.set(at,revision);
      break;
    }
  }
  const all = [...orders.values()].flat();
  for (const o of all) {
    if (!retired(o) && all.some(other => !retired(other) && other.product.id===o.product.id &&
        key(other.room)===key(o.room) && other.quantity!==o.quantity)) uncertain.add(o);
  }
  const confirmation = (i:Choice,sources:string[]) => all.find(o=>o.approval && o.product.id===i.productId &&
    o.quantity===i.quantity && key(o.room)===key(i.room) && !retired(o) && !uncertain.has(o) &&
    sources.length===2 && sources[0]===o.approval && sources[1]===transcript[o.index])?.approval;
  // A cited comparison or historical count doesn't place a second
  // order. Keep independent purchases, corrections and restrictions.
  const background = (s:string) => safe(s) && !unconfirmedChoice(s) &&
    !/[?]|\b(?:order|add|buy|quote|supply|provide|include|approve|install|keep|use|bring|cancel|choose|put|also|instead|except|another|additional|more|want|purchase|agreed|picked|selected|only|hold|change|confirm)\b/i.test(s) &&
    /\b(?:saw|seen|looking at|showroom|(?:has|had) (?:an?|one)|at (?:his|her|their) (?:house|place)|used to|thought|expected|assumed|(?:i|we) (?:originally |initially |previously )?(?:imagined|figured|wrote down|penciled in)|tentatively|talked about|looked at|listened to|mentioned|on (?:the|our) (?:drawing|plan|floor plan))\b/i.test(s);
  const recap = (item:Choice, at:number) => {
    const s=spokenMeasures(transcript[at] ?? '');
    if (!/\b(?:in total|altogether|total(?: for (?:the|this|our) (?:job|project|house|site))?)\b/.test(s) ||
        /\b(?:buy|order|change|supply|add|increase|reduce|extra|more|another)\b/.test(s)) return false;
    const parts = all.filter(o=>o.product.id===item.productId && o.index<at && !retired(o) && !uncertain.has(o));
    const total=parts.reduce((n,o)=>n+o.quantity,0);
    return parts.length>=2 && new Set(parts.map(o=>key(o.room))).size===parts.length &&
      parts.some(o=>key(o.room)===key(item.room)) && total===item.quantity && (s.match(/\d+/g)??[]).join(' ')===String(total);
  };
  let adjusted = changed.size>0;
  const result = items.map(item => {
    if (item.basis==='requested') {
      const revision=changed.get(Number(item.citations[0]?.slice(1,-1))-1);
      if (revision && revision.product.id===item.productId && item.citations.length===1 && revision.cites)
        return {...item,room:revision.room,quantity:revision.quantity,citations:revision.cites.map(n=>'['+(n+1)+']')};
    }
    // A line must not evade an exact purchase by calling its replacement
    // a recommendation. Keep independent accessories on their own path.
    if (item.basis!=='requested' && item.citations.length===1) {
      const at = Number(item.citations[0].slice(1,-1))-1;
      const [order,other] = orders.get(at) ?? [];
      if (order && !other && key(item.room)===key(order.room)) {
        const suggested = products.find(p=>p.id===item.productId);
        const type = suggested && articleType(suggested);
        if (item.productId===order.product.id || (type && type===articleType(order.product)))
          return {...item,basis:'requested' as const,reason:''};
      }
    }
    // If a response cited two complete orders together, each destination
    // has its own evidence. Only narrow the references when every other
    // turn is another independent order or its explicit withdrawal.
    if (item.basis==='requested') {
      const decision = all.find(o=>o.approval && o.product.id===item.productId && key(o.room)===key(item.room) &&
        o.cites?.every(n=>item.citations.includes('['+(n+1)+']')) && item.citations.length===o.cites.length);
      if (decision) return {...item,quantity:decision.quantity};
    }
    if (item.basis!=='requested' || item.citations.length<2 || !item.citations.every(s=>/^\[\d+\]$/.test(s))) return item;
    const at = item.citations.map(s=>Number(s.slice(1,-1))-1);
    const chosen = all.findLast(o=>at.includes(o.index) && o.product.id===item.productId &&
      key(o.room)===key(item.room) && !o.cites && !o.clause);
    if (!chosen || !at.every(n=>{
      const placed = orders.get(n);
      const source = key(transcript[n]);
      if (n<chosen.index && !placed && background(source)) return true;
      if (!placed && Math.abs(n-chosen.index)===1 && individual(chosen.product) && safe(transcript[n]) &&
          placementTotal(transcript[n])===chosen.quantity &&
          adjacentTurns(raw,transcript[Math.min(n,chosen.index)],transcript[Math.max(n,chosen.index)])) return true;
      if (placed?.length===1 && placed[0].product.id!==item.productId && !placed[0].clause &&
          !retired(placed[0]) && !uncertain.has(placed[0])) return true;
      if (!placed && n<chosen.index && /\b(?:have|own|bought)\b/.test(source) &&
          /\b(?:more|additional|new)\b/i.test(transcript[chosen.index]) &&
          !/\b(?:cancel|only|instead|provide|supply|maybe|if|unless)\b/.test(source)) return true;
      if (!placed && n>chosen.index && /^\d+ [\w -]+ (?:in )?total (?:for|in) (?:the )?[\w -]+[.!]?$/.test(spokenMeasures(source)) &&
          Number(spokenMeasures(source).split(' ')[0])===chosen.quantity &&
          source.replace(/[.!]$/,'').endsWith(' '+key(item.room))) return true;
      if (!placed) return n<chosen.index && typeof orderReply(transcript[n])==='string' &&
        orders.get(n-1)?.some(o=>o.product.id===item.productId && key(o.room)===key(item.room));
      return placed.length===1 && placed[0].product.id===item.productId &&
        (retired(placed[0]) || key(placed[0].room)!==key(item.room) || placed[0].quantity===chosen.quantity);
    })) return item;
    return {...item,citations:['['+(chosen.index+1)+']']};
  }).map((item,index)=>{
    if (item.basis!=='requested' || item.citations.length!==1) return item;
    const at = Number(item.citations[0].slice(1,-1))-1;
    const order = orders.get(at)?.find(o=>o.product.id===item.productId && key(o.room)===key(item.room));
    // In a follow-up match keep the original requested count, so a
    // candidate for a different destination cannot redirect the order.
    if (!order || (!recover && order.clause) || order.quantity===item.quantity || uncertain.has(order) || !individual(order.product) ||
        items.some((i,k)=>k!==index && i.productId===item.productId && key(i.room)===key(item.room))) return item;
    return {...item,quantity:order.quantity};
  }).filter(item => {
    if (item.basis!=='requested') return true;
    const cited = citedSpeech(item.citations,transcript,true)?.sources;
    if (!cited?.length) return true;
    const citedAt = cited.map(s=>transcript.indexOf(s));
    const offer = all.find(o=>o.cites && citedAt.every(i=>o.cites!.includes(i)));
    if (citedAt.some(n=>recap(item,n)) ||
        citedAt.some(n=>orders.get(n)?.some(o=>uncertain.has(o) && o.product.id===item.productId && key(o.room)===key(item.room)))) {
      conflict(item,citedAt.map(i=>i+1));
      adjusted=true;
      return false;
    }
    if (cited.length>1 && !offer) {
      const active = citedAt.filter(i=>orders.has(i));
      if (!active.length || !citedAt.every(i=>orders.has(i) || background(transcript[i]) || unconfirmedChoice(transcript[i]) ||
          /\b(?:if you want|upgrade|option|alternative|if needed)\b/i.test(transcript[i]))) return true;
      if (active.some(i=>orders.get(i)?.some(o=>o.product.id===item.productId))) return true;
      conflict(item,citedAt.map(i=>i+1));
      adjusted=true;
      return false;
    }
    const at = offer?.index ?? citedAt[0];
    const decisions = orders.get(at);
    const wrongOrder = !recover && decisions?.some(o=>o.clause && o.product.id===item.productId &&
      key(o.room)===key(item.room) && o.quantity!==item.quantity);
    const canceled = wrongOrder || blocked.has(at) || moved.has(position(at,item.productId,item.room));
    if (!canceled && (!decisions || decisions.some(o => o.product.id===item.productId && key(o.room)===key(item.room)))) return true;
    const selected = products.find(p=>p.id===item.productId);
    if (selected && decisions?.length===1 && !canceled && key(item.room)===key(decisions[0].room) &&
        exactDisplay(selected,products,cited)?.id===decisions[0].product.id) {
      uncertain.add(decisions[0]);
      return true;
    }
    const order = decisions?.find(o => o.product.id===item.productId);
    // A lone named order outranks an unrelated location. Do not
    // transfer a count between two actual orders of the same product.
    if (order && key(order.room)!==key(item.room)) {
      for (const other of all) {
        if (other.product.id!==order.product.id || key(other.room)!==key(item.room)) continue;
        uncertain.add(order).add(other);
      }
    }
    conflict(item,citedAt.map(i=>i+1));
    adjusted = true;
    return false;
  });
  if (!recover) return {items:result,adjusted,clauseFor,unresolved,confirmation};
  for (const order of all.reverse()) {
    const {index:at,product,room,quantity,cites} = order;
    if (uncertain.has(order) || retired(order) || !eligible(product,at,room) ||
        result.some(i => i.productId===product.id && key(i.room)===key(room)) ||
        transcript.indexOf(transcript[at])!==transcript.lastIndexOf(transcript[at]) || result.length>=100) continue;
    // Respect open searches, including a deliberate partial-model lookup.
    // Fix an independently named sibling only on an otherwise identical order.
    // A pending part on one instruction does not suspend purchases on
    // the rest of the job. A fragment is still tied to its own sentence.
    const sources = (cites ?? [at]).map(i=>transcript[i]);
    const related = requests.filter(r=>r.evidence && sources.some(s=>s.includes(r.evidence!) || r.evidence!.includes(s)));
    if (!related.length && requests.some(r=>(!r.room || key(r.room)===key(room)) &&
        (r.productId===product.id || !!r.evidence && [product.name,product.model].some(query=>
          mentionsTitle({query,evidence:r.evidence}))))) continue;
    if (related.length) {
      const [search,another] = related;
      if (search.evidence!==transcript[at]) continue;
      if (!search || another || key(search.room)!==key(room) || search.quantity!==quantity ||
          !products.some(p=>key(p.name)===key(search.query)) || !/\d/.test(product.model) ||
          requests.some(r=>r!==search && key(r.room)===key(room) && key(r.query)===key(search.query))) continue;
      Object.assign(search,{name:product.name,query:product.name,productId:product.id,
        sku:product.sku,manufacturer:product.manufacturer,status:'needs_review'});
    }
    // Re-enter the same validation as every other suggested product, including
    // withdrawals, client supply, product re-read, pricing, assemblies and labor.
    result.push({productId:product.id,room,quantity,system:product.category.split(' > ')[0].trim()||'Equipment',
      basis:'requested',citations:(cites??[at]).map(n=>'['+(n+1)+']'),reason:''});
    adjusted = true;
  }
  return {items:result,adjusted,clauseFor,unresolved,confirmation};
}
