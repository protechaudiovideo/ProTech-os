import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { hoursToHundredths, laborHundredths } from '@shared/proposals/money';
import { networkFamily } from './prewire';
import { oneDuration } from './crew-duration';

export const tentativeTime =
  /\b(?:ballpark|max|tops|maximum|minimum|at most|at least|up to|give or take|or so|placeholder|rough estimate|for now|estimate only|a guess|example only|unconfirmed|from (?:another|the last) (?:job|visit|install\w*)|(?:we |i )?(?:billed|charged|invoiced|quoted) (?:that |it )?(?:last|yesterday|before)|approximate\w*|hypothetical)\b/;

// Catch a revision even when it appears after an intervening discussion.
// An unrelated rejected accessory (e.g. a shelf) does not change an
// agreed installation of equipment in a different scope.
export function revokeVisit(s: string) {
  s = s.replace(/^[^:\n]{1,44}:\s*/, '');
  if (
    /\b(?:(?:that was a mistake|i meant|we meant|i misspoke|i was wrong|that was wrong|scratch the number|change the duration)\b|\b(?:the job|the visit|the project|the quote|everything|all of (?:it|this)) (?:is |goes )?on hold|not moving forward|put (?:everything|the job|the work|it|that) on hold|never approved|stop (?:the )?(?:job|project|work|installation)|drop the work|(?:that|this|it) was (?:for )?(?:the |a )?(?:other|another|previous|different) (?:client|job|site|project)|cut (?:that|it) in half|correction\b|make (?:that|it) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten))\b/.test(
      s,
    )
  )
    return true;
  if (
    /\b(?:changed (?:my|our) minds?|(?:no,? )?let's wait\b|(?:do|handle|install|take care of) .{0,32}(?:myself|ourselves)|leave .{0,20}(?:install\w*|visit|the work|the job) off|(?:skip|cancel|forget|omit|remove|drop|hold off on) (?:the |those |that )?(?:pair|both|whole thing)|(?:do|did|does) not include (?:setup|install\w*|labor|commissioning|the whole)|only covers? (?:phase|part|the)|(?:per|each) (?:tech\w*|worker|installer|person)|(?:person|man|tech\w*)[- ]hours?|budget only|isn't approved|not approved|not billable|isn't billable|(?:includes?|covers?) .{0,30}\b(?:travel|clean[- ]?up|loading|procurement|driving|management)|(?:add|install|mount|bring|connect|configure|new total|set up) .{0,22}(?:more|additional|extra) (?:access points?|speakers?|devices?|cameras?|routers?|switches?))\b/.test(
      s,
    )
  )
    return true;
  return (
    /^(?:nope|never ?mind|cancel|forget it|skip it|let's hold off|hold off|maybe later|not now)(?: for now)?[.! ]*$/.test(
      s,
    ) ||
    /\b(?:correction|actually|make (?:that|it)|change (?:that|it|to)|revise\w*|revised|reduce|shorten|cut that|instead)\b.{0,65}\b(?:hours?|minutes?|hrs?|mins?|allowance|duration|crew time|labor)\b/.test(
      s,
    ) ||
    /\b(?:hours?|minutes?)\b.{0,28}\b(?:instead|less|shorter|off|too much)\b/.test(s) ||
    (/\b(?:(?:at )?no (?:extra )?(?:charge|cost)|no charge|no labor|complimentary|gratis|on the house|for free|unbilled|don't (?:charge|bill)|do not (?:charge|bill)|waive the (?:charge|labor|time)|non[- ]?billable)\b/.test(
      s,
    ) &&
      !/\b(?:additional|extra|separate) (?:calendar|buffer|reserve)\b/.test(s)) ||
    /\b(?:hold off|skip|omit|cancel\w*|exclude|drop (?:that|the|both)|forget|remove|leave out|never ?mind|do not|don't|defer\w*|withdraw\w*|scratch)\b.{0,42}\b(?:everything|all of it|the work|the job|the (?:whole |entire )?(?:project|install\w*|visit|request)|access points?|cameras?|router|switch|equipment swap|speakers?|bracket|television|tv|wireless installation|labor|setup|calibration|instruction|session)\b/.test(
      s,
    )
  );
}

