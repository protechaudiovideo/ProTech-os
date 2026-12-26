import { wholeHomeWork } from '@shared/proposals/crew-plan';
import type { LaborMix } from '@shared/estimating';
import type { DraftPlan } from '@shared/schema/consultations';

// This runs after pricing. Its output is internal and must never feed the quote,
// the adjustment calculation or the client-facing scope.
export function laborMix(
  equipmentCents: number,
  laborCents: number,
  plan: Pick<DraftPlan, 'title' | 'summary' | 'scope' | 'lines'>,
  _newRuns: number,
): LaborMix | undefined {
  if (equipmentCents <= 0 || laborCents < 0) return;
  const scope = [plan.title, plan.summary, plan.scope].join('\n');
  // Rooms, wire count and construction alone say nothing about labor share.
  // Retain the older reference values in the report type for saved reviews.
  const reference = wholeHomeWork(scope) ? 'whole-home' : null;
  return {
    equipmentRatio: laborCents / equipmentCents,
    laborShare: laborCents / (equipmentCents + laborCents),
    reference,
  };
}
