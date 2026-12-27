import { createHash, createHmac, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Request } from "express";
import { users } from "@shared/schema/timeclock";
import type { DispatchOptions, DispatchPlan, DispatchQuery, DispatchStop, DispatchUpdate, ManualDispatch } from "@shared/timeclock/dispatch";
import { getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { canWorkerLogin } from "@shared/timeclock/worker-policy";
import { audit } from "../core/audit";
import type { Principal } from "../access/permissions";
import type { Db } from "../db";
import { badRequest, conflict, forbidden } from "../lib/http";
import { db } from "./db";
import { dispatchDirectory } from "./project-directory";
import { existingWorkerForPrincipal } from "./protech-auth";
import { canRespondInPerson } from "./dispatch-acknowledgement";
import { checkDispatchConflicts, verifyTimes } from "./dispatch-conflicts";
import { accountLink, rosterActive } from "./worker-roster";

// Test the actual application role and permission. A Timeclock display role
// alone cannot establish who can plan for someone else.
export async function eligiblePlanner(connection: Db, p: Principal, linked: boolean) {
  const admin = p.access.timeclock === "manage";
  const pm = p.via === "session" && linked && p.access.timeclock === "edit" &&
    p.roleKey === "project_manager" && !!(await connection.execute(sql`
      select 1 from core.roles where id = ${p.roleId} and is_built_in and key = 'project_manager'`)).rowCount;
  return { admin, pm, canPlan: admin || pm };
}

async function caller(req: Request) {
  const p = req.principal;
  if (!p || p.via === "device") throw forbidden();
  const worker = await existingWorkerForPrincipal(p);
  if (worker && !canWorkerLogin(worker)) throw forbidden("Inactive Timeclock account.");
  const ownId = worker?.coreUserId === p.userId ? worker.id : undefined;
  return { ...await eligiblePlanner(db, p, !!ownId), ownId, principal: p };
}

// Limit PM access on options, lists and writes alike. No general staff browser.
export const crewOnly = sql`${users.employmentType} = 'employee' and ${users.loginEnabled}
  and (linked_account.auth_method is null or linked_account.invite_accepted_at is not null)
  and exists (
    select 1 from core.roles r
    left join core.role_permissions rp on rp.role_id=r.id and rp.module='timeclock'
    left join core.user_permission_overrides o on o.user_id=linked_account.id and o.module='timeclock'
    where r.id = linked_account.role_id and r.is_built_in and r.key in ('technician','project_manager')
      and coalesce(o.level,rp.level) = 'edit')`;

const workerName = sql<string>`coalesce(nullif(trim(${users.displayName}), ''), concat_ws(' ', ${users.firstName}, ${users.lastName}))`;
// Give the planner only the matching fields, without phone numbers, addresses, rates or payroll data.
export async function dispatchOptions(req: Request): Promise<DispatchOptions> {
  const { canPlan, pm } = await caller(req);
  if (!canPlan) throw forbidden();
  const workers = (await db.execute<{ workerId: string; workerName: string }>(sql`
    select ${users.id} as "workerId", ${workerName} as "workerName"
    from ${users} left join core.users as linked_account on ${accountLink}
    where ${rosterActive} ${pm ? sql`and ${crewOnly}` : sql``} order by "workerName", "workerId"`)).rows;
  const projects = (await dispatchDirectory()).map(({ projectId, projectName, jobName }) =>
    ({ projectId, projectName, jobName }));
  return { workers, projects };
}

const columns = sql`d.stop_id as id, d.worker_id as "workerId", d.stop_key as "stopKey",
  d.project_id as "projectId", d.arrival_date::text as date, d.arrival, d.status, d.source,
  d.changed_by as "changedBy", d.issued_at as "issuedAt", d.revision,
  d.planned_end as "end", d.travel_minutes as "travelMinutes", d.cancellation_reason as "cancellationReason",
  d.source_version as "sourceVersion", d.original_at as "originalAt",
  d.recorded_at as "recordedAt", d.acknowledged_at as "acknowledgedAt"`;

type Saved = Omit<DispatchStop, "workerName" | "projectName" | "issuedAt"> & { issuedAt: Date | string };
function stop(row: Saved, worker: string, project: string): DispatchStop {
  return { ...row, workerName: worker, projectName: project,
    ...(row.recordedAt ? { recordedAt: new Date(row.recordedAt).toISOString() } : {}),
    acknowledgedAt: row.acknowledgedAt ? new Date(row.acknowledgedAt).toISOString() : null,
    originalAt: row.originalAt ? new Date(row.originalAt).toISOString() : null, issuedAt: new Date(row.issuedAt).toISOString() };
}

export async function listDispatch(req: Request, query: DispatchQuery): Promise<DispatchPlan> {
  const { canPlan, pm, ownId, principal } = await caller(req);
  const self = query.mine || !canPlan;
  if (self && query.workerId && query.workerId !== ownId) throw forbidden();
  const workerId = self ? ownId : query.workerId;
  const today = getPayrollDateKey(new Date());
  const from = query.from ?? today;
  const to = query.to ?? from;
  if (from > to || Date.parse(to) - Date.parse(from) > 365 * 86_400_000) {
    throw badRequest("Use an ordered range of up to 366 Eastern dates.");
  }
  if (self && !ownId) {
    if (principal.via !== "session") throw forbidden("An active linked employee is required.");
    return { today, canPlan, stops: [] };
  }
  // Filter on current revisions before applying the date range. A moved visit must
  // disappear from the old day even if its replacement lies outside the query.
  const rows = (await db.execute<Saved & { workerName: string }>(sql`
    select ${columns}, ${workerName} as "workerName" from timeclock.dispatch_revisions d
      join ${users} on ${users.id} = d.worker_id
      left join core.users as linked_account on ${accountLink}
    where d.current_revision and d.arrival_date between ${from} and ${to}
      and ${rosterActive} ${pm ? sql`and ${crewOnly}` : sql``} ${workerId ? sql`and d.worker_id = ${workerId}` : sql``}
    order by d.arrival_date, d.arrival, d.worker_id, d.stop_key`)).rows;
  if (!rows.length) return { today, canPlan, stops: [] };
  const directory = new Map((await dispatchDirectory()).map(p => [p.projectId, p.projectName]));
  return { today, canPlan, stops: rows.flatMap(row => {
    const project = directory.get(row.projectId);
    if (!project) return [];
    const canAcknowledge = canRespondInPerson(req) && row.workerId === ownId && row.date >= today && !row.acknowledgedAt;
    return [{ ...stop(row, row.workerName, project), canAcknowledge }];
  }) };
}

const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// Preview receipts bind a human PM's session and worker to one exact change.
// A preview never writes even a draft. Recheck all conflicts again on confirm.
function manualReceipt(req: Request, key: string, preview: boolean, supplied?: string) {
  const keyForSession = req.sessionId;
  if (!keyForSession) throw forbidden();
  const sign = (expiry: number) => expiry + "." + createHmac("sha256", keyForSession)
    .update("dispatch-preview:" + key + ":" + expiry).digest("hex");
  if (preview) return sign(Date.now() + 10 * 60_000);
  const expiry = Number(supplied?.split(".")[0]);
  if (!Number.isSafeInteger(expiry) || expiry < Date.now() || supplied !== sign(expiry)) {
    throw conflict("Preview this change again before saving.");
  }
}

// The connector verifies the actual sender, channel and edit history upstream.
// Its declarations constrain the accepted event shape. They do not authenticate a speaker.
export async function updateDispatch(req: Request, input: DispatchUpdate | ManualDispatch) {
  const { canPlan, pm, principal } = await caller(req);
  const event = "source" in input ? input : undefined;
  if (!canPlan || principal.via !== (event ? "token" : "session")) throw forbidden();
  const { workerId, stopKey, action, date, arrival, projectId, expectedRevision, preview } = input;
  const source = event?.source ?? "manual";
  const changedBy = event?.changedBy ?? (pm ? "project_manager" : "admin");
  const reason = action === "cancel" ? input.cancellationReason ?? "crew_cancelled" : null;
  const hasMetadata = !!event && [event.originalAt, event.sourceVersion, event.timeKind, event.instruction, event.origin]
    .some(v => v !== undefined);
  const complete = event?.originalAt && event.sourceVersion && event.timeKind && event.instruction && event.origin;
  if (hasMetadata && !complete) throw badRequest("Include the original timestamp, source version, origin, crew instruction and time meaning.");
  const original = event && complete ? digest(source, event.sourceRef) : null;
  const originalAt = event?.originalAt ? new Date(event.originalAt) : null;
  const stamp = event && new Date(event.issuedAt);
  if (originalAt && stamp && (!Number.isFinite(+originalAt) || +originalAt > +stamp ||
      (event?.sourceVersion === 1) !== (+originalAt === +stamp))) {
    throw badRequest("Use the original timestamp for version 1 and the actual later timestamp for edits.");
  }
  const legacy = digest(action, date, arrival, projectId, changedBy, event?.issuedAt);
  const payload = hasMetadata || input.end != null || input.travelMinutes != null || input.cancellationReason
    ? digest(legacy, originalAt, event?.timeKind, input.end, input.travelMinutes, reason) : legacy;
  const identity = event ? (original ? digest(original, event.sourceVersion) : digest(source, event.sourceRef))
    : digest(source, principal.userId, expectedRevision, payload);

  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('timeclock:dispatch:' || ${workerId},0))`);
    const [worker] = (await tx.execute<{ name: string; account: string | null }>(sql`
      select ${workerName} as name, ${users.coreUserId} as account from ${users}
      left join core.users as linked_account on ${accountLink}
      where ${users.id} = ${workerId} and ${rosterActive} ${pm ? sql`and ${crewOnly}` : sql``} for share of users`)).rows;
    if (!worker) throw badRequest("Choose an active, eligible crew member.");
    const [current] = (await tx.execute<Saved>(sql`select ${columns} from timeclock.dispatch_revisions d
      where d.worker_id = ${workerId} and d.stop_key = ${stopKey} and d.current_revision`)).rows;
    const [prior] = (await tx.execute<{ payload: string }>(sql`select payload_digest as payload from timeclock.dispatch_revisions
      where worker_id = ${workerId} and stop_key = ${stopKey} and event_digest = ${identity}`)).rows;
    if (prior && prior.payload !== payload) throw conflict("Source event already used with different details.");
    if (event && !complete && !prior) throw badRequest("Unversioned events may only retry a saved legacy instruction. Verify the original source.");
    const target = prior && current ? current.projectId : projectId;
    const project = (await dispatchDirectory(tx)).find(p => p.projectId === target);
    if (!project?.coreProjectId) throw badRequest("This job is unavailable in Timeclock. Check the active job and its verified site.");
    const name = project.projectName;
    // Old deliveries always return the current plan, even after cancellation or a move.
    if (prior && current) return { stop: stop(current, worker.name, name), preview, replayed: true };

    const now = new Date();
    const issuedAt = stamp ?? now;
    if (!Number.isFinite(+issuedAt) || +issuedAt > +now + 60_000) throw badRequest("Use the actual event timestamp.");
    if ((current?.revision ?? 0) !== expectedRevision || (current && issuedAt <= new Date(current.issuedAt))) {
      throw conflict("Stale or conflicting update. Read the latest plan and verify the original instruction.");
    }
    if (original && event && originalAt) {
      const [latest] = (await tx.execute<{ key: string; author: string; at: string; version: number; revision: number }>(sql`
        select stop_key as key, changed_by as author, original_at as at, source_version as version, revision
        from timeclock.dispatch_revisions where worker_id = ${workerId} and original_event_digest = ${original}
        order by source_version desc limit 1`)).rows;
      if (latest && (latest.key !== stopKey || latest.author !== changedBy || +new Date(latest.at) !== +originalAt ||
          latest.revision !== current?.revision || event.sourceVersion! <= latest.version)) {
        throw conflict("The original author, visit key or edit sequence conflicts with the stored message. Check the original.");
      }
    }
    if (date < getPayrollDateKey(now)) throw badRequest("Select today or a future Eastern date.");
    if (action === "cancel" && (!current || current.status !== "scheduled" || current.date !== date ||
        current.arrival !== arrival || current.projectId !== projectId)) {
      throw conflict("Cancel only a matching scheduled stop. Read the latest plan first.");
    }
    // Existing evidence can only be removed explicitly. Check this after
    // idempotency so a retry cannot be mistaken for an edit to a later revision.
    if (action === "schedule" && current) {
      if (current.end != null && input.end === undefined) {
        throw conflict("This stop has a planned end. Keep it, confirm a new end or explicitly clear it.");
      }
      if (current.travelMinutes != null && input.travelMinutes === undefined) {
        throw conflict("This stop has a travel estimate. Keep it, confirm a new estimate or explicitly clear it.");
      }
    }
    const change = action === "cancel" ? { ...input, end: current?.end, travelMinutes: current?.travelMinutes } : input;
    verifyTimes(change);
    await checkDispatchConflicts(tx, change, project.coreProjectId, worker.account,
      current?.status === "scheduled" ? current.date : undefined);
    const previewToken = pm ? manualReceipt(req, digest(workerId, stopKey, identity), preview, "previewToken" in input ? input.previewToken : undefined) : undefined;
    const next = stop({
      id: current?.id ?? randomUUID(), workerId, stopKey, projectId, date, arrival,
      status: action === "schedule" ? "scheduled" : "cancelled",
      revision: expectedRevision + 1, source, changedBy, issuedAt,
      sourceVersion: event?.sourceVersion ?? null, originalAt: originalAt?.toISOString() ?? null,
      end: change.end ?? null, travelMinutes: change.travelMinutes ?? null,
      cancellationReason: reason,
    }, worker.name, name);
    if (!preview) {
      if (current) await tx.execute(sql`update timeclock.dispatch_revisions set current_revision = false
        where worker_id = ${workerId} and stop_key = ${stopKey} and current_revision`);
      const [created] = (await tx.execute<{ at: string }>(sql`insert into timeclock.dispatch_revisions
        (stop_id, worker_id, stop_key, project_id, arrival_date, arrival, status, revision,
         source, changed_by, issued_at, actor_user_id, event_digest, payload_digest,
         original_event_digest, original_at, source_version, time_kind, planned_end, travel_minutes, cancellation_reason)
        values (${next.id}, ${workerId}, ${stopKey}, ${projectId}, ${date}, ${arrival}, ${next.status}, ${next.revision},
          ${source}, ${changedBy}, ${issuedAt}, ${principal.userId}, ${identity}, ${payload},
          ${original}, ${originalAt}, ${next.sourceVersion}, ${event?.timeKind ?? null}, ${next.end},
          ${next.travelMinutes}, ${reason}) returning recorded_at as at`)).rows;
      next.recordedAt = new Date(created.at).toISOString();
      await audit(tx, req, { module: "timeclock", action: "dispatch." + action, entity: "dispatch", entityId: next.id,
        after: { workerId, projectId, revision: next.revision, source, changedBy } });
    }
    return { stop: next, preview, replayed: false, previewToken };
  });
}
