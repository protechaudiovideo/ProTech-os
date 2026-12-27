import { inPlace, networkHandoff } from './prewire-handoff';
import { changedWire } from './prewire-review';
import { verifiedLocation } from './room-evidence';
import { confirmedDeviceRooms, negativeList, testedReuse } from './prewire-confirmed';
import { z } from 'zod';
import type { PrewireRoute } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';
import { openingInstruction, openingMinutes, passedFeed, stockSource, testedFeeds, verifiedBundle } from './prewire-bundle';
import { pullSchedule, splitPair } from './prewire-schedule';
import { confirmedCrawlSpace } from './prewire-crawl-access';
import { agreedOutlets, customerPulls, siteConfirmations } from './prewire-site-confirmation';
import { agreedWallHdmi, reconcileCommitments, terminatedDrop, withdrawnCommitment } from './prewire-commitments';
import { installedSpeakerAnchor, inspectedSpeakerRuns } from './prewire-existing-speakers';
import { matchesRouteRoom, reconcileSubwooferRows, routeRoom } from './prewire-locations';

// Every key is required by the Responses API, including unknown counts.
const count = z.number().int().min(1).max(999).nullable();
const routeSchema = z.strictObject({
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
});
const cites = z.array(z.int().min(1)).max(12);
export const providerPrewireRoutes = z.array(routeSchema.extend({ cites })).max(60);
// Prior readings have a single excerpt. Sentence numbers are verification
// inputs only and never become quantities or part of the saved proposal.
export const prewireRoutes = z.array(routeSchema.extend({ cites: cites.optional() })).max(60);
type Reading = PrewireRoute & { cites?: number[] };
type WireRequirement = {
  role: string;
  room: string;
  state: string;
  quantity: number | null;
  cites: number[];
  anchor?: string;
};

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
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
];
const cable =
  /(?:cat(?:egory)?\s*[- ]?(?:[5-8][ea]?|six)|ethernet|data|network|speaker|coax|hdmi|low.voltage|structured)/.source;
const gauge = /(?:(?:12|14|16|18|20|22)[/-][24]|(?:twelve|fourteen|sixteen|eighteen|twenty(?: two)?) (?:two|four))/
  .source;
const cables =
  '(?:' +
  cable +
  '\\s+){0,2}(?:drops?|(?:home ?)?runs?|wires?|cables?|lines?|cat(?:egory)?\\s*[- ]?(?:[5-8][ea]?|six(?:es)?)|ethernet|coax|hdmi|' +
  gauge +
  ')';
const endpoints =
  /(?:locations?|outlets?|doors?|rooms?|tvs?|displays?|televisions?|access points?|aps?|waps?|cameras?|touch\s?screens?|speakers?|shades?|curtains?|blinds?|drapes?|jacks?|ports?|endpoints?|devices?|desks?|registers?|workstations?|consoles?|plates?|spots?|openings?)/
    .source;

