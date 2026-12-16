import { test } from "vitest";
import assert from "node:assert/strict";
import express from "express4";
import { routeOperation } from "../../../server/projects/mcp-route-adapter";
import { INVALID_PICKUP_LOCATION_CODE } from "@shared/projects/pickup-locations";

// Routes such as DELETE /api/items/:id answer res.status(204).send() after
// committing. The MCP adapter must report that as success, not undefined.
test("an empty 204 success is reported as { success: true } and does not throw", async () => {
  const app = express();
  let deleted = false;
  app.delete("/api/items/:id", (_req, res) => { deleted = true; res.status(204).send(); });
  app.delete("/api/ended/:id", (_req, res) => { res.status(204).end(); });
  app.post("/api/empty-string", (_req, res) => { res.status(200).send(""); });

  const result = await routeOperation(app, "DELETE", "/api/items/:id")({ userId: "owner" }, { id: "1" }, {});
  assert.equal(deleted, true);
  assert.deepEqual(result, { success: true });
  assert.doesNotThrow(() => JSON.stringify(result).length);
  assert.deepEqual(await routeOperation(app, "DELETE", "/api/ended/:id")({ userId: "owner" }, { id: "1" }, {}), { success: true });
  assert.deepEqual(await routeOperation(app, "POST", "/api/empty-string")({ userId: "owner" }, {}, {}), { success: true });
});

test("real JSON bodies and error responses are unchanged", async () => {
  const app = express();
  app.get("/api/items/:id", (_req, res) => { res.json({ id: "1", itemName: "TV" }); });
  app.get("/api/null", (_req, res) => { res.json(null); });
  app.delete("/api/fail/:id", (_req, res) => { res.status(500).json({ message: "Failed to delete item" }); });
  app.patch("/api/pickup/:id", (_req, res) => {
    res.status(400).json({ message: "Pickup Location 1 \"Garage\" is not an allowed pickup location.", code: INVALID_PICKUP_LOCATION_CODE });
  });

  assert.deepEqual(await routeOperation(app, "GET", "/api/items/:id")({ userId: "owner" }, { id: "1" }, {}), { id: "1", itemName: "TV" });
  assert.equal(await routeOperation(app, "GET", "/api/null")({ userId: "owner" }, {}, {}), null);
  await assert.rejects(routeOperation(app, "DELETE", "/api/fail/:id")({ userId: "owner" }, { id: "1" }, {}),
    (error: Error) => error.message === "Application operation rejected (HTTP 500)");
  await assert.rejects(routeOperation(app, "PATCH", "/api/pickup/:id")({ userId: "owner" }, { id: "1" }, {}),
    /^Error: Application operation rejected \(HTTP 400\): Pickup Location 1 "Garage" is not an allowed pickup location\.$/);
});
