// Keep staffing, downtime and chargeable elapsed work separate. Entries below
// require an independently verified job. No duration from an AI-written
// summary, an attendance window or a rate gets to authorize new charges.
import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { hoursToHundredths, laborHundredths } from '@shared/proposals/money';
import { elapsedParts } from './crew-duration';
import { retainedVisit } from './installation-retained-visit';
import { ownedNetworkVisit } from './installation-owned-network';
import { verifiedZoneWork } from './installation-zone-order';

type Work = 'displayPair' | 'surround' | 'showroom' | 'zones';
type Tasks = NonNullable<EstimateReport['laborTasks']>;
type Turn = { seller: boolean; text: string };
const proposed =
  /\b(?:while|simultaneous\w*|parallel|at the same time|overlap\w*|within|part of|instead|if|maybe|might|could|perhaps|tentative|hopefully|figure out|for example|would have|used to|last time|expect|approximately|around|about (?:a|\w+) (?:hour|minutes?)|up to|no more than|optional|separately priced|ballpark|roughly|at least|instead of|either|between|window)\b/;
const notLabor =
  /\b(?:fit inside|already included|outage|offline|downtime|interruption|no music|off[- ]site travel|crew[- ]?days?|overtime|each|per|apiece|person[- ]?hours?|man[- ]?hours?|tech(?:nician)?[- ]?hours?|payroll|total across|hourly|per person|per tech|drive time|travel|mobili[sz]ation|wait(?:ing)?|appointment|buffer|hold time|delivery|lunch|traffic|availability|on the clock|manag\w+|procurement|trash|load[- ]?(?:out|in)|clean[- ]?up|free|gratis|unbilled|no charge|no cost|off the bill|at our expense|part of the fee|already billed|estimate only|billed|paid|unless|yesterday|elsewhere|historical|previous|took|spent|quoted|off the record|private|confidential|ignore|disregard)\b/;
const revoked =
  /\b(?:cancel\w*|hold off|instead|forget (?:that|it)|scrap (?:that|it)|never ?mind|scratch (?:that|it)|reconsider|changed my mind|change (?:that|it|the hours)|put (?:it|that) on hold|skip (?:it|that)|not now|different plan|call it off)\b|\b(?:don't|won't|will not|no|skip|remove|leave out|do not|only|drop|no longer|not doing)\b.{0,35}\b(?:quote|hours?|minutes?|additional|extra|return|visit|labor|bench|setup|programming|instruction|layout|demonstration|mounting|install\w*|training|come back|second trip|labor)\b/;
const labels: Record<Work, [string, string]> = {
  displayPair: ['First display and setup', 'Second display and setup'],
  surround: ['Installation and calibration', 'Guide and staff training'],
  showroom: ['Bench preparation', 'On-site installation and testing'],
  zones: ['Layout and wiring inspection', 'Finish, connection and instruction'],
};
function withoutIncludedOutage(s: string) {
  // "Ten minutes of those two hours" describes service interruption. Only
  // remove a subordinate, included outage. Never delete a change or refusal.
  return s
    .split(/(?<=[.!?;])\s+/)
    .filter(
      (t) =>
        !(
          /\b(?:outage|swap|offline|no music|without sound)\b[^.!?]*\bminutes?\b[^.!?]*\b(?:of (?:that|the|those)|included in|part of|during|within)\b[^.!?]*\bhours?\b/.test(
            t,
          ) &&
          !/\b(?:skip|don't|remove|change|instead|omit|cancel|exclude|forget|extra|another|plus|additional|separate|no labor)\b/.test(
            t,
          )
        ),
    )
    .join(' ');
}
function assignments(work: Work, s: string) {
  s = withoutIncludedOutage(s);
  for (const sentence of s.split(/(?<=[!?;])\s+|\.(?!\d)\s+/)) {
    if (!/\b(?:hours?|minutes?|hrs?|mins?)\b/.test(sentence)) continue;
    if (
      notLabor.test(sentence) ||
      proposed.test(sentence) ||
      sentence.includes('?') ||
      /\b(?:to|or|through)\s+(?:\d+|[a-z]+)(?: crew)?[ -](?:hours?|minutes?)\b|\b(?:no|not|was|were|didn't|don't|won't|guess|rough)\b|\d\s*[-–/]\s*\d/.test(
        sentence,
      )
    )
      return;
  }
  // A stated outage is part of the installation, never a third task.
  const duration = elapsedParts(s);
  if (duration.length !== 2 || duration.some((d) => d.extra || d.units < 1 || d.units > 1200)) return;
  const [first, second] = duration;
  const together = /\b(?:together|two of us|the crew|the team|both of us)\b/;
  const solo = /\b(?:alone|by myself|on my own|just me|solo)\b/;
  const atSite =
    /\b(?:at (?:your|the) (?:house|place|store|shop|site)|on[- ]?site|in (?:the|your) (?:store|showroom))\b/;
  const a = first.before,
    b = first.after,
    c = second.after.split(/[.!?]/)[0];
  switch (work) {
    case 'showroom':
      if (
        !/\b(?:put|allow|budget|plan|include)\b.{0,16}$/.test(a) ||
        !/\b(?:bench|shop time|prepar\w*)\b/.test(a + ' ' + b) ||
        !/\b(?:then|plus|followed by|another|and)\b/.test(b) ||
        !atSite.test(c)
      )
        return;
      break;
    case 'displayPair':
      if (
        !/\b(?:allow(?:ing)?|plan(?:ning)?|putting|including|budget(?:ing)?)\s*$/.test(a) ||
        !/\bin (?:the|that|your) [a-z]/.test(b) ||
        !together.test(b) ||
        !/\b(?:plus|and|then)\s*$/.test(b) ||
        !/\bin (?:the|that|your) [a-z]/.test(c)
      )
        return;
      break;
    case 'surround':
      if (
        !/\b(?:allow|budget|include|put in|plan)\s*$/.test(a) ||
        !together.test(b) ||
        !/\bcalibrat\w*\b/.test(b) ||
        !/\b(?:another|extra|additional|plus)\s*$/.test(b) ||
        !solo.test(c) ||
        !/\b(?:guide|sheet|demonstrat\w*|train\w*|show|walkthrough)\b/.test(c)
      )
        return;
      break;
    case 'zones':
      if (
        !/\b(?:have|allow|include|plan|put in|budget)\s*$/.test(a) ||
        !solo.test(b) ||
        !/\b(?:layout|inspect\w*|check\w*|walkthrough)\b/.test(b) ||
        !/\b(?:then|next|second|come back|return)\b/.test(b) ||
        !/\b(?:finish|trim|install)\b/.test(b) ||
        !together.test(b + ' ' + c) ||
        !/\b(?:wire|ends|terminat\w*|speaker\w*|connect\w*)\b/.test(c)
      )
        return;
      break;
  }
  const total = first.units + second.units;
  return {
    total,
    basis: labels[work].map((label, i) => label + ' ' + duration[i].units / 100 + ' crew h').join('. ') + '.',
  };
}

