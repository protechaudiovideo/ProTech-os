import assert from "node:assert/strict";
import { test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "./mcp-adapter";

// Discovery only: never call tools, authenticate accounts, or query/write data.
test("MCP tools/list advertises tracking-only subcontractor support", async () => {
  // ProTech OS: write tools are listed only to tokens with timeclock:write (the app listed them to any account).
  const server = buildServer({ id: "schema-test-only", scopes: ["admin:read", "admin:write"] });
  const client = new Client({ name: "schema-contract-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    const create = tools.find(tool => tool.name === "create_user")!;
    assert.ok(create);
    const fields = create.inputSchema.properties!;
    for (const key of ["employmentType", "loginEnabled", "vendorCompany", "hourlyRate", "endDate", "email"]) {
      assert.ok(fields[key], `create_user missing ${key}`);
    }
    // ProTech OS: bots cannot set passwords or permission roles (audit A-TCK-17).
    for (const key of ["password", "initialPassword", "role"]) assert.equal(fields[key], undefined, `create_user must not take ${key}`);
    for (const key of ["password", "initialPassword", "role"]) {
      assert.equal(tools.find(tool => tool.name === "update_user")!.inputSchema.properties![key], undefined, `update_user must not take ${key}`);
    }
    assert.deepEqual([...create.inputSchema.required!].sort(), ["displayName", "idempotencyKey", "reason"]);
    assert.ok(JSON.stringify(fields.employmentType).includes("subcontractor"));
    const update = tools.find(tool => tool.name === "update_user")!;
    for (const key of ["userId", "employmentType", "loginEnabled", "vendorCompany", "hourlyRate", "endDate"]) {
      assert.ok(update.inputSchema.properties![key], `update_user missing ${key}`);
    }
    assert.match(update.description!, /subcontractor/i);
    assert.match(tools.find(tool => tool.name === "create_time_entry")!.description!, /subcontractor/i);
    assert.ok(tools.find(tool => tool.name === "deactivate_user"));
    assert.ok(tools.find(tool => tool.name === "reactivate_user"));
    for (const name of ["list_leave", "record_leave", "set_leave_allowance", "cancel_leave"]) {
      assert.ok(tools.find(tool => tool.name === name), `Missing ${name}`);
    }
    const leave = tools.find(tool => tool.name === "record_leave")!;
    for (const field of ["userId", "leaveType", "date", "hours", "sourceEventId", "reason", "idempotencyKey"])
      assert.ok(leave.inputSchema.required?.includes(field), `${field} must be explicit`);
    assert.match(JSON.stringify(leave.inputSchema.properties!.leaveType), /sick/);
    assert.match(leave.description!, /straight-time/);
  } finally {
    await client.close();
    await server.close();
  }
});
