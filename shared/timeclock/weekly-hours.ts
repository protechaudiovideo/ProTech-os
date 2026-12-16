import {
  computeDriveExclusions,
  computeDriveExclusionsForUser,
  type DriveTimeEntry,
} from "./drive-time";
import { JOB_LOCATION_TYPES } from "./constants";
import { getPayrollDateKey, payrollDateRange, getPayrollWeekRange } from "./payroll-period";

export interface WeeklyHoursEntry extends DriveTimeEntry {
  breakStartTime?: Date | string | null;
}

const NEW_YORK_TIME_ZONE = "America/New_York";
const JOB_SET = new Set<string>(JOB_LOCATION_TYPES);
const WEEKDAY_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

function zonedParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: NEW_YORK_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value || "";

  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: get("weekday"),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    second: Number(get("second")),
  };
}

function zonedMidnightToUtc(year: number, month: number, day: number): Date {
  const targetUtc = Date.UTC(year, month - 1, day);
  let result = new Date(targetUtc);

  // Iterate to account for the UTC offset (including DST) at the target date.
  for (let i = 0; i < 2; i++) {
    const actual = zonedParts(result);
    const representedLocalTime = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );
    result = new Date(result.getTime() + (targetUtc - representedLocalTime));
  }

  return result;
}

export function getNewYorkWeekRange(now: Date = new Date()): {
  start: Date;
  end: Date;
  weekKey: string;
} {
  const current = zonedParts(now);
  const daysSinceMonday = WEEKDAY_INDEX[current.weekday];
  const mondayCalendar = new Date(
    Date.UTC(current.year, current.month - 1, current.day - daysSinceMonday),
  );
  const endCalendar = new Date(mondayCalendar);
  endCalendar.setUTCDate(endCalendar.getUTCDate() + 7);

  const startYear = mondayCalendar.getUTCFullYear();
  const startMonth = mondayCalendar.getUTCMonth() + 1;
  const startDay = mondayCalendar.getUTCDate();

  return {
    start: zonedMidnightToUtc(startYear, startMonth, startDay),
    end: zonedMidnightToUtc(
      endCalendar.getUTCFullYear(),
      endCalendar.getUTCMonth() + 1,
      endCalendar.getUTCDate(),
    ),
    weekKey: [
      startYear,
      String(startMonth).padStart(2, "0"),
      String(startDay).padStart(2, "0"),
    ].join("-"),
  };
}

export function computeCurrentWeeklyBillableMinutes(
  entries: ReadonlyArray<WeeklyHoursEntry>,
  allowance: number,
  now: Date = new Date(),
): number {
  const normalized = entries
    .filter((entry) => {
      if (entry.clockOutTime || entry.locationType !== "drive") return true;

      const activeStart = new Date(entry.clockInTime);
      const activeDay = zonedParts(activeStart);
      let hasPriorWarehouse = false;
      let hasPriorJob = false;

      for (const prior of entries) {
        const priorStart = new Date(prior.clockInTime);
        const priorDay = zonedParts(priorStart);
        if (
          priorStart >= activeStart ||
          prior.userId !== entry.userId ||
          priorDay.year !== activeDay.year ||
          priorDay.month !== activeDay.month ||
          priorDay.day !== activeDay.day
        ) {
          continue;
        }
        if (prior.locationType === "warehouse") hasPriorWarehouse = true;
        if (JOB_SET.has(prior.locationType)) hasPriorJob = true;
      }

      // A drive after the first warehouse but before any project is already
      // definitively billable. Other active drives remain unresolved until
      // their destination or end-of-day status is known.
      return hasPriorWarehouse && !hasPriorJob;
    })
    .map((entry) => {
      const activeBreakMinutes = !entry.clockOutTime && entry.breakStartTime
        ? Math.max(
            0,
            (now.getTime() - new Date(entry.breakStartTime).getTime()) / 60_000,
          )
        : 0;
      return {
        ...entry,
        clockOutTime: entry.clockOutTime || now,
        breakMinutes: (entry.breakMinutes || 0) + activeBreakMinutes,
      };
    });
  const exclusions = computeDriveExclusionsForUser(normalized, allowance);

  return normalized.reduce((sum, entry) => {
    const start = new Date(entry.clockInTime).getTime();
    const end = new Date(entry.clockOutTime!).getTime();
    const duration = Math.round(
      Math.max(0, (end - start) / 60_000 - (entry.breakMinutes || 0)),
    );
    return sum + Math.max(0, duration - (exclusions.get(entry.id) || 0));
  }, 0);
}

export interface EntryOvertime {
  entryId: string;
  userId: string;
  /** America/New_York clock-in date (overnight entries belong to their start day). */
  day: string;
  /** Sunday that starts the entry's Sunday–Saturday week. */
  weekStart: string;
  workedMinutes: number;
  excludedDriveMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
}

/**
 * ProTech OS — the one overtime rule (Ben, D-11/D-12): the paycheck rule (computePaycheckWorkMinutes) for any
 * set of workers. Per closed entry: round(max(0, out − in − break)) minus its drive-time exclusion (first
 * `allowance` minutes of the morning and evening commutes, TCK-100). Entries are taken in clock-in order (id
 * breaks ties); the first 2,400 worked minutes of each Sunday–Saturday America/New_York week are regular, the
 * rest overtime. Paid leave never counts. Callers that report a period must pass whole Sunday–Saturday weeks
 * of entries (the QuickBooks periods are whole weeks) so earlier days of a week use up its 40 hours.
 */
