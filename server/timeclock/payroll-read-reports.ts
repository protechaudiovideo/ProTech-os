import { and, asc, eq, gte, inArray, isNull, like, lte, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { appSettings, projects, ptoRequests, timeEntries, users } from "@shared/schema/timeclock";
import { getPayrollDateKey, payrollDateRange } from "@shared/timeclock/payroll-period";
import { computeOvertimeBreakdown } from "@shared/timeclock/weekly-hours";
import { getPayrollWeekRange } from "@shared/timeclock/payroll-period";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  try { return getPayrollDateKey(value) === value; } catch { return false; }
}, "Use a valid America/New_York calendar date (YYYY-MM-DD)");
export const reportFields = {
  start: day.describe("Inclusive America/New_York calendar date"),
  end: day.describe("Inclusive America/New_York calendar date"),
  userId: z.string().min(1).optional(),
  userName: z.string().trim().min(1).optional().describe("Case-insensitive literal partial display name or username; all matches returned"),
};
export const reportSchema = z.object(reportFields);
type Input = z.infer<typeof reportSchema>;
type Entry = typeof timeEntries.$inferSelect;
type Person = { id: string; displayName: string | null; username: string; firstName?: string | null; lastName?: string | null; employmentType: string; hourlyRate: number | null; driveTimeAllowance?: number | null };
export type ReportData = {
  people: Person[]; entries: Entry[];
  jobs: { id: string; name: string; clientName: string | null }[];
  leave: (typeof ptoRequests.$inferSelect)[];
  audit: { timeEntryId: string; action: string; source: string; occurredAt: string; actor?: { id?: string; role?: string } }[];
  totalLeaveRecords: number;
};
const hours = (minutes: number) => Number((minutes / 60).toFixed(2));
const duration = (start: Date, end: Date) => Math.round((end.getTime() - start.getTime()) / 60000);
const iso = (date: Date | null) => date?.toISOString() ?? null;
export function shiftDay(date: string, count: number) {
  const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}
const nameOf = (person: Person) => person.displayName || [person.firstName, person.lastName].filter(Boolean).join(" ") || person.username;
const worker = (person: Person) => ({
  userId: person.id, userName: nameOf(person),
  employmentType: person.employmentType, hourlyRate: person.hourlyRate,
  excludedFromPayroll: person.employmentType !== "employee",
});
function bounds(input: Input) {
  return payrollDateRange(input.start, input.end);
}
function selected(entry: Entry, input: Input) {
  const range = bounds(input);
  return entry.clockInTime <= range.end &&
    (!entry.clockOutTime || entry.clockOutTime >= range.start || entry.clockInTime >= range.start);
}

