// The Inventory app's MCP tools on the one ProTech OS MCP endpoint (plan §5), named inventory_<tool>. Read
// tools need inventory:read, the rest inventory:write, and the token's user needs the Inventory level (the
// app's own role checks still apply: viewer, technician, admin). The user-management tools are not carried
// over: people are managed in ProTech OS (Admin → Users).
import type { ZodObject, ZodRawShape } from "zod";
import { registerTool } from "../platform/mcp";
import { canUseTool, inventoryTools } from "./mcp/tools";
import { callInventoryTool } from "./mcp/bridge";
import { asCaller } from "./index";
import { roleFor } from "./protech-auth";
import "./extra-tools";

const DROPPED = new Set(["list_users", "create_user", "update_user", "delete_user"]);

for (const tool of inventoryTools) {
  if (DROPPED.has(tool.name)) continue;
  registerTool({
    name: `inventory_${tool.name}`,
    module: "inventory",
    access: tool.readOnly ? "read" : "write",
    description: `${tool.description}${tool.admin ? " Requires Inventory manage." : ""}`,
    // The Projects webhook checks its service key, not the caller's Inventory role.
    // Apply the same admin policy at discovery and invocation before any bridge call.
    permitted: principal => canUseTool(tool, roleFor(principal.access.inventory)),
    strictInput: ["send_test_reserved_conflict_alert", "sync_project_item", "set_catalog_link"].includes(tool.name),
    input: (tool.schema as unknown as ZodObject<ZodRawShape>).shape,
    async handler(args, { principal }) {
      const parsed = tool.schema.parse(args) as Record<string, unknown>;
      return asCaller(principal, (bearer) => callInventoryTool(tool, parsed, bearer));
    },
  });
}
