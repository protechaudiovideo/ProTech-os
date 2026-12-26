import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import type { Service, Section, Work } from './installation-scope';

type Route = Omit<PrewireRoute, 'evidence'>;
const dealer =
  /^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*)?(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|estimator|integrator):\s*/;
const exclusion =
  /\b(?:ignore|skip|cancel\w*|drop(?! (?:down|into|through|behind|from|to)\b)|hold off|leave out|don't|do not|isn't|wouldn't|didn't|shouldn't|won't|no longer|changed my mind|never mind|scratch that|no need|declin\w*)\b/;
const doubtful =
  /\?|\b(?:example|imagine|guess|if|could|maybe|later|used to|someday|last time|might|whoever|remove|instead|private|confidential|off the record)\b/;
const sanitise = (text: string) => text.toLowerCase().replace(/[’‘]/g, "'");
function promises(text: string) {
  const turns = sanitise(text)
    .split(/\r?\n/)
    .map((t) => t.trim());
  const parts = turns.flatMap((t) =>
    t.split(/(?<=[?.!;])\s+/).map((s) => ({ speaker: dealer.test(t), text: s.replace(dealer, '') })),
  );
  const stated = (phrase: RegExp, topic: RegExp) =>
    parts.some(
      (p, i) =>
        p.speaker &&
        !doubtful.test(p.text) &&
        !exclusion.test(p.text) &&
        phrase.test(p.text) &&
        !parts
          .slice(i + 1)
          .some(
            (q) =>
              exclusion.test(q.text) && (topic.test(q.text) || /\b(?:that|this|it|those|everything)\b/.test(q.text)),
          ),
    );
  return { turns, parts, stated };
}

export function finishingByOthers(
  routes: readonly Route[],
  tasks: readonly { task?: string; basis?: string; newRuns?: number }[],
) {
  const runs = routes.filter((r) => r.status === 'others');
  if (!runs.length || runs.some((r) => r.endpoint !== 'data' || !r.locations || !r.cablesPerLocation || r.provisional))
    return 0;
  const count = runs.reduce((n, r) => n + r.locations! * r.cablesPerLocation!, 0);
  return tasks.some(
    (t) =>
      t.newRuns === 0 &&
      t.task === 'Cable termination, labeling and testing' &&
      !/held for/i.test(t.basis ?? '') &&
      new RegExp('\\b' + count + ' pulled by others\\b').test(t.basis ?? ''),
  )
    ? count
    : 0;
}

