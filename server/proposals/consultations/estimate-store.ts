import { changes, currentVersions } from './calculator-revisions';
import { sql } from 'drizzle-orm';
import { conflict } from '../../lib/http';
import type { Db } from '../../db';
import { PROTECH_TENANT as tenant } from '../services/tenants';
import type { EstimateRun, EstimateReport } from '@shared/estimating';
import type { TokenUsage } from '../../engineering/response-meter';
import { micros } from '../../engineering/usage';

export const ESTIMATE_VERSION = 58;
type Kind = 'studio' | 'native';
const fields = sql`id, status, started_at as "startedAt",finished_at as "finishedAt",input_tokens as "inputTokens",output_tokens as "outputTokens",cost_micros/10000.0::float as "costCents", error, report`;
export async function latestEstimate(db: Db, kind: Kind, source: string, admin: boolean) {
  const [run] = (
    await db.execute<EstimateRun & Record<string, unknown>>(sql`select ${fields} from proposals.estimate_runs
    where tenant_id=${tenant} and kind=${kind} and source_id=${source} order by started_at desc, id desc limit 1`)
  ).rows;
  if (!run) return null;
  if (run.status === 'running' && Date.now() - Date.parse(run.startedAt) > 360000) {
    run.status = 'failed';
    run.error = 'This run timed out. Check usage before retrying.';
  }
  if (run.status === 'completed' && run.report) {
    run.calculatorUpdates = run.report.calculators ? changes(run.report.calculators, await currentVersions(db)) : [];
    run.upgradeAvailable = !run.report.calculators || (run.report.version ?? 1) < ESTIMATE_VERSION || run.calculatorUpdates.length > 0;
  }
  if (run.report?.history && !admin) delete run.report.history.crewVariance;
  if (run.report && !admin)
    for (const m of run.report.history?.matches ?? []) {
      delete m.completedBeforeVisit;
      m.marginPercent = m.actualHours = m.elapsedCrewHours = m.purchasedCents = m.changeOrders = m.serviceCalls = m.fieldIssues = null;
    }
  return run;
}

// Only the latest non-calibration run per source. Keep the status filter outside
// DISTINCT ON so an old failure cannot hide a subsequent successful run.
export async function listEstimates(db: Db, kind: Kind | undefined, status: EstimateRun['status'] | undefined, offset: number, limit: number) {
  const rows = (await db.execute<{
    id: string; kind: Kind; sourceId: string; status: EstimateRun['status']; startedAt: string; finishedAt: string | null;
  }>(sql`
    select id, kind, source_id as "sourceId", status, started_at as "startedAt", finished_at as "finishedAt"
    from (
      select distinct on (kind,source_id) id,kind,source_id,started_at,finished_at,
        case when status='running' and started_at < now() - interval '6 minutes' then 'failed' else status end as status
      from proposals.estimate_runs
      where tenant_id=${tenant} and source_id ~ '^[A-Za-z0-9_-]{1,100}$' ${kind ? sql`and kind=${kind}` : sql``}
      order by kind, source_id, started_at desc, id desc
    ) as latest
    ${status ? sql`where status=${status}` : sql``}
    order by started_at desc, id desc limit ${limit + 1} offset ${offset}
  `)).rows;
  return { items: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
}

export async function claimEstimate(db: Db, kind: Kind, source: string, request: string) {
  return db.transaction(async (tx) => {
    // Never overlap paid blind replays on a shared Sales key. The database lock
    // spans the claim only. The persisted run covers the asynchronous work.
    const blind = kind === 'studio' && source.startsWith('blind:');
    if (blind)
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('blind-calibration'),hashtext(${tenant}))`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('estimate-run'),hashtext(${source}))`);
    const same = sql`tenant_id=${tenant} and kind=${kind} and source_id=${source}`;
    await tx.execute(
      sql`update proposals.estimate_runs set status='failed',finished_at=now(),error='Estimate timed out.' where ${same} and status='running' and started_at < now()-interval '6 minutes'`,
    );
    // Only a completed replay with the same engines can suppress an explicit upgrade.
    const revisions = kind === 'studio' ? JSON.stringify(await currentVersions(tx)) : null;
    const [claim] = (
      await tx.execute<{ id: string }>(sql`insert into proposals.estimate_runs(tenant_id,kind,source_id,request_id)
      select ${tenant},${kind},${source},${request}::uuid where not exists
      (select from proposals.estimate_runs where ${same} and (status='running' or (${kind}='studio' and status='completed' and coalesce((report->>'version')::int,1)>=${ESTIMATE_VERSION} and report->'calculators'=${revisions}::jsonb)))
      on conflict do nothing returning id`)
    ).rows;
    if (blind && claim) {
      const active = await tx.execute(sql`select 1 from proposals.estimate_runs
        where tenant_id=${tenant} and kind='studio' and source_id like 'blind:%'
          and id<>${claim.id} and status='running' and started_at >= now()-interval '6 minutes' limit 1`);
      // Throwing rolls back this new claim. Duplicate requests can still read their saved result.
      if (active.rows.length)
        throw conflict('Another blind estimate is running. Check its result and remaining budget before continuing.', 'calibration_busy');
    }
    return claim?.id;
  });
}
export async function recordDraftUsage(
  db: Db,
  id: string,
  u: TokenUsage & { searches?: number },
) {
  const cost = micros({ ...u, searches: u.searches ?? 0 });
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

// Called only after final validation and pricing. Read just the previous printed amounts and item identities.
export async function priorReplay(db: Db, source: string) {
  const [row] = (
    await db.execute<{
      summary: Pick<EstimateReport, 'totalCents' | 'hours' | 'equipmentCents' | 'feesCents' | 'taxCents' | 'laborCents'> & {
        costCents: number | null;
        items: Array<{ sku: string; name: string; quantity: number }>;
      };
    }>(sql`
 select jsonb_build_object(
  'hours',report->'hours','totalCents',report->'totalCents','equipmentCents',report->'equipmentCents',
  'laborCents',report->'laborCents','feesCents',report->'feesCents','taxCents',report->'taxCents',
  'costCents',cost_micros/10000.0::float + (report#>>'{engineering,costCents}')::float,
  'items',(select coalesce(jsonb_agg(jsonb_build_object('sku',i->'sku','name',i->'name','quantity',i->'quantity')),'[]'::jsonb) from jsonb_array_elements(report->'items') i)
 ) as summary
 from proposals.estimate_runs where tenant_id=${tenant} and source_id=${source} and kind='studio' and status='completed'
 order by started_at desc limit 1`)
  ).rows;
  return row?.summary;
}
