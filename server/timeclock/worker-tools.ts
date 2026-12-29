import { desc } from "drizzle-orm";
import { z, type ZodRawShape } from "zod";
import { mcpAuditEvents, type TimeEntry, type User } from "@shared/schema/timeclock";
import { canWorkerLogin } from "@shared/timeclock/worker-policy";
import { easternDateTime } from "@shared/timeclock/payroll-period";
import { registerTool } from "../platform/mcp";
import { conflict, forbidden } from "../lib/http";
import { hasScope } from "../access/middleware";
import { canAdjustTimes } from "@shared/timeclock/permissions";
import { directoryReview } from "./project-directory";
import { previewFields, reportWorkerIds, ReportError, suggest } from "./report-tools";
import { recordMcpAudit, redactForMcp } from "./admin-services";
import { existingWorkerForPrincipal, effectiveRole } from "./protech-auth";
import { getCompanySettings } from "./company-settings";
import { calendarStatus } from "./google-calendar";
import { getPto } from "./pto";
import { recentDecisions } from "./worker-reads";
import { storage } from "./storage";
import { db } from "./db";

function workerRead<S extends ZodRawShape>(name: string, description: string, input: S,
  read: (args: z.infer<z.ZodObject<S>>, worker: User) => Promise<unknown>, policy: "worker" | "report" | "admin" | "adminPreview" = "worker") {
  const adminOnly = policy === "admin" || policy === "adminPreview";
  registerTool({
    name: "timeclock_" + name, module: "timeclock", access: "read", input, strictInput: true,
    description: description + " Requires an active employee linked to the caller." + (adminOnly ? " Requires Timeclock manage." : ""),
    // The existing preview POST also requires an edit-capable token, even for a dry run.
    permitted: p => (!adminOnly || p.access.timeclock === "manage") &&
      (policy !== "adminPreview" || hasScope(p, "timeclock", "edit")),
    async handler(args, { principal: p }) {
      const serviceAccountId = p.via === "token" ? "token:" + (p.tokenId ?? p.tokenName ?? p.userId) : "user:" + p.userId;
      // Record access, never a copy of attendance, leave, or the audit trail itself.
      const event = { serviceAccountId, toolName: name, action: name, input: args };
      let value: unknown;
      try {
        const worker = await existingWorkerForPrincipal(p);
        if (!worker || worker.coreUserId !== p.userId || !canWorkerLogin(worker)) throw forbidden("An active linked employee is required.");
        const role = effectiveRole(worker.role, p.access.timeclock);
        if (adminOnly && role !== "admin") throw forbidden();
        if (policy === "report" && !canAdjustTimes(role)) throw forbidden("Report access required.");
        value = redactForMcp(await read(args, worker));
      } catch (error) {
        await recordMcpAudit({ ...event, outcome: "error" });
        throw error;
      }
      await recordMcpAudit({ ...event, outcome: "success" });
      return value;
    },
  });
}

function entry({ id, projectId, locationType, clockInTime, clockOutTime, breakMinutes, breakStartTime, isManual }: TimeEntry) {
  return { id, projectId, locationType, clockInTime, clockOutTime, breakMinutes, breakStartTime, isManual };
}

const page = { offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(100).default(50) };

workerRead("my_shift", "Read your active shift and current break, or null when off the clock. A reviewed iPhone shift remains Drive until the employee confirms the stops. No phone session identifier, live GPS or attendance changes.", {}, async (_, worker) => {
  const row = await storage.getActiveShiftForUser(worker.id);
  return { activeShift: row?.userId === worker.id ? entry(row) : null };
});

workerRead("my_time_entries", "Read your shifts starting in seven Eastern calendar days from weekStart (YYYY-MM-DD). Times are ISO instants. Confirmed iPhone stops are already individual official entries. Do not add a second copy of their time.", {
  weekStart: z.iso.date().min(10).refine(date => date >= "2000-01-01" && date <= "2100-12-31"), ...page,
}, async ({ weekStart, offset, limit }, worker) => {
  const rows = (await storage.getTimeEntriesForUser(worker.id, easternDateTime(weekStart, "00:00")))
    .filter(row => row.userId === worker.id)
    .sort((a, b) => b.clockInTime.getTime() - a.clockInTime.getTime() || a.id.localeCompare(b.id));
  return { weekStart, total: rows.length, offset, data: rows.slice(offset, offset + limit).map(entry) };
});

workerRead("my_requests", "Read your pending clock corrections or up to 20 decisions per kind reviewed in the last 30 days. Omits notes and reviewer identities.", {
  status: z.enum(["pending", "decided"]), ...page,
}, async ({ status, offset, limit }, worker) => {
  const rows = status === "decided" ? await recentDecisions(worker.id) : {
    clockIn: (await storage.getClockInRequestsForUser(worker.id)).filter(r => r.status === "pending"),
    clockOut: (await storage.getClockOutRequestsForUser(worker.id)).filter(r => r.status === "pending"),
  };
  const requests = [...rows.clockIn, ...rows.clockOut].filter(r => r.userId === worker.id)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id));
  const data = requests.slice(offset, offset + limit).map(r => ({
    id: r.id, timeEntryId: r.timeEntryId, status: r.status, createdAt: r.createdAt, reviewedAt: r.reviewedAt,
    ...("requestedClockInTime" in r ? { kind: "clock_in", requestedClockInTime: r.requestedClockInTime } : { kind: "clock_out" }),
    requestedClockOutTime: r.requestedClockOutTime,
  }));
  return { total: requests.length, offset, data };
});