type Visit = ReturnType<typeof promises>;
type Fittings = { jacks: number; plates: number; boxes: number };
const ownerParts = /\b(?:you've|you have) already got (?:the |a )?(?:wall )?plate\b.{0,70}\bjacks?\b/;
const hardware = /\b(?:jacks?|(?:wall |face)?plates?|(?:outlet|surface) boxes|patch panel)\b/;
const changed =
  /\b(?:omit|remove|exclude|instead|by others|no (?:more |new )?(?:jacks|plates?|boxes|reports?|transfers?|patch cords)|not (?:doing|using|supplying))\b/;
const positive = (s: string) => !exclusion.test(s) && !doubtful.test(s) && !changed.test(s);
const confirms =
  /^(?:\[[\d:.]+\]\s*)?[^:]{1,40}:\s*(?:exactly|yes|correct|right|that's (?:great|right|correct)|sounds good)[.!]?$/;

function routeCount(routes: readonly Route[], delegated: boolean) {
  if (
    !routes.length ||
    routes.some(
      (r) =>
        r.endpoint !== 'data' ||
        r.status !== (delegated ? 'others' : 'new') ||
        r.access === 'blocked' ||
        r.provisional ||
        !Number.isSafeInteger(r.locations) ||
        !Number.isSafeInteger(r.cablesPerLocation) ||
        (r.locations ?? 0) < 1 ||
        (r.cablesPerLocation ?? 0) < 1,
    )
  )
    return 0;
  return routes.reduce((sum, r) => sum + r.locations! * r.cablesPerLocation!, 0);
}

// These are outlet positions, never panel-side parts, product packs or
// additional labor. A single plate and distributed boxes are distinct jobs.
function outletParts(routes: readonly Route[], count: number, { parts }: Visit): Fittings | undefined {
  const supply =
    /\b(?:we|i)(?:'ll| will)? (?:bring|provide|get|supply|furnish|include) (?:(?:all )?(?:the )?(?:cat(?:egory)? ?(?:6|six) |data |network )?(?:cables?|wire) and )?/;
  const conflict = parts.some(
    ({ speaker, text }) =>
      ownerParts.test(text) ||
      (hardware.test(text) &&
        ((!speaker &&
          /\b(?:we|i)(?:'ll| will| already|'re|'m)? (?:supply|supplying|provide|providing|have|own|bring|buy|bought)\b/.test(
            text,
          )) ||
          /\b(?:your|their|owner[ -]supplied|client[ -]supplied) (?:own )?(?:jacks|plates?|boxes)\b/.test(text) ||
          /\b(?:contractor|builder|electrician|owner) (?:will |is )?(?:bring|provide|suppl)\w*\b/.test(text))),
  );
  if (conflict) return;
  const offers = parts.filter(({ speaker, text }) => speaker && supply.test(text) && /\bjacks?\b/.test(text));
  if (offers.length !== 1) return;
  const offer = offers[0];
  if (
    !positive(offer.text) ||
    /\b(?:not|only|unless|probably|optional|might|generally|typically|can|no jacks|without|extra|spare)\b/.test(
      offer.text,
    ) ||
    parts
      .slice(parts.indexOf(offer) + 1)
      .some(
        ({ text }) =>
          (exclusion.test(text) || changed.test(text)) &&
          (hardware.test(text) || /\b(?:those|them|that|everything|boxes)\b/.test(text)),
      )
  )
    return;
  const goods = offer.text.split(supply)[1];
  const plate =
    /^(?:both|two|2) (?:data |cat ?6 )?jacks and (?:a |one |the )?(?:(?:two|2)[ -]port )?(?:wall |face)?plate\b/;
  if (count === 2 && routes.length === 1 && routes[0].locations === 1 && plate.test(goods))
    return { jacks: 2, plates: 1, boxes: 0 };
  const stations = routes.reduce((sum, r) => sum + r.locations!, 0);
  if (
    /^(?:the|all|all the) (?:data )?jacks and (?:the )?(?:(?:outlet|surface|surface mount) )?boxes(?! of)\b/.test(
      goods,
    ) &&
    /\buse (?:your|the existing) (?:empty |existing )?(?:patch )?panel\b/.test(offer.text) &&
    parts.some(
      ({ speaker, text }) =>
        speaker &&
        positive(text) &&
        /\b(?:surface[ -](?:mount(?:ed)?[ -]?)?|outlet |(?:hole|port) )box(?:es)?\b/.test(text),
    )
  )
    return { jacks: count, boxes: stations, plates: 0 };
}

export function dataFittings(
  plan: Pick<DraftPlan, 'prewire'>,
  transcript: string,
  tasks: readonly { newRuns?: number; provisionalRuns?: number; hours?: number; basis?: string }[],
): Fittings | undefined {
  const routes = plan.prewire ?? [];
  const count = routeCount(routes, false);
  const pulls = tasks.filter((t) => t.newRuns);
  if (
    !count ||
    pulls.length !== 1 ||
    pulls[0].newRuns !== count ||
    !(pulls[0].hours && pulls[0].hours > 0) ||
    tasks.some((t) => t.provisionalRuns || /held for/i.test(t.basis ?? ''))
  )
    return;
  return outletParts(routes, count, promises(transcript));
}

function stationHandoff({ parts, stated }: Visit, add: Section, results: boolean) {
  const patch =
    /\b(?:it|your it team|your it (?:guy|staff)) (?:is|will|handles?)\b.{0,52}\b(?:jumpers|patch cords)\b.{0,55}\b(?:hook|connect)\w*\b/;
  if (
    parts.some(({ speaker, text }, i) => {
      const reply = parts[i + 1];
      return (
        speaker &&
        patch.test(text) &&
        positive(text.replace(/\?$/, '')) &&
        reply &&
        !reply.speaker &&
        confirms.test(reply.text)
      );
    }) &&
    !parts.some(
      ({ text }) =>
        /\b(?:patch cords|jumpers|patching)\b/.test(text) &&
        (exclusion.test(text) || changed.test(text) || /\b(?:we'll|you'll) (?:do|connect|install)\b/.test(text)),
    )
  )
    add('Wiring Handover', 'Your IT team will connect the patch cords and equipment.');
  if (
    !results &&
    stated(/\b(?:includ\w*|provide|supply)\b.{0,50}\bnumbering\b.{0,30}\breport\b/, /\b(?:numbering|reports?)\b/) &&
    !parts.some(({ text }) => /\breports?\b/.test(text) && changed.test(text)) &&
    parts.some(
      ({ speaker, text }) => !speaker && positive(text) && /\bnumbers? (?:matching |at )?both ends\b/.test(text),
    )
  )
    add('Wiring Handover', 'We’ll match the cable numbers at both ends and give you a test report.');
}

// Use approved route counts, not stock quantity or a number mentioned
// alongside a room name. Only emit controlled phrases and a bounded length.
export function routeDetails(
  routes: readonly Route[],
  count: number,
  transcript: string,
  add: Section,
  delegated = false,
  confirmedOpenings = false,
) {
  if (!count || count !== routeCount(routes, delegated)) return;
  const heading = 'Wiring and Connections';
  const visit = promises(transcript);
  const { parts, turns, stated } = visit;
  const numbered = stated(
    /\b(?:label|number)\b.{0,55}\b(?:ends?|cables?)\b.{0,62}\btest results?\b/,
    /\b(?:numbers?|labels?|report|test results?)\b/,
  );
  const results =
    numbered &&
    turns.some(
      (t, i) =>
        !dealer.test(t) && /\b(?:please do|yes|correct)\b/.test(t) && /\btest results?\b/.test(turns[i - 1] ?? ''),
    );
  if (results)
    add(
      'Wiring Handover',
      'We’ll give you the test results by cable number so you can match each outlet to the panel.',
    );
  const fittings = !delegated && outletParts(routes, count, visit);
  if (
    stated(ownerParts, /\b(?:plate|jacks?|patch panel)\b/) &&
    turns.some((t) => !dealer.test(t) && /\b(?:our|my) (?:empty |existing )?patch panel\b/.test(t)) &&
    !parts.some(
      ({ text }) =>
        hardware.test(text) &&
        (changed.test(text) ||
          /\b(?:new|order|buy|supply|replace|provide|bring)\b.{0,40}\b(?:jacks?|patch panel|plate)\b/.test(text)),
    )
  )
    add(heading, 'We’ll use your jacks, wall plate and patch panel.');
  else if (fittings && fittings.boxes) {
    add(heading, 'We’ll supply the outlet jacks and boxes and use your existing patch panel.');
    stationHandoff(visit, add, results);
  } else if (fittings && fittings.plates) {
    add(heading, 'We’ll supply both jacks and one two-port wall plate.');
    if (
      stated(/\b(?:get|give|send|show) you (?:the |your )?test results\b/, /\b(?:results|reports?)\b/) &&
      stated(
        /\b(?:i|we)(?:'ll| will)\b.{0,55}\btransfers?\b.{0,35}\b(?:with (?:me|us|you)|together)\b/,
        /\btransfers?\b/,
      ) &&
      !parts.some(({ text }) => /\b(?:reports?|transfers?)\b/.test(text) && changed.test(text)) &&
      /\b(?:file|files|upload|on a drive)\b/.test(sanitise(transcript))
    )
      add(
        'Wiring Handover',
        results
          ? 'We’ll try a file transfer with you.'
          : 'We’ll provide the test readings and try a file transfer with you.',
      );
  }
  if (
    routes.length !== 1 ||
    routes[0].locations !== 1 ||
    routes[0].provisional ||
    routes[0].cablesPerLocation !== count
  )
    return;
  const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
  const lengths = parts.flatMap((p) => {
    const m =
      /\b(\d{1,3}|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety) (?:feet|ft) (?:per|for each) (?:wire|run|cable|line)\b/.exec(
        p.text,
      );
    if (!m) return [];
    if (
      !p.speaker ||
      doubtful.test(p.text) ||
      exclusion.test(p.text) ||
      !/\b(?:allow|got|measured|estimate|we need|we'll use)\b/.test(p.text)
    )
      return [-1];
    return [Number(m[1]) || 10 * tens.indexOf(m[1])];
  });
  if (
    lengths.length &&
    new Set(lengths).size === 1 &&
    lengths[0] >= 10 &&
    lengths[0] <= 300 &&
    !/\b(?:revised length|change (?:the |that )?length|longer than that|instead of|shorter than that)\b/.test(
      sanitise(transcript),
    )
  )
    add(heading, 'We’ve allowed about ' + lengths[0] + ' feet per cable for this connection.');
  const approved = turns.some(
    (t) =>
      !dealer.test(t) &&
      /\b(?:go ahead|approved|clear to make|ok(?:ay)? to make)\b/.test(t) &&
      /\b(?:will|he'll|she'll|we'll|i'll|contractor|painter|plasterer)\b.{0,35}\bpatch\b.{0,36}\bpaint\b/.test(t) &&
      !exclusion.test(t) &&
      !doubtful.test(t) &&
      !/\b(?:you|pro\s?tech|ben) (?:will|can|to|should|need)\b/.test(t),
  );
  const separateRepair =
    turns.some(
      (t, i) =>
        dealer.test(t) &&
        t.split(/(?<=[.!?])\s+/).some((s) => positive(s) && /\btwo (?:access )?openings made\b/.test(s)) &&
        !dealer.test(turns[i + 1] ?? '') &&
        confirms.test((turns[i + 1] ?? '').split(/(?<=[.!?])\s+/)[0]),
    ) &&
    stated(/\b(?:take care of|make|do) (?:those|the) (?:access )?cuts\b/, /\b(?:cuts|openings)\b/) &&
    parts.some(
      ({ speaker, text }) =>
        !speaker &&
        /\b(?:i'm|we're) (?:getting|having) (?:the )?(?:plaster|patching) and paint(?:ing)? covered on (?:my|our) end[.!]?$/.test(
          text,
        ) &&
        !doubtful.test(text),
    );
  if (
    !delegated &&
    (routes[0].cuts || confirmedOpenings) &&
    /\b(?:both|two|2) (?:access )?(?:cuts|openings)\b/.test(sanitise(transcript)) &&
    (approved || separateRepair) &&
    !parts.some(
      ({ speaker, text }) =>
        speaker && /\b(?:we|i)(?:'ll| will) (?:patch|paint|repair the (?:drywall|plaster))\b/.test(text),
    ) &&
    !/\b(?:no cuts|no openings|avoid (?:cuts|openings)|leave (?:it|that) alone|don't cut|(?:cancel|skip) (?:the |those )?(?:cuts|openings))\b/.test(
      sanitise(transcript),
    )
  )
    add(
      heading,
      'We’ll make the two agreed access openings. Patching and painting will be handled separately by others.',
    );
}

export function fieldCommitments(
  jobs: readonly Pick<Work, 'role'>[],
  service: Service,
  add: Section,
  transcript: string,
  visitHours = 0,
) {
  const { turns, stated } = promises(transcript);
  const has = (role: string) => jobs.some((j) => j.role === role);
  const text = sanitise(transcript);
  if (
    has('ap') &&
    !has('lighting') &&
    !/\b(?:leave|keep|turn) (?:those|them|the lights|the leds) on\b/.test(text) &&
    turns.some(
      (t, i) =>
        dealer.test(t) &&
        /\bwe (?:can|will) turn (?:those|them) off\b/.test(t) &&
        /\blights? on (?:that|the) (?:one|ap|access point)\b/.test(turns[i - 1] ?? '') &&
        !doubtful.test(t.split('.')[0]) &&
        !exclusion.test(t) &&
        !turns.slice(i + 1).some((u) => exclusion.test(u) && /\b(?:lights?|indicator|that|those)\b/.test(u)),
    )
  )
    add('Wi-Fi Coverage', 'We can switch off the access point indicator lights during setup if you prefer.');
  const acceptedTotal = service('crew-total');
  const screen = /\b(?:prints?|artwork|paintings?)\b/;
  if (
    acceptedTotal &&
    has('ap') &&
    stated(
      /\bmove (?:the |your )?(?:display )?stands?\b.{0,48}\bprotect (?:the |your )?(?:prints?|paintings?|artwork)\b.{0,46}\bput (?:everything|them|the stands) back\b/,
      screen,
    )
  )
    add('Before Installation', 'We’ll move the stands to protect the artwork and put everything back after testing.');
  if (has('camera') && !has('recorder')) {
    const recorder = /\b(?:recording|recorder|nvr|camera|playback)\b/;
    if (stated(/\b(?:we'll|we will) adopt\b.{0,68}\bexisting recorder\b.{0,74}\btest playback\b/, recorder))
      add('Camera Views', 'We’ll connect the cameras to your existing recorder and verify playback.');
    if (
      stated(
        /\b(?:set up|configure) recording\b.{0,50}\b(?:notifications?|alerts?)\b/,
        /\b(?:notifications?|alerts?|recording)\b/,
      )
    )
      add('Camera Views', 'We’ll set up recording and check the notification settings with you.');
    if (
      service('extended-practice') &&
      stated(
        /\b(?:pull up|review|play)\b.{0,42}\b(?:video|recordings?)\b.{0,40}\bsave a clip\b.{0,65}\b(?:notifications?|alerts?)\b/,
        /\b(?:alerts?|clip|practice|lesson)\b/,
      )
    )
      add('Testing and Handover', 'You’ll practice finding a recording, saving a clip and adjusting alerts together.');
    if (
      acceptedTotal &&
      stated(/\b(?:that|this|it) includes\b.{0,58}\bfor (?:their|your) practice\b/, /\b(?:practice|lesson|training)\b/)
    ) {
      const halfHour =
        visitHours >= 0.5 &&
        stated(
          /\b(?:that|this|it) includes (?:the last )?(?:30 minutes|thirty minutes|half an hour) for (?:their|your) practice\b/,
          /\b(?:practice|lesson|training|minutes?|time)\b/,
        );
      add(
        'Testing and Handover',
        halfHour
          ? 'The visit includes 30 minutes for your team to practice video playback together.'
          : 'We’ll leave time during the visit for your team to try playback together.',
      );
    }
  }
}
