const TIME_ZONE = "America/New_York";
const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function getPayrollDateKey(value: Date | string): string {
  // Date-only inputs already describe a payroll calendar date, not a UTC instant.
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    calendarDate(value);
    return value;
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid payroll date");
  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function calendarDate(key: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new Error("Payroll dates must be YYYY-MM-DD");
  const date = new Date(`${key}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== key ||
      date.getUTCFullYear() < 2000 || date.getUTCFullYear() > 2100) {
    throw new Error("Invalid payroll date (supported years: 2000–2100)");
  }
  return date;
}

function shift(key: string, days: number): string {
  const date = calendarDate(key);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function midnight(key: string): Date {
  const target = calendarDate(key).getTime();
  let instant = target;
  for (let i = 0; i < 3; i++) {
    const parts = formatter.formatToParts(new Date(instant));
    const get = (type: string) => Number(parts.find(p => p.type === type)!.value);
    const local = Date.UTC(get("year"), get("month") - 1, get("day"),
      get("hour"), get("minute"), get("second"));
    instant += target - local;
  }
  return new Date(instant);
}

/** Inclusive ET calendar dates. Bound manual requests to at most one year. */
export function payrollDateRange(startDate: string, endDate: string): { start: Date; end: Date } {
  const startCalendar = calendarDate(startDate);
  const endCalendar = calendarDate(endDate);
  const days = (endCalendar.getTime() - startCalendar.getTime()) / 86_400_000;
  if (days < 0 || days > 365) throw new Error("Payroll range must be ordered and no longer than 366 days");
  return { start: midnight(startDate), end: new Date(midnight(shift(endDate, 1)).getTime() - 1) };
}

/** QuickBooks biweekly schedule, anchored Sunday October 25 through Saturday November 7. */
export function getAnchoredPayrollPeriod(value: Date = new Date()): { start: Date; end: Date } {
  const key = getPayrollDateKey(value);
  const anchor = "2026-10-25";
  const days = (calendarDate(key).getTime() - calendarDate(anchor).getTime()) / 86_400_000;
  const start = shift(anchor, Math.floor(days / 14) * 14);
  return payrollDateRange(start, shift(start, 13));
}

export function getNextPayrollPeriod(previousEnd: Date): { start: Date; end: Date } {
  // Legacy records can overlap the newly anchored period. The caller's existing
  // overlap guard must refuse it, not silently skip uncovered days or edit history.
  return getAnchoredPayrollPeriod(midnight(shift(getPayrollDateKey(previousEnd), 1)));
}

/** Payroll-only Sunday–Saturday week; other historical reports keep their own week policy. */
export function getPayrollWeekRange(value: Date): { start: Date; end: Date; weekKey: string } {
  const key = getPayrollDateKey(value);
  const weekKey = shift(key, -calendarDate(key).getUTCDay());
  const range = payrollDateRange(weekKey, shift(weekKey, 6));
  return { start: range.start, end: new Date(range.end.getTime() + 1), weekKey };
}

/** Legacy explicit recalculation only. Never used for newly generated payroll periods. */
export function getNormalizedPayrollPeriod(periodEnd: Date): { start: Date; end: Date } {
  const key = getPayrollDateKey(periodEnd);
  const day = (calendarDate(key).getUTCDay() + 6) % 7;
  const monday = shift(key, -day - 7);
  return payrollDateRange(monday, shift(monday, 13));
}

// ---------------------------------------------------------------------------------------------------------
// ProTech OS (audit A-TCK-11 kept as behaviour): on Replit the server ran with TZ=America/New_York, so the
// app's server-side "local time" maths was Eastern time. Vercel runs in UTC, so those places use these
// explicit Eastern helpers instead and give the same results as on Replit.
// ---------------------------------------------------------------------------------------------------------

/** The instant at which the America/New_York wall clock shows the given date and time. */
export function easternWallTime(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  let instant = target;
  for (let i = 0; i < 3; i++) {
    const parts = formatter.formatToParts(new Date(instant));
    const get = (type: string) => Number(parts.find(p => p.type === type)!.value);
    const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"), new Date(instant).getUTCMilliseconds());
    instant += target - local;
  }
  return new Date(instant);
}

const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

/** America/New_York wall-clock parts of an instant (what `new Date()` getters returned on Replit). */
export function easternParts(value: Date = new Date()) {
  const parts = partsFormatter.formatToParts(value);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return {
    year: Number(get("year")), month: Number(get("month")), day: Number(get("day")),
    hour: Number(get("hour")), minute: Number(get("minute")), second: Number(get("second")),
    /** 0 = Sunday … 6 = Saturday */
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")),
    dateKey: `${get("year")}-${get("month")}-${get("day")}`,
  };
}

/** Adds calendar days keeping the Eastern wall-clock time (Date#setDate under TZ=America/New_York). */
export function addEasternDays(value: Date, days: number): Date {
  const p = easternParts(value);
  return easternWallTime(p.year, p.month, p.day + days, p.hour, p.minute, p.second, value.getUTCMilliseconds());
}

/** "YYYY-MM-DD" + "HH:MM" read as Eastern wall time (the app's manual-entry times). */
export function easternDateTime(dateKey: string, time: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  return easternWallTime(year!, month!, day!, hour!, minute!);
}

/** End of today (23:59:59) in Eastern time: the app's "Day Off" mute. */
export function endOfEasternDay(now: Date = new Date()): Date {
  const p = easternParts(now);
  return easternWallTime(p.year, p.month, p.day, 23, 59, 59);
}