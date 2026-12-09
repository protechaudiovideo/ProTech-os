import { test } from "vitest";
import assert from "node:assert/strict";
import express from "express4";
import {
  applyPickupRules,
  canonicalPickupLocation,
  INVALID_PICKUP_LOCATION_CODE,
  officialPickupSpelling,
  sanitizeImportedPickups,
} from "@shared/projects/pickup-locations";
import { routeOperation } from "../../../server/projects/mcp-route-adapter";

// Mirrors the production pickup_location dropdown; the code itself reads the
// active options from the dropdown settings at write time.
const OPTIONS = ["Staples", "Locker", "On-site", "Snap One", "Home Depot", "Lowe's"];

test("matching ignores case and whitespace and returns the official spelling", () => {
  assert.equal(canonicalPickupLocation("on-site", OPTIONS), "On-site");
  assert.equal(canonicalPickupLocation("On-Site", OPTIONS), "On-site");
  assert.equal(canonicalPickupLocation("  home depot ", OPTIONS), "Home Depot");
  assert.equal(canonicalPickupLocation("LOWE'S", OPTIONS), "Lowe's");
  assert.equal(canonicalPickupLocation("Warehouse", OPTIONS), null);
  assert.equal(officialPickupSpelling("On-site", OPTIONS), "On-site");
  assert.equal(officialPickupSpelling("Locker", ["locker"]), "locker");
  assert.equal(officialPickupSpelling("On-site", []), "On-site");

  const data: Record<string, unknown> = { pickupLocation1: "on-site", pickupLocation2: " snap one " };
  assert.equal(applyPickupRules(data, OPTIONS), null);
  assert.deepEqual(data, { pickupLocation1: "On-site", pickupLocation2: "Snap One" });
});

test("unknown values are rejected with a message naming the field and options", () => {
  const data: Record<string, unknown> = { pickupLocation2: "Warehouse" };
  const error = applyPickupRules(data, OPTIONS);
  assert.ok(error);
  assert.equal(error.field, "pickupLocation2");
  assert.match(error.message, /Pickup Location 2 "Warehouse"/);
  assert.match(error.message, /Allowed options: Staples, Locker, On-site, Snap One, Home Depot, Lowe's/);
  assert.deepEqual(error.allowedOptions, OPTIONS);
});

test("empty is always accepted, including clearing a stored value", () => {
  const data: Record<string, unknown> = { pickupLocation1: "", pickupLocation2: "   " };
  assert.equal(applyPickupRules(data, OPTIONS, { pickupLocation1: "Warehouse", pickupLocation2: "Locker" }), null);
  assert.deepEqual(data, { pickupLocation1: "", pickupLocation2: "" });
  assert.equal(applyPickupRules({ pickupLocation1: "" }, []), null);
});

test("an unchanged nonstandard stored value is accepted and kept exactly as stored", () => {
  const data: Record<string, unknown> = { pickupLocation1: "warehouse", itemName: "Switch" };
  assert.equal(applyPickupRules(data, OPTIONS, { pickupLocation1: "Warehouse" }), null);
  assert.equal(data.pickupLocation1, "Warehouse");
  // Works even when the options were never loaded (no change to validate).
  const resave: Record<string, unknown> = { pickupLocation1: "Warehouse" };
  assert.equal(applyPickupRules(resave, [], { pickupLocation1: "Warehouse" }), null);
  // A different nonstandard value is still rejected.
  assert.ok(applyPickupRules({ pickupLocation1: "Garage" }, OPTIONS, { pickupLocation1: "Warehouse" }));
  // Absent fields are never touched.
  const other: Record<string, unknown> = { itemName: "Switch" };
  assert.equal(applyPickupRules(other, OPTIONS, { pickupLocation1: "Warehouse" }), null);
  assert.deepEqual(other, { itemName: "Switch" });
});

test("imports turn unknown values into empty and report them", () => {
  const data: Record<string, unknown> = { pickupLocation1: "Warehouse", pickupLocation2: "LOCKER", itemName: "TV" };
  const dropped = sanitizeImportedPickups(data, OPTIONS);
  assert.deepEqual(dropped, [{ field: "pickupLocation1", value: "Warehouse" }]);
  assert.deepEqual(data, { pickupLocation1: "", pickupLocation2: "Locker", itemName: "TV" });
});

test("MCP route adapter passes the pickup validation message through", async () => {
  const app = express();
  app.patch("/api/items/:id", (_req, res) => {
    res.status(400).json({ message: "Pickup Location 1 \"Warehouse\" is not an allowed pickup location.", code: INVALID_PICKUP_LOCATION_CODE });
  });
  app.patch("/api/other/:id", (_req, res) => {
    res.status(400).json({ message: "Some internal detail" });
  });
  await assert.rejects(
    routeOperation(app, "PATCH", "/api/items/:id")({ userId: "owner" }, { id: "1" }, {}),
    /^Error: Application operation rejected \(HTTP 400\): Pickup Location 1 "Warehouse" is not an allowed pickup location\.$/,
  );
  // Other 400 responses keep the generic message.
  await assert.rejects(
    routeOperation(app, "PATCH", "/api/other/:id")({ userId: "owner" }, { id: "1" }, {}),
    (error: Error) => error.message === "Application operation rejected (HTTP 400)",
  );
});
