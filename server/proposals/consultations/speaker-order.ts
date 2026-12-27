import type { DraftLine } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';
import { verifiedLocation } from './room-evidence';
import { adjacentReply, adjacentTurns, immediateVeto, orderVeto, selfApproval } from './order-veto';
import type { Requirement } from './design';

// For an offer with the count after the model, require the buyer to
// repeat that count against the same speakers in the same place.
export function acceptedSpeakerCount(
  row: Requirement, model: string, quote: string, speech: string[], raw: string,
) {
  const offer = spokenMeasures(quote);
  const count = /\b([\w-]+),? (\d+) of (?:them|these|those)[.!]?$/.exec(offer);
  if (!count || count[1] !== model.toLowerCase() || Number(count[2]) !== row.quantity ||
      !/\b(?:use|recommend|suggest|go with|install|put in)\b.*\bspeakers?\b/.test(offer) || orderVeto(offer) ||
      /\b(?:my|our|your|their|in|for|into|at|other|brackets?|rings?|pairs?|packs?)\b/.test(offer)) return false;
  const start = speech.indexOf(quote);
  if (start < 0 || !row.cites.includes(start + 1)) return false;
  for (let i = start + 1; i <= start + 8 && i < speech.length; i++) {
    const s = speech[i];
    if (!adjacentTurns(raw,speech[i-1],s) || immediateVeto(s)) return false;
    if (/\binstead\b/i.test(s) || (/\bspeakers?\b/i.test(s) && orderVeto(s))) return false;
    const [action, ...rest] = spokenMeasures(s).replace(/^[\w '-]{1,32}: */, '').split(/ and /);
    const reply = /^(?:please |let's )?(?:go with|include|install|order|use|buy|add) (?:those|these) (\d+)(?: speakers?(?: (?:in|at|for) (?:the )?([\w -]+))?)?[.!]?$/.exec(action);
    if (!reply) continue;
    if (rest.some(part => !/^(?:the )?\d+ [a-z -]+[.!]?$/.test(part) || /\b(?:speakers?|more|extra|additional)\b/.test(part))) return false;
    const subject = spokenMeasures(speech[i-1]).replace(/^[\w '-]{1,32}: */, '').replace(/[.,!]/g,'');
    const location = spokenMeasures(row.room);
    const [before, after] = (' '+subject+' ').split(' '+location+' ');
    // For "include those four", the preceding sentence must request
    // speakers themselves, not describe inventory or ask for accessories.
    const place = /\b(?:at|in|for|into|inside)(?: the)?$/;
    const request = after ? after.trim() : before.replace(place,'').trim();
    const placed = reply[2] ? reply[2] === location :
      row.cites.includes(i) && after !== undefined && (/^(?: the)?$/.test(before) || place.test(before)) &&
      (!after || /^(?:is|where|for|inside|outside|needs?)\b/.test(after)) &&
      /\b(?:want|needs?|install|use|add|include|order|new) (?:the |these |those |new )?(?:in[- ]ceiling |ceiling )?speakers$/.test(request) &&
      !/\b(?:and|plus|other|another|different|also|additional|extra|more|brackets?|rings?|mounts?|wires?|cables?)\b/.test(subject);
    return placed && row.cites.includes(i+1) && !orderVeto(s) && !selfApproval(raw,quote,s,true) &&
      Number(reply[1]) === row.quantity && !immediateVeto(adjacentReply(raw,speech,s));
  }
  return false;
}

// Bind the count to the spoken speaker model. The words between them
// must describe that model or its mounting position, never another item.
export function matchesSpeakerOrder(
  line: string, product: Pick<DraftLine,'sku'|'manufacturer'|'name'>, count: number | null, room: string, soleOrder: boolean,
) {
  if (!count) return false;
  const text = spokenMeasures(line).replace(/^[\w '-]{1,32}: */, '');
  // A decision to keep a different component does not cancel the purchase.
  // A complete revised count is itself the new instruction. A later
  // change, an attached condition or an unconfirmed name still vetoes it.
  const order = text.replace(/^(?:please )?make (?:it|that) (?=\d+ )/, 'order ').replace(/^(?:keep|reuse|retain) (?:the|that|our|my|existing) (?:gear|amp|amplifier|keypads?|wires?|wiring|controller|equipment|receiver) (?:and|but) /, '');
  if (orderVeto(order)) return false;
  const verb = /\b(?:give (?:me|us)|install|add|include|put(?: in)?|use|buy|order|get|supply|provide|make) (?:those |the )?(\d+|both|an?) /.exec(order);
  if (!verb || (verb[1] === 'both' ? 2 : /^a/.test(verb[1]) ? 1 : Number(verb[1])) !== count) return false;
  const words = order.slice(verb.index + verb[0].length).split(/\s+/);
  const model = product.sku.toLowerCase();
  const index = words.findIndex(w => [model,model+'s'].includes(w.replace(/[.,!]$/, '')));
  if (index < 0) return false;
  const names = new Set((product.manufacturer+' '+product.name).toLowerCase().match(/[a-z]+/g));
  const descriptors = words.slice(0,index).join(' ').replace(/^(?:of the |in the ceiling\b *)/, '');
  if (descriptors.split(' ').some(w => w && !names.has(w) && !/^(?:the|new|upgraded|overhead|in-ceiling|ceiling|height)$/.test(w))) return false;

  // A location may precede the instruction or follow the product.
  // A subordinate description of that position does not rename the room.
  const tail = words.slice(index+1).join(' ');
  if (/^(?:[a-z-]+ +){0,3}(?:mounts?|brackets?|grilles?|wires?|cables?|kits?|adapters?|back[ -]?boxes|cutouts?|pairs?|packs?)\b/.test(tail)) return false;
  const place = /\b(?:in|at|for|into|on|to) (?:the )?([\w -]+?)(?= where\b|[.!]? *$)/.exec(tail)?.[1];
  const intro = /^(?:(?:in|for|at) (?:the )?([\w -]+?)(?:,| (?:i|we|let's|please|put|install|order|add|use)\b)|(?:the )?([\w -]+?) is where\b)/.exec(order);
  const before = intro?.[1] || intro?.[2];
  if (place && before && place !== before) return false;
  if (place || before) {
    return (place || before) === spokenMeasures(room) && verifiedLocation(room, line) &&
      !/\b(?:and|or|plus|except|instead|not)\b/.test(tail);
  }
  return soleOrder && !/\b(?:in|at|for|into|on|to)\b/.test(order);
}
