// Test adapter for the app's MCP tests: the app's tests built its own MCP server (buildServer). In ProTech OS
// the tools are registered once as timeclock_<name> on the ProTech OS endpoint (server/timeclock/tools.ts);
// this builds an in-memory MCP server from exactly those registered tools for a bot token with the given
// scopes ("admin:read" → timeclock:read, "admin:write" → timeclock:write) and lists them under the app's names.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { visibleTools } from "../../../server/platform/mcp";
import type { Principal } from "../../../server/access/permissions";
import { timeclockToolData } from "../../../server/timeclock/tools";
import { db } from "../../../server/timeclock/db";
import { loadReportData } from "../../../server/timeclock/payroll-read-reports";
import { loadPaycheckReadData } from "../../../server/timeclock/paycheck-read-report";

export function principalFor(account: { id: string; scopes: string[] }, level: "manage" | "edit" = "manage"): Principal {
  return {
    userId: "00000000-0000-0000-0000-000000000000", name: "GrokBot", email: "grokbot@example.com", roleId: "role",
    roleName: "Bot", isAdmin: false, access: { timeclock: level }, via: "token", tokenName: "GrokBot", tokenId: account.id,
    scopes: account.scopes.map((s) => s === "admin:read" ? "timeclock:read" : s === "admin:write" ? "timeclock:write" : s),
  };
}

export function buildServer(
  account: { id: string; scopes: string[] },
  readReportData: typeof loadReportData = loadReportData,
  readPaycheckData: typeof loadPaycheckReadData = loadPaycheckReadData,
) {
  timeclockToolData.loadReportData = readReportData;
  timeclockToolData.loadPaycheckReadData = readPaycheckData;
  const principal = principalFor(account);
  const server = new McpServer({ name: "timetrack-pro", version: "1.3.0" });
  for (const t of visibleTools(principal).filter((tool) => tool.module === "timeclock")) {
    server.registerTool(t.name.replace(/^timeclock_/, ""), { description: t.description, inputSchema: t.input, annotations: { readOnlyHint: t.access === "read" } }, async (args: unknown) => {
      try {
        const parsed = z.object(t.input).parse(args ?? {});
        const result = await t.handler(parsed, { db, principal, req: {} as never });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
          ...(result && typeof result === "object" && !Array.isArray(result) ? { structuredContent: result as Record<string, unknown> } : {}),
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] };
      }
    });
  }
  return server;
}
