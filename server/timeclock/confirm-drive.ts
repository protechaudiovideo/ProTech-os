// A reviewed Drive starts through ordinary Clock In. Only that still-open
// punch can be divided. The phone never chooses the worker, end or duration.
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Request } from "express";
import type { Request as LegacyRequest } from "express4";
import { z } from "zod";
import { auditLog, projects as coreProjects } from "@shared/schema";
import { projects, timeEntries, users, type TimeEntry, type User } from "@shared/schema/timeclock";
import { paidLunch } from "@shared/timeclock/paid-lunch";
import { getPayrollDateKey, payrollDateRange } from "@shared/timeclock/payroll-period";
import { canWorkerLogin } from "@shared/timeclock/worker-policy";
import { audit } from "../core/audit";
import type { Db } from "../db";
import { badRequest, conflict, forbidden } from "../lib/http";
import { db } from "./db";
import { managerClockInError } from "./manager-clock-in";
import { savePaidLunch } from "./paid-lunch";
import { digest, lockWorker } from "./pay-profiles";
import { projectDirectory } from "./project-directory";
import { asSignedInUser } from "./protech-auth";
import { lockActivePunch, reportVersion } from "./punches";
import { accountLink, linkedAccount, rosterActive } from "./worker-roster";

const gpsSessionId = z.uuid();
const driveStart = z.strictObject({ locationType: z.literal("drive"), gpsSessionId });
const instant = z.iso.datetime({ precision: 3, offset: true }).refine(s => Number.isFinite(Date.parse(s)));
const boundary = { start: instant, automatic: z.boolean() };
const id = z.string().min(1).max(128).regex(/^[^\x00-\x1f\x7f]+$/);
const segment = z.discriminatedUnion("locationType", [
  z.strictObject({ ...boundary, locationType: z.literal("drive") }),
  z.strictObject({ ...boundary, locationType: z.literal("warehouse"), place: z.enum(["nextfab", "home-depot"]) }),
  z.strictObject({ ...boundary, locationType: z.enum(["on-site", "service-call"]), projectId: id }),
]);

export const confirmedDriveSchema = z.strictObject({
  currentEntryId: id, gpsSessionId, clockInTime: instant,
  segments: z.array(segment).min(1).max(256),
  paidLunch: paidLunch.optional(),
});

const started = "time_entry.drive_started";
const confirmed = "time_entry.drive_confirmed";
const entity = "timeclock_drive";
const stale = () => conflict("This drive changed. Check the current shift and timesheet before continuing.");

export function canReviewDrive(request: LegacyRequest, worker: User) {
  const p = (request as unknown as Request).principal;
  return !!p && p.via === "session" && (p.access.timeclock === "edit" || p.access.timeclock === "manage")
    && p.userId === worker.coreUserId && canWorkerLogin(worker) && !managerClockInError(worker.role, "drive");
}

// Recheck the account binding and role after lockActivePunch has locked the
// worker. A permission or roster change must not authorize an old phone.
async function checkDriver(tx: Db, request: LegacyRequest, worker: User) {
  const p = (request as unknown as Request).principal!;
  const [current] = await tx.select({ worker: users }).from(users).innerJoin(linkedAccount, accountLink)
    .where(and(eq(users.id, worker.id), rosterActive)).for("share");
  if (!current || !canReviewDrive(request, asSignedInUser(current.worker, p))) throw forbidden();
}

// Audit rows are indexed by entity and worker. Scope every read to the actual
// session actor as well. This is an opaque id for recovery, never a credential.
function eventFor(worker: User, action: string) {
  return and(eq(auditLog.module, "timeclock"), eq(auditLog.entity, entity), eq(auditLog.entityId, worker.id),
    eq(auditLog.actorKind, "user"), eq(auditLog.actorUserId, worker.coreUserId!), eq(auditLog.action, action));
}

export function reviewedStart(request: LegacyRequest, worker: User) {
  if (!Object.hasOwn(request.body ?? {}, "gpsSessionId")) return;
  if (!canReviewDrive(request, worker)) throw forbidden();
  const parsed = driveStart.safeParse(request.body);
  if (!parsed.success) throw badRequest("Start a new Drive without location details.");
  const { gpsSessionId } = parsed.data;
  return {
    gpsSessionId,
    // Called inside startShift's worker lock. Reject a late replay even after
    // that shift was already confirmed, switched or ended on the web.
    async record(tx: Db, entry: TimeEntry) {
      await checkDriver(tx, request, worker);
      const [prior] = await tx.select({ id: auditLog.id }).from(auditLog).where(and(eventFor(worker, started),
        sql`lower(${auditLog.after}->>'gpsSessionId') = ${gpsSessionId.toLowerCase()}`)).limit(1);
      if (prior) throw stale();
      await audit(tx, request as unknown as Request, {
        module: "timeclock", action: started, entity, entityId: worker.id,
        after: { gpsSessionId, currentEntryId: entry.id, clockInTime: entry.clockInTime, version: reportVersion(entry) },
      });
    },
  };
}

