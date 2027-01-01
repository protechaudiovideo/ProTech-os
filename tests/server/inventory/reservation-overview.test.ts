import express from "express";
import request from "supertest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { AccessLevel } from "@shared/modules";
import { errorHandler } from "../../../server/lib/http";
import { inventoryRoutes } from "../../../server/inventory";

const { execute, registerRoutes } = vi.hoisted(() => ({ execute: vi.fn(), registerRoutes: vi.fn() }));
vi.mock("../../../server/inventory/db", () => ({ db: { execute } }));
vi.mock("../../../server/inventory/routes", () => ({ registerRoutes }));

const path = "/api/inventory/reservation-overview";
function client(projects: AccessLevel = "view", scopes?: string[], inventory: AccessLevel = "view") {
  const app = express();
  app.use((req, _res, next) => {
    req.principal = {
      userId: "viewer", name: "Viewer", email: "viewer@example.test", roleId: "view", roleName: "Viewer",
      isAdmin: false, access: { inventory, projects }, via: scopes ? "token" : "session", scopes,
    };
    next();
  });
  app.use("/api/inventory", inventoryRoutes());
  app.use(errorHandler);
  return request(app);
}

const dialect = new PgDialect();
const queries = () => execute.mock.calls.map(([query]) => dialect.sqlToQuery(query as SQL));
const row = {
  id: "folder", name: "Oak", location_id: "projects", location_slug: "projects", slug: "oak",
  project_id: null, project_name: null, line_count: "1", unit_count: "3", unknown_count: "0",
};
beforeEach(() => { execute.mockReset(); registerRoutes.mockReset(); });

describe("Inventory reservation overview", () => {
  it("checks both module permissions and token scopes, without initializing the legacy app", async () => {
    await client("view", undefined, "none").get(path).expect(403);
    await client("none").get(path + "?projectId=a").expect(403);
    await client("view", ["inventory:read"]).get(path + "?projectId=a").expect(403);
    await client("view", ["projects:read"]).get(path).expect(403);
    await client().get(path + "?projectId=a&projectId=b").expect(400);
    await client("manage", undefined, "manage").post(path).expect(405);
    expect(execute).not.toHaveBeenCalled();
    expect(registerRoutes).not.toHaveBeenCalled();
  });

  it("keeps physical holdings visible without reading project data for an Inventory-only viewer", async () => {
    execute.mockResolvedValueOnce({ rows: [row] });
    const { body } = await client("none").get(path).expect(200);
    expect(body).toMatchObject({ connected: false, pending: [], folders: [{ unitCount: 3, links: [] }] });
    expect(queries()).toHaveLength(1);
    expect(queries()[0]!.sql).not.toContain("projects.");
  });

  it("does not attach a job when the integration is disabled", async () => {
    execute.mockResolvedValueOnce({ rows: [] });
    const { body } = await client().get(path + "?projectId=a").expect(200);
    expect(body).toEqual({ connected: false, folders: [], pending: [] });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("separates duplicate names, manual holds, empty folders and items still to pull", async () => {
    execute.mockResolvedValueOnce({ rows: [{}] }).mockResolvedValueOnce({ rows: [
      { ...row, project_id: "a", project_name: "Oak" },
      { ...row, project_id: "b", project_name: "Oak" },
      { ...row, unknown_count: "1" },
      { ...row, id: "empty", line_count: "0", unit_count: "0" },
    ] }).mockResolvedValueOnce({ rows: [
      { id: "x", project_id: "a", project_name: "Oak", item_name: "Switch", qty: 2, inventory_item_id: "stock" },
    ] }).mockResolvedValueOnce({ rows: [{projectId:"a",projectName:"Oak",reserved:1,pulled:2}] })
      .mockResolvedValue({ rows: [] });
    const { body } = await client().get(path).expect(200);
    expect(body.roomStock).toEqual([{projectId:"a",projectName:"Oak",reserved:1,pulled:2}]);
    expect(body.folders).toMatchObject([
      { id: "folder", unitCount: 9, lineCount: 3, unknownCount: 1, links: [{ projectId: "a" }, { projectId: "b" }] },
      { id: "empty", unitCount: 0, lineCount: 0, links: [] },
    ]);
    expect(body.pending).toEqual([{ projectId: "a", projectName: "Oak", projectItemId: "x", itemName: "Switch", quantity: 2 }]);
    expect(queries()[1]!.sql).toContain("line.id = i.source_item_id");
    expect(queries()[1]!.sql).toContain("p.id = line.project_id");
    for (const q of queries()) expect(q.sql.trim()).toMatch(/^select /i);
    expect(registerRoutes).not.toHaveBeenCalled();
  });

  it("limits both queries to the selected project ID even when folder names collide", async () => {
    execute.mockResolvedValueOnce({ rows: [{}] }).mockResolvedValue({ rows: [] });
    await client().get(path + "?projectId=job-2").expect(200);
    const [, folders, pending] = queries();
    expect(folders!.sql).toContain("and p.id = $1");
    expect(pending!.sql).toContain("and i.project_id = $1");
    expect(folders!.params).toEqual(["job-2"]);
    expect(pending!.params).toEqual(["job-2"]);
  });
});
