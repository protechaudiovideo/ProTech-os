import type { EstimateCompleteness, EstimateReport } from '@shared/estimating';
import type { DraftPlan } from '@shared/schema/consultations';
import { bulkWire } from './prewire';
import { verifiedOwnedPlayerVisit } from './owned-setup';

export const noSelectedEquipment =
  'No selected equipment — No active proposal lines to compare. Save the intended equipment or confirm the existing system.';

type Inputs = Pick<EstimateReport, 'laborTasks' | 'checks' | 'engineering' | 'hours'> & {
  gaps: Array<{ key: string; critical: boolean; question: string }>;
  options?: string[];
  suppliedJob?: boolean;
};

// Review only. This function sees neither the accepted scope nor actuals and
// cannot increase quantities, allowances or labor to meet a target ratio.
export function estimateCompleteness(plan: DraftPlan, input: Inputs): EstimateCompleteness {
  const routes = plan.prewire ?? [];
  const overlap = plan.openQuestions.some((q) => q.startsWith('Reconcile existing standalone labor'));
  const cable = overlap ? undefined : input.laborTasks?.find((t) => t.newRuns !== undefined);
  const bulkCable = plan.lines.some(bulkWire);
  const holds = routes.filter(
    (r) =>
      r.status === 'unknown' ||
      (r.status === 'new' && (r.provisional || !r.locations || !r.cablesPerLocation || !cable?.newRuns)),
  );
  const unpriced = plan.openQuestions.some((q) => q.startsWith('Reconcile unpriced wiring'));
  const unresolved = holds.length || (unpriced || cable?.provisionalRuns || (bulkCable && !routes.length) ? 1 : 0);
  const blockers: string[] = [];
  const ownedVisit = verifiedOwnedPlayerVisit(plan, input.hours) || !!input.suppliedJob;
  if (!plan.lines.length && !ownedVisit)
    blockers.push(
      input.hours
        ? 'Labor only. Confirm who supplies equipment and materials before quoting.'
        : 'No verified items or labor. Confirm the work requested before quoting.',
    );
  if (unresolved) {
    const rooms = [...new Set(holds.map((r) => r.room).filter(Boolean))].slice(0, 3);
    const where = rooms.length ? ' in ' + rooms.join(', ') : '';
    const provisional = cable && (cable.provisionalRuns || holds.some((r) => r.status === 'new' && r.provisional));
    blockers.push(
      (provisional ? 'Confirm provisional wiring allowance' : 'Wiring incomplete') +
        where +
        '. Confirm who pulls each route, locations, cables per location and access.',
    );
  }
  const missingSystems = input.gaps.filter((g) => g.key.startsWith('scope.')).map((g) => g.question);
  blockers.push(...missingSystems);
  const held = plan.openQuestions.filter((q) =>
    /^(?:Design review ·|Review omitted equipment|Review a line with invalid|Confirm installation labor for client-supplied|Verify \d+ ×|Confirm outstanding equipment|Confirm crew size and duration|Confirm labor coverage|The correction window ended|Correction paused|Correction unavailable|Insufficient time for another correction|Review duplicate materials|Reconcile unpriced wiring|Reconcile existing standalone labor)/.test(
      q,
    ),
  );
  // Keep a list of catalog requirements from crowding out engineering or labor risks.
  const pendingProducts = held.filter((q) => q.startsWith('Confirm outstanding equipment'));
  blockers.push(...held.filter((q) => !pendingProducts.includes(q)));
  blockers.push(
    ...input.gaps.filter((g) => g.critical && !g.key.startsWith('scope.')).map((g) => g.question),
    ...input.engineering.findings.filter(
      (f) => f.startsWith('Critical') && !(ownedVisit && f === 'Critical · ' + noSelectedEquipment),
    ),
    ...pendingProducts,
  );
  const unique = (values: string[]) => [...new Set(values)];
  return {
    status: blockers.length ? 'incomplete' : 'review',
    blockers: unique(blockers),
    priorities: unique([
      ...blockers,
      ...plan.openQuestions,
      ...input.gaps.map((g) => g.question),
      ...input.checks,
    ]).slice(0, 5),
    options: unique(input.options ?? []),
    missingSystems,
    wiring: {
      runs: cable?.newRuns ?? 0,
      ...(cable?.provisionalRuns ? { provisionalRuns: cable.provisionalRuns } : {}),
      unresolved,
      // Includes credited catalog/manual time once, even when the allowance nets to zero.
      crewHours: cable ? Math.round((cable.hours + cable.credit) * 100) / 100 : 0,
      bulkCable,
    },
  };
}
