import type { EstimateHistory } from '@shared/estimating';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { terminatedDrop, workstationWithdrawal } from './prewire-commitments';
import { matchesRouteRoom } from './prewire-locations';

type Part = Pick<DraftLine, 'name' | 'category' | 'quantity'>;
type Route = Omit<PrewireRoute, 'evidence'> & { evidence?: string };
type Access = Route['access'];

export const networkCable =
  /\b(?:cat(?:egory)?\s*[- ]?(?:[5-8][ae]?s?|six(?:es)?)|ethernet|data|network|twisted pair)\b/i;
const nonBulk =
  /\b(?:patch|cords?|jumper|hdmi|plugs?|jacks?|adapter|extender|tester|wall plate|usb|connectors?|couplers?|pull(?:ing)? (?:line|string|rope|tape)|fish tape|brackets?|supply|management|organizer|clips?|ties|strippers?|bars?|leads?|harness|pre[- ]?terminated)\b/i;
const interconnect =
  /\b(?:interconnects?|rca|xlr|toslink|optical audio|s\/?pdif|trs|trrs|(?:fe)?male[ -]to[ -](?:fe)?male)\b/i;
const structured =
  /\b(?:bulk|spools?|reels?|rolls?|drums?|unterminated|structured|direct[ -]burial|plenum|riser|in[ -]wall|cm[prx]|cl[23][pr]?|pull[ -]box|[12]\d[/-][2468]|(?:250|500|1,?000)[ -]?(?:ft|feet|foot))\b/i;
const shade = /\b(?:shades?|curtains?|blinds?|drapes?|qsc-m)\b/i;
export const shadeCable = (l: Part) =>
  /\bqsc-m\b/i.test(l.name) ||
  (shade.test(l.name) && !nonBulk.test(l.name) && /\b(?:wire|cable|bulk|spool|reel)\b/i.test(l.name));

export function bulkWire(l: Part) {
  if (shadeCable(l)) return true;
  // A length in feet also occurs on finished audio and video leads. Keep
  // stock and structured wire eligible even under a broad catalog heading.
  const label = l.name + ' ' + l.category;
  if (interconnect.test(label) && !structured.test(label) && !networkCable.test(l.name)) return false;
  return (
    !nonBulk.test(l.name) &&
    /\b(?:cables?|wires?|bulk|spools?|box|reels?|cmr|cmp|utp|stp)\b/i.test(l.name) &&
    (networkCable.test(label) ||
      (structured.test(label) && /\b(?:wires?|cables?)\b/i.test(l.name)) ||
      /\b(?:bulk|spools?|reels?|speaker|alarm|led|shade|coax(?:ial)?|rg-?6|[0-9]+[ /-]ft)\b/i.test(l.name) ||
      /\b\d{3,4}\s*ft\b/i.test(l.name))
  );
}

