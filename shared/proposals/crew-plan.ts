import { isBulkWire } from './bulk-wire';
import type { QuoteTotals } from './calc';
import { deviceDefaults } from './device-labor';
import { hoursToHundredths, laborHundredths, mulDivRound, QTY_PLACES } from './money';
import type { CrewPlan, QuoteContent, QuoteLine } from './schemas';

export const PROGRAMMING_RATE_CENTS = 15_000;

// A device count may have up to four decimal places. Keep all counted
// minutes exact until rounding a rate group or displaying total hours.
// Keep the half-minute used by catalog bridges even at fractional quantity.
export const UNITS_PER_MINUTE = 2 * 10 ** QTY_PLACES;
export const UNITS_PER_HOUR = 60 * UNITS_PER_MINUTE;
export const UNITS_PER_HUNDREDTH = UNITS_PER_HOUR / 100;

export function deviceHours(labor: NonNullable<QuoteLine['deviceLabor']>) {
  return mulDivRound((labor.installMinutes + labor.programmingMinutes) * 2, 100, 120) / 100;
}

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

export function catalogLabor(
  product: Parameters<typeof isBulkWire>[0] & { id?: string; manufacturer?: string },
  unitHours: number,
) {
  if (isBulkWire(product)) return { laborBasis: 'total' as const, laborHours: 0 };
  const deviceLabor = deviceDefaults({
    id: product.id, name: product.name, manufacturer: product.manufacturer, model: product.model ?? '',
    sku: product.sku ?? '', category: product.category ?? '',
  }, unitHours);
  return deviceLabor ? { laborHours: deviceHours(deviceLabor), deviceLabor: { ...deviceLabor, catalogVersion: 2 as const } } : { laborHours: unitHours };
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
    const sellRate = line.laborRateCents ?? line.changeOrderCrewRateCents ?? draft.laborRateCents;
    if (amount.installMinutes != null && amount.programmingMinutes != null) {
      // The calculator already scaled and validated the source quantity.
      const install = Math.round(amount.installMinutes * UNITS_PER_MINUTE);
      const programming = Math.round(amount.programmingMinutes * UNITS_PER_MINUTE);
      devices += install + programming;
      if (sellRate === draft.laborRateCents) grouped += install;
      if (draft.laborRateCents === (line.changeOrderCrewRateCents ?? PROGRAMMING_RATE_CENTS)) grouped += programming;
      continue;
    }
    if (wireStock(line) || wiringWork(line)) wiring += amount.laborHundredths;
    else if (line.kind === 'equipment') devices += amount.laborHundredths * UNITS_PER_HUNDREDTH;
    if (line.kind !== 'labor' && sellRate === draft.laborRateCents)
      grouped += amount.laborHundredths * UNITS_PER_HUNDREDTH;
  }
  const deviceHundredths = mulDivRound(devices, 1, UNITS_PER_HUNDREDTH);
  const extra = extraCrewHundredths(draft.crewPlan);
  const reserve = hoursToHundredths(draft.crewPlan?.reserve ?? 0);
  const equipment = totals.equipmentCents - totals.allowanceCents;
  const other = totals.laborHundredths - deviceHundredths - wiring - extra;
  return {
    deviceHours: deviceHundredths / 100, wiringHours: wiring / 100, otherHours: other / 100,
    extraHours: extra / 100, reserveHours: reserve / 100, quotedHours: totals.hours,
    scheduledHours: (totals.laborHundredths + reserve) / 100,
    extraCents: mulDivRound(grouped + extra * UNITS_PER_HUNDREDTH, draft.laborRateCents, UNITS_PER_HOUR) -
      mulDivRound(grouped, draft.laborRateCents, UNITS_PER_HOUR),
    laborShare: equipment > 0 ? totals.laborCents / (equipment + totals.laborCents) : null,
    wholeHome: wholeHomeWork([draft.title, draft.summary, draft.scope].join('\n')),
  };
}
