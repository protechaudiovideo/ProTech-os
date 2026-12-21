import { z } from 'zod';
import type { PrewireRoute } from '@shared/schema/consultations';

// Every key is required by the Responses API, including unknown counts.
const count = z.number().int().min(1).max(999).nullable();
export const prewireRoutes = z
  .array(
    z.strictObject({
      room: z.string().trim().min(1).max(100),
      endpoint: z.enum(['ap', 'camera', 'display', 'touchscreen', 'speaker', 'data', 'other']),
      status: z.enum(['new', 'reuse', 'others', 'unknown']),
      locations: count,
      cablesPerLocation: count,
      path: z.string().trim().max(80),
      access: z.enum(['open', 'attic', 'basement', 'finished', 'blocked', 'unknown']),
      transition: z.boolean(),
      cuts: z.boolean(),
      evidence: z.string().trim().min(1).max(400),
    }),
  )
  .max(60);

const numbers = [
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
const cable =
  /(?:cat(?:egory)?\s*[- ]?(?:[5-8][ea]?|six)|ethernet|data|network|speaker|coax|hdmi|low.voltage|structured)/.source;
const cables =
  '(?:' +
  cable +
  '\\s+){0,2}(?:drops?|runs?|wires?|cables?|lines?|cat(?:egory)?\\s*[- ]?(?:[5-8][ea]?|six)|ethernet|coax|hdmi)';
const endpoints =
  /(?:locations?|outlets?|doors?|rooms?|tvs?|displays?|televisions?|access points?|aps?|waps?|cameras?|touch\s?screens?|speakers?|shades?|curtains?|blinds?|drapes?|jacks?|ports?|endpoints?)/
    .source;

// A count must describe a device or cable, never a floor number, product model or length.
function supported(n: number, quote: string, kind: 'locations' | 'single' | 'each') {
  quote = quote.replace(/\bcat(?:egory)?\s*[- ]?six\b/gi, 'Cat6');
  const token = n === 1 ? '(?:1|one|a|an|single)' : n < numbers.length ? '(' + numbers[n] + '|' + n + ')' : String(n);
  const prefix = '\\b' + token + '\\s+(?:(?:new|ceiling|wired|in[ -]wall|separate|dedicated|poe|additional)\\s+)*';
  const hasEndpointCount =
    /\b(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:new |wired |in[ -]wall |ceiling )?(?:tvs?|televisions?|cameras?|displays?|access points?|aps?|waps?|locations?|touch\s?screens?|speakers?|shades?|curtains?|blinds?|drapes?)\b/i.test(
      quote,
    );
  const units = kind === 'locations' ? (hasEndpointCount ? endpoints : '(' + endpoints + '|' + cables + ')') : cables;
  const quantity = prefix + units + '\\b';
  if (kind !== 'each') return new RegExp(quantity, 'i').test(quote);
  return (
    new RegExp(quantity + '\\s+(?:each|per|(?:to|for|at)\\s+(?:each|every))\\b', 'i').test(quote) ||
    new RegExp('\\beach\\b[^,.]{1,40}' + quantity, 'i').test(quote)
  );
}

const access: Record<PrewireRoute['access'], RegExp> = {
  open: /\b(?:open (?:studs|walls|framing)|new (?:build|construction)|before drywall|pre[ -]?drywall)\b/i,
  attic: /\battic\b/i,
  basement: /\b(?:basement|crawl ?space)\b/i,
  finished: /\b(?:finished|retrofit|existing (?:house|home)|plaster|drywall)\b/i,
  blocked:
    /\b(?:without|no|no usable|inaccessible|blocked|closed|finished) (?:an? |open )?(?:attic|basement|access|route|path|crawl ?space)|\b(?:blocked|inaccessible)\b/i,
  unknown: /.*/,
};
const excluded =
  /\b(?:do not|don't|won't|don’t|won’t|skip|omit|maybe|might|could|optional|option|alternative|future|defer|later|if we|not sure|by the (?:electrician|builder|owner|client|contractor)|existing (?:cables?|wiring|drops?)|no need to|not needed|no (?:new |more |additional )*(?:wiring|cabling|wires?|cables?|drops?|pulls?|runs?)|already (?:wired|prewired)|by others|reus(?:e|ing))\b/i;
const byOthers =
  /\b(?:electrician|builder|customer|client|owner|homeowner|contractor)\s+(?:will |is |has |to |can |should |is going to |will be )?(?:pull|wir|install|run|provid|handl|pre[ -]?wir)\w*/i;
const wiring =
  /\b(?:drops?|runs|home run|cables?|cabling|wires?|wiring|pre[ -]?wir\w*|cat(?:egory)?\s*[- ]?(?:[5-8][ea]?|six)|ethernet|coax|hdmi)\b/i;
const newWork =
  /\b(?:pull(?:ing)?|run(?:ning)?|fish(?:ing)?|rout(?:e|ing)|pre[ -]?wir\w*|install|add)\b|\bnew (?:\w+ ){0,3}(?:drops?|cables?|wires?|wiring|runs?)\b/i;
const uncertainWork =
  /\?|\b(?:may|would|should|can we|can you|not going to|not to|if needed|probably|possibly|eventually|instead of|potentially|not now|in the future|unsure|might|already|there (?:is|was|are|were))\b/i;
const shared = /\b(?:together|bundled?|share[ds]?|sharing|same (?:route|path|pull|chase|conduit|riser))\b/i;
const question = 'Confirm wiring routes, new cable counts and access conditions against the consultation.';

const quantity = '(\\d{1,3}|' + numbers.slice(1).join('|') + '|a|an|single)';
const cableCount = new RegExp(
  '(?<!cat )(?<!category )\\b' + quantity + '\\s+(?:new |extra |dedicated )*(' + cables + ')\\b',
  'gi',
);
const destination = new RegExp(
  '\\b(?:to|for|at) (?:the|one|a|an) (?:new |ceiling |in.wall )?(' + endpoints + ')\\b',
  'i',
);
const eachCount = new RegExp(
  '\\b(?:each|every) (?:of )?(?:the )?' + quantity + ' (?:new |ceiling |in.wall )?' + endpoints + '\\b',
  'i',
);
const countValue = (value: string) => Number(value) || Math.max(1, numbers.indexOf(value.toLowerCase()));

// Recover only omitted fields, never silently correct a contradictory supplied
// quantity. Bare cable totals do not establish how many paths are shared.
function fillCounts(route: PrewireRoute, text: string) {
  const matches = [...text.matchAll(cableCount)];
  if (
    matches.length !== 1 ||
    /\b(?:or|between|about|maybe|roughly|extra|additional|each way)\b|\d\s*[-–]\s*\d/i.test(text)
  )
    return;
  const [, raw, unit] = matches[0];
  if (/^0/.test(raw) || /\b(?:boxes|spools?|reels?|feet|ft|patch|cords?|connectors?|jacks?|ports?)\b/i.test(text))
    return;
  const total = countValue(raw);
  const each = eachCount.exec(text);
  const dest = destination.exec(text)?.[1];
  if (each && supported(total, text, 'each')) {
    route.locations ??= countValue(each[1]);
    route.cablesPerLocation ??= total;
  } else if (dest && !/s$/i.test(dest) && !/\b(?:each|every|and|per)\b/i.test(text)) {
    route.locations ??= 1;
    route.cablesPerLocation ??= total;
  } else if (/\b(?:drops?|runs?)$/i.test(unit) && !/\b(?:each|every|per|together|same|bundled?)\b/i.test(text)) {
    route.locations ??= total;
    if (route.locations === total) route.cablesPerLocation ??= 1;
  }
}

export function verifyPrewire(
  routes: PrewireRoute[],
  transcript: string[],
  restricted: RegExp,
  questions: Set<string>,
): PrewireRoute[] {
  const result: PrewireRoute[] = [];
  const cancelled = cancellations(transcript);
  const seen = new Set<string>();
  let unsupported = false;
  for (const input of routes) {
    const r = { ...input };
    const q = r.evidence;
    const sourceIndex = transcript.findIndex((s) => {
      const i = s.indexOf(q);
      return i >= 0 && !/[a-z0-9]/i.test(s[i - 1] || '') && !/[a-z0-9]/i.test(s[i + q.length] || '');
    });
    const source = transcript[sourceIndex];
    if (!source || q.length < 4 || [q, r.room, r.path].some((s) => restricted.test(s))) {
      questions.add(question);
      unsupported = true;
      continue;
    }
    // A favorable snippet cannot override a negation elsewhere in its own clause.
    const clause = source.split(/[,;]|\b(?:but|and then|and)\b/i).find((s) => s.includes(q)) ?? source;
    let countsFrom = q;
    if (r.status === 'new') {
      if (byOthers.test(clause) || excluded.test(clause)) {
        // A mixed sentence may explicitly reuse some wiring and request new pulls elsewhere.
        const split = q.split(/[,;]|\b(?:but|and then|and)\b/i);
        const fresh = split.filter(
          (part) => wiring.test(part) && newWork.test(part) && !excluded.test(part) && !byOthers.test(part),
        );
        if (
          split.length > 1 &&
          fresh.length === 1 &&
          (split.some((part) => /\breus(?:e|ing)\b/i.test(part)) ||
            (split.some((part) => byOthers.test(part)) && /\b(?:we|protech)\b/i.test(fresh[0])))
        ) {
          countsFrom = fresh[0];
        } else r.status = 'unknown';
      }
      if (
        !wiring.test(q) ||
        !newWork.test(q) ||
        uncertainWork.test(clause) ||
        unsafeContext(source) ||
        conditionalLead(transcript, sourceIndex) ||
        cancelled(sourceIndex) ||
        nonPull.test(countsFrom) ||
        /\b(?:a|the|that|new) (?:cable|cat ?six) box\b/i.test(source)
      )
        r.status = 'unknown';
    }
    if (r.status === 'reuse' && !/\b(?:reuse|reusing|existing|present|already|prewired|keep)\b/i.test(q))
      r.status = 'unknown';
    if (r.status === 'others' && !byOthers.test(q) && !/\bby others\b/i.test(q)) r.status = 'unknown';
    const singular = destination.exec(countsFrom)?.[1];
    if (
      r.locations &&
      !(r.locations === 1 && singular && !/s$/i.test(singular)) &&
      !supported(r.locations, countsFrom, 'locations')
    )
      r.locations = null;
    if (r.cablesPerLocation && !supported(r.cablesPerLocation, countsFrom, r.locations === 1 ? 'single' : 'each'))
      r.cablesPerLocation = null;
    if (r.status === 'new') {
      const recovered: PrewireRoute = { ...r, locations: null, cablesPerLocation: null };
      fillCounts(recovered, countsFrom);
      if (
        !recovered.locations &&
        !recovered.cablesPerLocation &&
        r.locations &&
        r.cablesPerLocation &&
        !/\b(?:each|every|per)\b/i.test(countsFrom)
      ) {
        // A single spoken quantity cannot justify both sides of N × M.
        r.cablesPerLocation = null;
      }
      if (recovered.locations && recovered.cablesPerLocation) {
        if (!input.locations || input.locations === recovered.locations) r.locations = recovered.locations;
        else r.locations = null;
        if (!input.cablesPerLocation || input.cablesPerLocation === recovered.cablesPerLocation)
          r.cablesPerLocation = recovered.cablesPerLocation;
        else r.cablesPerLocation = null;
      }
    }
    if (
      r.status === 'new' &&
      (r.cablesPerLocation ?? 0) > 1 &&
      /\b(?:separate pulls?|one (?:cable )?at a time|not together|different (?:paths?|routes?))\b/i.test(q)
    )
      r.status = 'unknown';
    if (
      r.path &&
      (!shared.test(q) || /\b(?:not|never|cannot|can't|can't pull|do not pull) (?:pull )?(?:them )?together\b/i.test(q))
    )
      r.path = '';
    if (!access[r.access].test(q) || (['attic', 'basement'].includes(r.access) && access.blocked.test(q)))
      r.access = 'unknown';
    if (
      r.transition &&
      !/\b(?:wall.*ceiling|ceiling.*wall|between floors|upstairs|downstairs|through the floor|floor to floor|riser)\b/i.test(
        q,
      )
    )
      r.transition = false;
    if (
      r.cuts &&
      (!/\b(?:cut\w*|access (?:holes?|openings?)|open (?:the )?drywall)\b/i.test(q) ||
        /\b(?:avoid|no|without) (?:any |drywall )?cuts?\w*/i.test(q))
    )
      r.cuts = false;
    if (
      r.status === 'unknown' ||
      r.locations !== input.locations ||
      r.cablesPerLocation !== input.cablesPerLocation ||
      r.path !== input.path ||
      r.access !== input.access ||
      r.transition !== input.transition ||
      r.cuts !== input.cuts
    )
      questions.add(question);
    const key = JSON.stringify([r.room.toLowerCase(), r.endpoint, r.status, r.path.toLowerCase()]);
    if (
      seen.has(key) ||
      (r.status === 'new' &&
        result.some((v) => v.status === 'new' && (v.evidence.includes(q) || q.includes(v.evidence))))
    ) {
      questions.add(question);
      unsupported ||= !result.some(
        (prev) =>
          prev.evidence === r.evidence &&
          prev.locations === r.locations &&
          prev.cablesPerLocation === r.cablesPerLocation,
      );
      continue;
    }
    seen.add(key);
    result.push(r);
  }
  return unsupported ? [...result, unresolvedRoute()] : result;
}

function unresolvedRoute(): PrewireRoute {
  return {
    room: '',
    endpoint: 'other',
    status: 'unknown',
    locations: null,
    cablesPerLocation: null,
    path: '',
    access: 'unknown',
    transition: false,
    cuts: false,
    evidence: '',
  };
}

// The model can miss a pull when the destination and count are spoken on
// different turns. Only accept a direct instruction or a commitment by us.
// These checks also protect against an affirmative fragment of a negative turn.
const commitment =
  /^(?:(?:yes|yeah|now|okay|well|so|and|then|please)[, ]+){0,4}(?:here in the [a-z ]{2,28}, )?(?:(?:we(?:['’]ll| will| need to| have to| just gotta|['’]re (?:going to|gonna)(?: have to)?)|protech (?:will|to)|let['’]s) (?:just )?)?(?:run|pull|fish|pre[ -]?wire|add)\b/i;
const uncertainty =
  /\b(?:if|unless|instead|perhaps|possibly|consider|would|could|might|thinking|maybe|either|alternative|optional|option|not|never|no longer|decide|later|or|roughly|about|around \d+|estimate|except|between|already|ran|pulled|previously)\b|\d\s*[-–]\s*\d|\?/i;
const nonPull =
  /\b(?:box(?:es)?|reels?|spools?|feet|ft|cords?|patch|jumpers?|connectors?|tester|management|ties|toner|wireless|electrical|power cable|extension|track|raceway|outlets? only|cable tv)\b/i;
function unsafeContext(s: string) {
  return (
    /\b(?:if|unless|not going to|no longer|never|skip|avoid|cancel|without|(?:did|does|do|can|could|should|will|would|may|might|must) not|(?:doesn|didn|don|can|couldn|wouldn|won|shouldn)['’]t)\b/i.test(
      s,
    ) ||
    (byOthers.test(s) && !/\b(?:we|protech) (?:will |can )?(?:pull|run|add|fish|pre[ -]?wire)\b/i.test(s))
  );
}
function cancellations(transcript: string[]) {
  const last = transcript.findLastIndex((s) =>
    /^(?:actually[, ]+|instead[, ]+)?(?:no (?:more |new )?|(?:cancel|skip|omit) (?:all |the )?)(?:wiring|cabling|drops|cables|pulls|runs)(?: at all| after all)?[.!]?$/i.test(
      s.trim(),
    ),
  );
  return (index: number) =>
    index < last ||
    transcript.slice(index + 1, index + 3).some((s) => {
      if (byOthers.test(s) && /\b(?:instead|those|that|these|cancel|take over)\b/i.test(s)) return true;
      return (
        /^(?:actually[, ]+|instead[, ]+)?(?:not sure|never mind|scratch that|no[, .!]|make (?:that|it) |change (?:it|that) |cancel |forget |skip )/i.test(
          s,
        ) ||
        /\b(?:already (?:wired|run|pulled|pre[ -]?wired)|is there a (?:wire|cable|speaker line)|might (?:just )?have to extend|edit that|(?:run|pulled|wired) already|no need to (?:wire|run|pull)|instead of (?:having to )?(?:run|pull)|reuse (?:the|that|those)|(?:we|you) (?:do not|don['’]t) need (?:the |that )?(?:cable|wire|drop|to run|to pull))\b/i.test(
          s,
        )
      );
    });
}
const endpointWork =
  /\b(?:pre[ -]?wire|run (?:new )?(?:cable|wire) to|pull (?:new )?(?:wire|cable) to) (?:for )?(?:the )?(?:(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) )?(?:new |ceiling |in[ -]wall )?(speakers?|access points?|aps?|waps?|cameras?|tvs?|televisions?|touchscreens?|shades?|curtains?|blinds?|drapes?)\b/i;
function endpoint(text: string): PrewireRoute['endpoint'] {
  if (/\b(?:access points?|w?aps?)\b/i.test(text)) return 'ap';
  if (/\bcameras?\b/i.test(text)) return 'camera';
  if (/\bspeakers?\b/i.test(text)) return 'speaker';
  if (/\btouchscreens?\b/i.test(text)) return 'touchscreen';
  if (/\b(?:tvs?|displays?|televisions?)\b/i.test(text)) return 'display';
  if (/\b(?:shades?|curtains?|blinds?|drapes?)\b/i.test(text)) return 'other';
  if (/\b(?:cat ?(?:6|six)|ethernet|network|data)\b/i.test(text)) return 'data';
  return 'other';
}
const directWire = new RegExp(
  '\\b(?:pull|run|fish|add) (?:the |our |that |some |those |new |extra |dedicated |' +
    quantity +
    ' ){0,4}' +
    cables +
    '\\b',
  'i',
);
function conditionalLead(transcript: string[], index: number) {
  const before = transcript[index - 1] ?? '';
  return (
    /\b(?:electrician|builder|contractor|owner|client|customer|homeowner)[,:]?$/i.test(before) ||
    (/(?:,|\b(?:would|could|might|maybe|if|not|can|to|will))$/i.test(before) &&
      /\b(?:electrician|contractor|builder|owner|client|if|maybe|might|would|could|don't|not|won't)\b/i.test(before))
  );
}
function confirmedRoute(text: string) {
  if (
    !commitment.test(text) ||
    uncertainty.test(text) ||
    nonPull.test(text) ||
    excluded.test(text) ||
    byOthers.test(text) ||
    uncertainWork.test(text) ||
    unsafeContext(text) ||
    !wiring.test(text) ||
    /\b(?:existing|current|original|old|temporary|reuse|separate pulls?|not together|different (?:paths?|routes?)|to test|speed test|troubleshoot)\b/i.test(
      text,
    )
  )
    return;
  const devices = endpointWork.exec(text);
  if (!devices && !directWire.test(text)) return;
  const r = unresolvedRoute();
  r.status = 'new';
  r.evidence = text;
  r.endpoint = endpoint(text);
  r.access =
    (['blocked', 'open', 'finished', 'attic', 'basement'] as const).find((a) => access[a].test(text)) ?? 'unknown';
  r.transition = /\b(?:wall.*ceiling|ceiling.*wall|between floors|upstairs|downstairs|riser)\b/i.test(text);
  r.cuts = /\b(?:access cuts|cut (?:the )?drywall)\b/i.test(text) && !/\b(?:without|avoid|no)\b/i.test(text);
  fillCounts(r, text);
  if (r.locations && r.cablesPerLocation) return r;
  // The smallest defensible allowance is one pull. A total of N cables
  // without path counts costs one shared pull plus N sets of terminations.
  // Actual routes and branch costs still need confirmation before quoting.
  const amounts = [...text.matchAll(cableCount)];
  if (
    amounts.length > 1 ||
    /\b(?:each|every|per|both|plus|more than)\b/i.test(text) ||
    amounts.some(([, n]) => /^0/.test(n))
  )
    return;
  const quantity = amounts[0]?.[1];
  if (!quantity && !devices && !/\b(?:new |extra |our |the |those |that )(?:wire|cable|cat ?(?:six|6))s?\b/i.test(text))
    return;
  if (devices?.[1] && /^0/.test(devices[1])) return;
  r.locations = devices?.[1] ? countValue(devices[1]) : 1;
  r.cablesPerLocation = quantity ? countValue(quantity) : 1;
  if (r.locations > 1 && r.cablesPerLocation > 1) return;
  r.provisional = true;
  return r;
}

// An adjacent short count fragment can complete a spoken command. Do not
// concatenate unrelated sentences or infer ownership from endpoint inventory.
function instructionAt(transcript: string[], index: number) {
  const first = transcript[index];
  const second = transcript[index + 1] ?? '';
  if (!second || /[?!]$/.test(first) || !commitment.test(first)) return first;
  if (
    (/\b(?:run|pull|fish|pre[ -]?wire)(?: for)?[,.]?$/i.test(first) &&
      /^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a|an)\b/i.test(second)) ||
    (/^(?:to|for|at) (?:each|every|the|a|one)\b/i.test(second) && wiring.test(first))
  ) {
    const joined = first.replace(/[,.]$/, '') + ' ' + second;
    if (joined.length <= 400) return joined;
  }
  return first;
}
export function completeRoutes(routes: PrewireRoute[], transcript: string[], questions: Set<string>) {
  const result = routes.slice();
  const cancelled = cancellations(transcript);
  // A second count for the same endpoint may be a correction. Hold
  // conflicting counts, deduplicate repeated instructions and avoid charging
  // a generic cable reference twice when a specific destination is known.
  const candidates = new Map<PrewireRoute['endpoint'], PrewireRoute | null>();
  const alreadyPriced = routes.some((r) => r.status === 'new' && r.locations && r.cablesPerLocation);
  let uncovered = false;
  for (let i = 0; i < transcript.length; i++) {
    const text = instructionAt(transcript, i);
    const matching = routes.filter((r) => r.evidence && (text.includes(r.evidence) || r.evidence.includes(text)));
    if (
      matching.some(
        (r) =>
          r.status === 'others' || r.status === 'reuse' || (r.status === 'new' && r.locations && r.cablesPerLocation),
      )
    )
      continue;
    if (!wiring.test(text) || excluded.test(text) || byOthers.test(text) || /^pre[ -]?wir\w* only\b/i.test(text))
      continue;
    if (conditionalLead(transcript, i) || (commitment.test(text) && cancelled(i))) {
      if (commitment.test(text)) uncovered = true;
      continue;
    }
    const candidate = confirmedRoute(text);
    if (candidate) {
      const previous = matching.find((r) => r.status === 'new' || r.status === 'unknown');
      if (previous) {
        if (
          (previous.locations && previous.locations !== candidate.locations) ||
          (previous.cablesPerLocation && previous.cablesPerLocation !== candidate.cablesPerLocation)
        )
          continue;
        candidate.room = previous.room;
      }
      if (alreadyPriced) {
        uncovered = true;
        continue;
      }
      const existing = candidates.get(candidate.endpoint);
      if (existing === undefined) candidates.set(candidate.endpoint, candidate);
      else if (existing && existing.evidence.toLowerCase() !== text.toLowerCase()) {
        uncovered = true;
        if (existing.locations !== candidate.locations || existing.cablesPerLocation !== candidate.cablesPerLocation)
          candidates.set(candidate.endpoint, null);
      }
      continue;
    }
    if (
      !matching.length &&
      !uncertainWork.test(text) &&
      !unsafeContext(text) &&
      !nonPull.test(text) &&
      /\b(?:(?:pull(?:ing)?|run(?:ning)?|fish(?:ing)?)\b.{0,40}\b(?:drops?|cables?|lines?|wires?|coax|ethernet|cat ?(?:[5-8]|six))|pre[ -]?wir(?:e|ing)|new (?:network |data )?(?:drops?|cables?|wiring))\b/i.test(
        text,
      ) &&
      !/\b(?:already|existing|previously|currently|we used to|was|were|had|has been|ran)\b/i.test(text)
    )
      uncovered = true;
  }
  const specific = [...candidates.keys()].some((key) => key !== 'data' && key !== 'other');
  for (const c of candidates.values()) {
    if (!c) continue;
    const dedicatedShade = c.endpoint === 'other' && /\b(?:shades?|curtains?|blinds?|drapes?)\b/i.test(c.evidence);
    if ((c.endpoint === 'other' && !dedicatedShade && candidates.size > 1) || (c.endpoint === 'data' && specific)) {
      uncovered = true;
      continue;
    }
    const idx = result.findIndex(
      (v) => (v.status === 'new' || v.status === 'unknown') && v.evidence && c.evidence.includes(v.evidence),
    );
    if (idx === -1) result.push(c);
    else result[idx] = c;
    questions.add(question);
  }
  if (!uncovered || result.some((r) => r.status === 'unknown')) return result;
  questions.add(question);
  return [...result, unresolvedRoute()];
}