workerRead("my_leave", "Read your annual PTO and sick balances in minutes and dated request statuses, including pending leave.", {
  year: z.number().int().min(2000).max(2100), ...page,
}, async ({ year, offset, limit }, worker) => {
  // Even managers must take the single-worker branch of the shared leave query.
  const rows = await getPto({ id: worker.id, role: "technician" }, year);
  const balance = (values: typeof rows.balances) => values.map(({ allowedMinutes, approvedMinutes, pendingMinutes, remainingMinutes }) =>
    ({ allowedMinutes, approvedMinutes, pendingMinutes, remainingMinutes }))[0] ?? null;
  const data = rows.requests.slice(offset, offset + limit).map(({ id, date, minutes, leaveType, status, reviewedAt }) =>
    ({ id, date, minutes, leaveType, status, reviewedAt }));
  return { year, pto: balance(rows.balances), sick: balance(rows.sickBalances), offset, total: rows.requests.length, data };
});

workerRead("clock_settings", "Read company notification switches, project requirement and drive allowance in minutes. notifyReminders gates worker opt-in weekday prompts. Clock-in uses first scheduled arrival only (clockInReminderTime is legacy). clockOutReminderTime is the earliest Eastern alert after 10 hours worked if still clocked in.", {}, async () => {
  const c = await getCompanySettings();
  return {
    clockInRule: "first_scheduled_arrival", clockOutMinimumWorkedHours: 10,
    clockInReminderTime: c.clockInReminderTime, clockOutReminderTime: c.clockOutReminderTime,
    requireProject: c.requireProjectForJobs, driveTimeAllowance: c.driveTimeAllowance,
    notifyClockEvents: c.notifyClockEvents, notifyReminders: c.notifyReminders, notifyApprovals: c.notifyApprovals,
    notifyCalendarDigest: c.notifyCalendarDigest, notifyDriveAlerts: c.notifyDriveAlerts,
  };
});

workerRead("calendar_status", "Check saved Calendar connection status without fetching events, account details or contacting Google.", {}, async () => {
  const { connected, available } = await calendarStatus();
  return { connected, available };
});

workerRead("list_mcp_audits", "Read the most recent Timeclock MCP tool names, outcomes and timestamps. Excludes actors, targets, arguments, results and provider evidence.", {
  limit: z.number().int().min(1).max(100).default(25),
}, async ({ limit }) => {
  const a = mcpAuditEvents;
  return db.select({ toolName: a.toolName, outcome: a.outcome, createdAt: a.createdAt })
    .from(a).orderBy(desc(a.createdAt), desc(a.id)).limit(limit);
}, "admin");

workerRead("my_report_workers", "Read only your saved active report worker IDs. Null means no saved preference. Requires Timeclock admin or project manager report access.", {}, async (_, worker) => {
  const saved = z.array(z.string().min(1).max(128)).max(200).nullable().parse(await reportWorkerIds(worker));
  if (!saved) return { ids: null };
  const active = new Set((await storage.getAllUsers()).map(person => person.id));
  return { ids: [...new Set(saved)].filter(id => active.has(id)) };
}, "report");

workerRead("preview_invoice_hours", "Preview project and Eastern start suggestions for an active subcontractor userId. Provide rows with date, minutes and optional project. Existing time on that date sets conflict. No hours recorded. Requires timeclock:write.", previewFields, async input => {
  try {
    const proposed = await suggest(input);
    return {
      preview: true,
      rows: proposed.map(({ projectId, start, conflict }, index) => ({
        date: input.rows[index]!.date, minutes: input.rows[index]!.minutes, projectId, start, conflict,
      })),
    };
  } catch (error) {
    if (error instanceof ReportError) throw conflict(error.message);
    throw error;
  }
}, "adminPreview");

workerRead("directory_review", "Check active Timeclock project picker issues by project ID. Also counts accepted jobs missing an active entry, grouped by reason. No directory sync.", {
  ...page, issuesOnly: z.boolean().default(true), projectId: z.string().trim().min(1).max(128).optional(),
}, async ({ offset, limit, issuesOnly, projectId }) => {
  const review = await directoryReview();
  const projects = review.projects.filter(row => projectId ? row.projectId === projectId : !issuesOnly || !row.selectable);
  return {
    projects: projects.slice(offset, offset + limit), offset, total: projects.length,
    jobsWithoutActiveProject: review.jobsWithoutActiveProject,
  };
}, "admin");
