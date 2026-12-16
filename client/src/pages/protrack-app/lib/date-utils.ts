import { format, formatDistanceToNow } from "date-fns";
// ProTech OS: date-fns-tz is replaced by the shared Eastern-time helpers (same output, no extra package).
import { toEastern } from "@shared/protrack/eastern";
const toZonedTime = (d: Date, _tz: string) => toEastern(d);
const formatTz = (d: Date, pattern: string, _opts?: { timeZone: string }) => format(d, pattern);

const EST_TIMEZONE = "America/New_York";

function getESTToday(): Date {
  const now = new Date();
  const estNow = toZonedTime(now, EST_TIMEZONE);
  return new Date(estNow.getFullYear(), estNow.getMonth(), estNow.getDate());
}

function isSameDay(date1: Date, date2: Date): boolean {
  return date1.getFullYear() === date2.getFullYear() &&
    date1.getMonth() === date2.getMonth() &&
    date1.getDate() === date2.getDate();
}

export function formatDateEST(date: Date | string, formatStr: string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const zonedDate = toZonedTime(d, EST_TIMEZONE);
  return formatTz(zonedDate, formatStr, { timeZone: EST_TIMEZONE });
}

export function formatRelativeEST(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return formatDistanceToNow(d, { addSuffix: true });
}

export function formatEstimatedDelivery(dateInput: Date | string | null | undefined): string | null {
  if (!dateInput) return null;
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  // For delivery dates, use UTC components to get the actual calendar date stored
  const deliveryDate = new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  
  const today = getESTToday();
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  
  if (isSameDay(deliveryDate, today)) {
    return "Today";
  }
  if (isSameDay(deliveryDate, tomorrow)) {
    return "Tomorrow";
  }
  
  // Use formatTz to ensure consistent formatting regardless of server timezone
  return formatTz(deliveryDate, "EEE, MMM d", { timeZone: EST_TIMEZONE });
}

export function formatEstimatedDeliveryFull(dateInput: Date | string | null | undefined): string | null {
  if (!dateInput) return null;
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  // For delivery dates, use UTC components to get the actual calendar date stored
  const deliveryDate = new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  
  const today = getESTToday();
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  
  if (isSameDay(deliveryDate, today)) {
    return "Today";
  }
  if (isSameDay(deliveryDate, tomorrow)) {
    return "Tomorrow";
  }
  
  // Use formatTz to ensure consistent formatting regardless of server timezone
  return formatTz(deliveryDate, "EEEE, MMMM d", { timeZone: EST_TIMEZONE });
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
