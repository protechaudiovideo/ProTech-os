import { addDays, format, formatDistanceToNow, isSameDay, startOfDay } from "date-fns";
import { formatEastern, toEastern } from "@shared/protrack/eastern";

export function getEasternToday(): Date {
  return startOfDay(toEastern(new Date()));
}

export function formatDateEST(date: Date | string, formatStr: string): string {
  return formatEastern(date, formatStr);
}

export function formatRelativeEST(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return formatDistanceToNow(d, { addSuffix: true });
}

// The picker uses the browser's local date fields. Legacy midnight UTC estimates
// are calendar days. Timed estimates use the day in Eastern time (TRK-116).
export function estimateCalendarDay(value: Date | string | null | undefined): Date | undefined {
  if (!value) return;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return;
  const year = date.getUTCFullYear(), month = date.getUTCMonth(), day = date.getUTCDate();
  if (date.getTime() === Date.UTC(year, month, day)) return new Date(year, month, day);
  return startOfDay(toEastern(date));
}

// Match the carrier parser's noon UTC representation for date-only estimates.
export function estimateFromCalendar(day: Date): Date {
  return new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), 12));
}

export function formatEstimatedDelivery(
  value: Date | string | null | undefined,
  style: "short" | "full" | "csv" = "short",
): string | null {
  const day = estimateCalendarDay(value);
  if (!day) return null;
  if (style === "csv") return format(day, "MM/dd/yyyy");

  const today = getEasternToday();
  if (isSameDay(day, today)) return "Today";
  if (isSameDay(day, addDays(today, 1))) return "Tomorrow";
  return format(day, style === "full" ? "EEEE, MMMM d" : "EEE, MMM d");
}

export function formatEventTimestamp(dateInput: Date | string | null | undefined): string {
  if (!dateInput) return "Unknown";
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  return formatDateEST(date, "MMM d, h:mm a");
}

export function formatDeliveryTimestamp(dateInput: Date | string | null | undefined): { label: string; tooltip: string } | null {
  if (!dateInput) return null;
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  
  const tooltip = formatDateEST(date, "EEEE, MMMM d 'at' h:mm a");
  const label = formatDateEST(date, "MMM d, h:mm a");
  
  return { label, tooltip };
}

export function formatLastSyncTime(dateInput: Date | string | null | undefined): { label: string; tooltip: string } | null {
  if (!dateInput) return null;
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  const tooltip = formatDateEST(date, "EEEE, MMMM d 'at' h:mm a");
  const label = formatDistanceToNow(date, { addSuffix: true });
  return { label, tooltip };
}