export function revokedWiring(s: string) {
  return /\b(?:per (?:cables?|box|reel|spool|line|drop|path|route|run|pull|location|end|outlet)|no (?:new )?(?:wiring|runs?|cables?|lines?|pulls?|drops?)|(?:electrician|builder|contractor|customer|owner) (?:is|will|can|did|does|handles?) .{0,32}(?:pull|wir\w*|drop|cable|run)|(?:did|finished|completed|ran|pulled) .{0,34}(?:cables?|drops?|pulls?|wires?|lines?|runs?) already|(?:change|make) .{0,30}\b(?:cables?|lines?|runs?|drops?)|no (?:terminations?|labeling|testing)|(?:doesn't|won't|does not|will not) (?:include|cover) .{0,20}(?:ends|terminat\w*|label\w*|test\w*))\b/.test(
    s,
  );
}

// A visit can be agreed over several sentences. A calendar window, an
// outage prediction, or a time quoted for one installer is insufficient.
const directive =
  /\b(?:(?:i|we)(?:'ll| will| am going to| are going to) (?:have|set aside|budget|allow|put|block|plan|figure)|put (?:us|me|(?:our|the) (?:crew|team)) down|add|allow|budget|quote|set aside)\b/;
const group = /\b(?:crew|team|both of us together|all of us together|the two of us together|working together)\b/;
const whole =
  /\b(?:the (?:whole|entire) (?:thing|visit|installation|job|project)|(?:that|this)(?:'s| is) (?:the |our )?full (?:crew|team) allowance|(?:for|covers|includes) (?:everything|it all)|all[- ]in (?:for|including))\b/;
const field =
  /\b(?:instal{1,2}\w*|secure|hang|mount|set up|configure|reconnect|swap|replac\w*|connect|commission|pulling|test(?:ing)?)\b/;
const risk =
  /\b(?:if|assuming|maybe|minimum|up to|probably|either|until|pending|window|appointment|tentative|schedule only|scheduling|calendar|reserve|down ?time|outage|offline|disconnected|interrupt\w*|backup time|arrival|availability|between|example|earlier job|previous|yesterday|unpaid|free of charge|unbilled|no charge|no cost|per (?:tech\w*|person|man)|per[- ]person|labor[- ]hours|overtime|estimate only|not included|not for|not (?:the )?(?:whole|full)|not (?:a )?commit\w*|exclude\w*|except|plus|provisional|person[- ]hours?|project management|procurement|mobilization|closeout|travel time|load[- ](?:in|out)|clean[- ]?up)\b/;
const finished =
  /\b(?:finish\w* (?:at )?both ends|terminat\w*|(?:put|putting) (?:the )?ends on|punch\w* (?:it |them )?down)\b/;
const rejectWire =
  /\b(?:bundles?|per |each |drops? only|panels? only|only (?:for )?(?:pull|finish)\w*|(?:without|before|no) (?:finishing|testing|terminat\w*)|burial|trench\w*|boxes?|rolls?|reels?)\b/;

export function visitBudget(sentence: string, turn: string) {
  if (!directive.test(sentence) || !group.test(turn) || risk.test(sentence) || /[?]/.test(sentence)) return;
  const detail = turn
    .split(/(?<=[.!?;])\s+/)
    .filter(
      (s) =>
        !/[?]/.test(s) &&
        // An explicit disclaimer about outage duration is not an appointment window.
        !/\b(?:cannot|can't|won't|will not)\b.*\b(?:offline|down|outage|downtime)\b/.test(s),
    )
    .join(' ');
  if (risk.test(detail) || /\b(?:not|never|don't|can't|won't|decline\w*|wait for|come back|only if)\b/.test(detail))
    return;
  if (
    whole.test(detail) &&
    field.test(detail) &&
    /\b(?:on[- ]site|installation labor|crew (?:time|hours?|allowance))\b/.test(sentence) &&
    !/\b(?:extra|additional|another|only the|part of|separate|outside|plus)\b/.test(sentence) &&
    oneDuration(detail)
  )
    return { type: 'project' as const };
  if (!finished.test(detail) || rejectWire.test(sentence) || !/\b(?:crew|team)\b/.test(detail)) return;
  const specified =
    /\bfor (?:that |the |this )?(one|single|1|two|2|three|3|four|4|five|5|six|6|seven|7|eight|8|nine|9|ten|10|eleven|11|twelve|12)(?: [a-z0-9-]+){0,3} (?:cables?|lines?|drops?|pulls?|runs?)\b/.exec(
      sentence,
    );
  const pair =
    /\bfor (?:that |the |this )?pair\b/.test(sentence) && /\b(?:pull\w*|run\w*) (?:them )?both\b/.test(detail);
  const runs = pair
    ? 2
    : specified
      ? Number(specified[1]) ||
        'zero one two three four five six seven eight nine ten eleven twelve'.split(' ').indexOf(specified[1])
      : 0;
  if (specified && specified[1] === 'single') return { type: 'wire' as const, runs: 1 };
  if (runs > 0 && runs <= 12) return { type: 'wire' as const, runs };
}

// A router replacement on an intact network does not require the full
// catalog build time. Use a *confirmed* inclusive crew quote only on a
// fresh draft with an exact match and no field or history adjustments.
// Preserve each AP and switch allowance and the basic gateway setup floor.
// Any other disagreement leaves original hours intact for review.
export function creditSimpleSwap(
  plan: DraftPlan,
  tasks: NonNullable<EstimateReport['laborTasks']>,
  turn: string,
  target: number,
  original: number,
) {
  if (
    plan.labor.length ||
    plan.laborOption ||
    plan.pendingProducts?.length ||
    tasks.length !== 1 ||
    tasks[0].hours ||
    hoursToHundredths(tasks[0].credit) !== original ||
    !/^Network installation/.test(tasks[0].task) ||
    !/\b(?:full|whole|entire) (?:team|crew) allowance\b/.test(turn) ||
    !/\b(?:replace\w*|swap\w*)\b/.test(turn) ||
    !/\brouter\b/.test(turn) ||
    !/\bswitch\b/.test(turn) ||
    !/\baccess points?\b/.test(turn) ||
    !/\btest\w*/.test(turn) ||
    !/\b(?:includes?|covers?)\b/.test(turn)
  )
    return false;
  const spoken = [
    ...turn.matchAll(
      /\b(both|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)(?: (?:the|indoor|wireless|new|existing))* access points?\b/g,
    ),
  ];
  if (
    spoken.length !== 1 ||
    /\b(?:only|one of|except|no|not|exclude\w*|less|minus|without|some of|second router|two routers|two switches)\b/.test(
      turn,
    )
  )
    return false;
  const expected =
    spoken[0][1] === 'both'
      ? 2
      : Number(spoken[0][1]) ||
        'zero one two three four five six seven eight nine ten eleven twelve'.split(' ').indexOf(spoken[0][1]);
  const gear = plan.lines.filter((l) => !/^(?:parts (?:and|&) materials)$/i.test(l.sku));
  const family = (name: string) => gear.filter((l) => networkFamily(l) === name);
  const [router] = family('router'),
    [hub] = family('switch');
  const aps = family('access point');
  const n = aps.reduce((count, l) => count + l.quantity, 0);
  if (
    !router ||
    !hub ||
    router.quantity !== 1 ||
    hub.quantity !== 1 ||
    gear.length !== aps.length + 2 ||
    gear.some((l) => l.clientSupplied || !l.productId || l.quantity < 1 || l.source !== 'pricelist') ||
    n !== expected ||
    !n ||
    !plan.prewire?.length ||
    plan.prewire.some(
      (r) =>
        r.endpoint !== 'ap' ||
        r.status !== 'reuse' ||
        r.provisional ||
        r.cuts ||
        r.transition ||
        r.cablesPerLocation !== 1,
    ) ||
    plan.prewire.reduce((count, r) => count + (r.locations ?? 0), 0) !== n ||
    gear.reduce((sum, l) => sum + laborHundredths(l.quantity, l.laborHoursPerUnit), 0) !== original ||
    hub.laborHoursPerUnit < 0.75 ||
    aps.some((l) => l.laborHoursPerUnit !== 0.5)
  )
    return false;
  const previous = hoursToHundredths(router.laborHoursPerUnit);
  const replacement = previous + target - original;
  if (replacement < 75 || replacement >= previous) return false;
  router.laborHoursPerUnit = replacement / 100;
  tasks[0].credit = target / 100;
  tasks[0].basis =
    'The installer confirmed ' +
    target / 100 +
    ' crew hours for the network replacement including setup and testing. Reused feeds. Catalog total ' +
    original / 100 +
    ' hours. Gateway setup on this draft changes from ' +
    previous / 100 +
    ' to ' +
    replacement / 100 +
    ' hours. Switch and access points unchanged.';
  return true;
}
