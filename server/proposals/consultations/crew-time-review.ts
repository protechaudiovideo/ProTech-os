import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { hoursToHundredths } from '@shared/proposals/money';
import { revokeVisit, tentativeTime } from './crew-visit-budget';
import { agreedBlocks, spokenTurns, unconfirmedSplit } from './crew-blocks';
import { oneDuration } from './crew-duration';
import { beyond, programWork, simultaneous } from './programming';
import { networkFamily } from './prewire';
import { cleanTranscript } from './design';

type Check = NonNullable<EstimateReport['timeChecks']>[number];
type Citation = Pick<Check, 'kind' | 'cite'>;
type Tasks = NonNullable<EstimateReport['laborTasks']>;
const normalized = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").trim();
const installer = /^(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|estimator|integrator)\s*:\s*/;
const reject =
  /\?|\b(?:cancel\w*|skip|ignore|instead|no need|don't|never|not|scratch|withdraw\w*|except|plus|excluding|without|defer\w*|declin\w*|i think|maybe|probably|if|might|could|would|roughly|approximately|about|usually|up to|between|example|originally|yesterday|last|earlier|past|was|were|paid|spent|ago|took|estimated|timecard\w*|payroll|outside|minimum|at most|at least|combined staff|technician[- ]hours?|tech[- ]hours?|man[- ]hours?|person[- ]hours?|per (?:person|worker|technician|tech)|overtime|monitoring|downtime|outage|offline|break|driv\w*|travel|load[- ](?:in|out)|loading|trash|clean[- ]?up|mobilization|closeout|procurement|management|hourly|rate|ticket|invoice|appointment|availability|arrival|window|recording|retention|other client|other project)\b|\d\s*[-–]\s*\d|\b(?:or|through|to) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)(?: crew)?[- ](?:hours?|minutes?)\b/;
const firm =
  /\b(?:have (?:the|our) crew down|allow|allowing|put|putting|assign|budget|budgeting|figure|figuring|block|add|include|plan|quote|quoting|allot|allocate|carry|reserve|set aside|book|schedule|need|take|takes|takes us|we'll spend|we will spend|we've got)\b/;
const complete =
  /\b(?:total|all[- ]in|every(?:thing| work item)|whole (?:thing|visit|job|project|install\w*)|entire (?:visit|job|project|install\w*)|start to finish|full (?:crew|job|visit|project|install\w*))\b/;
const work =
  /\b(?:crew|labor|installation|install\w*|setup|connect\w*|hang\w*|mount\w*|technician\w*|cables?|cabling|pull\w*|wiring|pre[- ]?wir\w*|runs?|drops?|openings?|program\w*|commission\w*|troubleshoot\w*|terminat\w*|calibrat\w*|cut[- ]?in|replac\w*|configure|configuration|training|lesson|practice|on[- ]site|on (?:this|the) (?:job|visit|project))\b/;
const routing = /\b(?:cables?|cabling|wir(?:e|ing)|pre[- ]?wir\w*|pulls?|drops?|runs?)\b/;
const calendar =
  /\b(?:scheduling|calendar|reserve|buffer|unbilled|non[- ]?billable|at no charge|off the bill|no extra cost|at no cost|for free|no charge)\b/;
const unit = /\b(?:apiece|each|per)\b/;
const ap = /\b(?:access point|w?ap)s?\b/;
const retract =
  /\b(?:cancel\w*|scratch|forget|ignore|remove|withdraw\w*|defer\w*|drop|omit|skip|no longer|leave out|don't|do not|disregard|never mind)\b.{0,55}\b(?:that|it|hours?|minutes?|time|crew|allowance|estimate|visit|project|quote)\b/;
const stop = /^(?:no|nope|never mind|scratch that|forget it|skip it|leave it out)[.! ]*$/;
const unattributed =
  /^(?:speaker\s*\d+:\s*)?(?:i(?:'ll| will|'m)|we(?:'ll| will|'re)|put (?:us|the crew) down|allow|budget|set aside)\b/;

// A visit can have a pair working together or a single installer on one
// part. Only attribute person-hours when the full block is explicit.
// Price rules use the selected proposal crew, never names or a head count
// inferred from an attendance discussion.
function statedCrew(text: string) {
  if (
    /\?|\b(?:maybe|depending|usually|normally|probably|if|might|could|possibly|only for|after that|then|part of|during|first|last|instead|different|swap shifts|one of us|by myself|on my own|alone|leave early|helper leaves|another (?:tech\w*|installer)|client|customer|owner|other trade)\b/.test(
      text,
    )
  )
    return;
  const pair = /\b(?:both of us|(?:two|2) of us) together\b/.test(text);
  const counts = [
    ...text.matchAll(
      /\b(one|two|three|four|[1-4]) (?:installers?|techs?|technicians?|of us)\b.{0,44}\b(?:together (?:from )?start to finish|for (?:the |this )?(?:whole|entire|full) (?:job|installation|visit)|from start to finish)\b/g,
    ),
  ].map((m) => Number(m[1]) || 'zero one two three four'.split(' ').indexOf(m[1]));
  if (pair) counts.push(2);
  if (!counts.length || new Set(counts).size !== 1 || elapsedConflict.test(text)) return;
  return counts[0];
}
const elapsedConflict =
  /\b(?:two|three|four|[2-4]) (?:technicians?|installers?|of us)\b.*\b(?:one|two|three|four|[1-4]) (?:technicians?|installers?|of us)\b/;

// Only private comparisons. The model can point out an overlooked sentence.
// Its categorization never selects equipment or changes the amount charged.
// Independently scan the raw installer turns too, including a relevant time
// removed from the provider's numbered excerpts for privacy.
export function reviewCrewTime(
  plan: DraftPlan,
  tasks: Tasks,
  source: string,
  pricedHours: number,
  citations: Citation[] = [],
): Check[] {
  const numbered = cleanTranscript(source).map(normalized);
  const pointers = new Map<number, Check['kind']>();
  for (const { cite, kind } of citations)
    if (cite && numbered[cite - 1] && !pointers.has(cite)) pointers.set(cite, kind);
  const rows = source.split(/\r?\n/).map((line) => {
    const raw = normalized(line).replace(/^(?:\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?\s*)+/, '');
    const seller = installer.test(raw);
    const unknown = !/^[^:]{1,48}:/.test(raw) || /^(?:speaker\s*\d+|installer clarification):/.test(raw);
    return { seller, unknown, text: raw.replace(/^[^:]{1,48}:\s*/, ''), parts: raw.split(/(?<=[.!?])\s+/) };
  });
  // Avoid quadratic searches through long visits and repeated sentences.
  const ids = new Map<string, number[]>();
  for (let i = numbered.length - 1; i >= 0; i--) {
    const list = ids.get(numbered[i]) ?? [];
    list.push(i + 1);
    ids.set(numbered[i], list);
  }
  const checks: Check[] = [];
  let revoked = false;
  const revocations = rows.map(() => false);
  const lastStaff = rows.findLastIndex((t) =>
    /\b(?:installers?|crew|tech(?:nician)?s?|headcount|staffing|of us|by myself|alone|another person|helper|fewer people)\b/.test(
      t.text,
    ),
  );
  for (let i = rows.length - 1; i >= 0; i--) {
    revocations[i] = revoked || stop.test(rows[i + 1]?.text ?? '');
    if (retract.test(rows[i].text) || rows[i].parts.some((s) => revokeVisit(s.replace(/^[^:]{1,48}:\s*/, ''))))
      revoked = true;
  }
  const cable = tasks.find((t) => t.newRuns && !t.provisionalRuns);
  const access = plan.lines.filter((l) => networkFamily(l) === 'access point' || ap.test(l.name));
  const total = hoursToHundredths(pricedHours);
  const turns = spokenTurns(source);
  const agreement = agreedBlocks(turns);
  const proposed = !agreement ? unconfirmedSplit(turns) : undefined;
  if (proposed && proposed.units > total)
    checks.push({ kind:'total', statedHours:proposed.units/100, comparedHours:total/100, status:'review' });
  if (agreement) {
    const blocks = agreement.blocks.map(b=>{
      const cite = rows[agreement.index].parts.find(s=>s.replace(installer,'')===b.sentence);
      const id = cite && ids.get(cite)?.[0];
      return {people:b.people, hours:b.units/100, ...(id && {cite:id})};
    });
    const single = blocks.length===1 ? blocks[0] : undefined;
    checks.push({
      kind:'total', statedHours:agreement.units/100, comparedHours:total/100,
      personHours:agreement.personUnits/100, status:agreement.units===total?'matches':'review',
      ...(single ? {crewSize:single.people,...(single.cite && {cite:single.cite})} : {blocks}),
    });
  }
  for (const [i, row] of rows.entries())
    for (const [j, raw] of row.parts.entries()) {
      const key = raw.replace(/^speaker\s*\d+\s*:\s*/, '');
      const cite = ids.get(key)?.pop();
      const hint = cite && pointers.get(cite);
      if (agreement?.index===i || (proposed?.index===i && proposed.units>total)) continue;
      if (!row.seller && !row.unknown) continue;
      const s = raw.replace(/^(?:speaker\s*\d+|installer clarification):\s*/, '').replace(installer, '');
      const time = oneDuration(s);
      if (
        !time?.units ||
        tentativeTime.test(s) ||
        time.units > 16000 ||
        reject.test(programWork.test(s) ? s.replace(/\bdrivers?\b/g,'') : s) ||
        revocations[i] ||
        row.parts.slice(j).some((v) => retract.test(v)) ||
        (!row.seller && !hint && !unattributed.test(s))
      )
        continue;
      const context = row.parts.slice(Math.max(0, j - 1), j + 2).join(' ');
      // A firm duration may stand alone before the installer describes
      // the work it covers. Compare it even when there is too little
      // evidence to price it or the reading did not cite it explicitly.
      const includedWork = row.parts.slice(j+1,j+4).some(part =>
        /^(?:this|it|that) (?:includes|covers)\b/.test(part) && work.test(part) && !reject.test(part) && !/\b(?:waiting|scheduling|buffer|unpaid|unbilled)\b/.test(part));
      const inclusive = row.seller && complete.test(s) && includedWork &&
        /^(?:give (?:me|us)|plan (?:for|on)|figure (?:on )?|budget|allow|(?:i|we)(?:'ll| will)? need|we're allowing)\b/.test(s);
      const isWork =
        inclusive || work.test(s) ||
        (firm.test(s) && work.test(context) && (time.crew || /\b(?:crew|labor|working together)\b/.test(context)));
      if (!isWork || (!inclusive && !firm.test(s) && !(complete.test(s) && time.crew) && !hint)) continue;
      const programming = programWork.test(s);
      const extraProgramming = programming && (beyond.test(s) || /\badd\b/.test(s));
      const kind: Check['kind'] = calendar.test(s)
        ? 'scheduling'
        : extraProgramming && !unit.test(s) ? 'separate'
        : unit.test(s)
          ? 'unit'
          : routing.test(s) &&
              !/\b(?:making|cutting|drilling)\b.*\b(?:holes?|openings?)\b/.test(s) &&
              !/\b(?:whole|entire|full) (?:job|visit|installation|project)\b/.test(s)
            ? 'wiring'
            : complete.test(s) || (/\bon[- ]site\b/.test(s) && complete.test(context))
              ? 'total'
              : /\b(?:pair|both)\b/.test(s) && /\bpull\w* (?:them )?both\b/.test(context)
                ? 'wiring'
                : /\b(?:extra|additional|on top of|another|add)\b/.test(s)
                  ? 'separate'
                  : hint || 'included';
      let against: number | undefined;
      if (programming && kind === 'separate') {
        // A lesson, a controller's built-in setup and an unrelated room
        // cannot satisfy a commitment to additional custom programming.
        against = plan.labor.filter(l=>l.key==='task-custom-programming' && l.programming)
          .reduce((sum,l)=>sum+hoursToHundredths(l.hours),0);
      } else if (kind === 'total') against = total;
      else if (kind === 'wiring' && cable) against = hoursToHundredths(cable.hours) + hoursToHundredths(cable.credit);
      else if (
        kind === 'unit' &&
        ap.test(s) &&
        access.length &&
        access.every((l) => l.laborHoursPerUnit === access[0].laborHoursPerUnit)
      )
        against = hoursToHundredths(access[0].laborHoursPerUnit);
      else if (kind === 'scheduling' && plan.schedulingReserveHours)
        against = hoursToHundredths(plan.schedulingReserveHours);
      else if (
        kind === 'separate' &&
        tasks.some(
          (t) =>
            hoursToHundredths(t.hours + t.credit) === time.units &&
            ((/\b(?:lesson|hands[- ]on|practice|on top of the normal installation)\b/.test(context) &&
              /instruction|practice/i.test(t.task)) ||
              (/openings?/.test(s) && /opening/i.test(t.task))),
        )
      )
        against = time.units;
      const mismatch =
        kind !== 'scheduling' &&
        ((programming && ((kind === 'separate' && against !== time.units) || (kind === 'unit' && extraProgramming))) ||
          (time.units > total && !(programming && simultaneous.test(s))) ||
          (against !== undefined &&
            against !== time.units &&
            (kind === 'total' ||
              kind === 'unit' ||
              (kind === 'wiring' && (time.units > against || complete.test(s))))));
      const status = mismatch ? 'review' : against === time.units ? 'matches' : 'context';
      const crewSize =
        status === 'matches' && kind === 'total' && row.seller && lastStaff <= i ? statedCrew(row.text) : undefined;
      if (!checks.some((c) => c.kind === kind && c.statedHours === time.units / 100 && c.status === status && !!c.work === programming))
        checks.push({
          kind,
          ...(programming && { work: 'programming' as const }),
          ...(cite && { cite }),
          statedHours: time.units / 100,
          ...(crewSize && { crewSize, personHours: (crewSize * time.units) / 100 }),
          ...(against !== undefined && { comparedHours: against / 100 }),
          status,
        });
    }
  const programHold = checks.find(c=>c.work==='programming' && c.status==='review');
  if (programHold) {
    plan.finished = false;
    const prompt = 'Confirm labor coverage for ' + programHold.statedHours + ' h of programming' +
      (programHold.kind === 'unit' ? ' per unit' : '') +
      '. Check what device setup and system programming already cover before adding time.';
    if (!plan.openQuestions.includes(prompt)) plan.openQuestions.push(prompt);
  }
  const missing = checks.find((c) => c.status === 'review' && !c.work);
  if (missing) {
    plan.finished = false;
    if (!plan.openQuestions.some((q) => q.startsWith('Confirm crew size and duration')))
      plan.openQuestions.push(
        'Confirm crew size and duration for the ' +
          (missing.kind === 'unit'
            ? 'per-device allowance'
            : missing.kind === 'wiring'
              ? 'wiring allowance'
              : missing.kind === 'total'
                ? 'full visit'
                : 'identified work') +
          '. The walkthrough mentions ' +
          missing.statedHours +
          ' h. The draft includes ' +
          (missing.comparedHours ?? pricedHours) +
          ' h' +
          (missing.comparedHours === undefined ? ' in total' : '') +
          '. Check coverage before presenting.',
      );
  }
  return checks.sort((a, b) => Number(b.status === 'review') - Number(a.status === 'review')).slice(0, 30);
}
