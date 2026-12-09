import assert from "node:assert/strict";
import { test } from "vitest";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "./mcp-adapter";
import { paycheckOvertime, type PaycheckReadData } from "../../../server/timeclock/paycheck-read-report";
import { computeClosedBillableMinutes } from "@shared/timeclock/weekly-hours";
import { effectiveOvertime, parsePaycheckMetadata } from "@shared/timeclock/paycheck-override";
import { buildNewPaycheckCalculation } from "../../../server/timeclock/payroll-calculation";
import { payrollDateRange } from "@shared/timeclock/payroll-period";

const input = { userId: "worker", periodStart: "2026-10-25", periodEnd: "2026-11-07" };
const entry = (id: string, start: string, end: string | null, locationType = "on-site") => ({
  id, userId: "worker", clockInTime: new Date(start), clockOutTime: end ? new Date(end) : null,
  locationType, breakMinutes: 0,
}) as PaycheckReadData["entries"][number];
test("paycheck policy reuses commute rules, excludes open entries, calculates weekly OT without changing inputs", () => {
  const data: PaycheckReadData = {
    employee: { id: "worker", displayName: "Worker", employmentType: "employee", driveTimeAllowance: 45 },
    entries: [
      entry("drive", "2026-10-26T11:00Z", "2026-10-26T12:00Z", "drive"),
      entry("job", "2026-10-26T12:00Z", "2026-10-28T12:00Z"),
      entry("home", "2026-10-26T20:00Z", "2026-10-26T21:00Z", "drive"),
      entry("open", "2026-10-27T12:00Z", null),
      entry("invalid", "2026-10-28T13:00Z", "2026-10-28T12:00Z"),
      entry("dst", "2026-11-01T03:00Z", "2026-11-01T08:00Z"),
    ], paychecks: [],
  };
  const original = JSON.stringify(data);
  const result = paycheckOvertime(input, data);
  assert.equal(result.totals.regularMinutes + result.totals.overtimeMinutes, computeClosedBillableMinutes(data.entries, 45));
  assert.equal(result.totals.excludedDriveMinutes, 90);
  assert.equal(result.totals.regularMinutes, 2400);
  assert.equal(result.totals.overtimeMinutes, 810);
  assert.equal(result.weeks.reduce((n, w) => n + w.regularMinutes, 0), result.totals.regularMinutes);
  assert.equal(result.weeks.reduce((n, w) => n + w.excludedDriveMinutes, 0), 90);
  assert.deepEqual(result.excludedOpenEntryIds, ["open"]);
  assert.deepEqual(result.existingPaychecks, []);
  assert.equal(JSON.stringify(data), original);
  data.paychecks.push({ id: "override", periodStart: new Date("2026-10-25T04:00Z"),
    periodEnd: new Date("2026-11-08T04:59:59.999Z"), totalMinutes: 1, overtimeMinutes: 90, ptoMinutes: 0 });
  assert.equal(paycheckOvertime(input, data).existingPaychecks[0].matchesComputed, false);
  data.metadata = { override: { policy: "weekly-40", calculatedRegularMinutes: 2400,
    calculatedOvertimeMinutes: 810, manualOvertimeMinutes: 90 } };
  const withOverride = paycheckOvertime(input, data);
  assert.equal(withOverride.totals.overtimeMinutes, 810);
  assert.equal(withOverride.existingPaychecks[0].manualOvertimeMinutes, 90);
  assert.equal(withOverride.existingPaychecks[0].effectiveSavedOvertimeMinutes, 90);
  assert.equal(effectiveOvertime(810, 90), 90);
  assert.equal(effectiveOvertime(810, 0), 0);
  assert.equal(effectiveOvertime(810, null), 810);
  const range = payrollDateRange(input.periodStart, input.periodEnd);
  const automatic = buildNewPaycheckCalculation(data.entries, 45, range.start, range.end, 20, 480);
  assert.equal(automatic.totalMinutes, 2400);
  assert.equal(automatic.overtimeMinutes, 810);
  assert.equal(automatic.totalPay, 1365); // 800 regular + 160 leave + 405 OT
  const manual = buildNewPaycheckCalculation(data.entries, 45, range.start, range.end, 20, 480, 90);
  assert.equal(manual.calculatedOvertimeMinutes, 810);
  assert.equal(manual.overtimeMinutes, 90);
  assert.equal(manual.totalPay, 1005);
  const zero = buildNewPaycheckCalculation(data.entries, 45, range.start, range.end, 20, 480, 0);
  assert.equal(zero.overtimeMinutes, 0);
  assert.equal(zero.totalPay, 960);
  assert.throws(() => parsePaycheckMetadata('{"policy":"weekly-40","manualOvertimeMinutes":-1}'));
  assert.throws(() => paycheckOvertime({ ...input, periodEnd: "2026-02-30" }, data));
  assert.throws(() => paycheckOvertime(input, { ...data, employee: { ...data.employee, employmentType: "subcontractor" } }));
});

