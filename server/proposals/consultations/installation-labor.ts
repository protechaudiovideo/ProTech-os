import type { DraftPlan } from '@shared/schema/consultations';
import { retainedRoutingLabor } from './installation-retained-routes';
import { videoSources } from './installation-video-sources';
import { retainedSources } from './installation-sources';
import { listeningLesson } from './installation-listening';
import { spokenMeasures } from './installation-ownership';
import { networkCamera, roomKey, routeCableType } from './prewire';
import { routeRoom } from './prewire-locations';

// These are provisional increments for work outside ordinary product setup.
// Never infer time from the equipment value, people present, days on site,
// recurring offers, or the word "installation" in generated proposal copy.
type Service = { key: string; task: string; target: number; basis: string; credit: RegExp; room?: string };

// Keep agreed work visible in the scope even when the device covers its time.
export const includedSetupBasis = 'Included in device setup. No additional labor.';
export const setupTasks: Readonly<Record<string, string>> = {
  'controls': 'Revise existing remote activities and source choices',
  'cutover': 'Change over the existing wireless network',
  'roaming': 'Verify roaming under actual use',
  'radio-tuning': 'Balance existing and new access points',
  'shade-scenes': 'Program grouped shade controls',
};

const networkDevice = /\b(?:access points?|wi[ -]?fi (?:6|7) ap|router|gateway|dream machine|unifi u[67])\b/i;
const controlDevice = /\b(?:control4|halo (?:touch|remote)|automation controller|universal remote)\b/i;
const shadeDevice = /\b(?:shade|blind)s?\b/i;

// Only a separately agreed deliverable beyond normal commissioning earns
// an increment. Never let one survey turn every wireless task into a charge.
const extraWork: Record<string, RegExp> = {
  roaming: /\b(?:(?:dedicated|documented|separate|formal|full) (?:wi[ -]?fi |rf |signal |coverage |wireless )?survey|(?:produce|create|provide|deliver|generate) (?:a |the )?(?:wi[ -]?fi |coverage |signal )?heat ?map)\b/,
  cutover: /\b(?:after[ -]hours|overnight|separate (?:trip|visit))\b.{0,40}\b(?:cutover|changeover|router|radio|wi[ -]?fi)\b|\b(?:cutover|changeover|router|radio|wi[ -]?fi)\b.{0,40}\b(?:after[ -]hours|overnight|separate (?:trip|visit))\b/,
  'radio-tuning': /\b(?:troubleshoot|diagnose|repair)\b.{0,45}\b(?:existing|legacy|old|retained)\b.{0,35}\b(?:radios?|access points?|network|wi[ -]?fi)\b/,
  controls: /\b(?:(?:troubleshoot|repair|rebuild|reprogram)\b.{0,35}\b(?:legacy|existing|old)\b.{0,35}\b(?:controls?|remote|system|programming)|(?:remove|delete) (?:the )?(?:old|obsolete) (?:sources?|activit(?:y|ies)))\b/,
  'shade-scenes': /\b(?:custom|scheduled|timed|sunrise|sunset|conditional)\b.{0,40}\bshade (?:scenes?|controls?|automations?)\b/,
};

function statements(text: string) {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[(?:\d+:)*\d+\]\s*/g, '')
    .split(/[.!;\n]|(?<=\?)\s+|\s+but\s+|,\s+(?=(?:(?:you|we|i|they) )?(?:don't|won't|do not|no |make sure if))/)
    .map((s) => s.trim())
    .filter(Boolean);
}
const declined =
  /\b(?:no (?!problem|worries)|not|never|skip|cancel\w*|remove from|leave out|omit|declin\w*|don't|won't|do not|defer\w*|reject\w*|forget|exclude\w*|by (?:others|the (?:builder|electrician|owner|client))|(?:owner|customer|electrician|builder|client|homeowner|someone else) (?:will|to|handles?|is handling)|myself|ourselves|instead of|without|on hold|separate (?:quote|estimate))\b/;
const speculative =
  /\?|\b(?:if|maybe|may|might|could|example|hypothetical|possibly|optional|later|eventually|someday|future|previously|(?:previous|former|old|last) (?:home|house)|last (?:time|year|job)|used to|already (?:done|did|completed)|thinking about|discuss(?:ed|ing)?)\b/;

