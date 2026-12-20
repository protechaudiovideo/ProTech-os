import type { EstimateHistory } from '@shared/estimating';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';

type Part = Pick<DraftLine, 'name' | 'category' | 'quantity'>;
type Route = Omit<PrewireRoute, 'evidence'>;
type Access = Route['access'];

export const networkCable = /\b(?:cat(?:egory)?\s*[- ]?[5-8][ae]?|ethernet|data|network|twisted pair)\b/i;
const nonBulk =
  /\b(?:patch|cords?|jumper|hdmi|plugs?|jacks?|adapter|extender|tester|wall plate|usb|connectors?|brackets?|supply|management|organizer|clips?|ties|strippers?|bars?|leads?|harness|pre[- ]?terminated)\b/i;
export function bulkWire(l: Part) {
  return (
    !nonBulk.test(l.name) &&
    /\b(?:cables?|wires?|bulk|spool|box|reel|cmr|cmp|utp|stp)\b/i.test(l.name) &&
    (networkCable.test(l.name + ' ' + l.category) ||
      /\b(?:bulk|spool|reel|speaker|alarm|led|shade|coax(?:ial)?|rg-?6|[0-9]+[ /-]ft)\b/i.test(l.name) ||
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
  const open = /\b(?:new construction|new build|open (?:studs|walls|framing)|before drywall|pre-drywall)\b/i.test(text);
  const finished =
    /\b(?:retrofit|existing (?:house|home|walls)|finished (?:walls|home|ceiling)|plaster|drywall (?:is )?(?:up|in place|being here))\b/i.test(
      text,
    );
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

export function prewireAllowance(
  plan: DraftPlan,
  history: EstimateHistory,
  transcript: string,
  devices: DraftLine[],
  ask: (q: string) => void,
) {
  plan.assumptions = plan.assumptions.filter((a) => !a.startsWith('Provisional wiring allowance for '));
  const materials = plan.lines.filter(bulkWire);
  // The estimator always supplies an array, including [] when no route is verified.
  // Only legacy plans without a prewire field use endpoint-based inference.
  const inferred = plan.prewire === undefined;
  const text = transcript.trim() || plan.scope;
  const routes: Route[] = plan.prewire ?? inferredRoutes(plan, text, devices, materials, ask);
  const segments = new Map<string, number>();
  const detail: string[] = [];
  let provisional = 0,
    runs = 0,
    locations = 0,
    cutsPossible = false,
    newRuns = false;
  const network = routes.every((r) => r.endpoint === 'ap' || r.endpoint === 'camera');
  for (const r of routes) {
    if (r.status === 'unknown')
      ask('Confirm responsibility and quantities for unresolved wiring before pricing those drops.');
    if (r.status !== 'new') continue;
    newRuns = true;
    const access = r.access;
    cutsPossible ||= r.cuts || access !== 'open';
    if (
      !r.locations ||
      !Number.isSafeInteger(r.locations) ||
      r.locations < 1 ||
      !r.cablesPerLocation ||
      !Number.isSafeInteger(r.cablesPerLocation) ||
      r.cablesPerLocation < 1
    ) {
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
    segments.set(key, Math.max(segments.get(key) ?? 0, shared ? trunk : n * trunk));
    if (r.provisional) provisional += wires;
    runs += wires;
    locations += n;
    const flags = [
      label[access],
      r.provisional ? 'provisional minimum' : '',
      r.transition ? 'floor or ceiling transition' : '',
      r.cuts ? 'access cuts' : '',
      shared ? 'shared pull' : '',
    ].filter(Boolean);
    detail.push((r.room ? r.room + ' ' : '') + n + ' × ' + r.cablesPerLocation + ' (' + flags.join(', ') + ')');
  }
  if (!runs) return { target: 0, basis: '', newRuns, cutsPossible, runs: 0, materials };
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
  basis += detail.join('. ') + '.';
  if (provisional) {
    const assumption =
      'Provisional wiring allowance for ' +
      provisional +
      ' cable' +
      (provisional === 1 ? '' : 's') +
      '. For confirmed pulls with incomplete counts, allow one shared path per destination group or one cable per explicitly requested wired location. Confirm routes and quantities before presentation.';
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
  return { target, basis, newRuns, cutsPossible, runs, materials };
}
