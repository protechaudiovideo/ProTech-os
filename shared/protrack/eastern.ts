// Eastern time for ProTrack (TRK-116: every date and time is shown in America/New_York). The app used date-fns-tz
// (toZonedTime + format, formatInTimeZone); ProTech OS does the same with Intl and date-fns, so no extra package.
import { format } from "date-fns";

export const EASTERN = "America/New_York";

/** A Date whose local fields (year, month, day, hours, ...) are the Eastern wall clock (date-fns-tz toZonedTime). */
export function toEastern(date: Date | string | number): Date {
  const d = new Date(date);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: EASTERN, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(d).map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  return new Date(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second), d.getMilliseconds(),
  );
}

/** date-fns format of the Eastern wall clock (date-fns-tz formatInTimeZone without zone tokens). */
export function formatEastern(date: Date | string | number, pattern: string): string {
  return format(toEastern(date), pattern);
}
