// Package photos (TRK-043, TRK-048) on ProTech OS private storage (Vercel Blob in production, a local folder in
// tests). The app handed the browser a presigned Replit/GCS upload URL and served /objects/* to anyone (audit
// A-TRK-03). In ProTech OS the same three steps stay, all behind ProTech OS login and the ProTrack level:
//   1. POST /api/uploads/request-url → { uploadURL, objectPath } (edit)
//   2. PUT the image to uploadURL (/api/protrack/uploads/<id>, edit; images only, up to 4 MB)
//   3. the package or unassigned photo stores objectPath (/objects/uploads/<id>, the app's path format, so copied
//      rows keep working), and GET /api/protrack/objects/uploads/<id> serves it (view).
// Objects live under the storage key protrack/objects/uploads/<id> (Phase 6 copies the Replit photos there).
import { randomUUID } from "node:crypto";
import express, { type Express } from "express4";
import { getStorage, MAX_UPLOAD_BYTES } from "../platform/files";

const PHOTO_PATH = /^\/objects\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/gif"]);

/** A photo path this module stored (/objects/uploads/<uuid>); anything else is refused (TRK-043, A-TRK-05). */
export function isPhotoPath(value: unknown): value is string {
  return typeof value === "string" && PHOTO_PATH.test(value);
}

export function storageKeyFor(photoPath: string): string {
  return `protrack${photoPath}`;
}

/** The image type from the file's first bytes (the stored object has no metadata). */
function sniff(data: Buffer): string {
  if (data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (data.subarray(0, 3).toString("latin1") === "GIF") return "image/gif";
  if (data.subarray(4, 8).toString("latin1") === "ftyp") return "image/heic";
  return "application/octet-stream";
}

export function registerObjectStorageRoutes(app: Express): void {
  app.post("/api/uploads/request-url", (req, res) => {
    const { name, contentType } = req.body ?? {};
    if (!name) {
      return res.status(400).json({ error: "Missing required field: name" });
    }
    // The file itself is checked when it arrives (PUT below): only photos are stored.
    const id = randomUUID();
    res.json({
      uploadURL: `/api/protrack/uploads/${id}`,
      objectPath: `/objects/uploads/${id}`,
      metadata: { name, size: req.body?.size, contentType },
    });
  });

  app.put("/api/uploads/:id", express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), async (req, res) => {
    if (!UPLOAD_ID.test(req.params.id)) return res.status(400).json({ error: "Invalid upload" });
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!data.length) return res.status(400).json({ error: "The file is empty" });
    const type = sniff(data);
    if (!IMAGE_TYPES.has(type)) return res.status(400).json({ error: "Only photos can be uploaded" });
    try {
      await getStorage().put(storageKeyFor(`/objects/uploads/${req.params.id.toLowerCase()}`), data, type);
    } catch {
      // The same upload address twice (objects are never overwritten).
      return res.status(409).json({ error: "This upload address was already used" });
    }
    res.status(200).json({ ok: true });
  });

  app.get("/objects/uploads/:id", async (req, res) => {
    const path = `/objects/uploads/${req.params.id}`;
    if (!isPhotoPath(path)) return res.status(404).json({ error: "Object not found" });
    const data = await getStorage().get(storageKeyFor(path.toLowerCase()));
    if (!data) return res.status(404).json({ error: "Object not found" });
    res.setHeader("Content-Type", sniff(data));
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(data);
  });
}
