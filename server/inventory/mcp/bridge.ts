import { inventoryTools, type ApiInventoryTool, type InventoryTool } from "./tools";
import { insertItemSchema } from "@shared/schema/inventory";
import { mcpAuditHeaders } from "../audit-source";
import { internalBase } from "../index";

const sensitiveKey = /password|token|secret|apikey|api_key|webhookurl|authorization/i;
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [
      key, sensitiveKey.test(key) ? (child ? "[redacted]" : child) : redactSecrets(child),
    ]));
  }
  return value;
}

export function buildToolPath(tool: ApiInventoryTool, args: Record<string, any>) {
  const path = tool.path.replace(/:([A-Za-z]+)/g, (_match, name) => encodeURIComponent(args[name]));
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(args.query || {})) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  return path + (params.size ? `?${params}` : "");
}

export async function callInventoryTool(tool: InventoryTool, args: Record<string, any>, bearer: string) {
  if ("execute" in tool) return redactSecrets(await tool.execute());

  // ProTech OS: the private in-process server (../index.ts), not the app's own port.
  const base = await internalBase();
  const headers: Record<string, string> = { Authorization: bearer };
  let body: BodyInit | undefined;

  if (tool.name === "sync_project_item") {
    if (!process.env.PROJECTS_API_KEY) throw new Error("Projects integration is not configured.");
    headers["x-api-key"] = process.env.PROJECTS_API_KEY;
  }
  if (tool.duplicate) {
    const sourceTool = inventoryTools.find((entry) => entry.name === "get_item")!;
    const source = await callInventoryTool(sourceTool, { id: args.id }, bearer) as Record<string, unknown>;
    const data = insertItemSchema.parse({
      ...source,
      folderId: args.targetFolderId,
      name: args.name || source.name,
      sourceItemId: null,
      projectStatus: null,
      originFolderId: null,
      groupId: null,
    });
    args = { data };
  }
  if (tool.upload) {
    const form = new FormData();
    let bytes: Buffer;
    let filename: string;
    let mime: string;
    if (tool.upload.kind === "csv") {
      bytes = Buffer.from(args.csv, "utf8");
      filename = "inventory.csv";
      mime = "text/csv";
    } else {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(args.base64) || args.base64.length % 4 !== 0) {
        throw new Error("Invalid base64 file.");
      }
      bytes = Buffer.from(args.base64, "base64");
      filename = args.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
      mime = args.mimeType;
      if (tool.upload.kind === "image" && !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime)) {
        throw new Error("Images must be PNG, JPEG, WebP or GIF.");
      }
      if (tool.upload.kind === "audio" && !/^(audio\/|video\/mp4$)/.test(mime)) {
        throw new Error("An audio MIME type is required.");
      }
    }
    if (bytes.length === 0 || bytes.length > 3_000_000) throw new Error("File must be between 1 byte and 3 MB.");
    form.set(tool.upload.field, new Blob([new Uint8Array(bytes)], { type: mime }), filename);
    body = form;
  } else if (args.data !== undefined) {
    headers["Content-Type"] = "application/json";
    const data = { ...args.data };
    // These are UI-only batching controls. MCP mutations must log and notify
    // immediately rather than silently depending on a later UI flush.
    delete data.skipAuditLog;
    delete data.deferAlerts;
    body = JSON.stringify(data);
  }

  const response = await fetch(base + buildToolPath(tool, args), {
    method: tool.method, headers: { ...headers, ...mcpAuditHeaders(tool.method, buildToolPath(tool, args), bearer) }, body,
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  let result: unknown;
  try { result = JSON.parse(text); } catch { result = text; }
  if (!response.ok) {
    const message = typeof result === "object" && result !== null && "message" in result
      ? String((result as any).message) : `Inventory API returned HTTP ${response.status}`;
    throw new Error(message);
  }
  if (tool.name === "read_item_image") {
    const imageUrl = (result as any)?.imageUrl;
    if (!imageUrl) throw new Error("This item has no photo.");
    if (!/^\/uploads\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(png|jpe?g|webp|gif)$/i.test(imageUrl)) {
      throw new Error("Only photos uploaded to this app can be read.");
    }
    // ProTech OS: the private server needs the caller's one-time key for the photo too.
    const image = await fetch(base + imageUrl, { headers: { Authorization: bearer }, redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!image.ok) throw new Error("Item photo could not be read.");
    const length = Number(image.headers.get("content-length"));
    if (!length || length > 3_000_000) {
      await image.body?.cancel();
      throw new Error("Photo exceeds the MCP 3 MB limit.");
    }
    const mimeType = image.headers.get("content-type")?.split(";")[0];
    if (!mimeType || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mimeType)) {
      await image.body?.cancel();
      throw new Error("Unsupported photo format.");
    }
    const bytes = await image.arrayBuffer();
    if (bytes.byteLength > 3_000_000) throw new Error("Photo exceeds the MCP 3 MB limit.");
    return { data: Buffer.from(bytes).toString("base64"), mimeType };
  }
  return redactSecrets(result);
}