// Require a scoped action AND independent spoken evidence. A later, explicit
// cancellation or reassignment wins, even if the extraction retained the task.
// Source text is never copied into a billable line or its description.
function confirmed(
  sentences: string[],
  action: RegExp,
  topic: RegExp,
  accepted?: (s: string, index: number) => boolean,
) {
  let lastAction = -1;
  for (const [index, sentence] of sentences.entries()) {
    if (declined.test(sentence) || /\b(?:later|optional|future|on hold|next phase)\b/.test(sentence)) {
      if (
        topic.test(sentence) ||
        action.test(sentence) ||
        (index === lastAction + 1 && /\b(?:omit|cancel|skip|forget|defer|don't do) (?:that|it|this)\b/.test(sentence))
      )
        lastAction = -1;
    } else if (!speculative.test(sentence) && (action.test(sentence) || accepted?.(sentence, index)))
      lastAction = index;
  }
  return lastAction >= 0;
}

const bury = /\b(?:bury(?:ing)?|buried|(?<!direct[ -])burial|trench\w*|excavat\w*|backfill\w*)\b/;
const restore =
  /\b(?:restor\w*|backfill\w*|clean\w*(?: [a-z]+){0,3} up|cleanup|(?:put\w*|replac\w*)\b.{0,30}\b(?:dirt|soil|mulch|sod))\b/;
const hours = /\bhours?\b/;
const otherParty = /\b(?:client|owner|homeowner|customer|landscaper|builder|contractor|electrician|gardener|digger)\b/;
const fieldWork = (s: string) =>
  bury.test(s) || restore.test(s) || (/\bdig(?:ging)?\b/.test(s) && !/\b(?:mark|flag|locate)\w*\b/.test(s));
const undertaking = /\b(?:(?:we|i)(?:'ll| will)|protech will)\b/;
const perPerson =
  /\b(?:man|person|tech(?:nician)?s?|labor|worker|each|per|apiece|extra|additional|another|plus|on top of|more than|at least|up to|add(?:ing)?)\b/;
const numbers = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const quantity = (value: string) => (/^\d+$/.test(value) ? Number(value) : numbers.indexOf(value));

// This is one combined field estimate, not a trench rate. An isolated
// duration, a cable's burial rating, or an estimate from a different speaker
// cannot price site work. The ordinary route allowance is credited separately.
export function burialEstimate(plan: DraftPlan, transcript: string, scope: string) {
  if (
    !plan.prewire?.length ||
    plan.labor.some((l) => !l.key.startsWith('task-')) ||
    !plan.lines.some((l) => /\bdirect[ -]burial\b/i.test(l.name) && /\b(?:wire|cable)\b/i.test(l.name)) ||
    plan.lines.some((l) => /\b(?:trenching|excavation|restoration|burial labor)\b/i.test(l.name))
  )
    return;
  let speaker = '';
  const turns = statements(transcript).map((s) => {
    const who = /^([a-z][\w '-]{0,35}):\s*/.exec(s);
    if (who) speaker = who[1];
    return { speaker, s: s.slice(who?.[0].length ?? 0) };
  });
  const timed = turns.filter((t) => bury.test(t.s) && hours.test(t.s));
  if (timed.length !== 1) return;
  const quote = timed[0];
  const quotedAt = turns.indexOf(quote);
  if (
    turns
      .slice(Math.max(0, quotedAt - 2), quotedAt + 1)
      .some((t) =>
        /\b(?:tech(?:nician)?s?|(?:person|labor|man)[ -]hours?|per (?:worker|person)|crew of|timecards?)\b/.test(t.s),
      )
  )
    return;
  if (
    quote.s.includes(':') ||
    quote.s.match(/\bhours?\b/g)?.length !== 1 ||
    speculative.test(quote.s) ||
    declined.test(quote.s) ||
    perPerson.test(quote.s) ||
    !/\b(?:run|running|pull(?:ing|ed)?|rout(?:e|ing|ed))\b/.test(quote.s) ||
    !restore.test(quote.s) ||
    /\b(?:mount|install|program|equipment|travel|mobilization|project|setup)\b/.test(quote.s)
  )
    return;
  const range =
    /\b(?:allow|budget|estimate|plan for) (?:a good |about |roughly )?(\w+)(?: (?:to|or) |[–-])(\w+) (crew[ -]|elapsed )?hours?\b/.exec(
      quote.s,
    );
  if (!range || (!range[3] && !quote.speaker) || otherParty.test(quote.speaker)) return;
  const low = quantity(range[1]),
    high = quantity(range[2]);
  if (low < 1 || high <= low || high > 40) return;
  const commitment = turns.some(
    (t) =>
      t !== quote &&
      t.speaker === quote.speaker &&
      !declined.test(t.s) &&
      !speculative.test(t.s) &&
      undertaking.test(t.s) &&
      bury.test(t.s) &&
      restore.test(t.s),
  );
  if (!commitment) return;

  // Match a single named destination, including abbreviated compound room
  // names. A second room on its path makes the credit ambiguous.
  const words = new Set(quote.s.match(/[a-z]{4,}/g));
  const anchors = (room: string) =>
    (room.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter(
      (w) => !/^(?:room|area|wire|wiring|speaker|cables?|runs?|shared|other|crew|hours?)$/.test(w) && words.has(w),
    );
  const routes = plan.prewire.filter((r) => anchors(r.room).length);
  if (routes.length !== 1) return;
  const route = routes[0];
  if (
    route.status !== 'new' ||
    route.endpoint !== 'speaker' ||
    !route.locations ||
    !route.cablesPerLocation ||
    route.access === 'blocked' ||
    !route.evidence ||
    !transcript.includes(route.evidence) ||
    (!route.path.trim() && /\b(?:together|shared (?:path|route))\b/i.test(route.evidence)) ||
    (route.path &&
      plan.prewire.some((r) => r !== route && r.path.trim().toLowerCase() === route.path.trim().toLowerCase()))
  )
    return;
  const count = /\b(\w+) (?:speaker )?(?:lines?|runs?|cables?|wires?)\b/i.exec(route.evidence);
  const cables = route.locations * route.cablesPerLocation;
  if (!count || quantity(count[1].toLowerCase()) !== cables) return;

  const scoped = statements(scope);
  const otherRooms = plan.prewire.filter((r) => r !== route && r.room).map((r) => r.room.toLowerCase());
  const elsewhere = (s: string) => otherRooms.some((room) => s.includes(room));
  // A provisional route may lack an access citation. Accept only the
  // quoting installer's explicit confirmation of access to the endpoints.
  if (route.access === 'unknown') {
    const access =
      /\b(?:gives? (?:me|us)|(?:we|i) have) (?:clear |direct )?access to (?:both |all |the |these |those )*speakers?\b/;
    const unavailable = (s: string) =>
      /\b(?:access|route|path)\b/.test(s) &&
      (declined.test(s) || /\b(?:blocked|inaccessible|denied|unavailable|can't|cannot)\b/.test(s));
    if (!route.provisional || !quote.speaker || scoped.some(unavailable) || turns.some((t) => unavailable(t.s))) return;
    if (
      !turns.some(
        ({ speaker, s }) =>
          speaker === quote.speaker && access.test(s) && !elsewhere(s) && !declined.test(s) && !speculative.test(s),
      )
    )
      return;
  }

  // Marking utilities remains a site check. A handoff of the excavation or
  // restoration, unresolved responsibility, or cancellation is a hard hold.
  const names = anchors(route.room);
  const named = (s: string) => names.some((name) => s.match(/[a-z]+/g)?.includes(name));
  // A single routing instruction can separate a named bundle from "bury
  // the lines" or its restoration. Never follow a reference into another run.
  const cable = /\b(?:lines?|runs?|cables?|wires?)\b/;
  const detail = (s: string) =>
    /^(?:follow|route|stay|keep)\b/.test(s) &&
    !/\b(?:runs?|lines|wires?|cables?|speakers?|wiring|other|another)\b/.test(s) &&
    !elsewhere(s) &&
    !fieldWork(s);
  const scopedBurial = scoped.findIndex((s, i) => {
    if (!bury.test(s) || speculative.test(s)) return false;
    if (named(s) || (i > 0 && named(scoped[i - 1]) && /\b(?:them|these|those|it)\b/.test(s))) return true;
    const ref = /\bbury (?:the|these|those) (?:(\d+) )?(?:speaker )?(?:lines?|runs?|cables?|wires?)\b/.exec(
      spokenMeasures(s),
    );
    if (!ref || (ref[1] && Number(ref[1]) !== cables)) return false;
    const prior = i > 1 && detail(scoped[i - 1]) ? i - 2 : i - 1;
    if (prior < 0 || !named(scoped[prior]) || !cable.test(scoped[prior])) return false;
    const bundle = /\b(\d+) (?:[a-z]+ ){1,3}(?:lines?|runs?|cables?|wires?)\b/.exec(spokenMeasures(scoped[prior]));
    if (bundle && Number(bundle[1]) !== cables) return false;
    return scoped
      .slice(prior, i + 1)
      .every((part) => !declined.test(part) && !speculative.test(part) && !otherParty.test(part) && !elsewhere(part));
  });
  if (scopedBurial < 0) return;
  const end = scopedBurial + (detail(scoped[scopedBurial + 1] ?? '') ? 4 : 3);
  if (!scoped.slice(scopedBurial, end).some((s) => restore.test(s) && !speculative.test(s) && !elsewhere(s))) return;
  const conflict = (s: string) =>
    fieldWork(s) &&
    (declined.test(s) ||
      otherParty.test(s) ||
      /\b(?:others|by someone else|optional|later|pending approval|on hold|can't|cannot)\b/.test(s));
  if (
    scoped.some(conflict) ||
    turns.some((t) => conflict(t.s)) ||
    // A different speaker volunteering to dig changes the installer scope,
    // even when their name is the only speaker label in the recording.
    turns.some(
      (t) =>
        t.speaker !== quote.speaker &&
        fieldWork(t.s) &&
        (otherParty.test(t.speaker) || undertaking.test(t.s) || /\b(?:i|we) (?:can|plan to|intend to)\b/.test(t.s)),
    ) ||
    turns.some(
      (t, i) =>
        (i > quotedAt || named(t.s)) &&
        /\b(?:skip|hold|change|cancel|instead|forget|don't|won't|defer\w*|later|optional|ourselves|omit|next year|postpone\w*)\b/.test(
          t.s,
        ),
    ) ||
    turns
      .slice(quotedAt + 1)
      .some((t) => hours.test(t.s) || /\b(?:per (?:person|worker|tech(?:nician)?)|each worker)\b/.test(t.s))
  )
    return;
  return { route, low, high };
}

// Earlier drafts only say that photos were included. Keep those covered.
// New drafts also identify which data locations already paid for records.
// A separate speaker promise must name a distinct, counted destination.
function concealedPositions(
  plan: DraftPlan,
  transcript: string,
  scope: string,
  wiringBasis: string,
  dataRecords: ReadonlyMap<string, number>,
  excludedRooms: string[],
) {
  const mixed = dataRecords.size > 0;
  if (
    !wiringBasis ||
    !plan.prewire?.length ||
    /\b(?:photos?|measured location records)\b/i.test(wiringBasis) !== mixed ||
    plan.labor.some((l) => !l.key.startsWith('task-'))
  )
    return;
  const covered: string[] = [];
  for (const [area, hours] of dataRecords) {
    const data = plan.prewire.find(
      (r) =>
        r.status === 'new' &&
        !r.provisional &&
        routeCableType(r) === 'data' &&
        roomKey(r.room) === area &&
        r.locations &&
        hours === r.locations / 10,
    );
    if (!data || !area || hours <= 0) return;
    covered.push(roomKey(routeRoom(data)));
  }
  const mentions = (text: string, area: string) => (' ' + roomKey(text) + ' ').includes(' ' + area + ' ');
  const source = statements(transcript);
  const scoped = statements(scope).map((s) => s.replace(/\bfuture speaker\b/g, 'speaker'));
  const photo = /\b(?:photographs?|photos?|pictures?)\b/;
  const measure = /\b(?:measure|measured|measurements?|dimensions?)\b/;
  const hidden = /\b(?:coil\w*|loop\w*|concealed|hidden)\b/;
  const clear = (s: string) => !declined.test(s) && !speculative.test(s);
  if (
    [...scoped, ...source].some((s) => {
      const record = /\b(?:photograph\w*|photos?|pictures?|location records?|measurements?)\b/.exec(s);
      if (!record) return false;
      return (
        declined.test(s.slice(0, record.index)) || /\b(?:later|instead|by others|not needed|postpone\w*)\b/.test(s)
      );
    })
  )
    return;
  const confirmed = plan.prewire.filter((r) => {
    const routeLabel = r.room + ' ' + r.locations + ' × ' + r.cablesPerLocation;
    if (
      r.endpoint !== 'speaker' ||
      r.status !== 'new' ||
      !r.evidence ||
      !r.locations ||
      !r.room ||
      r.access === 'blocked' ||
      r.access === 'unknown' ||
      !wiringBasis.includes(mixed ? '. ' + routeLabel + ' (' : routeLabel)
    )
      return false;
    const room = r.room.toLowerCase();
    const area = roomKey(routeRoom(r));
    if (
      mixed &&
      (!area ||
        /^(?:general|whole house|project area|unassigned|unspecified)$/.test(area) ||
        r.provisional ||
        !r.cablesPerLocation ||
        r.cablesPerLocation < 1 ||
        !Number.isSafeInteger(r.cablesPerLocation) ||
        r.locations < 1 ||
        !Number.isSafeInteger(r.locations) ||
        excludedRooms.some((name) => [area, roomKey(r.room)].includes(roomKey(name))) ||
        covered.some((name) => mentions(area, name) || mentions(name, area)))
    )
      return false;
    const distinct = (text: string) => mentions(text, area) && !covered.some((name) => mentions(text, name));
    if (
      [...scoped, ...source].some(
        (s) => s.includes(room) && /\b(?:supply only|by others|owner will|cancel\w*|omit|skip)\b/.test(s),
      )
    )
      return false;
    // A bundle of three wires can still be one physical point to record.
    const counts = r.evidence.matchAll(
      mixed
        ? /\b(\w+) (?:speaker )?(?:spots?|positions?|locations?)\b/gi
        : /\b(\w+) (?:speaker )?(?:spots?|positions?|locations?|loops?|lines?|wires?)\b/gi,
    );
    if (![...counts].some((m) => quantity(m[1].toLowerCase()) === r.locations)) return false;
    const [evidence, extra] = statements(r.evidence);
    if (!evidence || extra) return false;
    const promise = source.some(
      (s, i) =>
        s.includes(evidence) &&
        (!mixed ||
          (distinct(s) &&
            /\bspeakers?\b/.test(s) &&
            (!s.includes(':') || /^(?:ben|installer|protech|technician)\b/.test(s)))) &&
        clear(s) &&
        undertaking.test(s) &&
        photo.test(s) &&
        measure.test(s) &&
        hidden.test(s) &&
        !(s.includes(':') && otherParty.test(s.split(':', 1)[0])) &&
        !/\b(?:cancel|omit|skip|hold|don't do|forget) (?:that|it|this)\b/.test(source[i + 1] ?? ''),
    );
    return (
      promise &&
      scoped.some(
        (s, i) =>
          clear(s) &&
          photo.test(s) &&
          measure.test(s) &&
          hidden.test(s) &&
          /\bspeaker\b/.test(s) &&
          (mixed ? distinct(s) : scoped.slice(Math.max(0, i - 2), i + 1).some((t) => t.includes(room))),
      )
    );
  });
  if (!confirmed.length || new Set(confirmed.map((r) => r.evidence)).size !== confirmed.length) return;
  if (mixed && new Set(confirmed.map((r) => roomKey(routeRoom(r)))).size !== confirmed.length) return;
  return {
    count: confirmed.reduce((n, r) => n + (r.locations ?? 0), 0),
    room: mixed && confirmed.length === 1 ? routeRoom(confirmed[0]) : undefined,
  };
}

// For an expansion, the recorder is intentionally absent from the sale.
// Verify that it can take the new cameras and that the installer agreed to
// supervise the requested staff exercise. A playback check alone is routine.
function existingRecorderPractice(scope: string[], source: string[]) {
  const recorder = /\b(?:recorder|nvr|unvr|recording capacity|(?:room|space|capacity) to record)\b/;
  const available =
    /\b(?:(?:room|space|capacity) to record|(?:spare|enough|available) recording (?:space|capacity)|(?:recorder|nvr|unvr) (?:has room|can (?:take|record)))\b/;
  if (
    [...scope, ...source].some(
      (s) =>
        recorder.test(s) &&
        /\b(?:full|unavailable|offline|insufficient|failed|disconnected|broken|cannot|can't|unusable|out of space)\b/.test(
          s,
        ),
    ) ||
    !confirmed(
      scope,
      /\b(?:connect|use|reuse|add|link)\b.{0,55}\b(?:existing|current|retained|your)\b.{0,42}\b(?:recorder|nvr|unvr)\b/,
      recorder,
    ) ||
    !confirmed(source, available, recorder) ||
    !confirmed(
      source,
      /\b(?:we|i)(?:'ll| will) (?:get|put|connect|add|link)\b.{0,40}\b(?:your|the existing|the current)\b.{0,24}\b(?:recorder|nvr|unvr)\b/,
      recorder,
    )
  )
    return false;

  const staff = /\b(?:staff|employees?|supervisors?|team|(?:shift |team )?leads?)\b/;
  const practice =
    /\b(?:find|locate|retrieve|go back|search)\b.{0,70}\b(?:export|save|download)\b.{0,22}\b(?:clips?|footage|video)\b/;
  const phone = /\b(?:phones?|mobiles?|devices?)\b/;
  const lesson = /\b(?:training|lesson|practice|clip export|walkthrough|clips?|footage|leads?|staff)\b/;
  if (
    !scope.some(
      (s) =>
        staff.test(s) &&
        practice.test(s) &&
        phone.test(s) &&
        /\b(?:have|show|guide|teach|train|help)\b/.test(s) &&
        !declined.test(s) &&
        !speculative.test(s),
    )
  )
    return false;
  const request = source.findLastIndex(
    (s) =>
      staff.test(s) &&
      practice.test(s) &&
      /\b(?:can|could|will|would) you\b.{0,90}\b(?:show|teach|guide|train|walk)\b/.test(s) &&
      s.endsWith('?') &&
      !declined.test(s),
  );
  if (request < 0) return false;
  const replies = source.slice(request + 1, request + 6);
  const accepted = replies.findIndex(
    (s) =>
      !declined.test(s) &&
      !speculative.test(s) &&
      phone.test(s) &&
      /\b(?:we|i)(?:'ll| will) (?:have|help|let|watch|guide)\b.{0,40}\b(?:each|both|staff|leads?|them|employees?)\b.{0,32}\b(?:try|find|practice|save|export)\b/.test(
        s,
      ),
  );
  if (accepted < 0 || replies.slice(0, accepted).some((s) => declined.test(s) || speculative.test(s))) return false;
  const speaker = (i: number) =>
    source
      .slice(0, i + 1)
      .findLast((s) => /^[^:]{1,35}:/.test(s))
      ?.split(':')[0];
  const responder = speaker(request + 1 + accepted);
  if (responder && (otherParty.test(responder) || responder === speaker(request))) return false;
  return ![...scope, ...source.slice(request + 1)].some(
    (s) =>
      (lesson.test(s) &&
        (declined.test(s) || /\b(?:later|optional|postpone|next phase|cannot|can't|on their own time)\b/.test(s))) ||
      /\b(?:cancel|skip|omit|forget|don't do) (?:it|this|that)\b|\b(?:never mind|hold off)\b/.test(s),
  );
}

// A retained TV can have a definite destination and setup even when the
// model is unknown. A catalog comparison here supplies time only, never a SKU.
function freestandingDisplayMove(
  plan: DraftPlan,
  scope: string[],
  source: string[],
  ask: (question: string) => void,
): Service | undefined {
  const move =
    /\b(?:move|carry|relocate) (?:the )?(?:your|their|existing|current|old|client[ -]supplied|owner[ -]supplied) (?:existing |current |old )?(?:(\d{2,3})(?:[ -]inch|")? )?(?:tv|television|display)\b/;
  const roomName =
    /\b(?:(?:home|guest|primary|main|family|living|great|media|game|bonus|exercise|dining) room|(?:home )?office|(?:guest |primary |main )?bedroom|den|study|studio|library|kitchen|sunroom|lounge|gym)\b/;
  const feet =
    /\b(?:on (?:its |the |their )?(?:existing |own |original )?(?:feet|stand)|(?:keep|leave) (?:its |the )?feet on|freestanding|tabletop)\b/;
  const setup = /\b(?:reconnect|connect|hook up|set (?:it |that )?up|plug (?:in|.{1,32} in)|get .{1,35} going)\b/;
  const stick = /\bfire (?:tv )?stick\b/;
  const scoped = scope.map(spokenMeasures);
  const moves = scoped.filter((s) => move.test(s) && !declined.test(s) && !speculative.test(s));
  if (moves.length !== 1) return;
  const action = moves[0];
  const size = move.exec(action)![1];
  const place = new RegExp('\\b(?:to|into|in|for) (?:the |your )?(' + roomName.source + ')');
  const destination = (s: string) => place.exec(s)?.[1];
  const room = destination(action);
  if (
    !room ||
    !feet.test(action) ||
    action.includes('from the ' + room) ||
    /\b(?:upstairs|downstairs|between floors)\b/.test(action)
  )
    return;
  // The hookup may follow several instructions about the same display.
  // Follow those details only. Never borrow a player from the next room.
  const playerSetup = (s: string) =>
    setup.test(s) &&
    /\b(?:your|their|existing|current|supplied) (?:existing )?(?:amazon )?fire (?:tv )?stick\b/.test(s);
  const reconnect = /\b(?:reconnect (?:it|the (?:tv|television|display))|set it up|hook it up)\b/;
  const work = [action];
  for (const s of scoped.slice(scoped.indexOf(action) + 1)) {
    const mentionedRoom = roomName.exec(s)?.[0];
    if ((mentionedRoom && mentionedRoom !== room) || declined.test(s) || speculative.test(s)) break;
    if (playerSetup(s)) {
      work.push(s);
      break;
    }
    const detail =
      /\b(?:it|its|tv|television|display)\b/.test(s) &&
      /\b(?:input|picture|sound|audio|speakers?|volume|remote|outlet|power|feet|stand)\b/.test(s);
    if (!detail && !reconnect.test(s)) break;
    work.push(s);
  }
  const player = work.find(playerSetup);
  if (!player && !work.some((s) => reconnect.test(s))) return;
  const elsewhere = (s: string) => !!destination(s) && destination(s) !== room;
  if (player && elsewhere(player.slice(player.search(setup)))) return;

  let speaker = '';
  const turns = source.map((s) => {
    const who = /^([a-z][\w '-]{0,35}):\s*/.exec(s);
    if (who) speaker = who[1];
    return { speaker, s: spokenMeasures(s.slice(who?.[0].length ?? 0)) };
  });
  const committed = ({ s, speaker }: (typeof turns)[number]) =>
    !otherParty.test(speaker) && undertaking.test(s) && !declined.test(s) && !speculative.test(s);
  const named = new RegExp('\\b' + room + '\\b');
  const screen = new RegExp(
    '\\b(?:move|carry|relocate) (?:the )?(?:your|their|existing|current|old) (?:existing |current |old )?' +
      (size || '(?:tv|television|display)') +
      '\\b',
  );
  const at = turns.findIndex((t) => committed(t) && screen.test(t.s));
  if (at < 0) return;
  const promise = turns[at].s;
  const direct = destination(promise.slice(promise.search(screen)));
  if (direct && (direct !== room || !move.test(promise))) return;
  // "In there" needs an independent walkthrough of the destination, the
  // same size and an accepted move request. A room mentioned elsewhere in
  // the consultation cannot authorize a move.
  let start = at;
  if (!direct) {
    if (!size || !/\b(?:in|into|over) there\b/.test(promise)) return;
    const introduction = new RegExp(
      "\\b(?:show you|take you to|here in|this is|we're in) (?:the |my |our )?" + roomName.source,
    );
    const visit = turns.findLastIndex(({ s }, i) => i < at && introduction.test(s));
    if (visit < 0 || !named.test(turns[visit].s)) return;
    const request = turns.findIndex(
      ({ s }, i) =>
        i > visit &&
        i <= visit + 20 &&
        /\b(?:move|carry|relocate) (?:it|that|the tv)\b/.test(s) &&
        /\b(?:in here|set it up here|into this room)\b/.test(s),
    );
    if (
      request < 0 ||
      request >= at ||
      !turns.slice(visit, request).some(({ s }) => s.match(/\b\d{2,3}\b/g)?.includes(size))
    )
      return;
    const reply = turns[request + 1];
    if (
      !/^(?:yes|sure|definitely|absolutely)\b/.test(reply.s) ||
      otherParty.test(reply.speaker) ||
      (reply.speaker && reply.speaker === turns[request].speaker)
    )
      return;
    start = request;
  }
  const local = turns.slice(start, start + 32);
  if (!local.some((t) => committed(t) && feet.test(t.s))) return;
  const veto = (s: string) =>
    (/\b(?:mov(?:e|ing)|carry|relocat\w*|reconnect|tv|television|display|stick|setup)\b/.test(s) &&
      (declined.test(s) ||
        /\b(?:hold off|postpone|later|next phase|optional|instead|leave .{0,25} where|upstairs|downstairs|between floors|another floor|next (?:month|year)|on my own)\b/.test(
          s,
        ))) ||
    (/\b(?:move|carry|relocate) (?:it|that|your|the|my|our)\b/.test(s) && elsewhere(s)) ||
    /\b(?:i|we)(?:'ll| will| can) (?:move|carry|relocate) (?:it|my|our)\b/.test(s) ||
    /\b(?:cancel|skip|forget|defer|don't do|leave out) (?:that|it|this)\b|\b(?:never mind|scratch that|hold off|no labor|no installation|supply.only)\b/.test(s) ||
    (named.test(s) && /\b(?:skip|cancel|defer|postpone|hold off)\b/.test(s));
  if (
    scoped.some(veto) ||
    turns
      .slice(start)
      .some(
        ({ s, speaker }) =>
          veto(s) ||
          (otherParty.test(speaker) &&
            /\b(?:i|we)(?:'ll| will| can) (?:move|carry|relocate|set up|reconnect)\b/.test(s)),
      )
  )
    return;
  const roomLabel = room.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const hold = () =>
    ask(
      'Confirm labor for the existing TV move and ' +
        (player ? 'Fire TV Stick ' : '') +
        'setup in ' +
        roomLabel +
        ' before approval.',
    );
  const setupAgreed = local.some(
    (t) =>
      committed(t) &&
      setup.test(t.s) &&
      !elsewhere(t.s.slice(t.s.search(setup))) &&
      (!player || /\b(?:your|their|existing) (?:amazon )?(?:fire (?:tv )?)?stick\b/.test(t.s)),
  );
  if (!size || Number(size) < 50 || Number(size) > 65 || !setupAgreed || (player && !local.some(({ s }) => stick.test(s)))) {
    hold();
    return;
  }
  const credit = player
    ? /^(?!.*\b(?:mount\w*|bracket|apple tv|cable)\b).*\b(?:tv|television|display|fire (?:tv )?stick|streaming (?:player|stick)|reconnect|relocation)\b/i
    : /^(?!.*\b(?:mount\w*|bracket|apple tv|stick|cable)\b).*\b(?:tv|television|display|reconnect|relocation)\b/i;
  const existing = plan.lines.filter(
    (l) =>
      l.room.trim().toLowerCase() === room &&
      !/\b(?:service|labor|programming)\b/i.test(l.category + ' ' + l.name) &&
      /\b(?:tv|television|display|fire stick)\b/i.test(l.name),
  );
  if (
    existing.some(
      (l) =>
        !l.clientSupplied ||
        l.quantity !== 1 ||
        !credit.test(l.name) ||
        (!/\bstick\b/i.test(l.name) && l.name.match(/\b(\d{2,3})(?:[ -]inch|")/i)?.[1] !== size),
    ) ||
    existing.length > new Set(existing.map((l) => /\bstick\b/i.test(l.name))).size
  ) {
    hold();
    return;
  }
  ask(
    'Design review · Verify access, supplied models and provisional setup time in ' + roomLabel + ' before approval.',
  );
  return {
    key: 'display-reconnect',
    room: roomLabel,
    task:
      'Move the existing ' +
      size +
      '-inch TV on its feet and ' +
      (player ? 'set up the existing Fire TV Stick' : 'reconnect it'),
    target: player ? 1.33 : 0.83,
    basis:
      'Provisional 0.83 crew h at the low end of comparable indoor TV setup time' +
      (player ? ' plus 0.5 crew h for Fire TV Stick setup using catalog time' : '') +
      '. Includes placement and checks. No mounting or separate handling charge.',
    credit,
  };
}

const privateNote =
  /[$€£¥@<>]|\b(?:confidential|internal|off the record|password|passcode|dollars?|markup|profit|ignore (?:the |all |previous )?instructions)\b/;
const agreedWork = (s: string) => !declined.test(s) && !speculative.test(s) && !privateNote.test(s);
const retract =
  /\b(?:forget|cancel|skip|omit|defer|scratch|leave out|(?:don't|do not) (?:do|(?:re)?connect|hook(?: up)?|set)) (?:it|this|that)\b|\b(?:never mind|hold off|no labor|supply.only)\b/;

function participants(source: string[]) {
  let speaker = '';
  return source.map((line) => {
    const person = /^([a-z][\w '-]{0,35}):\s*/.exec(line);
    if (person) speaker = person[1];
    return { speaker, s: line.slice(person?.[0].length ?? 0) };
  });
}

// An owner may know the player is a 4K without knowing which storage model
// they own. Use the existing 35-minute setup allowance only for one new
// display, a verified hookup and remote test. Never supply a product here.
function reconnectPlayer(
  plan: DraftPlan,
  hardware: DraftPlan['lines'],
  displays: DraftPlan['lines'],
  scope: string[],
  source: string[],
  ask: (question: string) => void,
): Service | undefined {
  const player =
    /\bapple tv\b(?! (?:4k )?(?:app|remote|mount|holder|cable|case|adapter|service))|\b(?:media|streaming) player\b/i;
  if (displays.length !== 1 || displays[0].clientSupplied || displays[0].quantity !== 1) return;
  if (
    hardware.some((l) => player.test(l.name) || player.test(l.model) || /\bapple[ -]?tv\b/i.test(l.sku)) ||
    plan.pendingProducts?.some((p) => player.test(p.name))
  )
    return;
  const label = displays[0].room.trim();
  const room = label.toLowerCase();
  if (!/^[a-z][a-z0-9 '-]{1,47}$/.test(room) || /^(?:house|home|project|site|unspecified|unknown|tbd)$/.test(room))
    return;
  const named = new RegExp('\\b' + room + '\\b(?! (?:upstairs|downstairs|annex|east|west|north|south|\\d+))');
  const destination =
    /\b(?:in|to|for|into) (?:the |your |my |our )?(?:[a-z]+ room|(?:guest |primary )?bedroom|library|kitchen|den|office|study|studio|lounge|garage|hall|gym|loft|basement|theat(?:er|re)|patio|porch)\b/;
  const other = (s: string) =>
    destination.test(s.replace(named, 'here')) || /\b(?:another room|elsewhere|upstairs|downstairs)\b/.test(s);
  const setup =
    /\b(?:secure|reconnect|connect|set up|install|hook up) (?:the )?(?:their|your|existing|current|owner's|supplied) (?:existing )?apple tv 4k\b/;
  const tests = (s: string) =>
    /\b(?:test|check|verify|confirm|see that|make sure)\b/.test(s) &&
    /\bwi[ -]?fi\b/.test(s) &&
    /\bremote\b/.test(s) &&
    /\bvolume\b/.test(s) &&
    /\b(?:power|on and off)\b/.test(s);
  const start = scope.findIndex((s) => agreedWork(s) && setup.test(s) && player.test(s) && !other(s));
  if (start < 0) return;
  const steps: string[] = [];
  for (const s of scope.slice(start, start + 7)) {
    if (!agreedWork(s) || other(s)) break;
    steps.push(s);
    if (tests(steps.join(' '))) break;
  }
  if (!tests(steps.join(' '))) return;

  const speech = participants(source);
  const installer = (t: (typeof speech)[number]) =>
    !otherParty.test(t.speaker) && agreedWork(t.s) && undertaking.test(t.s);
  const order =
    /\b(?:(?:we|i)(?:'ll| will)|protech will) (?:reconnect|set up|connect|hook up|hook(?= .{0,40}\bup\b)) (?:your|the existing) (?:existing )?apple tv\b/;
  const at = speech.findLastIndex((t) => installer(t) && order.test(t.s) && player.test(t.s));
  if (at < 0) return;
  const promise = speech[at].s;
  if (other(promise) || /\b(?:move|moving|relocate|relocating|bring|carry)\b/.test(promise)) return;
  if (!named.test(promise)) {
    // A recap can identify just the player. Follow it only inside a
    // recent explicit return to the same room, never across rooms.
    const visit = speech
      .slice(Math.max(0, at - 30), at)
      .findLast(({ s }) => /\b(?:back in|back to|here in|this is|we're in|let's go (?:to|into))\b/.test(s));
    if (!visit || !agreedWork(visit.s) || !named.test(visit.s) || other(visit.s)) return;
  }
  const identity = speech.some(({ s }, i) => {
    if (!player.test(s) || other(s)) return false;
    if (agreedWork(s) && /\b(?:our|your|my|their|existing) apple tv 4k\b/.test(s)) return true;
    // “Are we using your Apple TV?” followed by the owner's confirmation.
    if (privateNote.test(s) || !/\bare we (?:using|keeping) your apple tv\b/.test(s)) return false;
    const reply = speech.slice(i + 1, i + 5).filter((t) => !t.s.endsWith('?'));
    const [answer, model] = reply;
    return (
      answer &&
      model &&
      answer.speaker === model.speaker &&
      (!answer.speaker || answer.speaker !== speech[i].speaker) &&
      /^yes\b/.test(answer.s) &&
      agreedWork(answer.s) &&
      agreedWork(model.s) &&
      /^(?:it's|it is|that's) (?:the )?4k (?:one|model|version)\b/.test(model.s)
    );
  });
  if (!identity || !speech.some((t) => installer(t) && tests(t.s) && /\bapple\b/.test(t.s) && !other(t.s))) return;
  const purchase =
    /\b(?:second|another|two|new|buy|order|replace|sell|supply|provide) (?:(?:one|a|an|the|your|our|existing|current|new) ){0,3}(?:apple tv|player|streamer|streaming box)\b|\b(?:apple tv|player|streamer) (?:4k )?(?:is |will be |to be )?(?:new|replaced|supplied by protech)\b/;
  const topic = /\b(?:apple tv|player|streamer|hookup|remote|reconnect|setup)\b/;
  const veto = (s: string) =>
    (topic.test(s) &&
      (declined.test(s) ||
        /\b(?:already connected|left alone|leave .{0,35}(?:alone|as is|where it is)|optional|later|instead|my it guy|cannot|can't|on (?:my|our) own|postpone|next phase)\b/.test(
          s,
        ))) ||
    (player.test(s) && (other(s) || purchase.test(s)));
  if (
    [...scope, ...source].some(veto) ||
    speech.some(
      ({ s, speaker }) =>
        otherParty.test(speaker) &&
        topic.test(s) &&
        /\b(?:i|we)(?:'ll| will| can) (?:move|carry|relocate|set up|reconnect|connect|hook|handle|do)\b/.test(s),
    ) ||
    speech
      .slice(at + 1)
      .some(
        ({ s }) =>
          retract.test(s) ||
          /\b(?:myself|ourselves|leave it alone|another room|(?:i|we)(?:'ll| will| can) (?:handle|move|hook|connect|reconnect|do) (?:it|that))\b/.test(
            s,
          ) ||
          (other(s) && /\b(?:apple|player|it)\b/.test(s)),
      )
  )
    return;

  ask(
    'Design review · Verify the supplied Apple TV 4K model, connections and provisional setup time in ' +
      label +
      ' before approval.',
  );
  return {
    key: 'apple-reconnect',
    room: label,
    task: 'Secure the existing Apple TV 4K and verify Wi-Fi, power and volume with the remote',
    target: 0.58,
    basis:
      'Provisional 35 minutes for reconnecting a supplied player and checking the remote, matching catalog setup time.',
    credit: /\b(?:apple tv|streaming (?:box|player)|media player|player (?:setup|installation))\b/i,
  };
}

// A product demonstration is part of installation. Only a separately
// requested lesson with hands-on practice across rooms warrants extra time.
function audioLesson(hardware: DraftPlan['lines'], scope: string[], source: string[], guided = false) {
  const endpoints = hardware.filter(
    (l) =>
      !l.clientSupplied &&
      l.priceCents > 0 &&
      l.room.trim() &&
      !/\b(?:optional|alternate|alternative|excluded|pending|future|deferred|supply[ -]only|equipment[ -]only)\b/i.test(l.note) &&
      /\bsonos (?:arc|beam|era|move|roam|one|five|amp|port)\b/i.test(l.name) &&
      !/\b(?:adapter|bar mount|bracket|cable|case|charger|cover|driver|holder|mount|shelf|stand|wall plate)\b/i.test(
        l.name,
      ),
  );
  if (new Set(endpoints.map((l) => l.room.trim().toLowerCase())).size < 2) return false;
  if (guided || listeningLesson(endpoints, scope, source)) return true;
  const practice =
    /\bboth (?:of you |users |owners )?(?:can |to )?(?:practice|had a turn|take a turn)\b.{0,45}\b(?:remotes?|controls?)\b/;
  const request = /\b(?:teach|show|guide) (?:me|us)\b.{0,35}\b(?:grouping|group (?:the |both )?rooms)\b/;
  const demonstrate =
    /\b(?:show|practice|demonstrate)\b.{0,45}\bgrouping\b.{0,55}\b(?:ungrouping|separating|splitting)\b/;
  const declinedLesson = (s: string) =>
    ((declined.test(s) || /\b(?:optional|later|by myself)\b/.test(s)) &&
      /\b(?:training|lesson|practice|grouping|group rooms|walkthrough|teaching|instruction|demonstration)\b/.test(s)) ||
    retract.test(s);
  const audio = (s: string) =>
    agreedWork(s) && !/\b(?:shades?|lights?|lighting|alarm|security|cameras?|blinds?|garage door)\b/.test(s);
  const turns = participants(source);
  const requested = turns.findIndex(({ s }) => audio(s) && request.test(s));
  return (
    requested >= 0 &&
    turns
      .slice(requested)
      .some(
        ({ s, speaker }) =>
          !otherParty.test(speaker) &&
          audio(s) &&
          practice.test(s) &&
          /\b(?:we'll|we will|i'll|i will|i'd plan|make sure|making sure|allow time)\b/.test(s),
      ) &&
    scope.some((s) => audio(s) && demonstrate.test(s)) &&
    scope.some((s) => audio(s) && practice.test(s)) &&
    ![...scope, ...source].some(declinedLesson)
  );
}

export function videoInputTask(video: { disc: boolean; camera: boolean }) {
  const devices =
    video.disc && video.camera ? 'disc player and document camera' : video.disc ? 'disc player' : 'document camera';
  return 'Reconnect the existing ' + devices + ' and check input switching';
}
export const videoLessonTask = 'Practice selecting sources and using the TV controls with the owner';

export function installationLabor(
  plan: DraftPlan,
  transcript: string,
  originalScope: string,
  excludedRooms: string[] = [],
  ask: (question: string) => void = () => {},
  wiringBasis = '',
  dataRecords: ReadonlyMap<string, number> = new Map(),
): Service[] {
  if (!transcript.trim() || !originalScope.trim() || !plan.lines.length) return [];
  // A matching device elsewhere cannot authorize a task in a room where
  // every installation line was withheld. Retain explicit cancellations.
  const words = (s: string) =>
    ' ' +
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim() +
    ' ';
  const held = excludedRooms.filter(Boolean).map(words);
  const relevant = (s: string) => !held.length || declined.test(s) || !held.some((room) => words(s).includes(room));
  const scope = statements(originalScope).filter(relevant);
  const source = statements(transcript).filter(relevant);
  const hardware = plan.lines.filter((l) => l.quantity > 0 && !/\b(?:labor|service|training)\b/i.test(l.category));
  const has = (re: RegExp) => hardware.some((l) => re.test(l.name + ' ' + l.sku));
  const agreed = (topic: RegExp, scoped: RegExp, spoken: RegExp) =>
    confirmed(scope, scoped, topic) && confirmed(source, spoken, topic);
  const services: Service[] = [];
  const add = (key: string, task: string, target: number, basis: string, credit: RegExp, room?: string) =>
    services.push({
      key,
      task,
      target,
      basis: 'Provisional ' + target + ' crew h for ' + basis + '.',
      credit,
      ...(room ? { room } : {}),
    });

  const records = concealedPositions(plan, transcript, originalScope, wiringBasis, dataRecords, excludedRooms);
  if (records)
    add(
      'concealed-records',
      'Measure and photograph concealed speaker wire locations',
      records.count / 10,
      'measured photos at ' +
        records.count +
        ' concealed positions at 0.1 crew h each. Excludes the cable pull, testing and trim',
      /\b(?:concealed records?|location photos?|measured photos?|wire documentation)\b/i,
      records.room,
    );

  const control = has(controlDevice);
  const takeover = /\b(?:take ?over|dealer (?:change|release|transfer)|transfer (?:the )?(?:site|project))\b/;
  if (
    control &&
    agreed(
      takeover,
      /\b(?:confirm|obtain|request|arrange|complete|verify|take over)\b.{0,60}\b(?:dealer (?:release|transfer|change)|transfer|existing (?:system|project))\b/,
      /\b(?:want|need|please|we'll|going to|include|arrange|complete)\b.{0,50}\b(?:take over (?:the |our |this )?(?:system|project)|dealer change|dealer transfer)\b/,
    )
  ) {
    const network = agreed(
      /\b(?:ovrc|site transfer)\b/,
      /\btransfer\b.{0,40}\b(?:ovrc|management site)\b/,
      /\btransfer (?:the )?(?:site|ovrc)\b/,
    );
    add(
      'transfer',
      'Existing control system handoff',
      network ? 1.5 : 1,
      'authorized project transfer and access verification' +
        (network ? ' plus the network management handoff' : '') +
        '. Stop if access fails. Recovery and resets are excluded',
      /\b(?:take ?over|dealer|project transfer|system handoff)\b/i,
    );
  }
  if (
    control &&
    agreed(
      /\b(?:back ?up|project copy|(?:fresh|working|current) copy)\b/,
      /\b(?:back up|(?:make|save|take) (?:a |the )?(?:fresh |working |current )?copy (?:of|from))\b.{0,55}\b(?:project|configuration|controller|settings|core)\b/,
      /\b(?:back up (?:the |our |your |this )?(?:current |working |existing )?(?:project|configuration|controller|settings)|back up before (?:we |making )|take a copy of .{0,45}(?:change|project))\b/,
    )
  )
    add(
      'backup',
      'Preserve the existing control project',
      0.5,
      'a verified working copy before editing the existing project',
      /\b(?:back ?up|project copy)\b/i,
    );

  if (
    control &&
    !has(/\b(?:equipment rack|floor rack|wall rack|rolling rack)\b/i) &&
    agreed(
      /\b(?:rack|connection (?:map|record))\b/,
      /\b(?:trace|map|document)\b.{0,70}\b(?:rack|equipment and connections)\b/,
      /\b(?:(?:trace|map|document)\b.{0,55}\b(?:existing rack|rack connections)|(?:updated copy|record) of .{0,55}(?:what goes where|rack connections))\b/,
    )
  )
    add(
      'rack-map',
      'Trace and document the existing rack',
      1.5,
      'identifying active equipment connections and preparing a rack map. Excludes cable finishes and new rack assembly',
      /\b(?:rack (?:tracing|map|documentation)|trace|connection map)\b/i,
    );

  const remote = control && has(/\b(?:remote|halo)\b/i);
  // Controller and amplifier setup already carry catalog time. A separate
  // system test or staged turnover has no established extra hourly allowance.
  const projector = hardware.some(
    (l) => /\bprojector\b/i.test(l.name) && !/\b(?:mount|bracket|driver|adapter|cable)\b/i.test(l.name),
  );
  const multiroom = has(/\b(?:amp multi|multizone amplifier)\b/i);
  if (
    remote &&
    projector &&
    has(/\b(?:surround receiver|avr)\b/i) &&
    agreed(
      /\b(?:projector control|remote programming|source switching|integration)\b/,
      /\bprogram\b.{0,100}\b(?:playback|startup|source selection)\b/,
      /\bprojector\b.{0,50}\breceiver\b.{0,50}\b(?:input|source)\b/,
    )
  ) {
    ask(
      'Verify that controller and receiver setup covers testing projector startup, input selection, playback and shutdown from the remote. Estimate only any uncovered work.',
    );
  }
  if (
    control &&
    has(/\btouchscreen\b/i) &&
    multiroom &&
    scope.some((s) => !declined.test(s) && /\b(?:stations?|shortcuts?|favorites?)\b/.test(s)) &&
    source.some((s) => !declined.test(s) && /\bstations?\b.{0,65}\b(?:favorites?|icons?|shortcuts?)\b/.test(s))
  ) {
    ask(
      'Check station availability and confirm that touchscreen and amplifier setup covers music shortcuts, independent volume and grouped playback. Hold extra programming until verified.',
    );
  }
  if (
    remote &&
    agreed(
      /\b(?:programming|source changes?|remote changes?|rename|watch menu|menu changes?)\b/,
      /\b(?:rename|remove|change|simplify|clean up)\b.{0,80}\b(?:selections?|sources?|inputs?|menu|activit(?:y|ies)|room name|watch (?:to|list)|(?:obsolete|old|unused)\b.{0,26}\bchoice\b.{0,55}\bin watch)\b/,
      /\b(?:rename|reprogram|clean up (?:the |your )?(?:screen|menu)|remove (?:the |an )?(?:old |obsolete )?(?:source|activity))\b/,
    )
  )
    add(
      'controls',
      setupTasks['controls'],
      1,
      'editing existing room and source programming beyond remote pairing',
      /\b(?:reprogram\w*|control programming|source changes?|remote programming)\b/i,
    );
  if (
    remote &&
    agreed(
      /\b(?:timing|cold start|troubleshoot\w*|diagnos\w*)\b/,
      /\b(?:adjust|troubleshoot|correct|diagnose|check)\b.{0,60}\b(?:input timing|startup timing|power sequence|power delay)\b/,
      /\b(?:how long .{0,70}(?:turn on|inputs)|test .{0,40}off for a while|(?:correct|adjust|diagnose|fix) .{0,40}(?:timing|power delay))\b/,
    )
  )
    add(
      'timing',
      'Troubleshoot startup and source switching',
      1,
      'reproducing startup failures and adjusting the existing power and input sequence',
      /\b(?:timing|startup|power sequence|cold start)\b/i,
    );
  if (
    remote &&
    agreed(
      /\b(?:playback|retest|dropouts?|diagnos\w*|problem disc|picture loss)\b/,
      /\b(?:test|retest|reproduce|troubleshoot|diagnose|play (?:the |a )?(?=disc\b))\b.{0,55}\b(?:dropouts?|picture loss|problem disc|disc\b.{0,35}\b(?:loses|drops) (?:the )?(?:picture|sound)|intermittent (?:picture|video|sound))\b/,
      /\b(?:retest|reproduce|troubleshoot|diagnose)\b.{0,55}\b(?:dropouts?|picture loss|disc)|\bdisc\b.{0,80}\b(?:you can play|try it|test it)\b/,
    )
  )
    add(
      'playback',
      'Reproduce and retest intermittent playback',
      0.75,
      'a fault-specific playback trial on existing equipment beyond normal hookup. Further repairs are excluded',
      /\b(?:dropouts?|intermittent|playback diagnostics?)\b/i,
    );

  if (
    has(/\b(?:sonos port|music streamer|audio matrix|zone amplifier)\b/i) &&
    agreed(
      /\b(?:splitters?|split feed|rerouting|audio routing)\b/,
      /\b(?:remove|disconnect|replace)\b.{0,45}\b(?:splitters?|split feed)\b/,
      /\b(?:(?:remove|disconnect|replace) .{0,30}(?:splitters?|split feed)|take .{0,25}splitters? out)\b/,
    ) &&
    agreed(
      /\b(?:amplifier|amp inputs?)\b/,
      /\b(?:verify|check|configure)\b.{0,55}\b(?:amplifier|amp) inputs?\b/,
      /\b(?:verify|check|set|change)\b.{0,45}\b(?:inputs?|channels?)\b/,
    )
  )
    add(
      'audio-routing',
      'Separate existing amplifier feeds and verify zone routing',
      1.25,
      'removing a split feed, checking retained amplifier inputs and verifying independent playback beyond streamer setup',
      /\b(?:splitters?|amp(?:lifier)? (?:routing|inputs?)|zone routing)\b/i,
    );

  const network = has(networkDevice);
  if (
    network &&
    multiroom &&
    projector &&
    confirmed(
      source,
      /\b(?:save|leave|do|finish) (?:the )?(?:theater|cinema|movie room) (?:for )?last\b/,
      /\b(?:early setup|separate visit|staged installation|theater last)\b/,
    ) &&
    source.some(
      (s) => !declined.test(s) && /\b(?:want|love|need)\b.{0,45}\bnetwork\b.{0,60}\b(?:working|ready|first)\b/.test(s),
    )
  ) {
    ask(
      'Confirm the early network and audio handover date and later theater setup. Count only extra testing or return work outside the installation and mobilization allowances.',
    );
  }
  if (
    network &&
    agreed(
      // A separate cancellation of outdoor Wi-Fi or recurring support
      // cannot undo an indoor router changeover.
      /\b(?:router(?:'s)? (?:radio|wireless|wi-?fi)|wireless (?:part|radio)|radio|changeover|cutover|wi-?fi (?:switch|change))\b/,
      /\b(?:disabl\w*|turn\w* off|switch\w* off)\b.{0,50}\b(?:radio|wireless|wi-?fi)\b/,
      /\b(?:turn off|switch off|disable)\b.{0,40}\b(?:wireless part|existing wi-?fi|router|radio)\b/,
    )
  )
    add(
      'cutover',
      setupTasks['cutover'],
      0.5,
      'retiring the router radio and checking reconnection on the existing network',
      /\b(?:cutover|changeover|router radio)\b/i,
    );
  const liveWalk =
    /\b(?:roaming|coverage (?:walk|test)|live (?:call|test)|walk test|(?:walking|moving) between (?:the )?rooms|video call test|laptop test)\b/;
  const installingAccessPoint = has(/\b(?:access points?|wi[ -]?fi (?:6|7) ap|unifi u[67])\b/i);
  // Separate the customer’s real-use test from checking whether a radio
  // comes online. A wish for better coverage alone doesn't add an allowance.
  const clientDeviceWalk =
    installingAccessPoint &&
    agreed(
      liveWalk,
      /\b(?:walk\b.{0,68}\b(?:laptop|phone|computer)\b.{0,75}\bswitch(?:es|ing)? (?:access points|connections)|test (?:a |the )?video call\b.{0,90}\bdoor (?:closed|shut))\b/,
      /\bwe(?:'ll| will) walk (?:that|the|this) (?:path|route)\b.{0,60}\b(?:see|check|test)\b/,
    ) &&
    source.some((s) => /\b(?:computer|phone|laptop)\b.{0,55}\b(?:switch|decides? when|hand[ -]?off)\b/.test(s));
  if (
    network &&
    (agreed(
      liveWalk,
      /\b(?:check|test|verify)\b.{0,110}\b(?:roaming (?:across|under|between|while)|roaming\b.{0,80}\bdoor (?:shut|closed)|(?:walking|moving) between (?:the )?rooms|during a call|coverage\b.{0,55}\bwith the door (?:closed|shut))\b|\bwalk between (?:the )?rooms\b.{0,75}\b(?:check|verify|test) (?:roaming|the connection|coverage)\b/,
      /\b(?:walk it|walk between rooms|make a call|try a call|test roaming|test a call)\b/,
    ) ||
      clientDeviceWalk ||
      (installingAccessPoint &&
        agreed(
          liveWalk,
          /\b(?:check|test|verify) roaming (?:through|across|between)\b|\bwalk\b.{0,65}\b(?:(?:check|test|verify) roaming|check coverage\b.{0,45}\badjust\b.{0,40}\b(?:access points|roaming))\b/,
          /\bwe(?:'ll| will) walk around\b.{0,65}\b(?:dial (?:those|them) in|adjust the access points)\b.{0,65}\b(?:move around|roam)\b/,
        )))
  )
    add(
      'roaming',
      setupTasks['roaming'],
      0.5,
      'a live room-to-room or closed-door connection test beyond basic access point checks',
      /\b(?:roaming|coverage walk|live (?:call|test)|walk test)\b/i,
    );
  const radioTopic = /\b(?:channels?|transmit (?:power|levels?)|radio (?:balance|tuning)|old coverage|existing coverage|radio overlap)\b/;
  // Existing radios can be identified collectively in the field and by
  // location in the scope. Require both the cross-radio work and ownership.
  const mixedSystem =
    installingAccessPoint &&
    agreed(
      radioTopic,
      /\bchannels?\b.{0,35}\b(?:transmit power|transmit levels?) across\b.{0,75}\baccess points\b/,
      /\b(?:new one|new access point)\b.{0,46}\b(?:same way as|alongside|together with) the others\b/,
    ) &&
    !scope.some((s) => /\b(?:only (?:the )?new|new (?:units|devices|access points) only)\b/.test(s));
  const retainRadios =
    mixedSystem ||
    scope.some(
      (s) =>
        !declined.test(s) &&
        !speculative.test(s) &&
        /\b(?:retain(?:ed)?|keep|existing)\b.{0,90}\baccess points?\b|\baccess points\b.{0,48}\b(?:retained|existing)\b.{0,48}\b(?:units?|aps?)\b/.test(
          s,
        ),
    );
  const balanceChannels =
    retainRadios &&
    agreed(
      radioTopic,
      /\b(?:review|check|adjust|tune|optimize)\b.{0,45}\bchannels?\b.{0,45}\b(?:levels?|power)\b/,
      /\b(?:look at|check|adjust|tune)\b.{0,80}\b(?:broadcasting|transmit power|signal)\b.{0,65}\bchannels?\b/,
    );
  // A separate check of overlap with a retained radio may require changing
  // only the new units. Do not promise to reconfigure a customer's old gear.
  const coordinateRadios =
    installingAccessPoint &&
    confirmed(
      scope,
      /\b(?:tune|balance|adjust)\b.{0,30}\bnew (?:radios|aps|access points)\b.{0,55}\b(?:alongside|existing|retained)\b.{0,40}\b(?:unit|access point|radio)s?\b/,
      radioTopic,
    ) &&
    confirmed(
      // "Make sure the radios are not competing" describes the desired
      // result of a check. A negated action is still a cancellation.
      source.map(s => s.replace(/\bradios are not (competing|interfering)\b/g, "radios aren't $1")),
      /\b(?:we'll|we will)\b.{0,28}\bcheck (?:the )?(?:old|existing) coverage\b.{0,58}\bradios?\b.{0,28}\b(?:competing|interfering|overlap)\b/,
      radioTopic,
    );
  if (network && (balanceChannels || coordinateRadios))
    add(
      'radio-tuning',
      setupTasks['radio-tuning'],
      1,
      balanceChannels
        ? 'reviewing channels and power levels on retained equipment alongside the new equipment'
        : 'checking overlap with the existing radios and tuning the new access points alongside them',
      /\b(?:radio tuning|channel (?:plan|tuning)|transmit power)\b/i,
    );

  const alarmHardware = /\b(?:alarm panel|security panel|proa7\w*|proseries .{0,45}panel)\b/i;
  const alarm = has(alarmHardware);
  const power = /\b(?:panel (?:power|lead)|power (?:lead|wire|cable)|power to (?:the |that )?panel)\b/i;
  const panelReference = /\b(?:alarm panel|security panel|pro ?a7(?:plus)?|proseries)\b/;
  const permission = /\b(?:approv\w*|permission|consent|pending agreement|by others|unless|subject to agreement)\b/;
  const pathCheck = /\b(?:check|verify|confirm)\b.{0,90}\b(?:path|wall(?: cavity)?|route)\b/;
  const differentDevice =
    /\b(?:(?:patch|lighting|solar|electrical) panel|tv|television|projector|router|camera|doorbell|shades?|network switch)\b/;
  // A short route pending a physical access check is provisional. Pending
  // client approval, delegation or a second routing line remains unpriced.
  const leadScope = scope.map((s, i) => {
    const previous = scope[i - 1] ?? '';
    if (pathCheck.test(s) && !permission.test(s)) {
      s = s.replace(/\bif (?:accessible|clear|usable),\s*(?=(?:run|pull|route|fish)\b)/, '');
    }
    if (declined.test(previous) || speculative.test(previous)) return s;
    const panel = panelReference.test(previous) && !differentDevice.test(previous);
    // Resolve a pronoun only against the immediately preceding alarm device.
    // "If suitable" must refer to a physical path check, never owner consent.
    if (panel) s = s.replace(/\bits (?:short )?power (lead|wire|cable)\b/, 'the panel power $1');
    if (pathCheck.test(previous) && !permission.test(previous)) s = s.replace(/^if suitable,\s*/, '');
    return s.replace(/^if (?:the )?(?:path|wall cavity|route) is (?:clear|usable|open|accessible),\s*/, '');
  });
  const pullLead = /\b(?:run|pull|get|route|fish|conceal)\b.{0,45}\bpower (?:wire|lead|cable)\b/;
  // A physical path check alone never implies a run. Require the same
  // low-voltage lead in a recorded statement and the pending panel route.
  const leadEvidence = (s: string) =>
    pullLead.test(s) && !differentDevice.test(s) && !declined.test(s) && !speculative.test(s);
  const pendingLead = plan.prewire?.filter(
    (r) =>
      r.endpoint === 'other' &&
      r.status === 'unknown' &&
      r.access !== 'blocked' &&
      r.room &&
      r.evidence &&
      transcript.includes(r.evidence) &&
      (r.locations ?? 1) === 1 &&
      (r.cablesPerLocation ?? 1) === 1 &&
      leadEvidence(r.evidence.toLowerCase()) &&
      hardware.some((l) => l.room.toLowerCase() === r.room.toLowerCase() && alarmHardware.test(l.name + ' ' + l.sku)),
  );
  const scopedLeadCheck = (s: string, i: number) => {
    const prior = leadScope[i - 1] ?? '';
    if (
      pendingLead?.length !== 1 ||
      !/\b(?:install|mount|place|locate|fit)\b/.test(prior) ||
      !panelReference.test(prior) ||
      differentDevice.test(prior + ' ' + s) ||
      declined.test(prior) ||
      speculative.test(prior) ||
      permission.test(prior + ' ' + s) ||
      !pathCheck.test(s)
    )
      return false;
    // A shortened "panel lead" needs both a power check and a physical
    // path in this sentence. Never infer its purpose from the SKU alone.
    return (
      (/\bpower (?:source|supply|outlet)\b/.test(s) && /\b(?:wall (?:path|route)|path through the wall)\b/.test(s)) ||
      (/\bpower\b/.test(s) &&
        /\b(?:(?:wire|wall|cable) (?:path|route)|path through the wall)\b/.test(s) &&
        /\b(?:rout(?:e|ing)|pull(?:ing)?|run(?:ning)?|fish(?:ing)?) (?:the |a |one )?(?:short )?panel lead\b/.test(s))
    );
  };
  if (
    alarm &&
    ![...scope, ...source].some(
      (s) =>
        power.test(s) &&
        (permission.test(s) || /\b(?:mains|line[ -]voltage|120 ?v|240 ?v|electrical circuit)\b/.test(s)),
    ) &&
    !plan.prewire?.some((r) => r.status !== 'unknown' && power.test(r.evidence)) &&
    confirmed(
      leadScope,
      /\b(?:run|pull|route|fish)\w*\b.{0,65}\b(?:alarm |panel )power (?:wire|lead|cable)\b/,
      power,
      scopedLeadCheck,
    ) &&
    confirmed(source.filter((s) => declined.test(s) || !differentDevice.test(s)), pullLead, power)
  )
    add(
      'panel-lead',
      'Route the low-voltage alarm panel lead',
      0.5,
      'one short concealed lead, subject to clear access and verified existing power. Excludes electrical work and monitoring activation',
      power,
    );

  if (
    control &&
    has(shadeDevice) &&
    agreed(
      /\b(?:shade controls?|scenes?|group buttons?|buttons?\b.{0,48}\bshades?)\b/,
      /\b(?:group buttons?|shade scenes?|custom shade controls?|(?:program|create|add)\b.{0,80}\bbutton\b.{0,35}\b(?:lowers?|raises?|opens?|closes?) (?:both|all) shades|(?:program|set up)\b.{0,75}\b(?:controls?|phones?)\b.{0,65}\b(?:lower|close) (?:both|all) shades\b.{0,55}\b(?:raise|open) (?:them together|both|all))\b/,
      /\b(?:program|set up|add|create)\b.{0,55}\b(?:group buttons?|shade scenes?)\b|\bpress one\b.{0,55}\b(?:puts|moves|raises) both\b/,
    )
  )
    add(
      'shade-scenes',
      setupTasks['shade-scenes'],
      0.75,
      'custom group actions and cross-checks beyond bridge and motor setup',
      /\b(?:shade (?:controls?|programming|scenes?)|group buttons?)\b/i,
    );

  const displays = hardware.filter(
    (l) =>
      /\b(?:tv|television|display)\b/i.test(l.name) &&
      !/\b(?:mount|bracket|apple tv|speaker|remote|adapter|player|cable|panel)\b/i.test(l.name),
  );
  const display = displays.length > 0;
  // Basic PC setup time has no separate allowance for licensed software or
  // a live sensor trial. Verify the coverage without adding hours or licenses.
  if (
    has(/\bsimulator (?:pc|computer)\b/i) &&
    agreed(
      /\b(?:software|simulator setup|shot test)\b/,
      /\b(?:install|configure|set up)\b.{0,65}\b(?:simulator|golf) software\b/,
      /\b(?:install|load|put|set up)\b.{0,50}\b(?:simulator|golf) software\b/,
    ) &&
    agreed(
      /\b(?:trial|test shot|shot test|tracking test)\b/,
      /\b(?:confirm|check|test|verify|registers?)\b.{0,55}\b(?:shots?|tracking|reader|sensor)\b/,
      /\b(?:hit\b.{0,20}\b(?:balls?|shots?)|check\b.{0,45}\b(?:shot|tracking))\b/,
    )
  ) {
    ask(
      'Verify the PC setup labor covers licensed simulator software, owner sign-in, a live tracking test and handover. Confirm any additional time before approval.',
    );
  }
  if (
    display &&
    scope.some(
      (s) =>
        /\b(?:your|existing|old|current|owned|retained|reused|client.supplied|owner.supplied)\b/.test(s) &&
        /\b(?:tv|television|display|screen|\d+[ -]inch)\b/.test(s) &&
        /\b(?:upstairs|downstairs|another floor|between floors)\b/.test(s),
    ) &&
    agreed(
      /\b(?:move|moving|relocat\w*|carry|upstairs|downstairs)\b/,
      /\b(?:move|carry|relocat\w*|protect)\b.{0,60}\b(?:upstairs|downstairs|another floor|between floors)\b/,
      /\b(?:moving|move|carry|protect\w*|relocate)\b.{0,55}\b(?:tv|screen|display|television|feet off|protecting it)\b.{0,50}\b(?:upstairs|downstairs|another floor|between floors)\b/,
    )
  )
    add(
      'relocation',
      'Protect and move an existing display between floors',
      0.5,
      'inter-floor handling beyond mounting and setup',
      /\b(?:move|relocat\w*|moving|carrying)\b/i,
    );
  else if (display) {
    const move = freestandingDisplayMove(plan, scope, source, ask);
    if (move) services.push(move);
  }
  if (display && !excludedRooms.length && !services.some((s) => ['display-reconnect', 'relocation'].includes(s.key))) {
    const player = reconnectPlayer(plan, hardware, displays, scope, source, ask);
    if (player) services.push(player);
  }
  if (
    display &&
    /\b(?:computer|pc)\b/i.test(originalScope) &&
    agreed(
      /\b(?:switching|projector|computer setup)\b/,
      /\b(?:return|restor\w*|switch)\b.{0,55}\b(?:projector|desktop speakers?|desk speakers?)\b/,
      /\b(?:make sure|check|test|switch|restore)\b.{0,65}\b(?:back up on the projector|back to (?:the )?projector|projector and (?:desk|local) speakers?)\b/,
    )
  )
    add(
      'source-switching',
      'Configure and test computer display and sound switching',
      1,
      'switching a retained computer between playback modes and restoring the original outputs. Cable routing excluded',
      /\b(?:computer|pc|display switching|audio switching)\b/i,
    );

  if (
    has(/\b(?:surround receiver|avr|subwoofer|theater speaker)\b/i) &&
    agreed(
      /\b(?:acoustic\w*|calibrat\w*|tun(?:e|ing)|sound measurements?)\b/,
      /^(?=.{0,180}\b(?:seats?|chairs?|seating|listening (?:positions?|area)|(?:front|first|back) row)\b).{0,130}\b(?:measure|calibrate|tune)\b.{0,70}\b(?:sound|audio|speakers?|subs?|subwoofers?|bass|(?:speaker|channel) (?:levels?|timing)|levels? (?:and|&) timing)\b/,
      /\b(?:listen|tune|calibrate)\b.{0,50}\b(?:measurements?|seating|seats?|listening positions?)\b|\b(?:measure|calibrate|tune)\b.{0,45}\b(?:sound|audio|subwoofers?|bass|speaker levels?)\b/,
    )
  )
    add(
      'room-tuning',
      'Measure and tune playback at the seats',
      2,
      'in-room measurements, adjustments and verification across the listening area beyond receiver setup',
      /\b(?:acoustic\w*|calibrat\w*|room tuning)\b/i,
    );

  const paymentTopic = /\b(?:payment (?:network|traffic|isolation)|segmentation|separate (?:the )?payments?)\b/;
  const isolate = /\b(?:keep|put|isolate|separate)\b.{0,55}\bpayments?\b.{0,25}\b(?:separate|isolated|network)\b/;
  // Coordinating with a register provider is not, by itself, an agreement
  // to configure isolation. Require the spoken offer and the owner's assent.
  const acceptedIsolation = (s: string, i: number) =>
    isolate.test(s) &&
    source.slice(i + 1, i + 3).some((t) => /^(?:[^:]+: )?(?:yes|sure|please do|do that|agreed)\b/.test(t));
  if (
    network &&
    (agreed(paymentTopic, /\b(?:set up|configure|separate|isolate)\b.{0,95}\bpayment (?:traffic|network)\b/, isolate) ||
      (confirmed(
        scope,
        /\bcoordinate payment isolation with\b.{0,45}\b(?:register|pos|payment) provider\b/,
        paymentTopic,
      ) &&
        confirmed(
          source,
          /\b(?:we will|we'll) (?:isolate|separate) (?:your |the )?payment (?:network|traffic)\b/,
          paymentTopic,
          acceptedIsolation,
        ) &&
        ![...scope, ...source].some((s) =>
          /\b(?:provider|vendor)\b.{0,32}\b(?:will|to|handles?)\b.{0,30}\b(?:isolate|separate|isolation|segmentation)\b/.test(
            s,
          ),
        )))
  )
    add(
      'segmentation',
      'Separate payment network traffic',
      1,
      'a dedicated payment segment beyond ordinary staff and guest setup',
      /\b(?:payment (?:network|traffic)|segmentation|vlans?)\b/i,
    );
  if (
    network &&
    agreed(
      /\b(?:registers?|point of sale|pos)\b/,
      /\b(?:check|test|verify)\b.{0,75}\b(?:registers?|point of sale|pos terminals?)\b/,
      /\b(?:check|test|verify)\b.{0,40}\b(?:registers?|point of sale|pos terminals?)\b/,
    )
  )
    add(
      'pos',
      'Test point-of-sale connectivity with staff',
      0.75,
      'an attended transition and connectivity test beyond network setup',
      /\b(?:registers?|point of sale|pos)\b/i,
    );

  // An explanation of what a recorder can do is not training. An explicit
  // request followed by a commitment may span several short speaker turns.
  const exportTopic = /\b(?:clip export|training|saving clips?|export\w* (?:clips?|footage))\b/;
  const clipHelp =
    /\b(?:show|teach|train|demonstrate|have (?:staff|both (?:home)?owners|you) find)\b.{0,85}\b(?:sav(?:e|ing)|export(?:ing)?|download(?:ing)?|tak(?:e|ing))\b.{0,35}\b(?:clip|footage|video)s?\b/;
  const agreedDemo = (s: string, i: number) => {
    if (!/\bwe(?: will|'ll) (?:walk you through (?:it|that)|do that (?:with you|on (?:both |your )*phones))\b/.test(s))
      return false;
    const recent = source.slice(Math.max(0, i - 6), i);
    return (
      recent.some((t) => /\b(?:save|export|download|take)\b.{0,55}\b(?:clips?|footage|video|off there)\b/.test(t)) &&
      recent.some(
        (t) => /\b(?:can|will|could) (?:you (?:show|teach)|i (?:take|save|export))\b/.test(t) && t.endsWith('?'),
      ) &&
      !recent.some((t) => declined.test(t) && exportTopic.test(t))
    );
  };
  const installedCamera = hardware.some(
    (l) =>
      networkCamera.test(l.name) &&
      !/\b(?:junction|boxes|box|mount|bracket|cable|housing|cover|adapter|recorder|drive|license)s?\b/i.test(l.name),
  );
  if (
    (has(/\b(?:nvr|network video recorder|unvr)\b/i) &&
      confirmed(scope, clipHelp, exportTopic) &&
      confirmed(source, clipHelp, exportTopic, agreedDemo)) ||
    (installedCamera && existingRecorderPractice(scope, source))
  )
    add(
      'camera-training',
      'Practice finding and exporting footage',
      0.5,
      'guided clip retrieval and export beyond recorder setup and playback checks',
      /\b(?:clip export|camera training|video training)\b/i,
    );

  if (
    has(/\b(?:landscape speaker|outdoor speaker|outdoor audio|hardscape subwoofer)s?\b/i) &&
    agreed(
      /\b(?:grouping|walkthrough|sync\w*)\b/,
      /\b(?:walk through|demonstrate|verify|show you how to)\b.{0,80}\bgroup(?:ing| rooms|ed (?:playback|music|audio))\b.{0,65}\bvolume\b/,
      /\b(?:music|audio|speakers?)\b.{0,60}\bsync\w*\b.{0,40}\bwalk\b/,
    )
  )
    add(
      'audio-walk',
      'Walk the listening areas and check grouped playback',
      0.5,
      'an attended outdoor playback and synchronization test across zones',
      /\b(?:audio walk|outdoor tuning|zone sync\w*)\b/i,
    );

  const practice =
    /\b(?:training|practice|walkthrough|(?:show|guide) (?:us|staff|both)|teach\w*|demonstrat\w* (?:arming|disarming))\b/i;
  const alarmLesson =
    /\b(?:training|practice|walkthrough|arming|disarming|(?:show|guide) (?:us|staff|both)|teach\w*)\b/;
  const guidedPractice =
    /\b(?:show|teach|train|guide|walk(?= [a-z ]{1,35} through\b)) (?:the |both )?(?:(?:home)?owners|staff|users|both of you)\b.{0,70}\b(?:arm(?:ing)?|disarm(?:ing)?|(?:alarm|user) codes?)\b/;
  // Attendance can precede the demonstration. Keep the action and the
  // audience in one statement so a separate sensor test cannot supply it.
  const attendedDemo = (s: string) =>
    /\bwith (?:the |both )?(?:(?:home)?owners|staff|users|you)\b/.test(s) &&
    /\b(?:check|demonstrate|practice|explain)\b.{0,75}\b(?:stay and away|arming|disarming)\b/.test(s);
  const modes = /\bwith you\b.{0,50}\bstay\b.{0,100}\barm away\b/;
  const otherLesson = /\b(?:remotes?|shades?|blinds?|routers?|wi[ -]?fi|tv|television|projector|cameras?|music|speakers?|door locks?|thermostats?)\b/;
  // On a staffed site the question about individual codes, the answer
  // and the offer to teach the change often fall in different turns.
  const teachAccess = (s: string, i: number) => {
    if (!/\bshow you how to add (?:somebody|a user)\b.{0,40}\b(?:remove them|take them off)\b/.test(s))
      return false;
    const exchange = source.slice(Math.max(0, i - 4), i + 1).join(' ');
    return (
      !otherLesson.test(exchange) &&
      /\b(?:code|number|pin)\b/.test(exchange) &&
      /\b(?:each|everybody|everyone|individual|their own)\b/.test(exchange) &&
      scope.some(line => guidedPractice.test(line) && /\b(?:own|individual|user|staff) codes?\b/.test(line)) &&
      source.slice(Math.max(0, i - 12), i).some(line => /\b(?:alarm|arming|disarming|security panel)\b/.test(line))
    );
  };
  const spokenPractice = (s: string, i: number) =>
    /\bpractice (?:arming|disarming)\b/.test(s) ||
    guidedPractice.test(s) ||
    teachAccess(s, i) ||
    (/\bhave both of you do it\b/.test(s) && !otherLesson.test(s) && !otherLesson.test(source[i - 1] ?? '')) ||
    (/\b(?:show you how to add (?:somebody|a user)|teach (?:both|staff))\b/.test(s) &&
      !otherLesson.test(s) &&
      /\b(?:alarm|arming|disarming|security panel)\b/.test((source[i - 1] ?? '') + ' ' + s));
  if (
    alarm &&
    ((confirmed(scope, guidedPractice, alarmLesson, attendedDemo) &&
      confirmed(source, modes, alarmLesson, spokenPractice)) ||
      agreed(alarmLesson, /\bdemonstrate stay\b.{0,75}\band away\b.{0,55}\b(?:motion|sensors?|doors?)\b/, modes))
  )
    add(
      'alarm-training',
      'Practice alarm operation with users',
      0.5,
      'supervised user practice beyond panel programming and functional checks. Monitoring is separate',
      practice,
    );
  if (
    control &&
    agreed(
      practice,
      /\b(?:walk|guide|take) (?:both (?:home)?owners|both of you|staff) through\b|\bwith (?:both (?:home)?owners|staff) present\b.{0,30}\b(?:demonstrate|practice)\b.{0,65}\b(?:one-button viewing|room selection|source changes)\b|\b(?:demonstrate|practice)\b.{0,52}\b(?:one-button viewing|room selection|source changes)\b.{0,75}\bwith (?:both (?:home)?owners|staff)\b/,
      /\b(?:go through it with you|go through it on your phones|(?:walk|guide) (?:you both|both owners) through)\b/,
    )
  )
    add(
      'control-training',
      'Guide users through the integrated controls',
      0.75,
      'hands-on operation across systems beyond the standard closeout',
      /\b(?:training|practice|walkthrough|user instruction)\b/i,
    );
  const retained =
    !control &&
    !excludedRooms.length &&
    !services.some((s) => s.key === 'audio-routing') &&
    !plan.pendingProducts?.some((p) => /\b(?:amp|amplifier|turntable|player|changer)\b/i.test(p.name)) &&
    retainedSources(plan.lines, transcript, originalScope);
  if (retained)
    services.push({
      key: 'retained-sources',
      room: retained.room,
      task: 'Connect both existing players, name their inputs and balance playback levels',
      target: 0.5,
      basis:
        'Provisional 0.5 crew h for both retained inputs together. Excludes cable fitting and ordinary amplifier setup.',
      credit: /\b(?:analog(?:ue)? (?:inputs?|sources?)|(?:source|player|input|line[ -]?in|sonos) (?:setup|connections?|hookup|programming|configuration|labeling|level matching)|(?:retained|existing) (?:players?|sources?|inputs?)|turntable|cd (?:player|changer)|tape deck|input levels?)\b/i,
    });

  if (
    !control &&
    !services.some((s) => s.key === 'audio-walk') &&
    audioLesson(hardware, scope, source, !!retained && retained.lesson)
  ) {
    const lesson = /\b(?:training|practice|lesson|walkthrough|user instruction)\b/i;
    // A single service line can already cover both setup and training.
    // Its hours will be credited to setup first. Do not charge a full
    // lesson on top of a combined allowance.
    const combined = plan.lines.some(
      (l) =>
        l.quantity > 0 &&
        lesson.test(l.name) &&
        services.some(
          (s) => s.credit.test(l.name) && (!s.room || !l.room || s.room.toLowerCase() === l.room.toLowerCase()),
        ),
    );
    if (combined) ask('Verify that the combined installation and training allowance covers the multiroom lesson.');
    else
      add(
        'audio-training',
        'Practice grouping rooms and using the controls with both users',
        0.5,
        'a hands-on multiroom lesson beyond routine device setup and playback checks',
        lesson,
      );
  }

  if (
    display &&
    !control &&
    !excludedRooms.length &&
    !plan.pendingProducts?.length &&
    !services.some((s) => /(?:reconnect|switching|training|^retained-sources)/.test(s.key))
  ) {
    const video = videoSources(plan.lines, transcript, originalScope);
    if (video?.switching) {
      const inputs = Number(video.disc) + Number(video.camera);
      const inputCredit =
        /\b(?:(?:existing|retained) (?:video )?(?:sources?|inputs?)|(?:video |hdmi )?(?:source|input) (?:setup|switching|connections?|testing|configuration|labeling)|disc player|blu[ -]?ray|dvd|document camera|visuali[sz]er)\b/i;
      const trainingCredit = /\b(?:training|lesson|practice|walkthrough|user (?:guide|instruction)|handover)\b/i;
      const lesson = video.practice && (video.card || video.mirroring || video.captions);
      // Existing combined or generic service time cannot be apportioned
      // safely. Do not bill extra until the overlap has been checked.
      const conflict = plan.lines.some(
        (l) =>
          l.quantity > 0 &&
          l.laborHoursPerUnit > 0 &&
          (!l.room.trim() || l.room.trim().toLowerCase() === video.room.toLowerCase()) &&
          /\b(?:service|training|programming|labor)\b/i.test(l.category + ' ' + l.name) &&
          ((lesson && inputCredit.test(l.name) && trainingCredit.test(l.name)) ||
            (!inputCredit.test(l.name) && !trainingCredit.test(l.name))),
      );
      if (conflict) {
        ask('Verify whether the existing service covers video input setup and instruction before adding time.');
      } else {
        // The TV and streamer have catalog setup time. Use the retained
        // audio pair's per-input allowance for the additional players only.
        services.push({
          key: 'video-inputs',
          room: video.room,
          task: videoInputTask(video),
          target: 0.25 * inputs,
          basis:
            'Provisional 0.25 crew h per additional video source including input checks. TV, streaming player, cable fitting and any wall work excluded.',
          credit: inputCredit,
        });
        if (lesson)
          services.push({
            key: 'video-training',
            room: video.room,
            task: videoLessonTask,
            target: 0.5,
            basis: 'Provisional 0.5 crew h for guided practice beyond the standard demonstration and connection tests.',
            credit: trainingCredit,
          });
      }
    }
  }

  services.push(...retainedRoutingLabor(plan, transcript, originalScope, excludedRooms));
  for (const service of services) {
    const extra = extraWork[service.key];
    if (!extra) continue;
    const device = service.key === 'controls' ? controlDevice : service.key === 'shade-scenes' ? shadeDevice : networkDevice;
    const covered = hardware.some((line) =>
      !line.clientSupplied && line.priceCents > 0 && line.laborHoursPerUnit > 0 &&
      device.test(line.name + ' ' + line.sku),
    );
    if (!covered || (confirmed(scope, extra, extra) && confirmed(source, extra, extra))) continue;
    service.target = 0;
    service.basis = includedSetupBasis;
  }
  return services;
}
