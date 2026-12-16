import { test, describe, it, beforeAll as before, afterAll as after, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { preservesScopeWording, scopeContent } from "../../../server/projects/scope-formatting";
import { isLikelyScopeHeading } from "@shared/projects/scope-formatting";

test("recognizes repeated imported section numbers as structural headings", () => {
  const source = [
    "Scope of Work – Security Camera & Alarm Upgrade",
    "1. Security Camera System",
    "Install the cameras identified in the scope.",
    "1. Alarm System Upgrade",
    "1. Materials & Infrastructure",
    "1. Outcome",
  ].join("\n");
  const formatted = [
    "**Scope of Work – Security Camera & Alarm Upgrade**",
    "**Security Camera System**",
    "- Install the cameras identified in the scope.",
    "**Alarm System Upgrade**",
    "**Materials & Infrastructure**",
    "**Outcome**",
  ].join("\n");

  assert.equal(preservesScopeWording(source, formatted), true);
  assert.equal(scopeContent(source), scopeContent(formatted));
});

test("does not discard numbered task content", () => {
  const source = "1. Confirm camera count.\n2. Test alarm inputs.";
  const formatted = "1. Confirm camera count.\n2. Test alarm inputs.";
  assert.equal(preservesScopeWording(source, formatted), true);
  assert.match(scopeContent(source), /1\. Confirm camera count/);
});

test("does not promote imperative system instructions to headings", () => {
  const lines = ["1. Install camera system", "1. Verify alarm system"];
  assert.equal(isLikelyScopeHeading(lines[0], lines), false);
  assert.equal(isLikelyScopeHeading(lines[1], lines), false);
});