// A count must describe a device or cable, never a floor number, product model or length.
function supported(n: number, quote: string, kind: 'locations' | 'single' | 'each') {
  quote = quote.replace(/\bcat(?:egory)?\s*[- ]?six\b/gi, 'Cat6');
  const token = n === 1 ? '(?:1|one|a|an|single)' : n < numbers.length ? '(' + numbers[n] + '|' + n + ')' : String(n);
  const prefix = '\\b' + token + '\\s+(?:(?:new|ceiling|wired|in[ -]wall|separate|dedicated|poe|additional)\\s+)*';
  const hasEndpointCount =
    /\b(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+(?:new |wired |in[ -]wall |ceiling )?(?:tvs?|televisions?|cameras?|displays?|access points?|aps?|waps?|locations?|touch\s?screens?|speakers?|shades?|curtains?|blinds?|drapes?)\b/i.test(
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
  open: /\b(?:open (?:studs|walls|framing)|new (?:build|construction)|before (?:the )?(?:drywall|insulation)|pre[ -]?drywall|while (?:it['’]s|the walls are|the framing is) open)\b/i,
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
const shared =
  /\b(?:together|bundled?|share[ds]?|sharing|same (?:route|path|pull|chase|conduit|riser)|pull (?:both|them) at once)\b/i;
const commonDestination =
  /\b(?:to|at|on|behind|into) (?:a |that |the |this )?(?:same|single|one) (?:wall |network |data )?(?:plate|box|outlet|spot|location|destination|position)\b/i;
const pairedPull = /\b(?:pull|run|fish) (?:both|(?:those|these|the) (?:two|2))\b/i;
const question = 'Confirm wiring routes, new cable counts and access conditions against the consultation.';

const quantity = '(\\d{1,3}|' + numbers.slice(1).join('|') + '|a|an|single)';
const cableCount = new RegExp(
  '(?<!cat )(?<!category )(?<!\\d[/-])\\b' + quantity + '\\s+(?:new |extra |dedicated |separate )*(' + cables + ')\\b',
  'gi',
);
const destination = new RegExp(
  '\\b(?:to|for|at|behind|out of) (?:the|this|that|one|a|an) (?:same |new |ceiling |in.wall )?(' + endpoints + ')\\b',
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
  if (each && /^0/.test(each[1])) return;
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

// A quote may cross sentence boundaries. Require an exact contiguous match,
// including punctuation. Keep the surrounding clause for negation and trade
// checks. Supplemental citations are context, never a replacement for a quote.
function locate(quote: string, transcript: string[], cites: number[]) {
  const indices = cites.length ? [...new Set([...cites.map((n) => n - 1), ...transcript.keys()])] : transcript.keys();
  for (const index of indices) {
    let source = transcript[index];
    if (!source || !source.includes(quote.split(' ')[0])) continue;
    for (let end = index; end < transcript.length; end++) {
      const i = source.indexOf(quote);
      if (
        i >= 0 &&
        i < transcript[index].length &&
        !/[a-z0-9]/i.test(source[i - 1] ?? '') &&
        !/[a-z0-9]/i.test(source[i + quote.length] ?? '')
      )
        return { index, end, source };
      if (end + 1 === transcript.length || source.length > transcript[index].length + quote.length) break;
      source += ' ' + transcript[end + 1];
    }
  }
}

const speech = (s: string) =>
  /^(?:builder|contractor|electrician|owner|client|customer|homeowner):/i.test(s)
    ? s
    : s.replace(/^[A-Z][\p{L}'’-]{1,24}:\s+/u, '');
const familiar =
  /\b(?:we|you|they)(?:['’]ve| have)? (?:already )?(?:got|have) (?:that |one |a |the |network |data )*(?:jacks?|cables?|cat ?(?:six|6)|ethernet|hdmi)\b|\b(?:wire|cable|drop)s?(?:['’]s| is| are)? (?:all |already )?(?:there|in place)\b|\b(?:use|using) (?:your (?:wire|cable|cord)|those|these|both|them)\b/i;
const existingRoute = /\b(?:reuse|reusing|existing|present|already|pre[ -]?wired|keep)\b/i;
const pastJob =
  /\b(?:had|previous(?:ly)?|used to|last (?:job|project|house|home|building)|old (?:house|home|building)|prior (?:job|project|house|home|building))\b/i;
const delegatedRoute =
  /\b(?:by others|through (?:the |our )?(?:blind|shade|lighting|alarm|cable) (?:company|contractor)|they(?:['’]re| are) (?:wiring|running|pulling)|have them (?:bring|run|pull) their (?:own )?(?:service|line|wire)|their (?:service|line)['’]s coming)\b/i;
const withdrawal =
  /\b(?:cancel|skip|omit|drop|forget|exclude|defer|remove|no (?:more |new )?|don['’]t (?:run|pull|wire)|do not (?:run|pull|wire))\s*(?:the |any |all |these |those |that |this |new |more |additional |data |network |speaker |camera |ap |access point |cat ?(?:6|six) )*(?:wire|wiring|cable|cabling|pull|drop|run)s?\b/i;
const affirmative =
  /\b(?:let['’]s (?:do|put|run|pull|add|make)|go ahead (?:and |with )?(?:just )?(?:run|pull|wire|add)|(?:yes|yeah|okay|great)[, ]+(?:do|add|put|run|pull)|(?:we|i)(?:['’]ll| will|['’]m going to|['’]re going to) (?:put|run|pull|get|do|leave|go)|i['’]d like one|do that|just the (?:ceiling|wall) spot)\b/i;
const deferred =
  /\b(?:later|next (?:month|year|phase|season)|phase (?:two|2)|defer(?:red)?|another time|not (?:now|yet|this time)|hold off|put off)\b/i;
const networkWords =
  /\b(?:cat(?:egory)?[ -]?(?:six(?:es)?|[5-8][ae]?)|ethernet|network (?:wire|jack|plug|cable)|data (?:jack|drop)|hard ?line|wi-?fi wire)\b/i;
const destinations =
  /\b(?:desks?|registers?|computers?|printers?|workstations?|panels?|tvs?|consoles?|screens?|projectors?|plates?|openings?|cameras?|beams?|landing|door(?:bells?)?|access points?|wi-?fi|processor|closet|shelf|ceiling|wall)\b/i;
const sameRoom = (a: string, b: string) => a.toLowerCase().replace(/\W/g, '') === b.toLowerCase().replace(/\W/g, '');
const roomWords = (s: string) =>
  s
    .toLowerCase()
    .match(/[a-z0-9]+/g)
    ?.filter((w) => w.length > 2 && !/^(?:room|the|door|wall|floor|level|ceiling)$/.test(w)) ?? [];
const overlaps = (a: string, b: string) => roomWords(a).some((word) => roomWords(b).includes(word));
const allowedFuture = (s: string) =>
  s.replace(
    /\bfor (?:a |an |the |our |your )?future (?=(?:use|speakers?|access points?|wi-?fi|music|audio|cameras?|doorbells?|video|network|security|alarm|shades?|tvs?|displays?|surrounds?|devices?|equipment)\b)/gi,
    'for ',
  );
const reject = (s: string) =>
  unsafeContext(s) ||
  pastJob.test(s) ||
  deferred.test(s) ||
  excluded.test(allowedFuture(s)) ||
  byOthers.test(s) ||
  delegatedRoute.test(s) ||
  /\b(?:cancel|decline|never|avoid|not now|separately|different routes|not together|no longer|quote separately|instead of|if needed|unless|not yet)\b/i.test(
    s,
  );

// A counted route split into room rows needs a different named member for
// each row. "One wire each" by itself never authorizes repeated charges.
function listedRoute(source: string, room: string) {
  const list = source.match(
    /\b(?:one|1) (?:wire|cable|drop|run) (?:each|per (?:door|location|room))[:, ]+([^.!?]+)/i,
  )?.[1];
  if (!list) return;
  const items = list
    .split(/,\s*(?:and )?| and /i)
    .map((v) => v.trim())
    .filter(Boolean);
  if (items.length < 2 || !items.every((v) => destinations.test(v) || /\b(?:room|office|hall|bedroom)\b/i.test(v)))
    return;
  const matches = items.filter((item) => overlaps(item, room));
  if (matches.length !== 1) return;
  return { key: list.toLowerCase() + '/' + matches[0].toLowerCase(), count: items.length };
}

// A per-location split may be supported by an agreed schedule elsewhere.
// Validate its arithmetic against an independent spoken total. A request for
// equipment alone, a length, and the number of boxes are never such a total.
function groupedRoutes(rows: Reading[], transcript: string[]) {
  const verified = new Map<Reading, string>();
  for (const family of ['data', 'speaker'] as const) {
    const group = rows.filter(
      (r) =>
        r.status === 'new' &&
        r.endpoint === family &&
        r.locations &&
        r.cablesPerLocation === 1 &&
        (family === 'speaker' || /\b(?:register|computer|printer|workstation|desk|jack)s?\b/i.test(r.evidence)),
    );
    if (!group.length || new Set(group.map((r) => r.room.toLowerCase())).size !== group.length) continue;
    const total = group.reduce((n, r) => n + r.locations!, 0);
    const word = (n: number) => (n < numbers.length ? '(?:' + numbers[n] + '|' + n + ')' : String(n));
    const amount = word(total);
    const positive = (s: string) => !reject(s) && !uncertainWork.test(s) && !withdrawal.test(s);
    const tally = new RegExp(
      '\\b' +
        amount +
        (family === 'speaker'
          ? ' (?:separate |individual |home )+(?:runs?|wires?|lines?|cables?)\\b'
          : ' (?:new )?(?:data|network) drops?\\b'),
      'i',
    );
    const index = transcript.findLastIndex((s) => tally.test(s) && positive(s));
    if (index < 0) continue;
    const source = group.map((r) => locate(r.evidence, transcript, r.cites ?? []));
    if (
      source.some(
        (v, i) =>
          !v ||
          group[i].cites?.some((n) => !transcript[n - 1]) ||
          (group[i].cites?.length && !group[i].cites?.some((n) => n > v.index && n <= v.end + 1)) ||
          withdrawal.test(v.source) ||
          byOthers.test(v.source) ||
          /\b(?:not|don't|don’t|defer|skip|reuse|later|instead|already|might|maybe|optional|cancel|exclude|omit|previously|existing)\b/i.test(
            v.source,
          ),
      )
    )
      continue;
    const supports = (r: Reading, evidence = r.evidence) => {
      const n = r.locations!;
      if (family === 'speaker')
        return new RegExp(
          '\\b(?:other ' +
            word(n) +
            '|' +
            word(n) +
            ' (?:up |down )?(?:here|there|spots?|lines?|speakers?|cables?|runs?))\\b',
          'i',
        ).test(evidence);
      if (n === 1) return /\b(?:a|one|1) (?:data |network )?jack\b/i.test(r.evidence);
      return (
        r.evidence.match(/\bone (?:at|for|to)\b/gi)?.length === n ||
        (new RegExp('\\b' + word(n) + '\\b', 'i').test(r.evidence) && /\bone (?:at|for|to) each\b/i.test(r.evidence))
      );
    };
    const members = new Map<Reading, string>();
    if (family === 'data') {
      const accept = new RegExp('\\b(?:do|run|pull|add) (?:all |those |these |the )*' + amount + '\\b', 'i');
      const agreed = transcript.findLastIndex((s) => accept.test(s) && positive(s));
      if (
        agreed < 0 ||
        !group.every((r) => supports(r)) ||
        source.some((v) => v!.index > agreed || agreed - v!.index > 30) ||
        !transcript.some(
          (s) =>
            /\b(?:running|pulling|run|pull) new (?:cat ?(?:six|6)|data|ethernet|network) (?:\w+ ){0,2}to (?:everything|all|each|every)\b/i.test(
              s,
            ) && positive(s),
        )
      )
        continue;
    } else {
      const context = transcript.slice(Math.max(0, index - 4), index + 36);
      const perDevice = new RegExp('\\b(?:wire|line|cable|' + gauge + ') to each speaker\\b', 'i');
      const buried =
        /\bdirect burial\b/i.test(transcript[index]) &&
        transcript.some((s) => /\b(?:we|i)['’]ll\b.*\b(?:bury|buried|trench)\b/i.test(s) && positive(s)) &&
        transcript.some((s) => /\bdirect burial speaker (?:wire|cable)\b/i.test(s) && positive(s));
      if (
        !buried &&
        (!context.some((s) => perDevice.test(s) && positive(s)) ||
          !context.some(
            (s) =>
              /\b(?:we['’]ll (?:test|label)|let['’]s .*?(?:just|only)) (?:the |those )?wires\b/i.test(s) && positive(s),
          ))
      )
        continue;
      // A single "to each speaker" instruction can anchor multiple rooms.
      // Its citations must independently identify distinct allocations in
      // the same schedule. A common count cannot be spent more than once.
      const distribution = (r: Reading) => {
        if (supports(r)) return r.evidence;
        const matches = (r.cites ?? []).filter((i) => {
          const s = transcript[i - 1];
          return (
            s &&
            Math.abs(i - 1 - index) <= 36 &&
            !group.some((other) => other !== r && other.cites?.includes(i)) &&
            (!spokenRoom(s) || overlaps(r.room, spokenRoom(s))) &&
            !reject(s) &&
            !withdrawal.test(s) &&
            supports(r, s)
          );
        });
        if (matches.length === 1) return transcript[matches[0] - 1];
      };
      for (const row of group) {
        const member = distribution(row);
        if (member) members.set(row, member);
      }
      if (new Set(members.values()).size !== members.size) continue;
      // One remainder is safe only with an explicit whole-project total
      // and a single other branch in the same recap. If that recap is
      // supplemental evidence, also verify the named endpoint count.
      const remaining = group.filter((r) => !members.has(r));
      if (
        remaining.length &&
        !(
          buried &&
          remaining.length === 1 &&
          group.length > 1 &&
          /\b(?:whole|entire|all|total)\b/i.test(transcript[index]) &&
          transcript.slice(index + 1, index + 4).some((s, offset) => {
            const row = remaining[0];
            if (
              !/\b(?:plus|other|rest|remaining)\b/i.test(s) ||
              !positive(s) ||
              (!overlaps(s, row.room) &&
                !/\b(?:inside|outside|indoors?|outdoors?|speakers?|runs?|wires?|lines?|cables?)\b/i.test(s))
            )
              return false;
            if (s.includes(row.evidence)) return true;
            return (
              row.cites?.includes(index + 1) &&
              row.cites.includes(index + offset + 2) &&
              overlaps(row.room, row.evidence) &&
              /\b(?:speakers?|audio|amps?|amplifiers?|loudspeakers?)\b/i.test(row.evidence) &&
              ((row.locations === 2 && /\b(?:a )?pair of\b/i.test(row.evidence)) ||
                supported(row.locations!, row.evidence, 'locations'))
            );
          })
        )
      )
        continue;
      if (!buried && source.some((s) => Math.abs(s!.index - index) > 36)) continue;
    }
    for (const r of group) verified.set(r, members.get(r) ?? '');
  }
  return verified;
}

type Source = NonNullable<ReturnType<typeof locate>>;

// A trade can accept the entire network rough-in, followed by "one run
// to each of those locations". Resolve only the exact set of delegated
// rows. A second feed or unresolved route in a room keeps its own status.
function delegatedDrops(rows: Reading[], transcript: string[], raw: string[], requirements: WireRequirement[]) {
  const accepted = new Set<Reading>();
  const groups = new Map<string, Reading[]>();
  for (const r of rows) {
    if (r.status !== 'others' || !['camera', 'ap', 'data'].includes(r.endpoint)) continue;
    const group = groups.get(r.evidence) ?? [];
    group.push(r);
    groups.set(r.evidence, group);
  }
  const unsafe =
    /\?|\b(?:if|unless|whether|unsure|not|never|(?:won|can|don|didn|isn|wouldn)['’]t|could|might|would|maybe|no|instead|extra|another|optional|previous|example|later|except|additional|separate|but|used to|our last|other job)\b/i;
  const trade = /\b(?:electrician|cabling contractor|network contractor|builder)\b/i;
  const ownership =
    /(?:['’]s|['’]ve| has| have)? (?:already )?(?:agreed to|will|is going to|are going to) (?:pull|run|install) (?:all )?(?:the )?(?:network|data|cat ?(?:6|six)|ethernet) (?:lines?|drops?|cables?|wires?|runs?)\b/i;
  const direct = new RegExp(trade.source + ownership.source, 'i');
  const pronoun = new RegExp('^(he|she|they)' + ownership.source, 'i');
  const fullJob =
    /\b(he|she|they)(?:['’]s|['’]re| is| are) (?:taking care of|handling|doing) (?:the )?(?:whole|entire) (?:wire|wiring|cable|cabling) job\b/i;
  const transferred =
    /\b(?:instead|cancel\w*|(?:can|won|isn|don)['’]t|not|changed|unable|(?:(?:we|i)(?:['’]ll| will)|protech|you) (?:pull|run|install)|we(?:['’]re| are) (?:handling|doing|taking care of))\b/i;
  const count = new RegExp(
    '\\b(?:one|1) (?:network |data )?(?:run|line|wire|cable|drop) (?:to |for )?each of (?:those |these |the |all )*' +
      quantity +
      ' (?:spots|locations|cameras|access points|positions|desks)\\b',
    'i',
  );
  for (const [evidence, group] of groups) {
    const total = count.exec(evidence);
    if (!total || countValue(total[1]) !== group.length || group.length < 2) continue;
    const at = transcript.findIndex((s) => s.includes(evidence));
    if (at < 0 || unsafe.test(transcript[at]) || raw.some((s, i) => i !== at && s.includes(evidence))) continue;
    // Require a shared source for the location count, network assignment
    // and responsible trade. A bare pronoun or a vendor on site is insufficient.
    const cited = (i: number) => group.every((r) => r.cites?.includes(i + 1));
    const work = transcript.findLastIndex(
      (s, i) => i < at && i >= at - 6 && cited(i) && !unsafe.test(s) && (direct.test(s) || pronoun.test(speech(s))),
    );
    if (work < 0 || !cited(at) || conditionalLead(raw, work)) continue;
    if (!direct.test(transcript[work])) {
      const prior = transcript[work - 1];
      const actor = pronoun.exec(speech(transcript[work]))?.[1].toLowerCase();
      if (!actor || !prior || !cited(work - 1) || !trade.test(prior) || unsafe.test(prior)) continue;
      const affirmed = transcript
        .slice(work + 1, at)
        .some(
          (s, offset) => cited(work + 1 + offset) && !unsafe.test(s) && fullJob.exec(s)?.[1].toLowerCase() === actor,
        );
      if (!affirmed) continue;
    }
    const conflict = raw
      .slice(work + 1)
      .some(
        (s) =>
          /\b(?:wires?|wiring|cables?|drops?|runs?|network lines?|pull|electrician|contractor|builder)\b/i.test(s) &&
          (withdrawal.test(s) || transferred.test(s)),
      );
    if (conflict) continue;
    const grounded = group.every((row) => {
      if (row.locations !== 1 || row.cablesPerLocation !== 1 || row.path || row.endpoint !== group[0].endpoint)
        return false;
      const wires = requirements.filter(
        (r) => r.role === 'dataWire' && sameRoom(r.room, row.room) && r.cites.includes(at + 1),
      );
      const wire = wires[0];
      if (wires.length !== 1 || wire.state !== 'others' || wire.quantity !== 1 || !wire.cites.includes(work + 1))
        return false;
      const names = roomWords(row.room).filter(
        (word) => !group.some((o) => o !== row && roomWords(o.room).includes(word)),
      );
      const cites = row.cites ?? [];
      return (
        [...cites, ...wire.cites].every((n) => !!transcript[n - 1]) &&
        wire.cites.some((n) => cites.includes(n) && roomWords(transcript[n - 1]).some((word) => names.includes(word)))
      );
    });
    if (grounded) for (const row of group) accepted.add(row);
  }
  return accepted;
}

const buildingPath =
  /\b(?:in[ -]wall|(?:through|inside|in|across) (?:the |a |that |this )?(?:drywall|walls?|floor|room|hall|closet|stud|opening|cavity)|chase|conduit|ceiling|attic|basement|fish|pull|pre[ -]?wire|run (?:it|the cable))\b/i;
const leadWithdrawal =
  /^(?:no[,.! ]|never mind)|\b(?:cancel|skip|omit|instead|scratch that|changed (?:my|our) minds?|(?:not|don['’]t|won['’]t) (?:use|bring|add|install|need|want))\b/i;

const stereoLead = /\b(?:rca|red(?: and | & |\/|-)white) (?:audio |stereo )?(?:cord|lead|cable|interconnect)\b/i;
const speakerLead = /\bbanana (?:plugs?|connectors?)\b/i;
const perSpeaker = /\bone (?:for each|per|to each) speaker\b/i;

// A reader may quote the inventory question or reach check. Neither is
// authorization. Require a separate, definite choice of the inspected lead.
function inspectedLead(input: Reading, source: Source, safe: string[], raw: string[]) {
  if (input.path || input.cuts || input.transition || !['unknown', 'finished'].includes(input.access)) return;
  const pair = input.endpoint === 'speaker';
  const label = pair ? speakerLead : stereoLead;
  const other = pair ? stereoLead : /\bspeaker (?:leads?|cables?|wires?)\b/i;
  const cited = (input.cites ?? []).filter((n) => n > source.index - 20 && n <= source.end + 21).sort((a, b) => a - b);
  const inventory = cited.find((n) => label.test(safe[n - 1]));
  if (!inventory) return;
  const nearby = cited.filter((n) => n >= inventory - 6 && n <= inventory + 20);
  const local = nearby.map((n) => speech(safe[n - 1]));
  const owned = (s: string) =>
    pair
      ? /\b(?:have|got|my|your|existing) (?:(?:these|those) (?:two|2)|(?:two|2) (?:speaker |finished )?(?:leads?|cables?|wires?))\b/i.test(
          s,
        )
      : /\b(?:got it|have it|mine)\b/i.test(s) || (label.test(s) && /\b(?:my|your|existing)\b/i.test(s));
  const use = (s: string) => {
    const target = /\b(?:we|i)(?:['’]ll| will) (?:keep|use|reuse) (.+)/i.exec(s)?.[1];
    return !!target && (/^(?:this|that|it|these|those|both|them)(?=[,.!]|$)/i.test(target) || label.test(target));
  };
  const chosen = nearby.find(
    (n, i) =>
      n >= inventory &&
      definite(local[i]) &&
      use(local[i]) &&
      !conditionalLead(raw, n - 1) &&
      (!pair || perSpeaker.test(local[i])),
  );
  if (
    !chosen ||
    !nearby.some((n) => n > source.index && n <= source.end + 1) ||
    !local.some((s, i) => nearby[i] <= chosen && Math.abs(nearby[i] - inventory) <= 6 && definite(s) && owned(s)) ||
    !local.some((s) => /\b(?:shelf|cabinet|stands?|console)\b/i.test(s)) ||
    !local.some(
      (s) =>
        /\bbehind\b/i.test(s) &&
        (definite(s) ||
          (definite(s.replace(/^if /i, '')) &&
            /\b(?:reaches|to spare|(?:extra|another) (?:foot|meter|metre)|slack)\b/i.test(s))),
    ) ||
    !(label.test(source.source) || use(source.source) || /\bbehind\b/i.test(source.source))
  )
    return;
  // Uncited changes can still veto reuse. Check references to this lead
  // throughout the visit and unqualified reversals in the nearby turns.
  const conflict = raw.slice(inventory - 1).some((line, offset) => {
    const s = speech(line);
    const named = label.test(s) || /\b(?:cords?|leads?|speaker (?:cables?|wires?))\b/i.test(s);
    if (!label.test(s) && other.test(s)) return false;
    if (!named && (networkWords.test(s) || inventory + offset > chosen + 12)) return false;
    if (/^(?:nothing(?:['’]s| is)? (?:going )?through the wall|no (?:in[ -]wall|new) (?:work|wiring))[.!]?$/i.test(s))
      return false;
    return (
      buildingPath.test(s) ||
      (leadWithdrawal.test(s) && (named || inventory + offset <= chosen + 3)) ||
      /\b(?:replace|damaged|broken|blocked|unsafe|frayed|unusable|too short|(?:can['’]t|won['’]t|cannot|do not|don['’]t) (?:reach|reuse|keep))\b/i.test(
        s,
      )
    );
  });
  if (conflict) return;
  const decision = safe[chosen - 1];
  return {
    status: 'reuse' as const,
    locations: pair ? 2 : 1,
    cablesPerLocation: 1,
    ...(label.test(decision) && decision.length <= 400 ? { evidence: decision } : {}),
  };
}

// During an inspection the inventory, terminations and test plan can be
// separate utterances. Only recover the topology when all three agree.
// A cable length or conductor gauge is never a cable count.
const displayPair = /^(?:two|2) (?:(?:\d+|[a-z]+)[ -](?:foot|ft)[ -])?(?:in[ -]wall )?hdmi cables?[.!]?$/i;
const speakerPair =
  /^(?:two|2) separate (?:speaker )?runs(?: of (?:\d+|[a-z ]+)[ -]gauge(?: speaker (?:wire|cable))?)?[.!]?$/i;

function pairInventory(r: PrewireRoute) {
  const pair = r.endpoint === 'display' ? displayPair : r.endpoint === 'speaker' ? speakerPair : undefined;
  return !!pair && r.evidence.split(/(?<=[.!?])\s+/).filter((s) => pair.test(speech(s))).length === 1;
}

const definite = (s: string) =>
  !unsafeContext(s) &&
  !pastJob.test(s) &&
  !/\?|\b(?:not|maybe|might|could|unsure|possibly|perhaps|probably|would|should|if|unless|unclear)\b/i.test(s);

// Keep citation positions, even when the same words appear elsewhere in the
// visit. A longer evidence excerpt can include the adjacent cable labels.
function inspectedPair(input: Reading, source: Source, transcript: string[], raw: string[], installed: boolean) {
  if (installed)
    return inspectedSpeakerRuns(
      input,
      source.index,
      transcript,
      raw,
      (s, i) => definite(s) && !conditionalLead(raw, i),
      spokenRoom,
    );
  const display = input.endpoint === 'display';
  const inventory = transcript
    .slice(source.index, source.end + 1)
    .findIndex((s) => (display ? displayPair : speakerPair).test(speech(s)));
  const index = source.index + inventory;
  if (
    inventory < 0 ||
    !input.cites?.includes(index + 1) ||
    !definite(source.source) ||
    input.cuts ||
    input.transition ||
    input.access === 'blocked'
  )
    return;
  const local = (before: number, after: number) =>
    (input.cites ?? [])
      .filter((n) => n > index - before && n <= index + after + 1)
      .map((n) => transcript[n - 1])
      .filter(definite);
  // A reader may name the existing conduit in the field for a shared
  // pull. Require both ends in the inspection and discard that path ID.
  if (input.path) {
    const route = local(10, 2);
    if (
      raw
        .slice(Math.max(0, index - 10), index)
        .some(
          (s) =>
            /\b(?:tube|conduit|chase|sleeve)\b/i.test(s) &&
            /\b(?:blocked|damaged|closed|uncertain|unsure|not sure|inaccessible|can['’]t|cannot)\b/i.test(s),
        )
    )
      return;
    if (
      !display ||
      !route.some((s) => /\b(?:tube|conduit|chase|sleeve)\b/i.test(s)) ||
      !route.some((s) =>
        /\b(?:other end (?:comes out|is|exits)|both ends|through the same (?:tube|conduit|sleeve))\b/i.test(s),
      )
    )
      return;
  }
  const observed = local(7, 2).some((s) =>
    /\b(?:put them in|installed them|found the (?:tails|ends|wires|cables)|(?:one|each)(?:['’]s| is) (?:marked|labeled)|(?:wires|cables) are (?:already )?in place)\b/i.test(
      s,
    ),
  );
  if (!observed) return;
  const use = local(0, display ? 5 : 24);
  if (display) {
    if (
      !use.some((s) =>
        /\bfrom (?:the |your )?(?:tv|display|television)\b.*\b(?:from|to) (?:the |your )?(?:tv|display|television)\b/i.test(
          s,
        ),
      ) ||
      !use.some((s) =>
        /\bwe(?:['’]ll| will) (?:try|test|check) (?:them both|both of them|both (?:hdmi )?(?:cables|leads|runs)|both(?=[.!]|$))\b/i.test(
          s,
        ),
      )
    )
      return;
  } else if (
    !use.some(
      (s) =>
        overlaps(s, input.room) && /\b(?:two|2|both) (?:[\w-]+ ){0,3}speakers\b.*\bone (?:on |at )?each\b/i.test(s),
    ) ||
    !use.some((s) => /\bwe(?:['’]ll| will) (?:test|check) (?:these|those|both) (?:wires|runs|cables)\b/i.test(s)) ||
    !use.some((s) =>
      /\b(?:use|using|reuse|reusing) (?:what(?:['’]s| is) here|(?:these|those|the existing) (?:wires|runs|cables))\b/i.test(
        s,
      ),
    )
  )
    return;

  // A conditional repair discussion is not a change order. An uncited
  // reversal or a disputed path later in the visit still overrides the read.
  const conflict = raw.slice(index + 1).some((s, offset) => {
    const place = spokenRoom(s);
    if (place && !overlaps(place, input.room) && !/^(?:tv|display)$/i.test(place)) return false;
    if (display ? /\bspeakers?\b/i.test(s) || separatePatchLead(source.source, s) : /\bhdmi\b/i.test(s)) return false;
    if (networkWords.test(s) && !/\b(?:hdmi|speaker)\b/i.test(s)) return false;
    if (
      !wiring.test(s) &&
      !/\b(?:paths?|routes?|conduit|tube|run|cords?)\b/i.test(s) &&
      !(offset < 24 && /\b(?:those|them|these|both)\b/i.test(s))
    )
      return false;
    if (/\bif\b.*\b(?:fail\w*|bad|problem|doesn['’]t work)\b.*\b(?:talk|discuss|review|approval|ask)\b/i.test(s))
      return false;
    return (
      directWire.test(s) ||
      /\b(?:replace|remove|abandon|skip|cancel|instead|broken|failed|blocked|unusable|unsure|uncertain|not sure|no longer|doesn['’]t work|don['’]t work|can(?:not|['’]t) (?:use|reuse)|(?:don['’]t|do not|won['’]t) (?:use|reuse|test)|(?:pull|run|install) (?:two |2 |a |the )?new)\b/i.test(
        s,
      )
    );
  });
  if (conflict) return;
  return { status: 'reuse' as const, locations: display ? 1 : 2, cablesPerLocation: display ? 2 : 1, path: '' };
}

function inspectedDrop(
  input: Reading,
  source: Source,
  transcript: string[],
  raw: string[],
  requirements: WireRequirement[],
) {
  if (
    !definite(source.source) ||
    input.cuts ||
    input.path ||
    input.access === 'blocked' ||
    !input.cites?.includes(source.index + 1) ||
    /\b(?:patch (?:cord|lead|cable)|extension cord|power cord|hdmi|coax|speaker|usb|failed|damaged|broken|unusable|proposed|suggested|ordering|buying|(?:two|both|several|\d+) (?:[\w-]+ ){0,2}(?:cables|wires|plugs|runs))\b/i.test(
      source.source,
    )
  )
    return;
  const location = spokenRoom(source.source);
  if (location && !overlaps(location, input.room)) return;
  const nearby = input.cites.filter((n) => n > source.index - 8 && n <= source.end + 1).map((n) => transcript[n - 1]);
  if (!nearby.some((s) => wiring.test(s) || networkWords.test(s))) return;
  const devices = requirements.filter(
    (r) => (r.role === 'ap' || r.role === 'outdoorAP') && sameRoom(r.room, input.room),
  );
  const device = devices[0];
  if (
    devices.length !== 1 ||
    device.state !== 'include' ||
    device.quantity !== 1 ||
    !device.cites.every((n) => transcript[n - 1])
  )
    return;
  const proof = input.cites.map((n) => ({ n, s: transcript[n - 1] })).filter(({ s }) => definite(s));
  const local = proof.filter(({ n }) => n > source.index - 12 && n <= source.end + 17 && device.cites.includes(n));
  // Resolve a named, accepted device at this exact location. A proposed
  // alternative or an approval in a neighboring room cannot consume a drop.
  const names = (s: string) =>
    (' ' + s.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ').includes(
      ' ' + input.room.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ',
    );
  const accepted = local.find(
    ({ n, s }) =>
      n > source.index &&
      names(s) &&
      /\b(?:put|include|install|add|use|mount)\b/i.test(s) &&
      !/\b(?:suggest\w*|consider\w*|instead of|rather than|later|optional|skip|omit)\b/i.test(s),
  );
  if (
    !accepted ||
    directWire.test(accepted.s) ||
    !local.some(
      ({ s }) =>
        /\b(?:access point|wi[ -]?fi|w?ap|poe|power .{0,45}(?:this|that) (?:wire|cable))\b/i.test(s) ||
        (device.role === 'outdoorAP' && /\boutdoor (?:version|model)\b/i.test(s) && networkWords.test(source.source)),
    ) ||
    !proof.some(
      ({ n, s }) =>
        n > source.index &&
        (!spokenRoom(s) || names(s)) &&
        /\bwe(?:['’]ll| will) (?:check|test|verify) (?:the |all |these |those )*(?:existing|installed) (?:lines?|runs?|cables?|wires?|drops?)\b/i.test(
          s,
        ),
    )
  )
    return;
  const disputed = raw.slice(source.end + 1).some((s, i) => {
    const n = source.end + i + 2;
    const place = spokenRoom(s.replace(/\b(?:skip|cancel|remove|omit|replace|defer) (?:the )?/i, 'in the '));
    const named =
      names(s) ||
      (place && sameRoom(place, input.room)) ||
      (wiring.test(s) && overlaps(input.room, s) && !/\b(?:desk|workstation|baseboard|computers?)\b/i.test(s));
    if (n === accepted.n || (place && !named)) return false;
    const group =
      /\b(?:all|any|none of) (?:the |those |these |existing )*(?:drops|cables|wires|lines|aps|access points)\b/i.test(
        s,
      );
    if (!named && !group && n > accepted.n + 3) return false;
    if (/\bif\b.*\b(?:fail\w*|bad|damaged|problem)\b.*\b(?:talk|discuss|review|approval|ask)\b/i.test(s)) return false;
    return (
      directWire.test(s) ||
      /\b(?:cancel|remove|skip|omit|defer|replace|blocked|damaged|failed|unusable|not sure|no longer|never mind|scratch that|no (?:more )?(?:aps?|access points?)|can(?:not|['’]t) (?:use|reuse)|(?:do not|don['’]t|won['’]t) (?:use|reuse|include|install|put|test)|wireless instead)\b/i.test(
        s,
      )
    );
  });
  if (!disputed) return { status: 'reuse' as const, locations: 1, cablesPerLocation: 1, transition: false };
}

// The reader supplies a hypothesis and verbatim grounding. Recover a route
// across turns only when the physical wire, the count, and a decision to do
// that work are independently supported. Preserve uncertain work as a hold.
function walkthrough(
  input: Reading,
  source: Source,
  transcript: string[],
  proof: string[],
  requirement: WireRequirement | undefined,
  group: boolean,
  list: ReturnType<typeof listedRoute>,
) {
  const { index, end } = source;
  const q = source.source;
  const near = transcript.slice(Math.max(0, index - 3), end + 4);
  const cited = proof.join(' ');
  const one = { locations: 1, cablesPerLocation: 1 };
  const approved = (s: string) =>
    (affirmative.test(s) || commitment.test(speech(s))) && !reject(s) && !uncertainWork.test(s);
  if (input.status === 'others') {
    if (
      byOthers.test(q) ||
      delegatedRoute.test(q) ||
      (proof.some((s) => byOthers.test(s) || delegatedRoute.test(s)) &&
        /\b(?:they|their|them|electrician|contractor|builder|provider|company)\b/i.test(q))
    )
      return { status: 'others' as const };
    return;
  }
  if (input.status === 'reuse') {
    const use = (s: string) =>
      !/\?|\b(?:unless|if|maybe|might|unsure|cannot|can['’]t|no existing|not prewired)\b/i.test(s) &&
      (existingRoute.test(s) || familiar.test(s));
    const moved = /\b(?:move|bring|shift|reposition) (?:the |that )?(?:other )?one\b/i.test(q);
    if (use(q) || (moved && [...near, ...proof].some((s) => use(s) && wiring.test(s)))) {
      const retained = unresolvedRoute();
      fillCounts(retained, q.replace(/\bexisting\s+/gi, ''));
      if (retained.locations && retained.cablesPerLocation)
        return {
          status: 'reuse' as const,
          locations: retained.locations,
          cablesPerLocation: retained.cablesPerLocation,
        };
      const single =
        moved || /\b(?:one|a|the|that|your|got) (?:network |data )?(?:jack|wire|cord|cat ?(?:6|six)|hdmi)\b/i.test(q);
      return { status: 'reuse' as const, ...(single ? one : {}) };
    }
    return;
  }
  if (input.status !== 'new') return;
  if (group) return { status: 'new' as const, locations: input.locations!, cablesPerLocation: 1, provisional: true };
  const priced = (locations = 1, cablesPerLocation = 1) => ({
    status: 'new' as const,
    locations,
    cablesPerLocation,
    provisional: true,
  });
  // The waived item may be a wireless accessory made unnecessary by the
  // cable. Limit this to a trailing purpose clause about that accessory.
  const first = transcript[index].replace(
    /, so (?:you|we) (?:do not|don['’]t) (?:need|have to (?:buy|use|worry about)) (?:any |a |the )?wireless (?:kits?|adapters?|receivers?|transmitters?)(?: or anything)?[.!]?$/i,
    '',
  );
  if (
    reject(first) ||
    withdrawal.test(q) ||
    byOthers.test(q) ||
    /\b(?:existing|old|already|reuse|by others|not together|separate pulls?|different (?:paths?|routes?))\b/i.test(
      first,
    )
  )
    return;
  if (list && !uncertainWork.test(first)) {
    const chosen = new RegExp(
      '\\b(?:just |do |want |wire |all )(?:those |these |the )?(?:' + list.count + '|' + numbers[list.count] + ')\\b',
      'i',
    );
    if (approved(first) || [...near, ...proof].some((s) => chosen.test(s) && !reject(s) && !uncertainWork.test(s)))
      return priced();
  }
  // An exact single-path proposal accepted on another turn. Require an
  // installation action or directional wire language, not a stock quantity.
  const explicit = [...proof, ...near].filter(
    (s) => approved(s) && (!spokenRoom(s) || overlaps(s, input.room) || overlaps(spokenRoom(s), first)),
  );
  const approvedWire = explicit.some((s) => wiring.test(s) || /\b(?:run|pull) (?:those|them|it)\b/i.test(s));
  const accepted = explicit.length > 0;
  const data = requirement?.role === 'dataWire' && requirement.state === 'include';
  // The bid and responsibility for a single named run can be adjacent
  // sentences. An unrelated later time allowance must not decide the count.
  const action = transcript[index + 1] ?? '';
  if (data && requirement.quantity === 1 && input.endpoint === 'data' &&
      /^quote (?:one|1) new (?:cat ?(?:[5-8]a?|six)|ethernet|network|data) (?:line|cable|run) from /i.test(speech(first)) &&
      sameRoom(first.split(/\bto (?:the )?/i).at(-1)!, input.room) &&
      proof.includes(first) && proof.includes(action) && !reject(action) && !uncertainWork.test(action) &&
      /^(?:we['’]re|we are|protech is) (?:doing|handling) the pull\b/i.test(action) &&
      /\bboth ends\b/i.test(action) && /\btest\w*\b/i.test(action)) return priced();
  const system =
    data && /\b(?:we['’]re|we are|we['’]ll be) doing all (?:of )?the (?:low voltage|wiring|cabling)\b/i.test(cited);
  const paired =
    data && proof.some((s) => /\b(?:both|two) together\b/i.test(s) && overlaps(s, input.room) && !reject(s));
  const active = approved(first) || accepted || system || paired;
  // A shared trunk alone does not prove a single destination. Accept a
  // split instruction when the count, destination, path and current pull
  // are all on record. Counts of loose jacks or spare ports never qualify.
  if (
    data &&
    requirement.quantity === 2 &&
    (input.endpoint === 'data' || input.endpoint === 'display') &&
    proof.some(
      (s) => overlaps(input.room, s) && /\b(?:wir(?:e|ed|ing)|cables?|drops?|lines?|jacks?)\b/i.test(s) && !reject(s),
    ) &&
    proof.some(
      (s) => commonDestination.test(s) && /\b(?:both|two|2)\b/i.test(s) && !reject(s) && !uncertainWork.test(s),
    ) &&
    proof.some((s) => explicit.includes(s) && pairedPull.test(s)) &&
    proof.some((s) => {
      const amounts = [...s.matchAll(cableCount)];
      return (
        amounts.length === 1 &&
        countValue(amounts[0][1]) === 2 &&
        shared.test(s) &&
        networkWords.test(s) &&
        !nonPull.test(s) &&
        !reject(s) &&
        !uncertainty.test(s)
      );
    }) &&
    !/\b(?:not together|separate pulls?|different (?:paths?|routes?|locations?|spots?)|one at a time)\b/i.test(cited)
  )
    return priced(1, 2);
  if (approved(first) && !wiring.test(first)) {
    // The quoted answer can be the decisive turn. Require the nearby,
    // independently cited proposal itself to specify the wire and geometry.
    const offers = transcript
      .slice(Math.max(0, index - 3), index)
      .filter(
        (s) =>
          proof.includes(s) &&
          wiring.test(s) &&
          !reject(s) &&
          !nonPull.test(s) &&
          /\b(?:run|pull|pre[ -]?wire|fish)\b/i.test(s) &&
          (overlaps(input.room, s) ||
            (input.endpoint !== 'data' && input.endpoint !== 'other' && endpoint(s) === input.endpoint)),
      );
    if (offers.length === 1) {
      const count = unresolvedRoute();
      fillCounts(count, offers[0]);
      if (count.locations && count.cablesPerLocation) return priced(count.locations, count.cablesPerLocation);
    }
  }
  if (
    input.endpoint === 'ap' &&
    system &&
    requirement.quantity === 1 &&
    proof.some((s) => /\b(?:wire|cable|drop) (?:directly )?to each (?:access point|ap)\b/i.test(s) && !reject(s)) &&
    proof.some((s) => overlaps(s, input.room) && !reject(s))
  )
    return priced();
  if (
    data &&
    paired &&
    requirement.quantity === 2 &&
    /\b(?:two|2) (?:cat ?(?:six|6) |network |data )?cables?\b/i.test(first) &&
    /\bsame (?:plate|wall|box|outlet|jack)\b/i.test(first)
  )
    return priced(1, 2);
  if (
    data &&
    system &&
    requirement.quantity === 2 &&
    /\bcouple of cat ?(?:sixes|6s)\b/i.test(first) &&
    first.match(/\bone to\b/gi)?.length === 2
  )
    return priced(1, 2);
  if (input.endpoint === 'speaker' && approved(first) && /\b(?:a|one) speaker (?:line|wire|cable)\b/i.test(first)) {
    const each = eachCount.exec(first);
    if (each && !/\b(?:or|about|maybe|over|at least)\b/i.test(first)) return priced(countValue(each[1]));
  }
  if (
    data &&
    system &&
    requirement.quantity &&
    /\b(?:leave|cover|blank)\b/i.test(first) &&
    /\b(?:cat ?(?:6|six)|network|data) runs? for the (?:tv|display)\b/i.test(first) &&
    !/\bcable box\b/i.test(first) &&
    supported(requirement.quantity, first, 'single')
  )
    return priced(1, requirement.quantity);
  const amounts = [...first.matchAll(cableCount)];
  if (
    amounts.length === 1 &&
    !nonPull.test(first) &&
    !uncertainty.test(allowedFuture(first)) &&
    (active ||
      (data &&
        /\b(?:same (?:plate|path)|come out of|to the (?:tv|desk|plate)|(?:up|down) the chase)\b/i.test(first) &&
        shared.test(cited)))
  ) {
    const r = unresolvedRoute();
    fillCounts(r, first);
    if (r.locations && r.cablesPerLocation && !/\b(?:boxes?|reels?|spools?|patch|ft|feet)\b/i.test(first))
      return priced(r.locations, r.cablesPerLocation);
    if (
      data &&
      requirement.quantity === countValue(amounts[0][1]) &&
      /\b(?:across|to|up|down|behind|above|through|into|for)\b/i.test(first) &&
      !/\b(?:each|per|every)\b/i.test(first)
    )
      return priced(1, requirement.quantity);
  }
  if (
    data &&
    active &&
    requirement.quantity === 2 &&
    /\b(?:double (?:outlet|jack|plate)|two \w+ (?:at|on|in) the same (?:plate|wall))s?\b/i.test(cited) &&
    /\b(?:pair|double|two)\b/i.test(q) &&
    !/\b(?:120 ?v|line voltage|power outlets?)\b/i.test(q)
  )
    return priced(1, 2);
  if (
    data &&
    system &&
    requirement.quantity === 2 &&
    /\bone (?:data|network) jack at each\b/i.test(q) &&
    /\b(?:two|both|opposite (?:walls|sides))\b/i.test(cited)
  )
    return priced(2, 1);
  if (
    data &&
    requirement.quantity === 1 &&
    /\b(?:hard ?line|data jack)\b/i.test(first) &&
    proof.some((s) => /\bi['’]d like one\b/i.test(s))
  )
    return priced();
  if (data && requirement.quantity === 1 && networkWords.test(cited)) {
    // "A further one" is one more cable, not a total or a model number.
    if (
      /\b(?:run|pull) (?:a |one )?(?:second|third|fourth|another|extra) one to\b/i.test(q) &&
      proof.some(
        (s) => /\bone (?:at|to|for) (?:the |my |this |your )?\w+/i.test(s) && overlaps(s, input.room) && !reject(s),
      )
    )
      return priced();
    if (
      approvedWire &&
      (/\b(?:one|the|a|that) (?:wi-?fi |network )?(?:wire|cable)\b/i.test(first) || overlaps(first, input.room))
    )
      return priced();
    if (
      active &&
      /\b(?:one|a|an) (?:more |extra |additional )?(?:jack|cat ?(?:six|6)|ethernet|data cable)\b/i.test(first)
    )
      return priced();
  }
  if (
    input.endpoint === 'ap' &&
    data &&
    active &&
    requirement.quantity === 1 &&
    proof.some(
      (s) =>
        /\b(?:a|one) (?:network )?wire\b/i.test(s) && overlaps(s, input.room) && !reject(s) && !uncertainWork.test(s),
    ) &&
    /\b(?:access point|wi-?fi|wire)\b/i.test(q)
  )
    return priced();
  if (
    input.endpoint === 'ap' &&
    data &&
    requirement.quantity === 1 &&
    /\b(?:wi-?fi|access point)\b/i.test(cited) &&
    /\b(?:wire|cable)\b/i.test(cited) &&
    (/\bone\b/i.test(q) ||
      (overlaps(input.room, q) &&
        transcript
          .slice(Math.max(0, index - 6), end + 4)
          .some(
            (s) =>
              proof.includes(s) &&
              /\b(?:get|give|put|add) (?:you |us )?one\b/i.test(s) &&
              !reject(s) &&
              !uncertainWork.test(s),
          ))) &&
    proof.some((s) => overlaps(s, input.room) && /\b(?:ceiling|wall|beam|chase)\b/i.test(s)) &&
    (system || /\b(?:altogether|in total|all together)\b/i.test(cited))
  )
    return priced();
  if (
    input.endpoint === 'camera' &&
    /\bone (?:network )?wire (?:for |to )?each\b/i.test(cited) &&
    proof.some(
      (s) => /\b(?:for sure|one at|let['’]s do (?:the|that) wire)\b/i.test(s) && overlaps(s, input.room) && !reject(s),
    ) &&
    (/\b(?:wire|beam|path|jack|run)\b/i.test(q) ||
      (overlaps(input.room, q) &&
        proof.includes(transcript[end + 1]) &&
        /^(?:the )?(?:wire|cable|drop) for (?:it|that|this|those)\b/i.test(speech(transcript[end + 1])) &&
        !reject(transcript[end + 1]) &&
        !uncertainWork.test(transcript[end + 1])))
  )
    return priced();
  // A cable requested now can serve equipment deliberately deferred to a
  // later phase. It must still be distinguished from an optional pull.
  if (
    approved(first) &&
    /\b(?:do|put|run|pull) (?:the|that|one|a) (?:wi-?fi |network )?(?:wire|cable)\b/i.test(first) &&
    !/\b(?:all|each|every|both|per|more than)\b/i.test(first)
  )
    return priced();
  const next = transcript.slice(end + 1, end + 9);
  // A powered sub's signal lead is a separate run to the receiver. A
  // speaker label on this row must not consume the passive speaker count
  // in the same room. Require a local commitment and the sub count.
  if (
    (input.endpoint === 'other' || input.endpoint === 'speaker') &&
    /\b(?:separate|dedicated) (?:line|cable|run) to each\b/i.test(first) &&
    /\breceiver\b/i.test(first) &&
    !/\?|\b(?:speakers?|if|unless|maybe|might|could|instead)\b/i.test(first) &&
    (approved(first) ||
      next
        .slice(0, 4)
        .some((s) => approved(s) && /\b(?:do that|those (?:runs|cables|lines)|subs|subwoofers)\b/i.test(s))) &&
    [...near, ...next].some(
      (s) => /\b(?:two|both) (?:those |the )?(?:subs|subwoofers)\b/i.test(s) && !reject(s) && !uncertainWork.test(s),
    ) &&
    !next.some(
      (s) =>
        /\b(?:subs?|subwoofers?|those (?:lines|runs|cables))\b/i.test(s) &&
        (reject(s) || /\b(?:no|one instead|only one|wireless)\b/i.test(s)),
    )
  )
    return { ...priced(2, 1), endpoint: 'other' as const };
  if (
    (input.endpoint === 'display' || input.endpoint === 'other') &&
    !uncertainWork.test(first) &&
    agreedWallHdmi(first, transcript, index, end, approved)
  )
    return priced();
  if (
    input.endpoint === 'speaker' &&
    new RegExp('\\b(?:run|pull) (?:a|one) (?:' + gauge + '|speaker (?:wire|line))\\b', 'i').test(first) &&
    /\b(?:here|there)\b.+\band one (?:to |over )?(?:there|here)\b/i.test(first) &&
    [...proof, ...next].some((s) => approved(s) && /\b(?:pull|run|wire)\b/i.test(s))
  )
    return priced(2, 1);
}

// “We'll pull two to A. B gets two” can describe separate paths. Only
// extend the installer’s subject across adjacent statements from the same
// turn when both destination counts and the combined finish are confirmed.
function independentPulls(rows: Reading[], requirements: WireRequirement[], safe: string[], raw: string[]) {
  const verified = new Set<Reading>();
  const data = rows.filter((r) => r.endpoint === 'data' && r.status === 'new');
  if (data.length !== 2 || sameRoom(data[0].room, data[1].room)) return verified;
  const ordered = data.map((r) => ({
    r, at: safe.findIndex((s) => s.includes(r.evidence)),
  })).sort((a, b) => a.at - b.at);
  const [{ at }, second] = ordered;
  if (at < 0 || second.at !== at + 1 || /:/.test(safe[at + 1]) ||
      !/\b(?:we['’]ll|we will|protech will) (?:pull|run)\b/i.test(safe[at]) ||
      !/\bgets?\b/i.test(safe[at + 1])) return verified;
  const turn = safe.slice(0, at + 1).reverse().find((s) => /^[^:]{1,32}:/.test(s));
  if (turn && !/^(?:ben|installer|protech|technician)\b/i.test(turn)) return verified;
  const normalize = (s: string) => ' ' + s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  let total = 0;
  for (const { r, at: index } of ordered) {
    const q = safe[index];
    const [cables, extra] = r.evidence.matchAll(/\b(\w+) (?:new )?(?:cat ?(?:[5-8]a?|six)|ethernet|network|data) (?:cables?|lines?|runs?) together\b/gi);
    if (r.locations !== 1 || !r.cablesPerLocation || r.cablesPerLocation < 2 || !cables || extra ||
        countValue(cables[1]) !== r.cablesPerLocation ||
        !normalize(q).includes(normalize(r.room)) || reject(q) || uncertainWork.test(q) ||
        !/\bto (?:the )?(?:one|a single) (?:\w+ ){0,2}(?:opening|plate|outlet|location|point)\b/i.test(r.evidence) ||
        !r.cites?.includes(index + 1) || !requirements.some((v) =>
          v.role === 'dataWire' && v.state === 'include' && v.quantity === r.cablesPerLocation &&
          sameRoom(v.room, r.room) && v.cites.includes(index + 1))) return verified;
    total += r.cablesPerLocation;
  }
  const together = safe.slice(at + 2, at + 13).filter((s, i) => {
    const voice = safe.slice(at, at + i + 3).reverse().find((t) => /^[^:]{1,32}:/.test(t)) ?? turn;
    return s && data.every((r) => r.cites?.includes(at + i + 3)) &&
      !reject(s) && !uncertainWork.test(s) && (!voice || /^(?:ben|installer|protech|technician)\b/i.test(voice));
  });
  const confirmed = together.some((s) => {
    const n = /\bboth ends of all (\w+)\b/i.exec(s);
    return !!n && countValue(n[1]) === total && /\b(?:we['’]ll|we will|protech will) terminate\b/i.test(s) &&
      /\blabel\b/i.test(s) && /\btest\b/i.test(s);
  });
  if (!confirmed || !together.some((s) => /\b(?:two|2) separate (?:pulls|paths|routes)\b/i.test(s)) ||
      raw.slice(at + 2).some((s) => withdrawal.test(s) || byOthers.test(s) ||
        /\b(?:cancel|skip|omit|defer|instead|make (?:that|it)|reduce to|actually|one at a time|already (?:wired|pulled)|by others)\b/i.test(s)))
    return verified;
  for (const row of data) verified.add(row);
  return verified;
}

// A successful test explicitly tied to a list of locations covers
// only those drops. Other equipment in the same building still needs
// its own feed. Keep disputed or partially identified lines for review.
function namedTest(row: Reading, safe: string[], raw: string[]) {
  if (!['ap', 'data', 'camera'].includes(row.endpoint) || row.locations !== 1 ||
      row.cablesPerLocation !== 1 || row.cuts || row.transition || row.provisional || row.path) return false;
  if (!passedFeed.test(row.evidence)) return false;
  const i = safe.findIndex(s => s.includes(row.evidence));
  if (i < 0 || !row.cites?.includes(i + 1)) return false;
  const proof = safe[i];
  const voice = safe.slice(0, i + 1).reverse().find(t => /^[^:]{1,32}:/.test(t));
  if ((voice && !/^(?:ben|installer|protech|technician)\b/i.test(voice)) ||
      pastJob.test(proof) || uncertainty.test(proof) || /\b(?:never|except|failed|didn['’]t|damaged|before|but|retest|intermittent|only|last (?:time|job|week))\b/i.test(proof)) return false;
  const names = proof.split(passedFeed, 1)[0].replace(/^[^:]{1,32}:\s*/, '').split(/,|\band\b/i);
  const rooms = names.map(n => n.trim().replace(/^the /i, '')).filter(Boolean);
  if (!rooms.some(room => sameRoom(room, row.room))) return false;
  return !raw.slice(i + 1).some(s => {
    const fault = /\b(?:failed|faulty|damaged|broken|bad cable|didn['’]t pass|retest|scratch that|not working)\b/i.test(s);
    if (!fault && !/\b(?:instead|replace|wrong|unusable|new (?:run|cable|line|drop|cat[ -]?6))\b/i.test(s)) return false;
    return verifiedLocation(row.room, s) || (fault && !rooms.some(room => verifiedLocation(room, s)));
  });
}

// An inspection can cover several named endpoints in one sentence.
// Require the same counted, tested leads and a common cited room list.
function testedGroup(rows: Reading[], requirements: WireRequirement[], safe: string[], raw: string[]) {
  const verified = new Set<Reading>();
  const name = (s: string) => ' ' + s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const groups = new Map<string, Reading[]>();
  for (const row of rows) {
    if (row.status === 'reuse' && namedTest(row, safe, raw)) verified.add(row);
    if (row.status === 'reuse' && testedFeeds(row.evidence, row.endpoint))
      groups.set(row.evidence, [...(groups.get(row.evidence) ?? []), row]);
  }
  for (const [quote, members] of groups) {
    const { endpoint } = members[0];
    const index = safe.findIndex((s) => s.includes(quote));
    const rooms = new Set(members.map((r) => name(r.room)));
    const voice = safe.slice(0, index + 1).reverse().find((t) => /^[^:]{1,32}:/.test(t));
    if (index < 0 || rooms.size !== members.length || testedFeeds(safe[index], endpoint) !== members.length ||
        (voice && !/^(?:ben|installer|protech|technician)\b/i.test(voice)) ||
        !members.every((r) =>
          r.endpoint === endpoint && r.locations === 1 && r.cablesPerLocation === 1 &&
          r.cites?.includes(index + 1) && requirements.some((v) =>
            v.role === 'dataWire' && v.state === 'existing' && v.quantity === 1 &&
            sameRoom(r.room, v.room) && v.cites.includes(index + 1)))) continue;
    const together = members[0].cites?.some((id) =>
      safe[id - 1] && Math.abs(index - id + 1) <= 12 &&
      members.every((r) => r.cites?.includes(id) && name(safe[id - 1]).includes(name(r.room))),
    );
    if (!together || raw.slice(index + 1).some((s) =>
      /\b(?:failed|damaged|replac\w*|bad cable|didn['’]t pass|retest|instead|(?:pull|run) (?:a |the |one |two )?new)\b/i.test(s) &&
      /\b(?:them|both|camera|access point|cables?|lines?|drops?|runs?|test)\b/i.test(s))) continue;
    for (const row of members) verified.add(row);
  }
  return verified;
}

export function verifyPrewire(
  routes: Reading[],
  transcript: string[],
  restricted: RegExp,
  questions: Set<string>,
  requirements: WireRequirement[] = [],
): PrewireRoute[] {
  const result: PrewireRoute[] = [];
  const seen = new Map<string, Set<string>>();
  const covered = new Set<WireRequirement>();
  const named = new Map<PrewireRoute, string>();
  const safe = transcript.map((s) => (restricted.test(s) ? '' : s));
  // Accept a numbered reference only when it points to a safe, cited
  // statement. Run the full text through the ordinary route checks.
  routes = routes.map(row => {
    const ref = /^\[([1-9]\d{0,5})\]$/.exec(row.evidence);
    if (!ref) return row;
    const id = Number(ref[1]);
    const quote = safe[id - 1];
    return { ...row, evidence: quote && quote.length <= 400 && row.cites?.includes(id) ? quote : '' };
  });
  routes = reconcileSubwooferRows(routes, safe, transcript);
  routes = reconcileCommitments(routes, safe, requirements, restricted, reject);
  const accepted = groupedRoutes(routes, safe);
  const deviceRooms = confirmedDeviceRooms(routes, safe, countValue);
  const delegated = delegatedDrops(routes, safe, transcript, requirements);
  const tested = testedGroup(routes, requirements, safe, transcript);
  const independent = independentPulls(routes, requirements, safe, transcript);
  const recorded = { raw: transcript, safe, requirements };
  const scheduled = pullSchedule(routes, recorded);
  const pairedVisit = routes.length === 1 && splitPair(routes[0], recorded);
  const customer = customerPulls(transcript);
  const site = siteConfirmations(routes, requirements, safe, transcript, customer);
  const outlets = agreedOutlets(routes, requirements, safe, transcript);
  // Cancelling a previously discussed third cable does not revoke the
  // confirmed pair. Keep every other word for the usual withdrawal checks.
  const cancelled = cancellations(pairedVisit
    ? transcript.map(s => s.replace(/^(?:cancel|skip|omit) (?:the )?(?:third|3rd) (?:one|line|cable|wire)\b/i, ''))
    : outlets?.refusals.size ? transcript.map((s,i) => outlets.refusals.has(i) ? '' : s) : transcript, questions, routes);
  const handoff = networkHandoff(safe);
  let unsupported = false;
  for (const input of routes) {
    const { cites = [], ...r } = input;
    delete r.accessDetail;
    const q = r.evidence;
    const match = locate(q, transcript, cites);
    if (!match || q.length < 4 || [q, r.room, r.path].some((s) => restricted.test(s))) {
      questions.add(question);
      unsupported = true;
      continue;
    }
    const { index: sourceIndex, source } = match;
    const destinationRoom = routeRoom(r);
    const revoked =
      input.status === 'new' &&
      (customer.has(sourceIndex) ||
        withdrawnCommitment(input, sourceIndex, transcript, accepted.has(input), spokenRoom) ||
        cancelled(sourceIndex, r.room, match.end, r.endpoint) ||
        (destinationRoom !== r.room && cancelled(sourceIndex, destinationRoom, match.end, r.endpoint)));
    const relevant = requirements.filter(
      (v) =>
        v.role === 'dataWire' &&
        matchesRouteRoom(r, v.room) &&
        v.cites.some((n) => n > sourceIndex && n <= match.end + 1),
    );
    const requirement = relevant.length === 1 ? relevant[0] : undefined;
    const ids = cites.length ? cites : (requirement?.cites ?? []);
    const valid =
      ids.every((n) => !!safe[n - 1]) && (!ids.length || ids.some((n) => n > sourceIndex && n <= match.end + 1));
    const proof = valid ? [...new Set(ids)].sort((a, b) => a - b).map((n) => safe[n - 1]) : [];
    const bundle = valid && !restricted.test(source) && !conditionalLead(transcript, sourceIndex) && !revoked
      ? verifiedBundle(input, transcript, safe, sourceIndex, ids, requirement)
      : undefined;
    const list = listedRoute(source, r.room);
    // A favorable snippet cannot override a negation elsewhere in its own clause.
    const clause = allowedFuture(source.split(/[,;]|\b(?:but|and then|and)\b/i).find((s) => s.includes(q)) ?? source);
    // Keep the original quotation and all withdrawal checks intact. A
    // separate stock clause is not a count of packaging or a second line.
    let countsFrom = r.status === 'new' && !/\bcable box\b/i.test(q) ? q.replace(stockSource, '') : q;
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
        (!wiring.test(q) && !/\b(?:data|network) lines?\b/i.test(q)) ||
        delegatedRoute.test(source) ||
        deferred.test(clause) ||
        pastJob.test(clause) ||
        !newWork.test(q) ||
        uncertainWork.test(clause) ||
        unsafeContext(source) ||
        conditionalLead(transcript, sourceIndex) ||
        revoked ||
        nonPull.test(countsFrom) ||
        /\b(?:a|the|that|new) (?:cable|cat ?six) box\b/i.test(source)
      )
        r.status = 'unknown';
    }
    // A connector or inventory alone is not a reuse instruction. An
    // uncited reversal, including a private line, can veto positive proof.
    const looseLead =
      (input.endpoint === 'other' && (stereoLead.test(source) || proof.some((s) => stereoLead.test(s)))) ||
      (input.endpoint === 'speaker' && (speakerLead.test(source) || perSpeaker.test(source)));
    const installed = input.endpoint === 'speaker' && installedSpeakerAnchor(source);
    const inspected =
      input.status === 'reuse' && (installed || looseLead || pairInventory(input) || terminatedDrop(input));
    if (r.status === 'reuse' && (inspected || !/\b(?:reuse|reusing|existing|present|already|prewired|keep)\b/i.test(q)))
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
      if (valid && ['ap', 'camera', 'data'].includes(r.endpoint) &&
          !restricted.test(source) && !uncertainty.test(source) && !byOthers.test(countsFrom) &&
          /\b(?:pull|run|fish|route) (?:one|1|a) (?:new |dedicated )*(?:cat(?:egory)?[ -]?(?:six|[5-8][ae]?)|ethernet|(?:data|network) (?:line|cable|drop))\b/i.test(countsFrom) &&
          verifiedLocation(r.room, countsFrom) && !/\b(?:each|per|every|both|and|also|another|other|additional)\b/i.test(countsFrom) &&
          [...countsFrom.matchAll(cableCount)].length === 1) {
        recovered.locations = recovered.cablesPerLocation = 1;
      }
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
        if (!r.locations || !r.cablesPerLocation) r.status = 'unknown';
      }
    }
    if (r.status === 'new' && /\b(?:one|1) (?:wire|cable|drop|run) each[:,]\s/i.test(q)) r.status = 'unknown';
    if (outlets) {
      if (outlets.held || !valid || revoked || conditionalLead(transcript, sourceIndex)) {
        r.status = 'unknown';
        r.locations = r.cablesPerLocation = null;
      } else {
        r.endpoint = 'data';
        r.status = 'new';
        r.locations = input.locations;
        r.cablesPerLocation = input.cablesPerLocation;
        // Each physical outlet gets its own first pull. A double jack
        // only shares the pull within its own plate.
        r.path = '';
        delete r.provisional;
      }
    } else if (valid && !revoked && (independent.has(input) || scheduled || pairedVisit)) {
      r.status = 'new';
      r.locations = input.locations;
      r.cablesPerLocation = input.cablesPerLocation;
      // A shared cable bundle is one destination. Distinct stations with
      // individual first-pull budgets must never share the same trunk key.
      if (!pairedVisit) r.path = '';
    } else if (valid && tested.has(input)) {
      r.status = 'reuse';
      r.locations = r.cablesPerLocation = 1;
    } else if (bundle === null) {
      // A confirmed destination with conflicting responsibility or a
      // contested quantity must not fall back to a weaker nearby approval.
      r.status = 'unknown';
      r.locations = r.cablesPerLocation = null;
    } else if (bundle) {
      r.status = input.status;
      r.locations = bundle.locations;
      r.cablesPerLocation = bundle.cablesPerLocation;
      // "Together to each" groups cables at a destination, not every
      // destination in the room into a single pull.
      if ('distributed' in bundle && bundle.distributed) r.path = '';
    } else if (valid && !revoked && !conditionalLead(transcript, sourceIndex) && site.has(input)) {
      r.status = input.status;
      r.locations = input.locations;
      r.cablesPerLocation = input.cablesPerLocation;
      Object.assign(r, site.get(input));
    } else if (
      valid &&
      !restricted.test(source) &&
      !conditionalLead(transcript, sourceIndex) &&
      !revoked &&
      (r.status === 'unknown' || !r.locations || !r.cablesPerLocation)
    ) {
      const verified = delegated.has(input)
        ? { status: 'others' as const, locations: 1, cablesPerLocation: 1 }
        : inspected
          ? looseLead
            ? inspectedLead(input, match, safe, transcript)
            : input.endpoint === 'ap'
              ? inspectedDrop(input, match, safe, transcript, requirements)
              : inspectedPair(input, match, safe, transcript, installed)
          : walkthrough(input, match, safe, proof, requirement, accepted.has(input), list);
      if (
        verified &&
        (!('locations' in verified) ||
          ((!input.locations || input.locations === verified.locations) &&
            (!input.cablesPerLocation || input.cablesPerLocation === verified.cablesPerLocation)))
      ) {
        Object.assign(r, verified);
        if (list && r.status === 'new') named.set(r, list.key);
        const member = accepted.get(input);
        if (member && r.status === 'new') named.set(r, member);
        if (
          r.status === 'new' &&
          requirement?.state === 'include' &&
          ((r.endpoint === 'display' && !networkWords.test(q)) || r.endpoint === 'other') &&
          !/\b(?:hdmi|coax|alarm|contact)\b/i.test(q) &&
          (proof.some((s) => networkWords.test(s)) || /\bdouble outlets?\b/i.test(proof.join(' ')))
        )
          r.endpoint = 'data';
      }
    }
    const retained = r.status === 'unknown' && !outlets && !inspected && valid && !revoked && bundle !== null &&
      !restricted.test(source) && !conditionalLead(transcript, sourceIndex) &&
      inPlace(input, source, sourceIndex, safe, transcript, handoff);
    if (retained === 'local') continue;
    if (retained) {
      r.status = input.status;
      r.path = '';
      r.locations = r.cablesPerLocation = retained === 'single' ? 1 : null;
    }
    const member = deviceRooms.get(input);
    if (member && valid && !revoked && input.status==='new' && r.status==='new' && !conditionalLead(transcript, sourceIndex))
      named.set(r,member);
    if (!valid) questions.add(question);
    if (
      r.status === 'new' &&
      (r.cablesPerLocation ?? 0) > 1 &&
      /\b(?:separate pulls?|one (?:cable )?at a time|not together|different (?:paths?|routes?))\b/i.test(q)
    )
      r.status = 'unknown';
    const context = [q, ...proof];
    const pathConfirmed = pairedVisit || (r.status === 'new' && site.has(input) && r.cablesPerLocation === 2) ||
      shared.test(q) ||
      proof.some((s) => shared.test(s) && !reject(s) && /\b(?:path|pull|pulling|chase|conduit|route|riser)\b/i.test(s));
    if (
      r.path &&
      (!pathConfirmed ||
        context.some((s) =>
          /\b(?:not|never|cannot|can['’]t|do not) (?:pull )?(?:them )?together\b|\b(?:different|separate) (?:paths?|pulls?|routes?)\b/i.test(
            s,
          ),
        ))
    )
      r.path = '';
    if (r.status === 'new' && outlets?.joists.has(input)) {
      r.access = 'basement';
      r.accessDetail = 'open_joists';
    } else if (r.status === 'new' && valid && !revoked && r.locations === input.locations &&
        r.cablesPerLocation === input.cablesPerLocation && confirmedCrawlSpace(input, safe, transcript)) {
      r.access = 'basement';
      r.accessDetail = 'crawl_space';
    } else if ((bundle?.open || outlets?.open.has(input)) && input.access === 'open') {
      r.access = 'open';
    } else if (
      !context.some(
        (s) => access[r.access].test(s) && !/\?|\b(?:if|unless|maybe|sometimes|possibly|at our old)\b/i.test(s),
      ) ||
      (['attic', 'basement'].includes(r.access) && context.some((s) => access.blocked.test(s)))
    )
      r.access = 'unknown';
    if (!pairedVisit &&
      r.transition &&
      !/\b(?:wall.*ceiling|ceiling.*wall|between floors|upstairs|downstairs|through the floor|floor to floor|riser)\b/i.test(
        q,
      )
    )
      r.transition = false;
    if (r.status === 'new' && (pairedVisit || bundle?.cuts || (valid && openingMinutes(input, transcript, ids)))) {
      r.cuts = true;
    } else if (
      r.cuts &&
      (!/\b(?:cut\w*|access (?:holes?|openings?)|open (?:the )?drywall)\b/i.test(q) ||
        /\b(?:avoid|no|without) (?:any |drywall )?cuts?\w*/i.test(q))
    )
      r.cuts = false;
    // A reachable knee wall confirms access for moving existing coils
    // without establishing that this space is an attic.
    const reuse = valid && testedReuse(r,safe) && !input.locations && !input.cablesPerLocation;
    if (reuse) r.locations = r.cablesPerLocation = null;
    const retainedAccess = reuse ||
      r.status === 'reuse' && (site.has(input) ||
        (inspected && (input.access === 'finished' || (installed && input.access === 'attic'))));
    if (!retained && (
      r.status === 'unknown' ||
      r.locations !== input.locations ||
      r.cablesPerLocation !== input.cablesPerLocation ||
      (!((inspected || site.has(input)) && r.status === 'reuse') && (r.path !== input.path || r.transition !== input.transition)) ||
      (r.access !== input.access && !retainedAccess) ||
      r.cuts !== input.cuts
    ))
      questions.add(question);
    // A recap can label the same network outlet with its parent room
    // or a device suffix. Do not reuse a full count for a second charge.
    // Split schedules and separate AV leads retain their own evidence.
    const covers =
      requirement?.state === 'include' &&
      r.status === 'new' &&
      r.locations &&
      r.cablesPerLocation &&
      !named.has(r) &&
      (r.endpoint === 'data' || r.endpoint === 'display') &&
      !/\b(?:hdmi|coax|alarm|speaker|contact)\b/i.test(q) &&
      r.locations * r.cablesPerLocation === requirement.quantity
        ? requirement
        : undefined;
    // Independent, uncounted observations (for example, a receiver lead
    // and a speaker pair) may share a room. Counted routes still deduplicate.
    const observation = retained && !r.locations ? sourceIndex : null;
    const key = JSON.stringify([r.room.toLowerCase(), r.endpoint, r.status, r.path.toLowerCase(), observation]);
    // A display can have a network feed and a separate HDMI run, even
    // without a path name. Only two distinct, explicit cable types may
    // share this destination. A generic or mixed recap cannot add a pull.
    const previous = seen.get(key);
    const hdmi = /\bhdmi\b/i.test(q);
    const network = networkWords.test(q);
    const kind =
      r.status === 'new' && (r.endpoint === 'display' || r.endpoint === 'other') && hdmi !== network
        ? hdmi
          ? 'hdmi'
          : 'network'
        : '';
    if (
      (previous && (!kind || previous.has('') || previous.has(kind))) ||
      (covers && covered.has(covers)) ||
      (r.status === 'new' &&
        result.some(
          (v) =>
            v.status === 'new' &&
            (v.evidence.includes(q) || q.includes(v.evidence)) &&
            !(named.has(v) && named.has(r) && named.get(v) !== named.get(r)),
        ))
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
    seen.set(key, (previous ?? new Set<string>()).add(kind));
    if (covers) covered.add(covers);
    result.push(r);
  }
  const unique = result.filter(
    (r) =>
      r.status !== 'unknown' ||
      !result.some(
        (other) =>
          other.status !== 'unknown' &&
          sameRoom(other.room, r.room) &&
          other.endpoint === r.endpoint &&
          other.evidence === r.evidence &&
          (other.status !== 'new' || (other.locations && other.cablesPerLocation)),
      ),
  );
  return unsupported && !unique.some((r) => r.status === 'unknown') ? [...unique, unresolvedRoute()] : unique;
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
// Some readers include a wiring legend in a destination. "Wire" cannot
// establish which room is being discussed in a later phase. Keep the
// original label for material selection and explicit scope withdrawals.
const wireSuffix = new RegExp(
  '\\s+[-–—]\\s+(?:' +
    gauge +
    '|cat ?[5-8][ae]?)?\\s*(?:(?:speaker|alarm|contact|data|network|shade) )?(?:wires?|cables?|runs?|drops?)$',
  'i',
);
// A short interconnect and an in-wall signal path may both be labeled
// "HDMI" in the same room. Only ignore a change aimed at the lead alone.
function separatePatchLead(original: string, change: string) {
  return (
    /\bin[ -]wall hdmi\b/i.test(original) &&
    /\b(?:(?:short|patch|jumper) hdmi|hdmi (?:patch|jumper))\b/i.test(change) &&
    !/\b(?:in[ -]wall|through|run|pull|both|all|also|and|other)\b/i.test(change)
  );
}
function cancellations(transcript: string[], questions: Set<string>, routes: PrewireRoute[]) {
  const spoken = transcript.map(speech);
  const last = spoken.findLastIndex((s) =>
    /^(?:actually[, ]+|instead[, ]+)?(?:no (?:more |new )?|(?:cancel|skip|omit) (?:all |the )?)(?:wiring|cabling|drops|cables|pulls|runs)(?: at all| after all)?[.!]?$/i.test(
      s.trim(),
    ),
  );
  // A specific late reversal can follow a lengthy discussion in other rooms.
  // Only carry it back to the same named work, not every earlier drop.
  const changes = spoken.flatMap((text, at) => {
    if (uncertainWork.test(text) || !wiring.test(text)) return [];
    const explicit =
      withdrawal.test(text) || byOthers.test(text) || /\b(?:cancel|omit|skip|defer|reuse|drop the)\b/i.test(text);
    if (!explicit && !deferred.test(text)) return [];
    const namesCable =
      /\b(?:that|those|this|these|the|all|speaker|alarm|contact|data|network|shade|cat ?6) (?:wires?|cables?|wiring|drops?|runs?)\b/i.test(
        text,
      );
    return [{ text, at, room: spokenRoom(text), kind: endpoint(text), explicit: explicit || namesCable }];
  });
  // Respond to the end of a wiring commitment, not just its first sentence.
  // A short model excerpt can stop before the route and finishing details.
  // A change holds the affected work and prevents another inferred drop.
  function revised(index: number, room: string, end: number, kind: PrewireRoute['endpoint']) {
    if (!wiring.test(spoken[index]) || !newWork.test(spoken[index])) return false;
    if (index < last) { questions.add(changedWire); return true; }
    let i = end + 1;
    while (i < transcript.length && i <= end + 5 &&
      /^(?:(?:one|1|a) (?:dedicated )?(?:cable|run|drop) (?:per|to each|for each)|(?:these|those|both|they|the runs|the cables) (?:are |will be )?(?:all )?(?:separate|individual|independent|dedicated)|(?:(?:we|i)(?:['’]ll| will) |protech will )?(?:terminate|label|test|punch down|finish both ends))\b/i.test(spoken[i]) &&
      !withdrawal.test(spoken[i]) && !byOthers.test(spoken[i])) i++;
    // Bind the instruction to its own object. "Skip the TV and cancel
    // the runs" and "Cancel the runs but install a TV" change the same work.
    const reply = spokenMeasures(spoken[i] ?? '').split(/\s+(?:and|but) /).find(part => {
      if (nonPull.test(part) || /\bpower cables?\b/.test(part)) return false;
      const order = part.replace(/\b(?:hold off on|put off) /g, 'defer ').replace(/\b(?:both|\d+|home) /g, '');
      const pointer = /\b(?:those|these|them|that|both|it)(?: (?:instead|after all|for now|for us))?[.! ]*$/.test(part);
      return withdrawal.test(order) ||
        (byOthers.test(part) && (pointer || wiring.test(part))) ||
        (pointer && /\b(?:hold off|not now|put off|forget about|skip|cancel|(?:do not|don't) (?:do|pull|wire|run))\b/.test(part)) ||
        /\b(?:make (?:that|it)|change (?:that|it) to) \d+(?: (?:new |data |network )?(?:runs?|drops?|cables?))?[.! ]*$/.test(part);
    });
    if (!reply) return false;
    room ||= spokenRoom(spoken[index]);
    const place = spokenRoom(reply);
    const named = routes.filter(r => r.room && verifiedLocation(r.room, reply));
    if (named.length && !named.some(r => sameRoom(r.room, room))) return false;
    if (!named.length && place && room && !sameRoom(place, room)) return false;
    const object = endpoint(reply);
    if (!(object === 'other' || object === kind || (object === 'data' && ['camera','ap','other'].includes(kind)))) return false;
    questions.add(changedWire);
    return true;
  }
  return (index: number, room = '', end = index, kind = endpoint(spoken[index])) =>
    revised(index,room,end,kind) ||
    index < last ||
    changes.some((change) => {
      if (change.at <= index || separatePatchLead(spoken[index], change.text)) return false;
      const location = room || spokenRoom(spoken[index]);
      if (!location) return false;
      const destination = location.replace(wireSuffix, '');
      if (change.room) {
        if (!sameRoom(destination.replace(/ (?:ceiling|wall)$/i, ''), change.room) && !sameRoom(location, change.room))
          return false;
      } else if (!overlaps(change.explicit ? location : destination, change.text)) return false;
      const kind = endpoint(spoken[index]);
      return change.kind === kind || change.kind === 'other' || kind === 'other';
    }) ||
    spoken.slice(index + 1, index + 3).some((s) => {
      if (separatePatchLead(spoken[index], s)) return false;
      const destination = spokenRoom(s);
      const original = spokenRoom(spoken[index]) || room;
      if (destination && original && !sameRoom(destination, original) && wiring.test(s)) return false;
      // Declining a device, a finish or a cut does not undo an explicit
      // pull. A bare "no" or an objection to the wire still stops pricing.
      if (
        /^no (?:more |new |extra )?(?:cutouts?|access cuts?|holes?|speakers?|grilles?|amplifiers?|equipment|cameras?|devices?|hardware|mounts?)\b/i.test(
          s,
        ) &&
        !/\b(?:wires?|wiring|cabling|cables?|drops?|runs?|pulls?)\b/i.test(s)
      )
        return false;
      if (
        /\b(?:those|them|that|these|it)\b/i.test(s) &&
        (/\b(?:hold off|not now|not yet|put off|forget about|skip|cancel|don['’]t do)\b/i.test(s) ||
          (deferred.test(s) && /\b(?:pull|run|wire|do) (?:those|them|that|these|it)\b/i.test(s)))
      )
        return true;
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
  /\b(?:pre[ -]?wire|run (?:new )?(?:cable|wire) to|pull (?:new )?(?:wire|cable) to) (?:for )?(?:the )?(?:(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty) )?(?:new |ceiling |in[ -]wall )?(speakers?|access points?|aps?|waps?|cameras?|tvs?|televisions?|touchscreens?|shades?|curtains?|blinds?|drapes?)\b/i;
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
function confirmedRoute(original: string) {
  const text = allowedFuture(speech(original));
  if (
    !commitment.test(text) ||
    pastJob.test(text) ||
    deferred.test(text) ||
    uncertainty.test(text) ||
    nonPull.test(text) ||
    excluded.test(text) ||
    byOthers.test(text) ||
    uncertainWork.test(text) ||
    unsafeContext(text) ||
    !wiring.test(text) ||
    /\b(?:existing(?! (?:house|home)\b)|current|original|old|temporary|reuse|separate pulls?|not together|different (?:paths?|routes?)|to test|speed test|troubleshoot)\b/i.test(
      text,
    )
  )
    return;
  const devices = endpointWork.exec(text);
  if (!devices && !directWire.test(text)) return;
  const r = unresolvedRoute();
  r.status = 'new';
  r.evidence = original;
  r.room = spokenRoom(text);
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
  if (!second || /[?!]$/.test(first) || !commitment.test(speech(first))) return first;
  if (
    (/\b(?:run|pull|fish|pre[ -]?wire)(?: for)?[,.]?$/i.test(first) &&
      /^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|a|an)\b/i.test(second)) ||
    (/^(?:to|for|at) (?:each|every|the|a|one)\b/i.test(second) && wiring.test(first))
  ) {
    const joined = first.replace(/[,.]$/, '') + ' ' + second;
    if (joined.length <= 400) return joined;
  }
  return first;
}
// Use a bounded, physical destination only. Avoid turning a free-form
// transcript fragment into a room name or charging the same recap twice.
function spokenRoom(text: string) {
  const name = text.match(
    /\b(?:to|for|in|into|at)\s+(?:the |our |your |my )?((?:(?:front|rear|back|main|upstairs|downstairs|upper|lower|east|west|north|south|guest|primary|home|family|living|great|dining|media|utility|conference|training|break) )?(?:hall(?:way)?|office|room|study|library|kitchen|bedroom|garage|workshop|porch|patio|deck|loft|den|closet|counter|desk|studio|sunroom|lobby|landing|entry|foyer|TV|display))\b/i,
  )?.[1];
  return name?.replace(/\b[a-z]/g, (c) => c.toUpperCase()) ?? '';
}

// "One new cable for the player" can be a recap of a short, loose HDMI.
// Require an explicit order for the same source and a nearby statement
// that the connections stay together. Never clear a supplied route or a
// pull instruction, even if there is a short lead at one end.
function localLeadRecap(transcript: string[], index: number) {
  const text = speech(transcript[index]);
  const recap = /^(?:so[, ]+)?(?:just |only )?(?:the )?(?:one|1) new cable (for .+)$/i.exec(text);
  if (!recap) return false;
  const target = (s: string) =>
    /^for (?:the |your |our )?(apple(?: tv)?|roku|fire tv(?: stick)?|stream(?:er|ing (?:box|player))|(?:game )?console|xbox|playstation|blu[ -]?ray player)[.!]?$/i
      .exec(s.trim())?.[1]
      .toLowerCase()
      .replace(/^apple tv$/, 'apple');
  const source = target(recap[1]);
  if (!source) return false;
  const prior = transcript.slice(Math.max(0, index - 45), index).map(speech);
  const order = prior.findLastIndex((s) => /\bhdmi\b/i.test(s));
  if (order < 0 || target(prior[order].replace(/^.*?\bhdmi(?: (?:cable|cord|lead))? /i, '')) !== source) return false;
  const detail = spokenMeasures(prior[order]);
  if (
    !/\b(?:i|we)(?:'ll| will) (?:bring|provide|supply|include) (?:a |the )?(?:short|(?:1(?:\.5)?|2|3)[ -]?(?:m|met(?:er|re)s?)|[1-9][ -]?(?:ft|foot|feet))\b.{0,32}\bhdmi\b/.test(
      detail,
    ) ||
    uncertainty.test(detail) ||
    excluded.test(detail) ||
    pastJob.test(detail)
  )
    return false;
  const nearby = prior.slice(Math.max(order + 1, prior.length - 3));
  if (
    !nearby.some(
      (s) =>
        /(?:^|, )(?:(?:it['’]s |it is )?all|everything|(?:the |all )?connections)(?: (?:will )?(?:stay|be)| (?:are|is))? (?:all )?(?:right )?behind (?:the |this )?(?:tv|set|screen|television)[.!]?$/i.test(
          s,
        ) &&
        !uncertainty.test(s) &&
        !unsafeContext(s),
    )
  )
    return false;
  return ![...prior.slice(order), ...transcript.slice(index + 1, index + 3)].some(
    (s) => !s || buildingPath.test(s) || leadWithdrawal.test(s) || networkWords.test(s),
  );
}

export function completeRoutes(routes: PrewireRoute[], transcript: string[], questions: Set<string>) {
  const result = routes.slice();
  const cancelled = cancellations(transcript, questions, routes);
  // A later product-only correction inherits the routes, not every question.
  // Recheck withdrawn evidence before inferring work from the device list.
  for (const r of routes) {
    if (r.status !== 'unknown' || !r.evidence) continue;
    const match = locate(r.evidence, transcript, []);
    if (match && (wiring.test(match.source) || newWork.test(match.source)) && cancelled(match.index, r.room, match.end, r.endpoint))
      questions.add(changedWire);
  }
  const customer = customerPulls(transcript);
  // A second count for the same endpoint may be a correction. Hold
  // conflicting counts, deduplicate repeated instructions and avoid charging
  // a generic cable reference twice when a specific destination is known.
  const candidates = new Map<string, PrewireRoute | null>();
  const priced = routes.filter((r) => r.status === 'new' && r.locations && r.cablesPerLocation);
  let uncovered = false;
  for (let i = 0; i < transcript.length; i++) {
    const text = instructionAt(transcript, i);
    if (customer.has(i) || openingInstruction(transcript[i])) continue;
    const excerpt = text === transcript[i] ? text : transcript[i] + ' ' + transcript[i + 1];
    if (!text || excerpt.length > 400) continue;
    const matching = routes.filter((r) => r.evidence && (excerpt.includes(r.evidence) || r.evidence.includes(excerpt)));
    if (matching.some((r) => r.status !== 'new' || (r.locations && r.cablesPerLocation))) continue;
    const phrase = allowedFuture(speech(text));
    // The first sentence of an already verified multi-sentence pull can
    // carry a speaker prefix outside the excerpt. Do not count it again.
    if (priced.some(r=>r.evidence && speech(text).length>10 && r.evidence.startsWith(speech(text)) &&
      /^\w+:/.test(text) && transcript.slice(i,i+6).join(' ').includes(r.evidence))) continue;
    if (negativeList(speech(text),routes)) continue;
    if (/^(?:those|these) are the only (?:devices|locations|rooms) we(?:['’]re| are) (?:running|pulling) new cable to[.!]?$/i.test(speech(text)) &&
        priced.length && priced.every(r=>r.endpoint==='ap'||r.endpoint==='camera') &&
        transcript.slice(i+1,i+7).some(s=>priced.every(r=>r.evidence.includes(speech(s)) && newWork.test(s) && wiring.test(s)))) continue;
    // A later promise to finish the same two runs is not another route.
    // Only suppress an unnumbered reference to one recent, priced pair.
    if (
      priced.length === 1 &&
      priced[0].locations === 1 &&
      priced[0].cablesPerLocation === 2 &&
      priced[0].evidence &&
      pairedPull.test(phrase) &&
      !spokenRoom(phrase) &&
      /\b(?:test|terminate|label) both (?:runs?|ends?|cables?)\b/i.test(phrase) &&
      !/\b(?:extra|more|other|additional|another|instead|different|also|separate|new)\b/i.test(phrase) &&
      ![...phrase.matchAll(cableCount)].length &&
      transcript.slice(Math.max(0, i - 12), i).some((s) => s.includes(priced[0].evidence))
    )
      continue;
    if (
      !wiring.test(phrase) ||
      excluded.test(phrase) ||
      byOthers.test(phrase) ||
      delegatedRoute.test(phrase) ||
      /^pre[ -]?wir\w* only\b/i.test(phrase)
    )
      continue;
    if (conditionalLead(transcript, i) || (commitment.test(phrase) && cancelled(i, matching[0]?.room))) {
      if (commitment.test(phrase)) uncovered = true;
      continue;
    }
    const candidate = confirmedRoute(text);
    if (candidate) {
      candidate.evidence = excerpt;
      const previous = matching.find((r) => r.status === 'new' || r.status === 'unknown');
      if (previous) {
        if (
          (previous.locations && previous.locations !== candidate.locations) ||
          (previous.cablesPerLocation && previous.cablesPerLocation !== candidate.cablesPerLocation)
        )
          continue;
        candidate.room = previous.room;
      }
      const place = candidate.room.toLowerCase();
      // A conflicting replacement cannot become a provisional addition
      // just because its inventory quote and the pull occur in different turns.
      if (
        routes.some(
          (r) =>
            r.status === 'unknown' &&
            (!place || overlaps(place, r.room)) &&
            ((pairInventory(r) &&
              (candidate.endpoint === r.endpoint ||
                (candidate.endpoint === 'other' && (r.endpoint === 'display' || !/\bhdmi\b/i.test(phrase))))) ||
              (terminatedDrop(r) &&
                (candidate.endpoint === 'ap' ||
                  candidate.endpoint === 'data' ||
                  (candidate.endpoint === 'other' && !/\b(?:hdmi|alarm|speaker|coax|shades?)\b/i.test(phrase))))),
        )
      )
        continue;
      // A provider row does not settle an explicit contradictory recap.
      // Hold both until the destination and final count are reconciled.
      const conflict = priced.find(
        (r) =>
          place &&
          sameRoom(r.room, place) &&
          endpoint(r.evidence) === candidate.endpoint &&
          sameRoom(spokenRoom(r.evidence), place) &&
          (r.locations !== candidate.locations || r.cablesPerLocation !== candidate.cablesPerLocation),
      );
      if (conflict) {
        const idx = result.indexOf(conflict);
        if (idx >= 0) result[idx] = { ...conflict, status: 'unknown', locations: null, cablesPerLocation: null };
        questions.add(question);
        continue;
      }
      // Only supplement an already-priced route with a distinct, directly
      // stated destination. A general total may already include this work.
      if (
        priced.some(
          (r) =>
            !place ||
            !r.room ||
            sameRoom(r.room, place) ||
            // "The TV" is not a second room when the reader already
            // supplied the room name for that display connection.
            (r.endpoint === 'display' && /^(?:tv|display)$/.test(place)) ||
            overlaps(r.room, place) ||
            (!spokenRoom(r.evidence) && !overlaps(r.room, r.evidence)),
        )
      ) {
        uncovered = true;
        continue;
      }
      const key = candidate.endpoint + ':' + place;
      const existing = candidates.get(key);
      if (existing === undefined) candidates.set(key, candidate);
      else if (existing && existing.evidence.toLowerCase() !== text.toLowerCase()) {
        uncovered = true;
        if (existing.locations !== candidate.locations || existing.cablesPerLocation !== candidate.cablesPerLocation)
          candidates.set(key, null);
      }
      continue;
    }
    // Vacant patch-panel positions are capacity at the common end,
    // not another pull. Keep any actual pull in the same sentence.
    const remaining = priced.length && /\b(?:patch )?panel\b/i.test(text)
      ? text.replace(/\b(?:available|free|open) for (?:the |these |those )?new (?:data |network )?cables\b/gi, '')
      : text;
    if (
      !matching.length &&
      !/\b(?:you can|one can|could|would|typically|for example|like,? take|take .* out of)\b/i.test(text) &&
      !uncertainWork.test(text) &&
      !unsafeContext(text) &&
      !nonPull.test(text) &&
      /\b(?:(?:pull(?:ing)?|run(?:ning)?|fish(?:ing)?)\b.{0,40}\b(?:drops?|cables?|lines?|wires?|coax|ethernet|cat ?(?:[5-8]|six))|pre[ -]?wir(?:e|ing)|new (?:network |data )?(?:drops?|cables?|wiring))\b/i.test(
        remaining,
      ) &&
      !/\b(?:already|existing|previously|currently|we used to|was|were|had|has been|ran)\b/i.test(text) &&
      !localLeadRecap(transcript, i)
    )
      uncovered = true;
  }
  const specific = [...candidates.values()].some((v) => v && v.endpoint !== 'data' && v.endpoint !== 'other');
  for (const c of candidates.values()) {
    if (!c) continue;
    const dedicatedShade = c.endpoint === 'other' && /\b(?:shades?|curtains?|blinds?|drapes?)\b/i.test(c.evidence);
    const named = [...candidates.values()].some((v) => v?.room && v.endpoint === c.endpoint);
    if (
      !c.room &&
      (named ||
        (c.endpoint === 'other' && !dedicatedShade && candidates.size > 1) ||
        (c.endpoint === 'data' && specific))
    ) {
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
