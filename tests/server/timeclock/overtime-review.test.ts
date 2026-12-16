import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clockInRequests, clockOutRequests, paychecks, ptoRequests, timeEntries, users } from "@shared/schema/timeclock";
import { loadOvertimeReview } from "../../../server/timeclock/overtime-review";

const { transaction } = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock("../../../server/timeclock/db", () => ({ db: { transaction } }));

const fixtures = new Map<unknown, unknown[]>();
const employee = { id: "e", displayName: "Pat", employmentType: "employee", driveTimeAllowance: 30 };
const start = "2026-10-25";
function shift(id: string, day: number, hour: number, minutes: number) {
  const clockInTime = new Date(Date.UTC(2026, 9, day, hour));
  return { id, userId: "e", clockInTime, clockOutTime: new Date(+clockInTime + minutes * 60000), locationType: "warehouse" };
}
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-08T05:00:00Z"));
  fixtures.clear();
  fixtures.set(users, [employee]);
  transaction.mockReset().mockImplementation(run => run({
    select: () => ({ from: (table: unknown) => ({ where: () => fixtures.get(table) ?? [] }) }),
  }));
});
afterEach(() => { vi.restoreAllMocks(); });

describe("payroll overtime review", () => {
  it("rejects malformed, impossible and non-anchored dates before reading", async () => {
    for (const invalid of ["2026-10-26", "2026-11-01", "2026-02-31", "2026-10-25T12:00:00Z", ""])
      await expect(loadOvertimeReview(invalid)).rejects.toMatchObject({ status: 400 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("uses one read-only snapshot and attributes overnight overtime to the start day across DST", async () => {
    fixtures.set(users, [employee, { ...employee, id: "c", employmentType: "subcontractor" }]);
    fixtures.set(timeEntries, [
      { ...shift("c", 25, 13, 60), userId: "c" },
      ...[26, 27, 28, 29, 30].map(d => shift(String(d), d, 12, 480)),
      { ...shift("drive", 31, 12, 60), locationType: "drive" },
      { ...shift("sat", 31, 13, 60), breakMinutes: 15 },
      shift("overnight", 32, 3, 180), // Saturday at 11 PM in New York
      shift("next-week", 32, 14, 120),
    ]);
    expect(await loadOvertimeReview(start)).toEqual({
      start, end: "2026-11-07", closed: true, employees: [{
        id: "e", name: "Pat", regularMinutes: 2520, overtimeMinutes: 255,
        days: [{ date: "2026-10-31", overtimeMinutes: 255 }], issues: [],
      }],
    });
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
      isolationLevel: "repeatable read", accessMode: "read only",
    });
  });

  it("flags overlapping, open and invalid entries plus pending requests without paying open shifts", async () => {
    fixtures.set(timeEntries, [
      { ...shift("open", 26, 11, 60), clockOutTime: null },
      { ...shift("bad", 26, 12, 60), breakMinutes: 65 },
    ]);
    fixtures.set(clockOutRequests, [{ userId: "e" }]);
    fixtures.set(ptoRequests, [{ userId: "e" }]);
    const [row] = (await loadOvertimeReview(start)).employees;
    expect(row.regularMinutes).toBe(0);
    expect(row.issues).toEqual(expect.arrayContaining([
      "Open shift", "Overlapping shifts", "Invalid shift or break", "Pending time change", "Pending leave request",
    ]));
  });

  it("keeps pending additions visible and waits until the last Eastern day ends", async () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse("2026-11-08T04:59:59.999Z"));
    fixtures.set(clockInRequests, [{ userId: "e" }]);
    expect(await loadOvertimeReview(start)).toMatchObject({ closed: false, employees: [{ issues: ["Pending time change"] }] });
  });

  it("flags a saved zero overtime override without changing computed minutes or exposing pay", async () => {
    fixtures.set(timeEntries, [26, 27, 28, 29, 30].map(d => shift(String(d), d, 12, 540)));
    fixtures.set(paychecks, [{
      userId: "e", periodStart: new Date("2026-10-25T04:00:00Z"), periodEnd: new Date("2026-11-08T04:59:59.999Z"),
      totalMinutes: 2400, overtimeMinutes: 0, totalPay: 999,
    }]);
    const [row] = (await loadOvertimeReview(start)).employees;
    expect(row).toMatchObject({ overtimeMinutes: 300, issues: ["Saved paycheck hours differ from time entries"] });
    expect(row).not.toHaveProperty("totalPay");
  });
});
