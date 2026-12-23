// The job lifecycle (plan 5.3, 5.5, 5.6; docs/features/lifecycle.md). Registers its per-job counts on the job
// summary (getJobSummary), its scheduled jobs and its MCP tools.
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db';
import { registerJobCount } from '../spine/summary';
import './jobs';
import './tools';
import './kickoff-tools';

const count = async (db: Db, q: SQL) => Number(((await db.execute(q)).rows[0] as { n?: number } | undefined)?.n ?? 0);

// Racks (Rack Builder links racks to jobs through its project's core_project_id).
registerJobCount('racks', (db, job) => count(db, sql`select count(*)::int as n from rackbuilder.project_racks pr join rackbuilder.projects p on p.id = pr.project_id
  where p.core_project_id = ${job.id} and p.archived = false`));
// Change-order lines not yet sent to the client (drafts, waiting for Ben, approved).
registerJobCount('changeOrderLines', (db, job) => count(db, sql`select count(*)::int as n from core.change_order_items i join core.change_orders co on co.id = i.change_order_id
  where co.job_id = ${job.id} and co.status in ('draft', 'ready', 'approved') and i.removed_at is null`));
registerJobCount('dailyReports', (db, job) => count(db, sql`select count(*)::int as n from core.daily_reports where job_id = ${job.id}`));
registerJobCount('logins', (db, job) => count(db, sql`select count(*)::int as n from core.job_logins where job_id = ${job.id} and archived_at is null`));

export { lifecycleRoutes } from './routes';
export { requestChangeOrderApproval, setChangeOrderApprovalHandler } from './approvals';
export { createPurchaseRequest, onOrderOutsideScope, setPurchasingHooks } from './purchasing-hooks';
export { missingDailyReports } from './daily-reports';
export { unsentChangeOrders } from './change-orders';
