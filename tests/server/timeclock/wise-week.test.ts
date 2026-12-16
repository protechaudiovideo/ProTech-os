import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clockInRequests, clockOutRequests, paychecks, ptoRequests, timeEntries, users } from "@shared/schema/timeclock";
import { wiseWeek } from "../../../server/timeclock/wise-week";

const { transaction } = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock("../../../server/timeclock/db", () => ({ db: { transaction } }));
const rows = new Map<unknown, unknown[]>();
const person = { id: "worker", displayName: "Pat", employmentType: "employee", isActive: true, hourlyRate: 20, driveTimeAllowance: 30 };
const start = "2026-11-01";
const check = {
  periodStart: new Date("2026-11-01T04:00:00Z"), periodEnd: new Date("2026-11-08T04:59:59.999Z"),
  hourlyRate: 19, totalMinutes: 480, overtimeMinutes: 0, ptoMinutes: 0, totalPay: 152,
};
function shift(day: number, minutes: number, hour = 13) {
  const clockInTime = new Date(Date.UTC(2026, 10, day, hour));
  return { id: String(day) + "-" + hour, userId: person.id, clockInTime,
    clockOutTime: new Date(+clockInTime + minutes * 60000), locationType: "warehouse" };
}
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-08T05:00:00Z"));
  rows.clear();
  rows.set(users, [person]);
  rows.set(timeEntries, [shift(2, 480)]);
  transaction.mockReset().mockImplementation(run => run({
    select: () => ({ from: (table: unknown) => ({ where: () => rows.get(table) ?? [] }) }),
  }));
});
afterEach(() => { vi.restoreAllMocks(); });

it("accepts only an exact worker ID, active employee and Sunday payroll date", async () => {
  for (const day of ["", "2026-02-30", "2026-11-02", "2026-11-01T04:00:00Z"])
    await expect(wiseWeek(person.id, day)).rejects.toMatchObject({status:400});
  expect(transaction).not.toHaveBeenCalled();
  await expect(wiseWeek("other", start)).rejects.toMatchObject({status:404});
  for (const patch of [{ isActive:false }, { employmentType:"subcontractor" }]) {
    rows.set(users, [{...person,...patch}]);
    await expect(wiseWeek(person.id, start)).rejects.toMatchObject({status:400});
  }
});

it("computes one Eastern week including DST, commute exclusion, breaks, overtime and approved leave", async () => {
  rows.set(timeEntries, [
    { ...shift(1, 120, 5), breakMinutes: 30 }, // 01:00 EDT to 02:00 EST
    ...[2,3,4,5,6].map(day => shift(day,480)),
    { ...shift(6,60,12), locationType:"drive" },
    shift(8, 60, 6), { ...shift(3, 60), userId:"other" },
  ]);
  rows.set(ptoRequests, [{ status:"approved",minutes:60 },{ status:"rejected",minutes:30 }]);
  expect(await wiseWeek(person.id,start)).toEqual({
    workerId:person.id,name:"Pat",start,end:"2026-11-07",closed:true,regularMinutes:2400,
    overtimeMinutes:120,ptoMinutes:60,totalPay:880,issues:[],
  });
  expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
    isolationLevel:"repeatable read",accessMode:"read only",
  });
});

it("withholds a total until the week closes and if the rate or hours are missing", async () => {
  vi.mocked(Date.now).mockReturnValueOnce(+check.periodEnd);
  expect(await wiseWeek(person.id,start)).toMatchObject({closed:false,totalPay:null});
  rows.set(users, [{...person,hourlyRate:null}]);
  expect(await wiseWeek(person.id,start)).toMatchObject({closed:true,totalPay:null});
  rows.set(users,[person]);
  rows.set(timeEntries,[]);
  expect(await wiseWeek(person.id,start)).toMatchObject({totalPay:null,issues:["No payable time this week"]});
});

it("uses the saved weekly rate only for a matching, untouched weekly check", async () => {
  rows.set(paychecks,[check]);
  expect(await wiseWeek(person.id,start)).toMatchObject({totalPay:152,issues:[]});
  for (const patch of [
    {periodStart:new Date("2026-10-25T04:00:00Z")}, {wiseStatus:"dispatch_pending"}, {wiseTransferId:"t"},
    {periodStart:new Date("2026-11-01T08:00:00Z")}, {periodEnd:new Date("2026-11-07T17:00:00Z")},
    {totalPay:160}, {overtimeMinutes:15}, {ptoMinutes:60}, {totalMinutes:420},
  ]) {
    rows.set(paychecks,[{...check,...patch}]);
    expect((await wiseWeek(person.id,start)).totalPay).toBeNull();
  }
  rows.set(paychecks,[check,check]);
  expect((await wiseWeek(person.id,start)).totalPay).toBeNull();
});

it("excludes open time and blocks conflicts and pending changes", async () => {
  rows.set(timeEntries,[{...shift(2,300,12),clockOutTime:null}, shift(2,60)]);
  rows.set(clockOutRequests,[{id:"pending"}]);
  rows.set(ptoRequests,[{status:"pending",minutes:60}]);
  expect(await wiseWeek(person.id,start)).toMatchObject({
    regularMinutes:60,ptoMinutes:0,totalPay:null,
    issues:expect.arrayContaining(["Open shift","Overlapping shifts","Pending time change","Pending leave request"]),
  });
  rows.set(timeEntries,[shift(2,60)]);
  rows.set(clockOutRequests,[]);
  rows.set(ptoRequests,[]);
  rows.set(clockInRequests,[{id:"addition"}]);
  expect(await wiseWeek(person.id,start)).toMatchObject({totalPay:null,issues:["Pending time change"]});
});
