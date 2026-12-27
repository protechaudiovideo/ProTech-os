import type { PrewireRoute } from '@shared/schema/consultations';
import { excerpts } from './openai-draft';
import { spokenMeasures } from './installation-ownership';

const numbers = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const token = '(?:[1-9]\\d{0,2}|' + numbers.slice(1).join('|') + ')';
const amount = (word: string) => Number(word) || numbers.indexOf(word.toLowerCase());
const count = new RegExp(
  '\\b(' +
    token +
    ') (?:new |dedicated )?(?:cat(?:egory)?[ -]?(?:[5-8][ae]?|six)|ethernet|network|data) (?:cables?|lines?|runs?|wires?|drops?)\\b',
  'gi',
);
const correction = new RegExp(
  '\\b(?:make (?:it|that)|change (?:that|it|the count) to|(?:(?:go |cut )?(?:down|up)|reduce|increase) to|(?:only|just)(?: (?:do|pull|run|need|want))?) (' +
    token +
    ')(?! (?:box(?:es)?|reels?|spools?|feet|ft)\\b)\\b|\\b(' +
    token +
    ') (?:instead|after all)\\b',
  'i',
);
const uncertain =
  /\?|\b(?:if|unless|maybe|may|might|can|could|would|should|probably|optional|option|later|future|example|previous|old|already|reuse|existing|never|without|not|no|don['’]t|can['’]t|won['’]t|skip|avoid|cancel|defer|or|roughly|about|approximately|at least)\b/i;
const split =
  /\b(?:(?:different|separate|multiple) (?:paths?|routes?|pulls?|destinations?)|one at a time|not (?:together|at once)|split (?:it|them|the bundle)|branch(?:ing)? off)\b/i;
const shared =
  /\b(?:(?:same|one|single|shared) (?:route|path|pull|bundle|conduit)|(?:run|pull)(?:ing)? (?:them |those |these |both |all )*together|together in (?:one|a single) pull)\b/i;
const crew = /\b(?:pro[ -]?tech|we|(?:our|your) (?:crew|team|people|guys|installers|techs))/.source;
const other = /\b(?:electrician|builder|contractor|owner|homeowner|other trade)/.source;
const active = /(?:['’]ll| will| shall| are going to| is going to| is| are)? (?:only |just )?/.source;
const pulling =
  /(?:pulls?|pulling|runs?|running|fish|fishes|fishing)(?: and (?:secure|support|fasten)s?)? /.source +
  '(?:' +
  /(?:it|them|these|those|all|both|the (?:bundle|group|cables|lines|wires))\b/.source +
  '|' +
  count.source +
  ')';
const installer = new RegExp(crew + active + pulling, 'i');
const trade = new RegExp(other + active + pulling, 'i');
const theirFinish = new RegExp(
  other +
    '(?: already| will also| also| has| is| will| to| has already)? (?:terminat|finish|label|test|trim out)\\w*\\b',
  'i',
);
const finish = new RegExp(
  crew + active + /(?:come (?:in|back) to )?(?:finish|terminate|trim out) (?:both|each|the two) ends?\b/.source,
  'i',
);
const confirm =
  /^(?:right|correct|sound good|does that sound good|is that (?:right|correct|okay|ok)|(?:is that|that['’]s) what you want(?: on (?:the|our|your) (?:quote|estimate))?)\?$/i;
const approval =
  /^(?:yes|yeah|correct|right|exactly|agreed|approved|go ahead|do it|please do|that['’]s right)(?:[.!]|,? (?:please|do that|go ahead)[.!]?)?$/i;
const speaker = /^(?:[\p{L}'’-]+(?: [\p{L}'’-]+)?|Speaker\s*\d+)\s*:\s*/u;
const voice = (s: string) => speaker.exec(s)?.[0].trim().toLowerCase();
const plain = (s: string) => s.replace(speaker, '').trim();
const installerVoice = (s: string) => /^(?:ben|installer|protech|technician|estimator)\b/i.test(s);
const lastVoice = (sentences: string[], index: number) =>
  sentences.slice(0, index + 1).reverse().find((s) => voice(s)) ?? '';
const key = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const passedFeed = /\b(?:cat(?:egory)?[ -]?(?:six|[5-8][ae]?)|ethernet|network|data) (?:lines?|cables?|runs?|drops?|feeds?) (?:have |has |both |all )?(?:passed|tested (?:fine|good|ok|working|successfully))\b/i;

// A stock source describes where the piece comes from. Neither the
// package nor the wire on it counts as an additional pull or a new box.
export const stockSource = new RegExp(
  /\b(?:using|with|off(?: of)?|from|out of) (?:the )?(?:(?:one|1|rest|remainder) of )?/.source +
  '(?:' + /(?:cable|wire|cat[ -]?6a?) (?:that )?(?:i|we|you) (?:already )?have (?:left )?(?:on|in) (?:my|our|your|the)/.source + '|' +
  /my|our|your|their|(?:customer|owner|client)['’]s|(?:owner|customer|client)[ -](?:supplied|provided)/.source + ') ' +
  /(?:(?:own|leftover|remaining|open|bulk|cat[ -]?6a?|wire|cable|shop|truck|van) )*(?:spools?|box(?:es)?|reels?|rolls?|stock|cable|wire|cat[ -]?6a?)\b/.source,
  'i',
);

// A passed, already terminated line has neither a pull nor any end work.
// The count must describe the leads themselves, not the number of devices.
const tested = new RegExp(
  '\\b(both|' + token + ') (?:already )?terminated (camera|access point|ap) (?:lines|cables|drops|runs) ' +
    '(?:have |both )?passed(?: (?:the )?test(?:ing)?)?[, ]+(?:so )?(?:nothing new to (?:run|pull)|no new (?:runs|cables|pulls|lines)(?: needed)?)\\b',
  'i',
);
export function testedFeeds(s: string, endpoint: PrewireRoute['endpoint']) {
  const match = tested.exec(s);
  if (!match || (match[2].toLowerCase() === 'camera' ? 'camera' : 'ap') !== endpoint ||
      /\?|\b(?:if|unless|not|never|maybe|might|previously|last time|failed|except|but|instead)\b/i.test(s)) return 0;
  return /^both$/i.test(match[1]) ? 2 : amount(match[1]);
}

// This is a time instruction, never a second cable request.
export function openingInstruction(s: string) {
  const text = spokenMeasures(plain(s));
  const ordered = /^(?:add|allow|include|budget) (\d{1,3}) (?:minutes? of crew (?:labor|time)|crew minutes?) (?:for|to) (?:making|make|cutting|cut) (?:both|2) access (?:openings|holes|cuts) (?:together|in total),? (?:separate from|in addition to|on top of) (?:the )?(?:running|pulling|routing|pull)(?: and (?:finishing|terminating))?(?: the cable)?[.!]?$/i.exec(text);
  return ordered && Number(ordered[1]) <= 120 ? Number(ordered[1]) : 0;
}

// A route through finished surfaces is already priced for that access.
// A separate cut budget needs an approved opening, a single named pull
// and a combined, installer-stated increment. Never price patch or paint.
export function openingMinutes(
  route: Pick<PrewireRoute, 'room' | 'endpoint' | 'status' | 'locations' | 'cuts'> & { evidence?: string },
  raw: string[], cites?: number[],
) {
  if (!route.cuts || !route.evidence || !route.room || route.endpoint !== 'data' ||
      route.status !== 'new' || route.locations !== 1 || !key(route.evidence).includes(key(route.room))) return 0;
  const first = route.evidence.split(/(?<=[.!?])\s+/)[0];
  const at = raw.findIndex((s) => s.includes(first));
  const allowed = (i: number) => !!raw[i] && (!cites || cites.includes(i + 1)) && excerpts(raw[i]).length === 1;
  if (at < 0 || !allowed(at) || !installerVoice(lastVoice(raw, at)) ||
      !raw.slice(at, at + 4).join(' ').includes(route.evidence) ||
      raw.slice(at + 1).some((s) => s.includes(first))) return 0;
  const begin = Math.max(0, at - 12);
  const authorized = raw.slice(begin, at).findIndex((q, j) => {
    const i = begin + j;
    const before = raw[i - 1] ?? '';
    const response = raw[i + 1] ?? '';
    return /\b(?:okay|good|fine|ok|approve)\b.{0,25}\b(?:two|both|2) (?:access )?(?:cuts|openings|holes)\?/i.test(q) &&
      allowed(i - 1) && allowed(i) && allowed(i + 1) && installerVoice(lastVoice(raw, i - 1)) &&
      /\b(?:we['’]ll|we will|we need to|protech will)\b.{0,28}\b(?:cut|make)\b.*\b(?:opening|hole|openings|holes)\b/i.test(before) &&
      !uncertain.test(before) && !!voice(response) && !installerVoice(response) && approval.test(plain(response));
  });
  if (authorized < 0) return 0;
  const minutes: number[] = [];
  for (const [i, s] of raw.entries()) {
    if (i < begin + authorized + 2) continue;
    if (/\b(?:cancel|skip|forget|hold off|scratch that|instead|no longer|do not|don['’]t|not approved|by others|no)\b/i.test(s) &&
        /\b(?:that|them|those|it|everything|access|cuts?|holes?|openings?|minutes?|crew|labor)\b/i.test(s)) return 0;
    if (!/\b(?:openings?|holes?|cuts?)\b/i.test(s)) continue;
    if (/\b(?:electrician|owner|painter|builder|contractor|client) (?:will|is|to|can) (?:cut|open|make|do|handle|take care of)\b/i.test(s)) return 0;
    if (!/\b(?:minutes?|hours?|mins?|hrs?)\b/i.test(s)) continue;
    if (i <= at || i > at + 10 || !allowed(i) || !installerVoice(lastVoice(raw, i))) return 0;
    const ordered = openingInstruction(s);
    if (!ordered) return 0;
    minutes.push(ordered);
  }
  return minutes.length === 1 ? minutes[0] : 0;
}
const clientClaim =
  /^(?:owner|homeowner|client|customer|builder|electrician):.{0,90}\b(?:we|our (?:team|crew|people|guys|installers|techs))\b/i;
const pullOnly =
  /\b(?:(?:just|only) (?:pull|run|fish)(?:s|es|ing|ning)?|(?:pull|wiring|cabling) only|leave (?:the )?(?:ends|wires|cables) (?:loose|unfinished|unterminated))\b/i;

// A quoted origin and a single named destination can come before the
// installer describes the common pull. Consent may follow an access check,
// but must name this wiring work, not a "yes" to an unrelated question.
function orderedBundle(
  route: PrewireRoute, raw: string[], safe: string[], start: number, cites: number[],
  requirement?: { state: string; quantity: number | null },
) {
  const source = plain(safe[start]);
  if (route.status !== 'new' || route.endpoint !== 'data' || !/^quote /i.test(source)) return;
  const [bundle, extra] = source.matchAll(count);
  if (!bundle || extra || !route.evidence.includes(bundle[0])) return;
  const end = source.slice(bundle.index! + bundle[0].length);
  const destination = /^ from (?:the |this )?(?:[\w-]+ ){0,3}(?:closet|cabinet|panel|rack) to (?:the )?(?:one |single )([\w -]+?)(?: location| opening)?[.!]?$/i.exec(end);
  if (!destination || key(destination[1]) !== key(route.room) || /\b(?:and|or|each)\b/i.test(end)) return;
  const n = amount(bundle[1]);
  if (n < 2) return;
  if (!requirement || requirement.state !== 'include' || requirement.quantity !== n ||
      route.locations !== 1 || route.cablesPerLocation !== n || uncertain.test(source) ||
      key(source.slice(0, bundle.index)) !== 'quote' || !installerVoice(lastVoice(raw, start))) return null;
  const pull = safe[start + 1] ?? '';
  const ends = safe[start + 2] ?? '';
  const number = /\b(?:we['’]re|we are|we['’]ll|we will|protech will) (?:pull(?:ing)?|run(?:ning)?) (?:all )?(\w+) together\b/i.exec(pull);
  if (!number || amount(number[1]) !== n || !shared.test(pull) || !finish.test(ends) ||
      !/\blabel\w*\b/i.test(ends) || !/\btest\w*\b/i.test(ends) ||
      [source, pull, ends].some((s, i) => !cites.includes(start + i + 1) || uncertain.test(s) || clientClaim.test(s)))
    return null;
  const agreement = safe.slice(start + 3, start + 13).some((s, i) =>
    cites.includes(start + i + 4) && !installerVoice(lastVoice(raw, start + i + 3)) &&
    /^go ahead with (?:the |that )?(?:wiring|cabling|cable) (?:quote|work|estimate)[.!]?$/i.test(plain(s)),
  );
  const later = raw.slice(start + 1).filter((s) =>
    !/^(?:no,? )?(?:it['’]s |the (?:path|route) is )?(?:wide )?open[.!]?$/i.test(plain(s)),
  );
  if (!agreement || reversed(later, route, n) ||
      later.some((s) => [...s.matchAll(count)].length || /\b(?:cancel|hold off|forget|skip|omit|withdraw)\b/i.test(s)))
    return null;
  return { locations: 1, cablesPerLocation: n, open: false, cuts: false };
}

// Match the actual end of a single run. A shared tray by itself can serve
// several destinations, and an order quantity can include unopened stock.
function destination(sentence: string) {
  const matches = [...sentence.matchAll(count)];
  if (matches.length !== 1) return;
  const tail = sentence.slice(matches[0].index! + matches[0][0].length);
  const place = tail.match(
    /^(?: (?:in )?total)? (?:to|into|at|behind|for) (?:the |that |this |a )?(?:same |one |single )?([\w -]+?)(?=[.,;!?]|$| (?:from|together|in one pull)\b)/i,
  )?.[1];
  if (
    !place ||
    !/\b(?:desk|register|counter|station|workstation|terminal|panel|opening|plate|box|position|outlet|location|kiosk|cabinet|rack|console|display|tv|jack|printer|computer)$/i.test(
      place,
    )
  )
    return;
  return { room: key(place), count: amount(matches[0][1]), phrase: matches[0][0] };
}

function destinationCount(route: PrewireRoute, sentence: string) {
  if (route.endpoint !== 'data' || !['new', 'others'].includes(route.status)) return;
  const dest = destination(sentence);
  if (dest?.room === key(route.room) && route.evidence.includes(dest.phrase)) return dest.count;
}

// Vetoes also apply to uncited later changes. Do not replace a contested
// quantity with either the earlier reading or a newly guessed count.
function reversed(sentences: string[], route: PrewireRoute, n: number) {
  const delegated = route.status === 'others';
  const room = key(route.room);
  let here = true;
  return sentences.some((s) => {
    const target = destination(s);
    if (target) here = target.room === room;
    if (!here && !key(s).includes(room) && !/\b(?:cancel|skip|omit|drop|remove) all\b/i.test(s)) return false;
    const change = correction.exec(s);
    if (change && amount(change[1] ?? change[2]) !== n) return true;
    if ([...s.matchAll(count)].some((m) => amount(m[1]) !== n)) return true;
    if (split.test(s) || (delegated ? installer : trade).test(s) || theirFinish.test(s)) return true;
    if (!delegated && (pullOnly.test(s) || /\btake (?:the )?(?:pull|wiring|cabling) off\b/i.test(s))) return true;
    return (
      /\b(?:skip|stop|hold off|cancel|remove|drop|omit|decline|exclude|defer|forget|reuse|later|wait until|next (?:year|phase|month)|not now|no longer|no|don['’]t|do not|won['’]t|already (?:wired|pulled|run|terminated|finished))\b/i.test(
        s,
      ) &&
      /\b(?:those|them|that|it|everything|all|wire|wiring|cabling|cables?|drops?|lines?|runs?|pull\w*|finish\w*|terminat\w*|ends?|test\w*|label\w*)\b/i.test(
        s,
      )
    );
  });
}

// Approval has to answer the actual trade assignment. Never use an earlier
// "yes" to a different question, or jump over another subject to find one.
function handoff(sentences: string[], delegated: boolean, cited: (i: number) => boolean) {
  const owner = delegated ? trade : installer;
  for (let i = 0; i < sentences.length; i++) {
    const line = sentences[i];
    if (!cited(i) || !owner.test(line) || uncertain.test(line) || clientClaim.test(line)) continue;
    let j = i + 1;
    let completion = line;
    if (
      delegated &&
      finish.test(sentences[j] ?? '') &&
      cited(j) &&
      !uncertain.test(sentences[j]) &&
      !clientClaim.test(sentences[j])
    ) {
      completion = sentences[j++];
    }
    if (confirm.test(plain(sentences[j] ?? ''))) j++;
    const response = sentences[j];
    if (
      !response ||
      !cited(j) ||
      !approval.test(plain(response)) ||
      (voice(response) && voice(response) === voice(line))
    )
      continue;
    return {
      finish:
        delegated && finish.test(completion) && /\blabel\w*\b/i.test(completion) && /\btest\w*\b/i.test(completion),
    };
  }
}

function decision(route: PrewireRoute, sentences: string[], index: number, n: number, cites?: number[]) {
  const delegated = route.status === 'others';
  const first = sentences[index];
  const rest = sentences.slice(index + 1);
  if (
    uncertain.test(first) ||
    /\b(?:each|every|per|between|plus|extra|additional|spare|boxes?|feet|ft)\b|\d\s*[-–]\s*\d/i.test(first) ||
    (route.locations && route.locations !== 1) ||
    (route.cablesPerLocation && route.cablesPerLocation !== n) ||
    (delegated ? installer : trade).test(first) ||
    reversed(rest, route, n)
  )
    return;
  // An unqualified "we pull it" or "same path" cannot be borrowed
  // from the next bundle. Vetoes above still see the entire transcript.
  const next = sentences.slice(index, index + 21);
  const boundary = next.findIndex(
    (s, i) =>
      i > 0 &&
      ([...s.matchAll(count)].length > 0 || /\b(?:coax|hdmi|fiber|speaker (?:wire|cable)|power feed)\b/i.test(s)),
  );
  const local = boundary < 0 ? next : next.slice(0, boundary);
  const cited = (i: number) => (cites ? cites.includes(index + i + 1) : excerpts(local[i]).length === 1);
  // Finish-only work does not depend on how another trade chose to pull.
  if (!cited(0) || (!delegated && n > 1 && !local.some((s, i) => cited(i) && shared.test(s) && !uncertain.test(s))))
    return;
  return handoff(local, delegated, cited);
}

// A count *per* outlet is different from the total and from a number
// of boxes. Price all pulls, but only the data conductors consume Cat stock.
export function distributedPull(source: string) {
  const text = spokenMeasures(plain(source));
  const order = /^(?:please )?(?:run|pull|fish) (.+?) (?:to |for |at )?each (?:of )?(?:the )?([1-9]\d{0,2}) (?:future )?(desk|workstation|outlet|tv|television|display|speaker|camera|access point|ap)s?(?: locations?| positions?| spots?)? (?:in|at) (?:the )?([\w -]+?)(?: too| as well)?[.!]?$/.exec(text);
  if (!order || uncertain.test(order[4]) || /\b(?:and|instead|next|except|only|by|plus|later)\b/.test(order[4])) return;
  const endpoint = /^(?:tv|television|display)$/.test(order[3]) ? 'display' :
    /^(?:ap|access point)$/.test(order[3]) ? 'ap' :
    order[3] === 'camera' || order[3] === 'speaker' ? order[3] : 'data';
  let total = 0, data = 0;
  for (const part of order[1].replace(/ together$/, '').split(/ (?:and|plus) /)) {
    const line = /^([1-9]\d?) (?:new |dedicated )?(?:blue |white |black )?(cat[ -]?[5-8][ea]?|ethernet|data|rg[ -]?6|coax(?:ial)?|(?:(?:12|14|16|18)[/-][24] )?speaker)(?: cables?| wires?| lines?| runs?| drops?)?$/.exec(part);
    if (!line || line[2].endsWith('speaker') !== (endpoint === 'speaker')) return;
    total += Number(line[1]);
    if (/^(?:cat|ethernet|data)/.test(line[2])) data += Number(line[1]);
  }
  if (!data && endpoint !== 'speaker') return;
  return { room:key(order[4]), locations:Number(order[2]), cablesPerLocation:total, data, endpoint };
}

// An approved route may be described over several turns. Restrict this
// recovery to a cited, named, single destination and corroborating scope.
// Return undefined for other kinds of evidence. Null means this reading
// matches the pattern but lacks support and must stay on hold.
export function verifiedBundle(
  route: PrewireRoute,
  sentences: string[],
  safe: string[],
  index: number,
  cites: number[],
  requirement?: { state: string; quantity: number | null },
) {
  const group = route.status === 'new' && plain(route.evidence) === plain(safe[index]) && distributedPull(safe[index]);
  if (group && cites.includes(index + 1)) {
    const {room,locations,cablesPerLocation,endpoint} = group;
    if (room !== key(route.room) || endpoint !== route.endpoint ||
        route.locations !== locations || route.cablesPerLocation !== cablesPerLocation ||
        (requirement && (requirement.state !== 'include' || requirement.quantity && requirement.quantity !== group.data * locations)) ||
        sentences.slice(index + 1).some(s => correction.test(s) || trade.test(s) ||
          /\b(?:cancel|omit|remove|skip|scratch|drop|no longer|do not|don't|instead|already (?:wired|pulled))\b/i.test(s) &&
          /\b(?:that|those|it|them|all|everything|wire|wiring|cables?|lines?|drops?|runs?)\b/i.test(s))) return null;
    return { locations, cablesPerLocation, open:false, cuts:false, distributed:true };
  }
  const ordered = orderedBundle(route, sentences, safe, index, cites, requirement);
  if (ordered !== undefined) return ordered;
  const n = destinationCount(route, sentences[index]);
  if (!n || !cites.length || !requirement || !cites.includes(index + 1)) return;
  // Keep explicit installation commands on the existing single-quote path.
  if (
    route.status === 'new' &&
    /^(?:please |let['’]s |we(?:['’]ll| will) )?(?:pull|run|fish|install|add)\b/i.test(plain(sentences[index]))
  )
    return;
  if (
    requirement.quantity !== n ||
    requirement.state !== (route.status === 'others' ? 'others' : 'include') ||
    !decision(route, sentences, index, n, cites)
  )
    return null;
  let start = index,
    end = index + 1;
  while (start > Math.max(0, index - 20) && !destination(sentences[start - 1])) start--;
  while (end < Math.min(sentences.length, index + 5) && !destination(sentences[end])) end++;
  const nearby = safe.slice(start, end);
  const cited = nearby.map((s, i) => (cites.includes(start + i + 1) ? s : ''));
  const open =
    cited.some(
      (s, i) =>
        /\bopen (?:ceiling|tray|framing)\b/i.test(s) &&
        !uncertain.test(s) &&
        nearby
          .slice(Math.max(0, i - 3), i + 4)
          .some(
            (v) =>
              /\b(?:(?:entire|whole|full) (?:length of (?:the |this )?)?(?:route|path|run|tray|ceiling)|all the way|end to end)\b/i.test(
                v,
              ) && !uncertain.test(v),
          ),
    ) &&
    !sentences
      .slice(start, end)
      .some((s) =>
        /\b(?:blocked|inaccessible|finished|closed|plaster|drywall|no access|can['’]t (?:reach|access))\b/i.test(s),
      );
  const cuts =
    cited.some(
      (s) =>
        /\b(?:access (?:cuts?|holes?|openings?)|cut (?:an? |the )?(?:hole|opening))\b/i.test(s) && !uncertain.test(s),
    ) &&
    cited.some(
      (s) =>
        /\b(?:(?:clear|approved|allowed|okay|ok) to (?:make|cut)|go ahead (?:and |with )?(?:make|cut)|please (?:make|cut))\b.*\b(?:openings?|cuts?|holes?)\b/i.test(
          s,
        ) && !uncertain.test(s),
    ) &&
    !sentences
      .slice(start)
      .some((s) => /\b(?:no|avoid|skip|cancel|don['’]t|do not)\b.*\b(?:cut|cuts|holes?|openings?)\b/i.test(s));
  return { locations: 1, cablesPerLocation: n, open, cuts };
}

// Recheck the handoff independently when pricing a saved reading. "Others"
// by itself never charges a pull, termination, or any other work.
export function verifiedFinish(route: PrewireRoute, transcript: string): boolean {
  if (route.status !== 'others' || !route.evidence || route.locations !== 1 || !route.cablesPerLocation) return false;
  const sentences = transcript
    .replace(/^\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?\s*/gm, '')
    .split(/\r?\n|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const parts = route.evidence.split(/(?<=[.!?])\s+/);
  const indices = sentences.flatMap((s, i) =>
    s.includes(parts[0]) &&
    sentences
      .slice(i, i + parts.length)
      .join(' ')
      .includes(route.evidence)
      ? [i]
      : [],
  );
  if (indices.length !== 1) return false;
  const n = destinationCount(route, sentences[indices[0]]);
  return n === route.cablesPerLocation && !!decision(route, sentences, indices[0], n)?.finish;
}
