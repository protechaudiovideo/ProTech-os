// Dates on the Auto SMS pages (protech-auto-sms `client/src/lib/format-date.ts`). The app fixed the pages to
// America/New_York while texts used the Default Timezone setting; now both follow the setting (A-SMS-18), which
// is Eastern unless Ben changes it. The layout sets it once the settings load.
import { format } from "date-fns";
import { toZonedTime } from "@shared/autosms/format";

let timezone = "America/New_York";

export function setDisplayTimezone(tz: string | null | undefined) {
  timezone = tz || "America/New_York";
}

export function displayTimezone() {
  return timezone;
}

export function formatDateEST(date: Date | string, formatStr: string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return format(toZonedTime(d, timezone), formatStr);
}
