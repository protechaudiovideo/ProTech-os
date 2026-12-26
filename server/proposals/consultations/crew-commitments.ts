import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { hoursToHundredths, laborHundredths } from '@shared/proposals/money';

type Tasks = NonNullable<EstimateReport['laborTasks']>;
type Commitment = { type: 'project' | 'lesson' | 'wire'; units: number; index: number };
const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const duration = /\b(\d+(?:\.\d{1,2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?)( and a half)?( extra| additional)?( crew)?[- ](hours?|hrs?|minutes?|mins?)\b/g;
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

function hundredths(found: RegExpMatchArray) {
  const [a, b] = found[1].split(/[ -]/);
  const n = tens.indexOf(a);
  const value = /^\d/.test(a) ? Number(a) : n >= 0 ? (n + 2) * 10 + (b ? small.indexOf(b) : 0)
    : b ? NaN : small.indexOf(a);
  if (value <= 0 || !Number.isFinite(value)) return 0;
  return Math.round((value + (found[2] ? 0.5 : 0)) * 100 / (found[5].startsWith('m') ? 60 : 1));
}

// A schedule, crew count, previous bill and client guess are not pricing
// evidence. Only use an identifiable estimator's direct instruction. Keep
// the original speaker even across a multi-sentence turn. No recorder prose.
function spokenTurns(source: string) {
  const turns = source.toLowerCase().replace(/[’‘]/g, "'").split(/\r?\n/).map((s) => {
    const t = s.trim().replace(/^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*)+/, '');
    const m = /^(ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|estimator|integrator)\s*:\s*/.exec(t);
    return { seller: !!m, text: t.slice(m?.[0].length || 0).trim() };
  });
  return turns;
}

function instructions(source: string) {
  const turns = spokenTurns(source);
  const candidates: Commitment[] = [];
  for (const [index, turn] of turns.entries()) {
    if (!turn.seller) continue;
    const context = turns.slice(Math.max(0, index - 2), index + 3).map(t => t.text).join(' ');
    for (const s of turn.text.split(/(?:\.(?!\d)|[!;])\s+|(?<=\?)\s+/)) {
      const matches = [...s.matchAll(duration)];
      if (matches.length !== 1 || /\b(?:used to|originally|prior|back then|early estimate|hypothetical|imagine|other customer|would've|would have)\b/.test(s) || pastOrUncertain.test(s) || notElapsed.test(s) ||
        /\b(?:to|or|through|between)\s+(?:\d+|[a-z]+)(?: crew)?[ -](?:hours?|minutes?)\b|\d\s*[-–]\s*\d/.test(s)) continue;
      const m = matches[0], units = hundredths(m);
      if (!units || /\b(?:unbilled|buffer|reserve|slack|calendar|no charge|off the (?:bill|quote)|scheduling only|no extra cost)\b/.test(s)) continue;
      if (wiring.test(s) && !project.test(s) && !partial.test(s) && !extra.test(s) && (m[4] || /\b(?:total|all[- ]in|altogether)\b/.test(s)) &&
        quotation.test(turn.text) && !/\b(?:pull(?:ing)? only|plus|except|excluding|before termination|excavat\w*|burial|materials?|boxes?|reels?)\b/.test(s)) {
        candidates.push({ type: 'wire', units, index });
      } else if (project.test(s) && !wiring.test(s) && !extra.test(s) && !partial.test(s)
        && (m[4] || /\b(?:total|all[- ]in|altogether|start to finish)\b/.test(s))
        && (quotation.test(turn.text) || /\b(?:will be|i'm putting|we'll do|we're doing|i've allowed)\b/.test(s))) {
        candidates.push({ type: 'project', units, index });
      } else if (action.test(s) && extra.test(s) && practice.test(context) &&
        (practice.test(s) || /\b(?:on top of|beyond|in addition to) (?:the )?(?:normal|standard|regular|usual) (?:installation|install|check|setup)\b/.test(s)) &&
        !/\b(?:travel|troubleshooting|driving|labor minimum|pulling|loading|unloading|procurement|clean(?:ing)? up|project management|mobilization)\b/.test(s)
        && turns.slice(Math.max(0, index - 2), index + 3).some((t) =>
          !t.seller && practice.test(t.text) && !pastOrUncertain.test(t.text) &&
          /\b(?:add|include|yes|please|want|would like|i'd like|we'd like|let's do|sign me up)\b/.test(t.text))) {
        candidates.push({ type: 'lesson', units, index });
      }
    }
  }
  return candidates.filter(c => !withdrawn.test(turns[c.index + 1]?.text ?? '') && !turns.slice(c.index).some(t => {
    if (!cancel.test(t.text)) return false;
    return (c.type === 'wire' ? /\b(?:total|hours?|crew|time|cables?|cabling|wir\w*|pull\w*|prewire)\b/.test(t.text)
      : c.type === 'project' ? /\b(?:total|hours?|crew|time|install\w*|proposal|job|project|quote|estimate)\b/.test(t.text)
      : practice.test(t.text) || /\b(?:extra|additional|minutes?)\b/.test(t.text)) ||
      /\b(?:skip|scratch|cancel|forget|drop|remove|ignore|leave out) (?:it|that|this|that part)\b/.test(t.text);
  }));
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
      const found = [...s.matchAll(duration)];
      if (found.length === 1) holds.push(hundredths(found[0]));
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
export function applyCrewCommitments(plan: DraftPlan, tasks: Tasks, source: string) {
  if (!plan.lines.length && !plan.labor.length) return;
  const claims = instructions(source);
  if (!claims.length) return;
  const hold = (s: string) => {
    const message = 'Confirm crew size and duration for ' + s;
    if (!plan.openQuestions.includes(message)) plan.openQuestions.push(message);
    plan.finished = false;
  };
  const target = claims[0];
  if (claims.some(c => c.type !== target.type || c.units !== target.units))
    return hold('conflicting or overlapping installation commitments. No additional hours were assumed.');
  if (target.type === 'wire') {
    // Retain one routing task. Never divide a crew commitment by material
    // quantities or stack it with already included routing and finish time.
    const allowance = tasks.find(t => t.newRuns && !t.provisionalRuns);
    const line = plan.labor.find(l => l.key === 'task-cable');
    if (!line || !allowance || plan.labor.some(l => l.key === 'task-burial' || !l.key.startsWith('task-')) ||
      target.units > 16000 || /held for/i.test(allowance.basis))
      return hold('the stated wiring time against the verified routes and existing work.');
    const covered = hoursToHundredths(allowance.hours) + hoursToHundredths(allowance.credit);
    if (target.units < covered) return hold('the wiring estimate. The routes already include ' + covered / 100 + ' hours.');
    if (target.units === covered) return;
    if (target.units > 4000) hold('the larger agreed cable allowance before presenting.');
    line.hours = allowance.hours = (target.units - hoursToHundredths(allowance.credit)) / 100;
    allowance.basis += ' The installer allowed ' + target.units / 100 + ' crew hours in all for wiring, including the ' +
      covered / 100 + ' hours already identified.';
    return;
  }
  const inclusive = target.type === 'project';
  const key = inclusive ? 'task-crew-total' : 'task-extended-practice';
  if (plan.labor.some(l => l.key === key)) return;
  const existing = plan.lines.reduce((s, l) => s + laborHundredths(l.quantity, l.laborHoursPerUnit), 0) +
    plan.labor.reduce((s, l) => s + hoursToHundredths(l.hours), 0);
  const taught = plan.labor.filter(l => bench.test(l.description));
  const lessonLines = plan.lines.filter(l => bench.test(l.name) && /\b(?:training|labor|service|programming)\b/i.test(l.category));
  const credit = inclusive ? existing : taught.reduce((s,l) => s + hoursToHundredths(l.hours), 0) +
    lessonLines.reduce((s,l) => s + laborHundredths(l.quantity, l.laborHoursPerUnit), 0);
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
  tasks.push({ task, hours, credit: credit / 100, basis: 'Installer specified ' + target.units / 100 +
    (inclusive ? ' crew hours for the complete installation. All priced work credited once.' :
      ' hours of practice beyond normal setup. Dedicated instruction already on the quote is credited.') });
}