export async function activeDriveId(tx: Db, worker: User, entry: TimeEntry | null) {
  if (!entry || entry.userId !== worker.id || entry.locationType !== "drive" || entry.projectId != null ||
      entry.isManual !== false || entry.breakStartTime || entry.breakMinutes !== 0 || entry.clockOutTime ||
      entry.latitude != null || entry.longitude != null) return;
  const [row] = await tx.select({ id: sql<string>`${auditLog.after}->>'gpsSessionId'` }).from(auditLog)
    .where(and(eventFor(worker, started), sql`${auditLog.after}->>'currentEntryId' = ${entry.id}`,
      sql`${auditLog.after}->>'version' = ${reportVersion(entry)}`)).limit(1);
  return row?.id;
}

// Payroll approvals take the same worker advisory lock. Never reclassify
// time already covered by a legacy check or an approved pay run.
async function checkWindow(tx: Db, entry: TimeEntry, end: Date) {
  const worker = entry.userId;
  const from = getPayrollDateKey(entry.clockInTime), through = getPayrollDateKey(end);
  const period = payrollDateRange(from, through);
  const startTime = entry.clockInTime.toISOString(), endTime = end.toISOString();
  const { rows: [checks] } = await tx.execute<{ paid: boolean; overlap: boolean }>(sql`
    select exists(select 1 from timeclock.pay_runs where user_id = ${worker}
      and approved_at is not null and start_day <= ${through} and end_day >= ${from})
      or exists(select 1 from timeclock.paychecks where user_id = ${worker}
        and period_start <= ${period.end.toISOString()} and period_end >= ${period.start.toISOString()}) as paid,
    exists(select 1 from timeclock.time_entries where user_id = ${worker} and id <> ${entry.id}
      and clock_in_time < ${endTime} and (clock_out_time is null or clock_out_time > ${startTime}))
    or exists(select 1 from timeclock.clock_in_requests where user_id = ${worker} and status in ('pending','processing')
      and (time_entry_id = ${entry.id} or (requested_clock_in_time < ${endTime}
        and (requested_clock_out_time > ${startTime} or (requested_clock_out_time is null and requested_clock_in_time >= ${startTime})))))
    or exists(select 1 from timeclock.clock_out_requests r join timeclock.time_entries t on t.id = r.time_entry_id
      where r.user_id = ${worker} and r.status in ('pending','processing')
        and (r.time_entry_id = ${entry.id} or (r.requested_clock_out_time > ${startTime} and t.clock_in_time < ${endTime}))) as overlap`);
  if (checks.paid) throw conflict("This time is already in payroll. Ask an administrator to review it.");
  if (checks.overlap) throw conflict("Other time or a correction overlaps this drive. Check the timesheet first.");
}

const receiptSchema = z.object({ currentEntryId: id, clockOutTime: instant, entryCount: z.number().int().positive() });

