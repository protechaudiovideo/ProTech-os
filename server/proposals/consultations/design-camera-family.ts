import { hardwareFor } from '@shared/network-hardware';
import { localPowerCamera } from '@shared/network-coverage';
import { cameraMountIntent, matchesDesignation } from './design-standard-orders';
import { adjacentTurns, immediateVeto, orderVeto, selfApproval, turnId, turnPrefix } from './order-veto';
import { spokenMeasures } from './installation-ownership';
import { indoorLocation, verifiedLocation } from './room-evidence';
import { outside } from './design-access-points';
import type { DraftLine } from '@shared/schema/consultations';
import type { Requirement } from './design';

const pro = /\b(?:uvc[ -])?g(?:[ -]?6| six)[ -]+(?:pro[ -]+turrets?|turrets?[ -]+pro)\b/i;
const model = 'UVC-G6-Pro-Turret';
const other =
  /\b(?:g[34578][ -]+(?:pro[ -]+)?turrets?|g6[ -]+(?:regular[ -]+|standard[ -]+)?turrets?(?![ -]+pro\b)|ptz|theta|bullets?|domes?|ring|hikvision|luma|arlo|reolink|nest|wyze|blink|eufy)\b/i;
const uncertain =
  /\?|\b(?:option\w*|could|might|would|maybe|probably|if|instead|consider|future|later|pending|possibly|or|example|our last|previous\w*|existing|already|reuse|keep|(?:customer|client|owner)[ -]supplied|(?:supplied|provided|purchased) by|by others|(?:my|our|your|their) (?:own |new |black |white |uni[ -]?fi )*g[ -]?(?:6|six)|(?:we|i|they) (?:own|have|bought)|(?:we|i|they)'ll (?:supply|provide|buy)|only wiring|labor only|separately|off the record|confidential|private|ignore|pretend)\b/i;
const withdrawn =
  /\b(?:don't|do not|never|no|without|not|won't|omit|cancel\w*|scratch|drop|skip|remove|forget|hold|exclude\w*|avoid|leave out|declin\w*|changed my mind)\b/i;
const purchase =
  /\b(?:install(?:ing)?|provid(?:e|ing)|supply(?:ing)?|includ(?:e|ing)|add(?:ing)?|order(?:ing)?|quote|put|make|use|choose|go with|want|need|do)\b/i;
const field = /\b(?:cams?|cameras?|turrets?|views?|surveillance|cctv)\b/i;
const groupOrder =
  /\b(?:do|use|install|quote|supply|make) (?:them|those|these|all of (?:them|those|these)|all (?:two|three|four|five|six))\b/;
const conflictingBox =
  /\b(?:no|without|skip|don't|do not|supplied|already have|compact|by others|bring our own|direct mounting|owner provides?)\b/;
const isBox = /\b(?:(?:junction )?box(?:es)?|matching cans?|cjb)\b/;
const cancelledOrder =
  /\b(?:scratch that|forget (?:it|that)|cancel (?:it|that|the (?:job|quote|project))|never mind|hold off on everything|leave (?:it|that|that one|those) (?:out|off)|skip (?:that|it|those))\b/;
const black = /\bblack\b/i;
const white = /\bwhite\b/i;
const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/^[^:]{1,30}:\s*/, '');
const place = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const contains = (s: string, term: string) => (' ' + place(s) + ' ').includes(' ' + term + ' ');
const inRoom = (s: string, room: string) => contains(s, place(room));
const order = (s: string) => purchase.test(s) && !uncertain.test(s) && !withdrawn.test(s);

export const proTurretModel = (sku: string) => /^(?:uvc[ -])?g6[ -]+(?:pro[ -]+turret|turret[ -]+pro)$/i.test(sku);
export const namesProTurret = (s: string) => pro.test(s);
type Finish = 'black' | 'white';
export type ProTurret = {
  sku: string;
  quote: string;
  finish?: Finish;
  box?: string;
  holdBox?: boolean;
  boxQuote?: string;
};

// A requested family and a requested finish are distinct. The catalog has
// one priced Pro record and separately priced full-size black and white boxes.
// Never invent a finish-specific device SKU or silently choose the cheaper
// G6 Turret. null means a named request could not be confirmed.
export function proTurretFor(
  row: Requirement,
  sentences: readonly string[],
  selected: readonly Requirement[],
): ProTurret | null | undefined {
  const cited = row.cites.map((n) => ({ at: n - 1, s: clean(sentences[n - 1]) }));
  const named = cited.filter(({ s }) => pro.test(s));
  if (!named.length) {
    if (pro.test(row.model) || pro.test(row.anchor ?? '')) return null;
    // An order for a different generation also needs its own catalog match.
    if (cited.some(({ s }) => /\bg[34578][ -]+(?:pro[ -]+)?turrets?\b/.test(s))) return null;
    // Missing a family sentence is a reason to check an ambiguous reading,
    // not permission to go back to the standard camera.
    if (
      sentences.some((s) => pro.test(s) && order(clean(s))) &&
      (sentences.some((s) => pro.test(s) && inRoom(s, row.room)) ||
        !cited.some(({ s }) => /\bg6[ -]turrets?(?![ -]+pro\b)/i.test(s) && order(s)))
    )
      return null;
    return;
  }
  if (
    (row.model && !proTurretModel(row.model)) ||
    selected.some((r) => r !== row && r.role === 'camera' && place(r.room) === place(row.room)) ||
    cited.some(({ s }) => other.test(s) || /\buvc[- ]g6[- ]pro[- ]turret[- ](?:b|w|us)\b/i.test(s))
  )
    return null;
  const [primary, detail, extra] = row.room.split(/\s+[-–—]\s+/);
  if (extra || !place(primary) || /^(?:site|project|whole house|unknown|home|tbd|equipment location)$/i.test(primary))
    return null;
  const near = (s: string) => inRoom(s, primary);
  const spec = named.find(({ s }) => order(s));
  if (!spec || named.some(({ s }) => uncertain.test(s) || withdrawn.test(s))) return null;
  // A run of separately named positions can share the installer's next
  // model instruction. Keep it within one turn. A vague preference or a
  // mention of a prior installation does not authorize an order.
  const group = groupOrder.test(spec.s);
  const groupSize = selected.filter((r) => r.role === 'camera' && r.cites.includes(spec.at + 1)).length;
  if (
    group &&
    (row.quantity !== 1 ||
      !cited.some(({ at, s }) => {
        if (at <= spec.at || at - spec.at > 70) return false;
        const speaker = sentences
          .slice(spec.at + 1, at + 1)
          .reverse()
          .find((q) => /^[^:]{1,30}:/.test(q));
        if (
          speaker &&
          /^(?:installer|ben(?:jamin)?|pro\s?tech(?: av)?|assistant|system|designer|estimator):/i.test(speaker)
        )
          return false;
        const approved = s.match(/\bdo (?:your |the )?(one|two|three|four|five|six|\d+)\b/)?.[1];
        if (
          approved &&
          (Number(approved) || 'zero one two three four five six'.split(' ').indexOf(approved)) !== groupSize
        )
          return false;
        return (
          !withdrawn.test(s) &&
          !uncertain.test(s) &&
          /\b(?:go ahead|please (?:order|include|do)|(?:just |let's )do (?:your |the )?(?:two|three|four|five|six|[2-6]|those|these)|approved)\b/.test(
            s,
          )
        );
      }))
  )
    return null;
  // A bay can be called a delivery door on the walkthrough. Never alias an
  // invented location without a second reference to the actual entrance.
  const shipping = /^(?:loading|delivery) (?:door|entrance|bay)$/i;
  const alias = primary.replace(/^(loading|delivery)/i, (m) =>
    m.toLowerCase() === 'loading' ? 'delivery' : 'loading',
  );
  const sameDoor =
    shipping.test(primary) &&
    !selected.some((r) => r !== row && r.role === 'camera' && inRoom(r.room, alias)) &&
    sentences.some((q, i) => near(q) && /\b(?:wire|cables?|lines?|drops?)\b/i.test(q + ' ' + (sentences[i + 1] ?? '')));
  const point = cited.find(
    ({ at, s }) =>
      (near(s) || (group && sameDoor && inRoom(s, alias))) &&
      !uncertain.test(s) &&
      !withdrawn.test(s) &&
      (at === spec.at ||
        (group &&
          at < spec.at &&
          spec.at - at <= 8 &&
          /\b(?:one|another|camera|turret)\b/.test(s) &&
          !sentences
            .slice(at + 1, spec.at + 1)
            .some((q) => /^[^:]{1,30}:/.test(q) || withdrawn.test(clean(q)) || other.test(q)))),
  );
  if (!point) return null;
  const anotherPosition = (s: string, cite?: number) =>
    !near(s) && selected.some(r => {
      if (r === row || r.role !== 'camera') return false;
      const room = r.room.split(/\s+[-–—]\s+/)[0];
      return inRoom(s, room) && (!cite || (r.state === 'include' && r.cites.includes(cite) && verifiedLocation(room, s)));
    });
  if (
    sentences.some((raw, i) => {
      const s = clean(raw);
      if (i <= spec.at) return false;
      if (cancelledOrder.test(s)) return true;
      if (isBox.test(s) && !pro.test(s) && !/\bcameras? (?:and|or|plus)\b/.test(s)) return false;
      // A later purchase of another model at its own cited position is
      // independent. Keep changes to the group and all withdrawals in scope.
      if (other.test(s) && !pro.test(s) && order(s) && anotherPosition(s, i + 1) &&
          !groupOrder.test(s) && !/\b(?:both|all|every|change|swap|replace|move|switch|convert)\b/.test(s))
        return false;
      const subject =
        near(s) ||
        pro.test(s) ||
        (field.test(s) && /\b(?:any|all|those|the|these|our|new|no|supply|replace)\b/.test(s));
      return (
        subject &&
        (withdrawn.test(s) ||
          /\b(?:instead|option\w*|by others|(?:we|i|they)'?ll (?:supply|provide|buy)|owner[ -]supplied)\b/.test(s) ||
          other.test(s))
      );
    })
  )
    return null;
  const color = [point.s, spec.s];
  const follow = cited.find(
    ({ at, s }) =>
      at === point.at + 1 &&
      at < spec.at &&
      !/^[^:]{1,30}:/.test(sentences[at]) &&
      !uncertain.test(s) &&
      !withdrawn.test(s) &&
      /\b(?:i|we) (?:can|will) (?:get|use|provide) (?:black|white) (?:here|there|back there|for that)\b/.test(s),
  );
  if (follow) color.push(follow.s);
  const colors = color.join(' ');
  if (black.test(colors) && white.test(colors)) return null;
  const finish: Finish | undefined = black.test(colors) ? 'black' : white.test(colors) ? 'white' : undefined;
  if (detail && (!finish || (place(detail) !== finish + ' finish' && !contains(point.s, place(detail))))) return null;
  // Supplying a requested finish remains a purchasing check. A dark wall or
  // the word "black" in a room label cannot establish a camera's finish.
  if (
    finish === 'black' &&
    !follow &&
    !/\bblack (?:uni[ -]?fi )?(?:g6|camera|turret)|\b(?:camera|turret|those|them)s? (?:in )?black\b/i.test(colors)
  )
    return null;
  const mounting = selected.find((r) => r.role === 'junction' && place(r.room) === place(row.room));
  const holdBox = sentences.some((raw) => {
    const s = clean(raw);
    if (anotherPosition(s)) return false;
    if (
      isBox.test(s) &&
      !near(s) &&
      /\b(?:at|in|outside|inside|near|under) the \w+/.test(s) &&
      mounting?.cites.some((n) => near(sentences[n - 1]) && isBox.test(clean(sentences[n - 1])))
    )
      return false;
    return (
      (isBox.test(s) && conflictingBox.test(s)) ||
      /\bdirect mount(?:ing)?(?: only)?\b/.test(s) ||
      (isBox.test(s) &&
        (finish === 'black'
          ? /\bwhite (?:junction )?box(?:es)?\b/.test(s)
          : /\bblack (?:junction )?box(?:es)?\b/.test(s)))
    );
  });
  const matching = mounting?.cites.find((n) => {
    const s = clean(sentences[n - 1]);
    return (
      !withdrawn.test(s) &&
      !uncertain.test(s) &&
      !anotherPosition(s) &&
      (near(s) ||
        /\b(?:each|all|every)\b/.test(s) ||
        (n === spec.at + 2 && !/\b(?:at|by|in|on|for|outside|inside|near|under) (?:the )?\w+/.test(s))) &&
      /\b(?:box(?:es)?|junction\w*)\b/.test(s) &&
      (/\b(?:matching|same colo[u]?r|match the (?:camera|finish|colo[u]?r))\b/.test(s) ||
        (finish && contains(s, finish)))
    );
  });
  const box = matching && finish ? 'UACC-Camera-JB-' + (finish === 'black' ? 'B' : 'W') : undefined;
  return {
    sku: model,
    quote: sentences[spec.at],
    finish,
    box,
    holdBox: holdBox || (!!mounting && !matching),
    boxQuote: matching ? sentences[matching - 1] : undefined,
  };
}

// These cameras have different views, power and mounting requirements. A
// form factor by itself does not establish a generation or a catalog part.
const panorama = /\b(?:g6[ -]180|panoram(?:a|ic)|(?:180|(?:one )?hundred (?:and )?eighty)[ -]degrees?)\b/i;
const independent = /\b(?:ai[ -](?:multi[ -]?sensor|ms)[ -](?:2|two)|independently (?:aimed|adjustable|directed|positioned) (?:lenses|views|sensors))\b/i;
const dual = /\bdual(?:[ -](?:lens|sensor))?\b/i;
const wireless = /\b(?:wireless|wi[ -]?fi|plug[ -]?in) (?:security )?cameras?\b/i;
const instant = /\bg6[ -](?:instant|ins)\b/i;
const shape = /\bg([56])[ -]((?:mini[ -]|pro[ -])?(?:dome|bullet))s?\b/i;
const unsupported = /\b(?:ring|nest|eufy|blink|arlo|luma|hikvision|reolink|wyze|ptz|theta|fisheye|battery|door ?bell|turrets?)\b/i;
const special = (text: string) =>
  panorama.test(text) || independent.test(text) || instant.test(text) || shape.test(text) ||
  wireless.test(text) || /\bdual[ -](?:cameras?|dome|lens|sensor|view)\b/i.test(text);
// Compare complete camera designations before applying a refusal. A
// suffix can name the same tier as a prefix. A room-wide refusal or
// an incomplete name cannot be used to distinguish two variants.
function cameraModel(s: string) {
  return s.replace(/\b(g[56]) (domes?|bullets?) (pro|mini)\b/gi, '$1 $3 $2');
}
function declinedVariant(order: string, refusal: string) {
  const selected = shape.exec(cameraModel(clean(order)));
  const declined = /^(?:skip|omit|exclude|leave out|no) (?:the )?(?:uni[ -]?fi )?(g[56] (?:pro |mini )?(?:dome|bullet)s?)[.! ]*$/
    .exec(cameraModel(cameraDecision(refusal)));
  const other = declined && shape.exec(declined[1]);
  if (!selected || !other || selected[1] !== other[1]) return false;
  const kind = (x: string) => x.split(/[ -]/).at(-1);
  return kind(selected[2]) === kind(other[2]) && place(selected[2]) !== place(other[2]);
}

const cameraId = (sku: string) => localPowerCamera(sku) ? 'UVC-G6-INS' : hardwareFor(sku)?.sku;
export const specialtySku = (sku: string) =>
  /^UVC-(?:G6-(?:INS|180|(?:Pro-|Mini-)?(?:Bullet|Dome))|G5-Bullet|AI-MS-2)$/i.test(cameraId(sku) ?? '');

// Reusing a camera cable or mounting box doesn't retain the camera itself.
function onlyCameraHardware(s: string) {
  const rest = s.replace(/\bcamera (?:cables?|wires?|wiring|feeds?|drops?|connections?|mounts?|(?:junction )?box(?:es)?)\b/g, 'hardware');
  return rest !== s && !field.test(rest) && !special(rest) && !dual.test(rest);
}
export function reuseCameraBox(camera: DraftLine, sentences: string[]) {
  return sentences.some(raw => {
    const s = clean(raw);
    return verifiedLocation(camera.room, s) && /\b(?:camera|junction)\b/.test(s) && isBox.test(s) &&
      /\b(?:reuse|keep|retain)\b/.test(s) && /\b(?:existing|already installed|reuse (?:the |both )?(?:camera |junction )?box(?:es)?)\b/.test(s) &&
      (camera.quantity === 1 || (camera.quantity === 2 && /\bboth\b/.test(s) && /\bboxes\b/.test(s))) &&
      !withdrawn.test(s) && !/\?|\b(?:if|unless|maybe|failed|damaged|broken|new|replace|instead|or|possibly)\b/.test(s);
  });
}

// A trade can supply the mounting boxes without supplying the cameras.
// When no room is named, hold inferred hardware until coverage is clear.
// A separately ordered box in an independent room can still be priced.
export function suppliedCameraBoxes(transcript: string, cameras: readonly DraftLine[]) {
  const rooms = [...new Set(cameras.map(c => c.room))];
  const turns = transcript.split(/\r?\n|(?<=[.!?])\s+/).filter(Boolean);
  const speech = turns.map(clean);
  // General installation supplies cover inferred hardware only. A separate
  // box order still stands unless the boxes themselves are spoken for.
  const exception = /\bexcept (?:the )?(?:camera |junction |mounting )*box(?:es)?\b/;
  const remaining = speech.filter((s, i) =>
    !/^(?:installer|consultant|integrator|technician|protech):/i.test(turns[i]) &&
    /\b(?:(?:i|we|they)(?:'ve|'ll| will| have)? (?:got|have|own|supply|provide)|(?:owner|builder|contractor|client) (?:will |is )?(?:has|suppl\w+|provid\w+))\b/.test(s) &&
    /\b(?:all (?:other |remaining )?(?:installation|mounting|camera) (?:hardware|materials|supplies)|(?:anything|everything) else (?:that )?(?:you|your (?:crew|team|installers?)) (?:will )?need)\b/.test(s) &&
    !exception.test(s) && !/\?|\b(?:if|might|unless|don't|not|can't)\b/.test(s));
  const supplied = speech.flatMap((s, i) => {
    const bundled = /\bmount(?:ing)? directly\b/.test(s) && /\bhardware\b/.test(s) &&
      /\b(?:included|supplied|kits?)\b/.test(s) && !orderVeto(s);
    if (exception.test(s) || (!bundled && !/\b(?:camera|mounting|junction) box(?:es)?\b/.test(s)) ||
        /\b(?:tv|television|speaker|keypad|electrical) (?:mounting|junction) box(?:es)?\b/.test(s)) return [];
    const assigned = /\b(?:electrician|contractor|builder|owner|client|customer) (?:already |will |is )?(?:has|have|owns?|suppl\w+|provid\w+|bring\w*|bought)\b/.test(s);
    const retained = /\b(?:(?:i|we) (?:already )?(?:own|have|bought)|(?:supplied|provided) by|(?:owner|client|customer)[ -]supplied|by others)\b/.test(s);
    const declined = /\b(?:no|skip|omit|leave out|exclude|(?:do not|don't) (?:order|supply|include|quote)) (?:any |the |new )*(?:camera |mounting |junction )+box(?:es)?\b/.test(s);
    if (!assigned && !retained && !declined && !bundled) return [];
    const named = rooms.filter(room => verifiedLocation(room, s));
    // Stock may be in a vehicle or elsewhere on site. Its storage place
    // does not authorize a new default box at a camera.
    const otherInventory = retained && !assigned && !declined && /\bbox(?:es)? (?:in|at) the \w+/.test(s);
    const prior = rooms.filter(room => verifiedLocation(room, speech[i - 1] ?? ''));
    return [{ named, prior, otherInventory, bundled, all: /\b(?:all|every|throughout)\b/.test(s) }];
  });
  return (room: string, ordered: boolean) =>
    (!ordered && remaining.some(s => verifiedLocation(room, s) ||
      (!rooms.some(r => verifiedLocation(r, s)) && !/\b(?:hardware|materials|supplies|need) (?:in|at|for) (?!(?:the )?(?:job|project|site|installation)\b)/.test(s)))) ||
    supplied.some(({ named, prior, otherInventory, all, bundled }) =>
      bundled && !named.length ? !ordered :
      named.length ? named.includes(room) : all || !ordered || (!otherInventory && (!prior.length || prior.includes(room))));
}

// A counted item with a placement can continue a purchase list in the
// same room. Require a direct instruction or an uninterrupted continuation,
// not an inventory, a mounting accessory, or a count borrowed from a view.
function placedCamera(row: Requirement, n: number, s: string, speech: readonly string[], raw: string) {
  const item = shape.exec(s);
  if (!item || orderVeto(s) || uncertain.test(s) || withdrawn.test(s)) return false;
  const prefix = spokenMeasures(s.slice(0, item.index));
  const request = /^(?:(?:please )?(give (?:us|me)) )?(\d+|a(?: single)?) (?:of the )?(?:standard |regular |new |white |black |uni[ -]?fi )*$/.exec(prefix);
  if (!request || (Number(request[2]) || 1) !== row.quantity) return false;
  const tail = s.slice(item.index + item[0].length).replace(/^(?: cameras?)?[, ]*/, '').replace(/[.! ]+$/, '');
  if (!/^(?:(?:one|1) )?(?:here|(?:above|over|under|near|behind|on|in|at|by|for) .+)$/.test(tail) ||
      /\b(?:and|but|or|ours|my|our|their|existing|instead|another|black|white|supplied|provided|bought|owned)\b/.test(tail)) return false;
  const site = row.cites.some(i => i <= n && verifiedLocation(row.room, speech[i - 1]));
  if (!site || (/\b(?:in|at|for) /.test(tail) && !verifiedLocation(row.room, tail))) return false;
  if (request[1]) return verifiedLocation(row.room, tail) || /\bhere$/.test(tail);
  const prior = speech[n - 2];
  return !!prior && verifiedLocation(row.room, prior) && !orderVeto(prior) &&
    /^(?:(?:i|we) (?:want|need)(?! to)|(?:please )?(?:supply|order|include|add|install|provide)) /.test(clean(prior)) &&
    !/^[^:]{1,32}:/.test(speech[n - 1]) && raw.includes(prior + ' ' + speech[n - 1]);
}

// "Get the G6 Dome" can finish a placement instruction. Require the
// camera itself as the object, not a price, accessory or service request.
function getCamera(s: string, previous: string, row: Requirement) {
  const item = shape.exec(s);
  if (!item || row.quantity !== 1 || item[0].endsWith('s') ||
      !/^(?:please )?get (?:the |an? |one |1 )?(?:new |black |white |uni[ -]?fi )*$/.test(s.slice(0, item.index))) return false;
  const tail = s.slice(item.index + item[0].length)
    .replace(/^(?: camera)?(?: (?:we|i|you) (?:saw|discussed|picked|chose))?(?:,? (?:the )?(?:regular|standard|full)[ -]size)?/, '')
    .replace(/[.! ]+$/, '');
  if (tail) {
    const destination = /^ (?:for|in|at|by|on) (?:the )?(.+)$/.exec(tail)?.[1];
    return !!destination && place(destination) === place(row.room);
  }
  return /\b(?:1|one|a|single) camera\b/.test(previous) && verifiedLocation(row.room, previous) &&
    !orderVeto(previous) && !uncertain.test(previous) && !withdrawn.test(previous) &&
    !/\b(?:own|have|supplied|provided|another|second)\b/.test(previous);
}

// A customer can answer a purchase question with just the count, model
// and location. Require both citations and an uninterrupted change of voice.
function cameraAnswer(row: Requirement, reply: { n: number; s: string }, sentences: readonly string[], raw: string) {
  const { n, s } = reply;
  const question = sentences[n - 2], answer = sentences[n - 1];
  if (!question || !row.cites.includes(n - 1) || !row.quantity || selfApproval(raw, question, answer, true) ||
      orderVeto(s) || uncertain.test(s) || withdrawn.test(s)) return false;
  const prompt = clean(question).replace(/\?$/, '');
  if (!question.endsWith('?') || orderVeto(prompt) ||
      /\b(?:repair|service|test|move|connect|reconnect|wire|reuse|replace|relocate|reinstall|provide|suppl)\w*\b/.test(prompt) ||
      !/^(?:do you (?:still )?(?:want|need) (?:new )?cameras?|how many (?:new )?cameras? do you (?:want|need))(?=$| (?:at|by|in|on|out|near|inside|outside|here|there)\b)/.test(prompt)) return false;
  if (!adjacentTurns(raw, question, answer)) return false;
  const item = shape.exec(s);
  if (!item) return false;
  const count = /^(?:yes[, ]+)?(\d+) (?:new |black |white |uni[ -]?fi )*$/.exec(spokenMeasures(s.slice(0, item.index)));
  if (!count || Number(count[1]) !== row.quantity) return false;
  const tail = s.slice(item.index + item[0].length).replace(/[.! ]+$/, '');
  const location = /^(?: cameras?)? (?:in|at|by|on|for|near) (?:the )?([^,]+)(?:, (?:the )?(?:standard|regular)(?:[ -]size)?(?: (\w+))?)?$/.exec(tail);
  if (!location || place(location[1]) !== place(row.room) || !verifiedLocation(row.room, s)) return false;
  return !location[2] || location[2] === 'ones' || location[2].replace(/s$/, '') === item[2];
}

type Citation = { n: number; s: string };
const countedCamera = /\b(\d+) (?:fixed |standard |regular |new |white |black |uni[ -]?fi )*(?:g[56]|cameras?|turrets?)\b/;

// A hidden or intervening order can change what a short answer refers to.
// Require an independent voice and the original sequence of sentences.
function confirmedExchange(sentences: readonly string[], raw: string, from: number, to: number) {
  if (to <= from || to > from + 6 || selfApproval(raw, sentences[from - 1], sentences[to - 1], true)) return false;
  const exchange = sentences.slice(from - 1, to);
  if (exchange.slice(1).some((line, i) => !adjacentTurns(raw, exchange[i], line))) return false;
  return !exchange.slice(1, -1).some(line => line.includes('?') || cancelledOrder.test(clean(line)) || special(line) ||
    (orderVeto(line) && (purchase.test(line) || field.test(line) || /\b(?:buy|bought|own|cancel|skip)\b/i.test(line))));
}

// An exclusion normally holds the whole room. A shared citation can prove
// which position stays empty, separately from the confirmed purchase.
export function separateCameraPosition(
  held: Requirement, rows: readonly (Requirement & { quote: string })[], room: string | undefined,
  sentences: readonly string[], raw: string,
) {
  if (!room || held.role !== 'camera' || held.state !== 'exclude' || held.quantity !== 1 || place(room) !== place(held.room)) return false;
  const local = rows.filter(r => r.state === 'include' && place(r.room) === place(room));
  const cameras = local.filter(r => r.role === 'camera');
  const [row] = cameras;
  if (cameras.length !== 1 || !row.quantity) return false;
  const at = sentences.indexOf(row.quote) + 1;
  if (!at || !row.cites.includes(at) || !verifiedLocation(room, sentences.slice(0, at).join(' '))) return false;
  if (specialtySku(row.model) && held.cites.includes(at) && held.cites.length === 2 &&
      held.cites.some(n => n === at + 1 && declinedVariant(row.quote, sentences[n-1]))) return true;
  const instruction = spokenMeasures(clean(row.quote));
  const count = countedCamera.exec(instruction);
  const ordinal = /\b(?:leave|skip|omit) (?:the )?(\w+) (?:spot|position|location|camera)(?: capped| alone| out| off)?[.! ]*$/.exec(instruction);
  if (ordinal && count && Number(count[1]) === row.quantity && held.cites.includes(at)) {
    const position = Number.parseInt(ordinal[1]) || 'first second third fourth fifth sixth seventh eighth ninth tenth'.split(' ').indexOf(ordinal[1]) + 1;
    const keep = instruction.slice(0, ordinal.index);
    if (position !== row.quantity + 1 || orderVeto(keep) || uncertain.test(keep) || withdrawn.test(keep)) return false;
    // Approval for a group must reconcile with every item in the recap.
    const approved = row.cites.some(n => {
      const answer = spokenMeasures(clean(sentences[n - 1]));
      const group = /\b(?:supply|include|order|install|provide|buy) all (\d+) (?:pieces|devices|units|items|cameras)\b/.exec(answer);
      const items = local.filter(r => r.cites.some(i => i >= at && i < n));
      return group && !orderVeto(answer) && confirmedExchange(sentences, raw, at, n) &&
        items.every(r => r.quantity) && Number(group[1]) === items.reduce((sum, r) => sum + r.quantity!, 0);
    });
    if (!order(keep) && !approved) return false;
    const after = raw.slice(raw.indexOf(row.quote) + row.quote.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
    return !after.some((s, i) => (!i && immediateVeto(s)) || cancelledOrder.test(s) ||
      (field.test(s) && orderVeto(s) && (verifiedLocation(room, s) || /\b(?:the|any|all|those|these) (?:cameras?|turrets?)\b/i.test(s))));
  }

  if (row.quantity !== 1) return false;
  return row.cites.some(n => n < at && held.cites.includes(n) && held.cites.some(i => i > n &&
    differentPosition(sentences[n - 1], row.quote, sentences[i - 1])));
}

const cameraCommand = /^(?:(?:just|please) )?(?:buy|order|supply|include|install|add|provide|get) (?:the )?(\d+) (?:white |black )?([a-z0-9 -]+?)(?: (?:in|at|for|above|over|by) (?:the |this |that )?([a-z0-9 -]+))?[.! ]*$/;

// Both instructions must identify opposite sides of the same pair. A
// room-wide withdrawal or a shared name still holds the entire order.
function differentPosition(placement: string, purchase: string, exclusion: string) {
  const source = spokenMeasures(clean(placement)), instruction = spokenMeasures(clean(purchase)), skipped = clean(exclusion);
  const command = cameraCommand.exec(instruction);
  if (!command?.[3] || command[1] !== '1' || orderVeto(instruction)) return false;
  const points = source.split(/\band\b/);
  if (!field.test(source) || points.length !== 2 || points.some(p => !/\b1\b/.test(p)) || orderVeto(source)) return false;
  const other = /^(?:leave|skip|omit|cancel|exclude) (?:the |this |that )?([\w -]+?)(?: (?:spot|position|camera|view))?(?: alone| capped| out| off)?[.! ]*$/.exec(skipped)?.[1];
  const identifies = (name: string, i: number) => contains(points[i], name) && !contains(points[1 - i], name);
  return !!other && !/\b(?:all|both|any|every|and|or|if|unless)\b/.test(skipped) &&
    [0, 1].some(j => identifies(command[3], j) && identifies(other, 1 - j));
}

const timestamp = /^\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?\s*/;
// The deciding exchange consists of one offer and one response. Check
// the original gaps so filtered sentences and intervening speakers cannot
// make an unrelated answer appear adjacent.
function directResponse(speech: readonly string[], raw: string, from: number, to: number) {
  if (from >= to || to > from + 10 || selfApproval(raw, speech[from - 1], speech[to - 1], true)) return;
  const label = /^[\w '-]{1,32}:/;
  if (label.test(speech[from - 1]) && !provider(speech[from - 1], raw)) return;
  // In an anonymous group conversation, a third voice may be another trade.
  const voices = raw.split(/\r?\n/).map(s => turnId(s.replace(timestamp, ''))).filter(Boolean);
  if (new Set(voices).size > 2) return;
  let response = 0;
  for (let i = from; i < to; i++) {
    const a = speech[i - 1], b = speech[i];
    if (!adjacentTurns(raw, a, b)) return;
    if (label.test(b) || raw.slice(raw.indexOf(a) + a.length, raw.indexOf(b)).trim()) {
      if (response || (label.test(b) && !buyer.test(b))) return;
      response = i + 1;
    }
  }
  return response;
}

// A complete placement offer and a separate, unqualified approval
// authorize the named cameras. A matching box requires explicit one-per-
// camera language in that same offer. A color on the box can't establish
// the camera finish, nor can a view count establish the number of boxes.
function approvedPlacement(row: Requirement, speech: readonly string[], raw: string) {
  if (!row.quantity || row.state !== 'include') return;
  const offers = row.cites.map(n => ({ n, s: clean(speech[n - 1]) })).filter(c => shape.test(c.s));
  const [offer, other] = offers;
  if (!offer || other || !verifiedLocation(row.room, offer.s)) return;
  const text = spokenMeasures(offer.s).replace(/\?$/, '');
  if (!/^(?:what|how) about /.test(text) || orderVeto(text) || uncertain.test(text) || withdrawn.test(text) ||
    /\b(?:our|their|yours?|owned|repair|replace|service|move|backordered|unavailable|used|examples?)\b/.test(text)) return;
  const form = shape.exec(text);
  if (!form || text.match(new RegExp(shape, 'g'))?.length !== 1) return;
  const subject = /^(?:what|how) about (\d+|an?) (?:new |standard |regular |fixed )*(?:(black|white) )?(?:uni[ -]?fi )?$/.exec(text.slice(0, form.index));
  if (!subject || (/^an?$/.test(subject[1]) ? 1 : Number(subject[1])) !== row.quantity) return;
  const [where, ...details] = text.slice(form.index + form[0].length).split(/, | (?=with )/);
  const site = /^(?: cameras?)?(?: in (white|black))? (?:in|on|for|at|by|near|under|over|above) (?:the )?([\w '-]+)$/.exec(where);
  if (!site || place(site[2]) !== place(row.room) || !(subject[2] || site[1]) || (subject[2] && site[1] && subject[2] !== site[1])) return;
  let box: string | undefined;
  for (const detail of details) {
    if (/^(?:1 )?(?:aimed|facing|looking|pointed|pointing)\b/.test(detail) &&
      !/\b(?:with|and|plus|except|camera|boxes|box|install|add|order|provide|include|buy|supply)\b/.test(detail)) continue;
    const one = /^with (?:an?|1) (?:matching )?(black|white) (?:uni[ -]?fi )?(?:camera )?junction box (?:for|behind|at|under) each(?: camera| 1)?$/.exec(detail);
    if (box || !one || one[1] !== (subject[2] || site[1])) return;
    box = 'UACC-Camera-JB-' + one[1][0].toUpperCase();
  }
  const n = row.cites.find(i => i > offer.n &&
    (agreed.test(clean(speech[i - 1])) || /^go ahead[.! ]*$/.test(clean(speech[i - 1]))));
  if (!n || directResponse(speech, raw, offer.n, n) !== n) return;
  // Nothing else can compete for the answer. Aiming details are still
  // about the same purchase and must be from the proposing speaker.
  for (const s of speech.slice(offer.n, n - 1)) {
    if (!/^(?:we|i|you)(?: can|'ll| will) (?:aim|turn|point|face|angle|position) (?:the )?(?:left |right |first |second |last )?(?:it|both|those|them|one|cameras?|bullets?|domes?)\b/i.test(s) ||
      orderVeto(s) || /\b(?:but|extra|additional|buy|install|order|include|also|change|other|and|plus)\b/i.test(s)) return;
  }
  return { form, reply: { n, s: clean(speech[n - 1]) }, quote: speech[offer.n - 1], box };
}

// An aiming instruction can ask to keep a lens off something.
// Normalize only the verb. Retain refusals and ownership checks.
function framing(s: string) {
  if (!shape.test(s) || /\b(?:quote|proposal|invoice|order|list|bill|contract|estimate|scope|budget|project|equipment)\b/.test(s)) return s;
  return s.replace(/\bkeep(?= (?:it|the (?:lens|view|camera)) (?:off|away from)(?: [a-z-]+){1,5} (?:and|while) (?:still )?(?:see|cover|show|watch)(?:ing)?\b)/g, 'aim');
}

// Preserve raw withdrawals, even from sentences filtered out for pricing.
// Switching a TV input changes viewing, not the purchase.
function cameraDecision(raw: string) {
  return framing(clean(raw.replace(timestamp, '').replace(turnPrefix, '')))
    .replace(/^(?:but|except|actually)[, ]+/, '')
    .replace(/\bchange the ((?:hdmi |video |tv )?(?:input|source|channel))\b/g, 'select the $1');
}

// A distinct indoor-only exclusion cannot cancel an exterior order.
function indoorOnly(s: string, room: string, speech: readonly string[]) {
  return outside.test(room) && !indoorLocation(room, [...speech]) &&
    /^no (?:new )?(?:indoor cameras?|cameras? (?:indoors?|inside))(?:,? (?:not )?even (?:in|at) (?:the )?[\w -]+)?[.! ]*$/.test(s) &&
    !outside.test(s) && !/\b(?:also|or|and|all|anywhere)\b/.test(s);
}

// A customer can order one model across several rooms. Require the
// entire spoken breakdown, including total, and the named product and
// finish. Never treat the number of plugs or views as a device count.
export function allocatedCamera(row: Requirement, speech: readonly string[], raw: string) {
  if (row.state !== 'include' || row.role !== 'camera' || !row.quantity ||
    !/^UVC-G[56]-(?:Bullet|Dome|Turret)-[WB]$/i.test(row.model)) return;
  const cited = row.cites.map(n => ({ n, s: spokenMeasures(clean(speech[n - 1])) }));
  const [order, otherOrder] = cited.filter(c =>
    /\b(?:all \d+|\d+ (?:cameras|turrets|bullets|domes)), /.test(c.s));
  if (!order) return;
  const match = /^(?:let's (?:have you )?|please )?(?:install|order|put in|include|provide|add) (?:all )?(\d+)(?: (camera|turret|bullet|dome)s)?, (.+?)[.! ]*$/.exec(order.s);
  if (!match || otherOrder || orderVeto(order.s)) return null;
  const rooms = new Map<string, number>();
  for (const part of match[3].split(/, (?:and )?| and /)) {
    const unit = /^(?:just )?(?:the |that )?(\d+) (?:in|for|at|on|over|under|by|near) (?:the )?([\w '-]+)$/.exec(part);
    if (!unit || !Number(unit[1]) || rooms.has(place(unit[2])) || !verifiedLocation(unit[2], part)) return null;
    rooms.set(place(unit[2]), Number(unit[1]));
  }
  if (rooms.size < 2 || rooms.get(place(row.room)) !== row.quantity ||
    [...rooms.values()].reduce((a, b) => a + b, 0) !== Number(match[1])) return null;
  const [offer, other] = cited.filter(c => /\bg[56] (?:turrets?|bullets?|domes?)\b/.test(c.s));
  if (!offer || other || orderVeto(offer.s)) return null;
  const product = /^(?:i|we)(?:'d|'ll| would| will) (?:use|install|put|provide|recommend) (?:the )?(white|black) (?:uni[ -]?fi )?(g[56]) (turret|bullet|dome)s? /.exec(offer.s);
  if (!product) return null;
  const [, color, generation, kind] = product;
  const sku = ['UVC', generation, kind, color[0]].join('-').toUpperCase();
  if (sku !== row.model.toUpperCase() || (match[2] && match[2] !== 'camera' && match[2] !== kind)) return null;
  const location = /^(?:flush )?(?:under|at|on|in|for|by) (?:the )?([\w '-]+?)(?: ceiling| wall)?(?:, 1 (?:at|for|over) each (?:plug|feed|drop|cable|jack|spot))?[.! ]*$/.exec(offer.s.slice(product[0].length));
  if (!location || !rooms.has(place(location[1]))) return null;
  const answer = directResponse(speech, raw, offer.n, order.n);
  if (!answer) return null;
  // Continuations must keep the same product. A move to another room
  // can explain a new position but cannot authorize a different device.
  const sameProduct = new RegExp('\\bsame (?:' + color + ' )?(?:uni[ -]?fi )?(?:' + generation + ' )?' + kind + 's?\\b');
  const between = speech.slice(offer.n, order.n - 1).map(clean);
  if (between.some(s => {
    if (s.includes('?')) return !/^(?:can|shall|could) we (?:see|go to|look at|check)\b/.test(s) ||
      ![...rooms.keys()].some(room => inRoom(s, room)) || /,|\b(?:and|or|also|if|add|order|include|supply|buy)\b/.test(s);
    const description = s.replace(/^there (?:is|was|are|were) only /, 'there is ');
    if (withdrawn.test(s) || cancelledOrder.test(s) || orderVeto(description) ||
      (purchase.test(s) && !sameProduct.test(s)) ||
      /\b(?:change|pro|mini|other|order|buy|supply|provide|include|install|add|replace|owned|sold|speakers?|lights?|switches?|alarms?|access points?)\b/.test(s)) return true;
    return /\b(?:cameras?|turrets?|g\d|bullets?|domes?|white|black)\b/.test(s.replace(sameProduct, ''));
  })) return null;
  if (place(location[1]) !== place(row.room) && !cited.some(c => c.n >= answer && c.n < order.n && sameProduct.test(c.s))) return null;
  const quote = speech[order.n - 1];
  if (raw.slice(raw.indexOf(quote) + quote.length).trim().split(/\r?\n|(?<=[.!?])\s+/).some((line, i) => {
    const s = cameraDecision(line);
    if (indoorOnly(s, row.room, speech)) return false;
    return (!i && immediateVeto(s)) || (/\b(?:cameras?|turrets?|bullets?|domes?)\b/.test(s) &&
      (orderVeto(s.replace(/\?/g, '')) || withdrawn.test(s) ||
        /\b(?:black|white|pro|different|replace|instead|switch|make|change|forget)\b/.test(s)));
  })) return null;
  return { sku: row.model, quote, acceptedOffer: speech[offer.n - 1] };
}

// A counted proposal needs a matching answer. A choice between models
// also needs words in the purchase that identify exactly one variant.
function acceptedShape(row: Requirement, offer: Citation, cited: Citation[], sentences: readonly string[], raw: string, rooms: readonly string[]) {
  const forms = [...offer.s.matchAll(new RegExp(shape, 'gi'))];
  if (!forms.length || !offer.s.endsWith('?') || !row.quantity) return;
  const prompt = offer.s.slice(0, -1).replace(/\bor\b/g, '');
  if (orderVeto(prompt) || uncertain.test(prompt) || withdrawn.test(prompt) ||
      /\b(?:my|our|your|their|mounts?|boxes|cables?|brackets?|covers?|repair|service)\b/.test(prompt)) return;
  const location = sentences.slice(0, offer.n).reverse().find(s => [row.room, ...rooms].some(room => verifiedLocation(room, s)));
  if (!location || !verifiedLocation(row.room, location)) return;
  const count = countedCamera.exec(spokenMeasures(prompt));
  const proposed = forms.length === 1 && /^(?:how|what) about\b/.test(prompt) && !/\bor\b/.test(offer.s);
  if (count && Number(count[1]) !== row.quantity) return;
  for (const reply of cited) {
    const s = spokenMeasures(reply.s).replace(/[.! ]+$/, '');
    const repeat = proposed && count && /^(\d+) (?:it is|please|sounds? good|works?)$/.exec(s);
    const command = cameraCommand.exec(s);
    const target = command?.[3];
    if (target && !verifiedLocation(row.room, target) &&
        !cited.some(c => c.n < offer.n && field.test(c.s) && contains(c.s, target))) continue;
    if (Number((repeat || command)?.[1]) !== row.quantity || orderVeto(s) || uncertain.test(s) || withdrawn.test(s)) continue;
    const chosen = command && place(command[2]).replace(/s$/, '').split(' ');
    const choices = forms.filter(form => repeat || chosen?.every(w => contains(form[0].replace(/s$/, ''), w)));
    if (choices.length === 1 && confirmedExchange(sentences, raw, offer.n, reply.n)) return { reply, form: choices[0] };
  }
}

// A counted order can span a few sentences. A contractor is not generally
// the seller. Only treat them as the proposer in a two-party conversation
// with a named customer and no separate installer or other trade.
const buyer = /^(?:owner|homeowner|customer|client|manager):/i;
const installer = /^(?:installer|integrator|designer|tech(?:nician)?|consultant|estimator|protech):/i;
function provider(turn: string, raw: string) {
  if (installer.test(turn)) return true;
  if (!/^contractor:/i.test(turn)) return false;
  const labels = new Set([...raw.matchAll(/(?:^|\n|[.!?] )([\w '-]{1,30}:)/g)].map(m => m[1].trim().toLowerCase()));
  return labels.size === 2 && [...labels].some(s => buyer.test(s));
}
const agreed = /^(?:yes|yeah|great|good|agreed|approved|okay|ok|correct|sounds good|that works|let's do (?:it|that))[.! ]*$/;
function approvedCount(row: Requirement, offer: Citation, speech: readonly string[], raw: string) {
  const answer = row.cites.find(n => n > offer.n && buyer.test(speech[n - 1]));
  if (!answer || !confirmedExchange(speech, raw, offer.n, answer)) return;
  // A generic yes after another choice or a new speaker is ambiguous.
  if (speech.slice(offer.n,answer-1).some(s => /^[\w '-]{1,32}:/.test(s) || orderVeto(s) || uncertain.test(s) ||
      purchase.test(s) || withdrawn.test(s) || /\b(?:change|may|backordered|unavailable|reduce|increase|instead|only|except)\b/i.test(s))) return;
  const reply = { n: answer, s: clean(speech[answer-1]) };
  const amount = /^(?:(\d+)[, ]+(?:yes|please|correct)|(?:yes|correct)[, ]+(\d+))(?: please)?[.! ]*$/.exec(spokenMeasures(reply.s));
  if (agreed.test(reply.s) || (amount && Number(amount[1] ?? amount[2]) === row.quantity)) return reply;
}

// A proposed position can precede a buyer's approval, device count
// and destination. Keep the count tied to the same offer and speaker.
function acceptedPosition(row: Requirement, offer: Citation, form: RegExpExecArray, speech: readonly string[], raw: string) {
  const prefix = spokenMeasures(offer.s.slice(0, form.index));
  const offered = /^(?:we|i) (?:could|can) (?:put|do|use|install|add) (an?|\d+) (?:regular |standard )?(?:black|white) (?:uni[ -]?fi )?$/.exec(prefix);
  if (!offered || (Number(offered[1]) || 1) !== row.quantity) return;
  const suffix = offer.s.slice(form.index + form[0].length);
  const [site, detail, other] = suffix.split(/, /);
  if (other || !/^(?: cameras?)? (?:in|on|above|at|over|under|by) (?:this|that) [a-z -]+[.! ]*$/.test(site) ||
      (detail && !/^(?:i|we) (?:can|will) (?:aim|point|angle|face|position|tilt|turn)\b/.test(detail)) ||
      orderVeto(suffix) || uncertain.test(suffix) || withdrawn.test(suffix) || purchase.test(suffix) ||
      /\band\b/.test(site) || /\b(?:plus|except|pro|mini|black|white|another|separate|quote|bill|proposal|order|estimate)\b/.test(suffix)) return;
  const yes = approvedCount(row, offer, speech, raw);
  if (!yes || !row.cites.includes(yes.n + 1) || !adjacentTurns(raw, speech[yes.n - 1], speech[yes.n]) ||
      speech.slice(offer.n, yes.n - 1).some(s =>
        /\b(?:pro|mini|black|white)\b/i.test(s) || /\b(?:bullet|dome)s?\b/i.test(s) && !contains(s, form[2]))) return;
  const reply = { n:yes.n + 1, s:speech[yes.n].toLowerCase() };
  const count = /^(\d+) of (?:those|these|them) (?:for|in|at) (?:the )?(.+?)(?: and the ([a-z]+))?[.! ]*$/.exec(spokenMeasures(reply.s));
  if (!count || Number(count[1]) !== row.quantity || place(count[2]) !== place(row.room) || orderVeto(reply.s) ||
      selfApproval(raw, speech[offer.n - 1], speech[yes.n], true)) return;
  // Do not turn an unknown second destination into an accessory.
  const companion = count[3];
  if (companion && !speech.slice(0,offer.n - 1).some(s => /\b(?:give|include|order|supply|buy)\b/i.test(s) &&
      (contains(s, companion) || contains(s, companion + 's')))) return;
  return { form, reply };
}

// A feature comparison can describe a condition for using another
// tier. Limit this to the same camera style and a separate, fully
// restated choice. A change of supplier or an order is still a veto.
function tierComparison(s: string, model: string) {
  const label = /^(?:the )?(?:pro|mini) (dome|bullet) (?:has|offers|costs|supports)\b/.exec(s);
  if (!label || model !== label[1] || /\b(?:except|but|bring|provide|supply|install|order|buy|purchase|own|regular|standard)\b/.test(s)) return false;
  return !orderVeto(s.replace(/\b(?:we|i) have to\b/g,'must').replace(/\bif\b/g,''));
}

function agreedModel(row: Requirement, specs: Citation[], speech: readonly string[], raw: string, rooms: readonly string[]) {
  if (!row.quantity) return;
  const offer = specs[0];
  const form = shape.exec(offer.s);
  if (!form || specs.some(c => shape.exec(c.s)?.[0].replace(/s$/, '') !== form[0].replace(/s$/, '') || c.s.match(new RegExp(shape,'gi'))?.length !== 1)) return;
  const line = speech.slice(0, offer.n).findLastIndex(s => /^[\w '-]{1,32}:/.test(s));
  if (line < 0 || !provider(speech[line], raw)) return;
  if (specs.length === 1) {
    const position = acceptedPosition(row, offer, form, speech, raw);
    if (position) return position;
  }
  const topic = speech.slice(0, offer.n).findLastIndex(s => [row.room,...rooms].some(room => verifiedLocation(room, s)));
  if (topic < 0 || offer.n-topic > 6 || !verifiedLocation(row.room, speech[topic])) return;
  const exchange = speech.slice(Math.min(topic,line), offer.n);
  if (exchange.slice(1).some((s,i) => !adjacentTurns(raw, exchange[i], s))) return;
  const prefix = spokenMeasures(offer.s.slice(0, form.index));
  const suffix = offer.s.slice(form.index+form[0].length);
  if (orderVeto(offer.s) || uncertain.test(offer.s.replace(/\bwould (?=match|blend|look|fit)/,'')) ||
      withdrawn.test(offer.s) || /\b(?:used|preowned|repair|reposition|move|mounts?|brackets?|housings?|covers?)\b/.test(offer.s)) return;
  // Buyer orders the type and finish, then the installer names the exact
  // model. A different variant or quantity cannot confirm that request.
  const previous = speech[offer.n-2];
  if (previous && row.cites.includes(offer.n-1) && row.quantity === 1 && !/[ -]/.test(form[2]) &&
      /^(?:a|1) (?:regular |standard )?(?:uni[ -]?fi )?$/.test(prefix) &&
      line === offer.n-1 && buyer.test(speech.slice(0,line).findLast(s => /^[\w '-]{1,32}:/.test(s)) ?? '')) {
    const s = spokenMeasures(clean(previous));
    const order = /^(?:(?:i|we)(?:'d| will| want to) (?:do|get|take)|(?:please )?(?:order|include|supply|add)) 1 (?:of the )?(black|white) (dome|bullet)s?\b/.exec(s);
    if (order && order[2] === form[2] && new RegExp('^,? '+order[1]+'\\b').test(suffix) &&
        !orderVeto(s) && !uncertain.test(s) && !withdrawn.test(s) && !/\b(?:and|but|old|owned|mount|bracket)\b/.test(s))
      return { form, reply:offer };
    return;
  }
  // The buyer can specify the complete order instead of just saying
  // yes. Keep questions about aiming or setup distinct from the order.
  if (specs.length === 2) {
    const reply = specs[1];
    const call = /^(?:just |please )?(?:the )?(\d+) (?:new |standard |regular |black |white |uni[ -]?fi )*g[56][ -](?:mini[ -]|pro[ -])?(?:dome|bullet)s?(?: cameras?)?(?: (?:in|at|for) (?:the )?(.+?))?(?: then| please)?[.! ]*$/
      .exec(spokenMeasures(reply.s));
    const between = speech.slice(offer.n,reply.n-1);
    // With no repeated room label, require the buyer to select the very
    // same count, finish and model within the current room discussion.
    const repeated = call && !call[2] && Number(countedCamera.exec(spokenMeasures(offer.s))?.[1]) === row.quantity &&
      /^(?:just|please)\b|\b(?:then|please)[.! ]*$/.test(reply.s) && /^[.! ]*$/.test(suffix) &&
      /\b(?:black|white)\b/.test(prefix) && /\b(?:black|white)\b/.test(reply.s) &&
      !!directResponse(speech, raw, offer.n, reply.n);
    if (call && Number(call[1]) === row.quantity && (repeated || (call[2] && place(call[2]) === place(row.room))) &&
        !orderVeto(reply.s) && !selfApproval(raw,speech[offer.n-1],speech[reply.n-1],true) &&
        between.length <= 4 && between.every((s,i) => adjacentTurns(raw,speech[offer.n+i-1],s) &&
          !withdrawn.test(clean(s)) && !special(s) &&
          ((repeated && tierComparison(clean(s), form[2])) ||
            (!orderVeto(s.replace(/\?$/, '')) && !field.test(s) &&
              !/\b(?:buy|bring|supply|install|order|purchase|provide|own|instead|another)\b/i.test(s)))) &&
        adjacentTurns(raw,speech[reply.n-2],speech[reply.n-1])) return {form,reply};
  }
  // A proposal is insufficient by itself. Require an independent answer
  // and the actual device count in the same or a cited prior sentence.
  const answer = approvedCount(row, offer, speech, raw);
  if (!answer || /\b(?:but|except|unless|possibly|depending|either|instead)\b/.test(suffix) ||
      !/\b(?:black|white)\b/.test(prefix)) return;
  const count = /^(?:another )?(\d+) (?:of the )?(?:black |white )?(?:uni[ -]?fi )?$/.exec(prefix);
  if (count && Number(count[1]) === row.quantity && verifiedLocation(row.room, offer.s)) return { form, reply:answer };
  if (!/^(?:those|these|the) (?:black |white )?(?:uni[ -]?fi )?$/.test(prefix)) return;
  const prior = speech.slice(line, offer.n-1);
  const proposal = /^(\d+) (?:inside |outside )?(?:here|there|at|in|for)\b/.exec(spokenMeasures(clean(prior[0] ?? '')));
  if (proposal && Number(proposal[1]) === row.quantity && row.cites.includes(line+1) &&
      (/\b(?:here|there)\b/.test(proposal[0]) || verifiedLocation(row.room,prior[0])) &&
      /\d/.test(spokenMeasures(answer.s)) && prior.every(s=>!orderVeto(clean(s)) && !special(s) && !withdrawn.test(s)))
    return { form, reply:answer };
}

// An earlier explicit direct-mount decision can carry forward to an
// additional unit in that group. Never propagate it by model alone.
export function sharedDirectMount(
  room: string, rows: readonly (Requirement & {text:string})[], speech: readonly string[],
) {
  const view = rows.find(row=>row.role==='camera' && row.state==='include' && row.room===room);
  if (!view?.cites.some(n=>/\bsame\b.*\b(?:camera|turret)\b/i.test(speech[n-1]) && verifiedLocation(room,speech[n-1]))) return false;
  const group = rows.filter(row=>row.role==='camera' && row.state==='include' && row.room!==room &&
    row.cites.some(n=>view.cites.includes(n) && /\b(?:cameras?|turrets?)\b/i.test(speech[n-1])));
  return group.some(other=>rows.some(b=>b.role==='junction' && b.state!=='include' && b.room===other.room &&
    b.cites.some(n=>other.cites.includes(n)) &&
    /\b(?:direct mount(?:ing)?|mount directly|no (?:extra |new )?boxes)\b/i.test(b.text)));
}

// Keep the mount tied to its matching camera line. Every original
// supply, cancellation and quantity check still runs during assembly.
export function confirmedCameraBox(row: Requirement, cameras: readonly Requirement[], speech: readonly string[], raw: string) {
  if (row.role !== 'junction') return;
  const accepted = approvedPlacement(row, speech, raw);
  if (!accepted?.box || (row.model && row.model.toUpperCase() !== accepted.box.toUpperCase())) return;
  const offer = speech.indexOf(accepted.quote) + 1;
  const sameOrder = cameras.filter(c => c.role === 'camera' && c.state === 'include' && c.room === row.room &&
    c.quantity === row.quantity && c.cites.includes(offer) && c.cites.includes(accepted.reply.n));
  if (sameOrder.length !== 1) return;
  const answer = speech[accepted.reply.n - 1];
  const after = raw.slice(raw.indexOf(answer) + answer.length).trim().split(/\r?\n|(?<=[.!?])\s+/);
  if (after.some((s, i) => (!i && immediateVeto(cameraDecision(s))) ||
    (isBox.test(clean(s)) && (orderVeto(s) || withdrawn.test(s) || /\b(?:change|different|swap|lighter|darker)\b/i.test(s))))) return;
  return { sku: accepted.box, quote: accepted.quote };
}

// An approved installer commitment can name one junction box per camera.
// A later “those boxes” still needs its own matching count, color, camera
// order and buyer approval. It cannot authorize equipment in a new room.
export function matchingCameraBox(
  row: Requirement, cameras: readonly (Requirement & { quote:string })[], speech: readonly string[], raw: string,
) {
  const combined = confirmedCameraBox(row, cameras, speech, raw);
  if (combined) return combined;
  const references = row.cites.map(n=>({n,s:clean(speech[n-1])}));
  const [offer,other] = references.filter(c=>provider(speech[c.n-1],raw) &&
    /^(?:i|we)(?:'ll| will) (?:buy|provide|supply|order|include) (?:the |a )?(?:matching )?(black|white) (?:uni[ -]?fi )?(?:camera )?junction box (?:for|behind|at) each (?:one|camera)[.! ]*$/.test(c.s));
  if (!offer || other || !row.quantity) return;
  const color = black.test(offer.s) ? 'black' : 'white';
  const sku = color === 'black' ? 'UACC-Camera-JB-B' : 'UACC-Camera-JB-W';
  if (row.model && row.model.toUpperCase() !== sku.toUpperCase()) return;
  const [camera,another] = cameras.filter(c=>c.room===row.room && c.quantity===row.quantity);
  if (!camera || another) return;
  const next = references.find(c=>c.n>offer.n && camera.cites.includes(c.n) && shape.test(c.s) &&
    verifiedLocation(row.room,c.s) && /\bthose\b/.test(c.s));
  let target = offer;
  if (next) {
    const count = /\bwith (\d+) of those (black|white) boxes[.! ]*$/.exec(spokenMeasures(next.s));
    if (!count || Number(count[1]) !== row.quantity || count[2] !== color ||
      !provider(speech[next.n-1],raw) || orderVeto(next.s)) return;
    target = next;
  } else {
    const n = speech.indexOf(camera.quote)+1;
    if (!camera.cites.includes(n) || !row.cites.includes(n) || n >= offer.n || offer.n-n > 4) return;
    const between = speech.slice(n-1,offer.n);
    if (between.slice(1).some((s,i)=>!adjacentTurns(raw, between[i],s)) ||
        between.slice(1,-1).some(s=>/\b(?:buy|supply|include|order|add|box(?:es)?|if|unless|instead|maybe)\b/i.test(s))) return;
  }
  const reply = approvedCount(row,target,speech,raw);
  if (!reply || raw.slice(raw.indexOf(speech[reply.n-1])+speech[reply.n-1].length).trim()
    .split(/\r?\n|(?<=[.!?])\s+/).some((s,i) => (!i && immediateVeto(s)) ||
      (/\b(?:(?:those|these|the|camera|junction) box(?:es)?|direct mount\w*)\b/i.test(s) && orderVeto(s)))) return;
  return {sku, quote:speech[target.n-1]};
}

// A single panoramic image and two individually aimed views are different
// orders. Resolve through existing manufacturer profiles, including numeric
// distributor aliases. Null holds the purchase instead of quoting a turret.
export function specialtyCamera(row: Requirement, sentences: readonly string[], catalog: readonly DraftLine[], transcript: string, rooms: readonly string[] = []) {
  const cited = row.cites.map(n => ({
    n, s: cameraModel(framing(cameraMountIntent(clean(sentences[n - 1]))).replace(/\bg (?:six|6)\b/g, 'g6')),
  }));
  const specs = cited.filter(c => special(c.s));
  const allocation = allocatedCamera(row, sentences, transcript);
  if (allocation !== undefined) {
    const matches = catalog.filter(p => p.sku.toUpperCase() === row.model.toUpperCase());
    return matches.length === 1 ? allocation : null;
  }
  if (!specs.length) return specialtySku(row.model) ? null : undefined;
  const text = cited.map(c => c.s).join(' ');
  // A constraint on the building does not identify client-owned gear.
  // Keep all equipment, accessory and pronoun-based ownership checks.
  const context = text.replace(/\bkeep (?:the |our |my )?(?:existing )?(?:plaster|walls?|drywall|ceilings?|masonry|finishes|siding|trim) (?:closed|intact|untouched|as[ -]is)\b/g, '');
  if (unsupported.test(text) || /\b(?:for example|other job|provided by|owner[ -]supplied|keep|reuse)\b/.test(context)) return null;
  const families = new Set<string>();
  const placement = approvedPlacement(row, sentences, transcript);
  const chosen = placement ?? (specs.length === 1 ? acceptedShape(row, specs[0], cited, sentences, transcript, rooms) : undefined)
    ?? agreedModel(row, specs, sentences, transcript, rooms);
  if (panorama.test(text)) families.add('UVC-G6-180');
  if (independent.test(text)) families.add('UVC-AI-MS-2');
  if (instant.test(text) || (wireless.test(text) && /\b(?:uni[ -]?fi|ubiquiti)\b/.test(text))) {
    if (/\b(?:ethernet|poe|hard[ -]?wired)\b/.test(text)) return null;
    families.add('UVC-G6-INS');
  }
  for (const { s } of specs) {
    const forms = chosen ? [chosen.form] : s.matchAll(new RegExp(shape, 'gi'));
    for (const form of forms) families.add('UVC-G' + form[1] + '-' + form[2].replace(' ', '-').toUpperCase());
  }
  if (families.size !== 1 || (black.test(text) && white.test(text))) return null;
  const [family] = families;
  const dualView = family === 'UVC-G6-180' || family === 'UVC-AI-MS-2';
  if ((dual.test(text) && !dualView) || (wireless.test(text) && family !== 'UVC-G6-INS')) return null;
  // “We have Wi-Fi and an outlet” establishes local services, not
  // ownership of a new camera. Scope this to the exact trailing clause.
  const named = specs.find(({ n, s }) => {
    const command = s.replace(/\bwhere (?:we|you) have (?:wi[ -]?fi|power|an? (?:power )?outlet)(?: and (?:wi[ -]?fi|power|an? (?:power )?outlet))?[.! ]*$/, '');
    // An installer describing what is possible still needs the buyer’s approval.
    if (shape.test(command) && /^(?:we|i) can\b/.test(command)) return false;
    if (/^(?:please )?get\b/.test(command))
      return getCamera(command, cited.find(c => c.n === n - 1)?.s ?? '', row) && !uncertain.test(command) && !withdrawn.test(command);
    return order(command) && !/\b(?:how|unless|whether|we have|you have|we own)\b/.test(command);
  });
  // A comparison can be followed by a clear decision to take one dual
  // camera. Require both citations and a reference to the chosen format.
  const proposals = specs.filter(({s}) => panorama.test(s) || independent.test(s));
  const offer = proposals.length === 1 && dualView && row.quantity === 1 ? proposals[0] : undefined;
  const answer = !named && specs.length === 1 && cameraAnswer(row, specs[0], sentences, transcript) ? specs[0] : undefined;
  const placed = !named && specs.length === 1 && placedCamera(row, specs[0].n, specs[0].s, sentences, transcript) ? specs[0] : undefined;
  const decision = named ?? answer ?? placed ?? chosen?.reply ?? (offer && dual.test(offer.s) && !withdrawn.test(offer.s) &&
    !uncertain.test(offer.s.replace(/\bcould\b/,'')) && !/\b(?:old|previous|own|supplied)\b/.test(offer.s)
    ? cited.find(({ n, s }) => n > offer.n && n - offer.n <= 8 && dual.test(s) &&
        /\b(?:one|single|1|the dual)\b/.test(s) && (order(s) ||
          (/\b(?:yes|yeah|okay|agreed)\b.*\b(?:fine|good|works|approved)\b/.test(s) &&
            !uncertain.test(s.replace(/\bprobably\b/g, '')) && !withdrawn.test(s))) &&
        // A different view or another decision can change what "one"
        // refers to, even when the reader did not cite the intervening turn.
        !sentences.slice(offer.n,n-1).some(raw => {
          const t = clean(raw);
          return withdrawn.test(t) || cancelledOrder.test(t) || ((field.test(t) || dual.test(t) || special(t)) && !onlyCameraHardware(t));
        }))
    : undefined);
  if (!decision) return null;
  // Two images or two lenses do not establish two physical cameras.
  if (!placed && !chosen && row.quantity && row.quantity > 1) {
    const word = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ')[row.quantity];
    const count = new RegExp('\\b(?:' + row.quantity + '|' + (word ?? row.quantity) +
      ') (?:new |white |black |uni[ -]?fi |wireless |wi[ -]?fi |panoramic |security |dual[ -]lens )*(?:cameras?|g[56]|ai multi|180[ -]degree)\\b');
    if (!count.test(decision.s)) return null;
  }
  const direct = !!answer || !!placed || !!chosen || /^(?:please )?get\b/.test(decision.s);
  const requested = chosen?.form ?? shape.exec(decision.s);
  const requestedShape = requested?.[0];
  const kind = requested?.[2].split(/[ -]/).at(-1);
  const retracted = (raw: string, offset: number, later: string[]) => {
    const s = cameraDecision(raw);
    // "I don't know how the camera works" is not a withdrawal. A bare
    // "cancel that" can only refer to the immediate topic.
    if (offset < 2 && cancelledOrder.test(s)) return true;
    if (!offset && declinedVariant(decision.s, s)) return false;
    if (chosen && /\b(?:forget|decline|withdraw)\b/.test(s) && /\b(?:cameras?|domes?|bullets?)\b/.test(s)) return true;
    // Restricting viewers is an instruction about access, not removal
    // of the camera. Do not ignore any accompanying purchase decision.
    if (/^(?:we|i) (?:don't|do not) want (?:(?:anyone|anybody)(?: else| but (?:us|me))|others) (?:seeing|viewing|watching|accessing) (?:the|that|this) [\w -]{0,40}(?:view|feed|footage|video|stream)(?: in the app)?[.! ]*$/.test(s) &&
        !/\b(?:cancel|drop|skip|omit|remove|hold|instead|and)\b/.test(s)) return false;
    if (onlyCameraHardware(s) || (chosen && indoorOnly(s, row.room, sentences))) return false;
    if (chosen && row.quantity === 1 && cited.some(c =>
        c.n < decision.n && differentPosition(c.s, decision.s, s))) return false;
    if (answer || placed || chosen) {
      // A later change naming another position does not retract this answer.
      const site = /\bthere\b/.test(s) && offset ? later[offset - 1] : s;
      if (!inRoom(s, row.room) && !inRoom(site, row.room) && rooms.some(room => inRoom(site, room)) &&
          !/\b(?:any|all|every|both|everything)\b/.test(s)) return false;
      const statement = s.replace(/\?/g, '').replace(/\b(?:skipping|omitting|cancell?ing|dropping)\b/g, 'skip');
      if (chosen && statement.split(/,|\bbut\b/).some(clause => orderVeto(clause) &&
          (/\bcameras?\b/.test(clause) || chosen.form[2].split(/[ -]/).some(w => contains(clause, w) || contains(clause, w + 's'))))) return true;
      const refers = /\b(?:the|these|those|our|all|no more) cameras\b/.test(s) ||
        (/\bcameras\b/.test(s) && verifiedLocation(row.room, s));
      if ((refers || (kind && s.includes(kind + ' camera'))) && orderVeto(statement)) return true;
      if (!offset && !isBox.test(s)) {
        const correction = /\b(?:make|change|replace|swap|switch) (?:it|that|them|those|these|both) (?:to |with )?(.+)/.exec(spokenMeasures(s));
        if (correction) return true;
        if (immediateVeto(statement) || /\b(?:supplied|provided) (?:them|those|it)\b/.test(statement)) return true;
      }
    }
    if (direct && orderVeto(s)) {
      // A question about the field of view can include "won't".
      if (/\b(?:face|facing|pointing|aimed|see|looking)\b/.test(s) && !orderVeto(s.replace(/\?|\bwon't\b/g, ''))) return false;
      const model = shape.exec(s)?.[0];
      const purchase = !offset && /\b(?:want|need|buy|order|own|supply|provide|purchased|bought|include|cancel|skip) (?:it|that one|my own|our own)\b/.test(s);
      const camera = model ? requestedShape && place(model).replace(/s$/, '') === place(requestedShape).replace(/s$/, '') :
        /\b(?:(?:this|that|my|our) camera|the camera(?! in the ))\b/.test(s) || (/\bcamera\b/.test(s) && verifiedLocation(row.room, s));
      if (purchase || camera) return true;
    }
    if (!(field.test(s) || special(s) || dual.test(s))) return false;
    if (!(special(s) || dual.test(s) || inRoom(s, row.room) || /\b(?:the|these|those|all|no) cameras?\b/.test(s))) return false;
    return /\b(?:cancel\w*|scratch|drop|skip|remove|omit|exclude|defer|hold off|leave out|decided against|instead|keep|reuse|by others|owner[ -]supplied|(?:we|i)(?:'ll| will) (?:provide|supply|buy)|no (?:new |more )?cameras?|(?:don't|do not|won't|not) (?:want|need|buy|use|include|order|install|provide|supply|add|quote))\b/.test(s);
  };
  // A financial or private sentence can withdraw a purchase. Only use
  // the original words to veto, never as evidence for a new item.
  const quote = sentences[decision.n - 1];
  if (direct) {
    const at = transcript.indexOf(quote);
    if (at < 0 || transcript.slice(at + quote.length).trim().split(/\r?\n|(?<=[.!?])\s+/).filter(Boolean).some(retracted)) return null;
  } else if (sentences.slice(decision.n).some(retracted)) return null;
  const options = catalog.filter(p => {
    if (cameraId(p.sku)?.toUpperCase() !== family) return false;
    const name = p.sku + ' ' + p.model + ' ' + p.name;
    if (black.test(text) && !/\bblack\b|-B\b/i.test(name)) return false;
    if (white.test(text) && !/\bwhite\b|-W\b/i.test(name)) return false;
    return true;
  });
  if (options.length !== 1) return null;
  const sku = options[0].sku;
  const designation = direct ? (chosen ? specs[0].s : decision.s).replace(/\b(bullet|dome)s\b/g, '$1') : decision.s;
  if (row.model && row.model.toUpperCase() !== family && !matchesDesignation(row.model, options[0], designation)) return null;
  return { sku, quote: placement?.quote ?? quote,
    acceptedOffer: chosen ? sentences[specs[0].n - 1] : !named && offer ? sentences[offer.n - 1] : undefined };
}
