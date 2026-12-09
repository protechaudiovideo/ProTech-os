// The Replit app ran these two as plain scripts (npx tsx tests/<name>.test.ts): they assert at import time.
import { test } from "vitest";

test("no automatic placeholder items (Ben 12/7)", async () => {
  await import("./no-auto-items.script");
});

test("scope blocks", async () => {
  await import("./scope-blocks.script");
});
