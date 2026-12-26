import { oneDuration, elapsedParts } from './crew-duration';
import { tentativeTime, revokeVisit } from './crew-visit-budget';

type Turn = { seller: boolean; text: string };
type Block = { units: number; people: number; sentence: string };
export type VisitBlocks = {
  index: number;
  blocks: Block[];
  units: number;
  personUnits: number;
  runs?: number;
};

export function spokenTurns(source: string): Turn[] {
  return source
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/\r?\n/)
    .map((s) => {
      const t = s.trim().replace(/^(?:\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?\s*)+/, '');
      const m = /^(ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|estimator|integrator)\s*:\s*/.exec(t);
      return { seller: !!m, text: t.slice(m?.[0].length || 0).trim() };
    });
}

const approved =
  /^(?:client|homeowner|customer|owner|buyer|manager)\s*:\s*.*\b(?:yes|okay|ok|exactly|agreed|all right|let's go with that|fine by me|is fine|perfect|put me down|sounds (?:good|right)|works for (?:me|us)|that works|sounds great|go (?:right )?ahead|let's do (?:it|that)|that's (?:fine|right|good)|put it down|write it up)\b/;
const timeRisk =
  /\b(?:past|used to|would have|had planned|was thinking|originally|last week|earlier|yesterday|spent|took|last (?:job|time|year|visit)|if we|might|could|maybe|roughly|about|around|probably|expect|guess|usually|typically|assuming|approx\w*|up to|tops|less than|more than|i think|possibly|hypothetical|example|travel|driving|per|each|apiece|slot|delay|out of town|drive time|traffic|call back|window|appointment|availability|breaks?|standing by|waiting|on hold|scheduling|reserve|calendar|buffer|downtime|outage|lose access|offline|delivery|unpaid|unbilled|non[- ]?billable|billed|invoice|person[- ]?hours?|(?:man|worker|tech(?:nician)?)[- ]?hours?|payroll|overtime|combined|staff hours|outside|load[- ]?(?:in|out)|trash|mobilization|closeout|management|procurement|off the record|private|confidential|passcode|password|credential\w*|instead|optional|excluding|separate charge|no charge|at no cost|free|complimentary|beyond|at most|at least|extra trip|in parallel|overlap\w*|simultaneous\w*)\b|[$@<>]/;
const technical =
  /\b(?:mount\w*|instal\w*|connect\w*|hook\w*|reconnect\w*|hang\w*|lesson|remote|picture check|putting .{0,25} (?:up|in)|wir\w*|pull\w*|terminat\w*|plates?|commission\w*|program\w*|pair\w*|calibrat\w*|tun(?:e|ing) (?:the |this )?(?:room|sound|audio|speakers?)|configur\w*|test\w*|set(?:ting)? up|setup|train\w*|show\w*|demonstrat\w*|teach\w*|walk\w* .{0,18}through)\b/;
const change =
  /\b(?:retract\w*|stop|withdraw\w*|cancel\w*|scratch|correction|misspoke|instead|changed? (?:our minds?|my mind|the (?:plan|time|hours|visit|work|crew))|changed? (?:that|it) to|on hold|different (?:number|staffing|crew)|forget (?:that|about it)|hold off|do it myself|do that myself|(?:will not|won't) be (?:coming|there|on site)|no more (?:labor|time|work|setup)|skip (?:the|that|it|those)|leave (?:it|that) out|never mind|reduced?|shorter (?:time|visit|appointment|installation)|later visit|come back|can't (?:approve|commit|agree)|don't (?:want|approve|include|allow|agree|do|bill|charge)|do not (?:want|approve|include|allow|agree|do|bill|charge))\b/;
const answerRisk =
  /\b(?:unless|except|but|only if|later|maybe|if|not|no|wait|don't|do not|pass|i'll think|too (?:long|much)|tentative|can't)\b/;
const transition = /^(?:and )?(?:after (?:that|we (?:finish|wrap up))|then|next|once (?:that's|we're) done)\b/;
const extra = /\b(?:another|additional|extra|more|separately|on top)\b/;
const solo =
  /\b(?:by myself|on my own|(?:stay|finish) (?:up )?solo|(?:i'll|i will) (?:do|handle|cover) (?:it|this|that) myself|(?:just|only) me|(?:the )?only one here|i(?:'ll| will) (?:stay |work |be (?:there )?)?(?:solo|alone)|one (?:installer|tech(?:nician)?) (?:alone|only))\b/;

function staffing(s: string) {
  const sizes = new Set<number>();
  if (solo.test(s)) sizes.add(1);
  if (
    /\b(?:me (?:and|with) (?:another|a second|one more|an?) (?:installer|technician|tech|assistant|helper)|both of us|us both|(?:my |the )?(?:helper|assistant|partner) and i|we(?:'re| are) both|(?:a|my|one) helper (?:will be )?with me)\b/.test(
      s,
    )
  )
    sizes.add(2);
  const group = /\b(?:team|crew|group) of (one|two|three|four|[1-4])\b/.exec(s);
  if (group) sizes.add(Number(group[1]) || ['zero', 'one', 'two', 'three', 'four'].indexOf(group[1]));
  const additional =
    /\b(?:(?:i'll|i will) (?:bring|have) (one|two|three|[1-3]) (?:other )?(?:helpers?|guys|techs?|technicians?|installers?) with me|me and (one|two|three|[1-3]) (?:other )?(?:helpers?|guys|techs?|technicians?|installers?))\b/.exec(
      s,
    );
  if (additional) {
    const word = additional[1] ?? additional[2];
    sizes.add(1 + (Number(word) || ['zero', 'one', 'two', 'three'].indexOf(word)));
    s = s.replace(additional[0], '');
  }
  for (const m of s.matchAll(/\b(one|two|three|four|\d+) (?:of us|installers?|techs?|technicians?)\b/g))
    sizes.add(Number(m[1]) || ['zero', 'one', 'two', 'three', 'four'].indexOf(m[1]));
  const [n] = sizes;
  return sizes.size === 1 && n >= 1 && n <= 4 ? n : undefined;
}

const direction =
  /^(?:(?:we|i)(?:'ll| will|'d) (?:have|allow|need|budget|put down|carry|figure)|(?:i|we) need|(?:let's )?(?:give (?:me|us|the (?:two|three|four|[2-4]) of us)|book (?:me|us)|allow|plan (?:on|for)|figure|count on|make it|carry|put (?:me|us|us both|the (?:two|three|four|[2-4]) of us) (?:down|on)|budget|set aside))\b/;
const whole =
  /\b(?:in total|total|start to finish|all[- ]in|altogether|do the (?:whole|entire) job|for (?:the|this) (?:whole |entire )?(?:job|visit|install\w*|thing|crew|team)|from (?:when|the time) .{0,55}(?:until|to the time|to when)|whole way|(?:work|working|both|here) together (?:for )?the whole time|through the end|from beginning to end)\b/;
const partial =
  /\b(?:just the|only the|only covers|only includes|before (?:we|i)|after (?:that|we|i)|for (?:the |this )?(?:first|last|one|second) (?:part|visit|phase|room)|just for|only for|part of|separate from|for one room)\b/;
const together =
  /\b(?:together|side by side|at the same time|(?:the |all )?(?:two|three|four|[2-4]) of us (?:here|start|working)|whole crew|all of us here)\b/;
const complete =
  /\b(?:(?:this|that|it) (?:covers|includes)|that's (?:putting|installing|the |connecting)|that time takes us through|all in that time|(?:to the time|to when) we're done|by the end of|until we(?:'ve| have) got)\b/;
const leaving =
  /\b(?:(?:send|let) (?:him|her|them|(?:my|the) helper) (?:go|on|home)|(?:after|when|once) (?:he|she|they|the helper) (?:goes|leaves?|go|heads? out)|(?:he|she|the helper)(?:'ll| will) (?:leave|go|head out)|(?:he|she|the helper) (?:leaves|goes|heads out)|(?:finish|stay) (?:up )?(?:solo|on my own|by myself))\b/;

// For a stated start/finish pair multiply the staffing only for payroll.
// Role descriptions ("one of us feeds") cannot change the crew size.
function everyone(text: string, first: string, repeated = false) {
  // Ignore a topic-setting phrase outside the duration, e.g. "Just the wires."
  // The same words in a timed clause may limit the work and must remain.
  const scope = text
    .replace(/\bjust the way it is\b/g, '')
    .replace(/^(?:(?:yes|correct|right)[, ]+)?just the (?:wired connections|wires|data drops|wiring|lines)\.\s+/, '');
  const count = staffing(text.replace(/\bone of us (?=(?:goes|feeds|works|runs|pulls|handles|fishes|will)\b)/g, ''));
  if (!count || !technical.test(text) || partial.test(scope)) return;
  const assignment =
    /\b(?:i|we|all|of us|crew|team)(?:'ll| will|'m| are)?\b.{0,45}\b(?:work\w*|spend\w*|put(?:ting)? down|put a crew|bring|handle|do the (?:whole|entire) job)\b/.test(
      first,
    );
  const included =
    complete.test(text) ||
    /\b(?:from (?:when |the time )?(?:we|i) start\b.{0,55}\bthrough|right through|(?:working )?together the whole (?:way|time)|that gets|that takes|that gives|that allows|we (?:all )?(?:work|stay) through)\b/.test(
      text,
    );
  if (!direction.test(first) && !assignment) {
    const written =
      /\b(?:we're at|we are at|that comes to|that makes)\b/.test(first) &&
      /\b(?:put down|write up|quote|allow|carry)\b/.test(text) &&
      whole.test(text);
    if (!written || !technical.test(first)) return;
  } else if (count === 1) {
    // A direct assignment of the installation to the speaker can also
    // define an entire solo visit without the word "total".
    const assigned =
      /\bfor me to\b/.test(first) &&
      technical.test(first) &&
      /\b(?:walk|run|go|take|talk)\b.{0,16}\bthrough\b|\bshow you\b/.test(first);
    if (!(included && (whole.test(text) || /\b(?:book me|book us|put me down)\b/.test(first))) && !assigned) return;
  } else if (
    !included ||
    !(
      whole.test(text) ||
      together.test(first) ||
      repeated ||
      (assignment && /\b(?:hours?|minutes?) straight\b/.test(first))
    )
  )
    return;
  return count;
}

// A repeated duration can describe one common finish, a final portion of
// an inclusive budget, or another work period. Require evidence for exactly
// one interpretation. No estimates are derived from payroll or availability.
function periods(text: string): Block[] | undefined {
  // In "split up to pull", the words "up to" do not qualify a duration.
  text = text.replace(/\bsplit up to (?=(?:pull|run|feed|label|install|mount|test|connect)\b)/g, 'split to ');
  if (text.length > 1400 || tentativeTime.test(text) || change.test(text) || !technical.test(text)) return;
  const statements = text.split(/(?<=[.!;])\s+/);
  const timed = statements.filter((s) => elapsedParts(s).length);
  if (!timed.length || timed.length > 2) return;
  const [first, second] = timed;
  const t = oneDuration(first);
  if (!t?.units || t.units > 800 || extra.test(first)) return;
  const next = second && oneDuration(second);
  const repeated =
    next &&
    next.units === t.units &&
    /\bapiece\b/.test(first) &&
    /\b(?:two|three|four|[2-4]) of us\b/.test(first) &&
    /\b(?:we |we'll )?(?:all )?start together\b/.test(text) &&
    /\bby the end of those\b/.test(second) &&
    technical.test(second) &&
    !extra.test(second);
  // Preserve unrelated asides. Every timed clause must pass the same
  // risk screens even if it isn't the first or last sentence in a turn.
  const evidence = statements.filter(
    (s) => timed.includes(s) || technical.test(s) || staffing(s) || whole.test(s) || complete.test(s),
  );
  const checked = (repeated ? text.replace(/\bapiece\b/, '') : text)
    .replace(/\bshow(?:n|ing)? (?:you|them) around (?:it|the (?:system|app))\b/g, 'show you')
    .replace(
      /\b(?:show(?:ing)? (?:you|them) on|testing|test|checking|check|number|label|from) each (?:phone|device|line|run|connection|end)\b/g,
      'test',
    );
  if (
    timeRisk.test(checked) ||
    /\b(?:while|within|during|for now|included in|waiting|wait for|appointment|unless|pending|instead|estimated|ballpark|excluding|only if|roughly|provisional|forecast|in parallel|overlap\w*)\b/.test(
      text,
    ) ||
    evidence.some(
      (s) =>
        /\?|\b(?:if|not|never|won't|don't|no longer|exclude|except|plus|without|only for|or|unless|skip|nothing|optional|planning only|guess|hypothetically|can take)\b/.test(
          s,
        ) ||
        (/\bbetween\b/.test(s) &&
          (timed.includes(s) || /\bbetween\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/.test(s))),
    )
  )
    return;
  if (second && /\bat the same time\b/.test(text)) return;
  if (!second || repeated) {
    const people = everyone(text, first, !!repeated);
    if (people) return [{ units: t.units, people, sentence: first }];
    return;
  }
  if (!next || !next.units || next.units > 400 || !technical.test(second)) return;
  const index = statements.indexOf(second);
  const prior = statements.slice(0, index).join(' ');

  // "The last N minutes are just me" is already inside the total.
  if (whole.test(first) || /^(?:the )?(?:final|last) /.test(second)) {
    const later = statements.slice(index + 1).join(' ');
    const before = /\bbefore (?:that|then)\b/.test(later) && technical.test(later);
    const joined = /\b(?:first|initial)\b/.test(prior) && /\btogether\b/.test(prior) && technical.test(prior);
    const people = staffing(before ? later : prior);
    // A stated opening interval and the closing solo portion must
    // reconcile to the full visit before any charge can be added.
    const declared =
      /\b(?:first|initial) ([\d.]+|one|two|three|four|five|six|seven|eight)(?= (?:to |getting|working|putting|hanging|mounting|installing|on ))/.exec(
        prior,
      );
    const elapsed = declared && oneDuration(declared[1] + ' hours')?.units;
    if (
      !direction.test(first) ||
      !people ||
      people < 2 ||
      staffing(second) !== 1 ||
      !/^(?:the )?(?:final|last) /.test(second) ||
      extra.test(second) ||
      !(before || (joined && elapsed && elapsed + next.units === t.units)) ||
      next.units >= t.units ||
      !(whole.test(first) || (joined && /\b(?:put us down|book us|plan for|allow)\b/.test(first)))
    )
      return;
    return [
      { units: t.units - next.units, people, sentence: first },
      { units: next.units, people: 1, sentence: second },
    ];
  }
  const people =
    staffing(first) ??
    staffing(
      prior
        .split(/(?<=\.)\s+/)
        .filter((s) => !solo.test(s))
        .join(' '),
    );
  const release = leaving.test(prior + ' ' + second);
  const follow = /\b(?:give me|for me to|i'll take|i will take)\b/.test(second);
  const sole = solo.test(statements[index - 1]) && !elapsedParts(statements[index - 1]).length;
  const namedSolo =
    staffing(second) === 1 ||
    (!staffing(second) &&
      release &&
      (sole || (people === 2 && (follow || /\bi(?:'ll| will) (?:stay|remain|finish|continue)\b/.test(second)))));
  const sequential = transition.test(second) || release;
  const additional = extra.test(second) || (release && follow);
  const priority =
    direction.test(first) ||
    /\b(?:(?:of us|and i|we) will (?:spend|work|take)|i'm (?:allowing|budgeting)|we're (?:allowing|budgeting))\b/.test(
      first,
    ) ||
    (/\bfor the first\b/.test(first) && release && direction.test(second));
  if (
    !priority ||
    !people ||
    people < 2 ||
    !namedSolo ||
    !sequential ||
    !additional ||
    !technical.test(prior) ||
    /\b(?:total|all[- ]in|start to finish|including|includes|of that|of those|of the|part of|last|first half|leaves? early|only)\b/.test(
      first + ' ' + second,
    )
  )
    return;
  return [
    { units: t.units, people, sentence: first },
    { units: next.units, people: 1, sentence: second },
  ];
}

function wireCount(text: string) {
  const m =
    /\b(?:labor[- ]only|only (?:the )?labor)\b.{0,48}\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+) (?:data |cat ?6 |network )?(?:runs?|drops?|pulls?|lines?|cables?)\b/.exec(
      text,
    );
  if (m)
    return (
      Number(m[1]) || 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ').indexOf(m[1])
    );
}

const labeledOwner = /^(?:client|homeowner|customer|owner|buyer|manager)\s*:/;
const explicitApproval =
  /\b(?:go (?:right )?ahead (?:with |and (?:do|include|add|book|write|put|quote|schedule)|$)|let's (?:do (?:it|that)|go with (?:that|it))|write (?:it|that) up|that's exactly what (?:we|i) (?:want|would like)|i agree to (?:that|the work)|we agree to (?:that|the work))\b/;
const lesson = /\b(?:show(?:ing)?|lesson|teach\w*|walk(?:ing)? .{0,15}through|training|practice|demonstrat\w*)\b/;
const adjustment =
  /\b(?:no|not|can't|won't|don't|shouldn't|cannot|couldn't|unsure|might|may|maybe|only if|unless|instead|skip|cancel\w*|not yet|change\w*|defer\w*|reconsider|uncertain|too (?:much|long)|invalid|decline|incorrect|hold|wait|disagree|reject|depends|different|price|cost|charg\w*|bill\w*|free|discount|tentative|wrong|alternative|pending|approve later|later visit|later date|option\w*|another (?:job|visit|client|company|project)|forget|ignore)\b|[$<>]/;

// Sometimes the client clarifies the handoff before saying yes. Keep the
// exchange short and require an explicit, unqualified order directly after
// the installer restates that same work. A later unrelated "okay" is not
// consent to earlier hours. Do not skip a negotiation or a change in staff.
function confirmation(turns: Turn[], n: number) {
  const reply = turns[n + 1];
  if (!reply || reply.seller || !labeledOwner.test(reply.text)) return;
  if (
    approved.test(reply.text) &&
    !answerRisk.test(reply.text) &&
    !/\b(?:too expensive|rejected?|price objection|cannot afford|won't|i disagree|don't agree|at no cost|for free|no charge|discount|remove the|different (?:staff|people|team|price)|still deciding|subject to|once (?:i|we) approve)\b/.test(
      reply.text,
    ) &&
    !/:\s*(?:is|are|would|could|can|will|do|did)\b[^.!?]*\?/.test(reply.text.split(/(?:[.!])\s/)[0])
  )
    return reply;
  const proposal = turns[n].text;
  if (!lesson.test(proposal)) return;
  for (const offset of [3, 5]) {
    const order = turns[n + offset];
    if (
      !order ||
      order.seller ||
      !approved.test(order.text) ||
      !explicitApproval.test(order.text) ||
      answerRisk.test(order.text) ||
      adjustment.test(order.text) ||
      /\?/.test(order.text)
    )
      continue;
    const recap = turns[n + offset - 1];
    if (
      !recap.seller ||
      !/\b(?:we|i)(?:'ll| will)\b/.test(recap.text) ||
      !/\b(?:connect\w*|reconnect\w*|setup|set up|instal\w*|mount\w*|hang\w*)\b/.test(recap.text) ||
      !/\b(?:show\w*|lesson|training|teach\w*|go over|demonstrat\w*|walk\w* .{0,15}through)\b/.test(recap.text)
    )
      continue;
    const between = turns.slice(n + 1, n + offset);
    if (
      between.some(
        ({ text, seller }, i) =>
          seller !== (i % 2 === 1) ||
          (!seller && !labeledOwner.test(text)) ||
          text.length > 520 ||
          adjustment.test(text) ||
          staffing(text) ||
          elapsedParts(text).length ||
          /\b(?:labor|crew|time|duration|hours?|minutes?|personnel|staff\w*|techs?|technicians?|installers?|helpers?|costs?|money|dollars?|extra|commission|budget|how long|available|instead|except|before i agree)\b/.test(
            text,
          ) ||
          /\bif\b/.test(text.replace(/\bsee if (?:we|i) can get (?:anything|something|a refund|credit) back\b/g, '')) ||
          /\bbut\b/.test(text.replace(/\bbut (?:we're|i'm) leaving (?:that|it) alone\b/g, '')),
      )
    )
      continue;
    if (
      !/:\s*(?:(?:good|great|fine|okay|sounds good)[.!]|(?:i'd|we'd) like to (?:try|practice|see|learn)\b)/.test(
        reply.text,
      )
    )
      continue;
    return order;
  }
}

/** A model citation by itself can never authorize a new work period. */
export function agreedBlocks(turns: Turn[]): VisitBlocks | undefined {
  const occupied = turns.map((t, i) => ({ ...t, i })).filter((t) => t.text);
  const timed = occupied.filter((t) => t.seller && elapsedParts(t.text).length);
  if (timed.length !== 1) return;
  const [candidate] = timed;
  const n = occupied.indexOf(candidate);
  const reply = confirmation(occupied, n);
  if (
    !reply ||
    reply.seller ||
    !approved.test(reply.text) ||
    answerRisk.test(reply.text) ||
    /\b(?:too (?:much|long)|decline|i disagree|nope|reject|depends|not sure|different price|not ready|just a guess)\b/.test(
      reply.text,
    )
  )
    return;
  const blocks = periods(candidate.text);
  if (!blocks) return;
  const after = occupied.slice(n + 1);
  if (
    after.some(
      (t) =>
        change.test(t.text) ||
        (t !== reply &&
          /\b(?:only send|just send|another (?:installer|tech|helper)|without (?:the |your )?helper|fewer (?:people|techs|installers)|change (?:staffing|the arrangement)|do it alone)\b/.test(
            t.text,
          )) ||
        revokeVisit(t.text) ||
        /\b(?:skip|remove|omit|disregard|ignore|cancel|drop)\b.{0,40}\b(?:install\w*|time|labor|work|hours?|visit|setup|training|lesson|quote|job|project)\b/.test(
          t.text,
        ) ||
        /^(?:[^:]{1,40}:\s*)?(?:no|nope|skip it|don't|drop that|never ?mind|forget it|not now)[.! ]*$/.test(t.text) ||
        (t !== reply && elapsedParts(t.text).length),
    )
  )
    return;
  const units = blocks.reduce((sum, b) => sum + b.units, 0);
  // An affirmative word followed by a different head count is a
  // counteroffer. A change in staffing needs its own sequence.
  const echoedCrew = [
    ...reply.text.matchAll(
      /\b(one|two|three|four|five|six|\d+) (?:of you|people|persons?|guys|techs?|technicians?|installers?)\b/g,
    ),
  ];
  if (
    echoedCrew.some(
      (m) =>
        (blocks.length !== 1 &&
          !(
            blocks[1].people === 1 &&
            /^(?:,? (?:and )?then (?:just |only )?you(?: alone| by yourself)?\b)/.test(
              reply.text.slice(m.index! + m[0].length),
            )
          )) ||
        (Number(m[1]) || ['zero', 'one', 'two', 'three', 'four', 'five', 'six'].indexOf(m[1])) !== blocks[0].people,
    )
  )
    return;
  const echoed = elapsedParts(reply.text);
  if (echoed.length) {
    const confirmation = oneDuration(reply.text);
    if (
      !confirmation ||
      confirmation.units !== units ||
      /\b(?:too|less|more|per|each|about|instead|only|or so|another|extra|personal|appointment|available|per person|payroll|apiece)\b/.test(
        reply.text,
      )
    )
      return;
  }
  const follow = occupied[n + 2];
  const runs =
    follow?.seller && !timeRisk.test(follow.text) && !/[?]|\b(?:skip|not|never|don't|won't|without)\b/.test(follow.text)
      ? wireCount(follow.text)
      : undefined;
  return {
    blocks,
    units,
    index: candidate.i,
    personUnits: blocks.reduce((sum, b) => sum + b.people * b.units, 0),
    ...(runs && runs > 0 && runs <= 12 ? { runs } : {}),
  };
}

// Never use this path to set a price. The technical split is clear but
// approval was insufficient. Surface the full gap instead of showing only
// one period or silently dropping training from the private review.
export function unconfirmedSplit(turns: Turn[]) {
  const timed = turns.filter((t) => t.seller && elapsedParts(t.text).length);
  if (timed.length !== 1) return;
  const index = turns.indexOf(timed[0]);
  const parts = periods(timed[0].text);
  if (!parts || parts.length !== 2) return;
  for (const turn of turns.slice(index + 1)) {
    if (
      elapsedParts(turn.text).length ||
      change.test(turn.text) ||
      revokeVisit(turn.text) ||
      adjustment.test(turn.text) ||
      answerRisk.test(turn.text) ||
      staffing(turn.text) ||
      timeRisk.test(turn.text)
    )
      return;
  }
  return { index, units: parts[0].units + parts[1].units };
}