test("partial weeks use outside-period context, chronological allocation and Saturday/Sunday resets", () => {
  const data: PaycheckReadData = {
    employee: { id: "worker", displayName: "Worker", employmentType: "employee", driveTimeAllowance: 45 },
    entries: [
      entry("before", "2026-10-26T12:00Z", "2026-10-28T03:00Z"), // 39h before requested Thursday
      entry("thurs", "2026-10-29T12:00Z", "2026-10-29T14:00Z"), // 1 regular + 1 OT
      entry("after", "2026-10-30T12:00Z", "2026-10-30T22:00Z"), // excluded from period totals
      entry("saturday", "2026-10-31T12:00Z", "2026-10-31T13:00Z"),
      entry("sunday", "2026-11-01T12:00Z", "2026-11-01T13:00Z"),
    ], paychecks: [],
  };
  const thursday = paycheckOvertime({ ...input, periodStart: "2026-10-29", periodEnd: "2026-10-29" }, data);
  assert.equal(thursday.totals.regularMinutes, 60);
  assert.equal(thursday.totals.overtimeMinutes, 60);
  assert.equal(thursday.weeks[0].contextWorkedMinutes, 3120);
  const early = paycheckOvertime({ ...input, periodEnd: "2026-10-26" }, data);
  assert.equal(early.totals.regularMinutes, 2340);
  assert.equal(early.totals.overtimeMinutes, 0); // later hours do not retroactively reclassify earlier ones
  const boundary = paycheckOvertime({ ...input, periodStart: "2026-10-31", periodEnd: "2026-11-01" }, data);
  assert.equal(boundary.weeks[0].overtimeMinutes, 60);
  assert.equal(boundary.weeks[1].regularMinutes, 60);
  assert.equal(boundary.weeks[1].overtimeMinutes, 0);
});

test("MCP discovery and scope enforcement are read-only", async () => {
  let reads = 0;
  const server = buildServer({ id: "test", scopes: [] }, undefined, async () => { reads++; throw new Error("should not read"); });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    // ProTech OS: a bot token without timeclock:read does not see the tool at all (the app listed it and refused the call).
    const listed = await client.listTools().then(r => r.tools, () => [] as Array<{ name: string }>); // no tools at all
    assert.equal(listed.find(t => t.name === "get_paycheck_overtime"), undefined);
    assert.equal(reads, 0);
  } finally { await client.close(); await server.close(); }
  const reader = buildServer({ id: "test", scopes: ["admin:read"] }, undefined, async () => { reads++; throw new Error("should not read"); });
  const readerClient = new Client({ name: "test", version: "1" });
  const [c, d] = InMemoryTransport.createLinkedPair();
  try {
    await reader.connect(d); await readerClient.connect(c);
    const tool = (await readerClient.listTools()).tools.find(t => t.name === "get_paycheck_overtime")!;
    assert.deepEqual(tool.inputSchema.required?.sort(), ["periodEnd", "periodStart", "userId"]);
    assert.equal(tool.annotations?.readOnlyHint, true);
  } finally { await readerClient.close(); await reader.close(); }
});

test("production snapshot: Mike and existing Jean paycheck through actual MCP handler", {
  skip: !process.env.PAYCHECK_READ_SNAPSHOT,
}, async () => {
  const snap = JSON.parse(readFileSync(process.env.PAYCHECK_READ_SNAPSHOT!, "utf8"));
  for (const [userId, periodStart, periodEnd] of [
    ["b7ea0da3-8a33-4e88-a8ca-f226a3b90adc", "2026-10-25", "2026-11-07"],
    ["6f3d47d0-ed5d-480a-b720-a1527f368d9e", "2026-10-26", "2026-11-08"],
  ]) {
    const data: PaycheckReadData = {
      employee: snap.people.find((p: any) => p.id === userId),
      entries: snap.entries.filter((e: any) => e.userId === userId).map((e: any) => ({
        ...e, clockInTime: new Date(e.clockInTime), clockOutTime: e.clockOutTime ? new Date(e.clockOutTime) : null,
      })),
      paychecks: snap.paychecks.filter((p: any) => p.userId === userId).map((p: any) => ({
        ...p, periodStart: new Date(p.periodStart), periodEnd: new Date(p.periodEnd),
      })),
    };
    const before = JSON.stringify(data);
    const server = buildServer({ id: "test-read-only", scopes: ["admin:read"] }, undefined, async () => data);
    const client = new Client({ name: "snapshot-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(b); await client.connect(a);
      const response = await client.callTool({ name: "get_paycheck_overtime", arguments: { userId, periodStart, periodEnd } });
      assert.ok(!response.isError);
      const result = response.structuredContent as ReturnType<typeof paycheckOvertime>;
      assert.ok(result.totals.regularMinutes > 0);
      assert.equal(result.weeks.reduce((sum, w) => sum + w.regularMinutes, 0), result.totals.regularMinutes);
      if (userId === "6f3d47d0-ed5d-480a-b720-a1527f368d9e") {
        assert.equal(result.existingPaychecks.length, 1);
        assert.equal(result.existingPaychecks[0].matchesComputed, true);
        assert.equal(result.totals.regularMinutes, 2396);
        assert.equal(result.totals.overtimeMinutes, 0);
        assert.equal(result.existingPaychecks[0].regularMinutes, 2396);
        assert.equal(result.existingPaychecks[0].overtimeMinutes, 0);
      } else {
        assert.equal(result.workweek, "Sunday–Saturday");
        assert.equal(result.weeks.length, 2);
        assert.equal(result.weeks.find(w => w.weekStart === "2026-10-25")?.regularMinutes, 2400);
        assert.equal(result.weeks.find(w => w.weekStart === "2026-10-25")?.overtimeMinutes, 382);
        assert.equal(result.weeks.find(w => w.weekStart === "2026-11-01")?.regularMinutes, 2400);
        assert.equal(result.weeks.find(w => w.weekStart === "2026-11-01")?.overtimeMinutes, 416);
        assert.equal(result.totals.overtimeMinutes, 798);
        assert.equal(result.totals.overtimeMinutes / 60, 13.3);
      }
      console.log(JSON.stringify({ userName: result.userName, periodStart, periodEnd, weeks: result.weeks, totals: result.totals, comparison: result.existingPaychecks }));
      assert.equal(JSON.stringify(data), before);
    } finally { await client.close(); await server.close(); }
  }
});
