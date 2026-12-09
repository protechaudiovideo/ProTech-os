import { test, describe, it, beforeAll as before, afterAll as after, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { projectRouteFixtures } from "../../../server/projects/test-utils/project-route-fixtures";

test("actual project create/get/update callbacks preserve the three existing contact fields", async () => {
  const { handlers } = projectRouteFixtures();
  async function invoke(method: string, path: string, body = {}, id?: string) {
    let status = 200;
    let data: any;
    const res: any = { status(code: number) { status = code; return res; }, json(value: any) { data = value; return res; } };
    await handlers.get(`${method} ${path}`)!({ body, params: { id }, user: { claims: { sub: "fixture-user" } } }, res);
    return { status, data };
  }
  const contact = { clientName: "Fixture Contact", clientPhone: "+1 (202) 555-0101 ext 5", clientEmail: "fixture@example.invalid" };
  const created = await invoke("post", "/api/projects", { name: "Fixture project", ...contact, notes: "unchanged" });
  assert.equal(created.status, 201);
  for (const [key, value] of Object.entries(contact)) assert.equal(created.data[key], value);
  const id = created.data.id;
  const read = await invoke("get", "/api/projects/:id", {}, id);
  for (const [key, value] of Object.entries(contact)) assert.equal(read.data[key], value);
  const updated = await invoke("patch", "/api/projects/:id", { clientPhone: "555-0102", clientEmail: "new@example.invalid" }, id);
  assert.equal(updated.data.clientName, contact.clientName);
  assert.equal(updated.data.clientPhone, "555-0102");
  assert.equal(updated.data.clientEmail, "new@example.invalid");
  assert.equal(updated.data.notes, "unchanged");
  assert.equal(updated.data.status, "Active");
  const cleared = await invoke("patch", "/api/projects/:id", { clientName: null, clientPhone: null, clientEmail: null }, id);
  for (const key of Object.keys(contact)) assert.equal(cleared.data[key], null);
  const optional = await invoke("post", "/api/projects", { name: "No contact fixture" });
  for (const key of Object.keys(contact)) assert.equal(optional.data[key], null);
  for (const [key, max] of [["clientName", 255], ["clientPhone", 50], ["clientEmail", 255]] as const) {
    for (const value of [12, "x".repeat(max + 1)]) {
      assert.equal((await invoke("post", "/api/projects", { name: "Invalid fixture", [key]: value })).status, 400);
      assert.equal((await invoke("patch", "/api/projects/:id", { [key]: value }, id)).status, 400);
    }
  }
  assert.equal((await invoke("patch", "/api/projects/:id", { clientPhone: "valid" }, "missing")).status, 404);
});