export function computeOvertimeBreakdown(
  entries: ReadonlyArray<WeeklyHoursEntry>,
  allowanceByUser: (userId: string) => number,
): Map<string, EntryOvertime> {
  const closed = entries.filter(e => !!e.clockOutTime).slice()
    .sort((a, b) => new Date(a.clockInTime).getTime() - new Date(b.clockInTime).getTime() || a.id.localeCompare(b.id));
  const exclusions = computeDriveExclusions(closed, allowanceByUser);
  const weekTotals = new Map<string, number>();
  const result = new Map<string, EntryOvertime>();
  for (const entry of closed) {
    const day = getPayrollDateKey(entry.clockInTime);
    const weekStart = getPayrollWeekRange(new Date(entry.clockInTime)).weekKey;
    const excluded = exclusions.get(entry.id) || 0;
    const duration = Math.round(Math.max(0,
      (new Date(entry.clockOutTime!).getTime() - new Date(entry.clockInTime).getTime()) / 60000 - (entry.breakMinutes || 0)));
    const worked = Math.max(0, duration - excluded);
    const key = `${entry.userId}::${weekStart}`;
    const before = weekTotals.get(key) ?? 0;
    const regular = Math.min(worked, Math.max(0, 2400 - before));
    weekTotals.set(key, before + worked);
    result.set(entry.id, {
      entryId: entry.id, userId: entry.userId, day, weekStart, workedMinutes: worked,
      excludedDriveMinutes: excluded, regularMinutes: regular, overtimeMinutes: worked - regular,
    });
  }
  return result;
}

/** Sunday–Saturday America/New_York week (D-12) used for the overtime rule, the timesheet and the 32-hour watch. */
export function getOvertimeWeekRange(now: Date = new Date()) {
  return getPayrollWeekRange(now);
}

/** Payroll never bills open entries; retain exactly the weekly per-entry rounding/commute rules. */
export function computeClosedBillableMinutes(
  entries: ReadonlyArray<WeeklyHoursEntry>,
  allowance: number,
): number {
  return computeCurrentWeeklyBillableMinutes(entries.filter(entry => !!entry.clockOutTime), allowance);
}

export function paycheckContextRange(start: Date, end: Date) {
  return { start: getPayrollWeekRange(start).start, end: new Date(getPayrollWeekRange(end).end.getTime() - 1) };
}

const shiftPayrollDay = (key: string, days: number) => {
  const date = new Date(`${key}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/**
 * Callers MUST load entire boundary weeks. Allocate billable minutes chronologically:
 * first 2,400 per Sun–Sat week regular, remainder OT. Retain existing clock-in-day
 * attribution for overnight entries. Only in-period entries contribute to totals.
 */
export function computePaycheckWorkMinutes(
  entries: ReadonlyArray<WeeklyHoursEntry>, allowance: number, periodStart: string, periodEnd: string,
) {
  const range = payrollDateRange(periodStart, periodEnd);
  const context = paycheckContextRange(range.start, range.end);
  const closed = entries.filter(e => !!e.clockOutTime &&
    new Date(e.clockInTime) >= context.start && new Date(e.clockInTime) <= context.end)
    .slice().sort((a, b) => new Date(a.clockInTime).getTime() - new Date(b.clockInTime).getTime() || a.id.localeCompare(b.id));
  const exclusions = computeDriveExclusionsForUser(closed, allowance);
  const weeks = [];
  for (let key = getPayrollWeekRange(range.start).weekKey; key <= periodEnd; key = shiftPayrollDay(key, 7)) {
    const weekEnd = shiftPayrollDay(key, 6);
    let contextWorkedMinutes = 0, regularMinutes = 0, overtimeMinutes = 0, excludedDriveMinutes = 0;
    for (const entry of closed) {
      const day = getPayrollDateKey(entry.clockInTime);
      if (day < key || day > weekEnd) continue;
      const excluded = exclusions.get(entry.id) || 0;
      const duration = Math.round(Math.max(0,
        (new Date(entry.clockOutTime!).getTime() - new Date(entry.clockInTime).getTime()) / 60000 - (entry.breakMinutes || 0)));
      const worked = Math.max(0, duration - excluded);
      const regular = Math.min(worked, Math.max(0, 2400 - contextWorkedMinutes));
      contextWorkedMinutes += worked;
      if (day >= periodStart && day <= periodEnd) {
        regularMinutes += regular;
        overtimeMinutes += worked - regular;
        excludedDriveMinutes += excluded;
      }
    }
    weeks.push({ weekStart: key, weekEnd,
      includedStart: key < periodStart ? periodStart : key, includedEnd: weekEnd > periodEnd ? periodEnd : weekEnd,
      contextWorkedMinutes, regularMinutes, overtimeMinutes, excludedDriveMinutes });
  }
  return {
    regularMinutes: weeks.reduce((sum, w) => sum + w.regularMinutes, 0),
    overtimeMinutes: weeks.reduce((sum, w) => sum + w.overtimeMinutes, 0),
    excludedDriveMinutes: weeks.reduce((sum, w) => sum + w.excludedDriveMinutes, 0), weeks,
  };
}