import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleTimeString('en-US', { 
    hour: 'numeric', 
    minute: '2-digit',
    hour12: true 
  });
}

export function formatDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleDateString('en-US', { 
    weekday: 'short',
    month: 'short', 
    day: 'numeric'
  });
}

export function formatFullDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleDateString('en-US', { 
    weekday: 'long',
    month: 'long', 
    day: 'numeric',
    year: 'numeric'
  });
}

export function formatDuration(minutes: number): string {
  const totalMins = Math.max(0, Math.round(minutes));
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours === 0) return `${mins} min`;
  if (mins === 0) return `${hours}hrs`;
  return `${hours}hrs ${mins}min`;
}

export function formatHours(minutes: number): string {
  const totalMins = Math.max(0, Math.round(minutes));
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours === 0) return `${mins} min`;
  if (mins === 0) return `${hours}hrs`;
  return `${hours}hrs ${mins}min`;
}

export function calculateDuration(start: Date | string, end: Date | string | null): number {
  if (!end) return 0;
  const startDate = typeof start === 'string' ? new Date(start) : start;
  const endDate = typeof end === 'string' ? new Date(end) : end;
  return (endDate.getTime() - startDate.getTime()) / (1000 * 60);
}

export function getWeekDates(date: Date = new Date()): Date[] {
  const startOfWeek = new Date(date);
  // ProTech OS (D-12): Sunday through Saturday (the app started on Monday)
  startOfWeek.setDate(date.getDate() - date.getDay());
  startOfWeek.setHours(0, 0, 0, 0);
  
  // Return Sunday through Saturday (7 days)
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(startOfWeek);
    d.setDate(startOfWeek.getDate() + i);
    return d;
  });
}

// ProTech OS (Ben, D-12): weeks run Sunday–Saturday everywhere, the QuickBooks payroll week that overtime uses.
// (The app's timesheet and calendar weeks ran Monday–Sunday.)
export function getWeekStart(date: Date = new Date()): Date {
  const d = new Date(date);
  d.setDate(d.getDate() - d.getDay());
  d.setHours(0, 0, 0, 0);
  return d;
}

export function getWeekEnd(date: Date = new Date()): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + (6 - d.getDay()));
  d.setHours(23, 59, 59, 999);
  return d;
}

export function isSameDay(date1: Date | string, date2: Date | string): boolean {
  const d1 = typeof date1 === 'string' ? new Date(date1) : date1;
  const d2 = typeof date2 === 'string' ? new Date(date2) : date2;
  return d1.toDateString() === d2.toDateString();
}

export function getLocationLabel(type: string): string {
  switch (type) {
    case 'warehouse': return 'Warehouse';
    case 'remote': return 'Remote';
    case 'on-site': return 'On-Site';
    case 'service-call': return 'Service Call';
    case 'consultation': return 'Consultation';
    case 'drive': return 'Drive Time';
    default: return type;
  }
}

export function parseTimeString(timeStr: string, date: Date): Date {
  const [hours, minutes] = timeStr.split(':').map(Number);
  const result = new Date(date);
  result.setHours(hours, minutes, 0, 0);
  return result;
}
