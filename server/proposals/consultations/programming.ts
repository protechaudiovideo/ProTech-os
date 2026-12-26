import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import type { QuoteLine } from '@shared/proposals/schemas';
import type { QuoteTotals } from '@shared/proposals/calc';
import { PROGRAMMING_RATE_CENTS, deviceHours } from '@shared/proposals/crew-plan';
import { deviceDefaults } from '@shared/proposals/device-labor';
import { hubProgramming } from '@shared/proposals/hub-labor';
import { spokenTurns } from './crew-blocks';
import { oneDuration } from './crew-duration';
import { revokeVisit, tentativeTime } from './crew-visit-budget';

const programmingTasks = new Set(['task-controls', 'task-shade-scenes', 'task-custom-programming']);
export const programWork = /\b(?:re)?program(?:ming)?\b/i;
export const beyond = /\b(?:extra|additional|another|in addition to|separat(?:e|ely)|on top of|beyond)\b/;
export const simultaneous = /\b(?:while|during|overlap\w*|parallel|same time|simultaneously|alongside|as (?:they|we|the crew))\b/;

export function freezeDeviceMinutes(plan: DraftPlan) {
  for (const line of plan.lines) {
    const split = deviceDefaults(line, line.laborHoursPerUnit, true);
    if (!split) {
      delete line.deviceLabor;
      continue;
    }
    line.deviceLabor = split;
    line.laborHoursPerUnit = deviceHours(split);
  }
  for (const work of plan.labor) if (programmingTasks.has(work.key)) work.programming = true;
  const hubs = hubProgramming(plan.lines.map(line => ({
    ...line, id: line.key, description: line.note, laborHours: line.laborHoursPerUnit,
    optional: false, selected: true, kind: 'equipment',
  })), line => !!line.deviceLabor);
  return [...hubs.values()].reduce((a,b) => a + b, 0);
}

// Only the installer's explicit commitment to additional work, accepted in
// the next turn, can add a line. Model citations and recaps cannot price work.
export function customProgramming(plan: DraftPlan, source: string, tasks: NonNullable<EstimateReport['laborTasks']>, hubMinutes: number) {
  if (hubMinutes || !plan.lines.length || plan.pendingProducts?.length || plan.laborOption ||
      plan.labor.some(l => l.programming || !l.key.startsWith('task-') || l.key === 'task-crew-total') ||
      !plan.lines.some(l => l.laborHoursPerUnit > 0 && /\b(?:control\s?4|lutron|controller|processor|gateway|dream machine|automation)\b/i.test(l.name+' '+l.manufacturer))) return;
  const turns = spokenTurns(source);
  const stated = turns.filter(t => t.seller && /\b(?:hours?|hrs?|mins?|minutes?)\b/.test(t.text) &&
    (programWork.test(t.text) || /\b(?:whole|entire|total|full visit|crew hours?)\b/.test(t.text)));
  if (stated.length !== 1) return;
  const turn = stated[0], index = turns.indexOf(turn);
  const s = turn.text;
  if (!programWork.test(s) || !beyond.test(s) || tentativeTime.test(s) || simultaneous.test(s) ||
    !/^(?:(?:i|we)(?:'ll| will) )?(?:add|allow|budget|quote|include|allocate|set aside)\b/.test(s) ||
    !/\b(?:beyond|on top of|in addition to|separate from)\b.{0,50}\b(?:setup|installation|install|pairing)\b/.test(s) ||
    /[?;$]|\b(?:per|each|every|at least|up to|about|approximately|probably|maybe|if|might|would|could|or|plus|not|nothing|no|without|free|waive\w*|discount|at cost|complimentary|unbilled|included in|instead|calendar|reserve|option\w*|other|example|previous|last|earlier|before|next year|training|lesson|practice|travel|labor minimum|crew|person|technicians?|man|total|included with|ignore|off the record|private)\b/.test(s)) return;
  const clock = oneDuration(s);
  if (!clock?.units || clock.crew || clock.units > 1600 || clock.units < 25) return;
  const reply = turns[index+1]?.text ?? '';
  if (!/^(?:client|customer|owner|homeowner):\s*(?:yes|okay|ok|agreed|sounds good|please do|go ahead)(?:[,.! ]+(?:please )?(?:include|add|put) (?:it|that)(?: (?:in|on|to) the (?:quote|proposal))?)?[.! ]*$/.test(reply)) return;
  if (turns.slice(index).some(t => revokeVisit(t.text) ||
    /\b(?:skip|leave out|drop|remove|cancel\w*|decline|scratch|instead|wait|hold off|don't|do not|no charge|at no cost|not now|without|included in|change that|make it|i meant|actually|waive|free|no extra|no longer|unbilled|optional)\b/.test(t.text) ||
    simultaneous.test(t.text))) return;
  const hours = clock.units / 100;
  const task = 'Custom programming beyond device setup';
  plan.labor.push({key:'task-custom-programming', description:task, hours, programming:true, room:'', note:''});
  tasks.push({task, hours, credit:0, basis:'The installer specified this additional programming time beyond setup and the customer agreed. Counted once at the programming rate.'});
}

export function minutesSummary(lines: QuoteLine[], totals: QuoteTotals): NonNullable<EstimateReport['laborMinutes']> {
  let installation = 0, programming = 0, hubs = 0;
  for (const line of lines) {
    const t = totals.lines[line.id];
    if (!t?.included) continue;
    if (line.kind === 'labor' && line.laborType === 'Programming') programming += line.quantity * 60;
    else if (t.installMinutes != null) {
      installation += t.installMinutes;
      programming += t.programmingMinutes ?? 0;
      hubs += t.hubMinutes ?? 0;
    } else installation += t.laborHundredths * .6;
  }
  return { installation: Math.round(installation), programming: Math.round(programming),
    hubs, programmingRateCents: PROGRAMMING_RATE_CENTS };
}
