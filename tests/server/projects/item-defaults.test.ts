import { test } from "vitest";
import assert from "node:assert/strict";
import { withPickupDefault } from "@shared/projects/item-defaults";

test("Couriered creation and transitions default to the official On-site", () => {
  assert.equal(withPickupDefault({ lastUpdatedStatus1: "Couriered" }).pickupLocation1, "On-site");
  assert.equal(withPickupDefault({ lastUpdatedStatus1: "COURIERED", pickupLocation1: "" }, "Ordered").pickupLocation1, "On-site");
  assert.equal(withPickupDefault({ lastUpdatedStatus1: "Couriered" }, "Ordered", "").pickupLocation1, "On-site");
  assert.equal(withPickupDefault({ lastUpdatedStatus1: "Couriered" }, "Ordered", null).pickupLocation1, "On-site");
});

test("auto-fill only when Pickup 1 is empty; never overwrites", () => {
  // A value sent with the update wins.
  assert.equal(withPickupDefault({ lastUpdatedStatus1: "Couriered", pickupLocation1: "Staples" }, "Ordered").pickupLocation1, "Staples");
  // A stored value is kept: no pickupLocation1 is added to the update.
  const kept = withPickupDefault({ lastUpdatedStatus1: "Couriered" }, "Ordered", "Locker");
  assert.equal("pickupLocation1" in kept, false);
  const legacy = withPickupDefault({ lastUpdatedStatus1: "Couriered" }, "Ordered", "Warehouse");
  assert.equal("pickupLocation1" in legacy, false);
});

test("unrelated edits and repeated Couriered saves remain intact", () => {
  assert.equal(withPickupDefault({ pickupLocation1: "Locker" }, "Couriered").pickupLocation1, "Locker");
  assert.equal(withPickupDefault({ lastUpdatedStatus1: "Couriered", pickupLocation1: "" }, "Couriered").pickupLocation1, "");
  assert.equal(withPickupDefault({ lastUpdatedStatus1: "Ordered", pickupLocation1: "" }).pickupLocation1, "");
});
