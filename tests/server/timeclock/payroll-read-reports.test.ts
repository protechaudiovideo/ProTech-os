import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "./mcp-adapter";
import { computePaycheckWorkMinutes } from "@shared/timeclock/weekly-hours";
import { payrollHoursSummary, timeEntryIssues, timeEntriesDetailed, leaveAndOffDays, type ReportData } from "../../../server/timeclock/payroll-read-reports";

const input = { start: "2026-10-25", end: "2026-11-07" };
const person = { id: "fixture", displayName: "Fixture", username: "fixture", employmentType: "employee", hourlyRate: 20 };
function entry(id: string, start: string, end: string | null, breaks = 0): ReportData["entries"][number] {
  return { id, userId: person.id, clockInTime: new Date(start), clockOutTime: end ? new Date(end) : null,
    breakMinutes: breaks, breakStartTime: null, locationType: "warehouse", projectId: null, notes: null,
    isManual: false, latitude: null, longitude: null, address: null };
}
const fixture = (entries: ReportData["entries"]): ReportData => ({ people: [person], entries, jobs: [], leave: [], audit: [], totalLeaveRecords: 0 });

// ProTech OS (Ben, D-11/D-12): the hours summary uses the paycheck rule. Sunday–Saturday weeks, each entry on
// its clock-in day (no midnight split), drive-time exclusions applied. The app's test checked Monday weeks and
// midnight splitting.
test("one overtime rule: Sunday weeks, clock-in day, DST entry kept whole", () => {
  const data = fixture([
    ...[19,20,21,22,23].map(d => entry(String(d), `2026-10-${d}T12:00:00Z`, `2026-10-${d}T20:00:00Z`)),
    entry("sunday", "2026-10-25T12:00:00Z", "2026-10-25T14:00:00Z"),
    entry("dst", "2026-11-01T03:00:00Z", "2026-11-01T08:00:00Z", 60),
  ]);
  const summary = payrollHoursSummary(input, data);
  const days = summary.workers[0].days;
  // The 40 hours of Mon 19 – Fri 23 belong to the week of Sunday 18th: Sunday 25th starts a new week.
  assert.equal(days.find(d => d.date === "2026-10-25")!.overtimeMinutes, 0);
  assert.equal(days.find(d => d.date === "2026-10-25")!.regularMinutes, 120);
  // 23:00 EDT Saturday Oct 31 to 03:00 EST: 5 hours elapsed minus the hour break, all on the clock-in day.
  assert.equal(days.find(d => d.date === "2026-10-31")!.workedMinutes, 240);
  assert.equal(days.find(d => d.date === "2026-11-01")!.workedMinutes, 0);
  assert.equal(summary.workers[0].totals.workedMinutes, 360);
  assert.equal(summary.workers[0].totals.overtimeHours, 0);
  assert.equal(summary.calculationContext.start, "2026-10-25");
  assert.match(summary.workweek, /Sunday–Saturday/);
});

test("one overtime rule: drive exclusions first, then over 40 hours a week, same as paychecks", () => {
  const drive = (id: string, start: string, end: string) => ({ ...entry(id, start, end), locationType: "drive" });
  const data = fixture([
    drive("commute", "2026-10-26T11:00:00Z", "2026-10-26T12:00:00Z"), // Monday morning: 45 unpaid, 15 paid
    ...[25,26,27,28,29].map(d => entry(String(d), `2026-10-${d}T12:00:00Z`, `2026-10-${d}T20:00:00Z`)),
    entry("friday", "2026-10-30T12:00:00Z", "2026-10-30T14:00:00Z"),
  ]);
  const summary = payrollHoursSummary(input, data);
  const totals = summary.workers[0].totals;
  assert.equal(totals.excludedDriveMinutes, 45);
  assert.equal(totals.workedMinutes, 40 * 60 + 15 + 120);
  assert.equal(totals.overtimeMinutes, 135);
  const paycheck = computePaycheckWorkMinutes(data.entries, 45, input.start, input.end);
  assert.equal(totals.regularMinutes, paycheck.regularMinutes);
  assert.equal(totals.overtimeMinutes, paycheck.overtimeMinutes);
  // A smaller allowance changes the figure exactly as it changes the paycheck.
  data.people[0] = { ...person, driveTimeAllowance: 0 } as typeof person;
  assert.equal(payrollHoursSummary(input, data).workers[0].totals.overtimeMinutes, 180);
});

