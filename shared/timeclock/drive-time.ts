import { JOB_LOCATION_TYPES, type LocationType } from "./constants";

const JOB_SET = new Set<string>(JOB_LOCATION_TYPES);
const MORNING_ARRIVAL_SET = new Set<string>([
  ...JOB_LOCATION_TYPES,
  "warehouse",
]);

export interface DriveTimeEntry {
  id: string;
  userId: string;
  clockInTime: Date | string;
  clockOutTime: Date | string | null | undefined;
  locationType: string;
  breakMinutes?: number | null;
}

function dayKey(date: Date): string {
  return date.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

function entryDuration(entry: DriveTimeEntry): number {
  if (!entry.clockOutTime) return 0;
  const ci = new Date(entry.clockInTime).getTime();
  const co = new Date(entry.clockOutTime).getTime();
  const raw = (co - ci) / 60000 - (entry.breakMinutes || 0);
  return Math.round(Math.max(0, raw));
}

/**
 * Computes drive-time exclusion per entry, applying the per-commute allowance.
 *
 * Rules (per technician, per calendar day in America/New_York):
 *   - Morning commute bucket = `allowance` minutes total. Applied cumulatively
 *     to drive entries that occur BEFORE the first work arrival (warehouse,
 *     on-site, service-call, or consultation) of the day. Once a technician
 *     clocks in at a warehouse or job, all later pre-project drive is paid.
 *   - Evening commute bucket = `allowance` minutes total. Applied cumulatively
 *     to drive entries that occur AFTER the last job entry of the day.
 *   - Drive entries between jobs are fully paid (no exclusion).
 *   - A warehouse-only day can still have a morning commute exclusion.
 *     Evening exclusion requires a job entry, as before.
 *
 * Day grouping uses the entry's `clockInTime` only. This assumes a typical
 * day-bound shift pattern (every working day contains at least one job entry).
 * Entries that cross midnight are attributed to their start day.
 *
 * Returns a Map of entryId -> excluded minutes.
 */
export function computeDriveExclusions(
  entries: ReadonlyArray<DriveTimeEntry>,
  allowanceByUser: (userId: string) => number,
): Map<string, number> {
  const exclusions = new Map<string, number>();

  // Group by user + day
  const groups = new Map<string, DriveTimeEntry[]>();
  for (const e of entries) {
    if (!e.clockOutTime) continue;
    const key = `${e.userId}::${dayKey(new Date(e.clockInTime))}`;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = [];
      groups.set(key, bucket);
    }
    bucket.push(e);
  }

  const allGroups: DriveTimeEntry[][] = [];
  groups.forEach(g => allGroups.push(g));
  for (const dayEntries of allGroups) {
    const userId = dayEntries[0].userId;
    const allowance = allowanceByUser(userId);
    if (allowance <= 0) continue;

    dayEntries.sort(
      (a: DriveTimeEntry, b: DriveTimeEntry) =>
        new Date(a.clockInTime).getTime() - new Date(b.clockInTime).getTime(),
    );

    let firstArrivalIdx = -1;
    let lastJobIdx = -1;
    for (let i = 0; i < dayEntries.length; i++) {
      if (
        firstArrivalIdx === -1 &&
        MORNING_ARRIVAL_SET.has(dayEntries[i].locationType)
      ) {
        firstArrivalIdx = i;
      }
      if (JOB_SET.has(dayEntries[i].locationType)) {
        lastJobIdx = i;
      }
    }

    // Morning bucket: drives before the first warehouse or job arrival.
    if (firstArrivalIdx !== -1) {
      let morningRemaining = allowance;
      for (let i = 0; i < firstArrivalIdx && morningRemaining > 0; i++) {
        const e = dayEntries[i];
        if (e.locationType !== "drive") continue;
        const dur = entryDuration(e);
        const exclude = Math.min(dur, morningRemaining);
        morningRemaining -= exclude;
        if (exclude > 0) {
          exclusions.set(e.id, (exclusions.get(e.id) || 0) + exclude);
        }
      }
    }

    // Evening bucket: drives after the last job (existing behavior).
    if (lastJobIdx !== -1) {
      let eveningRemaining = allowance;
      for (
        let i = lastJobIdx + 1;
        i < dayEntries.length && eveningRemaining > 0;
        i++
      ) {
        const e = dayEntries[i];
        if (e.locationType !== "drive") continue;
        const dur = entryDuration(e);
        const exclude = Math.min(dur, eveningRemaining);
        eveningRemaining -= exclude;
        if (exclude > 0) {
          exclusions.set(e.id, (exclusions.get(e.id) || 0) + exclude);
        }
      }
    }
  }

  return exclusions;
}

/**
 * Convenience for callers that only have a single user's entries.
 */
export function computeDriveExclusionsForUser(
  entries: ReadonlyArray<DriveTimeEntry>,
  allowance: number,
): Map<string, number> {
  return computeDriveExclusions(entries, () => allowance);
}

export { JOB_LOCATION_TYPES };
export type { LocationType };
