import { spokenMeasures } from './installation-ownership';
import type { EstimateReport } from '@shared/estimating';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';

type Reading = PrewireRoute & { cites?: number[] };
const roomKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(?:at|in|the)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const seller = /^(?:ben(?:jamin)?(?: longjohn)?|installer|pro\s?tech(?: av)?|integrator|technician):/i;
// Numbered voices do not identify the installer. Require the company
// to take responsibility in this sentence, never by a previous turn.
const company = '(?:we at )?pro[ -]?tech(?: audio (?:and|&) video)?';
const pullBy = new RegExp("\\b(?:(?:we|i)(?:['’]ll| will)|" + company + " will) (?:run|pull|install)\\b", 'i');
const directPull = new RegExp('^' + company + ' will (?:run|pull|install) (?:\\w+ )?(?:new |dedicated |separate )*(?:cat[ -]?(?:6a?|six)|data|ethernet|network|cables?|drops?|runs?)\\b', 'i');
const directReuse = new RegExp('^' + company + ' (?:tested|verified|checked)\\b', 'i');
const directFinish = new RegExp('^' + company + ' will (?:terminate|finish both ends|punch down|label|test)\\b', 'i');
const mixed = /\b(?:and|but|then|while|so|because|that|since|after|before|though)\s+(?:the |our |your )?(?:we|i|you|they|he|she|electrician|builder|client|homeowner|owner|contractor)\b/i;
function spokenByInstaller(sentences: string[], index: number, explicit: RegExp) {
  for (let i = index; i >= 0; i--) {
    if (!sentences[i]) return false;
    if (/^[^:]{1,32}:/.test(sentences[i])) return seller.test(sentences[i]);
  }
  return explicit.test(sentences[index]) && !mixed.test(sentences[index]);
}
const uncertain =
  /\b(?:scratch|skip|hold off|instead|cancel\w*|ignore|omit|actually|maybe|might|possibly|option\w*|if|unless|except|failed|damaged|bad|doesn['’]t work|no longer|not sure|more than|by others|leave out|change that|make that|don['’]t|won['’]t|not going to|wait|defer\w*|later|retract\w*|hypothetical)\b/i;

// Only a complete, independent product choice can be unrelated. Bare
// retractions, changed quantities and mixed instructions still need review.
function separateChoice(sentence: string, routes: PrewireRoute[]) {
  const device = /\b(?:tv|television|projector|soundbar|remote)\b/i;
  if (!device.test(sentence) || routes.some((r) => !['ap', 'camera', 'data'].includes(r.endpoint) ||
      device.test(r.room + ' ' + r.evidence))) return false;
  return /^(?:(?:speaker \d+|[\w'’-]+(?: [\w'’-]+)?): *)?(?:(?:actually|maybe|instead|later)[, ]+)?(?:(?:we|i)(?:['’]ll| will| might| can) |let['’]s )?(?:skip|omit|buy|get|choose|order|include|add|cancel|hold off on) (?:a |an |the )?(?:(?:new|black|white|larger|smaller|oled|led|4k) )*(?:tv|television|projector|soundbar|remote)(?: instead| later)?[.! ]*$/i.test(sentence);
}
const delegated = /\b(?:electrician|builder|client|homeowner|owner|contractor) (?:will |can |is going to )?(?:pull|wire|run|install|test|terminate)\b/i;

// One independently named destination per cited sentence. A common pull
// instruction is not evidence for a second room without the independent
// room list, the same total and an explicit one-to-one connection.
export function confirmedDeviceRooms(rows: Reading[], safe: string[], number: (s: string) => number) {
  const members = new Map<Reading, string>();
  const seen = new Set<number>();
  for (const endpoint of ['ap', 'camera'] as const) {
    const group = rows.filter((r) => r.endpoint === endpoint && r.status === 'new');
    if (group.length < 2) continue;
    const proof = group[0].evidence;
    const kind = endpoint === 'ap' ? '(?:wi[- ]?fi )?(?:access point|wap|ap)' : '(?:poe )?camera';
    const directDevice = new RegExp('^' + company + ' will install (?:one|an?|1) (?:indoor |outdoor |ceiling )?' + kind + '\\b', 'i');
    const each = new RegExp(
      '\\b(?:one|1|a) (?:dedicated )?(?:cable|run|drop|home run) (?:per|(?:to|for|at) each) ' + kind + '\\b',
      'i',
    );
    const total = new RegExp(
      pullBy.source + ' (\\w+) (?:new |separate |dedicated )*(?:cat[ -]?(?:6a?|six)|data|ethernet|network) (?:home[ -]?)?(?:runs|cables|drops)\\b', 'i',
    ).exec(proof);
    if (
      !total ||
      number(total[1]) !== group.length ||
      !each.test(proof) ||
      uncertain.test(proof) ||
      !/\b(?:separate|independent|individual|dedicated) (?:paths|routes|pulls|home runs)\b/i.test(proof) ||
      /\?|\b(?:shared|together|same path|two per|another|additional|extra|not|never)\b/i.test(proof)
    )
      continue;
    const at = safe.findIndex((s) => s.includes(total[0]));
    if (
      at < 0 ||
      !spokenByInstaller(safe, at, directPull) ||
      !safe
        .slice(at, at + 5)
        .join(' ')
        .includes(proof)
    )
      continue;
    const after = safe.slice(at).filter((s) => !separateChoice(s, rows));
    const repeat =
      /\b(\w+) (?:separate |new |more |extra |additional |cat[ -]?6 |data |network )*(?:home[ -]?)?(?:runs|cables|drops|routes)\b/gi;
    if (
      after.some((s) =>
        [...s.matchAll(repeat)].some(
          (m) =>
            /^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen)$/i.test(
              m[1],
            ) && number(m[1]) !== group.length,
        ),
      )
    )
      continue;
    if (
      after.some(
        (s) =>
          uncertain.test(s) ||
          delegated.test(s) || /\b(?:no new|already wired|reus\w* (?:the )?(?:wires|cables|drops|runs)|reduce|increase|different count|correction|rather than)\b/i.test(
            s,
          ),
      )
    )
      continue;
    const keys = group.map((r) => roomKey(r.room));
    if (keys.some((k) => !k) || new Set(keys).size !== group.length) continue;
    const positions: number[] = [];
    for (const row of group) {
      if (
        row.evidence !== proof ||
        row.locations !== 1 ||
        row.cablesPerLocation !== 1 ||
        !row.cites?.includes(at + 1) ||
        row.cites.some((n) => !safe[n - 1]) ||
        row.path ||
        row.transition ||
        row.cuts
      )
        break;
      const key = roomKey(row.room);
      const ids = row.cites
        .map((n) => n - 1)
        .filter(
          (i) =>
            i < at &&
            at - i <= group.length + 15 &&
            spokenByInstaller(safe, i, directDevice) &&
            !uncertain.test(safe[i]) &&
            !/\?|\b(?:not|no|two|both|spare|instead|existing|other|second|previous)\b/i.test(safe[i]) &&
            /\b(?:one|1|an?)\b/i.test(safe[i]) &&
            (' ' + roomKey(safe[i]) + ' ').includes(' ' + key + ' '),
        );
      if (ids.length !== 1 || seen.has(ids[0])) break;
      positions.push(ids[0]);
    }
    if (positions.length !== group.length || new Set(positions).size !== group.length) continue;
    const list = safe.slice(Math.min(...positions), at);
    const tally = new RegExp('\\b(\\w+) (?:[\\w-]+ ){0,5}' + kind + 's\\b', 'ig');
    if (
      !list.some((s) => [...s.matchAll(tally)].some((m) => m[0].split(' ').some((w) => number(w) === group.length))) ||
      list.some((s) => uncertain.test(s))
    )
      continue;
    for (const [i, r] of group.entries()) {
      seen.add(positions[i]);
      members.set(r, endpoint + '/' + keys[i]);
    }
  }
  return members;
}

// A negative list like "no rack work or new wiring" is not a pull.
// Match only an unqualified, closed list with a confirmed reuse instruction.
export function negativeList(sentence: string, routes: PrewireRoute[]) {
  return (
    routes.some((r) => r.status === 'reuse') &&
    /^no (?:other )?(?:rack work|rooms?|devices?|equipment|lighting devices?|additional equipment|wall openings?|drywall work|cutting|drilling)(?:, (?:lighting devices?|rooms?|devices?|equipment|cutting|drilling))?,? (?:or|and) (?:any )?new (?:wiring|cabling|cables?|runs?|drops?)(?: to (?:supply|pull|run|install))?[.!]?$/i.test(
      sentence.trim(),
    ) &&
    !/\b(?:but|then|need|add|want|pull|install|run|instead|except|extra)\b/i.test(
      sentence.replace(/ to (supply|pull|run|install)[.!]?$/i, ''),
    )
  );
}

export function testedReuse(r: PrewireRoute, transcript: string[]) {
  if (r.status !== 'reuse' || !r.evidence || r.cuts || r.transition || r.path) return false;
  const proof = r.evidence;
  const i = transcript.findIndex((s) => s.includes(proof.split(/[.!?]/)[0]));
  return (
    i >= 0 &&
    spokenByInstaller(transcript, i, directReuse) &&
    (!directReuse.test(transcript[i]) || transcript[i].includes(proof)) &&
    transcript
      .slice(i, i + 5)
      .join(' ')
      .includes(proof) &&
    /\b(?:all|existing|already)\b/i.test(proof) &&
    /\b(?:cables?|leads?|wires?|wiring)\b/i.test(proof) &&
    /\b(?:tested|verified|checked)\b/i.test(proof) &&
    /\b(?:reuse|reusing|good to use)\b/i.test(proof) &&
    !/\?|\b(?:not|cannot|unable|never|no|without|unsure|except|couldn['’]t)\b/i.test(proof) &&
    !transcript
      .slice(i)
      .filter((s) => !separateChoice(s, [r]))
      .some(
        (s) =>
          uncertain.test(s) || delegated.test(s) ||
          /\b(?:replac\w*|repair|new pull|new drop|reterminate)\b.{0,28}\b(?:wiring|cable|run|wire|lead)s?\b/i.test(s),
      )
  );
}

// Only retire our own standard prompts after the priced routes match the
// verified scope. A supply/rating check is separate from who pulls the cable.
export function reconcileWiringChecks(plan: DraftPlan, transcript: string[], tasks: EstimateReport['laborTasks']) {
  const routes = plan.prewire ?? [];
  if (
    !routes.length ||
    plan.openQuestions.some(
      (q) =>
        q.startsWith('Reconcile unpriced wiring') ||
        q.startsWith('Reconcile existing standalone labor') ||
        q.includes('after a change of instructions'),
    ) ||
    routes.some((r) => r.status === 'unknown' || r.provisional || r.status === 'others' || !r.evidence)
  )
    return;

  const reuseChecks = new Set(
    routes
      .filter((r) => r.endpoint === 'data' && testedReuse(r, transcript))
      .map(
        (r) =>
          'Verify existing or separately supplied dataWire in ' + r.room + ' and any contracted installation labor.',
      ),
  );
  const pulled = routes.filter((r) => r.status === 'new');
  const count = pulled.reduce((sum, r) => sum + (r.locations ?? 0) * (r.cablesPerLocation ?? 0), 0);
  const work = tasks?.find((t) => t.newRuns);
  const settled =
    !transcript.some((s) => !separateChoice(s, routes) && (
      delegated.test(s) || /\b(?:actually|skip|wait|instead|cancel\w*|change that|hold off|scratch|correction|no longer|by others|double check|uncertain|not sure)\b/i.test(s)),
    ) &&
    count > 0 &&
    work?.newRuns === count &&
    !work.provisionalRuns &&
    work.hours + work.credit > 0 &&
    pulled.every((r) => {
      if (!r.locations || !r.cablesPerLocation || !['open', 'finished', 'attic', 'basement'].includes(r.access))
        return false;
      const i = transcript.findIndex((s) => s.includes(r.evidence.split(/[.!?]/)[0]));
      if (
        i < 0 ||
        !spokenByInstaller(transcript, i, directPull) ||
        !transcript
          .slice(i, i + 6)
          .join(' ')
          .includes(r.evidence)
      )
        return false;
      const related = transcript.slice(i, i + 6);
      const end = related.findIndex((s, j) => j > 0 && /^[^:]{1,32}:/.test(s));
      const turn = related.slice(0, end > 0 ? end : undefined);
      const statement = turn.filter((s) => !separateChoice(s, routes)).join(' ');
      const finish = directPull.test(related[0])
        ? turn.filter((s, j) => (!j || directFinish.test(s)) && !mixed.test(s) && r.evidence.includes(s)).join(' ')
        : statement;
      return (
        pullBy.test(r.evidence) &&
        !uncertain.test(statement) &&
        !/\?|\b(?:not|never|by the electrician|no access)\b/i.test(statement) &&
        /\b(?:terminat\w*|finish both ends|punch down)\b/i.test(finish) &&
        /\btest\w*\b/i.test(finish) &&
        (count === 1 || /\b(?:separate|independent|individual|dedicated|together|shared|same path)\b/i.test(r.evidence))
      );
    });
  const check =
    'Verify the ' +
    count +
    ' new cable run' +
    (count === 1 ? '' : 's') +
    ', shared pulls, access and terminations before presentation.';
  const stock =
    'Design review · Measure ' +
    count +
    ' data runs and service loops. Verify cable rating and stock quantity before quoting.';
  const detailed = plan.openQuestions.some(
    (q) =>
      q.startsWith('Design review · Measure ' + count + ' data run') &&
      q.includes('including slack.') &&
      q.includes('Verify jacket rating'),
  );
  plan.openQuestions = plan.openQuestions.filter(
    (q) =>
      !reuseChecks.has(q) &&
      !(
        settled &&
        (q === check ||
          (q === stock && detailed) ||
          q === 'Confirm cable quantities, route access and who pulls the data runs.')
      ),
  );
}

// Seeing a termination on a walkthrough can rule out a speculative pull
// without proving the feed works. Keep its status and inspection open.
// Credit only the named endpoint, once, up to the physical count observed.
export function observedNetworkFeeds(
  safe: string[], routes: PrewireRoute[], slots: { room: string; endpoint: 'camera' | 'ap'; left: number }[],
) {
  const pending = routes.flatMap(r => {
    if (r.status !== 'unknown' || !['ap', 'camera'].includes(r.endpoint) || !r.evidence || !roomKey(r.room)) return [];
    const hits = safe.flatMap((s, i) => s.includes(r.evidence) ? [i] : []);
    return hits.length === 1 ? [{ r, i: hits[0] }] : [];
  });
  if (!pending.length) return;
  const words = safe.map(s => spokenMeasures(s.replace(/^(?:\[\w+\]|[\w -]+:)\s*/, '')));
  const veto = /\?|\b(?:if|maybe|might|could|unsure|assume|think|not|no|never|need|will|would|should|going to|example|previous|last (?:house|job)|cannot|can't|don't|doesn't|didn't|isn't|won't|new|future|plan|install|add|pull|failed|broken|dead|power|electrical|outlet strip|speaker|coax|hdmi|desk|tv)\b/;
  const numbered = routes.some(r => r.endpoint === 'data' && r.status === 'reuse' && safe.some((s, i) => s.includes(r.evidence) && !veto.test(words[i])) &&
    /\b(?:network|ethernet|data|patch panel|cat ?[56])\b/i.test(r.evidence) &&
    /\b(?:punched down|terminated|tested)\b/i.test(r.evidence) && /\b(?:numbered|labelled|labeled|tagged)\b/i.test(r.evidence));
  const replace = /\b(?:re-?pull|failed|unusable|broken|damaged|doesn't work|not working|replace|replacement|(?:new|extra|another|run|pull|fish) (?:a |an |the |\d+ |new |cat ?6 |network |data |ethernet |camera |ap )*(?:cat ?6|wires?|cables?|lines?|drops?|feeds?|runs?))\b/;
  const seen = new Map<string, number>();
  // Walk the recording in order, independent of the model's row order.
  const priced = routes.filter(r => r.status === 'new' && r.locations && r.cablesPerLocation && r.evidence);
  for (const { r, i } of pending.sort((a, b) => a.i - b.i)) {
    const s = words[i], room = roomKey(r.room);
    const names = (t: string) => (' ' + roomKey(t) + ' ').includes(' ' + room + ' ');
    // A shared quote cannot allocate the same jack to two different devices.
    if (pending.some(p => p.i === i && (p.r.endpoint !== r.endpoint || roomKey(p.r.room) !== room))) continue;
    const wrongDevice = r.endpoint === 'camera' ? /\b(?:access points?|w?aps?)\b/ : /\b(?:cameras?|doorbells?)\b/;
    if (veto.test(s) || uncertain.test(s) || wrongDevice.test(s) ||
        words.some((t, j) => replace.test(t) && (names(t) || j === i + 1) && !priced.some(p => safe[j].includes(p.evidence))) ||
        routes.some(other => other.endpoint === r.endpoint && roomKey(other.room) === room &&
          (other.status === 'reuse' || other.status === 'others' || (other.status === 'new' && !other.locations)))) continue;

    const jack = /\b(?:(\d+) )?(?:finished|terminated|working|live|active|punched[ -]down) (?:network|data|ethernet|cat ?6) (?:jacks?|drops?|outlets?|feeds?)\b/.exec(s);
    let count = names(s) && jack ? Number(jack[1] || 1) : 0;
    if (numbered) {
      // A port ID identifies one location, never a device quantity.
      if ((names(s) && /^(?:(?:jack|drop|number|port) )?#?\d+ (?:is|goes|comes out|lands|runs)\b/.test(s)) ||
          (i >= 2 && names(words[i - 1]) && !veto.test(words[i - 1]) &&
            /\bwhere(?:'s| is) (?:(?:jack|drop|number|port) )?#?\d+\?$/i.test(words[i - 2]) &&
            /\b(?:comes out|ends here|terminates|lands here)\b/.test(s))) count = 1;

      // A visible cable end at the camera mounting point. A free power
      // receptacle or room to fit a plug on its own is not a data feed.
      const ends = /\b(?:these|those|this|that|there are|there's|we have) (?:(\d+|a) )?(?:ceiling |data |network |ethernet |camera |cable )?(?:plugs?|tails?|ends?)\b/.exec(s);
      if (r.endpoint === 'camera' && ends && (names(s) ||
          (names(words[i + 1] || '') && room.split(' ').some(w => w.length > 3 && roomKey(s).split(' ').includes(w)))))
        count = ends[1] && ends[1] !== 'a' ? Number(ends[1]) : 1;

      // A comparison needs a single previously witnessed connection,
      // and the new location identified on both sides of that reference.
      const like = /\b(?:just like|same (?:wiring |connection |setup )?as) ([^.,;!?]{3,48})/.exec(s);
      if (r.endpoint === 'camera' && like && /\b(?:plug|connector|tail|jack)\b/.test(s) &&
          words.slice(Math.max(0, i - 4), i).some(names) && words.slice(i + 1, i + 5).some(names)) {
        const alias = roomKey(like[1]);
        const matches = [...seen].filter(([key, n]) => n && key.startsWith('camera:') &&
          (' ' + key.slice('camera:'.length)).endsWith(' ' + alias));
        if (matches.length === 1) count = 1;
      }
    }
    const key = r.endpoint + ':' + room;
    seen.set(key, Math.max(count, seen.get(key) || 0));
  }
  for (const slot of slots) {
    const key = slot.endpoint + ':' + roomKey(slot.room);
    const count = seen.get(key) || 0;
    const used = Math.min(count, slot.left);
    slot.left -= used;
    seen.set(key, count - used);
  }
}

// A completed site-wide or device-wide test can be the only wiring statement
// in a device installation. This prevents an inferred pull, never cancels a
// verified route, supplies a missing count, or resolves a disputed feed.
export function completedNetworkFeeds(
  transcript: string, verified: PrewireRoute[], endpoints: { room: string; endpoint: 'camera' | 'ap'; left: number }[] = [],
) {
  const ready = new Set<'ap' | 'camera'>();
  if (!/\b(?:passed|tested|certified|came back|come back)\b/i.test(transcript)) return ready;
  const plain = (s: string) => s.trim().toLowerCase()
    .replace(/^\[?\d{1,2}:\d\d(?::\d\d)?\]?\s*/, '')
    .replace(/^(?:speaker \d+|[\w'’-]+(?: [\w'’-]+)?):\s*/, '');
  const sentences = transcript.split(/(?<=[.!?])\s+|\n+/).map(plain);
  const priced = new Set(verified.filter(r =>
    r.status === 'new' && !r.provisional && r.locations && r.cablesPerLocation && r.evidence,
  ).map(r => plain(r.evidence)));
  const change = /\b(?:except|failed|never mind|ignore that|not working|not ready|no longer works?|doesn['’]t work|not all|was wrong|not true|didn['’]t pass|did not pass|unusable|not usable|unverified|not tested|broken|damaged|dead (?:drop|line|cable)|scratch that|take that back|re-?terminat\w*|re-?pull\w*)\b/;
  const pull = /\b(?:add|install|pull|run|fish|replace|extend|route|reroute|repair|new|another|extra|additional|replacement) (?:(?:an?|the|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+|new|dedicated|home|ap|camera|network|data|ethernet|cat[ -]?(?:[56]a?|six)) )*(?:wiring|cabling|cables?|wires?|lines?|runs?|drops?|feeds?|cat[ -]?(?:[56]a?|six)|ethernet)\b/;
  if (sentences.some(s => change.test(s) || (!priced.has(s) && pull.test(s.replace(/\bno new\b/g, ''))))) return ready;
  const otherCable = /\b(?:speaker|shade|alarm|hdmi|coax|audio|television|tv) (?:wiring|cabling|cables?|lines?|wires?|runs?|drops?)\b/i;
  const otherWork = otherCable.test(transcript);
  for (const s of sentences) {
    // A passed test for an exact group can settle an inferred cable
    // allowance even if the reading contains no separate reuse row.
    // Never match an incomplete count or spread it across installations.
    const passed = /(?:^|, | and )(?:the |our )?(both|\d+) (?:(exterior|outside|outdoor) )?(?:(network|data|ethernet|camera|access point|ap|poe) )?(?:drops|lines|feeds|cables|runs) (?:have )?passed (?:their |the )?tests?[.! ]*$/.exec(spokenMeasures(s));
    if (passed && endpoints.length && !verified.length && !/\?|\b(?:if|unless|maybe|previously|never|not|except|only|before|might|would|but|other|guess|believe|think|assume|hope|not sure)\b/.test(s)) {
      const count = passed[1] === 'both' ? 2 : Number(passed[1]);
      const family = passed[3] === 'camera' ? 'camera' : /^(?:access point|ap)$/.test(passed[3]) ? 'ap' : undefined;
      const group = endpoints.filter(d => !family || d.endpoint === family);
      const exterior = /\b(?:exterior|outside|outdoor|driveway|carport|patio|porch|yard|garden|deck|terrace|gate)\b/i;
      if ((passed[3] || (!otherWork && /\b(?:poe|network|ethernet)\b/.test(s))) &&
          (!passed[2] || group.every(d => exterior.test(d.room))) &&
          count === group.reduce((n,d) => n+d.left, 0))
        for (const d of group) ready.add(d.endpoint);
    }
    const match = /^(?:all (?:of )?(?:the |our )?|every (?:single )?)(?:(network|ethernet|cat[ -]?(?:[56]a?|six)|data|camera|access point|wap|ap) )?(?:drops?|lines?|feeds?|cables?|runs?|wiring|cabling) (.+?)[.!]?$/.exec(s);
    if (!match || (!match[1] && otherWork)) continue;
    // A passing result for every named feed settles the inferred pull
    // even when the speaker moves on to another type of cable mid-sentence.
    const [result, ...rest] = match[2].split(/,\s+/);
    const passedAll = match[1] &&
      /^(?:(?:have|has) )?(?:passed (?:their |the |all )?tests?|tested (?:good|fine|clean|ok)|(?:came|come) back (?:clean|good))$/.test(result) &&
      (!rest.length || (rest[0].replace(/^(?:and )?(?:the )?/, '').search(otherCable) === 0 && !/\?|\b(?:if|unless|but|only|not|maybe|before|previously|other|unsure)\b/.test(s)));
    if (!passedAll) {
      const state = /^(?:is|are|(?:has|have) (?:already )?been) (?:already )?([\w ,]+)$/.exec(match[2])?.[1].replace(/\band (?:are|is) /g, 'and ');
      if (!state || !/\b(?:tested|certified)\b/.test(state) || !/\b(?:terminated|usable|working|ready|live|passed)\b/.test(state) ||
          !/^(?:terminated|tested|certified|usable|working|ready(?: to use| for use)?|live|passed|labeled|labelled|and|[, ])+$/.test(state)) continue;
    }
    if (match[1] !== 'camera') ready.add('ap');
    if (!/^(?:ap|wap|access point)$/.test(match[1])) ready.add('camera');
  }
  return ready;
}
