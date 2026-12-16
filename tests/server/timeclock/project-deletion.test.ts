import assert from "node:assert/strict";
import { test } from "vitest";
import type { Request, Response } from "express4";
import { createDeleteProjectHandler, type ProjectDeletionResult } from "../../../server/timeclock/project-deletion";

async function run(role: string | null, result: ProjectDeletionResult | Error = "deleted") {
  let status = 200;
  let body: any;
  const deletedIds: string[] = [];
  const handler = createDeleteProjectHandler({
    async getCurrentUser() { return role ? { role } : null; },
    async deleteProject(id) {
      deletedIds.push(id);
      if (result instanceof Error) throw result;
      return result;
    },
  });
  const response = {
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; },
  };
  await handler({ params: { id: "test-project" } } as unknown as Request, response as Response, () => {});
  return { status, body, deletedIds };
}

test("project deletion requires admin and never calls storage for unauthorized roles", async () => {
  for (const role of [null, "technician", "manager", "project_manager"]) {
    const result = await run(role);
    assert.equal(result.status, role ? 403 : 401);
    assert.deepEqual(result.deletedIds, []);
  }
});

test("admin can delete an unused project", async () => {
  const result = await run("admin");
  assert.equal(result.status, 200);
  assert.deepEqual(result.deletedIds, ["test-project"]);
});

test("projects with time history return a conflict with archive guidance", async () => {
  const result = await run("admin", "in-use");
  assert.equal(result.status, 409);
  assert.match(result.body.message, /Archive it instead/);
});

test("missing projects return 404", async () => {
  assert.equal((await run("admin", "not-found")).status, 404);
});

test("database errors do not report success or expose internal details", async () => {
  const result = await run("admin", new Error("private database detail"));
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, { message: "Failed to delete project" });
});