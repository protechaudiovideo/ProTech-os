import assert from "node:assert/strict";
import { test } from "vitest";
import { createMcpToken, hashMcpToken, redactForMcp } from "../../../server/timeclock/admin-services";

test("MCP tokens are high entropy and only their hash is persisted", () => {
  const first = createMcpToken();
  const second = createMcpToken();
  assert.notEqual(first.token, second.token);
  assert.match(first.token, /^ttmcp_[A-Za-z0-9_-]{40,}$/);
  assert.equal(first.hash, hashMcpToken(first.token));
  assert.notEqual(first.hash, first.token);
  assert.equal(first.prefix, first.token.slice(0, 12));
});

test("MCP redaction recursively removes credentials, passwords, and precise coordinates", () => {
  const redacted = redactForMcp({
    tokenHash: "hash",
    confirmationToken: "confirmation",
    nested: { password: "secret", accessToken: "oauth", latitude: 1, longitude: 2, safe: "ok" },
  });
  assert.deepEqual(redacted, { nested: { safe: "ok" } });
});