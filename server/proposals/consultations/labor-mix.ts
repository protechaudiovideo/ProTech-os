import type { LaborMix } from '@shared/estimating';
import type { DraftPlan } from '@shared/schema/consultations';

// This runs after pricing. Its output is internal and must never feed the quote,
// the adjustment calculation or the client-facing scope.
export function laborMix(
  equipmentCents: number,
  laborCents: number,
  plan: Pick<DraftPlan, 'title' | 'summary' | 'scope' | 'lines'>,
  newRuns: number,
): LaborMix | undefined {
  if (equipmentCents <= 0 || laborCents < 0) return;
  const scope = [plan.title, plan.summary, plan.scope].join('\n');
  const rooms = new Set(plan.lines.map((l) => l.room.trim().toLowerCase()).filter(Boolean));
  const systems = new Set(plan.lines.map((l) => l.system.trim().toLowerCase()).filter(Boolean));
  const wholeHome = /\b(?:whole[- ](?:home|house)|throughout (?:the )?(?:house|home)|entire (?:house|home))\b/i.test(
    scope,
  );
  const theater = /\b(?:theat(?:er|re)|cinema|media room)\b/i.test(scope);
  const supplyOnly = /\b(?:supply only|equipment only|no installation|installation by others)\b/i.test(scope);
  let reference: LaborMix['reference'] = null;
  if (!supplyOnly && !(theater && !wholeHome)) {
    if (/\b(?:new construction|new build|pre[- ]drywall|open framing|before drywall)\b/i.test(scope))
      reference = 'new-construction';
    else if (wholeHome || (rooms.size >= 3 && systems.size >= 2)) reference = 'whole-home';
    else if (newRuns >= 4) reference = 'wiring';
  }
  return {
    equipmentRatio: laborCents / equipmentCents,
    laborShare: laborCents / (equipmentCents + laborCents),
    reference,
  };
}
