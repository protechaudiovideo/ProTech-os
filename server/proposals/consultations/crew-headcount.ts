import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { hoursToHundredths } from '@shared/proposals/money';
import { spokenTurns } from './crew-blocks';
import { elapsedParts } from './crew-duration';

const assignment =
  /\b(?:we|i)(?:'ll| will| are going to|'m going to) (?:send|assign|schedule|have) (one|two|three|four|[1-4]) (?:of our )?(?:installer|technician|tech)s?\b/;
const team =
  /\b(?:techs?|technicians?|installers?|(?:one|two|three|four|\d+) (?:people|guys)|crew|both of us|helper|assistant|(?:one|two|three|four|\d+) of (?:us|you)|(?:arrive|work|working|stay|there|be|come|coming|installer|tech) alone|solo|by myself|on my own)\b/;
const partial =
  /\b(?:only (?:the|for)|just for|initially|first (?:part|time|visit|day)|second (?:visit|day)|half|later|more|extra|other (?:job|visit|company)|option\w*|possible|usually|once|leave early|if|maybe|could|would|might|may|or|not|past|normally|except|unless|beforehand|separate|instead|partial|per|each|tentative|also)\b|[?@<>$]/;
const whole =
  /\b(?:(?:for |throughout )?(?:the |this )?(?:whole|entire|full) (?:visit|job|installation|project)|from start to finish|the whole time)\b/;
const approves =
  /^(?:client|customer|owner|homeowner|buyer|manager)\s*:.*\b(?:go ahead|let's (?:go|do|move forward)|yes,? proceed|write it up|please (?:do|schedule|book)|approved)\b/;
const changed =
  /\b(?:hold off|don't|do not|won't|stop|cancel\w*|withdraw\w*|changed?|maybe|not yet|leave that out|can't|cannot|unless|instead|never mind|no thanks|wait|switch to|one more|add another|extra trip|reschedule|not sure|no longer|skip (?:the|this|that))\b/;

/**
 * Headcount without a time promise is a staffing estimate only. The person
 * hours come from the finished estimate, never the other way around.
 * Account for one assignment covering the whole job, or an unambiguous
 * one-device swap. Do not extend a task crew to the rest of a mixed job.
 */
export function estimateStaffing(
  plan: DraftPlan,
  source: string,
  hours: number,
  checks: NonNullable<EstimateReport['timeChecks']>,
): EstimateReport['staffingEstimate'] {
  if (!Number.isFinite(hours) || hours <= 0 || checks.length || plan.laborOption || plan.pendingProducts?.length)
    return;
  const turns = spokenTurns(source);
  const mentions = turns.filter((t) => t.seller && team.test(t.text));
  if (mentions.length !== 1 || turns.some((t) => t.seller && elapsedParts(t.text).length)) return;
  const turn = mentions[0];
  const phrases = turn.text.split(/(?<=[.!?;])\s+/);
  const phrase = phrases.find((s) => assignment.test(s));
  const match = phrase && assignment.exec(phrase);
  if (!phrase || !match || partial.test(phrase) || team.test(turn.text.replace(match[0], ''))) return;
  const people = Number(match[1]) || ['zero', 'one', 'two', 'three', 'four'].indexOf(match[1]);
  if (people > 1 && !/\b(?:together|at the same time|side by side)\b/.test(phrase)) return;
  const single =
    people === 1 &&
    plan.lines.length === 1 &&
    plan.lines[0].quantity === 1 &&
    plan.lines[0].laborHoursPerUnit > 0 &&
    !plan.labor.length &&
    hoursToHundredths(hours) === hoursToHundredths(plan.lines[0].laborHoursPerUnit) &&
    !plan.prewire?.some((r) => r.status === 'new') &&
    /\bto (?:swap|replace|change out|install) (?:the |your |this |that |a |an )?(?:(?:old|existing|new) )?(?:amp|amplifier|router|switch|receiver|access point|camera)\b/.test(
      phrase,
    );
  if (!whole.test(phrase) && !single) return;
  if (single && !whole.test(phrase)) {
    const part = /\b(?:amp|amplifier|router|switch|receiver|access point|camera)\b/.exec(phrase)![0];
    if (!new RegExp('\\b' + (part.startsWith('amp') ? 'amp(?:lifier)?' : part) + '\\b', 'i').test(plan.lines[0].name))
      return;
  }
  const follow = turns.slice(turns.indexOf(turn) + 1).filter((t) => t.text);
  if (
    !follow
      .slice(0, 5)
      .some((t) => !t.seller && approves.test(t.text) && !/\?|\b(?:if|maybe|not|only if|but|unless)\b/.test(t.text)) ||
    follow.some((t) => changed.test(t.text) || team.test(t.text) || elapsedParts(t.text).length) ||
    changed.test(turn.text) ||
    /\b(?:no|actually|scratch|correction|maybe|if|unless|might|pending)\b/.test(turn.text)
  )
    return;
  return { people, estimatedPersonHours: (hoursToHundredths(hours) * people) / 100 };
}
