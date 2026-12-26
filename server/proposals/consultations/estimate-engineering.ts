import { eq } from 'drizzle-orm';
import type { EngineeringContext, ReviewResult } from '@shared/engineering';
import type { EstimateReport } from '@shared/estimating';
import type { DraftPlan } from '@shared/schema/consultations';
import { engineeringRuns } from '@shared/schema/engineering';
import type { Db } from '../../db';
import { credentials, reserveReview } from '../../engineering/settings';
import { localReview, prepareResearch, research } from '../../engineering/research';
import { micros, recordUsage } from '../../engineering/usage';
import { addReferences } from '../../engineering/notion';
import { PROTECH_TENANT } from '../services/tenants';

// Never load the benchmark's engineering context, decisions, tests, or opportunity notes.
// No presentation, assignment, sourcing, supplier email, job or approval writes.
function context(id: string, plan: DraftPlan): EngineeringContext {
  const ctx: EngineeringContext = {
    tenantId: PROTECH_TENANT,
    quoteId: id,
    opportunityId: '',
    jobId: null,
    title: plan.title,
    version: 1,
    lines: plan.lines.map((l) => ({
      id: l.key,
      clientSupplied: l.clientSupplied,
      productId: l.productId,
      name: l.name,
      manufacturer: l.manufacturer,
      model: l.model,
      sku: l.sku,
      location: l.room,
      system: l.system,
      category: l.category,
      quantity: l.quantity,
      description: '',
      selected: true,
      optional: false,
      optionGroup: '',
      manualIds: [],
    })),
    sources: [{ id: 'scope', kind: 'scope', title: 'Proposed scope', text: [plan.scope, ...plan.assumptions].join('\n') }],
    warnings: [],
  };
  return ctx;
}

export function designFeedback(plan: DraftPlan) {
  return localReview(context('design', plan))
    .findings.filter((f) => f.critical && f.status !== 'verified')
    .map((f) => f.title + ' — ' + f.detail + ' ' + f.nextStep);
}

export async function reviewEstimate(
  db: Db,
  id: string,
  plan: DraftPlan,
  deadline: number,
  localOnly = false,
): Promise<EstimateReport['engineering']> {
  const ctx = context(id, plan);
  let status = 'local',
    searches = 0,
    cost: number | null = 0;
  let result: ReviewResult = localReview(ctx);
  let paid = false;
  if (!localOnly && plan.lines.length)
    try {
      const settings = await credentials(db);
      if (!settings.enabled || !settings.auto || !settings.apiKey) status = 'paused';
      else if (deadline - Date.now() < 15000) status = 'pending';
      else {
        await addReferences(db, ctx);
        const prepared = await prepareResearch(db, ctx, false);
        const reservation = prepared.needsRequest ? await reserveReview(db, id, undefined, prepared.reused, true) : null;
        const apiKey = reservation?.apiKey;
        if (prepared.needsRequest && !apiKey) status = 'limit';
        else {
          paid = Boolean(apiKey);
          if (paid) cost = null;
          result = await research(ctx, {
            apiKey: apiKey ?? '',
            fetch: apiKey
              ? fetch
              : async () => {
                  throw new Error('No reservation');
                },
            plan: prepared,
            signal: AbortSignal.timeout(Math.max(1, Math.min(110000, deadline - Date.now()))),
            onUsage: async (u) => {
              await recordUsage(db, id, u);
              searches += u.searches;
              cost = (cost ?? 0) + micros(u);
            },
          });
          status = 'completed';
        }
      }
    } catch {
      status = 'failed';
      result.warnings.push('Online verification did not finish. Review model numbers and dependencies before presentation.');
    } finally {
      if (paid)
        await db
          .update(engineeringRuns)
          .set({
            outcome: status === 'completed' ? 'completed' : 'failed',
            incomplete: status !== 'completed' || cost === null,
          })
          .where(eq(engineeringRuns.id, id));
    }
  const findings = result.findings
    .filter((f) => f.status !== 'verified')
    .sort((a, b) => Number(b.critical) - Number(a.critical) || b.evidence.length - a.evidence.length);
  return {
    status,
    searches,
    costCents: cost === null ? null : cost / 10000,
    findings: [
      ...new Set([
        ...result.warnings,
        ...findings.map((f) => (f.critical ? 'Critical · ' : '') + f.title + ' — ' + f.detail + ' ' + f.nextStep),
      ]),
    ],
    sources: result.findings.flatMap((f) =>
      f.evidence.flatMap((e) => (e.url?.startsWith('https://') ? [{ title: f.title, url: e.url }] : [])),
    ),
  };
}
