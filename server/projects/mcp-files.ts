import type { Express } from "express4";
import { z } from "zod";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";
import Papa from "papaparse";
import { storage } from "./storage";
import { objectStorageClient } from "./replit_integrations/object_storage";
import { isAuthenticated } from "./replit_integrations/auth";
import { assertFeatureEnabled, requireFeature } from "./feature-settings";
import { MCP_FILE_LIMIT, type McpUpload } from "./mcp-route-adapter";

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

/** Reject ZIP64/encrypted/oversized XLSX containers before XLSX inflates them. */
export function validateWorkbookContainer(buffer: Buffer) {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error("Application operation rejected: invalid XLSX archive");
  const entries = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  if (entries > 200 || entries === 65535 || buffer.readUInt16LE(end + 4) !== 0 || buffer.readUInt16LE(end + 6) !== 0) {
    throw new Error("Application operation rejected: XLSX archive exceeds limits");
  }
  let total = 0;
  for (let n = 0; n < entries; n++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Application operation rejected: invalid XLSX directory");
    total += buffer.readUInt32LE(offset + 24);
    if (total > 20 * 1024 * 1024 || buffer.readUInt16LE(offset + 8) & 1) throw new Error("Application operation rejected: expanded XLSX exceeds 20 MiB or is encrypted");
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const uncompressed = buffer.readUInt32LE(offset + 24);
    const local = buffer.readUInt32LE(offset + 42);
    if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) throw new Error("Application operation rejected: invalid XLSX local entry");
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    if (start + compressed > buffer.length || ![0, 8].includes(method)) throw new Error("Application operation rejected: unsupported XLSX compression");
    const data = buffer.subarray(start, start + compressed);
    // Do not trust claimed uncompressed sizes. Native zlib enforces the cap
    // while inflating, before the spreadsheet parser can allocate freely.
    const decoded = method === 8 ? inflateRawSync(data, { maxOutputLength: Math.max(1, uncompressed) }) : data;
    if (decoded.length !== uncompressed) throw new Error("Application operation rejected: XLSX size mismatch");
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
}

export function validatedUpload(kind: "document" | "manual" | "csv" | "excel", raw: unknown): McpUpload {
  const input = uploadInput.parse(raw);
  if (input.fileName.includes("..")) throw new Error("Application operation rejected: invalid filename");
  const buffer = Buffer.from(input.data, "base64");
  if (!buffer.length || buffer.length > MCP_FILE_LIMIT || buffer.toString("base64") !== input.data) throw new Error("Application operation rejected: invalid or oversized base64 upload");
  const ext = path.extname(input.fileName).toLowerCase();
  if (!documentTypes[ext] || (kind === "manual" && ext !== ".pdf") || (kind === "csv" && ext !== ".csv") || (kind === "excel" && ![".xls", ".xlsx"].includes(ext))) {
    throw new Error("Application operation rejected: unsupported file extension");
  }
  if (kind === "manual" && buffer.subarray(0, 5).toString() !== "%PDF-") throw new Error("Application operation rejected: invalid PDF header");
  if (kind === "csv") {
    const parsed = Papa.parse<string[]>(buffer.toString("utf8"), { skipEmptyLines: true });
    if (parsed.errors.length || parsed.data.length < 2 || parsed.data.length > 1001 || parsed.data.some(row => row.length > 100)) {
      throw new Error("Application operation rejected: CSV must contain 1–1000 rows and at most 100 columns without parse errors");
    }
  }
  if (kind === "excel") {
    if (ext === ".xlsx") validateWorkbookContainer(buffer);
    const workbook = XLSX.read(buffer, { type: "buffer", sheetRows: 1002 });
    let rows = 0;
    if (workbook.SheetNames.length > 20) throw new Error("Application operation rejected: maximum 20 workbook sheets");
    for (const name of workbook.SheetNames) {
      const sheet = workbook.Sheets[name];
      const range = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"] || "A1");
      rows += range.e.r;
      if (rows > 1000 || range.e.c >= 100) throw new Error("Application operation rejected: workbook exceeds 1000 rows or 100 columns");
    }
  }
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
      let stream;
      let size: number;
      if (location.local) {
        const local = await checkedLocalManual(manual.fileUrl);
        size = local.size;
        if (size > MCP_FILE_LIMIT) return res.status(413).json({ message: "Manual exceeds 5 MiB download limit" });
        stream = createReadStream(local.path);
      } else {
        const file = cloudManual(location.objectName!);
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