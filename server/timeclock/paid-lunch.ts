import { and, asc, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import { lockActivePunch } from "./punches";
import type { Request } from "express";
import type { Express, Request as LegacyRequest, RequestHandler } from "express4";
import { z } from "zod";
import { timeEntries, users, type User } from "@shared/schema/timeclock";
import { lunchDates, paidLunch, type LunchAnswer, type LunchRecord } from "@shared/timeclock/paid-lunch";
import { easternDateTime, easternParts, getPayrollDateKey, payrollDateRange } from "@shared/timeclock/payroll-period";
import { canWorkerLogin } from "@shared/timeclock/worker-policy";
import { audit } from "../core/audit";
import type { Db } from "../db";
import { badRequest, conflict, forbidden } from "../lib/http";
import { registerTool } from "../platform/mcp";
import { recordMcpAudit } from "./admin-services";
import { db } from "./db";
import { closingNotes } from "./storage";
import { workTypeChange } from "@shared/timeclock/work-type";
import { existingWorkerForPrincipal } from "./protech-auth";
import { accountLink, rosterActive } from "./worker-roster";
import { lunchCovered, lunchNeedsReview, lunchSpans, type LunchSpan } from "./lunch-coverage";

const columns = sql`worker_id as "workerId", work_date::text as date,
  to_char(start_time, 'HH24:MI') as start, minutes, version`;

async function list({ from, through }: z.infer<typeof lunchDates>, workerId?: string) {
  if (!lunchDates.safeParse({ from, through }).success) throw badRequest("Choose up to 31 consecutive days.");
  const { rows } = await db.execute<LunchRecord & { spans: LunchSpan[] | null }>(sql`
    select ${columns}, ${lunchSpans} as spans from timeclock.paid_lunches l
    join ${users} on ${users.id} = worker_id
    left join core.users as linked_account on ${accountLink}
    where ${rosterActive} and work_date between ${from} and ${through}
    ${workerId ? sql`and worker_id = ${workerId}` : sql``}
    order by work_date, worker_id`);
  return rows.map(({ spans, ...row }) => lunchNeedsReview(row.date, row.start, row.minutes, spans)
    ? { ...row, lunchNeedsReview: true } : row);
}

// Match the payroll day of the punch. A lunch can span several contiguous
// activities. A gap, an overlap or a known ongoing unpaid break needs review.
// Completed unpaid breaks have only a duration, never invent their timestamps.
async function checkTime(tx: Db, workerId: string, answer: LunchAnswer, unpaidSince?: Date | null) {
  const day = payrollDateRange(answer.date, answer.date);
  const entries = await tx.select({
    from: timeEntries.clockInTime, through: timeEntries.clockOutTime, unpaid: timeEntries.breakMinutes,
    onBreak: timeEntries.breakStartTime,
  }).from(timeEntries).where(and(eq(timeEntries.userId, workerId),
    gte(timeEntries.clockInTime, day.start), lte(timeEntries.clockInTime, day.end),
    isNotNull(timeEntries.clockOutTime))).orderBy(asc(timeEntries.clockInTime)).for("update");
  if (!entries.length) throw badRequest("Choose a day with recorded work.");
  if (!answer.start) return;
  const first = easternDateTime(answer.date, answer.start);
  const { hour, minute } = easternParts(first);
  const start = first.getTime(), end = start + answer.minutes * 60_000;
  const invalid = badRequest("Choose a lunch within your recorded work time, outside unpaid breaks.");
  if (hour * 60 + minute !== Number(answer.start.slice(0, 2)) * 60 + Number(answer.start.slice(3))
    || end > Date.now() || (unpaidSince && end > unpaidSince.getTime())) throw invalid;
  if (!lunchCovered(start, end, entries.map(entry => ({
    from: +entry.from, through: +entry.through!, unpaid: entry.unpaid, onBreak: !!entry.onBreak,
  })))) throw invalid;
}

export async function savePaidLunch(tx: Db, req: Request, workerId: string, answer: LunchAnswer, unpaidSince?: Date | null) {
  const { date, start, minutes, expectedVersion } = answer;
  await checkTime(tx, workerId, answer, unpaidSince);
  const [before] = (await tx.execute<LunchRecord>(sql`select ${columns} from timeclock.paid_lunches
    where worker_id = ${workerId} and work_date = ${date} for update`)).rows;
  if (before && before.start === start && before.minutes === minutes) return before;
  const stale = conflict("Lunch changed on another device. Reopen the day and check the saved time.");
  if ((before?.version ?? 0) !== expectedVersion) throw stale;
  const [after] = (await tx.execute<LunchRecord>(sql`
    insert into timeclock.paid_lunches (worker_id, work_date, start_time, minutes)
    values (${workerId}, ${date}, ${start}, ${minutes})
    on conflict (work_date, worker_id) do update set
      start_time = excluded.start_time, minutes = excluded.minutes, updated_at = now(),
      version = paid_lunches.version + 1 where paid_lunches.version = ${expectedVersion}
    returning ${columns}`)).rows;
  if (!after) throw stale;
  await audit(tx, req, { module: "timeclock", entity: "paid_lunch", entityId: workerId + "/" + date,
    action: before ? "paid_lunch.corrected" : "paid_lunch.recorded", before, after });
  return after;
}

// Older clients also send location fields. As before, ignore them and keep the observed address.
const clockOut = z.object({
  workTypeChange: workTypeChange.optional(),
  notes: z.string().nullish(), currentEntryId: z.string().min(1).optional(), paidLunch: paidLunch.optional(),
});

export async function finishShift(request: LegacyRequest, worker: User) {
  const req = request as unknown as Request;
  const parsed = clockOut.safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest("Check your lunch start and duration.");
  const { notes, currentEntryId, paidLunch: answer, workTypeChange: change } = parsed.data;
  if (change && !currentEntryId) throw badRequest("Select the current activity.");
  if ((answer || change) && (req.principal?.via !== "session" || worker.coreUserId !== req.principal.userId)) throw forbidden();
  return db.transaction(async tx => {
    const active = await lockActivePunch(tx, worker.id);
    if (!active) throw badRequest("Not currently clocked in");
    if (currentEntryId && active.id !== currentEntryId) throw conflict("Activity changed. Check your current shift.");
    if (answer && (!currentEntryId || answer.date !== getPayrollDateKey(active.clockInTime))) {
      throw badRequest("Choose lunch for this shift’s work date.");
    }
    const clockOutTime = new Date();
    const unpaid = active.breakStartTime
      ? Math.max(0, Math.floor((clockOutTime.getTime() - active.breakStartTime.getTime()) / 60000)) : 0;
    const [entry] = await tx.update(timeEntries).set({
      clockOutTime, notes: closingNotes(active, notes, change), breakMinutes: (active.breakMinutes ?? 0) + unpaid, breakStartTime: null,
    }).where(eq(timeEntries.id, active.id)).returning();
    if (answer) await savePaidLunch(tx, req, worker.id, answer, active.breakStartTime);
    return entry!;
  });
}

export function registerPaidLunch(app: Express, getCurrentUser: (req: LegacyRequest) => Promise<User | null>) {
  const session = (action: (req: Request, worker: User) => Promise<unknown>): RequestHandler =>
    async (req, res, next) => {
      try {
        const request = req as unknown as Request;
        const p = request.principal;
        if (p?.via !== "session") throw forbidden();
        const worker = await getCurrentUser(req);
        if (!worker || worker.coreUserId !== p.userId) throw forbidden();
        res.set("Cache-Control", "private, no-store").json(await action(request, worker));
      } catch (error) { next(error); }
    };

  // @mcp timeclock_list_paid_lunches
  app.get("/api/paid-lunch", session(async (req, worker) => {
    const { team, ...dates } = req.query;
    if (team !== undefined && (team !== "1" || req.principal!.access.timeclock !== "manage")) throw forbidden();
    const parsed = lunchDates.safeParse(dates);
    if (!parsed.success) throw badRequest("Choose up to 31 consecutive days.");
    return list(parsed.data, team ? undefined : worker.id);
  }));

  // @mcp skip Correcting a paid lunch requires the signed-in employee's own confirmation.
  app.put("/api/paid-lunch", session(async (req, worker) => {
    const parsed = paidLunch.safeParse(req.body);
    if (!parsed.success) throw badRequest("Check your lunch start and duration.");
    return db.transaction(tx => savePaidLunch(tx, req, worker.id, parsed.data));
  }));
}

registerTool({
  name: "timeclock_list_paid_lunches", module: "timeclock", access: "read", strictInput: true,
  description: "Timeclock manage only. Read official employee lunch answers over up to 31 inclusive Eastern work dates (YYYY-MM-DD). Optional workerId. Start is Eastern HH:MM. Zero minutes means no lunch, a missing row means unanswered. lunchNeedsReview means a saved lunch no longer fits the punches. Check the day with the employee. These minutes are already paid. Never add or deduct them or put them in breakMinutes. Excludes iPhone pilot days.",
  input: { ...lunchDates.shape, workerId: z.string().trim().min(1).max(128).optional() },
  permitted: p => p.access.timeclock === "manage" && p.via !== "device",
  async handler(args, { principal: p }) {
    const serviceAccountId = p.via === "token" ? "token:" + (p.tokenId ?? p.userId) : "user:" + p.userId;
    const event = { serviceAccountId, toolName: "list_paid_lunches", action: "list_paid_lunches", input: args };
    let records;
    try {
      const worker = await existingWorkerForPrincipal(p);
      if (p.access.timeclock !== "manage" || (worker && !canWorkerLogin(worker))) throw forbidden();
      records = await list(args, args.workerId);
    } catch (error) {
      await recordMcpAudit({ ...event, outcome: "error" });
      throw error;
    }
    await recordMcpAudit({ ...event, outcome: "success" });
    return records;
  },
});
