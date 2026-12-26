import type { PrewireRoute } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';
import { oneDuration } from './crew-duration';
import { evidenceLocations } from './prewire-evidence-locations';

type Reading = PrewireRoute & { cites?: number[] };
type Requirement = {
  role: string;
  state: string;
  room: string;
  quantity: number | null;
  cites: number[];
  anchor?: string;
};

const label = /^([^:]{1,40}):\s*/;
const seller = /^(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|technician|estimator|integrator)$/i;
const buyer = /^(?:client|owner|homeowner|customer|manager|buyer|resident)$/i;
// An explicit customer commitment in the second sentence of a turn is
// still theirs. Do not re-create it as a provisional installer order.
export function customerPulls(sentences: string[]) {
  const pulls = new Set<number>();
  let voice = '';
  sentences.forEach((line, i) => {
    voice = label.exec(line)?.[1] ?? voice;
    if (
      buyer.test(voice) &&
      /\b(?:we|i)(?:['’]ll| will| am going to| are going to) (?:pull|run|wire|fish)\b/i.test(line) &&
      /\b(?:myself|ourselves|that|them|cables?|lines?|wires?|drops?|cat ?6|ethernet)\b/i.test(line)
    )
      pulls.add(i);
  });
  return pulls;
}
const normalize = (text: string) =>
  spokenMeasures(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const conditional =
  /\?|\b(?:if|unless|maybe|may|might|possibly|probably|could|would|optional|tentative|later|previously|old job|last house|last job|example|instead|not|never|don't|can't|won't|without|no|except|excluding|by others|unconfirmed)\b/;
const supplyOnly =
  /\b(?:box(?:es)?|spools?|reels?|foot|feet|ft|cords?|jumpers?|kits?|connectors?|parts?|delivery|unopened|sealed)\b/;
const cable = /\b(?:cat(?:egory)?[ -]?[5-8][ea]?|ethernet|(?:data|network) (?:cables?|wires?|lines?|drops?|runs?))\b/;
const counted =
  /\b(\d+) (?:new |separate |dedicated |additional )*(?:cat(?:egory)?[ -]?[5-8][ea]?|ethernet|(?:network|data) (?:cables?|lines?|drops?|runs?|wires?))\b/g;
const endpoint = { ap: /\b(?:access points?|w?aps?)\b/, camera: /\bcameras?\b/ };
const otherWork =
  /\b(?:speakers?|displays?|televisions?|tvs?|audio|subwoofers?|coax|hdmi|shades?|lighting|fixtures?|power cord|patch cords?)\b/;
const disputed =
  /\b(?:change(?:d)? (?:it|that|the (?:quantity|count))|make (?:that|it)|scratch that|never mind|no longer|skip|cancel|withdraw|drop the|omit|exclude|defer|instead|leave out|hold off|don't|do not|won't|will not|cancelled|not needed|no|by others|(?:electrician|builder|contractor|homeowner|owner|customer|client) (?:to|will|is|can) (?:wire|run|pull|do|install|handle)\w*)\b/;

// Canonicalize a spoken position without ever using a model number, a
// neighboring station or a generic mounting surface to identify its room.
const place = (text: string) =>
  normalize(text).replace(/\b(top|bottom) of (?:(?:the|your|my) )?(?:stairs|staircase)\b/g, (_, end) =>
    end === 'top' ? 'upstairs landing' : 'downstairs landing',
  );
const aliases = (room: string) =>
  room
    .split(/\s+[-–—]\s+|\s+(?:by|near|at|above|under|behind)\s+/i)
    .map((x) => place(x).replace(/^the /, ''))
    .filter(
      (x) =>
        /[a-z]{3}/.test(x) &&
        !/^(?:room|wall|ceiling|spot|side|path|camera|access point|cable|line|data|network|location|plate)$/.test(x),
    );

function siteTurns(safe: string[], raw: string[]) {
  let voice = '';
  return raw.map((line, i) => {
    voice = label.exec(line)?.[1] ?? voice;
    const words = spokenMeasures(line.replace(label, ''));
    return { i, words, text: safe[i] ? words : '', installer: seller.test(voice), client: buyer.test(voice) };
  });
}

// Open joists *below* the room establish access from underneath. They
// do not prove that the wall is open, that several plates share a pull
// or that the installers have to cut the finish. Require the two named
// drops, the route and the installer's confirmation on both citations.
function joistsBelow(rows: Reading[], turns: ReturnType<typeof siteTurns>, end: number) {
  const result = new Set<Reading>();
  const named = (s: string, row: Reading) => (' ' + place(s) + ' ').includes(' ' + place(row.room) + ' ');
  const detail = /\b(?:open|exposed|accessible) (?:floor )?joists?(?: bays?)?\b/;
  const clear = /\b(?:clear|open|unobstructed|accessible) (?:cable |wiring )?(?:path|access|route|run|space) (?:under|beneath|below|underneath) (?:both|the 2|these 2|those 2) (?:rooms|locations|spaces)\b/;
  const conflict = /\b(?:blocked|covered|obstruction|obstructed|closed|inaccessible|hidden|clad|no way|not possible|no route|impassable|no clear|no open|not usable|no longer open|not accessible|in the way|not open|was open|were open|no access|no longer|can't get|sealed|cannot get|drywalled|have to cut|may have to|might have to|uncertain|unsure|wrong|doesn't|don't|won't|can't|cannot|couldn't|wouldn't|isn't|aren't|wasn't|weren't)\b/;
  const other = /\b(?:other|different|last|prior|previous|next|old) (?:site|house|place|job|room|property|project|floor)\b/;
  const unsafe = (s: string) => conditional.test(s) || conflict.test(s) || other.test(s) ||
    /\b(?:example|usually|normally|potentially|possibly|probably|guess|assume|assuming|think|might|used to|either|perhaps|but|or|on paper|according to|on the (?:plan|drawings?)|only (?:one|1)|check whether|plan to open)\b/.test(s);
  const related = /\b(?:joists?|path|access|pull|route|framing|ceiling|underneath|below|under|beneath|crawl ?space|basement)\b/;
  if (turns.some(t => related.test(t.words) && (conflict.test(t.words) || other.test(t.words)))) return result;
  for (const claim of turns.slice(1,end)) {
    if (!claim.installer || !clear.test(claim.text) || unsafe(claim.text)) continue;
    const recap = turns[claim.i-1];
    if (!recap.installer || unsafe(recap.text) ||
        !/\b(?:cables?|lines?|runs?|drops?|jacks?|outlets?)\b/.test(recap.text)) continue;
    const pair = rows.filter(r => named(recap.text,r));
    if (pair.length !== 2 || pair.some(r =>
        !['data','display'].includes(r.endpoint) || !['basement','unknown'].includes(r.access) ||
        !r.cites?.includes(claim.i+1) || !r.cites.includes(recap.i+1))) continue;
    const anchors = pair.map(r => turns.findIndex(t => t.text && t.words.includes(spokenMeasures(r.evidence))));
    if (anchors.includes(-1) || new Set(anchors).size !== 2) continue;
    const start = Math.min(...anchors);
    if (start < claim.i-14 || Math.max(...anchors) >= recap.i) continue;
    const span = turns.slice(start,claim.i+1);
    if (span.some(t => !t.text || (!t.client && !t.installer) || rows.some(r => !pair.includes(r) && named(t.text,r)))) continue;
    const proof = span.filter(t => t.installer && detail.test(t.text) && !unsafe(t.text) &&
      /\b(?:use|follow|route|run|pull|fish|pass|through|along|across|under|below)\b/.test(t.text) &&
      pair.every(r => r.cites!.includes(t.i+1)));
    if (proof.length !== 1) continue;
    if (turns.slice(claim.i+1).some(t =>
      (related.test(t.words) || pair.some(r => named(t.words,r))) &&
      /\b(?:scratch|actually|correction|instead|wait|stop|hold off|exception|except|change|closed|wrong|different|restricted|unconfirmed|unsure|blocked|only|cancel|lost|unable|avoid|unless|maybe|might|sealed|occupied|can no longer|verify|not sure|unusable)\b/.test(t.words))) continue;
    pair.forEach(r => result.add(r));
  }
  return result;
}

// Verify the *entire* agreed set before using a recap to confirm a
// location. A tally never supplies a missing destination. Each outlet
// needs its own spoken quantity, independent requirement and citations.
export function agreedOutlets(rows: Reading[], requirements: Requirement[], safe: string[], raw: string[]) {
  if (rows.length < 2 || rows.some(r => !['data', 'display', 'ap'].includes(r.endpoint) ||
      r.status !== 'new' || !r.cites?.length)) return;
  const turns = siteTurns(safe, raw);
  const recap = /\b(?:total(?: of| is)?|adds? up to|brings? (?:us|it|that) to|that(?:'s| is)|makes?) (\d+) (?:new |data |network |cat ?6 )*(?:cables|lines|runs|drops|home runs)\b/;
  const totals = turns.filter(t => recap.test(t.text));
  const stock = turns.find(t => /\b(?:we|i)(?:'ll| will) use your (?:supplies|parts|materials|wire|cable)\b/.test(t.text));
  const work = turns.find(t => /\b(?:just|only) (?:the )?(?:installation )?labou?r\b|\blabou?r[ -]only\b/.test(t.text));
  if (!totals.length || !stock || !work) return;
  const held = { held: true, refusals: new Set<number>(), open: new Set<Reading>(), joists: new Set<Reading>() };
  const total = totals[0];
  const n = Number(recap.exec(total.text)![1]);
  const approval = /\b(?:go ahead|proceed|approve|do|quote) (?:with )?(?:all |those |the |these )*(\d+)(?: (?:new |data |network )?(?:drops|lines|runs|cables))?[.!]?$/;
  const approved = turns.find(t => t.client && t.i > total.i && approval.test(t.text));
  const cited = (r: Reading, i: number) => r.cites!.includes(i + 1);
  const wires = requirements.filter(v => v.role === 'dataWire' && v.state === 'include');
  const rooms = rows.map(r => place(r.room));
  const rejects = /\b(?:maybe|might|if|unless|only if|optional|not|won't|don't|can't|instead|could|would|probably|estimate|or|roughly|about|around|approximately|later|another time|eventually|future|example|previously|already|previous|last job|other house)\b|\?/;
  if (totals.length !== 1 || !total.installer || rejects.test(total.text) || !approved || rejects.test(approved.text) ||
      !stock.installer || !work.client || rejects.test(stock.text) || /\b(?:if|not|never|maybe|no|don't)\b/.test(work.text) ||
      stock.i >= approved.i || work.i >= approved.i || Number(approval.exec(approved.text)?.[1]) !== n ||
      n !== rows.reduce((sum,r) => sum + (r.cablesPerLocation ?? 0), 0) ||
      wires.length !== rows.length || new Set(rooms).size !== rows.length ||
      !turns.some(t => t.i > total.i && t.i < approved.i && t.installer && !rejects.test(t.text) &&
        /\b(?:we|they|i)(?:'ll| will)\b/.test(t.text) && /\b(?:finish|terminate) both ends\b/.test(t.text) &&
        /\b(?:mark|label|number)\b/.test(t.text) && /\b(?:test|check|verify)\b.*\b(?:every|each|all)\b/.test(t.text) &&
        rows.every(r => cited(r, t.i)))) return held;
  const result = { held: false, refusals: new Set<number>(), open: new Set<Reading>(), joists: new Set<Reading>() };
  const evidence = new Set<number>();
  const named = (s: string, room: string) => (' ' + place(s) + ' ').includes(' ' + room + ' ');
  for (const [index, row] of rows.entries()) {
    const room = rooms[index], count = row.cablesPerLocation;
    const items = wires.filter(v => place(v.room) === room);
    const anchors = turns.filter(t => safe[t.i]?.includes(row.evidence));
    const t = anchors[0], req = items[0];
    if (!room || !count || row.locations !== 1 || row.provisional || row.cuts || row.access === 'blocked' ||
        items.length !== 1 || req.quantity !== count || anchors.length !== 1 || evidence.has(t.i) || t.i >= total.i ||
        rejects.test(t.text) || (!t.installer && !t.client) || !row.cites!.every(i => !!safe[i-1]) ||
        !req.cites.every(i => !!safe[i-1]) || ![t, total, approved].every(v => cited(row,v.i) && req.cites.includes(v.i+1)) ||
        !req.anchor || !safe[t.i].includes(req.anchor) ||
        /\b(?:cancel|skip|omit|defer|postpone|forget|no|without|builder|electrician|contractor|by others|don't|take over|temporarily|next year)\b/.test(t.text) ||
        requirements.some(v => v.role === 'dataWire' && v !== req && place(v.room) === room) ||
        /\b(?:hdmi|phone|coax|speaker|alarm|existing|spare|cords?|boxes?|feet|ports?|power)\b/.test(t.text)) return held;
    const roomTurn = turns.slice(Math.max(0,t.i-8),t.i+1).findLast(v =>
      rooms.some(r => named(v.text,r)));
    if (!roomTurn || !named(roomTurn.text,room) || !cited(row,roomTurn.i) || !req.cites.includes(roomTurn.i+1) ||
        !turns.some(v => cited(row,v.i) && req.cites.includes(v.i+1) && cable.test(v.text) && !rejects.test(v.text))) return held;
    evidence.add(t.i);
    const quantity = /\b(\d+|both|single|a single|a pair of) (?:new |separate |data |network |cat ?6 )*(?:cables?|lines?|runs?|drops?|jacks?|outlets?)\b/g;
    const counts = [...t.text.matchAll(quantity)];
    const jack = /\b(?:bring|pull|run|fish) 1\b.*\b(?:finish|terminate)\b.*\b(?:jack|outlet)\b/.test(t.text);
    if (jack) {
      if (count !== 1 || counts.length || !t.installer || !/\b(?:we|i)(?:'ll| will)\b/.test(t.text)) return held;
    } else {
      const word = counts[0]?.[1];
      const amount = word === 'both' || word === 'a pair of' ? 2 : word?.includes('single') ? 1 : Number(word);
      if (counts.length !== 1 || amount !== count || (count > 1 &&
          !/\b(?:together|(?:same|single|1) (?:plate|outlet|location|box))\b/.test(t.text))) return held;
    }
    // A declined device is separate from its explicitly finished wire.
    // Mask just the immediate answer to a device-only question. Later
    // reversals, including an uncited one, remain decisive.
    const question = turns[t.i + 1], answer = turns[t.i + 2];
    if (row.endpoint === 'ap' || /\b(?:ceiling|access point)\b/.test(t.text)) {
      const device = requirements.filter(v => v.role === 'ap' && place(v.room) === room);
      if (!jack || device.length !== 1 || device[0].state !== 'others' ||
          !question?.installer || !answer?.client || !cited(row,question.i) || !cited(row,answer.i) ||
          !device[0].cites.includes(answer.i+1) || !device[0].cites.includes(question.i+1) ||
          !/\b(?:hang|install|mount|put up) (?:the |that |your )?(?:wireless )?(?:access point|ap)(?: too| as well)?\?$/.test(question.text) ||
          /\b(?:cables?|lines?|wires?|run|pull|jack|wiring)\b/.test(question.text) ||
          !/^no[, ]+(?:i|we)(?:'ll| will) (?:handle|do|install|mount|hang) (?:that|it)(?: myself| ourselves| and (?:all )?(?:the )?network setup)?[.!]?$/.test(answer.text)) return held;
      result.refusals.add(answer.i);
    }
    if (row.access === 'open' && turns.slice(roomTurn.i,t.i).some(v => cited(row,v.i) &&
        !rejects.test(v.text) && /\b(?:leaving|leave|keep|keeping)\b.*\bwall open\b/.test(v.text))) result.open.add(row);
  }
  const conflict = /\b(?:never mind|scratch that|instead|cancel\w*|omit|skip|hold off|take over|change (?:it|that|the)|make (?:that|it)|reduce|no longer|no|forget|withdraw|defer\w*|postpone|not now|not yet|excluded|by others|don't|do not|won't|later|next (?:year|month|phase)|already wired|separate (?:paths|pulls)|not together|leave out|remove|add another|drop the|different (?:path|pull)s?|put off)\b/;
  for (const {i, words:s, client} of turns) {
    if (result.refusals.has(i)) continue;
    if (/\b(?:another|last|other|previous|different) (?:job|house|home|site|project|property)\b/.test(s)) return held;
    if (/\b(?:electrician|builder|owner|homeowner|contractor|client|customer)(?:'ll| will| to| can| is| has)\b.*\b(?:run|pull|wire|install|handle|finish|terminate)\w*\b/.test(s) ||
        (!turns[i].installer && /\b(?:we|i)(?:'ll| will| am going to| are going to) (?:pull|run|fish|wire|terminate|finish)\b/.test(s) &&
          !/\b(?:short|patch) cord\b/.test(s))) return held;
    if (evidence.has(i)) continue;
    if ((client && i > total.i && /\bonly \d+\b/.test(s)) ||
        (conflict.test(s) && (i >= total.i || /\b(?:cables?|wiring|lines?|drops?|runs?|it|those|that|them|all)\b/.test(s) ||
          rooms.some(r => named(s,r))))) return held;
  }
  result.joists = joistsBelow(rows, turns, total.i);
  return result;
}

// A device replacement can use two different retained connections.
// The customer tested the speaker pair and the short network lead
// independently. Neither test establishes new wire or a topology for
// concealed leads. Keep a missing cable count missing.
function retainedConnections(rows: Reading[], requirements: Requirement[], safe: string[], turns: ReturnType<typeof siteTurns>) {
  if (rows.length !== 2 || rows.some(r => r.status !== 'reuse' || r.path || r.transition || r.cuts ||
      r.provisional || r.access === 'blocked' || !r.cites?.length || !r.cites.every(i => safe[i-1]))) return;
  const speaker = rows.find(r => r.endpoint === 'speaker');
  const patch = rows.find(r => r.endpoint === 'data');
  const network = requirements.filter(v => v.role === 'router');
  if (!speaker || !patch || speaker.locations !== 2 || speaker.cablesPerLocation !== null ||
      patch.locations !== 1 || patch.cablesPerLocation !== 1 || network.length !== 1 ||
      network[0].state !== 'existing' || network[0].quantity !== 1 ||
      requirements.some(v => /(?:speaker|dataWire)/i.test(v.role) && v.state !== 'existing')) return;
  const cited = (row: Reading, i: number) => !!row.cites?.includes(i+1);
  const source = (row: Reading) => {
    const names = turns.filter(t => safe[t.i]?.includes(row.evidence));
    if (names.length === 1 && cited(row,names[0].i)) return names[0];
  };
  const pair = source(speaker), cord = source(patch);
  const veto = /\b(?:don't|cannot|can't|no|not|never|won't|if|later|maybe|possibly|seems|might|sometimes|or|instead|probably|example|different|other job|last house)\b/;
  if (!pair?.client || !cord?.installer || pair.i >= cord.i || veto.test(pair.text) ||
      !/\b(?:sound|music|audio) (?:out of |from |through )?both\b.*\b(?:wires?|leads?|cables?)\b.*\b(?:already|existing|in place)\b/.test(pair.text) ||
      !/\bshort (?:network|ethernet|patch) (?:cord|cable|lead)\b.*\bconnected to (?:the |your )?router\?$/.test(cord.text) ||
      !network[0].cites.includes(cord.i+1)) return;
  const speakers = turns.slice(Math.max(0,pair.i-5),pair.i).find(t => cited(speaker,t.i) && t.installer &&
    /\b(?:2 speakers|pair of speakers)\b/.test(t.text) && !veto.test(t.text) &&
    turns[t.i+1]?.client && cited(speaker,t.i+1) && /^(?:yes|right|correct)\b/.test(turns[t.i+1].text));
  const connected = turns[cord.i+1], tested = turns[cord.i+2];
  if (!speakers || !connected?.client || !tested?.client ||
      ![connected,tested].every(t => cited(patch,t.i) && network[0].cites.includes(t.i+1) && !veto.test(t.text)) ||
      !/^(?:yes|correct|right)[.!]?$/.test(connected.text) || !/\b(?:used|tested|tried) (?:it|that|the cord)\b.*\b(?:laptop|computer|tester)\b.*\b(?:worked|passed)\b/.test(tested.text)) return;
  const mutual = turns.filter(t => cited(speaker,t.i) && cited(patch,t.i));
  if (!mutual.some(t => t.i < cord.i && t.client && !veto.test(t.text) &&
      (' '+place(t.text)+' ').includes(' '+place(patch.room)+' ') && /\b(?:shelf|cabinet|rack|console)\b/.test(t.text))) return;
  const hookup = mutual.find(t => t.i > tested.i && t.i <= tested.i+4 && t.installer && !veto.test(t.text) &&
    /\b(?:we|i)(?:'ll| will)\b.*\b(?:hook|connect|use|reuse)\b.*\b(?:that|the|this) (?:cord|cable|lead)\b.*\bexisting speaker (?:wires|cables|leads)\b/.test(t.text));
  if (!hookup || !turns.some(t => t.i > hookup.i && cited(speaker,t.i) && t.installer && !veto.test(t.text) &&
      (' '+place(t.text)+' ').includes(' '+place(speaker.room)+' ') && /\b(?:check|test|verify)\b.*\b(?:playback|audio|music|sound)\b/.test(t.text)) ||
      !mutual.some(t => t.i > hookup.i && t.client && !veto.test(t.text) &&
        /\b(?:approve|go ahead|proceed)\b.*\b(?:replace\w*|swap|installation)\b/.test(t.text))) return;
  if (turns.some(({words:s}) =>
    /\b(?:cancel|skip|omit|scratch that|defer|hold off|instead|failed|intermittent|bad wire|never mind|not working|didn't work|won't work|doesn't work|damaged|uncertain)\b/.test(s) ||
    (/\b(?:cords?|cables?|speakers?|wires?|leads?|wiring|network|router|pair|both)\b/.test(s) &&
      /\b(?:broken|wrong|unplugged|disconnected|don't|not|replace|new|repull|reconnect later|pull|change|swap|remove|install)\b/.test(s)))) return;
  return [speaker,patch];
}

// A multi-turn installation needs independent evidence of the count,
// destination, assignment and approval. The reader supplies candidates,
// never the authority to install. Raw words can veto even when uncited.
export function siteConfirmations(
  rows: Reading[],
  requirements: Requirement[],
  safe: string[],
  raw: string[],
  customer: Set<number>,
) {
  if (!requirements.length || !rows.some((r) => r.cites?.length)) return new Map<Reading, { room?: string; endpoint?: 'data' }>();
  const turns = siteTurns(safe, raw);
  const verified = evidenceLocations(rows, requirements, turns, safe, customer);
  for (const row of retainedConnections(rows, requirements, safe, turns) ?? []) verified.set(row, {});
  const atRoom = (r: Reading, role: string) =>
    requirements.filter((v) => v.role === role && normalize(v.room) === normalize(r.room));
  const valid = (ids?: number[]) => ids?.length && ids.every((id) => !!safe[id - 1]);
  const cited = (r: Reading, i: number) => !!r.cites?.includes(i + 1);
  const names = new Map(rows.map((r) => [r, aliases(r.room)]));
  const hasDevice = (r: Reading, i: number) => {
    const hits = atRoom(r, r.endpoint);
    return (
      hits.length === 1 &&
      hits[0].state === 'include' &&
      hits[0].quantity === 1 &&
      valid(hits[0].cites) &&
      hits[0].cites.includes(i + 1)
    );
  };
  for (const row of rows) {
    if (verified.has(row)) continue;
    const { room, evidence, status, cablesPerLocation: count } = row;
    if (
      !valid(row.cites) ||
      !normalize(room) ||
      !evidence ||
      row.provisional ||
      row.cuts ||
      (row.transition && status !== 'reuse') ||
      row.access === 'blocked' ||
      (row.endpoint !== 'ap' && row.endpoint !== 'camera' && row.endpoint !== 'data')
    )
      continue;
    const hits = turns.filter((t) => safe[t.i]?.includes(evidence));
    if (hits.length !== 1 || !cited(row, hits[0].i)) continue;
    const { i, text } = hits[0];
    const unambiguous = names
      .get(row)!
      .filter((n) => !rows.some((r) => r !== row && r.endpoint === row.endpoint && names.get(r)!.includes(n)));
    const named = (words: string) => {
      const full = ' ' + place(words) + ' ';
      return unambiguous.some((n) => full.includes(' ' + n + ' '));
    };
    const local = turns.filter((t) => cited(row, t.i) && t.text && Math.abs(t.i - i) <= 30);
    const wire = atRoom(row, 'dataWire');
    const match =
      wire.length === 1 &&
      wire[0].cites.includes(i + 1) &&
      valid(wire[0].cites) &&
      wire[0].quantity === count &&
      (!wire[0].anchor || safe[i].toLowerCase().includes(wire[0].anchor.toLowerCase()))
        ? wire[0]
        : undefined;

    // A future installation assigned to a third party has no chargeable
    // destination here. Supplying them cable does not transfer the work.
    if (
      status === 'others' &&
      row.endpoint === 'data' &&
      count === null &&
      row.locations === null &&
      match?.state === 'others' &&
      hits[0].client &&
      named(text) &&
      !conditional.test(text.replace(/\blater\b/, ''))
    ) {
      const helper =
        /\b(?:my|our|the) ([a-z]+) (?:will (?:do|handle)|is (?:doing|handling)) (?:all )?(?:the )?(?:wiring|cabling|wire pulls?)\b/.exec(
          text,
        )?.[1];
      if (
        helper &&
        local.some(
          (t) =>
            t.i > i &&
            t.installer &&
            !conditional.test(t.text) &&
            named(t.text) &&
            /\bleave\b/.test(t.text) &&
            new RegExp('\\bto (?:your|the) ' + helper + '\\b').test(t.text),
        ) &&
        !turns
          .slice(i + 1)
          .some((t) => named(t.words) && /\b(?:we'll (?:pull|wire|run)|instead|cancel|take over)\b/.test(t.words))
      )
        verified.set(row, {});
      continue;
    }
    if (
      !hits[0].installer ||
      row.locations !== 1 ||
      !count ||
      supplyOnly.test(text) ||
      rows.some(
        (other) =>
          other !== row &&
          normalize(other.room) === normalize(room) &&
          ['ap', 'camera', 'data'].includes(other.endpoint),
      )
    )
      continue;
    const later = turns.slice(i + 1);
    if (
      later.some((t) => {
        const s = t.words;
        // A last-minute change may only repeat a quantity or pronoun.
        if (
          /^(?:actually[, ]+)?(?:never mind|scratch that|make (?:it|that) \d+|change (?:it|that) to \d+)[.!]?$/.test(s)
        )
          return true;
        if (customer.has(t.i)) return true;
        // A client may set aside a different, optional device in the next
        // sentence. Only exempt the pronoun when both statements are cited
        // by that option, with no reference to a cable or physical route.
        if (
          row.endpoint === 'data' &&
          t.client &&
          /\bhold off on (?:that|it)\b/.test(s) &&
          !/\b(?:cabl\w*|wir\w*|lines?|run|pull|cat ?6|plate|drops?|connections?)\b/.test(s) &&
          requirements.some(
            (v) =>
              v.state === 'optional' &&
              (v.role === 'ap' || v.role === 'camera') &&
              v.anchor &&
              safe[t.i - 1]?.includes(v.anchor) &&
              v.cites.includes(t.i) &&
              v.cites.includes(t.i + 1) &&
              !/\b(?:cables?|wires?|lines?|runs?|pulls?|wiring|drops?)\b/.test(turns[t.i - 1].words),
          )
        )
          return false;
        if (/\b(?:both|all|either)\b.*\b(?:failed|faulty|damaged|dead)\b/.test(s)) return true;
        if (/\b(?:cancel|scratch|skip|forget|hold off on|don't do|do not do) (?:it|that|everything|all)\b/.test(s))
          return true;
        if (
          !disputed.test(s) &&
          !/\b(?:failed|damaged|bad cable|new count|replac\w* (?:that|the) (?:cable|wire))\b/.test(s)
        )
          return false;
        return (
          named(s) ||
          /\b(?:cables?|wiring|lines?|pulls?|runs?|drops?|ethernet|jacks?|those|them)\b/.test(s) ||
          cable.test(s)
        );
      })
    )
      continue;
    const after = local.filter((t) => t.i > i && !conditional.test(t.text));
    if (
      status === 'reuse' &&
      count === 1 &&
      row.endpoint !== 'data' &&
      !conditional.test(text) &&
      hasDevice(row, i) &&
      wire.every((v) => v.state === 'existing')
    ) {
      const pair = rows.filter((r) => r.endpoint === row.endpoint && r.evidence === evidence && r.status === 'reuse');
      const device = endpoint[row.endpoint];
      const joint =
        pair.length === 2 &&
        pair.every(
          (r) => r.locations === 1 && r.cablesPerLocation === 1 && valid(r.cites) && cited(r, i) && hasDevice(r, i),
        );
      // An installer can identify the existing devices as a counted group
      // rather than by room. Require the actual feeds and explicit use of
      // those same lines on the replacement pair, with no competing device.
      if (
        joint &&
        match?.state === 'existing' &&
        /\bboth (?:already )?have (?:a |an )?(?:network|data|ethernet|cat ?6) (?:cable|wire|line)s?\b/.test(text) &&
        requirements.filter((v) => v.role === row.endpoint && v.state === 'include').length === pair.length &&
        pair.every((r) => {
          const wires = atRoom(r, 'dataWire');
          return (
            wires.length === 1 &&
            wires[0].state === 'existing' &&
            wires[0].quantity === 1 &&
            valid(wires[0].cites) &&
            wires[0].cites.includes(i + 1) &&
            [i - 1, i, i + 1, i + 2].every((n) => cited(r, n))
          );
        }) &&
        local.some(
          (t) =>
            t.i === i - 1 &&
            t.installer &&
            device.test(t.text) &&
            !conditional.test(t.text) &&
            /\b(?:2|both) (?:are |of )(?:the |our |your )?(?:old|existing|current)\b/.test(t.text),
        ) &&
        after.some(
          (t) =>
            t.i === i + 1 &&
            t.installer &&
            /\bwe(?: can|'ll| will) (?:re)?use (?:both|these|those|the) (?:cables|lines|wires|drops)\b/.test(t.text) &&
            /\b(?:put in|install|fit|mount) 2\b/.test(t.text),
        ) &&
        after.some(
          (t) =>
            t.i === i + 2 && t.client && /^(?:all right|alright|okay|yes|good|fine|agreed|go ahead)[.!]?$/.test(t.text),
        )
      ) {
        verified.set(row, {});
        continue;
      }
      const use = after.some(
        (t) =>
          t.i <= i + 3 &&
          t.installer &&
          /\b(?:we|i)(?:'ll| will) .{0,48}\b(?:use|reuse|keep) (?:that|those|these|both|the (?:wires?|lines?|cables?))\b/.test(
            t.text,
          ),
      );
      if (!use) continue;
      if (
        named(text) &&
        /\b(?:a|1) (?:good|working|tested) (?:network |data |ethernet )?(?:line|drop|cable|wire)\b/.test(text)
      ) {
        verified.set(row, {});
        continue;
      }
      // For a joint test, reconcile the two explicitly named positions
      // against distinct included devices before applying the shared quote.
      if (
        !joint ||
        !/\b(?:a|1) (?:cable|wire|drop|line)\b.*\beach\b.*\bboth (?:check out|passed|test good|work)\b/.test(text) ||
        !after.some((t) => t.i <= i + 4 && t.installer && device.test(t.text) && /\b(?:each|both)\b/.test(t.text))
      )
        continue;
      if (
        local.some((t) => {
          if (t.i >= i || i - t.i > 5 || !t.client || conditional.test(t.text) || !pair.every((r) => cited(r, t.i)))
            return false;
          const positions = t.text.split(/\s+and\s+/);
          const assignments = positions.map((p) =>
            pair.filter((r) => names.get(r)!.some((n) => (' ' + place(p) + ' ').includes(' ' + n + ' '))),
          );
          return (
            positions.length === 2 &&
            positions.every((p) => /\b1 (?:by|at|in|over|on|near|above|behind)\b/.test(p)) &&
            assignments.every((matches) => matches.length === 1) &&
            assignments[0][0] !== assignments[1][0]
          );
        })
      )
        verified.set(row, {});
      continue;
    }
    if (
      status !== 'new' ||
      match?.state !== 'include' ||
      conditional.test(text.replace(/\bwe could (?=(?:pull|run|fish) )/, 'we will ')) ||
      /\b(?:existing|already|reuse|previous|supplied by|used to|instead|extra|spare|patch|approximately|about)\b/.test(
        text,
      )
    )
      continue;
    const amounts = [...text.matchAll(counted)];
    if (amounts.length !== 1 || Number(amounts[0][1]) !== count || !cable.test(spokenMeasures(evidence))) continue;
    if (row.endpoint === 'data') {
      // Two separate lines at one plate are a single pull when the
      // installer explicitly budgets, pulls and finishes them as a pair.
      if (
        count !== 2 ||
        !/\b(?:side by side|together|next to each other)\b.*\b(?:1|single|same) (?:wall |data )?plate\b/.test(text) ||
        later.some((t) =>
          /\b(?:(?:different|separate) (?:paths?|pulls?|routes?|plates?)|1 at a time|only 1|add (?:a |the )?third)\b/.test(
            t.words,
          ),
        ) ||
        (row.path && rows.some((r) => r !== row && r.path.toLowerCase() === row.path.toLowerCase()))
      )
        continue;
      const work = after.find(
        (t) =>
          t.installer &&
          !otherWork.test(t.text) &&
          /\b(?:pulling|running|fishing) (?:both|the pair)\b/.test(t.text) &&
          /\b(?:ends|terminat\w*)\b/.test(t.text) &&
          /\btest\w*\b/.test(t.text),
      );
      const request = local.some(
        (t) =>
          t.i < i &&
          t.client &&
          !conditional.test(t.text) &&
          /\b(?:(?:i|we)(?:'d)? (?:need|want|like)|give (?:me|us))\b.*\b1 for\b.+\b1 for\b/.test(t.text),
      );
      const budget =
        work &&
        after.some(
          (t) =>
            t.installer &&
            !otherWork.test(t.text) &&
            t.i <= work.i &&
            t.i >= work.i - 2 &&
            /\b(?:crew|team)\b/.test(t.text) &&
            /\b(?:pair|both)\b/.test(t.text) &&
            oneDuration(t.text)?.units,
        );
      if (
        request &&
        budget &&
        after.some(
          (t) =>
            t.installer &&
            t.i >= work.i &&
            named(t.text) &&
            /\b2 (?:[a-z]+ ){0,4}(?:connections|lines|drops|runs|cables)\b/.test(t.text),
        )
      )
        verified.set(row, {});
      continue;
    }
    if (count !== 1) continue;
    // A tentative customer walkthrough only becomes firm when a later
    // installer allowance repeats this cable and the customer approves it.
    if (
      hasDevice(row, i) &&
      named(text.split(/\bto\b/).at(-1) ?? '') &&
      /\b(?:pull|run|fish)\b.*\bfrom\b.*\bto\b/.test(text)
    ) {
      const budget = after.find(
        (t) =>
          t.installer &&
          !otherWork.test(t.text) &&
          oneDuration(t.text.replace(/\banother hour\b/, 'an hour'))?.units &&
          /\b(?:add|include|budget|allow|quote)\b/.test(t.text) &&
          named(
            /\b1 (?:[a-z]+ ){0,4}(?:cable|line|drop|wire|run)\b(?: (?:to|in|for) [a-z ]+)?/.exec(t.text)?.[0] ?? '',
          ) &&
          /\b(?:finish|terminat)\w* (?:at )?both ends\b/.test(t.text),
      );
      if (
        budget &&
        after.some(
          (t) =>
            t.i > budget.i &&
            t.i <= budget.i + 3 &&
            t.client &&
            /^(?:yes|good|great|okay|ok|agreed|go ahead|sounds good|do it)[.!]?$/.test(t.text) &&
            !turns.slice(budget.i + 1, t.i).some((v) => !v.installer || conditional.test(v.words)),
        )
      )
        verified.set(row, {});
      continue;
    }
    // A count can be a separate sentence between the route walk and
    // device placement. Require all three, the installer handoff and a
    // customer's explicit selection of that destination.
    const device = endpoint[row.endpoint];
    const route = local.find(
      (t) =>
        t.i === i - 1 &&
        t.installer &&
        named(t.text) &&
        !conditional.test(t.text) &&
        /\bfrom\b.*\b(?:to|into|through|via|under|above)\b/.test(t.text),
    );
    if (
      route &&
      hasDevice(row, i - 1) &&
      hasDevice(row, i + 1) &&
      /\b1 new\b/.test(text) &&
      after.some(
        (t) => t.i === i + 1 && t.installer && /\b(?:install|mount|put|fit)\b/.test(t.text) && device.test(t.text),
      ) &&
      after.some(
        (t) =>
          t.installer &&
          /\bwe(?:'ll| will)\b/.test(t.text) &&
          device.test(t.text) &&
          /\b(?:check|test|verify|connect|commission)\b/.test(t.text),
      ) &&
      after.some(
        (t) => t.client && named(t.text) && /\b(?:want|do|include|approve|go ahead|take care of)\b/.test(t.text),
      )
    )
      verified.set(row, {});
  }
  return verified;
}
