import assert from "node:assert/strict";
import { test } from "vitest";
import {
  computeDriveExclusionsForUser,
  type DriveTimeEntry,
} from "@shared/timeclock/drive-time";

const userId = "technician-1";

function entry(
  id: string,
  locationType: string,
  start: string,
  durationMinutes: number,
): DriveTimeEntry {
  const clockInTime = new Date(start);
  return {
    id,
    userId,
    locationType,
    clockInTime,
    clockOutTime: new Date(clockInTime.getTime() + durationMinutes * 60_000),
  };
}

test("drive after a warehouse arrival is billable before the first project", () => {
  const exclusions = computeDriveExclusionsForUser(
    [
      entry("commute", "drive", "2026-08-24T11:00:00Z", 30),
      entry("warehouse", "warehouse", "2026-08-24T11:30:00Z", 20),
      entry("to-project", "drive", "2026-08-24T11:50:00Z", 25),
      entry("project", "on-site", "2026-08-24T12:15:00Z", 120),
    ],
    45,
  );

  assert.equal(exclusions.get("commute"), 30);
  assert.equal(exclusions.get("to-project"), undefined);
});

test("warehouse-only days exclude only drive before warehouse arrival", () => {
  const exclusions = computeDriveExclusionsForUser(
    [
      entry("commute", "drive", "2026-08-24T11:00:00Z", 60),
      entry("warehouse", "warehouse", "2026-08-24T12:00:00Z", 30),
      entry("after-warehouse", "drive", "2026-08-24T12:30:00Z", 20),
    ],
    45,
  );

  assert.equal(exclusions.get("commute"), 45);
  assert.equal(exclusions.get("after-warehouse"), undefined);
});

test("remote work does not end the morning commute bucket", () => {
  const exclusions = computeDriveExclusionsForUser(
    [
      entry("first-drive", "drive", "2026-08-24T11:00:00Z", 20),
      entry("remote", "remote", "2026-08-24T11:20:00Z", 15),
      entry("second-drive", "drive", "2026-08-24T11:35:00Z", 30),
      entry("project", "service-call", "2026-08-24T12:05:00Z", 60),
    ],
    45,
  );

  assert.equal(exclusions.get("first-drive"), 20);
  assert.equal(exclusions.get("second-drive"), 25);
});

test("evening commute after the last project remains excluded", () => {
  const exclusions = computeDriveExclusionsForUser(
    [
      entry("project", "consultation", "2026-08-24T17:00:00Z", 60),
      entry("home", "drive", "2026-08-24T18:00:00Z", 55),
    ],
    45,
  );

  assert.equal(exclusions.get("home"), 45);
});

test("warehouse closes morning commute while evening commute stays unchanged", () => {
  const exclusions = computeDriveExclusionsForUser(
    [
      entry("morning", "drive", "2026-08-24T11:00:00Z", 35),
      entry("warehouse", "warehouse", "2026-08-24T11:35:00Z", 20),
      entry("to-project", "drive", "2026-08-24T11:55:00Z", 25),
      entry("project", "on-site", "2026-08-24T12:20:00Z", 180),
      entry("evening", "drive", "2026-08-24T15:20:00Z", 50),
    ],
    45,
  );

  assert.equal(exclusions.get("morning"), 35);
  assert.equal(exclusions.get("to-project"), undefined);
  assert.equal(exclusions.get("evening"), 45);
});