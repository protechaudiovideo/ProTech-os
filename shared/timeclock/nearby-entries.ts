type TimedEntry = {
  id: string;
  userId: string;
  clockInTime: Date | string;
  clockOutTime?: Date | string | null;
  projectId?: string | null;
};

type NearbyEntry<T> = {
  entry: T;
  kind: "overlap" | "close" | "switch";
  gapMinutes: number;
};

const MINUTE = 60_000;
const WINDOW = 10 * MINUTE;
const LIMIT = 5;

function interval<T extends TimedEntry>(entry: T) {
  const start = new Date(entry.clockInTime).getTime();
  const end = entry.clockOutTime == null ? Infinity : new Date(entry.clockOutTime).getTime();
  if (!entry.clockInTime || !Number.isFinite(start) || !(end > start)) return;
  return { entry, start, end };
}

/**
 * Compare half-open shifts for one worker. An open shift extends past the latest
 * punch. Touching shifts don't overlap, and only consecutive shifts can switch
 * projects. Measure gaps before rounding to whole minutes for display.
 */
export function nearbyEntries<T extends TimedEntry>(selected: T, entries: readonly T[]): NearbyEntry<T>[] {
  const current = interval(selected);
  if (!current || !selected.userId) return [];

  const timeline = [current];
  const seen = new Set([selected.id]);
  for (const entry of entries) {
    if (entry.userId !== selected.userId || seen.has(entry.id)) continue;
    const shift = interval(entry);
    if (!shift) continue;
    seen.add(entry.id);
    timeline.push(shift);
  }
  timeline.sort((a, b) => a.start - b.start || a.entry.id.localeCompare(b.entry.id));
  const index = timeline.indexOf(current);
  const matches: (NearbyEntry<T> & { startGap: number; gap: number })[] = [];
  for (const [i, shift] of timeline.entries()) {
    if (i === index) continue;
    const { entry, start, end } = shift;
    const startGap = Math.abs(start - current.start);
    let kind: NearbyEntry<T>["kind"];
    let gap: number;
    if (start < current.end && current.start < end) {
      kind = "overlap";
      gap = 0;
    } else if (startGap <= WINDOW) {
      kind = "close";
      gap = startGap;
    } else {
      if (Math.abs(i - index) !== 1 || !selected.projectId || !entry.projectId || selected.projectId === entry.projectId) continue;
      gap = i < index ? current.start - end : start - current.end;
      if (gap > WINDOW) continue;
      kind = "switch";
    }
    matches.push({ entry, kind, startGap, gap, gapMinutes: Math.round(gap / MINUTE) });
  }

  return matches
    .sort((a, b) => Number(b.kind === "overlap") - Number(a.kind === "overlap") || a.gap - b.gap || a.startGap - b.startGap)
    .slice(0, LIMIT)
    .map(({ entry, kind, gapMinutes }) => ({ entry, kind, gapMinutes }));
}
