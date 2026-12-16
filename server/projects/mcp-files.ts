import type { Express } from "express4";
import { z } from "zod";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { storage } from "./storage";
import { objectStorageClient } from "./replit_integrations/object_storage";
import { isAuthenticated } from "./replit_integrations/auth";
import { assertFeatureEnabled, requireFeature } from "./feature-settings";
import { MCP_FILE_LIMIT, type McpUpload } from "./mcp-route-adapter";
import { sendStoredManual } from "./manual-files";

export const uploadInput = z.object({
  fileName: z.string().min(1).max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._ -]*$/),
  data: z.string().min(4).max(Math.ceil(MCP_FILE_LIMIT / 3) * 4).describe("Canonical base64 file content, at most 5 MiB decoded."),
}).strict();
const documentTypes: Record<string, string> = {
  ".pdf": "application/pdf", ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv": "text/csv", ".ppt": "application/vnd.ms-powerpoint", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".txt": "text/plain", ".rtf": "application/rtf",
};

export function validatedUpload(kind: "document" | "manual", raw: unknown): McpUpload {
  const input = uploadInput.parse(raw);
  if (input.fileName.includes("..")) throw new Error("Application operation rejected: invalid filename");
  const buffer = Buffer.from(input.data, "base64");
  if (!buffer.length || buffer.length > MCP_FILE_LIMIT || buffer.toString("base64") !== input.data) throw new Error("Application operation rejected: invalid or oversized base64 upload");
  const ext = path.extname(input.fileName).toLowerCase();
  if (!documentTypes[ext] || (kind === "manual" && ext !== ".pdf")) {
    throw new Error("Application operation rejected: unsupported file extension");
  }
  if (kind === "manual" && buffer.subarray(0, 5).toString() !== "%PDF-") throw new Error("Application operation rejected: invalid PDF header");
  return { fileName: input.fileName, buffer, mimeType: documentTypes[ext] };
}

export function manualLocation(fileUrl: string): { local?: string; objectName?: string; link?: true } {
  if (/^https?:\/\//i.test(fileUrl)) return { link: true };
  if (fileUrl.startsWith("/os-manuals/manuals/")) {
    const name = fileUrl.slice("/os-manuals/manuals/".length);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,499}$/.test(name) || name.includes("..")) throw new Error("Invalid manual storage reference");
    return { objectName: `manuals/${name}` };
  }
  if (fileUrl.startsWith("/uploads/manuals/")) {
    const name = fileUrl.slice("/uploads/manuals/".length);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,499}$/.test(name) || name.includes("..")) throw new Error("Invalid manual storage reference");
    return { local: path.resolve("uploads/manuals", name) };
  }
  throw new Error("Invalid manual storage reference");
}

export async function checkedLocalManual(fileUrl: string) {
  const location = manualLocation(fileUrl);
  if (!location.local) throw new Error("Not a locally stored manual");
  const real = await fs.realpath(location.local);
  if (real !== location.local) throw new Error("Manual symlinks are not allowed");
  const stat = await fs.stat(real);
  if (!stat.isFile()) throw new Error("Manual storage reference is not a file");
  return { path: real, size: stat.size };
}

function cloudManual(objectName: string) {
  const bucket = "protech-os"; // ProTech OS private storage (replit_integrations/object_storage.ts)
  if (!bucket) throw new Error("Application operation rejected: object storage is not configured");
  return objectStorageClient.bucket(bucket).file(objectName);
}

export async function preflightFileOperation(name: string, params: Record<string, string>, body: any) {
  if (name.startsWith("export_project_")) {
    await assertFeatureEnabled("exports");
    if ((await storage.getItemsByProject(params.id)).length > 2000) throw new Error("Result too large; maximum 2000 exported items");
  }
  if (!["download_manual_zip", "migrate_manuals_to_cloud", "ai_match_manuals", "delete_manual"].includes(name)) return;
  await assertFeatureEnabled(name === "download_manual_zip" ? "manuals" : name === "ai_match_manuals" ? "ai_manual_matching" : "manual_uploads");
  const manuals = name === "delete_manual"
    ? [await storage.getProductManual(params.id)].filter(Boolean)
    : name === "ai_match_manuals" ? await Promise.all(body.manualIds.map((id: string) => storage.getProductManual(id))) : await storage.getProductManuals();
  if (manuals.length > 50) throw new Error("Result too large; maximum 50 manuals per bulk file operation");
  let total = 0;
  for (const manual of manuals) {
    if (!manual) continue;
    const location = manualLocation(manual.fileUrl);
    if (location.link) continue;
    if (name === "delete_manual") continue;
    if (location.local) total += (await checkedLocalManual(manual.fileUrl)).size;
    else if (location.objectName && name !== "migrate_manuals_to_cloud") {
      const [metadata] = await cloudManual(location.objectName).getMetadata();
      total += Number(metadata.size);
    }
    if (!Number.isFinite(total) || total > MCP_FILE_LIMIT) throw new Error("Result too large; total source files must not exceed 5 MiB");
  }
}

/** ID-only manual download, shared with the normal authenticated application.
 * No user-controlled URLs, bucket names or paths are accepted.
 */
export function registerManualDownloadRoute(app: Express) {
  app.get("/api/manuals/:id/file", isAuthenticated, requireFeature("manuals"), async (req, res) => {
    try {
      const manual = await storage.getProductManual(req.params.id);
      if (!manual) return res.status(404).json({ message: "Manual not found" });
      const location = manualLocation(manual.fileUrl);
      if (location.link) return res.status(400).json({ message: "External manual links are not fetched by the server" });
      // The page (not MCP, whose answer is read in-process and capped at 5 MiB): a stored PDF of any size, on Blob as
      // a redirect to a signed URL that expires in five minutes.
      const mcp = Boolean((req as any).mcpFileLimit);
      if (!mcp && location.objectName) {
        const sent = await sendStoredManual(res, `projects/${location.objectName}`, path.basename(location.objectName));
        if (sent === "missing") return res.status(404).json({ message: "File not moved yet", code: "file_not_moved" });
        return;
      }
      let stream;
      let size: number;
      if (location.local) {
        const local = await checkedLocalManual(manual.fileUrl);
        size = local.size;
        if (mcp && size > MCP_FILE_LIMIT) return res.status(413).json({ message: "Manual exceeds 5 MiB download limit" });
        stream = createReadStream(local.path);
      } else {
        const file = cloudManual(location.objectName!);
        // ProTech OS (D-51): the row was copied but its PDF has not been moved from the Replit app yet.
        if (!(await file.exists())[0]) return res.status(404).json({ message: "File not moved yet", code: "file_not_moved" });
        const [metadata] = await file.getMetadata();
        size = Number(metadata.size);
        if (!Number.isFinite(size) || size > MCP_FILE_LIMIT) return res.status(413).json({ message: "Manual exceeds 5 MiB download limit" });
        stream = file.createReadStream();
      }
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Length", size);
      res.setHeader("Cache-Control", "no-store");
      stream.on("error", () => res.destroy(new Error("Manual file stream failed")));
      stream.pipe(res);
    } catch { res.status(400).json({ message: "Manual file unavailable or unsafe storage reference" }); }
  });
}