import assert from "node:assert/strict";
import { test } from "vitest";
import { getNextPayrollPeriod, getAnchoredPayrollPeriod, getPayrollWeekRange, getNormalizedPayrollPeriod, getPayrollDateKey, payrollDateRange } from "@shared/timeclock/payroll-period";

test("QuickBooks anchor defines current and next Sunday–Saturday biweekly periods", () => {
  const period = getAnchoredPayrollPeriod(new Date("2026-11-07T17:00:00Z"));
  assert.equal(period.start.toISOString(), "2026-10-25T04:00:00.000Z");
  assert.equal(period.end.toISOString(), "2026-11-08T04:59:59.999Z");
  const next = getNextPayrollPeriod(period.end);
  assert.equal(next.start.toISOString(), "2026-11-08T05:00:00.000Z");
  assert.equal(getPayrollDateKey(next.end), "2026-11-21");
  assert.equal(getPayrollDateKey(getNextPayrollPeriod(next.end).start), "2026-11-22");
  assert.equal(getPayrollDateKey(getAnchoredPayrollPeriod(new Date("2026-10-24T17:00Z")).start), "2026-10-11");
  // A legacy Sunday-ended record overlaps the new anchor; the existing write guard
  // refuses it rather than silently skipping a whole period or rewriting history.
  assert.equal(getPayrollDateKey(getNextPayrollPeriod(new Date("2026-11-09T04:59:59.999Z")).start), "2026-11-08");
  assert.equal(getPayrollWeekRange(new Date("2026-11-01T04:00Z")).weekKey, "2026-11-01");
  assert.equal(getPayrollWeekRange(new Date("2026-11-01T03:59Z")).weekKey, "2026-10-25");
});

test("host timezone cannot alter payroll dates or DST boundaries", () => {
  const original = process.env.TZ;
  try {
    for (const timezone of ["UTC", "America/Los_Angeles", "Asia/Tokyo"]) {
      process.env.TZ = timezone;
      const spring = payrollDateRange("2026-03-02", "2026-03-15");
      assert.equal(spring.start.toISOString(), "2026-03-02T05:00:00.000Z");
      assert.equal(spring.end.toISOString(), "2026-03-16T03:59:59.999Z");
      const fall = payrollDateRange("2026-10-26", "2026-11-08");
      assert.equal(fall.start.toISOString(), "2026-10-26T04:00:00.000Z");
      assert.equal(fall.end.toISOString(), "2026-11-09T04:59:59.999Z");
      assert.deepEqual(getNormalizedPayrollPeriod(new Date("2026-11-06T23:59:59.999Z")), fall);
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test("date keys are ET and date-only ranges reject malformed, reversed, or unbounded dates", () => {
  assert.equal(getPayrollDateKey("2026-09-28T03:59:59.999Z"), "2026-09-27");
  assert.equal(getPayrollDateKey("2026-09-14"), "2026-09-14");
  for (const [start, end] of [
    ["2026-02-30", "2026-03-01"], ["2026-09-15", "2026-09-14"],
    ["2026-09-14T00:00:00Z", "2026-09-27"], ["2025-01-01", "2026-09-27"],
  ]) assert.throws(() => payrollDateRange(start, end));
});