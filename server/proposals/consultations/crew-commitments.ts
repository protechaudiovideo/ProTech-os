import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { hoursToHundredths, laborHundredths } from '@shared/proposals/money';

import { agreedBlocks, spokenTurns, type VisitBlocks } from './crew-blocks';
import { changedWire } from './prewire-review';
import { creditSimpleSwap, visitBudget, revokeVisit, revokedWiring, tentativeTime } from './crew-visit-budget';
import { ownedDisplay } from './installation-owned-display';
import { ownedPlayerVisit } from './owned-setup';
import { elapsedParts, oneDuration } from './crew-duration';
import { addVisit, type VisitResult } from './crew-visits';

type Tasks = NonNullable<EstimateReport['laborTasks']>;
type Commitment = { type: 'project' | 'lesson' | 'wire'; units: number; index: number; runs?: number; visit?: boolean; agreement?: VisitBlocks };
const pastOrUncertain = /\?|\b(?:if|maybe|past|might|guess|about|approximately|up to|probably|possibly|roughly|around|could|perhaps|optional|tentative|assuming|would|previous\w*|last|paid|ticket|already spent|took|billed|invoice[ds]?|yesterday|example|elsewhere|historic\w*|had been|was|were|instead of|used to|ago|before today|not|never|don’t|don't|skip|cancel\w*|no more|declin\w*)\b/;
const notElapsed = /\b(?:per|each|person[- ]?hours?|man[- ]?hours?|labor[- ]?hours? per|workers?'? time|tech(?:nician)?[- ]?hours?|billing minimum|total across|combined (?:staff|tech\w*|payroll)|overtime|timecards?|payroll|appointment|availability|window|drive time|driving|travel|breaks?|time and materials|t\s*&\s*m|procurement|ordering|project management|mobilization|close[- ]?out|trash|load[- ]?(?:in|out)|(?:un)?loading|clean(?:ing)?[- ]?up|sales call|monthly|annual(?:ly)?|monitoring|service plan|calendar|warranty|non[- ]?billable|at no charge|no charge|no cost|for free)\b/;
const partial = /\b(?:(?:only|just) (?:for|the|to|on)|(?:job|project|installation|install) (?:of|in|for|on) (?!this (?:proposal|estimate|quote)|the (?:proposal|estimate|quote)|total\b)|plus|except|exclud\w*|without|separate from|to be added|apiece|a piece|another (?:job|project)|from (?:a|the) (?:past|other|last|prior))\b/;
const withdrawn = /^(?:[^:\n]{1,48}:\s*)?(?:no|nope|scratch that|never mind|skip it|forget it|cancel that|don'?t do that|disregard that|leave that out)[.! ]*$/;
const project = /\b(?:whole|entire|complete|full|all[- ]in|total) (?:installation|install|job|project|crew time|crew labor|install time|labor)\b|\b(?:for|on) (?:this|the) (?:installation|install|job|project)(?: in total| combined| altogether)?\b/;
const quotation = /\b(?:proposal|quot(?:e|ing)|estimate|budget|put (?:that|it|this|them) (?:down|on)|allow(?:ing)?|include|price|write (?:that|it) up|bid)\b/;
const wiring = /\b(?:(?:all|whole|full|entire|complete|total) (?:of )?(?:the )?(?:pre[ -]?wire|cabling|cable (?:pulls?|runs?|work|labor)|wire pulls?|wiring)|(?:pre[ -]?wire|wiring|cabling|cable (?:labor|runs?|work)) (?:labor )?(?:combined|total|altogether))\b/;
const practice = /\b(?:practice|practi[cs]ing|lesson|training|instruction|coaching|hands[- ]on|rehears\w*)\b/i;
const extra = /\b(?:extra|additional|on top of|in addition to|beyond (?:the )?(?:usual|normal|standard))\b/;
const action = /\b(?:put|include|add|allow|budget|quot(?:e|ing)|plan|block|set aside|build in|leave|spend|give)\b/;
const cancel = /\b(?:skip|cancel\w*|withdraw\w*|scrap|scratch|ignore|disregard|drop|no need for|do not|don't|forget|leave out|omit|hold off|defer\w*|remove|without|declin\w*|not doing|no extra|never mind|no longer|changed my mind)\b/;
const bench = /\b(?:lesson|practic\w*|training|coaching|instruction|guided (?:practice|session)|hands[- ]on)\b/i;

// A schedule, crew count, previous bill and client guess are not pricing
// evidence. Only use an identifiable estimator's direct instruction. Keep
// the original speaker even across a multi-sentence turn. No recorder prose.
const sentences = (v: string) => v.split(/(?:\.(?!\d)|[!;])\s+|(?<=\?)\s+/);
const wholeVisit = (s: string) =>
  /\b(?:entire|whole|full) (?:visit|crew|team)\b|\bfor (?:the|this|our) (?:visit|entire job|entire installation)\b/.test(s) &&
  /\b(?:installation labor|labor|installation|crew time|crew hours?|crew minutes?)\b/.test(s) &&
  /\b(?:start to finish|total|all[- ]in|altogether|including everything)\b/.test(s);

// The purchaser can ask to *pay for* a second session in question form.
// Require affirmative acceptance of the same duration by the estimator.
function agreedLesson(turns: ReturnType<typeof spokenTurns>, index: number, units: number) {
  const prior = turns[index-1], seller = turns[index];
  if (!prior || prior.seller || cancel.test(prior.text) || !/\b(?:yes|sure|absolutely|agreed|okay)\b/.test(seller.text)) return false;
  if (!/\b(?:can|could|may) (?:we|i) pay for (?:another|an extra|an additional)\b/.test(prior.text) ||
      /\b(?:if|or|maybe|per|each|past|instead|next time|previously)\b/.test(prior.text)) return false;
  return oneDuration(prior.text)?.units === units;
}

function instructions(source: string) {
  const turns = spokenTurns(source);
  const candidates: Commitment[] = [];
  for (const [index, turn] of turns.entries()) {
    if (!turn.seller || tentativeTime.test(turn.text) || /\b(?:off the record|private|confidential)\b/.test(turn.text)) continue;
    const context = turns.slice(Math.max(0, index - 2), index + 3).map(t => t.text).join(' ');
    for (const s of sentences(turn.text)) {
      const clock = oneDuration(s);
      if (!clock || /\b(?:used to|originally|prior|back then|early estimate|hypothetical|imagine|other customer|would've|would have)\b/.test(s) || pastOrUncertain.test(s) || notElapsed.test(s) ||
        /\b(?:to|or|through|between)\s+(?:\d+|[a-z]+)(?: crew)?[ -](?:hours?|minutes?)\b|\d\s*[-–]\s*\d/.test(s)) continue;
      const {units, crew} = clock;
      if (!units || /\b(?:unbilled|buffer|reserve|slack|calendar|no charge|off the (?:bill|quote)|scheduling only|no extra cost)\b/.test(s)) continue;
      const visit = visitBudget(s, turn.text);
      if (visit) {
        candidates.push({ ...visit, units, index, visit: true });
      } else if (wiring.test(s) && !project.test(s) && !partial.test(s) && !extra.test(s) && (crew || /\b(?:total|all[- ]in|altogether)\b/.test(s)) &&
        quotation.test(turn.text) && !/\b(?:pull(?:ing)? only|plus|except|excluding|before termination|excavat\w*|burial|materials?|boxes?|reels?)\b/.test(s)) {
        candidates.push({ type: 'wire', units, index });
      } else if (/\b(?:i'm|we're|i am|we are) (?:figuring|allowing|budgeting) \b/.test(s) &&
        /\bstart to finish for (?:the|our) (?:crew|team)\b/.test(s) && !extra.test(s) && !partial.test(s) &&
        /\b(?:that|this|it) (?:covers|includes)\b.{0,98}\b(?:install|mount|adopt|test|connect|configure)\w*\b/.test(turn.text) &&
        !/\b(?:another job|other project|last visit|average|example|separately|hypothetical|your crew)\b/.test(turn.text)) {
        candidates.push({ type: 'project', units,index });
      } else if ((project.test(s) || wholeVisit(s)) && !wiring.test(s) && !extra.test(s) && !partial.test(s)
        && (crew || /\b(?:total|all[- ]in|altogether|start to finish)\b/.test(s))
        && (quotation.test(turn.text) || /\b(?:will be|i'm putting|we'll do|we're doing|i've allowed)\b/.test(s))) {
        candidates.push({ type: 'project', units, index });
      } else if (action.test(s) && extra.test(s) && practice.test(context) && !/\b(?:re)?program(?:ming)?\b/.test(s) &&
        (practice.test(s) || /\b(?:on top of|beyond|in addition to) (?:the )?(?:normal|standard|regular|usual) (?:installation|install|check|setup)\b/.test(s)) &&
        !/\b(?:travel|troubleshooting|driving|labor minimum|pulling|loading|unloading|procurement|clean(?:ing)? up|project management|mobilization)\b/.test(s)
        && (agreedLesson(turns, index, units) || turns.slice(Math.max(0, index - 2), index + 3).some((t) =>
          !t.seller && practice.test(t.text) && !pastOrUncertain.test(t.text) &&
          /\b(?:add|include|yes|please|want|would like|i'd like|we'd like|let's do|sign me up)\b/.test(t.text)))) {
        candidates.push({ type: 'lesson', units, index });
      }
    }
  }
  // Bound the number of competing instructions before comparing later
  // corrections, even on a long or duplicated transcript.
  if (candidates.length > 30) return {claims:candidates,conflict:true,revoked:false};
  // Scope changes only revoke the affected commitment. A statement about
  // keeping the existing wiring cannot cancel an unrelated agreed crew total
  // in a different sentence of the same turn.
  const claims = candidates.filter(c => !withdrawn.test(turns[c.index + 1]?.text ?? '') && !turns.slice(c.index).some(t =>
    sentences(t.text).some(s => {
      // “One data drop” names the work. “Drop the run” revokes it.
      if (c.type === 'wire' && revokedWiring(s)) return true;
      if (revokeVisit(s) && (c.type === 'project' || /\b(?:everything|whole project|entire job)\b/.test(s) || !/\b(?:access points?|cameras?|wireless installation|router|switch|speakers?|bracket|television|tv)\b/.test(s))) return true;
      const decision = s.replace(/\b(?:data|network|cable|ethernet|one|a|cat ?[56]a?) drop\b/g, '');
      if (!cancel.test(decision)) return false;
      return (c.type === 'wire' ? /\b(?:total|hours?|crew|time|cables?|cabling|wir\w*|pull\w*|prewire|visit|runs?|drops?|lines?)\b/.test(s)
        : c.type === 'project' ? /\b(?:total|hours?|crew|time|visit|install\w*|proposal|job|project|quote|estimate)\b/.test(s)
        : practice.test(s) || /\b(?:extra|additional|minutes?)\b/.test(s)) ||
        /\b(?:skip|scratch|cancel|forget|drop|remove|ignore|leave out|disregard) (?:it|that|this|that part)\b/.test(s);
    })));
  // A replacement duration may lack a second explicit quote instruction.
  // Keep existing product hours on a conflict, never silently pick a total.
  const conflict = claims.some(c=>turns.slice(c.index+1).some(t=>t.seller && sentences(t.text).some(s=>{
    if (pastOrUncertain.test(s) || notElapsed.test(s) || /\b(?:outage|offline|calendar|buffer|unbilled|included in|of those|within that)\b/.test(s))return false;
    const d=oneDuration(s);
    return !!d?.units && d.units!==c.units && (c.type==='project'?
      /\b(?:total|for (?:it all|everything)|all[- ]in|crew|whole|entire|confirmed|altogether)\b/.test(s):
      c.type==='wire'?/\b(?:pulls?|drops?|wiring|cables?|lines?|pair)\b/.test(s):practice.test(s));
  })));
  return { claims, conflict, revoked: claims.length < candidates.length };
}

// Preserve an explicit non-billable time block. For an unavoidable live
// provider handoff, hold the low end of the observed wait on the calendar
// only. This is never a per-product standard or a charge for a second trip.
export function crewSchedule(plan: DraftPlan, source: string) {
  if (!plan.labor.some(l => l.hours > 0) && !plan.lines.some(l => l.laborHoursPerUnit > 0)) return;
  const turns = spokenTurns(source);
  const holds: number[] = [];
  let live = false;
  const activation = /\b(?:activat\w+|provision(?:ing)?|cutover|switch[- ]?over|turn[- ]?up)\b/;
  const provider = /\b(?:isp|internet provider|internet company|carrier|comcast|xfinity|verizon|fios|fiber company|service provider)\b/;
  const noWait = /\b(?:won't|no need|needn't|no waiting|no wait|no longer|didn't|never|don't need to|do not have to)\b/;
  const waiting = /\b(?:must wait|have to wait|will have to wait|need to wait|can't (?:start|continue|proceed|finish|leave)|nothing else (?:can|to)|blocked until|stay on[- ]site until)\b/;
  for (const t of turns) {
    if (withdrawn.test(t.text) || (cancel.test(t.text) && /\b(?:buffer|reserve|calendar|hold|extra time|waiting|wait)\b/.test(t.text))) {
      holds.length = 0;
      live = false;
    }
    if ((activation.test(t.text) || provider.test(t.text)) &&
      (cancel.test(t.text) || noWait.test(t.text) || /\b(?:already (?:active|working|activated)|in advance|in parallel|before we (?:arrive|get there)|while we|client will|they'll do it)\b/.test(t.text))) live = false;
    if (!t.seller) continue;
    for (const s of t.text.split(/(?:\.(?!\d)|[!;])\s+|(?<=\?)\s+/)) {
      if (pastOrUncertain.test(s) || cancel.test(s) || noWait.test(s)) continue;
      if (provider.test(s) && activation.test(s) && waiting.test(s) && !/\b(?:while|parallel|already included|before our visit)\b/.test(s)) live = true;
      if (!/\b(?:block|hold|reserve|leave|keep|allow|add)\b/.test(s) ||
        !/\b(?:on the calendar|scheduling only|unbilled|non[- ]?billable|at no charge|off the quote)\b/.test(s) ||
        !/\b(?:extra|buffer|reserve|additional|contingency)\b/.test(s) ||
        /\b(?:per|each|total|appointment|whole job|whole project|combined)\b/.test(s)) continue;
      const found = elapsedParts(s);
      if (found.length === 1) holds.push(found[0].units);
    }
  }
  if (holds.length) {
    if (new Set(holds).size !== 1 || holds[0] <= 0 || holds[0] > 1600) return;
    return { hours: holds[0]/100, basis: 'Installer requested an additional non-billable calendar block.' };
  }
  if (live && plan.lines.some(l => /\b(?:router|gateway|modem|firewall)\b/i.test(l.name)))
    return { hours: 0.75, basis: 'Calendar only. Allow 45 minutes when the crew must wait for live provider activation. The wait may be longer.' };
}

/** An agreed total is inclusive. A separate lesson credits any existing
 * instruction. Neither overwrites product times or adds percentage padding. */
export function applyCrewCommitments(plan: DraftPlan, tasks: Tasks, source: string, allowCatalogSwap = false, hubMinutes = 0): VisitResult | undefined {
  if (plan.openQuestions.includes(changedWire)) return;
  const { claims, conflict, revoked } = instructions(source);
  if (revoked) return;
  if (!claims.length) {
    const turns = spokenTurns(source);
    const agreement = agreedBlocks(turns);
    if (!agreement) return addVisit(plan, tasks, source, turns);
    claims.push({type:'project', index:agreement.index, units:agreement.units, agreement});
  }
  const hold = (s: string): undefined => {
    const message = 'Confirm crew size and duration for ' + s;
    if (!plan.openQuestions.includes(message)) plan.openQuestions.push(message);
    plan.finished = false;
    return undefined;
  };
  const target = claims[0];
  if (conflict || claims.some(c => c.type !== target.type || c.units !== target.units || c.runs !== target.runs))
    return hold('conflicting or overlapping installation commitments. No additional hours were assumed.');
  const periods = target.agreement;
  if (periods && (plan.laborOption || plan.pendingProducts?.length || tasks.some(t => /held for/i.test(t.basis))))
    return hold('the agreed visit against unpriced or optional work. Keep existing coverage until scope is resolved.');
  if (periods?.runs) {
    const wiring = tasks.filter(t=>t.newRuns);
    const line = plan.labor.find(l=>l.key==='task-cable');
    const allowance = wiring[0];
    if (wiring.length!==1 || !line || allowance.newRuns!==periods.runs || plan.lines.length ||
        plan.labor.length!==1 || tasks.length!==1 || allowance.credit || line.hours!==allowance.hours ||
        !plan.prewire?.length || plan.prewire.some(r=>r.status!=='new' || r.endpoint!=='data' || r.cuts) ||
        plan.prewire.reduce((sum,r)=>sum+(r.locations??0)*(r.cablesPerLocation??0),0)!==periods.runs ||
        /held for|schedule for separate pulls/i.test(allowance.basis) || !allowCatalogSwap)
      return hold('the agreed labor-only visit against the confirmed cable count and existing coverage.');
    const original = hoursToHundredths(allowance.hours);
    if (original === target.units) return;
    // Preserve every existing credit, including provisional access work.
    if (!original || target.units<periods.runs*25 || target.units<original || target.units>original*3)
      return hold('the agreed visit against the route allowance. Keep the route estimate for review.');
    line.hours = allowance.hours = target.units / 100;
    allowance.basis += ' Accepted whole visit of ' + line.hours + ' h for these ' + periods.runs +
      ' runs replaces the route estimate of ' + original / 100 + ' h. Finish and testing included. No separate cleanup charge.';
    return;
  }
  if (!plan.lines.length && !plan.labor.length) {
    if (periods) return hold('the agreed visit against the missing work. No equipment or tasks have been verified.');
    if (target.type !== 'project' || target.units > 400 || tasks.length) return;
    const display = ownedDisplay(plan, source);
    if (display) {
      const {room, title, summary, scope, workRoutes} = display;
      const hours = target.units / 100;
      const task = 'Install customer-supplied TV and reconnect player';
      plan.prewire = workRoutes;
      plan.labor.push({key:'task-owned-display', description:task, room, hours, note:''});
      tasks.push({task,hours,credit:0,basis:'Installer confirmed the entire visit on existing backing and a working connection. Supplied display and bracket. Hookup and playback check included.'});
      return {scope:{title,summary,scope},retained:'display'};
    }
    const visit = ownedPlayerVisit(plan, source);
    if (!visit) return;
    const hours = target.units / 100;
    plan.labor.push({ key: 'task-owned-player-visit', description: visit.task, room: visit.room, hours, note: '' });
    tasks.push({task: visit.task, hours, credit: 0, basis: visit.basis});
    return;
  }
  if (target.type === 'wire') {
    // Retain one routing task. Never divide a crew commitment by material
    // quantities or stack it with already included routing and finish time.
    const allowance = tasks.find(t => t.newRuns && !t.provisionalRuns);
    const line = plan.labor.find(l => l.key === 'task-cable');
    if (!line || !allowance || (target.runs && (allowance.newRuns !== target.runs ||
        plan.prewire?.some(r => r.provisional || r.status === 'unknown'))) || plan.labor.some(l => l.key === 'task-burial' || !l.key.startsWith('task-')) ||
      target.units > 16000 || /held for/i.test(allowance.basis))
      return hold('the stated wiring time against the verified routes and existing work.');
    const covered = hoursToHundredths(allowance.hours) + hoursToHundredths(allowance.credit);
    if (target.units < covered) return hold('the wiring estimate. The routes already include ' + covered / 100 + ' hours.');
    if (target.units === covered) return;
    if (allowance.basis.includes('Installer schedule for separate pulls'))
      return hold('the stated wiring total against the itemized pulls. The itemized allowance was kept.');
    if (target.units > 4000) hold('the larger agreed cable allowance before presenting.');
    line.hours = allowance.hours = (target.units - hoursToHundredths(allowance.credit)) / 100;
    allowance.basis += ' The installer allowed ' + target.units / 100 + ' crew hours in all for wiring, including the ' +
      covered / 100 + ' hours already identified.';
    return;
  }
  if (periods && (target.units>800 || plan.labor.some(l=>!l.key.startsWith('task-'))))
    return hold('the agreed visit against manual labor and existing coverage.');
  const inclusive = target.type === 'project';
  const key = inclusive ? 'task-crew-total' : 'task-extended-practice';
  if (plan.labor.some(l => l.key === key)) return;
  const existing = Math.round(hubMinutes * 100 / 60 + plan.lines.reduce((s, l) => s + (l.deviceLabor
    ? (l.deviceLabor.installMinutes + l.deviceLabor.programmingMinutes) * l.quantity * 100 / 60
    : laborHundredths(l.quantity, l.laborHoursPerUnit)), 0)) +
    plan.labor.reduce((s, l) => s + hoursToHundredths(l.hours), 0);
  const taught = plan.labor.filter(l => bench.test(l.description));
  const lessonLines = plan.lines.filter(l => bench.test(l.name) && /\b(?:training|labor|service|programming)\b/i.test(l.category));
  const credit = inclusive ? existing : taught.reduce((s,l) => s + hoursToHundredths(l.hours), 0) +
    lessonLines.reduce((s,l) => s + laborHundredths(l.quantity, l.laborHoursPerUnit), 0);
  if (inclusive && target.visit && target.units < credit && allowCatalogSwap && claims.length === 1 &&
      creditSimpleSwap(plan,tasks,spokenTurns(source)[target.index].text,target.units,credit)) return;
  if (target.units < credit)
    return hold('the stated ' + target.units / 100 + ' hours. Identified work already needs ' + credit / 100 + ' hours.');
  if (target.units === credit) return;
  if (!existing || target.units > (inclusive ? 16000 : 400) || target.units - credit > 4000 ||
    tasks.some(t => /held for/i.test(t.basis)) ||
    plan.labor.some(l => !l.key.startsWith('task-') && !taught.includes(l)) ||
    (!inclusive && (taught.length + lessonLines.length > 1 || taught.some(t => /\b(?:setup|install|mount)\b/i.test(t.description)))))
    return hold('the stated ' + target.units / 100 + ' hours against existing coverage before adding time.');
  const hours = (target.units - credit) / 100;
  const task = inclusive ? 'Additional installation and setup' : 'Extended hands-on instruction';
  plan.labor.push({ key, description: task, hours, room: '', note: '' });
  if (periods) {
    const basis = periods.blocks.map(b=>b.people + (b.people===1 ? ' technician for ' : ' technicians for ') + b.units/100 + ' h').join(', then ');
    tasks.push({task, hours, credit:credit/100, basis:'Agreed on site. ' + basis + '. ' +
      periods.personUnits/100 + ' person-hours. The price uses ' + target.units/100 +
      ' elapsed hours, including ' + credit/100 + ' h already allowed on the draft.'});
    return;
  }
  tasks.push({ task, hours, credit: credit / 100, basis: 'Installer specified ' + target.units / 100 +
    (inclusive ? ' crew hours for the complete installation. All priced work credited once.' :
      ' hours of practice beyond normal setup. Dedicated instruction already on the quote is credited.') });
}
