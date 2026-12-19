import { describe, expect, it } from "vitest";
import { nearbyEntries } from "../../shared/timeclock/nearby-entries";

function shift(id: string, from: number, to: number | null, projectId: string | null = "oak") {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 18, 14) + minute * 60_000);
  return {
    id, userId: "worker", projectId,
    clockInTime: at(from), clockOutTime: to == null ? null : at(to),
  };
}

describe("nearby time entries", () => {
  it("returns each of the worker's overlaps once, including open shifts, regardless of input order", () => {
    const selected = shift("current", 0, 60);
    const other = { ...shift("other", 0, 60), userId: "someone-else" };
    const open = shift("open", 45, null);
    const before = shift("before", -20, 1);
    const sameStart = shift("same", 0, 5);
    const entries = Object.freeze([open, other, before, { ...selected }, sameStart, { ...open }]);
    expect(nearbyEntries(selected, entries)).toEqual([
      { entry: sameStart, kind: "overlap", gapMinutes: 0 },
      { entry: before, kind: "overlap", gapMinutes: 0 },
      { entry: open, kind: "overlap", gapMinutes: 0 },
    ]);
    expect(nearbyEntries(open, [selected])).toEqual([{ entry: selected, kind: "overlap", gapMinutes: 0 }]);
  });

  it("measures close starts within ten minutes inclusively, even without projects", () => {
    const selected = shift("selected", 0, 1, null);
    const close = shift("early", -4.6, -2, null);
    const boundary = shift("late", 10, 20);
    const beyond = shift("outside", 10 + 1 / 60, 20);
    expect(nearbyEntries(selected, [boundary, beyond, close])).toEqual([
      { entry: close, kind: "close", gapMinutes: 5 },
      { entry: boundary, kind: "close", gapMinutes: 10 },
    ]);
  });

  it("matches switches in both directions from clock-out, including touching shifts", () => {
    const selected = shift("current", 0, 60);
    const before = shift("before", -60, -10, "elm");
    const after = shift("after", 60, 120, "pine");
    expect(nearbyEntries(selected, [before, after])).toEqual([
      { entry: after, kind: "switch", gapMinutes: 0 },
      { entry: before, kind: "switch", gapMinutes: 10 },
    ]);
    expect(nearbyEntries(selected, [shift("far", 70 + 1 / 60, 120, "pine")])).toEqual([]);
    expect(nearbyEntries(selected, [shift("same", 60, 120)])).toEqual([]);
    expect(nearbyEntries(selected, [shift("drive", 60, 64, null), shift("later", 65, 120, "elm")])).toEqual([]);
  });

  it("compares serialized timestamps across midnight and ignores invalid or nonpositive intervals", () => {
    const selected = { ...shift("current", 0, 60), clockInTime: "2026-12-18T23:30:00-05:00", clockOutTime: "2026-12-19T05:00:00Z" };
    const after = { ...selected, id: "after", projectId: "other", clockInTime: "2026-12-19T00:05:00-05:00", clockOutTime: "2026-12-19T06:00:00Z" };
    const invalid = { ...after, id: "invalid", clockInTime: "bad" };
    expect(nearbyEntries(invalid, [selected])).toEqual([]);
    expect(nearbyEntries(selected, [
      invalid, { ...after, id: "bad-end", clockOutTime: "invalid" },
      { ...after, id: "empty", clockOutTime: after.clockInTime },
      { ...after, id: "reversed", clockOutTime: selected.clockInTime }, after,
    ])).toEqual([{ entry: after, kind: "switch", gapMinutes: 5 }]);
  });

  it("limits large groups to five closest matches with overlaps first", () => {
    const selected = shift("current", 0, 60);
    const overlaps = [55, 50, 40, 30, 20, 10].map(start => shift(String(start), start, 60));
    const related = nearbyEntries(selected, [shift("switch", 60, 120, "other"), ...overlaps]);
    expect(related.map(({ entry }) => entry.id)).toEqual(["10", "20", "30", "40", "50"]);
  });
});
