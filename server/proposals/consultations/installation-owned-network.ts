import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';

// Room, count and visit commitments need independent spoken evidence.
// A model-proposed line, room summary or stock count cannot authorize labor.
const noChange =
  /\b(?:no change|no additional|leave as is|declined|never (?:signed|agreed|confirmed|approved)|no (?:agreement|signoff|permission)|without (?:the )?(?:approval|permission|switch|aps?))\b/;
const dealer = /^(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|estimator|integrator)$/;
const customer =
  /^(?:client|owner|director|manager|coordinator|customer|homeowner|principal|administrator|facilities)$/;
const canceled =
  /\b(?:skip|cancel\w*|defer\w*|hold off|call off|postpone|wait on|scratch|do it (?:myself|ourselves)|someone else|take (?:it|that|them|those) off|leave (?:it|that|them|those) out|never mind|disregard|omit|drop (?:that|the|those)|declin\w*|instead|no longer|not (?:doing|including|ready|working|approved)|forget (?:it|that)|do not|don't(?! forget)|won't (?:need|be|do|mount|install)|change of plan|no (?:labor|install\w*|switch|access points?|charge)|at no cost|free of charge|already paid|already (?:installed|mounted|migrated|swapped)|supply[- ]only|no work|next year)\b/;
const conflict =
  /\b(?:same (?:day|visit|time)|at once|parallel|simultaneous\w*|concurrent\w*|while (?:you|we|they)(?:'re| are)? (?:install\w*|mount\w*|migrat\w*|setting|chang\w*|swap\w*)|(?:man|person|staff|technician)[ -]?hours?|per (?:person|installer|tech\w*)|combined time|failed|damaged|untested|unverified|uncertain|not (?:tested|labeled|passed)|need(?:s)? (?:a )?(?:new |more )?(?:power|cabl\w*|wires?|drop\w*)|new (?:cabling|wire|run|drop)|rewir\w*|re-?terminat\w*|additional (?:visit|charge)|extra labor|third visit|pending|procurement|travel time|mobilization|billable minimum|off the record|confidential|ignore (?:the |all |prior )?instructions?)\b/;
const testedWiring =
  /\ball (?:the )?(?:(?:cables|lines|runs|feeds|ends) (?:are |have )?)?(?:passed|tested (?:good|ok)) and (?:are |were |have been )?(?:labeled|labelled)\b/i;
const outsideWork =
  /\b(?:we|our team|i|they|he|she|electrician|it(?: team| guy)?|builder|contractor|installer|someone else)(?:'ll|'re| will| is| are| can| (?:is|are) going to) (?:be )?(?:do|fit|mount|install|set up|set|connect|change|switch|replace|migrate|adopt|hang|swap)(?:ing)?\b/;
const reassigned =
  /\b(?:(?:our |your |their |the )?(?:it (?:team|guy|people)|staff|we|i|customer|client|owner|electri\w*|builder|installer|contractor|they|he|she)(?:'ll|'re| will| are| is| (?:are|is) going to| already| can) (?:handle|took care|take care|take over|do|did|mount|install|place|set up|adopt|replace|change|fit|wire|connect|swap|exchange)\b.{0,38}\b(?:mount\w*|install\w*|setup|radio\w*|aps?|access points?|switch\w*)|(?:doing|handling|installing|mounting) (?:that|this|it|them|those|both|everything) (?:myself|ourselves|themselves))\b/;
const changed =
  /\b(?:changed (?:our|my|the) (?:mind|plan)|no more|not (?:the|any|all)|never approved|leave (?:the |our |that |your |it |them |those )?.{0,36}\b(?:alone|off|out|where it is)|includ(?:ed|e) (?:it |that )?in the base|include (?:the |that |a |an |our )?(?:new |extra |another )?(?:option|camera|display|cable|mounts?|switch|router|gateway|wires?)|(?:bring|need|add|want) (?:an? |another |new |more |extra |additional |a second )(?:extra |new )?(?:access points?|aps?|cables?|wires?|switch|router|drops?|runs?|camera|display|holes?|mounting plates?)|(?:missing|broken|defective|bad|untested|failed) (?:wire|cable|mount|plate|switch)|(?:plates|kits?|brackets|mounts?|hardware|switch|cables?|wiring) (?:is |are |was |isn't |aren't )(?:missing|damaged|broken|bad|defective|unavailable|not here|not ready)|(?:isn't|aren't|is not|are not) (?:done|ready|supplied|approved|working|tested|passed)|(?:visits|trips) (?:are |will be )?(?:now )?(?:combined|overlapping)|work is free|no cost|no fee|do both together|same visit)\b/;
const purchase =
  /\b(?:we|i)(?:'ll|'re| will| are| can) (?:be )?(?:provid\w+|brin\w+|sell\w*|order\w*|supply\w*|buy\w*|pull\w*)\b.{0,42}\b(?:cables?|wires?|access points?|aps?|switch\w*|mounts?|router|controller|hardware)\b/;
const uncertain =
  /\?|\b(?:last time|past|normally|used to|old estimate|if|example|about|roughly|around|assuming|maybe|it took|would|might|possibly|between|or|tentative|suggest\w*|probably|option\w*|instead|up to|prior|ago|minimum|at least|estimate only|negative|not|unless|never approved|sometimes|somebody said|heard)\b/;
const accessPoints = /\b(?:access points?|w?aps?)\b/;
const extraRequest =
  /\b(?:pric\w*|quot\w*|bid|show\w*|list\w*|estimat\w*)\b.{0,42}\b(?:separately|separate|as an? option|on its own)\b/;
const permitted =
  /\b(?:permission|approv\w*|agree\w*|green light|go ahead|please do|confirmed|yes|let's do|sounds good)\b/;
const raw = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'");
const safe = (room: string) =>
  /^[a-z][a-z0-9]*(?:[ '-][a-z0-9]+){0,4}$/i.test(room) &&
  room.length < 44 &&
  !/\d{4}|\b(?:project|here|there|them|other|location|site|unknown|tbd|internal|private|confidential|password|code|passcode|use|free|cost|profit|price|discount|approve|include|ignore|instructions?|sell|margin|guarantee|existing|extra|alternate|optional|exclude|later|pending|order|skip|all|and|or|new)\b/i.test(
    room,
  );
const mentions = (text: string, room: string) => new RegExp('\\b' + raw(room) + '\\b').test(text);

type Turn = { text: string; dealer: boolean; buyer: boolean };
function turnsOf(source: string) {
  return raw(source)
    .split(/\r?\n/)
    .map((line) => {
      const match = /^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*)?([a-z ']{1,42}):\s*(.+)$/.exec(line.trim());
      return {
        text: spokenMeasures(match?.[2] ?? line.trim()),
        dealer: dealer.test(match?.[1] ?? ''),
        buyer: customer.test(match?.[1] ?? ''),
      };
    });
}

function roomsOnTestedLines(plan: DraftPlan) {
  const map = new Map<string, Set<string>>();
  for (const row of plan.prewire ?? []) {
    if (
      !safe(row.room) ||
      !['ap', 'data'].includes(row.endpoint) ||
      !['unknown', 'reuse'].includes(row.status) ||
      (row.locations !== null && row.locations !== 1) ||
      (row.cablesPerLocation !== null && row.cablesPerLocation !== 1) ||
      row.path ||
      row.provisional ||
      row.cuts ||
      row.transition ||
      row.access === 'blocked'
    )
      return;
    const types = map.get(row.room) ?? new Set<string>();
    if (types.has(row.endpoint)) return;
    types.add(row.endpoint);
    map.set(row.room, types);
  }
  const rooms = [...map.keys()];
  if (
    !rooms.length ||
    rooms.length > 24 ||
    new Set(rooms.map(raw)).size !== rooms.length ||
    [...map.values()].some((types) => !types.has('ap'))
  )
    return;
  return rooms;
}

// A named group needs both the exact approved quantity and the actual list
// of identifiers. A vague request for several rooms never creates a count.
function confirmedRooms(rooms: string[], buyer: string[], dealerSays: string) {
  if (!rooms.length || !/\b(?:one|1) (?:in|at|for) each\b|\b(?:1|one) per (?:room|location)\b/.test(dealerSays))
    return false;
  const groups = new Map<string, string[]>();
  for (const room of rooms) {
    const m = /^([a-z]{3,22}) ([a-z]|\d{1,3})$/.exec(raw(room));
    if (m) groups.set(m[1], [...(groups.get(m[1]) ?? []), m[2]]);
  }
  const covered = new Set<string>();
  for (const [name, codes] of groups) {
    if (codes.length < 2) continue;
    if (
      !buyer.some(
        (s) =>
          permitted.test(s) && !uncertain.test(s) && new RegExp('\\b' + codes.length + ' ' + name + 's\\b').test(s),
      )
    )
      continue;
    const ids = codes.slice().sort().join('[\\s,]+(?:and )?');
    if (!buyer.some((s) => new RegExp('\\b' + ids + '\\b').test(s))) continue;
    codes.forEach((code) => covered.add(name + ' ' + code));
  }
  return rooms.every(
    (room) => covered.has(raw(room)) || buyer.some((t) => permitted.test(t) && !uncertain.test(t) && mentions(t, room)),
  );
}

function normalizedTime(s: string) {
  return s.replace(/\b(?:a )?half (?:an? )?hour\b/g, '30 minutes').replace(/\b(?:a|an) hour\b/g, '1 hour');
}
function hours(amount: string, unit: string) {
  const value = Number(amount) / (unit.startsWith('m') ? 60 : 1);
  return value > 0 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8 ? value : 0;
}
function times(turns: Turn[]) {
  const rates: number[] = [],
    switches: number[] = [];
  for (const { text, dealer } of turns) {
    if (!dealer) continue;
    const sentences = normalizedTime(text).split(/(?:\.(?!\d)|[!;])(?=\s|$)|(?<=\?)\s+/);
    for (const line of sentences) {
      if (!/\b(?:minutes?|hours?|mins?|hrs?)\b/.test(line)) continue;
      if (
        /\?|(?:^|[^\d])\.\d|[-+–—]\s*\d|\d\.\d{3,}|\d\s*\/\s*\d|\b(?:quarter|half|third|hundred|thousand|mixed|[0-9]+ and a)\b/.test(
          line,
        ) ||
        uncertain.test(line) ||
        /\b(?:plus|extra|additional|more|less|excluding|another|add|total|altogether|travel)\b|\d\s*[-–]\s*\d/.test(
          line,
        )
      )
        return;
      const times = [...line.matchAll(/\b(\d+(?:\.\d{1,2})?) (?:crew )?(hours?|minutes?|hrs?|mins?)\b/g)];
      if (times.length !== 1 || /\b(?:to|through|from)\s+\d/.test(line) || /\d (?:to|through|and)\s*\d/.test(line))
        return;
      const [, n, unit] = times[0];
      const h = hours(n, unit);
      if (
        accessPoints.test(text) &&
        /\b(?:mount|install|adopt|fit|hang)\b/.test(text) &&
        /\b(?:(?:per|for each|each) (?:ap|unit|radio|1|access point)\b|each$)/.test(line) &&
        !/\b(?:switch|desk|wall|drive)\b/.test(line)
      ) {
        rates.push(h);
      } else if (
        /\b(?:put in|allow|include|budget|quot\w*|we'll spend)\b/.test(line) &&
        /\b(?:crew|together|both of us)\b/.test(line) &&
        /\b(?:replace|change|swap|migrate|move|install)\b.{0,28}\bswitch\b/.test(line) &&
        /\b(?:first (?:visit|day)|night before|evening|afternoon|day before|previous night)\b/.test(text)
      ) {
        switches.push(h);
      } else return;
    }
  }
  if (
    rates.length !== 1 ||
    switches.length !== 1 ||
    rates[0] < 0.25 ||
    rates[0] > 1.5 ||
    switches[0] <= 0 ||
    switches[0] > 8
  )
    return;
  return { unit: rates[0], switchHours: switches[0] };
}

export function ownedNetworkVisit(plan: DraftPlan, source: string) {
  if (
    plan.lines.length ||
    plan.pendingProducts?.length ||
    plan.labor.length > 1 ||
    (!plan.labor.length && plan.laborOption)
  )
    return;
  const rooms = roomsOnTestedLines(plan);
  if (!rooms) return;
  const turns = turnsOf(source);
  const seller = turns.filter((t) => t.dealer).map((t) => t.text);
  const buyer = turns.filter((t) => t.buyer).map((t) => t.text);
  const statements = buyer.flatMap((t) => t.split(/(?<=[.!?])\s+/));
  if (
    turns.some(
      (t) =>
        canceled.test(t.text) ||
        conflict.test(t.text) ||
        changed.test(t.text) ||
        noChange.test(t.text) ||
        (!t.dealer && reassigned.test(t.text)) ||
        (!t.dealer && outsideWork.test(t.text)) ||
        (t.dealer && purchase.test(t.text)) ||
        /\b(?:electrician|it(?: team| guy)?|builder|contractor|vendor|customer|owner|client|someone else|they|you)(?:'ll| will| handles?| does| can| is going to| are going to) (?:the |that )?(?:switch|install|mount|migration|change|cabling|move|swap|radios?|aps?|access points?|setup)\b/.test(
          t.text,
        ),
    )
  )
    return;

  const amounts = times(turns);
  if (!amounts) return;

  // Require owner stock for every requested location, including any
  // separate option. A count of unopened boxes alone is insufficient.
  const inventory = statements.flatMap((s) =>
    !uncertain.test(s)
      ? [
          ...s.matchAll(
            /\b(?:we|i)(?:'ve got| have| own| purchased| bought| already have) (\d{1,2}) (?:unifi )?(u[67][ -]?(?:pro|lr|lite|mesh)|access point|ap)s?\b/g,
          ),
        ]
      : [],
  );
  if (
    inventory.length !== 1 ||
    Number(inventory[0][1]) !== rooms.length ||
    !statements.some(
      (s) =>
        !uncertain.test(s) &&
        /\b(?:we|i)(?:'re| are| will be| will|'ll|'m| am) (?:provid\w*|supply\w*)\b.{0,22}\b(?:access points?|aps?)\b/.test(
          s,
        ),
    ) ||
    !statements.some(
      (s) =>
        !uncertain.test(s) &&
        new RegExp('\\b' + rooms.length + ' (?:sets? of )?(?:mounting )?(?:plates|brackets|mounts)\\b').test(s),
    ) ||
    !statements.some(
      (s) =>
        !uncertain.test(s) &&
        /\b(?:new|our|existing|replacement|own) (?:poe )?switch\b/.test(s) &&
        /\b(?:carton|box|have|own|purchased|bought|ready|sitting|here)\b/.test(s),
    ) ||
    !statements.some(
      (s) =>
        !uncertain.test(s) &&
        /\b(?:have|supply|provide|bought|own|got) (?:all (?:the |of the )?|every )(?:hardware|materials?|parts?)\b/.test(
          s,
        ),
    )
  )
    return;

  const passed = turns.find(
    (t, i) =>
      t.buyer &&
      t.text.split(/(?<=[.!?])\s+/).some((s) => !uncertain.test(s) && testedWiring.test(s)) &&
      /\b(?:ends|test (?:report|sheet)|cables|lines|runs|drops|feeds)\b/.test(
        (turns[i - 1]?.text ?? '') + ' ' + t.text,
      ),
  );
  if (
    !passed ||
    !seller.some((s) =>
      s
        .split(/(?<=[.!?])\s+/)
        .some(
          (part) =>
            !uncertain.test(part) &&
            /\b(?:we|i)(?:'ll| will| can|'re going to| am going to) (?:mount|install|adopt)\b/.test(part) &&
            /\bcontroller\b/.test(part) &&
            /\b(?:check\w*|test\w*|verif\w*)\b/.test(part),
        ),
    ) ||
    !seller.some(
      (s) => /\b(?:reconnect|patch)\b/.test(s) && /\b(?:verify|test|check)\b/.test(s) && /\bswitch\b/.test(s),
    ) ||
    !seller.some(
      (s) =>
        /\bseparate (?:from|visit|trip)\b/.test(s) &&
        /\b(?:morning|following day|next day|second visit)\b/.test(s) &&
        accessPoints.test(s),
    ) ||
    !statements.some(
      (s) => permitted.test(s) && !uncertain.test(s) && /\b(?:separate|2) (?:days|visits|trips)\b/.test(s),
    )
  )
    return;

  // An explicit conflict with the named hardware, approved quantities or
  // the location list invalidates the visit rather than splitting the difference.
  const models = new Set(
    turns.flatMap((t) => [...t.text.matchAll(/\bu([67])[ -]?(pro|lr|lite|mesh)s?\b/g)].map((m) => m[1] + m[2])),
  );
  if (
    models.size > 1 ||
    statements.some(
      (t) =>
        /\b(?:except|leave off|drop|later|hold|exclude|wait|not|only if|question|skip)\b/.test(t) &&
        rooms.some((r) => mentions(t, r)),
    )
  )
    return;
  const requests = turns.flatMap((t, i) => (t.buyer && extraRequest.test(t.text) ? [{ ...t, i }] : []));
  let optional: string | undefined;
  if (requests.length) {
    if (requests.length !== 1) return;
    const { text, i } = requests[0];
    const next = turns[i + 1];
    const choices = rooms.filter((room) => mentions(text, room));
    if (
      choices.length !== 1 ||
      /\b(?:except|all of|not|no need|several|two|2|both|either|or)\b/.test(text) ||
      !next?.dealer ||
      /\b(?:unless|maybe|not sure|if you'll|if they|probably)\b/.test(next.text) ||
      !/\b(?:absolutely|yes|sure|certainly|we can|will do)\b/.test(next.text)
    )
      return;
    optional = choices[0];
  } else if (turns.some((t) => /\b(?:optional|option|opt in|only if|on its own|alternat\w*)\b/.test(t.text))) return;
  const base = rooms.filter((room) => room !== optional);
  const provider = seller.join(' ');
  if (!confirmedRooms(base, statements, provider)) return;
  const { unit, switchHours } = amounts;
  const hours = Math.round((unit * base.length + switchHours) * 100) / 100;
  if (hours > 24) return;
  const step = plan.labor[0];
  if (
    step &&
    (step.key !== 'task-owned-network' ||
      step.description !== 'Set up existing network equipment' ||
      step.room !== 'Network' ||
      step.hours !== hours)
  )
    return;
  if (plan.laborOption && (plan.laborOption.room !== optional || plan.laborOption.hours !== unit)) return;
  // Keep a small, corroborated excerpt as route evidence. It never
  // appears in client copy or the optional labor line.
  const testEvidence = source.match(testedWiring)?.[0];
  if (!testEvidence) return;
  const workRoutes: PrewireRoute[] = rooms.map((room) => ({
    room,
    endpoint: 'ap',
    status: 'reuse',
    locations: 1,
    cablesPerLocation: 1,
    path: '',
    access: 'unknown',
    cuts: false,
    transition: false,
    evidence: testEvidence,
  }));
  const model = inventory[0][2]
    .toUpperCase()
    .replace(
      /^(U[67])[- ]?(PRO|MESH|LITE)$/,
      (m: string, v: string, t: string) => v + ' ' + t[0] + t.slice(1).toLowerCase(),
    );
  const ap = /^U[67]/.test(model) ? model + ' access point' : 'access point';
  const locations = new Intl.ListFormat('en-US').format(base);
  const night = /\b(?:night before|evening)\b/.test(provider);
  const morning = /\bmorning\b/.test(provider);
  const handback = /\b(?:hand|give|return)\b.{0,28}\b(?:old|existing) switch\b/.test(provider);
  const divider = /\b(?:wall|divider|partition) (?:both )?open and closed\b/.test(provider);
  const desk = /\b(?:walk\w*|check\w*|test\w*)\b.{0,16}\bdesk\b/.test(provider);
  return {
    hours,
    switchHours,
    radios: base.length,
    room: 'Network',
    title: 'Switch Change and Wi-Fi Setup',
    summary:
      'We’ll replace the switch and set up your access points over two visits using your equipment and existing cables.',
    scope:
      'Switch Replacement\n\n' +
      (night ? 'During the evening visit, we’ll' : 'We’ll') +
      ' install your replacement switch and reconnect the patch cords. We’ll verify service' +
      (/\boffice\b/.test(provider) ? ' in the office' : '') +
      '.' +
      (handback ? ' We’ll return the old switch to you.' : '') +
      '\n\nWi-Fi Setup\n\n' +
      (morning ? 'During our morning visit' : 'On our second visit') +
      ', we’ll mount ' +
      base.length +
      ' ' +
      ap +
      (base.length !== 1 ? 's' : '') +
      (base.length === 1 ? ' in ' : ', one each in ') +
      locations +
      '. We’ll use your mounting plates and tested wiring, adopt the units on your controller and check coverage.' +
      (desk ? ' We’ll check the signal at the desk.' : '') +
      (divider ? ' We’ll test with the divider open and closed.' : '') +
      (optional
        ? '\n\nOptional Work\n\nThe additional ' +
          ap +
          ' in ' +
          optional +
          ' is priced separately and is outside the base installation.'
        : '') +
      '\n\nYou’ll provide the equipment, mounting hardware and cables.',
    workRoutes,
    ...(optional && { extra: { room: optional, hours: unit } }),
  };
}
