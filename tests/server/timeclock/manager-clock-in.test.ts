import assert from "node:assert/strict";
import { test } from "vitest";
import { clockInSchema, submitClockInRequestSchema, switchTimeEntrySchema } from "@shared/schema/timeclock";
import type { TimeEntry, User } from "@shared/schema/timeclock";
import { managerClockInError, managerClockInRequestError, MANAGER_REMOTE_CLOCK_IN_MESSAGE } from "../../../server/timeclock/manager-clock-in";
import { orchestrateTimeEntrySwitch } from "../../../server/timeclock/storage";

const roles = ["manager", "project_manager", "admin", "technician"];
const locations = ["remote", "warehouse", "on-site", "service-call", "consultation", "drive"];

test("all three clock-in inputs restrict only the exact manager role to remote", () => {
  const inputs = [
    (locationType: string) => clockInSchema.parse({ locationType }),
    (locationType: string) => switchTimeEntrySchema.parse({ currentEntryId: "current", locationType }),
    (locationType: string) => submitClockInRequestSchema.parse({
      requestedClockInTime: "2025-01-01T10:00:00Z", locationType,
    }),
  ];
  for (const parse of inputs) {
    for (const role of roles) {
      for (const location of locations) {
        const data = parse(location);
        assert.equal(managerClockInError(role, data.locationType),
          role === "manager" && location !== "remote" ? MANAGER_REMOTE_CLOCK_IN_MESSAGE : null,
          `${role} clock-in at ${location}`);
      }
    }
  }
});

test("rejected manager switch never closes the active shift or creates the target entry", async () => {
  let closes = 0;
  let creates = 0;
  const switchEntry = async (role: string, locationType: "remote" | "warehouse") => {
    const input = switchTimeEntrySchema.parse({ currentEntryId: "current", locationType });
    const error = managerClockInError(role, input.locationType);
    if (error) return { status: 403, message: error };
    await orchestrateTimeEntrySwitch({
      async lockCurrentEntry() {
        return {
          id: "current", userId: "manager-1", clockInTime: new Date("2025-01-01T10:00:00Z"),
          clockOutTime: null, locationType: "remote", projectId: null, notes: null,
          breakMinutes: 0, breakStartTime: null, isManual: false, latitude: null,
          longitude: null, address: null,
        } satisfies TimeEntry;
      },
      async closeCurrentEntry(_id, data) {
        closes++;
        return { id: "current", ...data } as TimeEntry;
      },
      async createTargetEntry(data) {
        creates++;
        return { id: "next", ...data } as TimeEntry;
      },
    }, "manager-1", "current", { locationType: input.locationType });
    return { status: 200 };
  };
  assert.deepEqual(await switchEntry("manager", "warehouse"), {
    status: 403, message: MANAGER_REMOTE_CLOCK_IN_MESSAGE,
  });
  assert.equal(closes, 0);
  assert.equal(creates, 0);
  assert.deepEqual(await switchEntry("manager", "remote"), { status: 200 });
  assert.equal(closes, 1);
  assert.equal(creates, 1);
});

test("approval guard rejects legacy non-remote manager requests before any entry mutation", async () => {
  const requester = { id: "manager-1", role: "manager", isActive: true } as User;
  const getUser = async (_id: string) => requester;
  let entryLookups = 0;
  const getTimeEntry = async (_id: string) => {
    entryLookups++;
    return { userId: "manager-1", locationType: "warehouse" } as TimeEntry;
  };

  assert.equal(await managerClockInRequestError(
    { userId: requester.id, locationType: "warehouse", timeEntryId: null }, getUser, getTimeEntry,
  ), MANAGER_REMOTE_CLOCK_IN_MESSAGE);
  assert.equal(entryLookups, 0);
  assert.equal(await managerClockInRequestError(
    { userId: requester.id, locationType: "remote", timeEntryId: "existing" }, getUser, getTimeEntry,
  ), MANAGER_REMOTE_CLOCK_IN_MESSAGE);
  assert.equal(entryLookups, 1);
  assert.equal(await managerClockInRequestError(
    { userId: requester.id, locationType: "remote", timeEntryId: null }, getUser, getTimeEntry,
  ), null);
  assert.equal(await managerClockInRequestError(
    { userId: requester.id, locationType: "remote", timeEntryId: "other" }, getUser,
    async () => ({ userId: "other", locationType: "remote" }) as TimeEntry,
  ), "Managers can only request changes to their own time entries");
  for (const role of ["admin", "project_manager", "technician"]) {
    assert.equal(await managerClockInRequestError(
      { userId: requester.id, locationType: "warehouse", timeEntryId: "existing" },
      async () => ({ ...requester, role } as User), getTimeEntry,
    ), null);
  }
  assert.equal(entryLookups, 1);
});