export const LEAVE_DAY_HOURS = 8;
export const LEAVE_DAY_MINUTES = LEAVE_DAY_HOURS * 60;

// The input is an Eastern calendar date. Count dates, even across a DST change.
export function earliestPtoDate(today: string) {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 14);
  return date.toISOString().slice(0, 10);
}
