import assert from "node:assert/strict";
import { test } from "vitest";
import { switchTimeEntrySchema } from "@shared/schema/timeclock";
import {
  appendTimeEntryNotes,
  orchestrateTimeEntrySwitch,
  SwitchTimeEntryConflictError,
} from "../../../server/timeclock/storage";
import type { InsertTimeEntry, TimeEntry } from "@shared/schema/timeclock";

test("switch input requires a current entry and validates GPS as a pair", () => {
  assert.equal(switchTimeEntrySchema.safeParse({
    locationType: "remote",
  }).success, false);

  assert.equal(switchTimeEntrySchema.safeParse({
    currentEntryId: "entry-1",
    locationType: "remote",
    latitude: 0,
    longitude: 0,
  }).success, true);

  assert.equal(switchTimeEntrySchema.safeParse({
    currentEntryId: "entry-1",
    locationType: "remote",
    latitude: 40,
  }).success, false);
});

test("switch input rejects out-of-range GPS coordinates", () => {
  assert.equal(switchTimeEntrySchema.safeParse({
    currentEntryId: "entry-1",
    locationType: "remote",
    latitude: 91,
    longitude: 0,
  }).success, false);

  assert.equal(switchTimeEntrySchema.safeParse({
    currentEntryId: "entry-1",
    locationType: "remote",
    latitude: 0,
    longitude: -181,
  }).success, false);
});

test("closing notes preserve the original and append the supplied note", () => {
  assert.equal(appendTimeEntryNotes("Original note", "Closing note"), "Original note\nClosing note");
  assert.equal(appendTimeEntryNotes("Original note"), "Original note");
  assert.equal(appendTimeEntryNotes(null, "Closing note"), "Closing note");
});

test("repeated concurrent switches close and create exactly once", async () => {
  const switchedAt = new Date("2025-01-01T12:00:00.000Z");
  let current: TimeEntry = {
    id: "current",
    userId: "user-1",
    clockInTime: new Date("2025-01-01T10:00:00.000Z"),
    clockOutTime: null,
    locationType: "warehouse",
    projectId: null,
    notes: "Original",
    breakMinutes: 5,
    breakStartTime: new Date("2025-01-01T11:50:00.000Z"),
    isManual: false,
    latitude: null,
    longitude: null,
    address: null,
  };
  const created: TimeEntry[] = [];
  let transactionQueue = Promise.resolve();

  const transact = <T>(callback: () => Promise<T>): Promise<T> => {
    const result = transactionQueue.then(callback);
    transactionQueue = result.then(() => undefined, () => undefined);
    return result;
  };
  const attempt = () => transact(() => orchestrateTimeEntrySwitch({
    async lockCurrentEntry() {
      return current;
    },
    async closeCurrentEntry(_id, data) {
      current = { ...current, ...data };
      return current;
    },
    async createTargetEntry(data: InsertTimeEntry) {
      const entry = { id: `new-${created.length + 1}`, ...data } as TimeEntry;
      created.push(entry);
      return entry;
    },
  }, "user-1", "current", {
    locationType: "remote",
    latitude: 0,
    longitude: 0,
  }, "Closing", switchedAt));

  const results = await Promise.allSettled(Array.from({ length: 20 }, attempt));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.filter(
    result => result.status === "rejected" && result.reason instanceof SwitchTimeEntryConflictError,
  ).length, 19);
  assert.equal(created.length, 1);
  assert.equal(current.notes, "Original\nClosing");
  assert.equal(current.clockOutTime, switchedAt);
  assert.equal(current.breakMinutes, 15);
  assert.equal(current.breakStartTime, null);
  assert.equal(created[0].clockInTime, switchedAt);
  assert.equal(created[0].latitude, 0);
  assert.equal(created[0].longitude, 0);
});