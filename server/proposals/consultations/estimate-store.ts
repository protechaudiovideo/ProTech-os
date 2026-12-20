import { sql } from 'drizzle-orm';
import type { Db } from '../../db';
import { PROTECH_TENANT as tenant } from '../services/tenants';
import type { EstimateRun, EstimateReport } from '@shared/estimating';
import { micros } from '../../engineering/usage';

type Kind = 'studio' | 'native';
const fields = sql`id, status, started_at as "startedAt",finished_at as "finishedAt",input_tokens as "inputTokens",output_tokens as "outputTokens",cost_micros/10000.0::float as "costCents", error, report`;
export async function latestEstimate(db: Db, kind: Kind, source: string, admin: boolean) {
  const [run] = (
    await db.execute<EstimateRun & Record<string, unknown>>(sql`select ${fields} from proposals.estimate_runs
    where tenant_id=${tenant} and kind=${kind} and source_id=${source} order by started_at desc limit 1`)
  ).rows;
  if (!run) return null;
  if (run.status === 'running' && Date.now() - Date.parse(run.startedAt) > 360000) {
    run.status = 'failed';
    run.error = 'This run timed out. Check usage before retrying.';
  }
  if (run.report && !admin)
    for (const m of run.report.history.matches) {
      m.marginPercent = m.actualHours = m.purchasedCents = m.changeOrders = m.serviceCalls = m.fieldIssues = null;
    }
  return run;
}

export async function claimEstimate(db: Db, kind: Kind, source: string, request: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('estimate-run'),hashtext(${source}))`);
    const same = sql`tenant_id=${tenant} and kind=${kind} and source_id=${source}`;
    await tx.execute(
      sql`update proposals.estimate_runs set status='failed',finished_at=now(),error='Estimate timed out.' where ${same} and status='running' and started_at < now()-interval '6 minutes'`,
    );
    const [claim] = (
      await tx.execute<{ id: string }>(sql`insert into proposals.estimate_runs(tenant_id,kind,source_id,request_id)
      select ${tenant},${kind},${source},${request}::uuid where not exists
      (select from proposals.estimate_runs where ${same} and (status='running' or (${kind}='studio' and status='completed')))
      on conflict do nothing returning id`)
    ).rows;
    return claim?.id;
  });
}
export async function recordDraftUsage(
  db: Db,
  id: string,
  u: { inputTokens: number; outputTokens: number; cachedTokens: number },
) {
  const cost = micros({ ...u, searches: 0 });
  await db.execute(sql`update proposals.estimate_runs set input_tokens=input_tokens+${u.inputTokens},output_tokens=output_tokens+${u.outputTokens},
    cost_micros=coalesce(cost_micros,0)+${cost} where id=${id} and tenant_id=${tenant} and status='running'`);
  return cost;
}
export async function finishEstimate(db: Db, id: string, report: EstimateReport | null, error?: string) {
  const result =
    await db.execute(sql`update proposals.estimate_runs set status=${report ? 'completed' : 'failed'},finished_at=now(),
    report=${report ? JSON.stringify(report) : null}::jsonb,error=${error ?? null} where id=${id} and tenant_id=${tenant} and status='running' returning id`);
  if (!result.rows.length) throw new Error('Estimate lease expired.');
}
