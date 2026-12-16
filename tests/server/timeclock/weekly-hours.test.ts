import assert from "node:assert/strict";
import { test } from "vitest";
import {
  computeCurrentWeeklyBillableMinutes,
  getNewYorkWeekRange,
} from "@shared/timeclock/weekly-hours";

test("uses Monday through Sunday boundaries in New York", () => {
  const winter = getNewYorkWeekRange(new Date("2026-01-07T17:00:00Z"));
  assert.equal(winter.weekKey, "2026-01-05");
  assert.equal(winter.start.toISOString(), "2026-01-05T05:00:00.000Z");
  assert.equal(winter.end.toISOString(), "2026-01-12T05:00:00.000Z");

  const summer = getNewYorkWeekRange(new Date("2026-07-08T17:00:00Z"));
  assert.equal(summer.weekKey, "2026-07-06");
  assert.equal(summer.start.toISOString(), "2026-07-06T04:00:00.000Z");
  assert.equal(summer.end.toISOString(), "2026-07-13T04:00:00.000Z");
});

test("counts an active entry through the current time", () => {
  const now = new Date("2026-07-06T17:00:00Z");
  const minutes = computeCurrentWeeklyBillableMinutes(
    [
      {
        id: "active",
        userId: "tech",
        clockInTime: "2026-07-06T13:00:00Z",
        clockOutTime: null,
        locationType: "warehouse",
        breakMinutes: 30,
      },
    ],
    45,
    now,
  );

  assert.equal(minutes, 210);
});

test("does not count an unresolved active drive as billable", () => {
  const now = new Date("2026-07-06T14:00:00Z");
  const minutes = computeCurrentWeeklyBillableMinutes(
    [
      {
        id: "active-drive",
        userId: "tech",
        clockInTime: "2026-07-06T13:00:00Z",
        clockOutTime: null,
        locationType: "drive",
      },
    ],
    45,
    now,
  );

  assert.equal(minutes, 0);
});

test("counts active drive after warehouse before the first project", () => {
  const now = new Date("2026-07-06T15:00:00Z");
  const minutes = computeCurrentWeeklyBillableMinutes(
    [
      {
        id: "warehouse",
        userId: "tech",
        clockInTime: "2026-07-06T13:00:00Z",
        clockOutTime: "2026-07-06T14:00:00Z",
        locationType: "warehouse",
      },
      {
        id: "active-drive",
        userId: "tech",
        clockInTime: "2026-07-06T14:00:00Z",
        clockOutTime: null,
        locationType: "drive",
      },
    ],
    45,
    now,
  );

  assert.equal(minutes, 120);
});

test("subtracts elapsed time from an active break", () => {
  const now = new Date("2026-07-06T17:00:00Z");
  const minutes = computeCurrentWeeklyBillableMinutes(
    [
      {
        id: "active",
        userId: "tech",
        clockInTime: "2026-07-06T13:00:00Z",
        clockOutTime: null,
        locationType: "warehouse",
        breakMinutes: 15,
        breakStartTime: "2026-07-06T16:30:00Z",
      },
    ],
    45,
    now,
  );

  assert.equal(minutes, 195);
});

test("subtracts configured commute drive exclusions", () => {
  const minutes = computeCurrentWeeklyBillableMinutes(
    [
      {
        id: "commute",
        userId: "tech",
        clockInTime: "2026-07-06T12:00:00Z",
        clockOutTime: "2026-07-06T13:00:00Z",
        locationType: "drive",
      },
      {
        id: "warehouse",
        userId: "tech",
        clockInTime: "2026-07-06T13:00:00Z",
        clockOutTime: "2026-07-06T17:00:00Z",
        locationType: "warehouse",
      },
    ],
    45,
  );

  assert.equal(minutes, 255);
});