import { sql } from "drizzle-orm";
import { z } from "zod";
import { users } from "@shared/schema/timeclock";
import { lunchDates } from "@shared/timeclock/paid-lunch";
import { lunchNeedsReview, lunchSpans, type LunchSpan } from "./lunch-coverage";
import { canWorkerLogin } from "@shared/timeclock/worker-policy";
import { loadPrincipal } from "../access/permissions";
import type { Db } from "../db";
import { badRequest, forbidden, notFound } from "../lib/http";
import { registerTool } from "../platform/mcp";
import { recordMcpAudit } from "./admin-services";
import { db } from "./db";
import { crewOnly, eligiblePlanner } from "./dispatch";
import { dispatchDirectory } from "./project-directory";
import { existingWorkerForPrincipal } from "./protech-auth";
import { accountLink, rosterActive } from "./worker-roster";

const input = { ...lunchDates.shape, workerId: z.string().trim().min(1).max(128).optional() };
type PilotQuery = z.infer<typeof lunchDates> & { workerId?: string };
type Employee = {
  id: string; account: string | null; login: boolean; assignable: boolean;
};

// Use the same roster, stop revisions, site eligibility and access checks as
// dispatch. Never create a worker link, a login or a test stop to test access.
async function status(tx: Db, { from, through, workerId }: PilotQuery) {
  if (!lunchDates.safeParse({ from, through }).success) throw badRequest("Choose up to 31 consecutive days.");
  const { rows: crew } = await tx.execute<Employee>(sql`
    select ${users.id} as id, ${users.coreUserId} as account, ${users.loginEnabled} as login,
      (${crewOnly}) as assignable
    from ${users} left join core.users as linked_account on ${accountLink}
    where ${rosterActive} and ${users.employmentType} = 'employee'
      ${workerId ? sql`and ${users.id} = ${workerId}` : sql``} order by ${users.id}`);
  if (workerId && !crew.length) throw notFound("Choose an active employee.");
  const ids = sql`(select jsonb_array_elements_text(${JSON.stringify(crew.map(w => w.id))}::jsonb))`;
  const { rows: plans } = await tx.execute<{
    worker: string; project: string; cancelled: boolean; acknowledged: boolean;
  }>(sql`
    select worker_id as worker, project_id as project, status = 'cancelled' as cancelled,
      acknowledged_at is not null as acknowledged
    from timeclock.dispatch_revisions where current_revision
      and worker_id in ${ids} and arrival_date between ${from} and ${through}`);
  const sites = new Set(plans.length ? (await dispatchDirectory(tx)).map(job => job.projectId) : []);

  // Multiple submissions by the same person on one date never earn extra
  // trial days. Preserve overlapping concerns and unresolved days separately.
  const { rows: days } = await tx.execute<{
    worker: string; date: string; reports: number; pending: boolean; flagged: boolean;
    interrupted: boolean; lunchStart: string | null; lunchMinutes: number | null; spans: LunchSpan[] | null;
  }>(sql`
    select d.worker_id as worker, d.work_date::text as date, count(*)::int as reports,
      bool_or(d.status = 'pending') as pending, bool_or(d.status = 'flagged') as flagged,
      bool_or(d.timeline->>'interruption' = 'true') as interrupted,
      to_char(l.start_time,'HH24:MI') as "lunchStart", l.minutes as "lunchMinutes", ${lunchSpans} as spans
    from timeclock.field_days d left join timeclock.paid_lunches l using (worker_id, work_date)
    where d.worker_id in ${ids} and d.work_date between ${from} and ${through}
    group by d.worker_id, d.work_date, l.worker_id, l.work_date, l.start_time, l.minutes order by d.work_date`);

  // Only load account-level permissions for a named check. General team
  // progress needs no access to the staff account directory or contact data.
  let access = null;
  if (workerId) {
    const employee = crew[0];
    const p = employee.account && employee.login ? await loadPrincipal(tx, employee.account) : null;
    const planning = p && await eligiblePlanner(tx, p, true);
    access = {
      linked: !!employee.account,
      canSubmitOwnDay: p?.access.timeclock === "edit" || p?.access.timeclock === "manage",
      canPlanInApp: !!planning?.canPlan, canPlanAsPM: !!planning?.pm,
      assignableByPM: !!employee.assignable,
    };
  }
  const visible = plans.filter(p => sites.has(p.project));
  const acknowledged = visible.filter(p => p.acknowledged);
  return {
    from, through, workerId: workerId ?? null, employees: crew.length, access,
    schedule: {
      scheduled: visible.filter(p => !p.cancelled).length, cancellations: visible.filter(p => p.cancelled).length,
      acknowledged: acknowledged.length, noResponseRecorded: visible.length - acknowledged.length,
      unavailableSite: plans.length - visible.length,
    },
    field: {
      dates: new Set(days.map(d => d.date)).size, workers: new Set(days.map(d => d.worker)).size,
      workerDays: days.length, reports: days.reduce((sum, d) => sum + d.reports, 0),
      multipleReports: days.filter(d => d.reports > 1).length,
      pending: days.filter(d => d.pending).length, flagged: days.filter(d => d.flagged).length,
      allReportsReviewed: days.filter(d => !d.pending && !d.flagged).length,
      interrupted: days.filter(d => d.interrupted).length,
      osLunchAnswered: days.filter(d => d.lunchMinutes != null).length,
      osLunchNeedsReview: days.filter(d => d.lunchMinutes != null &&
        lunchNeedsReview(d.date, d.lunchStart, d.lunchMinutes, d.spans)).length,
    },
    confirmsPhoneDelivery: false, verifiesWorkedTime: false, authorizesPayroll: false,
  };
}

registerTool({
  name: "timeclock_pilot_status", module: "timeclock", access: "read", strictInput: true, input,
  permitted: p => p.isAdmin && p.access.timeclock === "manage" && p.via !== "device",
  description: "Admin trial counts for up to 31 inclusive Eastern dates (from, through). Optional active employee workerId adds app and PM eligibility. Count current revisions including cancellations, with unavailable sites separate. A response is voluntary. No response implies nothing about phone delivery. Count each worker and date once in workerDays, even with several reports. Flags can overlap. OS lunch answers include explicit none. osLunchNeedsReview counts answered worker-days when the saved interval no longer fits. An empty sample proves nothing. No confirmation of hours, jobs or pay. No writes or contact data. Use on demand.",
  async handler(args, { principal: p }) {
    const serviceAccountId = p.via === "token" ? "token:" + (p.tokenId ?? p.userId) : "user:" + p.userId;
    const event = { serviceAccountId, toolName: "pilot_status", action: "pilot_status", input: args };
    let report;
    try {
      const actor = await existingWorkerForPrincipal(p);
      if (actor && !canWorkerLogin(actor)) throw forbidden();
      report = await db.transaction(tx => status(tx, args), { isolationLevel: "repeatable read", accessMode: "read only" });
    } catch (error) {
      await recordMcpAudit({ ...event, outcome: "error" });
      throw error;
    }
    await recordMcpAudit({ ...event, outcome: "success" });
    return report;
  },
});
