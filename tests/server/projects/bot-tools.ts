// Helpers for the ported Projects tests that called the app's own MCP server: in ProTech OS the same tools
// are projects_<name> on the one MCP endpoint (/mcp), reached with a ProTech OS bot token.
import { rmdir } from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { app, createUser, loggedIn } from "../helpers";

let made = 0;

/** A bot user (Project Manager: Projects manage → the app's admin role) and a function that mints its tokens. */
export async function botTokens(name = "Test Technician", role = "project_manager") {
  made++;
  const adminEmail = `tokens-admin-${made}@example.com`;
  await createUser({ email: adminEmail, role: "admin" });
  const bot = await createUser({ email: `bot-${made}@example.com`, role, name });
  const admin = await loggedIn(adminEmail);
  const mint = async (scopes: string[]) => {
    const res = await admin.post("/api/admin/tokens").send({ name: "Projects test", userId: bot.id, scopes });
    if (res.status !== 201) throw new Error(`token mint failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.token as string;
  };
  return { bot, mint };
}

export type ToolResult = { isError: boolean; text: string; json: any };

/** tools/call over the ProTech OS MCP endpoint, as an MCP client would send it. */
export async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const res = await request(app).post("/mcp")
    .set("Authorization", `Bearer ${token}`)
    .set("Accept", "application/json, text/event-stream")
    .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: `projects_${name}`, arguments: args } });
  if (res.status !== 200) throw new Error(`MCP HTTP ${res.status}: ${res.text}`);
  if (res.body.error) return { isError: true, text: String(res.body.error.message), json: undefined };
  const text = String(res.body.result?.content?.[0]?.text ?? "");
  const isError = res.body.result?.isError === true;
  let json: any;
  if (!isError) { try { json = JSON.parse(text); } catch { json = undefined; } }
  return { isError, text, json };
}

/** tools/list over the ProTech OS MCP endpoint. */
export async function listTools(token: string): Promise<Array<{ name: string; description: string; inputSchema: unknown }>> {
  const res = await request(app).post("/mcp")
    .set("Authorization", `Bearer ${token}`)
    .set("Accept", "application/json, text/event-stream")
    .send({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  return res.body.result.tools;
}

/** The app's upload routes stage files under ./uploads (multer disk storage); drop the folders they leave empty. */
export async function removeEmptyUploadDirs() {
  for (const dir of ["uploads/manuals", "uploads/project-documents", "uploads"]) {
    await rmdir(path.resolve(dir)).catch(() => undefined); // only succeeds when empty
  }
}