test("invalid, duplicate, overlapping, long, open and outside breaks are flagged without editing fixtures", () => {
  const data = fixture([
    entry("negative", "2026-11-02T21:14:26Z", "2026-11-02T19:46:00Z"),
    entry("a", "2026-11-03T12:00:00Z", "2026-11-03T14:00:00Z"),
    entry("b", "2026-11-03T12:00:00Z", "2026-11-03T14:00:00Z"),
    entry("long", "2026-11-04T00:00:00Z", "2026-11-04T18:00:00Z"),
    entry("open", "2026-11-05T12:00:00Z", null),
    { ...entry("break", "2026-11-06T12:00:00Z", "2026-11-06T14:00:00Z"), breakStartTime: new Date("2026-11-06T11:00:00Z") },
  ]);
  const before = JSON.stringify(data);
  const report = timeEntryIssues(input, data, new Date("2026-11-07T12:00:00Z"));
  const codes = (report.issues as {code:string}[]).map(i => i.code);
  for (const code of ["non_positive_duration","overlap","duplicate","long_entry","open_entry","break_outside_entry"]) assert.ok(codes.includes(code));
  assert.equal(JSON.stringify(data), before);
  assert.equal(timeEntriesDetailed(input, data).entries[0].netWorkedMinutes, null);
  assert.match(leaveAndOffDays(input, data).message, /No leave data is stored/);
  data.people[0] = { ...person, employmentType: "subcontractor" };
  assert.equal(payrollHoursSummary(input, data).workers[0].excludedFromPayroll, true);
});

test("new MCP tools advertise read-only schema without altering existing discovery", async () => {
  const server = buildServer({ id: "read-schema-only", scopes: ["admin:read"] });
  const client = new Client({ name: "read-only-test", version: "1" });
  const [a,b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const { tools } = await client.listTools();
    for (const name of ["get_time_entries_detailed","get_payroll_hours_summary","get_leave_and_off_days","get_time_entry_issues"]) {
      const tool = tools.find(t => t.name === name)!;
      assert.ok(tool);
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.deepEqual(tool.inputSchema.required, ["start","end"]);
      assert.ok(tool.inputSchema.properties?.userName);
    }
    assert.ok(tools.find(t => t.name === "list_time_entries")!.inputSchema.properties?.userId);
  } finally { await client.close(); await server.close(); }
});

test("SELECT-only MCP calls for requested range", { skip: process.env.RUN_READ_REPORTS !== "1" }, async () => {
  let snapshot: ReportData | undefined;
  if (process.env.READ_REPORT_SNAPSHOT) {
    snapshot = JSON.parse(readFileSync(process.env.READ_REPORT_SNAPSHOT, "utf8"));
    // PostgreSQL timestamp-without-timezone values represent UTC in this app.
    const utcDate = (value: string) => new Date(/[zZ]|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`);
    for (const e of snapshot!.entries) {
      e.clockInTime = utcDate(e.clockInTime as unknown as string);
      if (e.clockOutTime) e.clockOutTime = utcDate(e.clockOutTime as unknown as string);
      if (e.breakStartTime) e.breakStartTime = utcDate(e.breakStartTime as unknown as string);
    }
    for (const r of snapshot!.leave) r.createdAt = utcDate(r.createdAt as unknown as string);
  }
  const server = buildServer({ id: "read-only-no-account-created", scopes: ["admin:read"] },
    snapshot ? async () => snapshot! : undefined);
  const client = new Client({ name: "read-only-range-test", version: "1" });
  const [a,b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    for (const name of ["get_time_entries_detailed","get_payroll_hours_summary","get_leave_and_off_days","get_time_entry_issues"]) {
      const response = await client.callTool({ name, arguments: input });
      assert.notEqual(response.isError, true, JSON.stringify(response));
      const data = response.structuredContent as any;
      assert.ok(data.range);
      console.log(name, JSON.stringify({count:data.count, workers:data.workers?.length, message:data.message}));
      if (snapshot && name === "get_time_entries_detailed") assert.ok(data.count > 0);
      if (snapshot && name === "get_time_entry_issues") {
        for (const prefix of ["e4f4c900","740f03ec"])
          assert.ok(data.issues.some((i: any) => i.code === "non_positive_duration" && i.entryIds.some((id: string) => id.startsWith(prefix))));
      }
    }
  } finally { await client.close(); await server.close(); }
});