/** SELECT-only snapshot; no auth bookkeeping, audits, writes, migrations or payroll generation. */
export async function loadReportData(raw: Input): Promise<ReportData> {
  const input = reportSchema.parse(raw);
  const range = bounds(input);
  // ProTech OS: whole Sunday–Saturday weeks around the range (the one overtime rule, D-12).
  const contextStart = getPayrollWeekRange(range.start).start;
  const contextEnd = new Date(getPayrollWeekRange(range.end).end.getTime() - 1);
  return db.transaction(async tx => {
    let people = await tx.select({
      id: users.id, displayName: users.displayName, username: users.username, firstName: users.firstName, lastName: users.lastName,
      employmentType: users.employmentType, hourlyRate: users.hourlyRate, driveTimeAllowance: users.driveTimeAllowance,
    }).from(users).where(input.userId ? eq(users.id, input.userId) : undefined);
    if (input.userName) {
      const name = input.userName.toLocaleLowerCase();
      people = people.filter(p => [nameOf(p), p.username, [p.firstName, p.lastName].filter(Boolean).join(" ")].some(value => value.toLocaleLowerCase().includes(name)));
    }
    const ids = people.map(p => p.id);
    const entries = ids.length ? await tx.select().from(timeEntries).where(and(
      inArray(timeEntries.userId, ids), lte(timeEntries.clockInTime, contextEnd),
      or(gte(timeEntries.clockOutTime, contextStart), gte(timeEntries.clockInTime, contextStart),
        // Keep old open entries visible to issue detection.
        isNull(timeEntries.clockOutTime)),
    )).orderBy(asc(timeEntries.clockInTime), asc(timeEntries.id)) : [];
    const jobs = await tx.select({ id: projects.id, name: projects.name, clientName: projects.clientName }).from(projects);
    const allLeave = await tx.select().from(ptoRequests);
    const leave = allLeave.filter(r => ids.includes(r.userId) && r.date >= input.start && r.date <= input.end);
    const auditRows = await tx.select({ value: appSettings.value }).from(appSettings).where(like(appSettings.key, "time-change-audit:%"));
    const entryIds = new Set(entries.map(e => e.id));
    const audit: ReportData["audit"] = [];
    for (const row of auditRows) {
      try {
        const event = JSON.parse(row.value).event;
        if (event && entryIds.has(event.timeEntryId)) audit.push({
          timeEntryId: event.timeEntryId, action: event.action, source: event.source,
          occurredAt: event.occurredAt, actor: { id: event.actor?.id, role: event.actor?.role },
        });
      } catch { /* Legacy non-JSON settings cannot establish edit provenance. */ }
    }
    return { people, entries, jobs, leave, audit, totalLeaveRecords: allLeave.length };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

function metadata(input: Input) {
  bounds(input);
  return {
    range: { start: input.start, end: input.end, inclusive: true, timeZone: "America/New_York" },
    timestampFormat: "ISO 8601 UTC (Z); day and week grouping uses America/New_York",
    hoursPrecision: 2, minutesUnit: "integer",
  };
}
function detailed(entry: Entry, data: ReportData) {
  const person = data.people.find(p => p.id === entry.userId)!;
  const edits = data.audit.filter(a => a.timeEntryId === entry.id).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  const lastEdit = edits.find(a => a.action === "updated") ?? null;
  const gross = entry.clockOutTime ? duration(entry.clockInTime, entry.clockOutTime) : null;
  const breakMinutes = entry.breakMinutes ?? 0;
  const valid = gross !== null && gross > 0 && breakMinutes >= 0 && breakMinutes <= gross;
  const net = valid ? gross! - breakMinutes : null;
  return {
    entryId: entry.id, ...worker(person), project: data.jobs.find(p => p.id === entry.projectId) ?? null,
    projectId: entry.projectId, locationType: entry.locationType,
    clockIn: iso(entry.clockInTime), clockOut: iso(entry.clockOutTime),
    grossMinutes: gross, netWorkedMinutes: net, grossHours: gross === null ? null : hours(gross),
    netWorkedHours: net === null ? null : hours(net),
    completedBreakMinutes: breakMinutes,
    breaks: [
      ...(breakMinutes ? [{ start: null, end: null, minutes: breakMinutes, paid: null, kind: "aggregate_completed_breaks", payrollTreatment: "deducted_from_worked_time" }] : []),
      ...(entry.breakStartTime ? [{ start: iso(entry.breakStartTime), end: null, minutes: null, paid: null, kind: "active_break", payrollTreatment: "unresolved" }] : []),
    ],
    breakDetailAvailable: false,
    source: lastEdit?.actor?.role === "admin" ? "admin_edit" : entry.isManual ? "manual" : "clock",
    sourceBasis: "isManual plus available time-change audit; not a complete creation/edit history",
    lastEdited: lastEdit ? { at: lastEdit.occurredAt, actorId: lastEdit.actor?.id ?? null, source: lastEdit.source } : null,
    lastEditedInfoAvailable: !!lastEdit, notes: entry.notes,
    validForHours: valid && !entry.breakStartTime,
  };
}
export function timeEntriesDetailed(input: Input, data: ReportData) {
  const entries = data.entries.filter(e => selected(e, input)).map(e => detailed(e, data));
  return { ...metadata(input), entries, count: entries.length,
    limitations: ["Completed breaks store only aggregate minutes. Individual timestamps and paid/unpaid flags are not stored; null means unknown.", "Last edit is the latest available time-change audit, not a guaranteed complete history. Open or invalid entries have no payable total."] };
}
export function leaveAndOffDays(input: Input, data: ReportData) {
  const records = data.leave.map(r => ({
    id: r.id, ...worker(data.people.find(p => p.id === r.userId)!),
    type: r.leaveType, date: r.date, minutes: r.minutes, hours: hours(r.minutes),
    status: ({ pending: "requested", rejected: "denied" } as Record<string, string>)[r.status] ?? r.status,
    storedStatus: r.status, source: r.sourceEventId ? "calendar_or_mcp" : "app_unspecified",
    sourceEventId: r.sourceEventId, notes: r.notes, createdAt: iso(r.createdAt),
  }));
  return { ...metadata(input), workers: data.people.map(worker), records, count: records.length,
    storedLeaveRecordCount: data.totalLeaveRecords,
    message: records.length ? "All stored statuses included." : data.totalLeaveRecords === 0
      ? "No leave data is stored in pto_requests. No PTO, sick or unpaid records can be reported."
      : "No stored leave matches this date range and worker filter; leave exists outside this selection.",
    limitations: ["The app has no separate unpaid/off-day ledger. Absence of time entries is not evidence of a day off. Calendar events are not stored leave until explicitly recorded."] };
}
export function timeEntryIssues(input: Input, data: ReportData, now = new Date()) {
  const entries = data.entries.filter(e => selected(e, input));
  const issues: unknown[] = [];
  const flag = (code: string, es: Entry[], reason: string) => issues.push({
    code, ...worker(data.people.find(p => p.id === es[0].userId)!),
    entryIds: es.map(e => e.id), entries: es.map(e => ({ entryId: e.id, clockIn: iso(e.clockInTime), clockOut: iso(e.clockOutTime), breakStart: iso(e.breakStartTime) })), reason,
  });
  for (const entry of entries) {
    const end = entry.clockOutTime ?? now;
    const gross = duration(entry.clockInTime, end);
    if (!entry.clockOutTime) flag("open_entry", [entry], "No clock-out; excluded from closed hours.");
    if (entry.clockOutTime && gross <= 0) flag("non_positive_duration", [entry], "Clock-out is before or equal to clock-in, or rounds to zero minutes.");
    if (gross > 960) flag("long_entry", [entry], "Elapsed entry duration exceeds 16 hours.");
    if ((entry.breakMinutes ?? 0) < 0 || (entry.breakMinutes ?? 0) > Math.max(0, gross))
      flag("invalid_break_total", [entry], "Aggregate break minutes are negative or exceed entry duration.");
    if (entry.breakStartTime && (entry.breakStartTime < entry.clockInTime || entry.breakStartTime > end))
      flag("break_outside_entry", [entry], "Known break start is outside the entry interval.");
    if (entry.breakStartTime && entry.clockOutTime) flag("unresolved_break", [entry], "Closed entry still has an open break marker.");
  }
  for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
    const a = entries[i], b = entries[j];
    if (a.userId !== b.userId) continue;
    if (+a.clockInTime === +b.clockInTime && iso(a.clockOutTime) === iso(b.clockOutTime))
      flag("duplicate", [a, b], "Same user and identical clock-in/out timestamps; possible duplicate.");
    const ae = a.clockOutTime ?? now, be = b.clockOutTime ?? now;
    if (ae > a.clockInTime && be > b.clockInTime && a.clockInTime < be && b.clockInTime < ae)
      flag("overlap", [a, b], "Same user's entry intervals overlap.");
  }
  return { ...metadata(input), issues, count: issues.length, checkedEntries: entries.length,
    limitations: ["Completed break boundaries cannot be checked because the app stores only their total minutes. Duplicate flags are candidates, not permission to delete."] };
}

/**
 * ProTech OS — Ben's one overtime rule (D-11, D-12): the same figures as paychecks. Worked minutes per closed
 * entry are round(out − in − break) after the drive-time rule (first driveTimeAllowance minutes of the morning
 * and evening commutes unpaid); each entry counts on its America/New_York clock-in day; minutes over 2,400 in a
 * Sunday–Saturday week are overtime, taken in clock-in order with whole surrounding weeks as context.
 * (The Replit app used Monday–Sunday weeks, split entries at midnight and counted all drive time.)
 */
export function payrollHoursSummary(input: Input, data: ReportData) {
  const range = bounds(input);
  const contextStart = getPayrollWeekRange(range.start).weekKey;
  const contextEnd = shiftDay(getPayrollWeekRange(range.end).weekKey, 6);
  const excludedEntryIds: string[] = [];
  const workers = data.people.map(person => {
    const mine = data.entries.filter(e => e.userId === person.id);
    for (const entry of mine) if (!entry.clockOutTime && selected(entry, input)) excludedEntryIds.push(entry.id);
    const inContext = mine.filter(e => {
      const day = getPayrollDateKey(e.clockInTime);
      return !!e.clockOutTime && day >= contextStart && day <= contextEnd;
    });
    const breakdown = computeOvertimeBreakdown(inContext, () => person.driveTimeAllowance ?? 45);
    const daily = new Map<string, { worked: number; regular: number; overtime: number; excluded: number }>();
    for (const b of Array.from(breakdown.values())) {
      const row = daily.get(b.day) ?? { worked: 0, regular: 0, overtime: 0, excluded: 0 };
      row.worked += b.workedMinutes; row.regular += b.regularMinutes; row.overtime += b.overtimeMinutes; row.excluded += b.excludedDriveMinutes;
      daily.set(b.day, row);
    }
    const weeks = new Map<string, number>();
    const days: { date: string; weekStart: string; workedMinutes: number; regularMinutes: number; overtimeMinutes: number; excludedDriveMinutes: number; workedHours: number; regularHours: number; overtimeHours: number }[] = [];
    for (let date = contextStart; date <= contextEnd; date = shiftDay(date, 1)) {
      const weekStart = getPayrollWeekRange(payrollDateRange(date, date).start).weekKey;
      const row = daily.get(date) ?? { worked: 0, regular: 0, overtime: 0, excluded: 0 };
      weeks.set(weekStart, (weeks.get(weekStart) ?? 0) + row.worked);
      if (date >= input.start && date <= input.end) days.push({
        date, weekStart, workedMinutes: row.worked, regularMinutes: row.regular, overtimeMinutes: row.overtime,
        excludedDriveMinutes: row.excluded,
        workedHours: hours(row.worked), regularHours: hours(row.regular), overtimeHours: hours(row.overtime),
      });
    }
    const totals = (rows: typeof days) => {
      const regularMinutes = rows.reduce((sum, r) => sum + r.regularMinutes, 0);
      const overtimeMinutes = rows.reduce((sum, r) => sum + r.overtimeMinutes, 0);
      const excludedDriveMinutes = rows.reduce((sum, r) => sum + r.excludedDriveMinutes, 0);
      return { workedMinutes: regularMinutes + overtimeMinutes, regularMinutes, overtimeMinutes, excludedDriveMinutes,
        workedHours: hours(regularMinutes + overtimeMinutes), regularHours: hours(regularMinutes), overtimeHours: hours(overtimeMinutes) };
    };
    return { ...worker(person), driveTimeAllowance: person.driveTimeAllowance ?? 45, days, weeks: Array.from(weeks).map(([weekStart, contextWorkedMinutes]) => ({
      weekStart, weekEnd: shiftDay(weekStart, 6), contextWorkedMinutes,
      ...totals(days.filter(d => d.weekStart === weekStart)),
    })), totals: totals(days) };
  });
  const payrollWorkers = workers.filter(w => !w.excludedFromPayroll);
  const regularMinutes = payrollWorkers.reduce((sum, w) => sum + w.totals.regularMinutes, 0);
  const overtimeMinutes = payrollWorkers.reduce((sum, w) => sum + w.totals.overtimeMinutes, 0);
  return { ...metadata(input), workweek: "Sunday–Saturday (QuickBooks payroll week; ProTech OS one overtime rule)", overtimeThresholdHours: 40,
    employeePeriodTotals: { regularMinutes, overtimeMinutes, workedMinutes: regularMinutes + overtimeMinutes,
      regularHours: hours(regularMinutes), overtimeHours: hours(overtimeMinutes), workedHours: hours(regularMinutes + overtimeMinutes) },
    calculationContext: { start: contextStart, end: contextEnd }, workers, excludedEntryIds,
    warnings: [
      "Read-only worked-hours analysis, not a paycheck or payment authorization. Run get_time_entry_issues before payroll; overlapping/duplicate entries are NOT silently removed.",
      "Same rule as paychecks and get_paycheck_overtime: drive-time exclusions (driveTimeAllowance per commute) are applied, each entry counts on its clock-in day, and minutes over 40 hours in a Sunday–Saturday week are overtime. Full surrounding weeks establish overtime; day/week/period totals include only requested dates.",
      "Open entries are excluded. Completed breaks are deducted; entries with a clock-out before the clock-in count as zero.",
      "Saved paychecks may differ where an admin set overtime by hand; saved amounts are not changed by this report.",
      "Leave is separate from worked/overtime hours. Subcontractor totals are informational only and excluded from payroll.",
    ] };
}

export const payrollReadTools = {
  get_time_entries_detailed: timeEntriesDetailed,
  get_payroll_hours_summary: payrollHoursSummary,
  get_leave_and_off_days: leaveAndOffDays,
  get_time_entry_issues: timeEntryIssues,
};
