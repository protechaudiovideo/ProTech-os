// Restoring product manual PDFs from a zip (D-51 follow-up). The manual rows were copied from the old Projects app
// and already point at their files ("/os-manuals/manuals/<file>", stored at projects/manuals/<file>); only the PDFs
// are missing. The browser reads the zip itself (a whole-library zip is hundreds of MB, far over Vercel's ~4.5 MB
// request limit) and sends each matched PDF straight to private Blob, with a token from here that allows exactly
// that one key, a PDF and at most 100 MB. Row data is never changed.
//
//   POST /api/manuals/:id/restore            {size, contentType}  → how to send the PDF (direct to Blob, or here)
//   PUT  /api/manuals/:id/restore/content    the PDF bytes (local storage; on Blob only small files)
//   POST /api/manuals/:id/restore/complete   after a direct upload: checks the PDF arrived
//
// Admins and managers only (the app's manual-upload rights), and only for a manual whose PDF is currently missing.
import express, { type Express, type Request, type Response, type NextFunction } from "express4";
import { getStorage, MAX_UPLOAD_BYTES, storageHas, storedSize } from "../platform/files";
import { isAuthenticated, requireRole } from "./replit_integrations/auth";
import { requireFeature } from "./feature-settings";
import { storage } from "./storage";
import { forgetStoredManualFiles } from "./manual-files";
import { MANUAL_RESTORE_MAX_BYTES, storedManualFileName } from "@shared/projects/manual-restore";

const UPLOAD_WINDOW_MS = 30 * 60 * 1000;
const restoreBody = express.raw({ type: () => true, limit: MANUAL_RESTORE_MAX_BYTES + 1 });
const guard = [isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manual_uploads")];

export type ManualRestoreUploadPlan =
  | { mode: "direct"; pathname: string; clientToken: string; completeUrl: string }
  | { mode: "server"; url: string };

class RestoreError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}

/** The manual and the storage key its row points to, if its PDF can be restored (kept in storage and missing). */
async function missingManual(id: string) {
  const manual = await storage.getProductManual(id);
  if (!manual) throw new RestoreError(404, "Manual not found", "not_found");
  const file = storedManualFileName(manual.fileUrl);
  if (!file) throw new RestoreError(400, "This manual's file is not kept in ProTech OS file storage.", "not_restorable");
  const key = `projects/manuals/${file}`;
  if (await storageHas(getStorage(), key)) throw new RestoreError(409, "This manual's PDF is already there.", "already_stored");
  return { manual, key };
}

const send = (res: Response, error: unknown) => {
  if (error instanceof RestoreError) return res.status(error.status).json({ message: error.message, code: error.code });
  console.error("[manuals] Restore failed:", (error as Error)?.message ?? error);
  return res.status(500).json({ message: "The PDF could not be restored. Please try again." });
};

export function registerManualRestoreRoutes(app: Express) {
  app.post("/api/manuals/:id/restore", ...guard, async (req, res) => {
    try {
      const size = Number(req.body?.size);
      const contentType = req.body?.contentType;
      if (contentType !== "application/pdf") throw new RestoreError(400, "Only PDF files can be restored.", "not_pdf");
      if (!Number.isInteger(size) || size < 1) throw new RestoreError(400, "The file is empty.", "empty");
      if (size > MANUAL_RESTORE_MAX_BYTES) throw new RestoreError(413, "Manual PDFs can be up to 100 MB.", "too_large");
      const { manual, key } = await missingManual(req.params.id);
      const files = getStorage();
      if (files.grantUpload) {
        const clientToken = await files.grantUpload(key, { maxBytes: size, validForMs: UPLOAD_WINDOW_MS });
        const plan: ManualRestoreUploadPlan = { mode: "direct", pathname: key, clientToken, completeUrl: `/api/manuals/${manual.id}/restore/complete` };
        return res.json(plan);
      }
      if (files.kind === "blob" && size > MAX_UPLOAD_BYTES) throw new RestoreError(413, "Files over 4 MB need direct uploads.", "too_large");
      const plan: ManualRestoreUploadPlan = { mode: "server", url: `/api/manuals/${manual.id}/restore/content` };
      res.json(plan);
    } catch (error) {
      send(res, error);
    }
  });

  app.put("/api/manuals/:id/restore/content", ...guard,
    (req: Request, res: Response, next: NextFunction) => restoreBody(req, res, (err?: unknown) => {
      if ((err as { type?: string } | undefined)?.type === "entity.too.large") return res.status(413).json({ message: "Manual PDFs can be up to 100 MB.", code: "too_large" });
      next(err);
    }),
    async (req, res) => {
      try {
        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!data.length) throw new RestoreError(400, "The file is empty.", "empty");
        const files = getStorage();
        if (files.kind === "blob" && data.length > MAX_UPLOAD_BYTES) throw new RestoreError(413, "Request too large.", "too_large");
        if (data.subarray(0, 1024).indexOf("%PDF-") < 0) throw new RestoreError(400, "That file is not a PDF.", "not_pdf");
        const { key } = await missingManual(req.params.id);
        await files.put(key, data, "application/pdf");
        forgetStoredManualFiles();
        res.json({ ok: true, size: data.length });
      } catch (error) {
        send(res, error);
      }
    });

  app.post("/api/manuals/:id/restore/complete", ...guard, async (req, res) => {
    try {
      const manual = await storage.getProductManual(req.params.id);
      if (!manual) throw new RestoreError(404, "Manual not found", "not_found");
      const file = storedManualFileName(manual.fileUrl);
      if (!file) throw new RestoreError(400, "This manual's file is not kept in ProTech OS file storage.", "not_restorable");
      const key = `projects/manuals/${file}`;
      const files = getStorage();
      const size = await storedSize(files, key);
      if (size === null) throw new RestoreError(400, "The file has not arrived yet. Please try again.", "not_received");
      if (size > MANUAL_RESTORE_MAX_BYTES) {
        await files.delete(key).catch(() => undefined);
        throw new RestoreError(413, "Manual PDFs can be up to 100 MB.", "too_large");
      }
      forgetStoredManualFiles();
      res.json({ ok: true, size });
    } catch (error) {
      send(res, error);
    }
  });
}
