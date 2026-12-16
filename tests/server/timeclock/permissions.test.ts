import { test } from "vitest";
import assert from "node:assert/strict";
import { canAdjustTimes } from "@shared/timeclock/permissions";
import { userRoleSchema } from "@shared/schema/timeclock";

test("only administrators and project managers can adjust times", () => {
  for (const role of ["admin", "project_manager"]) assert.equal(canAdjustTimes(role), true);
  for (const role of ["technician", "manager", "employee", "", undefined]) {
    assert.equal(canAdjustTimes(role), false);
  }
});

test("role assignment accepts Project Manager but rejects unknown privileges", () => {
  assert.equal(userRoleSchema.parse("project_manager"), "project_manager");
  assert.equal(userRoleSchema.safeParse("superadmin").success, false);
});