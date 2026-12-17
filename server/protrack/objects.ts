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
import { imageType, isPhotoPath, readPackagePhoto, storageKeyFor } from "./photo-files";
export { isPhotoPath, storageKeyFor };

const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/gif"]);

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
    const type = imageType(data);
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
    res.setHeader("Cache-Control", "private, no-store");
    let data: Buffer | null;
    try {
      const storage = getStorage();
      data = await readPackagePhoto(storage, path);
      // Some original photos exceed the function response limit.
      if (data && data.length > MAX_UPLOAD_BYTES && storage.signedReadUrl) {
        return res.redirect(302, await storage.signedReadUrl(storageKeyFor(path), 5 * 60_000));
      }
    } catch {
      // A missing reference is separate from a temporary storage or source failure.
      return res.status(503).json({ error: "Photo temporarily unavailable" });
    }
    if (!data) return res.status(404).json({ error: "Object not found" });
    res.setHeader("Content-Type", imageType(data));
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(data);
  });
}
