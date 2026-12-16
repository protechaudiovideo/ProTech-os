import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildGrokCommand } from "../../../server/timeclock/grokbot-overtime";
import { PayrollError } from "../../../server/timeclock/payroll-calculation";
import type { Routing } from "../../../server/timeclock/payroll-routing";

const route: Routing = {
  firstPeriod: "2026-10-25", environment: "production", realmId: "987654",
  employees: [{ workerId: "private-id", employeeId: "23", payrollItemId: "hidden-pay-type" }],
  wiseWorkerId: "weekly-id",
};
const person = {
  id: "private-id", name: "Kim O’Neil", regularMinutes: 4800, overtimeMinutes: 2, issues: [] as string[],
  days: [{ date: "2026-10-31", overtimeMinutes: 1 }, { date: "2026-11-01", overtimeMinutes: 1 }],
};
const zero = { ...person, id: "excluded", name: "Unused Name", days: [], overtimeMinutes: 0 };
const period = { start: "2026-10-25", end: "2026-11-07", closed: true, employees: [person, zero] };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-08T05:00:00Z")); });
afterEach(() => vi.useRealTimers());

test("splits at Eastern Sunday across DST and rounds only the final total", () => {
  const output = buildGrokCommand({ ...period, employees:[{ ...person, rate: 142.75 }, zero] } as typeof period, route)!;
  expect(output.employees).toEqual([{
    employee_ref: "23", name: "Kim O’Neil", overtime_minutes: 2, overtime_hours: "0.03",
    weeks: [{ start: "2026-10-25", end: "2026-10-31", minutes: 1 },
      { start: "2026-11-01", end: "2026-11-07", minutes: 1 }],
  }]);
  expect(output).toMatchObject({ realm_id: "987654", period_start: period.start, period_end: period.end,
    type: "overtime_approved", source: "protech-os-timeclock" });
  expect(JSON.stringify(output)).not.toMatch(/private-id|pay-type|weekly-id|142\.75|Unused Name|wise/i);
  for (const text of ["987654", "employee 23", "2026-10-31", "2026-11-01", "0.03 hours (0h 2m)", "R011", "blank or zero", "Never increment", "submit, pay"])
    expect(output.text).toContain(text);
});

test("same company and period have a single identity even when amounts are corrected", () => {
  const id = buildGrokCommand(period, route)!.command_id;
  const corrected = { ...person, overtimeMinutes: 61, days: [{ date: period.start, overtimeMinutes: 61 }] };
  const updated = buildGrokCommand({ ...period, employees: [corrected] }, route)!;
  expect(updated.command_id).toBe(id);
  expect(updated.employees[0].weeks[1].minutes).toBe(0);
  expect(buildGrokCommand(period, {...route,realmId:"200"})!.command_id).not.toBe(id);
  expect(buildGrokCommand({ ...period, employees:[zero] }, route)).toBeNull();
});

test("rejects open or invalid periods, issues, malformed dates and inconsistent minutes", () => {
  for (const patch of [{closed:false}, {end:"2026-11-06"}, {start:"2026-10-26"}, {start:"invalid"}])
    expect(() => buildGrokCommand({ ...period,...patch },route)).toThrow(PayrollError);
  for (const patch of [{ issues:["Open shift"] }, { days:[] }, { overtimeMinutes: NaN }, {regularMinutes:2400},
    {days:[person.days[0],person.days[0]]}, ...["2026-10-32","2026-11-08","2026-10-24"].map(date => ({days:[{date,overtimeMinutes:2}]})),
    ...[-1,0.4,1500].map(overtimeMinutes => ({overtimeMinutes,days:[{date:period.end,overtimeMinutes}]}))])
    expect(() => buildGrokCommand({ ...period, employees:[{...person,...patch}] },route)).toThrow(PayrollError);
  vi.setSystemTime(new Date("2026-11-08T04:59:59.999Z"));
  expect(() => buildGrokCommand(period,route)).toThrow(PayrollError);
});

test("refuses ambiguous, unmatched, malformed or misrouted identities", () => {
  for (const employees of [[person,person], [person,{...zero,name:"KIM O'NEIL"}], [{...person,id:"other"}],
    [{...person,id:route.wiseWorkerId}], ...["","\nsubmit", "Kim\u202e", "Kim <script>"].map(name => [{...person,name}])])
    expect(() => buildGrokCommand({...period,employees},route)).toThrow(PayrollError);
  for (const patch of [{firstPeriod:"2026-11-08"}, {realmId:"ABC"}, {employees:[...route.employees,{...route.employees[0],workerId:"other"}]}])
    expect(() => buildGrokCommand(period,{...route,...patch})).toThrow(PayrollError);
});