export async function confirmDrive(request: LegacyRequest, worker: User) {
  if (!canReviewDrive(request, worker)) throw forbidden();
  const req = request as unknown as Request;
  const parsed = confirmedDriveSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest("Check the drive, stop times, projects and lunch.");
  const data = parsed.data;
  const { currentEntryId, clockInTime, segments, paidLunch: answer } = data;
  const session = data.gpsSessionId.toLowerCase();
  const intent = digest({ ...data, gpsSessionId: session });

  return db.transaction(async tx => {
    await lockWorker(tx, worker.id);
    const active = await lockActivePunch(tx, worker.id);
    await checkDriver(tx, request, worker);
    // Replaying a dropped response must neither close a later shift nor
    // generate another notification. A different review cannot overwrite it.
    const [prior] = await tx.select({ result: auditLog.after, intent: sql<string>`${auditLog.after}->>'intent'` })
      .from(auditLog).where(and(eventFor(worker, confirmed),
        sql`lower(${auditLog.after}->>'gpsSessionId') = ${session}`)).limit(1);
    if (prior) {
      if (prior.intent !== intent) throw stale();
      return { receipt: receiptSchema.parse(prior.result), replayed: true };
    }
    if (!active || active.id !== currentEntryId || +active.clockInTime !== Date.parse(clockInTime) ||
        (await activeDriveId(tx, worker, active))?.toLowerCase() !== session) throw stale();

    const end = new Date();
    if (+end - +active.clockInTime > 18 * 3_600_000) throw stale();
    const date = getPayrollDateKey(active.clockInTime);
    const times = segments.map(s => new Date(s.start));
    if (segments[0].locationType !== "drive" || +times[0] !== +active.clockInTime ||
        times.some((time, i) => time >= (times[i + 1] ?? end))) {
      throw badRequest("Start with the original Drive and put stops in order before clock-out.");
    }
    // The pay run rejects zero rounded minutes and flags entries over 16 hours.
    // Never silently round a stop up or move an employee's confirmed boundary.
    for (const [i, time] of times.entries()) {
      const duration = +(times[i + 1] ?? end) - +time;
      if (duration < 30_000) {
        throw badRequest("Each activity needs at least 30 seconds. Remove a brief stop or wait if you just started.");
      }
      if (duration > 16 * 3_600_000) {
        throw badRequest("One activity exceeds 16 hours. Check for missing stops or ask an administrator to review the shift.");
      }
    }
    if (answer && answer.date !== date) throw badRequest("Choose lunch for this shift’s work date.");
    if (!answer) {
      const saved = await tx.execute(sql`select 1 from timeclock.paid_lunches
        where worker_id = ${worker.id} and work_date = ${date} for update`);
      if (!saved.rowCount) throw badRequest("Confirm paid lunch or select no lunch.");
    }

    const jobIds = [...new Set(segments.flatMap(s => "projectId" in s ? [s.projectId] : []))];
    if (jobIds.length) {
      await tx.select({ id: projects.id }).from(projects)
        .innerJoin(coreProjects, eq(coreProjects.id, projects.coreProjectId))
        .where(inArray(projects.id, jobIds)).for("share");
    }
    const jobs = new Map((jobIds.length ? await projectDirectory(false, tx) : []).map(p => [p.id, p.address]));
    if (jobIds.some(id => !jobs.has(id))) throw badRequest("Choose an active project for each job stop.");

    // A manual correction may insert a closed entry without locking the
    // worker. Protect the final overlap check from concurrent inserts.
    await tx.execute(sql`lock table timeclock.time_entries, timeclock.clock_in_requests,
      timeclock.clock_out_requests in share row exclusive mode nowait`);
    await checkWindow(tx, active, end);
    await tx.update(timeEntries).set({ clockOutTime: times[1] ?? end }).where(eq(timeEntries.id, currentEntryId));
    const additional = segments.slice(1).map((s, index) => {
      const place = "place" in s ? (s.place === "nextfab" ? "NextFab" : "Home Depot") + " · " : "";
      return {
        userId: worker.id, clockInTime: times[index + 1], clockOutTime: times[index + 2] ?? end,
        locationType: s.locationType, projectId: "projectId" in s ? s.projectId : null,
        address: "projectId" in s ? jobs.get(s.projectId) : null,
        notes: place + (s.automatic ? "iPhone · GPS suggestion confirmed" : "iPhone · Worker selected"),
        breakMinutes: 0, isManual: false,
      };
    });
    const inserted = additional.length ? await tx.insert(timeEntries).values(additional).returning({
      id: timeEntries.id, start: timeEntries.clockInTime,
    }) : [];
    if (answer) await savePaidLunch(tx, req, worker.id, answer);
    const receipt = { currentEntryId, clockOutTime: end.toISOString(), entryCount: segments.length };
    const ids = new Map(inserted.map(row => [+row.start, row.id]));
    await audit(tx, req, {
      module: "timeclock", action: confirmed, entity, entityId: worker.id,
      before: { currentEntryId, clockInTime: active.clockInTime },
      after: { ...receipt, gpsSessionId: data.gpsSessionId, intent,
        segments: segments.map((s, i) => ({ ...s, id: i ? ids.get(+times[i]) : currentEntryId })) },
    });
    return { receipt, replayed: false };
  }).catch(error => {
    if (error?.code === "55P03" || error?.cause?.code === "55P03") {
      throw conflict("Timesheets are being updated. Check your current drive and retry.");
    }
    throw error;
  });
}