// A material quantity is never the count of drops. A confirmed route from the
// recording takes precedence over counting endpoints in a legacy equipment list.
const existing =
  /\b(?:existing (?:cables?|wiring|cabling) (?:is |are )?(?:available|in place|sufficient|to remain)|no (?:additional |new )?(?:cable |wire )?pulls?|(?:cables?|wiring|runs?|drops?) (?:will be |are )?(?:provided|installed|pulled|run) by (?:others|the electrician|the builder))\b|\b(?:no(?: new)?|without|exclude[d]?|do not (?:run|pull)|don['’]t (?:run|pull)|reuse(?: the)?(?: existing)?)\s+(?:any |new |data |network |cat\s*6 |structured )*(?:wires?|wiring|cables?|cabling|drops?|runs?|pre-?wir\w*)\b|\b(?:already (?:pre[ -]?)?wired|(?:reuse|using|use) (?:the )?(?:existing|present) (?:cat\s*6|cables?|wires?|wiring|drops?)|(?:cabl\w*|wiring|pre[ -]?wir\w*) (?:is |will be )?(?:by others|excluded|existing|not included)|(?:electrician|builder|owner|client|homeowner|contractor) (?:will |is |to |has )?(?:run|pull|handle|install|provid|pre[ -]?wir)\w* (?:the )?(?:new |data |network |cat\s*6 )*(?:cabl\w*|wir\w*|drops?))\b/i;
const newWork =
  /\b(?:pre[ -]?wir\w*|(?:pull|install|run|route|fish)(?:ing)? (?:the |new |data |network |more |individual |dedicated |structured |speaker |[0-9]+ )*(?:wires?|cables?|cabling|cat\s*[56]|ethernet)|(?:new|dedicated) (?:network |data |cable )?(?:drops|runs))\b/i;
const words = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];
const number = (s: string) => Number(s) || words.indexOf(s.toLowerCase());
const count = '(\\d+|' + words.slice(1).join('|') + ')';
const units = '(?:new |data |network |cat\\s*6a? |speaker )*(?:cables?|drops?|runs?|wires?)\\b';
const each = new RegExp('\\b' + count + ' ' + units + ' (?:each|per|(?:to|for|at) (?:each|every))\\b', 'i');
const explicit = new RegExp('\\b(?:run|pull|install|add|fish) ' + count + ' ' + units, 'ig');
const transition = /\b(?:wall.{0,28}ceiling|between floors|floor to floor|riser)\b/i;
const cuts =
  /\b(?:cut(?:ting)? (?:the |into |through )?(?:drywall|plaster|access holes)|access (?:cuts|openings)|drywall cuts)\b/i;

function site(text: string): Access {
  // An explanation of how we'd handle a different house says nothing about
  // the walls at this site. Prefer unresolved access over a speculative tier.
  text = text
    .split(/[.!?;\n]/)
    .filter((s) => !/\b(?:if|typically|hypothetically|for example|on other jobs)\b/i.test(s))
    .join(' ');

  const open =
    /\b(?:new construction|new build|open (?:studs|walls|framing)|before drywall|pre-drywall)\b/i.test(text) ||
    (/\b(?:all framed|just framed|framing (?:is )?(?:up|open))\b/i.test(text) &&
      /\b(?:before (?:they |we )?(?:insulate|close|cover)|start (?:putting )?insulation)\b/i.test(text));
  const finished =
    /\b(?:retrofit|existing (?:house|home|walls)|finished (?:walls|home|house|ceiling)|(?:existing|finished) plaster|drywall (?:is )?(?:up(?! here| there)|in place|being here))\b/i.test(
      text,
    ) ||
    (!open && /\bplaster\b/i.test(text));
  if (open) return finished ? 'unknown' : 'open';
  const attic = /\b(?:open|accessible|unfinished) attic\b/i.test(text);
  const basement = /\b(?:open|accessible|unfinished) (?:basement|crawl ?space)\b/i.test(text);
  if (attic && !basement) return 'attic';
  if (basement && !attic) return 'basement';
  if (attic && basement) return 'unknown';
  if (
    /\b(?:no|without|blocked|inaccessible|finished) (?:an? |open )?(?:attic|basement|access|crawl ?space)\b/i.test(text)
  )
    return 'blocked';
  return finished ? 'finished' : 'unknown';
}

function otherEndpoint(line: Part): Route['endpoint'] | undefined {
  if (
    /\b(?:mount|plate|adapter|kit|cables?|wire|bracket|power|wireless|bluetooth|soundbar|portable|remote|cover|grille|backbox|stand|amplifier|amp|shelf|enclosure|balun|extender|switch|receiver|plug|patch|connector)s?\b/i.test(
      line.name,
    )
  )
    return;
  if (/\b(?:tv|television|display|projector)s?\b/i.test(line.name)) return 'display';
  if (/\btouch[ -]?(?:screen|panel)s?\b/i.test(line.name)) return 'touchscreen';
  if (/\bspeakers?\b/i.test(line.name)) return 'speaker';
  if (/\b(?:data (?:drop|outlet)|network outlet)s?\b/i.test(line.name)) return 'data';
}

function inferredRoutes(
  plan: DraftPlan,
  text: string,
  devices: DraftLine[],
  materials: DraftLine[],
  ask: (q: string) => void,
): Route[] {
  const per = each.exec(text);
  const totals = per ? [] : Array.from(text.matchAll(explicit));
  const excluded = existing.test(text);
  const mixed =
    excluded &&
    /\breuse\b[^.?!]{0,90}\b(?:and|but|then)\s+(?:run|pull|add|install)\b/i.test(text) &&
    totals.length === 1;
  if (
    (excluded && !mixed) ||
    /\b(?:do not|don['’]t|won['’]t|not going to|may|might|maybe|could|if we|skip|avoid)\s+(?:need to )?(?:pull|add|install|pre[ -]?wire|run|fish)\b/i.test(
      text,
    ) ||
    /\b(?:electrician|builder|homeowner|client|contractor) (?:will |is |to )?(?:run|install|pull|pre[ -]?wir)\w*.{0,35}\b(?:wire|cable|wiring|drops?|runs?)s?\b/i.test(
      text,
    )
  ) {
    if (materials.length || totals.length)
      ask(
        'Confirm which new drops ProTech should wire. No routing labor was added for existing wiring or work by others.',
      );
    return [];
  }
  const wired = newWork.test(text) || !!per || totals.length > 0;
  if (!wired && !materials.length) return [];
  if (totals.length > 1) {
    ask('Confirm the number and destinations of the new cable runs before pricing multiple routes.');
    return [];
  }
  const data = materials.some((l) => networkCable.test(l.name + ' ' + l.category));
  const speaker = materials.some((l) => /\bspeaker\b/i.test(l.name));
  const candidates = plan.lines.filter((l) => {
    if (devices.includes(l)) return wired || data;
    const kind = otherEndpoint(l);
    if (!kind) return false;
    return (
      wired ||
      (kind === 'speaker'
        ? speaker
        : data || (kind === 'display' && materials.some((m) => /\b(?:coax(?:ial)?|rg-?6)\b/i.test(m.name))))
    );
  });
  const endpoints = candidates.reduce((n, l) => n + l.quantity, 0);
  const locations = totals.length ? number(totals[0][1]) : endpoints;
  if (!Number.isSafeInteger(locations) || locations < 1) {
    ask('Confirm the new cable routes and drop count. Cable box quantities do not determine labor.');
    return [];
  }
  const together =
    endpoints === 1 &&
    !mixed &&
    totals.length &&
    /\b(?:same (?:path|location)|together|to (?:the |one |a )?(?:tv|display|access point|touchscreen|camera))\b/i.test(
      text,
    );
  const networkOnly = candidates.length > 0 && candidates.every((l) => devices.includes(l));
  const multipleRoutes =
    /\b(?:separate pulls?|one (?:cable )?at a time|not together|different (?:paths?|routes?))\b/i.test(text);
  if (multipleRoutes && per) {
    ask('Confirm separate cable paths before using the shared-pull allowance.');
    return [];
  }
  return [
    {
      room: '',
      endpoint: networkOnly ? 'ap' : 'other',
      status: 'new',
      locations: together ? 1 : locations,
      cablesPerLocation: together ? locations : per ? number(per[1]) : 1,
      path: '',
      access: site(text),
      transition: transition.test(text),
      cuts: cuts.test(text) && !/\b(?:without|no|avoid) (?:any )?(?:access |drywall )?cut/i.test(text),
    },
  ];
}

// An installation line supports a planning allowance only. Keep the transcript-
// backed routes intact so a review or a repeat run can distinguish inference.
// "other" can mean shade control or another dedicated low-voltage circuit.
// It must never consume a network device slot or fund a Cat6 allowance.
const nonNetwork =
  /\b(?:shades?|curtains?|blinds?|drapes?|speakers?|subwoofers?|receiver|coax|hdmi|electrical wiring|alarm wiring|televisions?|tvs?|displays?|power (?:wire|lead|cable)|(?:provider|internet) service|their line)\b/i;
const apMention = /\b(?:access points?|w?aps?)\b/i;
const cameraMention = /\b(?:cameras?|doorbells?|video entry)\b/i;
const routeText = (r: Route) => r.room + ' ' + (r.evidence ?? '');
/** Classify the physical cable independently of who supplies or installs it.
 * A display can have a data jack and an HDMI run. A door can have a network
 * bell and an alarm contact. Don't count either pair as interchangeable. */
export function routeCableType(r: Route): 'data' | 'shade' | 'speaker' | 'alarm' | 'hdmi' | 'other' {
  const text = routeText(r);
  if (r.endpoint === 'speaker') return 'speaker';
  if (r.endpoint === 'other' && shade.test(text)) return 'shade';
  if (/\bhdmi\b/i.test(text) && !networkCable.test(r.evidence ?? '')) return 'hdmi';
  if (r.endpoint === 'other' && /\b(?:alarm|contacts?|22[/-][24]|(?:door|window) sensors?)\b/i.test(text))
    return 'alarm';
  if (r.endpoint === 'other' && /\b(?:speaker|14[/-][24]|16[/-][24])\b/i.test(text)) return 'speaker';
  if (['ap', 'camera', 'data'].includes(r.endpoint)) return 'data';
  if (networkCable.test(r.evidence ?? '')) return 'data';
  return 'other';
}
const shadeRoute = (r: Route) => routeCableType(r) === 'shade';
const networkRoute = (r: Route) =>
  routeCableType(r) === 'data' ||
  (r.endpoint === 'other' && routeCableType(r) === 'other' && !nonNetwork.test(routeText(r)));
// A workstation line is a separate destination, even when its room also
// contains a camera or access point. Generic data totals can still cover both.
const dedicatedOutlet = (r: Route) =>
  ['display', 'touchscreen'].includes(r.endpoint) ||
  (r.endpoint === 'data' &&
    /\b(?:tvs?|displays?|screens?|desks?|registers?|computers?|printers?|workstations?|consoles?|processors?|jacks?)\b/i.test(
      routeText(r),
    ) &&
    !apMention.test(r.evidence ?? '') &&
    !cameraMention.test(r.evidence ?? ''));

const roomKey = (room: string) =>
  room
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const uncertainAccess =
  /\b(?:not sure|unknown|check (?:if|whether)|unclear|might|may|possibly|unsure|don['’]t know|do not know|verify (?:whether|if)|whether)\b|\?/i;
const delegated = /\b(?:electrician|contractor|builder|owner|customer|client|homeowner|by others)\b/i;
const noNewPull = [
  /\b(?:cable|wire|drop)s? (?:(?:is |are )(?:already |all )?|already |all )there\b|\b(?:runs?|drops?) of cat ?[56]a?\b.{0,70}\b(?:use|keep|reuse) (?:those|these|both|them)\b/i,
  /\b(?:pre[ -]?wired|already (?:have|has|ran|run|pulled|in place)\b.{0,35}(?:cat ?[56]|drops?|cabl\w*|ethernet|wir\w*))\b/i,
  /\b(?:installed|existing|reuse|retain|available|provided|keep) (?:the |their |existing |old |current |network |data |ethernet |cat ?[56]a? )*(?:cabl\w*|wir(?:e[sd]?|ing)|drops?|runs?|jacks?|ethernet|cat ?[56]a?)\b/i,
  /\b(?:electrician|contractor|builder|owner|customer|client|homeowner).{0,32}(?:run|wire|pull|pre[ -]?wire|provide)\w*.{0,35}(?:access points?|aps?|camera\w*|data|cat ?[56]|ethernet|network|cabl\w*|wir\w*|drops?)\b/i,
  /\b(?:pre[ -]?wir\w*|cabl\w*|drops?|ethernet|cat ?[56]|wiring|pulls?).{0,20}(?:by (?:others|the builder|the electrician)|already (?:there|installed|pulled|run)|in place|excluded|later|deferred)\b/i,
  /\b(?:skip|cancel|avoid|omit|exclude|without|no need (?:for|to)|do not|don['’]t|won['’]t).{0,18}(?:pre[ -]?wir\w*|cabl\w*|wiring|drops?|pulls?|ethernet|cat ?[56])\b/i,
  /\b(?:wireless (?:uplink|backhaul|bridge)|mesh only|swap only|(?:replace|swap|upgrade) (?:all |the |our |these |their |existing |old |current |wireless |\d+ )*(?:access points?|aps?|waps?))\b/i,
  /\b(?:no|without) (?:new |more |additional |any )?(?:drops?|ethernet|cat ?[56]a?)\b/i,
  /\b(?:wire|cable|drops?) (?:is |are )?already (?:there|in place|installed|run|pulled)\b/i,
];
function noPull(sentence: string) {
  // A comment about ease of future access isn't a decision to defer the work.
  // Remove only the feasibility phrase so an explicit exclusion still wins.
  const c = sentence
    .replace(/\b(wire|cable|drop|line)['’]s\b/gi, '$1 is')
    .replace(/\bcat(?:egory)?[ -]?six\b/gi, 'Cat6')
    .replace(
      /\b(?:cable (?:box(?:es)?|provider|tv|television|service|modem)|wireless(?! (?:backhaul|uplink|bridge)))\b/gi,
      '',
    )
    .replace(
      /\b(?:easy|simple|straightforward|no problem|no big deal|(?:not|isn['’]t|won['’]t be) (?:a big deal|a problem|difficult|hard)) (?:for |to )?(?:run(?:ning)?|(?:pull|fish)(?:ing)?) (?:more |extra |additional )?(?:cables?|ethernet|cat ?[56]a?) later\b/gi,
      '',
    )
    .replace(
      /\b(?:no (?:visible |exposed )?(?:cables?|wires?) (?:showing|visible|being seen|exposed)|(?:do not|don['’]t) want to see (?:any )?(?:cables?|wires?))\b/gi,
      '',
    );
  const deferredPull =
    /\b(?:skip|defer|omit|exclude|optional|no new|no (?:camera|ap|access point)|by others|future only)\b.{0,28}\b(?:cabling|wiring|pulls?|cables?|drops?|pre[ -]?wire|wire)\b|\b(?:cabling|wiring|pulls?|cables?|drops?|pre[ -]?wire)\b.{0,25}\b(?:optional|not now|by others|deferred|excluded)\b/i;
  if (!deferredPull.test(c) && !existing.test(c) && !noNewPull.some((pattern) => pattern.test(c))) return false;
  // Avoid extending a display/shade-specific exclusion to every network device.
  if (
    nonNetwork.test(c) &&
    !apMention.test(c) &&
    !cameraMention.test(c) &&
    !/\b(?:all (?:wiring|cabling|drops)|no new wiring (?:at all|including)|anywhere|entire (?:house|home)|whole[ -]house)\b/i.test(
      c,
    )
  )
    return false;
  if (/\b(?:not pre[ -]?wired|no existing wiring|can(?:not|['’]t) (?:reuse|use) (?:the )?existing)\b/i.test(c))
    return false;
  return (
    deferredPull.test(c) ||
    delegated.test(c) ||
    !uncertainAccess.test(c) ||
    /\b(?:skip|no new|without|cancel|exclude)\b/i.test(c)
  );
}

export const networkCamera =
  /\b(?:cameras?|(?:unifi|ubiquiti) g[3-9] (?:pro )?(?:turret|dome|bullet|flex|entry|180))\b/i;

function provisionNetwork(
  verified: PrewireRoute[],
  devices: DraftLine[],
  text: string,
  ask: (q: string) => void,
): Route[] {
  const candidates = devices.filter(
    (l) =>
      Number.isSafeInteger(l.quantity) &&
      l.quantity > 0 &&
      !/\b(?:mesh|battery|wireless uplink|bridge|extender|repeater|injector|skins?|sleeves?|replacement|spare)\b/i.test(
        l.name,
      ) &&
      !/\b(?:reuse|existing|replace|future|optional|excluded|spare|by others|supply only)\b/i.test(l.note),
  );
  if (!candidates.length) return verified;
  const known = verified.filter((r) => networkRoute(r) && !dedicatedOutlet(r));
  const isComplete = (r: Route) => r.status === 'new' && !!r.locations && !!r.cablesPerLocation;
  const allocated = known.filter((r) => isComplete(r) || r.status === 'reuse' || r.status === 'others');
  const slots = candidates.map((d) => ({
    room: d.room,
    key: roomKey(d.room),
    endpoint: networkCamera.test(d.name) ? ('camera' as const) : ('ap' as const),
    left: d.quantity,
  }));
  const compatible = (r: Route, kind: string) => r.endpoint === kind || r.endpoint === 'data' || r.endpoint === 'other';
  // Reconcile specific rooms first. A general count may cover any remaining
  // locations. Don't stack endpoint estimates on top of counted pulls.
  for (const r of allocated.sort((a, b) => Number(!!b.room) - Number(!!a.room))) {
    const possible = slots.filter((d) => compatible(r, d.endpoint));
    const local = possible.filter((d) => d.key && d.key === roomKey(r.room));
    // Suppress only the matching routes for a room-specific exclusion.
    // A data outlet rejected in a different room consumes no device slots.
    if (!local.length && (r.status === 'reuse' || r.status === 'others') && r.endpoint === 'data') {
      if (nonNetwork.test(routeText(r)) && !apMention.test(routeText(r)) && !cameraMention.test(routeText(r))) continue;
      if (
        r.room &&
        !/\b(?:all|network|throughout|site|entire|house|home|everywhere|unspecified|general|project|building)\b/i.test(
          r.room,
        ) &&
        !/\b(?:all|no new|by others|electrician|entire|throughout)\b/i.test(r.evidence)
      )
        continue;
    }
    // An uncounted camera exclusion should not consume the AP allowance.
    if (!local.length && !r.locations && r.endpoint === 'other') return verified;
    let count = r.locations ?? Infinity;
    for (const d of local.length ? local : possible) {
      const n = Math.min(d.left, count);
      d.left -= n;
      count -= n;
    }
  }
  if (!slots.some((d) => d.left)) return verified;
  const clauses = text
    .split(
      /(?<=[.!?;\n])|\b(?:but|however)\b|\band (?=(?:the |our )?(?:electrician|builder|owner|contractor|protech) )/i,
    )
    .filter((s) => s.trim())
    .map((sentence) => ({
      sentence,
      key: ' ' + roomKey(sentence) + ' ',
    }));
  const mentions = (s: string, key: string) => key.length > 2 && s.includes(' ' + key + ' ');
  const conflicts = clauses.filter((c, index) => {
    // "No cable" in answer to a television-service question doesn't
    // supersede a separate agreement to wire the building.
    if (
      /\bno cable[.!]?\s*$/i.test(c.sentence) &&
      /\b(?:streaming|satellite|cable (?:tv|service|provider))\b/i.test(
        clauses
          .slice(Math.max(0, index - 2), index)
          .map((s) => s.sentence)
          .join(' '),
      )
    )
      return false;
    // Skipping workstation outlets does not relinquish the AP or camera
    // wiring. A blanket instruction or a named device still applies.
    const deviceScope =
      apMention.test(c.sentence) ||
      cameraMention.test(c.sentence) ||
      /\b(?:all (?:the )?(?:wiring|cables?|drops?|runs?)|anywhere|entire|whole)\b/i.test(c.sentence)
        ? c.sentence
        : c.sentence
            .split(/,|\band\b/i)
            .filter((s) => !workstationWithdrawal(s).length)
            .join(' ');
    return noPull(deviceScope);
  });
  // A customer may confirm existing drops while walking the site, without
  // saying "reuse". Scope that confirmation to the named device family.
  const existingDrops =
    /\b(?:there(?:['’]s| are)|you have|we have|already (?:ran|pulled)) (?:the |existing |ethernet |ceiling |data )*(?:cables?|drops?|wiring|lines?) (?:for|to) (?:the |your )?(?:access points?|w?aps?|cameras?|doorbells?)\b/i;
  for (let index = 0; index < clauses.length; index++) {
    const c = clauses[index];
    if (
      existingDrops.test(c.sentence) &&
      !uncertainAccess.test(c.sentence) &&
      !/\b(?:if|unless|assuming|need new)\b/i.test(c.sentence)
    )
      conflicts.push(c);
    if (!/\b(?:have|got) (?:the |existing )?(?:drops|cables|wiring) for (?:those|them)\b/i.test(c.sentence)) continue;
    const context = clauses
      .slice(Math.max(0, index - 3), index)
      .map((v) => v.sentence)
      .join(' ');
    const reply = clauses
      .slice(index + 1, index + 4)
      .map((v) => v.sentence)
      .join(' ');
    if (
      !/\b(?:yes|yep|there(?:['’]s| are) (?:only )?(?:one|two|three|four|\d+)|i know where)\b/i.test(reply) ||
      /\b(?:not sure|no|none|unsure)\b/i.test(reply)
    )
      continue;
    if (apMention.test(context) !== cameraMention.test(context)) conflicts.push({ ...c, sentence: context });
  }
  const excluded = new Set<(typeof slots)[number]>();
  for (const clause of conflicts) {
    // Counted reuse or delegated pulls have already consumed their slots.
    if (
      allocated.some(
        (r) =>
          (r.status === 'reuse' || r.status === 'others') &&
          r.locations &&
          r.evidence &&
          clause.sentence.includes(r.evidence.replace(/[.!?]$/, '')),
      )
    )
      continue;
    const ap = apMention.test(clause.sentence);
    const camera = cameraMention.test(clause.sentence);
    const affected = slots.filter((d) => ap === camera || (ap ? d.endpoint === 'ap' : d.endpoint === 'camera'));
    const named = slots.filter((d) => mentions(clause.key, d.key));
    for (const d of affected) if (!named.length || named.includes(d)) excluded.add(d);
  }
  const partial = known.filter((r) => !allocated.includes(r));
  const defaultAccess = site(text);
  const cut = (s: string) => cuts.test(s) && !/\b(?:without|no|avoid) (?:any )?(?:access |drywall )?cut/i.test(s);
  const matches = (key: string) =>
    clauses
      .filter((c) => mentions(c.key, key))
      .map((c) => c.sentence)
      .join(' ');
  const additions: Route[] = [];
  for (const d of slots) {
    if (!d.left || excluded.has(d)) continue;
    // An unnamed line cannot be reconciled to separately named ownership or route evidence.
    if (!d.key && known.some((r) => !!r.room)) continue;
    const route = partial.find((r) => compatible(r, d.endpoint) && d.key && roomKey(r.room) === d.key);
    // A disputed, terminated AP lead needs inspection. Don't price a
    // replacement just because its ownership or usability is unresolved.
    const inspected = partial.some(
      (r) => r.status === 'unknown' && r.endpoint === d.endpoint && roomKey(r.room) === d.key && terminatedDrop(r),
    );
    if (inspected || (route && noPull(route.evidence))) {
      excluded.add(d);
      continue;
    }
    const local = matches(d.key);
    const localAccess = site(local);
    const access =
      route && route.access !== 'unknown' ? route.access : localAccess !== 'unknown' ? localAccess : defaultAccess;
    const context = local || text;
    additions.push({
      endpoint: d.endpoint,
      room: d.room,
      path: route?.path ?? '',
      status: 'new',
      provisional: true,
      locations: d.left,
      cablesPerLocation: (route?.status === 'new' && route.cablesPerLocation) || 1,
      access,
      transition: route?.transition || transition.test(context),
      cuts: route?.cuts || cut(context),
    });
  }
  if (excluded.size) {
    const rooms = [...new Set([...excluded].map((d) => d.room).filter(Boolean))].slice(0, 4);
    ask(
      'Confirm excluded cable routes' +
        (rooms.length ? ' in ' + rooms.join(', ') : '') +
        '. Verify reuse, deferrals and work by others before pricing any additional pulls.',
    );
  }
  if (!additions.length) return verified;
  ask(
    'Confirm provisional network wiring. Verify cable counts per device, access and who pulls each route. Remove allowances for reused wiring or work by others.',
  );
  return [...verified, ...additions];
}

// Provisional crew hours. Retain the original single-drop tiers. Split out
// the common pull, the final branch and the finish work so bundles do not
// repeat the entire pull. Every cable still needs two ends labeled and tested.
const tiers: Record<Access, number> = {
  open: 0.6,
  attic: 0.85,
  basement: 0.85,
  unknown: 0.85,
  finished: 1.15,
  blocked: 1.15,
};
const label: Record<Access, string> = {
  open: 'open framing',
  attic: 'attic access',
  basement: 'basement access',
  unknown: 'unconfirmed access',
  finished: 'finished surfaces',
  blocked: 'restricted access',
};
const cableFinish = 0.25;
const finalBranch = 0.15;
const round = (n: number) => Math.round(n * 100) / 100;

// An installed passive speaker in open framing needs a connection only
// when we actually own the low-voltage rough-in. Count catalog pairs as
// two positions. Never replace an explicit route or a trade's work.
function audioRoutes(plan: DraftPlan, routes: Route[], text: string, ask: (q: string) => void) {
  const clauses = text.split(/(?<=[.!?;\n])/);
  const ownsRoughIn =
    /\b(?:we['’]re|we are|we['’]ll be|protech is) (?:doing|running|pulling) all (?:of )?the (?:low[ -]voltage|speaker (?:wire|cables?)|wiring|cabling)\b/i;
  if (
    site(text) !== 'open' ||
    !clauses.some((s) => ownsRoughIn.test(s) && !/\?|\b(?:if|unless|not|maybe|later|could|might|other job)\b/i.test(s))
  )
    return routes;
  const additions: Route[] = [];
  const rooms = new Map<string, number>();
  for (const l of plan.lines) {
    if (
      !l.room ||
      !Number.isSafeInteger(l.quantity) ||
      l.quantity <= 0 ||
      !/\b(?:in[ -]wall|ceiling|architectural|passive|theat(?:er|re))\b/i.test(l.name) ||
      !/\b(?:loud)?speakers?\b/i.test(l.name) ||
      /\b(?:wireless|powered|active|bluetooth|bracket|grille|ring|cover|wire|cable|kit|mount|soundbar|stand|amplifier|subwoofer)s?\b/i.test(
        l.name,
      ) ||
      /\b(?:reuse|existing|replace|future|optional|excluded|spare|by others|supply only)\b/i.test(l.note)
    )
      continue;
    const n = l.quantity * (/\bpair\b/i.test(l.name + ' ' + l.model) ? 2 : 1);
    rooms.set(l.room, (rooms.get(l.room) ?? 0) + n);
  }
  const exclusions = clauses
    .filter(
      (s) =>
        /\b(?:speakers?|audio)\b/i.test(s) &&
        /\b(?:wires?|wiring|cables?|cabling|pulls?|runs?|lines?)\b/i.test(s) &&
        (/\b(?:existing|reuse|no|skip|omit|cancel|remove|exclude|hold off|decline|defer(?:red)?|optional|not (?:now|yet)|by others|don['’]t|do not)\b/i.test(
          s,
        ) ||
          (!s.trim().endsWith('?') &&
            (/\b(?:already|electrician|builder|contractor)\b/i.test(s) ||
              (/\blater\b/i.test(s) && !/\b(?:now|today)\b/i.test(s))))),
    )
    .map((s) => [...rooms.keys()].filter((name) => (' ' + roomKey(s) + ' ').includes(' ' + roomKey(name) + ' ')));
  for (const [room, n] of rooms) {
    const local = routes.filter(
      (r) => r.endpoint === 'speaker' && (roomKey(r.room) === roomKey(room) || matchesRouteRoom(r, room)),
    );
    if (
      !local.length ||
      local.some((r) => r.status !== 'unknown') ||
      routes.some((r) => r.endpoint === 'speaker' && !r.room) ||
      exclusions.some((affected) => !affected.length || affected.includes(room))
    )
      continue;
    additions.push({
      room,
      endpoint: 'speaker',
      status: 'new',
      provisional: true,
      locations: n,
      cablesPerLocation: 1,
      path: '',
      access: 'open',
      transition: false,
      cuts: false,
    });
  }
  if (!additions.length) return routes;
  ask(
    'Verify the provisional passive speaker wiring against the room layout and amplifier channels. Confirm individual home runs, shared paths and cable type.',
  );
  return [...routes, ...additions];
}

export function plannedRoutes(
  plan: DraftPlan,
  transcript: string,
  devices: DraftLine[],
  ask: (q: string) => void,
): Route[] {
  const text = transcript.trim() || (plan.prewire === undefined ? plan.scope : '');
  if (plan.prewire === undefined) return inferredRoutes(plan, text, devices, plan.lines.filter(bulkWire), ask);
  return audioRoutes(plan, provisionNetwork(plan.prewire, devices, text, ask), text, ask);
}

/** Cable demand is measured at destinations. Wire packaging/footage is a separate decision. */
export function routeDemand(routes: Route[]) {
  let networkRuns = 0,
    shadeRuns = 0,
    provisional = false;
  for (const r of routes) {
    if (r.status !== 'new' || !r.locations || !r.cablesPerLocation) continue;
    const wires = r.locations * r.cablesPerLocation;
    if (!Number.isSafeInteger(wires) || wires <= 0) continue;
    const type = routeCableType(r);
    if (type === 'shade') shadeRuns += wires;
    else if (type === 'data') networkRuns += wires;
    else continue;
    provisional ||= !!r.provisional;
  }
  return { networkRuns, shadeRuns, provisional };
}

// Reusing a tested jack is free of pull labor. Finishing an unterminated
// cable is different. Keep a local link to both the retained route and a
// commitment to terminate it, especially in a mixed new/existing job.
function existingFinish(routes: Route[], transcript: string) {
  const sentences = transcript.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
  const counted = new Set<string>();
  let wires = 0,
    moved = 0;
  for (const r of routes) {
    if (r.status !== 'reuse' || !r.locations || !r.cablesPerLocation || !r.evidence || routeCableType(r) !== 'data')
      continue;
    const index = sentences.findIndex((s) => s.includes(r.evidence!) || (r.evidence!.includes(s) && s.length >= 20));
    if (index < 0) continue;
    const nearby = sentences.slice(Math.max(0, index - 2), index + 5);
    const committed = nearby.some(
      (s) =>
        /\b(?:re-?terminate|terminate|put (?:new |the )?ends on|get (?:the )?ends on|fit (?:new )?(?:ends|jacks))\b/i.test(
          s,
        ) &&
        /\b(?:existing|old|retained|those|these|both|each|them|reuse|already)\b/i.test(s) &&
        !/\?|\b(?:if|no|not|don['’]t|won['’]t|maybe|might|could|later|by others|electrician|builder|owner|contractor|new runs?)\b/i.test(
          s,
        ),
    );
    const key = roomKey(r.room) + ':' + r.endpoint;
    if (!committed || counted.has(key)) continue;
    counted.add(key);
    wires += r.locations * r.cablesPerLocation;
    if (/\b(?:move|shift|relocate|reposition|bring (?:the |that )?(?:other )?one)\b/i.test(r.evidence))
      moved += r.locations;
  }
  const hours = round(wires * cableFinish + moved * finalBranch);
  return {
    hours,
    basis: wires
      ? hours +
        ' provisional crew h for finishing, labeling and testing ' +
        wires +
        ' existing cable' +
        (wires === 1 ? '' : 's') +
        (moved ? ' including repositioning slack' : '') +
        '. No replacement pull included.'
      : '',
  };
}

export function wiringAssumption(provisional: number, inferredNetwork: boolean, shadeRuns: number) {
  const shadeAssumption = shadeRuns
    ? ' The wiring estimate includes ' +
      shadeRuns +
      ' dedicated shade runs. Confirm locations and cable type with the shade installer.'
    : '';
  return (
    'Provisional wiring allowance for ' +
    provisional +
    ' cable' +
    (provisional === 1 ? '' : 's') +
    (inferredNetwork
      ? '. This assumes one new cable per uncovered wired network device unless a different count was specified. Verify access, cable counts and who supplies each run before approval. Existing or separately provided wiring may reduce this allowance.'
      : '. For confirmed pulls with incomplete counts, allow one shared path per destination group or one cable per explicitly requested wired location. Confirm routes and quantities before presentation.') +
    shadeAssumption
  );
}

export function prewireAllowance(
  plan: DraftPlan,
  history: EstimateHistory,
  transcript: string,
  devices: DraftLine[],
  ask: (q: string) => void,
) {
  plan.assumptions = plan.assumptions.filter((a) => !a.startsWith('Provisional wiring allowance for '));
  const materials = plan.lines.filter(bulkWire);
  // Keep legacy plans on their original material-aware path.
  const inferred = plan.prewire === undefined;
  const routes = plannedRoutes(plan, transcript, devices, ask);
  const retained = existingFinish(routes, transcript);
  if (retained.hours)
    ask('Verify existing cable condition and termination labor. Get approval before replacing a failed run.');
  const { shadeRuns } = routeDemand(routes);
  let shadeHours = 0;
  const inferredNetwork = routes.some((r) => r.provisional && !r.evidence && networkRoute(r));
  const segments = new Map<string, number>();
  const detail: string[] = [];
  let provisional = 0,
    runs = 0,
    locations = 0,
    dataLocations = 0,
    cutsPossible = false,
    newRuns = false;
  const network = routes.every((r) => r.endpoint === 'ap' || r.endpoint === 'camera');
  // Network carries common trunk time. Shade control gets only the additional
  // branch and finish on a shared route, plus any incremental access cost.
  for (const r of [...routes].sort((a, b) => Number(shadeRoute(a)) - Number(shadeRoute(b)))) {
    if (r.status === 'unknown' && (!inferredNetwork || !networkRoute(r)))
      ask('Confirm responsibility and quantities for unresolved wiring before pricing those drops.');
    if (r.status !== 'new') continue;
    newRuns = true;
    const access = r.access === 'unknown' && r.provisional ? site(transcript) : r.access;
    cutsPossible ||= r.cuts || access !== 'open';
    if (
      !r.locations ||
      !Number.isSafeInteger(r.locations) ||
      r.locations < 1 ||
      !r.cablesPerLocation ||
      !Number.isSafeInteger(r.cablesPerLocation) ||
      r.cablesPerLocation < 1
    ) {
      if (!inferredNetwork || !networkRoute(r))
        ask('Confirm the location count and cables per location. This route has no wiring allowance yet.');
      continue;
    }
    const n = r.locations;
    const wires = n * r.cablesPerLocation;
    const rate = r.cuts || (r.transition && access !== 'open') ? tiers.finished : tiers[access];
    const shared = r.path.trim().toLowerCase();
    // Charge a shared path once at its most difficult confirmed access level.
    const trunk = round(rate - cableFinish - finalBranch);
    const key = shared ? 'shared:' + shared : 'route:' + detail.length;
    const prior = segments.get(key) ?? 0;
    const current = Math.max(prior, shared ? trunk : n * trunk);
    segments.set(key, current);
    if (shadeRoute(r)) shadeHours += current - prior + n * finalBranch + wires * cableFinish;
    if (r.provisional) provisional += wires;
    runs += wires;
    locations += n;
    if (routeCableType(r) === 'data') dataLocations += n;
    const flags = [
      label[access],
      r.provisional ? 'provisional minimum' : '',
      r.transition ? 'floor or ceiling transition' : '',
      r.cuts ? 'access cuts' : '',
      shared ? 'shared pull' : '',
    ].filter(Boolean);
    detail.push((r.room ? r.room + ' ' : '') + n + ' × ' + r.cablesPerLocation + ' (' + flags.join(', ') + ')');
  }
  if (!runs)
    return {
      target: retained.hours,
      shadeHours: 0,
      basis: retained.basis,
      newRuns,
      cutsPossible,
      runs: 0,
      provisional: 0,
      materials,
    };
  const pathHours = round([...segments.values()].reduce((a, b) => a + b, 0));
  const branches = round(locations * finalBranch);
  const finish = round(runs * cableFinish);
  let target = round(pathHours + branches + finish);
  const sample = history.wiring;
  // Historic per-run pricing does not describe shared paths, mixed ownership
  // or additional cables. Apply only to comparable basic network pulls.
  const simple =
    !provisional &&
    network &&
    routes.length === 1 &&
    !routes[0].path &&
    !routes[0].cuts &&
    !routes[0].transition &&
    runs === locations &&
    runs === devices.reduce((sum, d) => sum + d.quantity, 0) &&
    !['attic', 'basement', 'blocked'].includes(routes[0].access);
  const baseline = target / runs;
  let basis =
    runs +
    (inferred ? ' assumed' : '') +
    (network ? ' network' : '') +
    ' run' +
    (runs === 1 ? '' : 's') +
    ' across ' +
    locations +
    ' location' +
    (locations === 1 ? '' : 's') +
    '. ';
  if (
    simple &&
    sample &&
    sample.samples >= 2 &&
    sample.high <= sample.low * 2 &&
    sample.median >= baseline / 2 &&
    sample.median <= baseline * 2
  ) {
    target = round(runs * sample.median);
    basis += sample.median + ' crew h per run, median of ' + sample.samples + ' comparable accepted proposals. ';
  } else {
    basis +=
      'Provisional crew hours include ' +
      pathHours +
      ' for paths, ' +
      branches +
      ' for branches and ' +
      finish +
      ' for termination, labeling and testing. ';
  }
  if (shadeRuns) {
    basis +=
      shadeRuns + ' dedicated shade runs (' + round(shadeHours) + ' crew h) included separately from network runs. ';
  }
  basis += detail.join('. ') + '.';
  if (retained.hours) {
    target = round(target + retained.hours);
    basis += ' ' + retained.basis;
  }
  // Allow access on a separate trim visit when we explicitly own both
  // phases. Do not repeat the cable finish, device setup or travel.
  const work = transcript
    .split(/(?<=[.!?;\n])/)
    .filter(
      (s) => !/\?|\b(?:maybe|might|if|unless|not|won['’]t|don['’]t|by others|electrician|builder|owner)\b/i.test(s),
    );
  const trim =
    dataLocations &&
    work.some((s) =>
      /\b(?:return|come back|back to finish)\b.{0,65}\b(?:jacks?|wall plates?|plates|terminat\w*)\b/i.test(s),
    );
  const record =
    work.some((s) =>
      /\b(?:take|give|provide|get|send)\b.{0,35}\b(?:pictures?|photos?|measurements?)\b.{0,50}\b(?:close|cover|seal|measurements?|locations?|wires?|cables?)\b/i.test(
        s,
      ),
    ) && work.some((s) => /\b(?:map|measurements?|dimensions?|locations and the numbers)\b/i.test(s));
  const staged =
    dataLocations === 1 &&
    locations === 1 &&
    work.some(
      (s) =>
        /\b(?:we|i)(?:['’]ll| will)\b.{0,24}\b(?:pull|run|fish)\b.{0,70}\b(?:return|come back)\b.{0,25}\bafter (?:the )?(?:drywall|sheetrock|painting)\b/i.test(
          s,
        ) &&
        /\b(?:terminat\w*|jacks?|wall plates?)\b/i.test(s) &&
        !/\b(?:possibly|could|optional|cancel|never|no|without|skip|defer|instead)\b/i.test(s),
    );
  if (trim && (record || staged)) {
    const documentation = record ? round(locations * 0.1) : 0;
    const finishAccess = round(dataLocations * finalBranch);
    target = round(target + documentation + finishAccess);
    basis +=
      ' Allow ' +
      (documentation ? documentation + ' crew h for measured location records and photos, plus ' : '') +
      finishAccess +
      ' crew h for returning to the data locations for trim. Termination and testing are included once.';
    if (record) ask('Verify the concealed wiring record, trim visit and site access before closing the walls.');
  }
  if (
    work.some((s) =>
      /\b(?:we|i)(?:['’]ll| will| are|['’]re)\b.{0,60}\b(?:bury|buried|dig|trench\w*|backfill)\b/i.test(s),
    )
  ) {
    // An installer's spoken range is review evidence, not a rate, a labor
    // line or a second charge. Do not echo any free-form transcript text.
    const range = work
      .filter((s) => /\b(?:bury|buried|dig|trench\w*|backfill)\b/i.test(s))
      .map((s) => new RegExp('\\b(' + count + ' (?:to|or) ' + count + ') (?:crew[- ]?)?hours?\\b', 'i').exec(s))
      .find((m) => m && number(m[2]) > 0 && number(m[2]) <= number(m[3]) && number(m[3]) <= 40);
    ask(
      'Confirm labor coverage for trenching, utility clearance, surface protection and restoration. The wiring allowance covers cable work only. ' +
        (range
          ? 'Review the spoken range of ' +
            number(range[2]) +
            ' to ' +
            number(range[3]) +
            ' crew hours for overlap with the pull.'
          : 'Reconcile any combined site estimate before adding excavation hours.'),
    );
    basis += ' Excavation and restoration need a separate labor review. Avoid charging twice for the cable pull.';
  }
  if (provisional) {
    const assumption = wiringAssumption(provisional, inferredNetwork, shadeRuns);
    basis += ' ' + assumption;
    if (!plan.assumptions.includes(assumption)) plan.assumptions.push(assumption);
  }
  if (runs > locations)
    basis +=
      ' Each extra cable pulled to the same location adds 15 minutes for handling, terminating both ends, labeling and testing.';
  ask(
    'Verify the ' +
      runs +
      ' new cable run' +
      (runs === 1 ? '' : 's') +
      ', shared pulls, access and terminations before presentation.',
  );
  return { target, shadeHours: round(shadeHours), basis, newRuns, cutsPossible, runs, provisional, materials };
}
