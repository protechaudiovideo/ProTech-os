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
  if (
    sentences.some((raw, i) => {
      const s = clean(raw);
      if (i <= spec.at) return false;
      if (cancelledOrder.test(s)) return true;
      if (isBox.test(s) && !pro.test(s) && !/\bcameras? (?:and|or|plus)\b/.test(s)) return false;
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
  const anotherPosition = (s: string) =>
    !near(s) && selected.some((r) => r !== row && r.role === 'camera' && inRoom(s, r.room.split(/\s+[-–—]\s+/)[0]));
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
