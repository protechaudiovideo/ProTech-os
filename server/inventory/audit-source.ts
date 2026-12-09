import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express4";

const requests = new AsyncLocalStorage<Request>();
// Process-local proof: only the internal MCP bridge can mark its loopback calls.
// It is never exposed to the client and requires no additional env secret.
const bridgeKey = randomBytes(32);
const signature = (method: string, path: string, authorization: string) =>
  createHmac("sha256", bridgeKey).update(JSON.stringify([method, path, authorization])).digest("hex");

export function mcpAuditHeaders(method: string, path: string, authorization: string) {
  return { "x-inventory-mcp-audit": signature(method, path, authorization) };
}

export const auditRequestContext: RequestHandler = (req, _res, next) => requests.run(req, next);

export function moveAuditSource(): "ui" | "mcp" | "api" | "webhook" {
  const req = requests.getStore();
  if (!req) return "api";
  const proof = req.get("x-inventory-mcp-audit") ?? "";
  const expected = signature(req.method, req.originalUrl, req.get("authorization") ?? "");
  if (/^[0-9a-f]{64}$/.test(proof) && timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(expected, "hex"))) return "mcp";
  if (req.path === "/api/integrations/projects/webhook") return "webhook";
  // ProTech OS: a signed-in browser session (not a bot token) counts as the UI.
  return (req as any).principal?.via === "session" ? "ui" : "api";
}
