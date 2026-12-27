import { networkHandoff } from './prewire-handoff';
import { isBulkWire, networkCable } from '@shared/proposals/bulk-wire';
import { hardwareFor } from '@shared/network-hardware';
import { localPowerCamera } from '@shared/network-coverage';
import type { EstimateHistory } from '@shared/estimating';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { changedWire } from './prewire-review';
import { terminatedDrop, workstationWithdrawal } from './prewire-commitments';
import { completedNetworkFeeds, observedNetworkFeeds } from './prewire-confirmed';
import { matchesRouteRoom } from './prewire-locations';
import { distributedPull, openingMinutes, passedFeed, testedFeeds, verifiedFinish } from './prewire-bundle';
import { pullSchedule, recordedProof, splitPair } from './prewire-schedule';
import { surfaceAccess } from './prewire-surface';
import { unresolvedFeed } from './prewire-evidence-locations';

type Part = Pick<DraftLine, 'name' | 'category' | 'quantity'> & Partial<Pick<DraftLine, 'sku' | 'model'>>;
type Route = Omit<PrewireRoute, 'evidence'> & { evidence?: string };
type Access = Route['access'];

export { networkCable };
const shade = /\b(?:shades?|curtains?|blinds?|drapes?|qsc-m)\b/i;
export const bulkWire = (line: Part) => isBulkWire(line);
export const networkStock = (line: Part) =>
  bulkWire(line) && networkCable.test([line.name, line.category, line.sku, line.model].join(' '));
