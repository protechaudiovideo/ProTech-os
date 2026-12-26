import { isBulkWire } from './bulk-wire';
import type { QuoteTotals } from './calc';
import { hoursToHundredths, laborHundredths, mulDivRound } from './money';
import type { CrewPlan, QuoteContent, QuoteLine } from './schemas';

export function extraCrewHundredths(plan?: CrewPlan): number {
  if (!plan) return 0;
  return [plan.access, plan.integration, plan.returnVisit, plan.instruction]
    .reduce((sum, value) => sum + hoursToHundredths(value), 0);
}

export function wireStock(line: QuoteLine): boolean {
  return line.kind === 'equipment' && (line.laborBasis === 'total' || isBulkWire(line));
}

/** An old signed line is still priced exactly as it was sold. On the first
 * stock edit carry the old extended hours into the new flat field, once. */
export function wireTotal(line: QuoteLine): number {
  return (line.laborBasis === 'total'
    ? hoursToHundredths(line.laborHours)
    : laborHundredths(line.quantity, line.laborHours)) / 100;
}

export function stockEdit(next: QuoteLine, prior?: QuoteLine): QuoteLine {
  if (next.kind !== 'equipment' || next.laborBasis === 'total' || !isBulkWire(next)) return next;
  const legacy = prior && wireStock(prior) && next.productId === prior.productId;
  if (legacy && prior.quantity === next.quantity && prior.laborHours === next.laborHours) return next;
  const laborHours = legacy && next.laborHours === prior.laborHours ? wireTotal(prior) : next.laborHours;
  return { ...next, laborHours, laborBasis: 'total' };
}

export function catalogLabor(product: Parameters<typeof isBulkWire>[0], unitHours: number) {
  return isBulkWire(product) ? { laborBasis: 'total' as const, laborHours: 0 } : { laborHours: unitHours };
}

export function wiringWork(line: QuoteLine): boolean {
  return line.kind === 'labor' &&
    /\b(?:pre[- ]?wir(?:e|ing)|cable (?:routing|pulls?|installation)|wire pulls?|rough[- ]?in wiring|pull(?:ing)? (?:wire|cable)|(?:existing wiring|cable) termination)\b/i.test(line.name);
}

export function wholeHomeWork(text: string): boolean {
  // A network can cover every room. Only compare an integrated project with
  // the whole-home reference, never a single trade, a future phase or a room count.
  if (/\b(?:supply[- ]only|equipment[- ]only|no installation|installation by others|pre[- ]?wire only)\b/i.test(text))
    return false;
  return text.split(/[.!?\n]/).some(part => {
    if (!/\b(?:whole[- ](?:home|house)|throughout (?:the )?(?:house|home)|entire (?:house|home))\b/i.test(part)
      || /\b(?:future|later|eventually|instead of|not (?:a |the )?whole|excluding|existing whole)\b/i.test(part)) return false;
    if (/\b(?:a\/?v|audio[, /&-]+(?:and )?video|home integration|integrated home)\b/i.test(part)) return true;
    const systems = [/\b(?:audio|music|speakers?)\b/i, /\b(?:displays?|tvs?|theater|video distribution)\b/i,
      /\b(?:lighting|shades?)\b/i, /\b(?:control4|automation|integrated control)\b/i, /\b(?:network|wi-?fi)\b/i];
    return systems.filter(re => re.test(part)).length >= 2;
  });
}

/** Keep quote totals authoritative, including per-rate rounding and options. */
export function summarizeCrew(draft: QuoteContent, totals: QuoteTotals) {
  let devices = 0;
  let wiring = 0;
  let grouped = 0;
  for (const line of draft.lines) {
    const amount = totals.lines[line.id];
    if (!amount?.included) continue;
    if (wireStock(line) || wiringWork(line)) wiring += amount.laborHundredths;
    else if (line.kind === 'equipment') devices += amount.laborHundredths;
    if (line.kind !== 'labor' && (line.laborRateCents ?? draft.laborRateCents) === draft.laborRateCents)
      grouped += amount.laborHundredths;
  }
  const extra = extraCrewHundredths(draft.crewPlan);
  const reserve = hoursToHundredths(draft.crewPlan?.reserve ?? 0);
  const equipment = totals.equipmentCents - totals.allowanceCents;
  const other = totals.laborHundredths - devices - wiring - extra;
  return {
    deviceHours: devices / 100, wiringHours: wiring / 100, otherHours: other / 100,
    extraHours: extra / 100, reserveHours: reserve / 100, quotedHours: totals.hours,
    scheduledHours: (totals.laborHundredths + reserve) / 100,
    extraCents: mulDivRound(grouped + extra, draft.laborRateCents, 100) - mulDivRound(grouped, draft.laborRateCents, 100),
    laborShare: equipment > 0 ? totals.laborCents / (equipment + totals.laborCents) : null,
    wholeHome: wholeHomeWork([draft.title, draft.summary, draft.scope].join('\n')),
  };
}
