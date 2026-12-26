import type { PrewireRoute } from '@shared/schema/consultations';
import type { Service, Section, Work } from './installation-scope';

type Route = Omit<PrewireRoute, 'evidence'>;
const dealer =
  /^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*)?(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|estimator|integrator):\s*/;
const exclusion =
  /\b(?:ignore|skip|cancel\w*|drop|hold off|leave out|don't|do not|isn't|wouldn't|didn't|shouldn't|won't|no longer|changed my mind|never mind|scratch that|no need|declin\w*)\b/;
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
  if (
    !count ||
    !routes.length ||
    routes.some((r) => r.endpoint !== 'data' || r.provisional || !r.locations || !r.cablesPerLocation) ||
    count !== routes.reduce((sum, r) => sum + r.locations! * r.cablesPerLocation!, 0)
  )
    return;
  const heading = 'Wiring and Connections';
  const { parts, turns, stated } = promises(transcript);
  const numbered = stated(
    /\b(?:label|number)\b.{0,55}\b(?:ends?|cables?)\b.{0,62}\btest results?\b/,
    /\b(?:numbers?|labels?|report|test results?)\b/,
  );
  if (
    numbered &&
    turns.some(
      (t, i) =>
        !dealer.test(t) && /\b(?:please do|yes|correct)\b/.test(t) && /\btest results?\b/.test(turns[i - 1] ?? ''),
    )
  )
    add(
      'Wiring Handover',
      'We’ll give you the test results by cable number so you can match each outlet to the panel.',
    );
  const supplied = /\b(?:you've|you have) already got (?:the |a )?(?:wall )?plate\b.{0,70}\bjacks?\b/;
  if (
    stated(supplied, /\b(?:supply|order|buy|plate|jacks?)\b/) &&
    turns.some((t) => !dealer.test(t) && /\b(?:our|my) (?:empty |existing )?patch panel\b/.test(t)) &&
    !/\b(?:new|order|buy|supply|replace) (?:the |our |my |another |new )?(?:jacks?|patch panel|plate)\b/.test(
      sanitise(transcript),
    )
  )
    add(heading, 'We’ll use your jacks, wall plate and patch panel.');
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
  if (
    !delegated &&
    (routes[0].cuts || confirmedOpenings) &&
    /\b(?:both|two|2) (?:access )?(?:cuts|openings)\b/.test(sanitise(transcript)) &&
    turns.some(
      (t) =>
        !dealer.test(t) &&
        /\b(?:go ahead|approved|clear to make|ok(?:ay)? to make)\b/.test(t) &&
        /\b(?:will|he'll|she'll|we'll|i'll|contractor|painter|plasterer)\b.{0,35}\bpatch\b.{0,36}\bpaint\b/.test(t) &&
        !exclusion.test(t) &&
        !doubtful.test(t) &&
        !/\b(?:you|pro\s?tech|ben) (?:will|can|to|should|need)\b/.test(t),
    ) &&
    !/\b(?:no cuts|no openings|avoid (?:cuts|openings)|leave (?:it|that) alone|don't cut|skip the cuts)\b/.test(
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
    )
      add('Testing and Handover', 'We’ll leave time during the visit for your team to try playback together.');
  }
}
