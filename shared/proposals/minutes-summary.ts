import type { EstimateReport } from '../estimating';
import type { CrewPlan, QuoteLine } from './schemas';
import type { QuoteTotals } from './calc';
import { extraCrewHundredths, PROGRAMMING_RATE_CENTS } from './crew-plan';

// Match the included quote and count hub minutes once. Crew additions belong
// to installation. A scheduling reserve never adds quoted minutes.
export function minutesSummary(lines: QuoteLine[], totals: QuoteTotals, crewPlan?: CrewPlan): NonNullable<EstimateReport['laborMinutes']> {
  let installation = extraCrewHundredths(crewPlan) * .6, programming = 0, hubs = 0;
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
