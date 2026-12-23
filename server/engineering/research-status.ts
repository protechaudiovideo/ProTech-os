import { and, eq, sql } from 'drizzle-orm';
import { engineeringSettings as settings } from '@shared/schema/engineering';
import { hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import { canRead } from '../crm/hub';
import type { Db } from '../db';
import { forbidden, HttpError } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { salesKey } from '../proposals/consultations/settings';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { extraAttempts, pendingExtras } from './allowance';
import { currentMonth, environment, month, researchSettings } from './settings';

// Field questions share the same pool. A partial count would overstate the
// number of ordinary reviews left, so require both field read scopes.
const permitted = (p: Principal) =>
  p.isAdmin && p.via !== 'device' && p.access.proposals === 'manage' && hasScope(p, 'proposals', 'manage') &&
  canRead(p, 'projects') && canRead(p, 'crm');

async function researchStatus(db: Db, p: Principal) {
  if (!permitted(p) || !(await isOperationsOwner(db, p))) throw forbidden();
  // Unclaimed settings allow an administrator to set up the UI. That does
  // not identify an allowance owner for the assistant.
  const [owner] = await db.select({ month: sql<string>`${currentMonth}` }).from(settings).where(
    and(eq(settings.environment, environment()), eq(settings.approverId, p.userId)),
  );
  if (!owner) throw forbidden();
  const cfg = await researchSettings(db);
  const extras = await extraAttempts(db);
  const { rows: [pending] } = await db.execute<{ count: number }>(sql`select count(*)::int as count ${pendingExtras()}`);

  // Native estimates, Studio replays and blind runs each have one receipt.
  // Never add the consultation mirror or the Engineering amount in the report.
  // As in listEstimates, a stale claim is no longer running. Do not repair it here.
  const { rows: [estimates] } = await db.execute<{
    attempts: number; running: number; partial: number; micros: string | null;
  }>(sql`select count(*)::int attempts,
      count(*) filter (where status='running' and started_at >= now()-interval '6 minutes')::int running,
      count(*) filter (where status<>'completed' or cost_micros is null or cost_micros < 0)::int partial,
      sum(cost_micros) filter (where cost_micros >= 0) micros
    from proposals.estimate_runs
    where tenant_id=${PROTECH_TENANT} and started_at >= ${month()}
      and started_at < (date_trunc('month',now() at time zone 'UTC') + interval '1 month') at time zone 'UTC'`);
  const metered = estimates.micros === null ? null : Number(estimates.micros);
  return {
    utcMonth: owner.month,
    engineering: {
      enabled: cfg.enabled,
      automatic: cfg.auto,
      connectionConfigured: cfg.keyConfigured,
      monthlyAttemptLimit: cfg.monthlyLimit,
      standardAttempts: cfg.used,
      remainingStandardAttempts: Math.max(0, cfg.monthlyLimit - cfg.used),
      extraAttempts: extras,
      pendingExtraRequests: pending.count,
      standardGate: !cfg.enabled ? 'paused' : !cfg.keyConfigured ? 'missing_connection' :
        cfg.used >= cfg.monthlyLimit ? 'at_limit' : 'below_limit',
    },
    estimating: {
      connectionConfigured: Boolean(await salesKey(db)),
      attempts: estimates.attempts,
      running: estimates.running,
      incompleteReceipts: estimates.partial,
      recordedCostUsdMicros: Number.isSafeInteger(metered) ? metered : null,
      monthlyLimitUsdMicros: null,
      remainingUsdMicros: null,
      costGate: 'unverified',
    },
    guidance: 'Engineering counts attempts. Estimating records separate, potentially partial costs. No monthly estimating dollar limit or provider balance is verified. Check spending approval before paid work.',
  };
}

registerTool({
  name: 'proposals_research_status',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  permitted,
  input: {},
  description:
    'Read the current UTC month’s Engineering allowance, attempts, pending requests and separate estimating receipts in millionths of a US dollar. Local settings cannot confirm provider credit or authorize spending. Requires the operations owner who manages the allowance, proposals:write, projects:read and crm:read. No model call, reservation, approval or change.',
  async handler(_args, { db, principal }) {
    try {
      return await db.transaction(tx => researchStatus(tx, principal), { isolationLevel: 'repeatable read', accessMode: 'read only' });
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) throw error;
      // The MCP transport returns thrown messages. Keep SQL and internal IDs private.
      throw new HttpError(503, 'Research status is unavailable. Check the allowance before any paid work.');
    }
  },
});