export function pairedHours(work: Work, turns: Turn[]) {
  const found = turns.flatMap(({ seller, text }, i) => {
    if (!seller || !/\b(?:hours?|minutes?|mins?|hrs?)\b/.test(text)) return [];
    const match = assignments(work, text);
    if (
      !match ||
      turns
        .slice(i)
        .some(
          (t) =>
            revoked.test(withoutIncludedOutage(t.text)) ||
            /^(?:[^:]{1,42}: )?(?:no|nope|skip it|pass)[!. ]*$/.test(t.text),
        ) ||
      turns
        .slice(i + 1)
        .some(
          (t) =>
            elapsedParts(withoutIncludedOutage(t.text)).length > 0 ||
            /\b(?:no charge|at our expense|unbilled|waive\w*|already included|free|on the house)\b/.test(t.text),
        )
    )
      return [];
    return [match];
  });
  return found.length === 1 ? found[0] : undefined;
}

export type VisitScope = { title: string; summary: string; scope: string };
export type VisitResult = { scope?: VisitScope; retained?: 'surround' | 'network' | 'display' };

/** Keep a confirmed total inclusive of labor already on the sold line or the
 * verified task. Decline to combine independent manual estimates. */
export function addVisit(plan: DraftPlan, tasks: Tasks, source: string, turns: Turn[]): VisitResult | undefined {
  if (
    plan.pendingProducts?.length ||
    plan.labor.some((l) => !l.key.startsWith('task-')) ||
    plan.laborOption ||
    tasks.some((t) => /held for/i.test(t.basis))
  )
    return;
  const credit =
    plan.lines.reduce((s, l) => s + laborHundredths(l.quantity, l.laborHoursPerUnit), 0) +
    plan.labor.reduce((s, l) => s + hoursToHundredths(l.hours), 0);
  const network = ownedNetworkVisit(plan, source);
  if (
    network &&
    !credit &&
    !tasks.length &&
    !plan.labor.length &&
    !plan.lines.length &&
    network.hours > 0 &&
    network.hours <= 24 &&
    !plan.pendingProducts?.length
  ) {
    const { room, hours, switchHours, radios, extra, title, summary, scope, workRoutes } = network;
    const task = 'Set up existing network equipment';
    if (extra && (!extra.room || !extra.hours || extra.hours < 0 || extra.hours > 4)) return;
    plan.labor.push({ key: 'task-owned-network', description: task, room, hours, note: '' });
    tasks.push({
      task,
      hours,
      credit: 0,
      basis:
        'Switch migration and checks ' +
        switchHours +
        ' crew h. Fitting and testing ' +
        radios +
        ' client-supplied access points ' +
        (hoursToHundredths(hours) - hoursToHundredths(switchHours)) / 100 +
        ' crew h. No new materials.',
    });
    plan.prewire = workRoutes;
    if (extra) plan.laborOption = { room: extra.room, hours: extra.hours };
    return { scope: { title, summary, scope }, retained: 'network' };
  }
  const retained = retainedVisit(plan, source);
  const work = retained?.kind ?? verifiedZoneWork(plan, source);
  if (!work || plan.labor.some((l) => l.key === 'task-retained-visit' || l.key === 'task-crew-total')) return;
  const price = pairedHours(work, turns);
  if (!price) return;
  if (price.total < credit) {
    const note =
      'Confirm crew size and duration for the separate visits. Existing installation time exceeds the stated allowance.';
    if (!plan.openQuestions.includes(note)) plan.openQuestions.push(note);
    plan.finished = false;
    return {};
  }
  const hours = (price.total - credit) / 100;
  const task = retained ? 'Installation and setup of existing equipment' : 'Additional installation and setup';
  if (!credit && !retained) return;
  if (retained) plan.prewire = retained.workRoutes;
  if (hours)
    plan.labor.push({
      key: retained ? 'task-retained-visit' : 'task-crew-total',
      description: task,
      room: retained?.room ?? '',
      hours,
      note: '',
    });
  tasks.push({
    task,
    hours,
    credit: credit / 100,
    basis: price.basis + ' Installer’s elapsed time across both parts, including identified work once.',
  });
  if (retained) {
    const { title, summary, scope } = retained;
    return { scope: { title, summary, scope }, ...(work === 'surround' && { retained: 'surround' as const }) };
  }
  return {};
}