export const shadeCable = (line: Part) => shade.test([line.name, line.sku, line.model].join(' ')) && bulkWire(line);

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
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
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
    .split(/(?<=[.!?;\n])/)
    .filter((s) => !/\?|\b(?:if|typically|hypothetically|for example|on other jobs|at (?:our|the) (?:old|last) (?:job|house)|(?:not|isn['’]t) (?:a )?(?:new construction|new build))\b/i.test(s))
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
  const data = materials.some(networkStock);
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
  /\b(?:shades?|curtains?|blinds?|drapes?|speakers?|subwoofers?|receiver|coax|hdmi|electrical wiring|(?:mains|line[ -]voltage) connections?|volume control (?:cable|wire)|alarm wiring|televisions?|tvs?|displays?|power (?:wire|lead|cable)|(?:provider|internet) service|their line)\b/i;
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
    /\b(?:tvs?|displays?|screens?|desks?|registers?|computers?|printers?|workstations?|consoles?|processors?|jacks?|network (?:ports?|cords?))\b/i.test(
      routeText(r),
    ) &&
    !apMention.test(r.evidence ?? '') &&
    !cameraMention.test(r.evidence ?? ''));

export const roomKey = (room: string) =>
  room
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const uncertainAccess =
  /\b(?:not sure|unknown|check (?:if|whether)|unclear|might|may|possibly|unsure|don['’]t know|do not know|verify (?:whether|if)|whether)\b|\?/i;
const delegated = /\b(?:electrician|contractor|builder|owner|customer|client|homeowner|by others)\b/i;
const noNewPull = [
  /\b(?:do not|don['’]t|won['’]t|never) (?:add|run|pull|fish|install|supply|extend) (?:any |more |additional |extra |new |network |camera |data |ethernet )*wires?\b/i,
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
    // "Owner: Your network team will run..." identifies the addressee.
    // The speaker label by itself does not assign the pull to the owner.
    .replace(/^\s*(?:owner|client|customer|homeowner):\s+(?=your (?:network |cabling |it )?(?:crew|team|installer)\b)/i, '')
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

// Some catalog titles only state the finish. Resolve the exact device
// identity without treating a mount containing its model as the device.
export function networkFamily(line: Part) {
  for (const text of [line.sku, line.model, line.name]) {
    if (!text) continue;
    const device = hardwareFor(text) ?? hardwareFor(text.trim().replace(/\s+/g, '-'));
    if (!device) continue;
    if (device.kind === 'switch') return 'switch';
    if (device.kind === 'gateway') return 'router';
    if (device.sku.startsWith('UVC-')) return 'camera';
    if (/^(?:U[67]|E7|UAP|AN-\d+-AP)\b/.test(device.sku)) return 'access point';
    return;
  }
}
export const cameraEndpoint = (line: Part) =>
  !localPowerCamera(line.sku || line.model) && (networkCamera.test(line.name) || networkFamily(line) === 'camera');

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
    endpoint: cameraEndpoint(d) ? ('camera' as const) : ('ap' as const),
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
  const { safe } = recordedProof(text);
  const handoff = networkHandoff(safe);
  if (handoff) {
    if (handoff.status === 'unknown' && !verified.some(r => r.status === 'unknown'))
      ask('Confirm responsibility for any additional network cable runs before pricing them.');
    return verified;
  }
  const completed = completedNetworkFeeds(text, verified, slots);
  observedNetworkFeeds(safe, verified, slots);
  for (const slot of slots) if (completed.has(slot.endpoint)) slot.left = 0;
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
  const roomSpecific = slots.some(d => clauses.some(c => mentions(c.key, d.key)));
  const additions: Route[] = [];
  for (const d of slots) {
    if (!d.left || excluded.has(d)) continue;
    // An unnamed line cannot be reconciled to separately named ownership or route evidence.
    if (!d.key && known.some((r) => !!r.room)) continue;
    const route = partial.find((r) => compatible(r, d.endpoint) && d.key && roomKey(r.room) === d.key);
    // Disputed feeds and material-only references need inspection. Don't
    // price a replacement just because ownership or usability is unclear.
    const inspected = partial.some(
      (r) => r.status === 'unknown' && r.endpoint === d.endpoint && roomKey(r.room) === d.key &&
        (terminatedDrop(r) || unresolvedFeed(r.evidence) || passedFeed.test(r.evidence)),
    );
    if (inspected || (route && (noPull(route.evidence) || testedFeeds(route.evidence, d.endpoint)))) {
      excluded.add(d);
      continue;
    }
    const local = matches(d.key);
    const localAccess = site(local);
    const access =
      route && route.access !== 'unknown' ? route.access : localAccess !== 'unknown' ? localAccess : defaultAccess;
    const context = local || (roomSpecific ? '' : text);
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
  // Stored routes can bypass extraction. Count an exact repeat of a
  // quoted pull once, preserving separate rooms, paths and cable types.
  const seen = new Set<string>();
  const routes = plan.prewire.filter((r) => {
    if (r.status !== 'new' || !r.evidence || r.provisional) return true;
    const key = JSON.stringify([
      roomKey(r.room), r.endpoint, r.path.trim().toLowerCase(), r.locations, r.cablesPerLocation,
      r.transition, r.access, r.cuts, r.evidence.trim(),
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // A reversal in a redacted sentence must not immediately reappear as
  // an inferred drop on each endpoint. Keep verified unrelated routes.
  if (plan.openQuestions?.includes(changedWire)) return routes;
  return audioRoutes(plan, provisionNetwork(routes, devices, text, ask), text, ask);
}

// A shared outlet can include coax. Count all cables for the pull, but
// only Ethernet for Cat stock and credits against data-jack termination.
function dataConductors(r: Route) {
  const mixed = r.evidence && distributedPull(r.evidence);
  const n = r.locations ?? 0;
  return n * (mixed && mixed.locations === n && mixed.cablesPerLocation === r.cablesPerLocation
    ? mixed.data : r.cablesPerLocation ?? 0);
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
    else if (type === 'data') networkRuns += dataConductors(r);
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
  const finishes = new Map<string, number>();
  const byRoom = new Map<string, number>();
  let wires = 0,
    delegated = 0,
    moved = 0;
  const retainedFinish = (evidence: string) => {
    const index = sentences.findIndex((s) => s.includes(evidence) || (evidence.includes(s) && s.length >= 20));
    if (index < 0) return false;
    const nearby = sentences.slice(Math.max(0, index - 2), index + 5);
    return nearby.some(
      (s) =>
        /\b(?:re-?terminate|terminate|put (?:new |the )?ends on|get (?:the )?ends on|fit (?:new )?(?:ends|jacks))\b/i.test(
          s,
        ) &&
        /\b(?:existing|old|retained|those|these|both|each|them|reuse|already)\b/i.test(s) &&
        !/\?|\b(?:if|no|not|don['’]t|won['’]t|maybe|might|could|later|by others|electrician|builder|owner|contractor|new runs?)\b/i.test(
          s,
        ),
    );
  };
  for (const r of routes) {
    if (!r.locations || !r.cablesPerLocation || !r.evidence || routeCableType(r) !== 'data') continue;
    // A subcontracted pull never implies a ProTech trim visit. Require a
    // separate, confirmed handoff for these specific cables.
    const byOthers = r.status === 'others' && verifiedFinish({ ...r, evidence: r.evidence }, transcript);
    if (!byOthers && !(r.status === 'reuse' && retainedFinish(r.evidence))) continue;
    const area = roomKey(r.room);
    const key = area + ':' + r.endpoint;
    const quantity = r.locations * r.cablesPerLocation;
    if (counted.has(key) || !Number.isSafeInteger(quantity) || quantity <= 0) continue;
    counted.add(key);
    const moves = !byOthers && /\b(?:move|shift|relocate|reposition|bring (?:the |that )?(?:other )?one)\b/i.test(r.evidence)
      ? r.locations : 0;
    if (byOthers) delegated += quantity;
    wires += quantity;
    moved += moves;
    finishes.set(area, (finishes.get(area) ?? 0) + quantity * cableFinish);
    byRoom.set(area, (byRoom.get(area) ?? 0) + quantity * cableFinish + moves * finalBranch);
  }
  const hours = round(wires * cableFinish + moved * finalBranch);
  return {
    finishes, byRoom, delegated,
    hours,
    basis: wires
      ? hours +
        ' provisional crew h for finishing, labeling and testing ' +
        wires +
        (delegated ? ' cable' : ' existing cable') +
        (wires === 1 ? '' : 's') +
        (delegated ? ' (' + delegated + ' pulled by others)' : '') +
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

// Revisiting a closed wall is separate from putting the ends on the wire.
// Keep the physical destination as the unit, including on a shared path.
function stagedWork(plan: DraftPlan, routes: Route[], transcript: string) {
  const returns = new Map<string, number>();
  const records = new Map<string, number>();
  const visit = /\b(?:return|come back|be back|separate visit|second visit|trim visit)\b/i;
  if (!visit.test(transcript)) return { returns, records };
  // A finished retrofit can require a second visit after the owner's
  // repairs. Apply the same physical trim increment as an open-wall job.
  if (routes.length === 1 && routes[0].cuts && splitPair(routes[0], recordedProof(transcript))) {
    returns.set(roomKey(routes[0].room), finalBranch);
    return { returns, records };
  }
  const finish = /\b(?:jacks?|plates?|faceplates?|keystones?|terminat\w*|punch[ -]?down)\b/i;
  const later = /\b(?:(?:after|once|when)\b.{0,35}\b(?:drywall|sheetrock|paint(?:ing|ed)?|walls? (?:close|are closed|are up))|(?:separate|second) visit)\b/i;
  const photo = /\b(?:(?:take|give|send|provide|record|get)\b.{0,40}\b(?:pictures?|photos?)|photograph)\b/i;
  const measure = /\b(?:measure|measured|measurements?|dimensions?|locations and the numbers)\b/i;
  const concealed = /\b(?:concealed|behind|before\b.{0,45}\b(?:close|cover|seal|drywall|sheetrock)|wire locations?)\b/i;
  const assigned = /\b(?:(?:we|i)(?:['’]ll| will| are going to| am going to)|protech(?: will| to)|our (?:crew|team) will)\b/i;
  const withdrawn = /\b(?:cancel|skip|omit|defer|instead|hold off|no|never|not|won['’]t|don['’]t|by others|(?:builder|electrician|owner|contractor|client|someone else) (?:will|is going to|handles?|return|come back|to))\b/i;
  const uncertain = /\?|\b(?:maybe|might|could|possibly|optional|if|unless|should|unsure|pending|tentative|except|some of|one of|selected)\b/i;
  const sameDay = /\b(?:after lunch|today|this (?:afternoon|morning|evening)|same (?:day|visit|trip))\b/i;
  // A single-route conversation can refer back to "the jacks". A
  // different named destination must not inherit that same permission.
  const plainFinish = /\b(?:for|fit|install|add|terminate|punch down|put (?:on|in)) (?:the |both |all |those |these |our |your |wall |data |network )*(?:jacks?|plates?|keystones?|ends?|runs?|cables?)(?: (?:there|and (?:label and )?test(?: (?:both |all )?(?:runs?|ends?|cables?))?))?[.!;]?$/i;
  const targetRooms = [...new Set([...plan.rooms, ...plan.lines.map(l => l.room), ...routes.map(r => r.room)].map(roomKey))]
    .filter(Boolean).sort((a, b) => b.length - a.length);
  const source = transcript.replace(/^\s*\[?\d{1,2}:\d\d(?::\d\d)?\]?\s*/gm, '');
  const sentences = source.split(/\n+/).flatMap((turn, turnId) => {
    const label = /^([^:]{1,40}):\s+/.exec(turn);
    const ours = !label || /^(?:ben|installer|protech|technician)\b/i.test(label[1]);
    return turn.slice(label?.[0].length ?? 0).split(/(?<=[.!?;])\s+/)
      .filter(Boolean).map((text) => ({ text: text.trim(), ours, turnId }));
  }).map(({ text, ours, turnId }) => {
    let words = ' ' + roomKey(text) + ' ';
    const rooms: string[] = [];
    // Match Home Office before Office. Preserve two explicit names.
    for (const key of targetRooms) if (words.includes(' ' + key + ' ')) {
      rooms.push(key);
      words = words.replaceAll(' ' + key + ' ', ' ');
    }
    return { text, rooms, ours, turnId };
  });
  // A single installer turn can commit the whole network to a numbered
  // photo/test handover and a return for every jack. This only covers
  // actual quoted destinations, never an inferred AP, speaker or contact.
  const handovers = new Map<number, number>();
  for (const [i, s] of sentences.entries()) {
    if (!s.ours || !assigned.test(s.text) || !visit.test(s.text) || sameDay.test(s.text) ||
        uncertain.test(s.text) || withdrawn.test(s.text) || s.rooms.length ||
        !/\b(?:network|cat ?6|data)\b/i.test(s.text) ||
        !/\b(?:both (?:sides|ends)|each end)\b/i.test(s.text) ||
        !/\b(?:come back|return)\b.{0,45}\ball (?:the |your |our )?(?:(?:network|data) )?jacks\b/i.test(s.text)) continue;
    for (let j = i - 1; j >= Math.max(0, i - 5) && sentences[j].turnId === s.turnId; j--) {
      const a = sentences[j], b = sentences[j + 1];
      if (a.rooms.length || b.rooms.length || !assigned.test(a.text) || !photo.test(a.text) ||
          !concealed.test(a.text) || !assigned.test(b.text) || !measure.test(b.text) ||
          !/\btest\w*\b/i.test(b.text) ||
          [a, b].some((x) => /\b(?:speakers?|alarm|contacts?|rack|tv|projector|cabinet)\b/i.test(x.text)) ||
          sentences.slice(j, i).some((x) => uncertain.test(x.text) || withdrawn.test(x.text))) continue;
      handovers.set(i, j);
      break;
    }
  }
  const openSite = handovers.size > 0 && site(transcript) === 'open';
  const data = routes.filter(r => routeCableType(r) === 'data');
  for (const r of data) {
    const groupOnly = r.access !== 'open' || r.endpoint === 'camera' || r.endpoint === 'ap';
    if (r.status !== 'new' || !r.evidence || !source.includes(r.evidence) ||
      !r.locations || r.locations < 1 || !Number.isSafeInteger(r.locations) ||
      !r.cablesPerLocation || r.cablesPerLocation < 1 || !Number.isSafeInteger(r.cablesPerLocation) ||
      (groupOnly && (!handovers.size || !(r.access === 'open' ||
        (r.access === 'unknown' && r.provisional && openSite))))) continue;
    const area = roomKey(r.room);
    // A repeated room name without a distinct destination is ambiguous.
    if (data.some(other => other !== r && roomKey(other.room) === area)) continue;
    const first = r.evidence.split(/(?<=[.!?;])\s+/)[0];
    const start = sentences.findIndex(s => s.text.includes(first) || (s.text.length >= 12 && first.includes(s.text)));
    if (start < 0) continue;
    let trim = false, staged = false, documented = false;
    let lastTrim = -2, lastRecord = -2;
    for (const [i, s] of sentences.entries()) {
      const { text, rooms } = s;
      // A question about the patch panel or plate can separate a quoted
      // pair from "we'll pull both now, then return after drywall".
      const explicitPair = i > start && i - start <= 12 && r.locations === 1 && r.cablesPerLocation === 2 && !!r.path &&
        /\b(?:pair|two|2)\b/i.test(first) &&
        /\b(?:pull|run|fish) both now\b/i.test(text) && /\btest both (?:runs|cables|lines)\b/i.test(text) &&
        !sentences.slice(start + 1, i).some((x) =>
          /\b(?:pull|run|fish|another|elsewhere|instead|cancel|defer|postpone|hold off)\b/i.test(x.text));
      const single = routes.length === 1 && i >= start && (i - start <= 4 || explicitPair);
      const group = handovers.get(i);
      if (group !== undefined && area && (start <= group || (
        sentences[start].ours && /\bwith the others\b.*\b(?:one more|another) jack\b/i.test(first)
      ))) {
        trim = staged = true;
        lastTrim = i;
        if (start <= group) {
          documented = true;
          lastRecord = i;
        }
        continue;
      }
      const all = /\b(?:all|both|each|every) (?:the )?(?:data|network|cat ?6) (?:positions?|locations?|jacks?|plates?|outlets?)\b/i.test(text);
      const local = rooms.length ? rooms.includes(area) : single || all;
      const returning = visit.exec(text);
      const finishing = finish.test(text);
      const photos = photo.test(text);
      if (withdrawn.test(text) || (!s.ours && assigned.test(text))) {
        if (!rooms.length || local) {
          const reversal = /\b(?:cancel|skip|omit|defer|hold off on|forget) (?:that|this|it)\b/i.test(text);
          if (returning || finishing || /\btrim\b/i.test(text) || (reversal && lastTrim === i - 1)) trim = staged = false;
          if (photos || measure.test(text) || /\b(?:pictures?|photos?)\b/i.test(text) || (reversal && lastRecord === i - 1))
            documented = false;
        }
        continue;
      }
      if (groupOnly || !local || !s.ours || !assigned.test(text) || uncertain.test(text)) continue;
      const after = returning ? text.slice(returning.index) : '';
      if (finish.test(after) && !sameDay.test(after) && (rooms.length || all || plainFinish.test(after))) {
        trim = true;
        lastTrim = i;
        // A provisional single-plate pull must also cite our agreement
        // to pull and return together. Inferred endpoints never qualify.
        staged ||= later.test(text) && (!r.provisional || (
          single && r.locations === 1 && !!r.path && /\b(?:pull|run|fish)\b.{0,75}\b(?:return|come back)\b/i.test(text)
        ));
      }
      if (!photos || !concealed.test(text) || r.provisional || /\b(?:speakers?|rack|television|tv|projector|cabinet)\b/i.test(text)) continue;
      const next = sentences[i + 1];
      const adjacent = next && next.ours &&
        (!next.rooms.length || next.rooms.includes(area)) &&
        /^(?:(?:we|i)(?:['’]ll| will) )?(?:record|give|include|take|measure|provide)\b/i.test(next.text) &&
        measure.test(next.text) && !withdrawn.test(next.text) && !uncertain.test(next.text);
      if (measure.test(text) || adjacent) {
        documented = true;
        lastRecord = adjacent ? i + 1 : i;
      }
    }
    if (trim && (staged || documented)) {
      returns.set(area, round(r.locations * finalBranch));
      if (documented) records.set(area, round(r.locations * 0.1));
    }
  }
  return { returns, records };
}

export function prewireAllowance(
  plan: DraftPlan,
  _history: EstimateHistory,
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
  // Only charge the remaining finish work at an outlet already carrying
  // termination labor. A jack cannot pay for a pull or for another room.
  const dataFinishes = retained.finishes;
  const byRoom = retained.byRoom;
  if (retained.hours > retained.delegated * cableFinish)
    ask('Verify existing cable condition and termination labor. Get approval before replacing a failed run.');
  const { shadeRuns } = routeDemand(routes);
  let shadeHours = 0;
  const inferredNetwork = routes.some((r) => r.provisional && !r.evidence && networkRoute(r));
  const segments = new Map<string, number>();
  const detail: string[] = [];
  const openings = new Map<string, number>();
  const surfaceFor = surfaceAccess(routes, transcript);
  const hardPaths = new Map<string, number>();
  const singlePull = routes.filter((r) => r.status === 'new').length === 1;
  // A separate, explicit description of this entire home can establish
  // the baseline when a counted data run has no access in its own excerpt.
  const siteAccess = site(transcript);
  const projectAccess = /(?:^|[:.!\n]\s*)(?:(?:this (?:project |job )?is|it['’]s|we['’]re in) (?:an? )?)?(?:new construction|new build|(?:existing|finished) (?:home|house))[.!\n]/i.test(transcript)
    ? siteAccess : 'unknown';
  let extraAccess = 0;
  let provisional = 0,
    runs = 0,
    locations = 0,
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
    const access = r.access !== 'unknown' ? r.access : r.provisional ? siteAccess :
      routeCableType(r) === 'data' && r.evidence && transcript.includes(r.evidence) ? projectAccess : 'unknown';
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
    const surface = surfaceFor(r);
    const hard = surface === 'stucco' || surface === 'plaster and lath';
    cutsPossible ||= !!surface;
    const needsOpening = r.cuts || surface === 'plaster and lath' || surface === 'wall opening';
    const rate = needsOpening || (r.transition && access !== 'open') ? tiers.finished : tiers[access];
    const shared = r.path.trim().toLowerCase();
    // Charge a shared path once at its most difficult confirmed access level.
    const trunk = round(rate - cableFinish - finalBranch);
    const key = shared ? 'shared:' + shared : 'route:' + detail.length;
    const prior = segments.get(key) ?? 0;
    // A shared pull incurs hard-surface access only once, independent
    // of the number of cables. This is a provisional drilling allowance.
    const paths = shared ? 1 : n;
    const penetration = hard && !hardPaths.has(key) ? paths * 0.25 : 0;
    if (penetration) hardPaths.set(key, penetration);
    const current = Math.max(prior, paths * trunk);
    segments.set(key, current);
    const area = roomKey(r.room);
    if (singlePull && r.cuts && r.evidence && area) {
      const minutes = openingMinutes(r, transcript
        .replace(/^\s*\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*/gm, '')
        .split(/\r?\n|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean));
      if (minutes) {
        const ordinary = r.transition && access !== 'open' ? tiers.finished : tiers[access];
        const included = round(rate - ordinary + penetration);
        const approved = round(minutes / 60);
        extraAccess = round(Math.max(0, approved - included));
        openings.set(area, approved);
      }
    }
    const routeHours = current - prior + penetration + n * finalBranch + wires * cableFinish + extraAccess;
    byRoom.set(area, (byRoom.get(area) ?? 0) + routeHours);
    if (shadeRoute(r)) shadeHours += current - prior + penetration + n * finalBranch + wires * cableFinish;
    if (r.provisional) provisional += wires;
    runs += wires;
    locations += n;
    if (routeCableType(r) === 'data') {
      dataFinishes.set(area, (dataFinishes.get(area) ?? 0) + dataConductors(r) * cableFinish);
    }
    const flags = [
      access === 'basement' && r.accessDetail === 'open_joists' ? 'open joists below' :
        access === 'basement' && r.accessDetail === 'crawl_space' ? 'crawl space access' : label[access],
      r.provisional ? 'provisional minimum' : '',
      r.transition ? 'floor or ceiling transition' : '',
      r.cuts ? 'access cuts' : '',
      surface ?? '',
      shared ? 'shared pull' : '',
    ].filter(Boolean);
    detail.push((r.room ? r.room + ' ' : '') + n + ' × ' + r.cablesPerLocation + ' (' + flags.join(', ') + ')');
  }
  const staged = stagedWork(plan, routes, transcript);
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
      dataFinishes, openings,
      staged,
      byRoom,
      verifiedLargeScope: false,
      delegated: retained.delegated,
    };
  const hardHours = [...hardPaths.values()].reduce((a, b) => a + b, 0);
  const pathHours = round([...segments.values()].reduce((a, b) => a + b, hardHours));
  const branches = round(locations * finalBranch);
  const finish = round(runs * cableFinish);
  let target = round(pathHours + branches + finish);
  // A complete station schedule replaces only this pull block. Its first
  // cables and same-path additions include all ends, numbering and tests.
  // Bound specific jack credits to their corresponding room allowance.
  let schedule = !staged.returns.size && !retained.hours && !provisional && routes.length > 1 &&
    /\bfirst (?:wire|cable|run|pull)\b/i.test(transcript)
    ? pullSchedule(routes, recordedProof(transcript)) : undefined;
  if (schedule && (schedule.extra < cableFinish * 30 || schedule.extra > cableFinish * 120 ||
      [...schedule.first.values()].some(v => v < (finalBranch + cableFinish) * 60 || v > tiers.finished * 120))) {
    ask('Review the unusual first-pull or additional cable timing against the standard routing allowance.');
    schedule = undefined;
  }
  if (schedule) {
    let minutes = 0;
    for (const r of routes) {
      const area = roomKey(r.room);
      const n = r.cablesPerLocation!;
      const next = minutes + schedule.first.get(area)! + (n - 1) * schedule.extra;
      byRoom.set(area, round(round(next / 60) - round(minutes / 60)));
      dataFinishes.set(area, round(n * Math.min(cableFinish, schedule.extra / 60)));
      minutes = next;
    }
    target = round(minutes / 60);
  }
  // Keep prior per-run rates informational. Even a legacy draft uses
  // the same access, path and termination calculations as a new quote.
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
  if (schedule) {
    basis += 'Installer schedule for separate pulls. ' + round(schedule.firstMinutes / 60) +
      ' crew h for the first cable on each of ' + schedule.first.size + ' paths combined, plus ' +
      schedule.additional + ' additional cables at ' + schedule.extra + ' minutes each. ' +
      'Includes both ends, labeling and test results. ';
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
  if (hardHours && !schedule)
    basis += 'Includes ' + hardHours + ' crew h for hard surfaces at 15 minutes per affected path. Verify access. Patching and painting excluded. ';
  if (shadeRuns) {
    basis +=
      shadeRuns + ' dedicated shade runs (' + round(shadeHours) + ' crew h) included separately from network runs. ';
  }
  basis += detail.join('. ') + '.';
  if (openings.size) {
    target = round(target + extraAccess);
    basis += ' Allow ' + extraAccess + ' crew h for the approved access openings together, after crediting access already included. Patching and painting excluded.';
  }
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
  if (staged.returns.size) {
    const include = (hours: Map<string, number>) => {
      let total = 0;
      for (const [area, amount] of hours) {
        byRoom.set(area, round((byRoom.get(area) ?? 0) + amount));
        total += amount;
      }
      return round(total);
    };
    const documentation = include(staged.records);
    const finishAccess = include(staged.returns);
    target = round(target + documentation + finishAccess);
    basis +=
      ' Allow ' +
      (documentation ? documentation + ' crew h for measured location records and photos, plus ' : '') +
      finishAccess +
      ' crew h for returning to the data locations for trim. Termination and testing are included once.';
    if (documentation) ask('Verify the concealed wiring record, trim visit and site access before closing the walls.');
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
  if (runs > locations && !schedule)
    basis +=
      ' Each extra cable pulled to the same location adds 15 minutes for handling, terminating both ends, labeling and testing.';
  ask(
    'Verify the ' +
      runs +
      ' new cable run' +
      (runs === 1 ? '' : 's') +
      ', shared pulls, access and terminations before presentation.',
  );
  // Large allowances are reviewable only for identified routes. Keep
  // inferred endpoints, unsized work and unknown access out of this path.
  const verifiedLargeScope = !inferred && !provisional && !retained.hours &&
    routes.every((r) => r.status !== 'unknown' && (
      r.status !== 'new' || (
        r.locations && r.cablesPerLocation && r.access !== 'unknown' && r.evidence &&
        transcript.includes(r.evidence)
      )
    ));
  return {
    target, shadeHours: round(shadeHours), basis, newRuns, cutsPossible, runs, provisional, materials,
    dataFinishes, staged, byRoom, openings, verifiedLargeScope, delegated: retained.delegated,
  };
}
