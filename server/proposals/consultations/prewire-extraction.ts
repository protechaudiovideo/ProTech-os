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
const cable = /(?:cat\s*[- ]?[5-8][ea]?|ethernet|data|network|speaker|coax|hdmi|low.voltage|structured)/.source;
const cables = '(?:' + cable + '\\s+)*(?:drops?|runs?|wires?|cables?|' + cable + ')';
const endpoints =
  /(?:locations?|outlets?|doors?|rooms?|tvs?|displays?|televisions?|access points?|aps?|waps?|cameras?|touch\s?screens?|speakers?|jacks?|ports?|endpoints?)/
    .source;

// A count must describe a device or cable, never a floor number, product model or length.
function supported(n: number, quote: string, kind: 'locations' | 'single' | 'each') {
  const token = n === 1 ? '(?:1|one|a|an|single)' : n < numbers.length ? '(' + numbers[n] + '|' + n + ')' : String(n);
  const prefix = '\\b' + token + '\\s+(?:(?:new|ceiling|wired|in[ -]wall|separate|dedicated|poe|additional)\\s+)*';
  const hasEndpointCount =
    /\b(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:new |wired |in[ -]wall |ceiling )?(?:tvs?|televisions?|cameras?|displays?|access points?|aps?|waps?|locations?|touch\s?screens?|speakers?)\b/i.test(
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
  /\b(?:electrician|builder|customer|client|owner|homeowner|contractor)\s+(?:will |is |has |to )?(?:pull|wir|install|run|provid|handl|pre[ -]?wir)\w*/i;
const wiring =
  /\b(?:drops?|runs?|cables?|cabling|wires?|wiring|pre[ -]?wir\w*|cat\s*[- ]?[5-8][ea]?|ethernet|coax|hdmi)\b/i;
const newWork =
  /\b(?:pull(?:ing)?|run(?:ning)?|fish(?:ing)?|rout(?:e|ing)|pre[ -]?wir\w*|install|add)\b|\bnew (?:\w+ ){0,3}(?:drops?|cables?|wires?|wiring|runs?)\b/i;
const uncertainWork =
  /\?|\b(?:may|would|should|can we|can you|not going to|not to|if needed|probably|possibly|eventually|instead of|potentially|not now|in the future|unsure|might|already|there (?:is|was|are|were))\b/i;
const shared = /\b(?:together|bundled?|share[ds]?|sharing|same (?:route|path|pull|chase|conduit|riser))\b/i;
const question = 'Confirm wiring routes, new cable counts and access conditions against the consultation.';

const quantity = '(\\d{1,3}|' + numbers.slice(1).join('|') + '|a|an|single)';
const cableCount = new RegExp('\\b' + quantity + '\\s+(?:new |dedicated )*(' + cables + ')\\b', 'gi');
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
  const seen = new Set<string>();
  let unsupported = false;
  for (const input of routes) {
    const r = { ...input };
    const q = r.evidence;
    const source = transcript.find((s) => {
      const i = s.indexOf(q);
      return i >= 0 && !/[a-z0-9]/i.test(s[i - 1] || '') && !/[a-z0-9]/i.test(s[i + q.length] || '');
    });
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
      if (!wiring.test(q) || !newWork.test(q) || uncertainWork.test(clause)) r.status = 'unknown';
      if (
        transcript
          .slice(transcript.indexOf(source) + 1)
          .some((s) =>
            /^(?:actually[, ]+|instead[, ]+)?(?:no (?:more |new )?|(?:cancel|skip|omit) (?:all |the )?)(?:wiring|cabling|drops|cables|pulls|runs)(?: at all| after all)?[.!]?$/i.test(
              s.trim(),
            ),
          )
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

// A missing model route must not trigger the legacy device-count fallback.
// Recover a single direct, countable instruction or hold the uncovered scope.
// Multiple mentions might repeat the same work or supersede an earlier request.
export function completeRoutes(routes: PrewireRoute[], transcript: string[], questions: Set<string>) {
  const uncovered = transcript.filter(
    (s) =>
      !/^pre[ -]?wir\w* only\b/i.test(s) &&
      /\b(?:drops?|runs|cables?|cabling|wires?|wiring|pre[ -]?wir\w*|cat\s*[- ]?[5-8][ea]?|ethernet|coax|hdmi)\b/i.test(
        s,
      ) &&
      newWork.test(s) &&
      !excluded.test(s) &&
      !byOthers.test(s) &&
      !uncertainWork.test(s) &&
      /\b(?:pull(?:ing)?|run(?:ning)?|fish(?:ing)?|pre[ -]?wir\w*|new (?:network |data )?(?:drops?|cables?|wiring))\b/i.test(
        s,
      ) &&
      !routes.some((r) => r.evidence && s.includes(r.evidence)),
  );
  if (!uncovered.length || routes.some((r) => r.status === 'unknown')) return routes;
  if (!routes.length && uncovered.length === 1) {
    const text = uncovered[0];
    if (
      /^(?:please |we will |we['’]ll |protech will )?(?:pull|run|fish)\s/i.test(text) &&
      !/[?;]|\b(?:but|and|if|unless|except|not|instead|different|separate)\b/i.test(text) &&
      !transcript.some((s) => wiring.test(s) && (excluded.test(s) || byOthers.test(s)))
    ) {
      const r = unresolvedRoute();
      fillCounts(r, text);
      if (r.locations && r.cablesPerLocation) {
        r.status = 'new';
        r.evidence = text;
        r.access =
          (['blocked', 'open', 'finished', 'attic', 'basement'] as const).find((a) => access[a].test(text)) ??
          'unknown';
        r.transition = /\b(?:wall.*ceiling|ceiling.*wall|between floors|upstairs|downstairs|riser)\b/i.test(text);
        r.cuts = /\b(?:access cuts|cut (?:the )?drywall)\b/i.test(text);
        questions.add(question);
        return [r];
      }
    }
  }
  questions.add(question);
  return [...routes, unresolvedRoute()];
}
