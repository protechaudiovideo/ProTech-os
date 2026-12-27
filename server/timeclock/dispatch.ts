import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Request } from "express";
import { users } from "@shared/schema/timeclock";
import type { DispatchPlan, DispatchQuery, DispatchStop, DispatchUpdate, ManualDispatch } from "@shared/timeclock/dispatch";
import { easternDateTime, easternParts, getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { canWorkerLogin } from "@shared/timeclock/worker-policy";
import { audit } from "../core/audit";
import { badRequest, conflict, forbidden } from "../lib/http";
import { db } from "./db";
import { projectDirectory, selectableProject } from "./project-directory";
import { existingWorkerForPrincipal, workerForPrincipal } from "./protech-auth";
import { accountLink, rosterActive } from "./worker-roster";

async function caller(req: Request, link = false) {
  const p = req.principal;
  if (!p || p.via === "device") throw forbidden();
  const worker = link && p.via === "session" ? await workerForPrincipal(p) : await existingWorkerForPrincipal(p);
  if (worker && !canWorkerLogin(worker)) throw forbidden("Inactive Timeclock account.");
  const admin = p.access.timeclock === "manage";
  const ownId = worker?.coreUserId === p.userId ? worker.id : undefined;
  if (!admin && !ownId) throw forbidden("An active linked employee is required.");
  return { admin, ownId, principal: p };
}

const workerName = sql<string>`coalesce(nullif(trim(${users.displayName}), ''), concat_ws(' ', ${users.firstName}, ${users.lastName}))`;
// Give the planner only the matching fields, without phone numbers, addresses, rates or payroll data.
export async function dispatchOptions(req: Request) {
  if (!(await caller(req)).admin) throw forbidden();
  const workers = (await db.execute<{ workerId: string; workerName: string }>(sql`
    select ${users.id} as "workerId", ${workerName} as "workerName"
    from ${users} left join core.users as linked_account on ${accountLink}
    where ${rosterActive} order by "workerName", "workerId"`)).rows;
  const projects = (await projectDirectory(false)).map(p => ({
    projectId: p.id, projectName: p.clientName || p.name, jobName: p.name,
  }));
  return { workers, projects };
}

const columns = sql`d.stop_id as id, d.worker_id as "workerId", d.stop_key as "stopKey",
  d.project_id as "projectId", d.arrival_date::text as date, d.arrival, d.status, d.source,
  d.changed_by as "changedBy", d.issued_at as "issuedAt", d.revision`;

type Saved = Omit<DispatchStop, "workerName" | "projectName" | "issuedAt"> & { issuedAt: Date | string };
function stop(row: Saved, worker: string, project: string): DispatchStop {
  return { ...row, workerName: worker, projectName: project, issuedAt: new Date(row.issuedAt).toISOString() };
}

export async function listDispatch(req: Request, query: DispatchQuery): Promise<DispatchPlan> {
  const { admin, ownId } = await caller(req, req.method === "GET");
  const self = query.mine || !admin;
  if (self && (!ownId || (query.workerId && query.workerId !== ownId))) throw forbidden();
  const workerId = self ? ownId : query.workerId;
  const today = getPayrollDateKey(new Date());
  const from = query.from ?? today;
  const to = query.to ?? from;
  if (from > to || Date.parse(to) - Date.parse(from) > 365 * 86_400_000) {
    throw badRequest("Use an ordered range of up to 366 Eastern dates.");
  }
  // Filter on current revisions before applying the date range. A moved visit must
  // disappear from the old day even if its replacement lies outside the query.
  const rows = (await db.execute<Saved & { workerName: string }>(sql`
    select ${columns}, ${workerName} as "workerName" from timeclock.dispatch_revisions d
      join ${users} on ${users.id} = d.worker_id
      left join core.users as linked_account on ${accountLink}
    where d.current_revision and d.arrival_date between ${from} and ${to}
      and ${rosterActive} ${workerId ? sql`and d.worker_id = ${workerId}` : sql``}
    order by d.arrival_date, d.arrival, d.worker_id, d.stop_key`)).rows;
  if (!rows.length) return { today, stops: [] };
  const directory = new Map((await projectDirectory(false)).map(p => [p.id, p.clientName || p.name]));
  return { today, stops: rows.flatMap(row => {
    const project = directory.get(row.projectId);
    return project ? [stop(row, row.workerName, project)] : [];
  }) };
}

const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// The scoped integration authenticates the original author in the source system.
// The signed-in admin path deliberately has no sender, channel or timestamp fields.
export async function updateDispatch(req: Request, input: DispatchUpdate | ManualDispatch) {
  const { admin, principal } = await caller(req);
  const event = "source" in input ? input : undefined;
  if (!admin || principal.via !== (event ? "token" : "session")) throw forbidden();
  const { workerId, stopKey, action, date, arrival, projectId, expectedRevision, preview } = input;
  const source = event?.source ?? "manual";
  const changedBy = event?.changedBy ?? "admin";
  const payload = digest(action, date, arrival, projectId, changedBy, event?.issuedAt);
  const identity = event ? digest(source, event.sourceRef) : digest(source, principal.userId, expectedRevision, payload);
  const local = easternParts(easternDateTime(date, arrival));
  if (local.dateKey !== date || local.hour * 60 + local.minute !== Number(arrival.slice(0, 2)) * 60 + Number(arrival.slice(3))) {
    throw badRequest("Arrival does not exist on this Eastern date.");
  }

  return db.transaction(async tx => {
    // Serialize different visits for this worker too, including the very first two arrivals.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('timeclock:dispatch:' || ${workerId},0))`);
    const [worker] = (await tx.execute<{ name: string }>(sql`select ${workerName} as name
      from ${users} left join core.users as linked_account on ${accountLink}
      where ${users.id} = ${workerId} and ${rosterActive} for share of users`)).rows;
    if (!worker) throw badRequest("Select an active Timeclock worker.");
    const [current] = (await tx.execute<Saved>(sql`select ${columns} from timeclock.dispatch_revisions d
      where d.worker_id = ${workerId} and d.stop_key = ${stopKey} and d.current_revision`)).rows;
    const [prior] = (await tx.execute<{ payload: string }>(sql`select payload_digest as payload from timeclock.dispatch_revisions
      where worker_id = ${workerId} and stop_key = ${stopKey} and event_digest = ${identity}`)).rows;
    if (prior && prior.payload !== payload) throw conflict("Source event already used with different details.");
    const now = new Date();
    const issuedAt = event ? new Date(event.issuedAt) : now;
    if (!Number.isFinite(issuedAt.getTime()) || issuedAt.getTime() > now.getTime() + 60_000) {
      throw badRequest("Use the actual event timestamp.");
    }
    if (!prior) {
      if ((current?.revision ?? 0) !== expectedRevision || (current && issuedAt <= new Date(current.issuedAt))) {
        throw conflict("Stale or conflicting update. Read the latest plan and verify the original instruction.");
      }
      if (date < getPayrollDateKey(now)) throw badRequest("Select today or a future Eastern date.");
      if (action === "cancel" && (!current || current.status !== "scheduled" || current.date !== date ||
          current.arrival !== arrival || current.projectId !== projectId)) {
        throw conflict("Cancel only a matching scheduled stop. Read the latest plan first.");
      }
      if (action === "schedule") {
        const occupied = await tx.execute(sql`select 1 from timeclock.dispatch_revisions where current_revision and status = 'scheduled'
          and worker_id = ${workerId} and stop_key <> ${stopKey} and arrival_date = ${date} and arrival = ${arrival}`);
        if (occupied.rows.length) throw conflict("This worker has a stop at this time. Read the latest plan first.");
      }
    }
    const project = await selectableProject(prior && current ? current.projectId : projectId, tx);
    if (!project) throw badRequest("Select an active, accepted Timeclock project with a verified site.");
    const name = project.clientName || project.name;
    // An old retry must show the latest state, never resurrect or echo a superseded stop.
    if (prior && current) return { stop: stop(current, worker.name, name), preview, replayed: true };
    const next = stop({
      id: current?.id ?? randomUUID(), workerId, stopKey, projectId, date, arrival,
      status: action === "schedule" ? "scheduled" : "cancelled",
      revision: expectedRevision + 1, source, changedBy, issuedAt,
    }, worker.name, name);
    if (!preview) {
      if (current) await tx.execute(sql`update timeclock.dispatch_revisions set current_revision = false
        where worker_id = ${workerId} and stop_key = ${stopKey} and current_revision`);
      await tx.execute(sql`insert into timeclock.dispatch_revisions
        (stop_id, worker_id, stop_key, project_id, arrival_date, arrival, status, revision,
         source, changed_by, issued_at, actor_user_id, event_digest, payload_digest)
        values (${next.id}, ${workerId}, ${stopKey}, ${projectId}, ${date}, ${arrival}, ${next.status}, ${next.revision},
          ${source}, ${changedBy}, ${issuedAt}, ${principal.userId}, ${identity}, ${payload})`);
      await audit(tx, req, { module: "timeclock", action: "dispatch." + action, entity: "dispatch", entityId: next.id,
        after: { workerId, projectId, revision: next.revision, source, changedBy } });
    }
    return { stop: next, preview, replayed: false };
  });
}
