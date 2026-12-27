import type { Request } from "express";
import { sql } from "drizzle-orm";
import type { DispatchAcknowledgement, DispatchReceipt } from "@shared/timeclock/dispatch";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { audit } from "../core/audit";
import { conflict, forbidden, notFound } from "../lib/http";
import { db } from "./db";
import { dispatchDirectory } from "./project-directory";

export function canRespondInPerson(req: Request) {
  const p = req.principal;
  return !!req.sessionId && p?.via === "session" && (p.access.timeclock === "edit" || p.access.timeclock === "manage");
}

// A receipt is a personal response to one immutable plan revision, including
// cancellations. It says nothing about delivery, device, location or work.
export async function acknowledgeDispatch(req: Request, input: DispatchAcknowledgement): Promise<DispatchReceipt> {
  const p = req.principal;
  if (!p || !canRespondInPerson(req)) throw forbidden("Only the assigned worker can acknowledge this stop.");
  const { id, revision } = input;
  return db.transaction(async tx => {
    const [worker] = (await tx.execute<{ id: string }>(sql`
      select id from timeclock.users where core_user_id = ${p.userId}`)).rows;
    if (!worker) throw forbidden("An active linked worker is required.");

    // Serialize with edits and other responses. Revalidate the session, link,
    // access and current assignment after waiting, never by matching email.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('timeclock:dispatch:' || ${worker.id},0))`);
    const eligible = await tx.execute(sql`
      select 1 from timeclock.users w
      join core.users u on u.id = w.core_user_id
      join core.sessions s on s.user_id = u.id
      join core.roles r on r.id = u.role_id
      left join core.role_permissions rp on rp.role_id = r.id and rp.module = 'timeclock'
      left join core.user_permission_overrides o on o.user_id = u.id and o.module = 'timeclock'
      where w.id = ${worker.id} and w.is_active and w.login_enabled and w.employment_type = 'employee'
        and u.id = ${p.userId} and u.is_active and (u.auth_method is null or u.invite_accepted_at is not null)
        and (r.is_admin or coalesce(o.level, rp.level) in ('edit','manage'))
        and s.id = ${req.sessionId} and s.expires_at > clock_timestamp()
        and (s.password_expires_at is null or s.password_expires_at > clock_timestamp())
        and (s.google_verified_at is not null or s.mfa_verified_at is not null)
      for share of w, u, s`);
    if (!eligible.rowCount) throw forbidden("Your Timeclock access changed. Refresh your plan.");

    const [row] = (await tx.execute<{ revision: number; date: string; projectId: string; acknowledgedAt: string | null }>(sql`
      select d.revision, d.arrival_date::text as date, d.project_id as "projectId", d.acknowledged_at as "acknowledgedAt"
      from timeclock.dispatch_revisions d
      where d.stop_id = ${id} and d.worker_id = ${worker.id} and d.current_revision for update`)).rows;
    if (!row) throw notFound("This stop is not in your plan.");
    if (row.revision !== revision) throw conflict("This stop changed. Read the current plan before acknowledging it.");
    if (row.date < getPayrollDateKey(new Date())) throw conflict("Only today's and future stops can be acknowledged.");

    const site = await tx.execute(sql`select 1 from timeclock.projects p
      join core.projects j on j.id = p.core_project_id
      join core.customers c on c.id = j.customer_id
      join core.properties a on a.customer_id = c.id and (j.property_id is null or a.id = j.property_id)
      where p.id = ${row.projectId} for share of p,j,c,a`);
    if (!site.rowCount || !(await dispatchDirectory(tx)).some(job => job.projectId === row.projectId)) {
      throw conflict("The project or site is no longer available. Refresh your plan.");
    }
    if (row.acknowledgedAt) return { id, revision, acknowledgedAt: new Date(row.acknowledgedAt).toISOString() };
    const [saved] = (await tx.execute<{ at: string }>(sql`
      update timeclock.dispatch_revisions set acknowledged_at = clock_timestamp()
      where stop_id = ${id} and revision = ${revision} and worker_id = ${worker.id}
        and current_revision and acknowledged_at is null
        and arrival_date >= (clock_timestamp() at time zone 'America/New_York')::date
      returning acknowledged_at as at`)).rows;
    if (!saved) throw conflict("Refresh your plan before acknowledging this stop.");
    await audit(tx, req, { module: "timeclock", action: "dispatch.acknowledged", entity: "dispatch",
      entityId: id, after: { revision } });
    return { id, revision, acknowledgedAt: new Date(saved.at).toISOString() };
  });
}
