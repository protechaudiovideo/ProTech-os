import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mcpAuditEvents } from "@shared/schema/timeclock";
import { db } from "../../../server/timeclock/db";
import { storage } from "../../../server/timeclock/storage";
import { buildServer } from "./mcp-adapter";

// Ported from the app's node:test version (t.mock → vi.spyOn).
afterEach(() => vi.restoreAllMocks());

test("MCP no longer exposes QuickBooks tools while other tools remain available", async () => {
  const audits: any[] = [];
  // All service boundaries are mocked; this SDK transport never reaches a database or provider.
  vi.spyOn(db, "insert").mockImplementation(((table: any) => ({
    values: (value: any) => {
      if (table !== mcpAuditEvents) throw new Error("Unexpected database write");
      audits.push(value);
      return Promise.resolve();
    },
  })) as any);
  vi.spyOn(storage, "getAllUsers").mockImplementation(async () => [{
    id: "tech-1", displayName: "Technician One", role: "technician", password: "TEST_PASSWORD_SECRET",
  }] as any);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    throw new Error("Unexpected provider call");
  });

  const server = buildServer({ id: "test-service-account", scopes: ["admin:read", "admin:write"] });
  const client = new Client({ name: "mcp-removal-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    const names = new Set(tools.map(tool => tool.name));
    for (const name of [
      "get_quickbooks_status",
      "list_quickbooks_employee_mappings",
      "preview_quickbooks_hours_sync",
      "sync_quickbooks_hours",
    ]) {
      assert.equal(names.has(name), false, `retired tool ${name} must not appear in tools/list`);
    }
    assert.equal([...names].some(name => /quickbooks/i.test(name)), false);
    assert.ok(names.has("list_users"), "unrelated MCP tools must remain available");

    const users = await client.callTool({ name: "list_users", arguments: {} });
    assert.equal(users.isError, undefined);
    assert.deepEqual(JSON.parse((users.content as any[])[0].text), [{
      id: "tech-1", displayName: "Technician One", role: "technician",
    }]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].toolName, "list_users");
    assert.equal(audits[0].outcome, "success");
    assert.doesNotMatch(JSON.stringify(audits), /TEST_PASSWORD_SECRET/);
  } finally {
    await client.close(); await server.close();
  }
});
