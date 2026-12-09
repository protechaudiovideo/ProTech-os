// Auto SMS helpers used by both the pages and the server (A-SMS-26: the app had two copies).

/** "(215) 555-1234" for any 10-digit or +1 number; anything else unchanged (protech-auto-sms `client/src/lib/format-phone.ts`). */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  let tenDigits = digits;
  if (digits.length === 11 && digits.startsWith("1")) {
    tenDigits = digits.slice(1);
  }
  if (tenDigits.length === 10) {
    return `(${tenDigits.slice(0, 3)}) ${tenDigits.slice(3, 6)}-${tenDigits.slice(6)}`;
  }
  return phone;
}

/** The time zones offered in Settings > General (the app's list). */
export const SMS_TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Phoenix",
  "America/Anchorage",
  "Pacific/Honolulu",
  "UTC",
] as const;

/** Wall-clock parts of an instant in a time zone. */
export function zonedParts(d: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}

/** A local Date whose fields show the wall clock in `timeZone` (what date-fns-tz `toZonedTime` gives), for date-fns `format`. */
export function toZonedTime(d: Date, timeZone: string): Date {
  const p = zonedParts(d, timeZone);
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, d.getMilliseconds());
}

/** The instant of midnight starting the calendar day "YYYY-MM-DD" in `timeZone` (A-SMS-10: all-day events). */
export function zonedMidnight(date: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  const offset = (at: number) => {
    const p = zonedParts(new Date(at), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
  };
  let t = guess - offset(guess);
  t = guess - offset(t);
  return new Date(t);
}
