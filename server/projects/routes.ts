import os from "node:os";
import express, { type Express } from "express4";
import { createServer, type Server } from "http";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";
import { storage } from "./storage";
import { preservesScopeWording } from "./scope-formatting";
import { isAuthenticated, requireRole, requireAdmin, authStorage } from "./replit_integrations/auth";
import multer from "multer";
import * as XLSX from "xlsx";
import { mapCsvItemRow, parseCsvRecords } from "./csv-import";
import { activePickupLocationOptions } from "./pickup-locations";
import { companyCamUrlField } from "@shared/projects/company-cam";
import { wifiTextField, wifiChangeRequestedField } from "@shared/projects/project-wifi";
import { formatDToolsScope } from "@shared/projects/dtools-scope-format";
import {
  DTOOLS_NOT_LINKED_CODE,
  DTOOLS_NOT_LINKED_MESSAGE,
  DTOOLS_SCOPE_LOCKED_CODE,
  DTOOLS_SCOPE_LOCKED_MESSAGE,
} from "@shared/projects/dtools-scope-rules";
import {
  applyPickupRules,
  INVALID_PICKUP_LOCATION_CODE,
  LOCKER_PICKUP,
  officialPickupSpelling,
  ON_SITE_PICKUP,
  PICKUP_FIELDS,
  sanitizeImportedPickups,
  type PickupValidationError,
} from "@shared/projects/pickup-locations";

function pickupErrorBody(error: PickupValidationError) {
  return {
    message: error.message,
    code: INVALID_PICKUP_LOCATION_CODE,
    field: error.field,
    allowedOptions: error.allowedOptions,
  };
}
import { 
  insertProjectSchema, 
  insertItemSchema, 
  insertDropdownOptionSchema,
  PROJECT_DOCUMENT_CATEGORIES,
  technicianChecklistSectionsSchema,
  type InsertItem, 
  type InsertProject,
} from "@shared/schema/projects";
import { z } from "zod";
import { EQUIPMENT_STATUSES, HUMAN_REQUIRED_CODE, marksStagedOrInstalled, normalizeEquipmentStatus } from "@shared/projects/equipment-status";
import { fetchDToolsChangeOrders, fetchDToolsProjects, fetchDToolsProjectDetail, isDToolsConfigured, fetchDToolsProductLibrary, type DToolsProductEntry } from "./dtools";
import { ensureDToolsImportSchema, getDToolsImportStatus, runDToolsImport, setDToolsImportEnabled } from "./dtools-import";
import { latestDToolsDiff, mergeDToolsIntoProject, reconcileDToolsDiff } from "./dtools-merge";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { getDToolsSchedulerContract, isDToolsSchedulerEnabled, isDToolsSchedulerRunning } from "./dtools-scheduler";
import { autoMatchManualsForItems } from "./manual-matching";
import { findClientInfoInCalendar, calendarConnected, CALENDAR_NOT_CONNECTED } from "./googleCalendar";
import { AUTH_USER_ROLES } from "@shared/schema/projects";
import { checkedLocalManual, manualLocation } from "./mcp-files";
import {
  ensureFeatureSettingsSchema,
  getFeatureSettings,
  isFeatureEnabled,
  requireFeature,
  sendFeatureDisabled,
  setFeatureRequested,
} from "./feature-settings";
import { FEATURE_DEFINITIONS, type FeatureId } from "@shared/projects/feature-settings";
import {
  checklistSourceHash,
  generateTechnicianChecklist,
} from "./technician-checklist";

// Look up a client's contact info in Google Calendar and save it on the project.
// SPN-041: Staged and Installed need a person. A bot token (or a Mission Control screen) may change status,
// quantities and notes, but never marks a line staged or installed, and never sets partial staged/installed counts.
function humanRequired(req: any, change: Record<string, unknown>, before?: Record<string, unknown> | null) {
  const via = req?.principal?.via;
  if (via === "session" || !marksStagedOrInstalled(change, before)) return null;
  return { message: "Only a person can mark equipment staged or installed. Ask Mike or a technician to confirm it in the app.", code: HUMAN_REQUIRED_CODE };
}

// Used during CSV/Excel imports (fire-and-forget) and by the manual sync endpoint.
async function syncProjectClientInfoFromCalendar(projectId: string, fallbackName: string): Promise<void> {
  if (!(await isFeatureEnabled("calendar_sync"))) return;
  const project = await storage.getProject(projectId);
  if (!project) return;
  const searchName = project.clientName || fallbackName;
  const info = await findClientInfoInCalendar(searchName);
  if (!info) return;
  const updates: Record<string, any> = { calendarLastSyncAt: new Date() };
  if (info.address && !project.siteAddress) updates.siteAddress = info.address;
  if (info.phone && !project.clientPhone) updates.clientPhone = info.phone;
  if (info.email && !project.clientEmail) updates.clientEmail = info.email;
  await storage.updateProject(projectId, updates as any);
  console.log(`Calendar client info found for "${searchName}" (event: ${info.eventTitle})`);
}

function technicianChecklistResponse(
  checklist: any,
  scopeOfWork: string | null | undefined,
) {
  if (!checklist) {
    return {
      checklist: null,
      needsGeneration: Boolean(scopeOfWork?.trim()),
      stale: false,
      pendingExpired: false,
    };
  }
  const currentHash = scopeOfWork?.trim() ? checklistSourceHash(scopeOfWork.trim()) : null;
  const updatedAt = checklist.updatedAt;
  const pendingExpired = checklist.status === "pending" &&
    (!updatedAt || Date.now() - new Date(updatedAt).getTime() > TECHNICIAN_CHECKLIST_PENDING_LEASE_MS);
  return {
    checklist,
    needsGeneration: false,
    stale: Boolean(currentHash && checklist.sourceHash && currentHash !== checklist.sourceHash),
    pendingExpired,
  };
}
import OpenAI from "openai";
import { loadPdfParse } from "../platform/pdf-parse";
import { objectStorageClient } from "./replit_integrations/object_storage";
let PDFParse: any;
async function getPDFParse() {
  if (!PDFParse) {
    PDFParse = (await loadPdfParse()).PDFParse;
  }
  return PDFParse;
}

const moneyField = z.preprocess((v) => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "string") {
    const cleaned = v.replace(/[^0-9.\-]/g, "");
    if (cleaned === "" || cleaned === "-" || cleaned === ".") return undefined;
    return cleaned;
  }
  return v;
}, z.coerce.number().min(0).optional());

const TECHNICIAN_CHECKLIST_PENDING_LEASE_MS = 10 * 60 * 1000;

// ProTech OS: one private store for the whole app (see replit_integrations/object_storage.ts).
function getOSBucketName(): string {
  return "protech-os";
}

async function saveToObjectStorage(localFilePath: string, objectName: string, contentType: string): Promise<void> {
  const bucketName = getOSBucketName();
  if (!bucketName) throw new Error("Object storage not configured");
  const bucket = objectStorageClient.bucket(bucketName);
  await bucket.upload(localFilePath, {
    destination: objectName,
    metadata: { contentType },
  });
}

async function uploadToObjectStorage(localFilePath: string, objectName: string, contentType: string = "application/pdf"): Promise<string> {
  await saveToObjectStorage(localFilePath, objectName, contentType);
  return `/os-manuals/${objectName}`;
}

async function downloadFromObjectStorage(objectName: string, maxBytes?: number): Promise<Buffer> {
  const bucketName = getOSBucketName();
  if (!bucketName) throw new Error("Object storage not configured");
  const bucket = objectStorageClient.bucket(bucketName);
  const file = bucket.file(objectName);
  if (maxBytes !== undefined) {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of file.createReadStream()) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += bytes.length;
      if (total > maxBytes) throw new Error("Manual source files exceed the MCP size limit");
      chunks.push(bytes);
    }
    return Buffer.concat(chunks);
  }
  const [contents] = await file.download();
  return contents;
}

async function deleteFromObjectStorage(objectName: string): Promise<void> {
  const bucketName = getOSBucketName();
  if (!bucketName) return;
  const bucket = objectStorageClient.bucket(bucketName);
  const file = bucket.file(objectName);
  const [exists] = await file.exists();
  if (exists) await file.delete();
}

function fileUrlToObjectName(fileUrl: string): string | null {
  if (fileUrl.startsWith("/os-manuals/")) {
    return fileUrl.replace("/os-manuals/", "");
  }
  return null;
}

const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (req, file, cb) => {
    const allowedMimes = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
      'application/octet-stream', // Some browsers send this for Excel files
      'text/csv',
      'application/csv',
    ];
    const allowedExtensions = ['.xlsx', '.xls', '.csv'];
    
    const hasValidExt = allowedExtensions.some(ext => file.originalname.toLowerCase().endsWith(ext));
    
    // Require valid extension (MIME types can be unreliable across browsers)
    if (!hasValidExt) {
      cb(new Error('Only Excel files (.xlsx, .xls) or CSV files (.csv) are allowed'));
      return;
    }
    
    cb(null, true);
  },
});

// ProTech OS: uploads are only staged on disk before they go to storage. Vercel's app folder is read-only,
// so there they are staged in the system temp folder; elsewhere in <cwd>/uploads as in the Replit app.
function uploadStagingDir(...parts: string[]): string {
  const root = process.env.VERCEL ? path.join(os.tmpdir(), "protech-projects") : process.cwd();
  return path.join(root, "uploads", ...parts);
}

const pdfUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      const dir = uploadStagingDir("manuals");
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req, file, cb) => {
      const uniqueName = `${Date.now()}-${Math.random().toString(36).substring(2, 8)}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      cb(null, uniqueName);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf")) {
      cb(null, true);
    } else {
      cb(new Error("Only PDF files are allowed"));
    }
  },
});

const PROJECT_DOCUMENT_MAX_SIZE = 50 * 1024 * 1024;
const PROJECT_DOCUMENT_EXTENSIONS = new Set([
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".csv",
  ".ppt",
  ".pptx",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".txt",
  ".rtf",
]);

const PROJECT_DOCUMENT_MIME_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv": "text/csv",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".txt": "text/plain",
  ".rtf": "application/rtf",
};

function getProjectDocumentMimeType(fileName: string): string {
  return PROJECT_DOCUMENT_MIME_TYPES[path.extname(fileName).toLowerCase()] || "application/octet-stream";
}

function removeTemporaryUpload(filePath?: string): void {
  if (filePath && fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch (error) {
      console.error("Failed to remove temporary upload:", error);
    }
  }
}

const projectDocumentUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      const dir = uploadStagingDir("project-documents");
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req, file, cb) => {
      cb(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`);
    },
  }),
  limits: { fileSize: PROJECT_DOCUMENT_MAX_SIZE, files: 1 },
  fileFilter: (_req, file, cb) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!PROJECT_DOCUMENT_EXTENSIONS.has(extension)) {
      cb(new Error("Unsupported file type. Upload a PDF, Office document, image, CSV, text, or RTF file."));
      return;
    }
    cb(null, true);
  },
});

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  app.get("/os-manuals/:objectPath(*)", isAuthenticated, requireFeature("manuals"), async (req, res) => {
    try {
      const objectName = req.params.objectPath;
      console.log(`[os-manuals] Serving: ${objectName}`);
      if (!objectName || !objectName.startsWith("manuals/")) {
        console.log(`[os-manuals] Access denied - invalid path: ${objectName}`);
        return res.status(403).json({ message: "Access denied" });
      }
      const buffer = await downloadFromObjectStorage(objectName);
      const fileName = path.basename(objectName);
      const ext = path.extname(fileName).toLowerCase();
      const contentType = ext === ".pdf" ? "application/pdf" : "application/octet-stream";
      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
      res.send(buffer);
    } catch (error: any) {
      console.error("[os-manuals] Error serving manual:", error?.message || error);
      res.status(404).json({ message: "File not found" });
    }
  });

  app.use("/uploads/manuals", isAuthenticated, requireFeature("manuals"), express.static(path.join(process.cwd(), "uploads", "manuals")));

  // Seed data on startup
  // Additive, idempotent D-Tools import schema guard. It never removes or
  // silently deduplicates historical project links.
  await ensureDToolsImportSchema();
  await ensureFeatureSettingsSchema();
  await storage.seedDropdownOptions();

  (async () => {
    try {
      if (!(await isFeatureEnabled("manuals"))) return;
      const allManuals = await storage.getProductManuals();
      const localManuals = allManuals.filter(m => m.fileUrl?.startsWith("/uploads/"));
      if (localManuals.length > 0) {
        console.log(`Auto-migrating ${localManuals.length} manuals to cloud storage...`);
        let migrated = 0;
        let urlConverted = 0;
        const bucketName = getOSBucketName();
        for (const manual of localManuals) {
          const localFilename = path.basename(manual.fileUrl);
          const objectName = `manuals/${localFilename}`;
          const relativePath = manual.fileUrl.replace(/^\//, "");
          const filePath = path.join(process.cwd(), relativePath);
          if (fs.existsSync(filePath)) {
            try {
              const newUrl = await uploadToObjectStorage(filePath, objectName);
              await storage.updateProductManualFileUrl(manual.id, newUrl);
              migrated++;
            } catch (err) {
              console.error(`Failed to migrate manual ${manual.id}:`, err);
            }
          } else if (bucketName) {
            try {
              const bucket = objectStorageClient.bucket(bucketName);
              const file = bucket.file(objectName);
              const [exists] = await file.exists();
              if (exists) {
                const newUrl = `/os-manuals/${objectName}`;
                await storage.updateProductManualFileUrl(manual.id, newUrl);
                urlConverted++;
              }
            } catch (err) {
              console.error(`Failed to check OS for manual ${manual.id}:`, err);
            }
          }
        }
        console.log(`Cloud migration complete: ${migrated} uploaded, ${urlConverted} URLs converted, out of ${localManuals.length} total`);
      }
    } catch (err) {
      console.error("Auto-migration error:", err);
    }
  })();

  // ============= ADMIN: FEATURE SETTINGS =============
  const auditFeatureToggle = async (
    req: express.Request,
    id: FeatureId,
    previous: boolean,
    next: boolean,
  ) => {
    const adminUser = (req as any).user;
    await authStorage.createAuditLog({
      actorId: adminUser?.id || adminUser?.claims?.sub || "unknown",
      actorName: `${adminUser?.firstName || adminUser?.claims?.first_name || ""} ${adminUser?.lastName || adminUser?.claims?.last_name || ""}`.trim()
        || adminUser?.email
        || adminUser?.claims?.email
        || "Unknown administrator",
      action: "feature_toggle",
      details: `Changed feature '${id}' from '${previous}' to '${next}'`,
    });
  };

  app.get("/api/settings/features", isAuthenticated, async (_req, res) => {
    try {
      res.json(await getFeatureSettings());
    } catch (error) {
      console.error("Error loading feature settings:", error);
      res.status(500).json({ message: "Failed to load feature settings" });
    }
  });

  app.patch("/api/settings/features", isAuthenticated, requireAdmin, async (req, res) => {
    const featureIdSchema = z.string().refine(
      (value): value is FeatureId =>
        FEATURE_DEFINITIONS.some((definition) => definition.id === value),
      { message: "Unknown feature id" },
    );
    const parsed = z.object({
      id: featureIdSchema,
      enabled: z.boolean(),
    }).strict().safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        message: "id must be a registered feature id and enabled must be a boolean",
        errors: parsed.error.flatten(),
      });
    }

    try {
      const before = await getFeatureSettings();
      const settings = await setFeatureRequested(parsed.data.id, parsed.data.enabled);
      await auditFeatureToggle(
        req,
        parsed.data.id,
        before.requestedFeatures[parsed.data.id],
        parsed.data.enabled,
      );
      res.json(settings);
    } catch (error) {
      console.error("Error updating feature setting:", error);
      res.status(500).json({ message: "Failed to update feature setting" });
    }
  });

  // ============= PROJECTS =============
  app.get("/api/projects", isAuthenticated, async (req, res) => {
    try {
      const projects = await storage.getProjects();
      res.json(projects);
    } catch (error) {
      console.error("Error fetching projects:", error);
      res.status(500).json({ message: "Failed to fetch projects" });
    }
  });

  app.get("/api/projects/:id", isAuthenticated, async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }
      res.json(project);
    } catch (error) {
      console.error("Error fetching project:", error);
      res.status(500).json({ message: "Failed to fetch project" });
    }
  });

  // Deterministic scope formatting: no AI model ever sees or rewrites the
  // text. Only whitespace, headings, bullets, tags and entities change.
  app.post("/api/projects/:id/format-scope", isAuthenticated, requireFeature("ai_scope_formatting"), async (req, res) => {
    try {
      const parsed = z.object({
        scope: z.string().trim().min(1).max(20_000),
      }).safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Enter a scope of work to format" });
      }
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }
      const formatted = formatDToolsScope(parsed.data.scope);
      if (!formatted) {
        return res.status(400).json({ message: "Enter a scope of work to format" });
      }
      if (!preservesScopeWording(parsed.data.scope, formatted)) {
        return res.status(502).json({
          message: "The formatter tried to change your wording. Your scope was left unchanged. Please try again.",
        });
      }
      res.json({ formatted });
    } catch (error) {
      console.error("Error formatting scope of work:", error);
      res.status(500).json({ message: "Could not format the scope of work" });
    }
  });

  // Re-reads the scope from D-Tools for a linked project and writes only the
  // scope_of_work column. An empty D-Tools scope never overwrites the stored one.
  app.post("/api/projects/:id/refresh-scope-from-dtools", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("dtools"), async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }
      if (!project.dtoolsProjectId) {
        return res.status(400).json({ message: DTOOLS_NOT_LINKED_MESSAGE, code: DTOOLS_NOT_LINKED_CODE });
      }
      if (!isDToolsConfigured()) {
        return res.status(503).json({ message: "D-Tools is not configured" });
      }
      let detail;
      try {
        detail = await fetchDToolsProjectDetail(project.dtoolsProjectId);
      } catch (error: any) {
        console.error(`D-Tools scope refresh failed for project ${project.id}:`, error?.message || "unknown error");
        return res.status(502).json({ message: "Could not get this project from D-Tools. Try again later." });
      }
      if (!detail) {
        return res.status(404).json({ message: "This project was not found in D-Tools" });
      }
      const oldScope = project.scopeOfWork ?? "";
      const newScope = formatDToolsScope(detail.scopeOfWork);
      if (!newScope) {
        return res.json({
          projectId: project.id,
          changed: false,
          oldLength: oldScope.length,
          newLength: oldScope.length,
          message: "D-Tools has no scope of work for this project. The stored scope was left unchanged.",
        });
      }
      const changed = newScope !== oldScope;
      if (changed) {
        await storage.setProjectScopeOfWork(project.id, newScope);
      }
      const actor = (req as any).user;
      try {
        await authStorage.createAuditLog({
          actorId: actor?.id || actor?.claims?.sub || "unknown",
          actorName: `${actor?.firstName || ""} ${actor?.lastName || ""}`.trim() || actor?.email || "Unknown user",
          action: "scope_refresh_dtools",
          details: `Project '${project.name}' (${project.id}): scope ${changed ? "refreshed" : "already matched"} from D-Tools (${oldScope.length} -> ${newScope.length} characters)`,
        });
      } catch (error: any) {
        console.error("Could not record scope refresh audit entry:", error?.message || "unknown error");
      }
      res.json({
        projectId: project.id,
        changed,
        oldLength: oldScope.length,
        newLength: newScope.length,
        message: changed ? "Scope of work refreshed from D-Tools." : "Scope of work already matches D-Tools.",
      });
    } catch (error) {
      console.error("Error refreshing scope from D-Tools:", error);
      res.status(500).json({ message: "Could not refresh the scope from D-Tools" });
    }
  });

  // ============= TECHNICIAN CHECKLIST =============
  app.get("/api/projects/:id/technician-checklist", isAuthenticated, async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) return res.status(404).json({ message: "Project not found" });
      const checklist = await storage.getTechnicianChecklist(req.params.id);
      res.json(technicianChecklistResponse(checklist, project.scopeOfWork));
    } catch (error) {
      console.error("Error fetching technician checklist:", error);
      res.status(500).json({ message: "Failed to fetch technician checklist" });
    }
  });

  app.post(
    "/api/projects/:id/technician-checklist/generate",
    isAuthenticated,
    requireRole(["Admin", "Manager", "user", "Technician"]),
    requireFeature("ai_checklist"),
    async (req, res) => {
      try {
        const parsed = z.object({ force: z.boolean().optional().default(false) }).safeParse(req.body || {});
        if (!parsed.success) return res.status(400).json({ message: "Invalid checklist generation request" });

        const project = await storage.getProject(req.params.id);
        if (!project) return res.status(404).json({ message: "Project not found" });
        const scope = project.scopeOfWork?.trim();
        if (!scope) return res.status(400).json({ message: "Add a scope of work before generating a checklist" });

        const existing = await storage.getTechnicianChecklist(req.params.id);
        const sourceHash = checklistSourceHash(scope);

        // Lazy generation is empty-only. A failed row is returned unchanged,
        // so opening the section cannot create a retry loop. Explicit Generate
        // / Regenerate sends force=true after the user confirms overwrite.
        const updatedAt = existing?.updatedAt;
        const pendingExpired = existing?.status === "pending" &&
          (!updatedAt || Date.now() - new Date(updatedAt).getTime() > TECHNICIAN_CHECKLIST_PENDING_LEASE_MS);
        // Ben (Dec 9): force (Regenerate / Retry) replaces any checklist, except while a generation is still
        // running (a live pending lease). The Replit app returned the old row whenever it wasn't an expired lease.
        if (existing && (!parsed.data.force || (existing.status === "pending" && !pendingExpired))) {
          return res.json(technicianChecklistResponse(existing, project.scopeOfWork));
        }

        let row = existing;
        if (row) {
          row = await storage.updateTechnicianChecklist(row.id, {
            status: "pending",
            sourceScope: scope,
            sourceHash,
            generationError: null,
            generationVersion: randomUUID(),
          });
        } else {
          const reservation = await storage.reserveTechnicianChecklist({
            projectId: project.id,
            sections: [],
            sourceScope: scope,
            sourceHash,
            status: "pending",
            generationVersion: randomUUID(),
          });
          row = reservation.checklist;
          if (!reservation.created) {
            return res.json(technicianChecklistResponse(row, project.scopeOfWork));
          }
        }
        if (!row) {
          return res.status(500).json({ message: "Could not reserve technician checklist" });
        }

        try {
          const sections = await generateTechnicianChecklist(scope, project.name);
          const latestProject = await storage.getProject(project.id);
          const latestScope = latestProject?.scopeOfWork?.trim() || "";
          if (checklistSourceHash(latestScope) !== sourceHash) {
            await storage.failTechnicianChecklist(
              row.id,
              row.generationVersion!,
              sourceHash,
              "Scope changed while this checklist was being generated. Retry to use the current scope.",
            );
            const latest = await storage.getTechnicianChecklist(project.id);
            return res.json({
              ...technicianChecklistResponse(latest, latestProject?.scopeOfWork),
              generationDiscarded: true,
            });
          }
          const updated = await storage.completeTechnicianChecklist(
            row.id,
            row.generationVersion!,
            sourceHash,
            sections,
            (req as any).user?.id || (req as any).user?.claims?.sub || null,
          );
          if (!updated) {
            const latest = await storage.getTechnicianChecklist(project.id);
            return res.json({
              ...technicianChecklistResponse(latest, project.scopeOfWork),
              generationDiscarded: true,
            });
          }
          return res.json(technicianChecklistResponse(updated, project.scopeOfWork));
        } catch (error) {
          const message = error instanceof Error ? error.message : "Checklist generation failed";
          const failed = await storage.failTechnicianChecklist(row.id, row.generationVersion!, sourceHash, message);
          if (!failed) {
            const latest = await storage.getTechnicianChecklist(project.id);
            return res.json({
              ...technicianChecklistResponse(latest, project.scopeOfWork),
              generationDiscarded: true,
            });
          }
          console.error("Error generating technician checklist:", error);
          return res.status(502).json({
            message: "Could not generate the technician checklist",
            checklist: technicianChecklistResponse(failed, project.scopeOfWork),
          });
        }
      } catch (error) {
        console.error("Error reserving technician checklist:", error);
        res.status(500).json({ message: "Failed to generate technician checklist" });
      }
    },
  );

  app.patch(
    "/api/projects/:id/technician-checklist",
    isAuthenticated,
    requireRole(["Admin", "Manager", "user", "Technician"]),
    async (req, res) => {
      try {
        const parsed = z.object({
          sections: technicianChecklistSectionsSchema,
          revision: z.string().min(1).max(100),
        }).safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ message: "Checklist sections are invalid", errors: parsed.error.flatten() });
        }
        const project = await storage.getProject(req.params.id);
        if (!project) return res.status(404).json({ message: "Project not found" });
        const current = await storage.getTechnicianChecklist(req.params.id);
        if (!current) return res.status(404).json({ message: "Technician checklist has not been generated" });
        const updated = await storage.updateTechnicianChecklistIfRevision(current.id, parsed.data.revision, {
          sections: parsed.data.sections,
          status: "draft",
          generationError: null,
          updatedBy: (req as any).user?.id || (req as any).user?.claims?.sub || null,
        });
        if (!updated) {
          return res.status(409).json({ message: "Checklist changed elsewhere. Reload it before saving." });
        }
        res.json(technicianChecklistResponse(updated, project.scopeOfWork));
      } catch (error) {
        console.error("Error saving technician checklist:", error);
        res.status(500).json({ message: "Failed to save technician checklist" });
      }
    },
  );

  app.post("/api/projects", isAuthenticated, async (req, res) => {
    try {
      const user = (req as any).user;
      
      // Validate request body
      const createProjectSchema = z.object({
        name: z.string().min(1).max(255),
        clientName: z.string().max(255).optional(),
        clientPhone: z.string().max(50).optional(),
        clientEmail: z.string().max(255).optional(),
        companyCamUrl: companyCamUrlField,
        siteAddress: z.string().optional(),
        notes: z.string().optional(),
        scopeOfWork: z.string().optional(),
        projectDate: z.string().optional(),
        fromTemplate: z.boolean().optional(),
        wifiCurrentName: wifiTextField,
        wifiCurrentPassword: wifiTextField,
        wifiChangeRequested: wifiChangeRequestedField,
        wifiNewName: wifiTextField,
        wifiNewPassword: wifiTextField,
      });
      
      const parsed = createProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid project data", errors: parsed.error.flatten() });
      }
      
      const { name, clientName, clientPhone, clientEmail, companyCamUrl, siteAddress, notes, scopeOfWork, projectDate, fromTemplate,
        wifiCurrentName, wifiCurrentPassword, wifiChangeRequested, wifiNewName, wifiNewPassword } = parsed.data;
      
      const project = await storage.createProject({
        name,
        clientName: clientName || null,
        clientPhone: clientPhone || null,
        clientEmail: clientEmail || null,
        companyCamUrl: companyCamUrl || null,
        siteAddress: siteAddress || null,
        notes: notes || null,
        scopeOfWork: scopeOfWork || null,
        projectDate: projectDate || null,
        wifiCurrentName: wifiCurrentName ?? null,
        wifiCurrentPassword: wifiCurrentPassword ?? null,
        wifiChangeRequested: wifiChangeRequested ?? false,
        wifiNewName: wifiNewName ?? null,
        wifiNewPassword: wifiNewPassword ?? null,
        status: "Active",
        createdById: user?.claims?.sub || null,
      });

      // If from template, add default group sections
      if (fromTemplate) {
        const groups = ["NETWORK", "AUDIO & VIDEO", "SECURITY", "LIGHTING", "OTHER SUNDRIES"];
        for (const group of groups) {
          await storage.createItem({
            projectId: project.id,
            group,
            itemType: "Equipment",
            itemName: `[Add ${group.toLowerCase()} items]`,
            qtyRequired: 0,
            inBinReady: "- -",
          });
        }
      }

      res.status(201).json(project);
    } catch (error) {
      console.error("Error creating project:", error);
      res.status(500).json({ message: "Failed to create project" });
    }
  });

  app.patch("/api/projects/:id", isAuthenticated, async (req, res) => {
    try {
      // Validate project update data
      const updateProjectSchema = z.object({
        name: z.string().min(1).max(255).optional(),
        clientName: z.string().max(255).nullable().optional(),
        clientPhone: z.string().max(50).nullable().optional(),
        clientEmail: z.string().max(255).nullable().optional(),
        companyCamUrl: companyCamUrlField,
        siteAddress: z.string().nullable().optional(),
        notes: z.string().nullable().optional(),
        scopeOfWork: z.string().nullable().optional(),
        projectDate: z.string().nullable().optional(),
        status: z.enum(["Active", "Complete", "On Hold", "Archived"]).optional(),
        // WiFi Details: same permissions as the other project info fields.
        // Values are never written to audit/activity logs.
        wifiCurrentName: wifiTextField,
        wifiCurrentPassword: wifiTextField,
        wifiChangeRequested: wifiChangeRequestedField,
        wifiNewName: wifiTextField,
        wifiNewPassword: wifiTextField,
      });
      
      const parsed = updateProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid project data", errors: parsed.error.flatten() });
      }

      // D-Tools-linked projects take their scope only from D-Tools (import or
      // "Refresh scope from D-Tools"). Re-sending the stored value is allowed.
      const updates = { ...parsed.data };
      if (updates.scopeOfWork !== undefined) {
        const existing = await storage.getProject(req.params.id);
        if (existing?.dtoolsProjectId) {
          if ((updates.scopeOfWork ?? "").trim() !== (existing.scopeOfWork ?? "").trim()) {
            return res.status(400).json({ message: DTOOLS_SCOPE_LOCKED_MESSAGE, code: DTOOLS_SCOPE_LOCKED_CODE });
          }
          delete updates.scopeOfWork;
        }
      }
      
      const project = await storage.updateProject(req.params.id, updates);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }
      res.json(project);
    } catch (error) {
      console.error("Error updating project:", error);
      res.status(500).json({ message: "Failed to update project" });
    }
  });

  app.delete("/api/projects/:id", isAuthenticated, requireRole(["Admin", "Manager"]), async (req, res) => {
    try {
      const documents = await storage.getProjectDocuments(req.params.id);
      for (const document of documents) {
        await deleteFromObjectStorage(document.storageKey);
      }
      await storage.deleteProject(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting project:", error);
      res.status(500).json({ message: "Failed to delete project" });
    }
  });

  // ============= PROJECT DOCUMENTS =============

  app.get("/api/projects/:id/documents", isAuthenticated, async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }
      const documents = await storage.getProjectDocuments(req.params.id);
      res.json(documents);
    } catch (error) {
      console.error("Error fetching project documents:", error);
      res.status(500).json({ message: "Failed to fetch project documents" });
    }
  });

  const projectDocumentUploadMiddleware = (req: any, res: any, next: any) => {
    (projectDocumentUpload.single("file") as any)(req, res, (error: any) => {
      if (!error) {
        next();
        return;
      }
      if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
        res.status(400).json({ message: "File is too large. The maximum size is 50 MB." });
        return;
      }
      res.status(400).json({ message: error.message || "Invalid document upload" });
    });
  };

  app.post(
    "/api/projects/:id/documents",
    isAuthenticated,
    requireRole(["Admin", "Manager"]),
    requireFeature("project_documents"),
    projectDocumentUploadMiddleware,
    async (req, res) => {
      let storageKey: string | null = null;
      try {
        if (!req.file) {
          return res.status(400).json({ message: "Choose a file to upload" });
        }

        const project = await storage.getProject(req.params.id);
        if (!project) {
          removeTemporaryUpload(req.file.path);
          return res.status(404).json({ message: "Project not found" });
        }

        const categoryResult = z.enum(PROJECT_DOCUMENT_CATEGORIES).safeParse(req.body.category);
        if (!categoryResult.success) {
          removeTemporaryUpload(req.file.path);
          return res.status(400).json({ message: "Choose Floor Plan, Proposal, or Other as the category" });
        }

        const safeFileName = path.basename(req.file.originalname).slice(0, 500);
        const storedFileName = safeFileName.replace(/[^a-zA-Z0-9._-]/g, "_");
        const mimeType = getProjectDocumentMimeType(safeFileName);
        storageKey = `project-documents/${project.id}/${randomUUID()}-${storedFileName}`;

        await saveToObjectStorage(req.file.path, storageKey, mimeType);

        const user = (req as any).user;
        const uploaderName =
          [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim()
          || [user?.claims?.first_name, user?.claims?.last_name].filter(Boolean).join(" ").trim()
          || user?.email
          || user?.claims?.email
          || "Unknown user";

        const document = await storage.createProjectDocument({
          projectId: project.id,
          fileName: safeFileName,
          storageKey,
          category: categoryResult.data,
          mimeType,
          fileSize: req.file.size,
          uploadedBy: user?.id || user?.claims?.sub || null,
          uploadedByName: uploaderName,
        });

        removeTemporaryUpload(req.file.path);
        res.status(201).json(document);
      } catch (error) {
        removeTemporaryUpload(req.file?.path);
        if (storageKey) {
          await deleteFromObjectStorage(storageKey).catch((cleanupError) => {
            console.error("Failed to clean up document after upload error:", cleanupError);
          });
        }
        console.error("Error uploading project document:", error);
        res.status(500).json({ message: "Failed to upload project document" });
      }
    }
  );

  app.get("/api/project-documents/:id/file", isAuthenticated, async (req, res) => {
    try {
      const document = await storage.getProjectDocument(req.params.id);
      if (!document) {
        return res.status(404).json({ message: "Document not found" });
      }

      const bucketName = getOSBucketName();
      if (!bucketName) {
        return res.status(503).json({ message: "Document storage is not configured" });
      }

      const file = objectStorageClient.bucket(bucketName).file(document.storageKey);
      const [exists] = await file.exists();
      if (!exists) {
        return res.status(404).json({ message: "Document file not found" });
      }

      const asciiFileName = document.fileName.replace(/[^a-zA-Z0-9._ -]/g, "_").replace(/["\r\n]/g, "_");
      const encodedFileName = encodeURIComponent(document.fileName);
      const shouldDownload = req.query.download === "1";
      const disposition = shouldDownload || document.mimeType !== "application/pdf" ? "attachment" : "inline";

      res.setHeader("Content-Type", document.mimeType);
      res.setHeader("Content-Length", String(document.fileSize));
      res.setHeader("Content-Disposition", `${disposition}; filename="${asciiFileName}"; filename*=UTF-8''${encodedFileName}`);
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.setHeader("X-Content-Type-Options", "nosniff");

      const stream = file.createReadStream();
      stream.on("error", (error) => {
        console.error("Error streaming project document:", error);
        if (!res.headersSent) {
          res.status(500).json({ message: "Failed to open project document" });
        } else {
          res.destroy(error);
        }
      });
      stream.pipe(res);
    } catch (error) {
      console.error("Error opening project document:", error);
      if (!res.headersSent) {
        res.status(500).json({ message: "Failed to open project document" });
      }
    }
  });

  app.delete(
    "/api/project-documents/:id",
    isAuthenticated,
    requireRole(["Admin", "Manager"]),
    requireFeature("project_documents"),
    async (req, res) => {
      try {
        const document = await storage.getProjectDocument(req.params.id);
        if (!document) {
          return res.status(404).json({ message: "Document not found" });
        }

        await deleteFromObjectStorage(document.storageKey);
        await storage.deleteProjectDocument(document.id);
        res.json({ success: true });
      } catch (error) {
        console.error("Error deleting project document:", error);
        res.status(500).json({ message: "Failed to delete project document" });
      }
    }
  );

  app.post("/api/projects/:id/duplicate", isAuthenticated, async (req, res) => {
    try {
      // Validate duplicate request
      const duplicateSchema = z.object({
        newName: z.string().min(1).max(255).optional(),
      });
      
      const parsed = duplicateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid request", errors: parsed.error.flatten() });
      }
      
      const project = await storage.duplicateProject(req.params.id, parsed.data.newName || `Copy of Project`);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }
      res.status(201).json(project);
    } catch (error) {
      console.error("Error duplicating project:", error);
      res.status(500).json({ message: "Failed to duplicate project" });
    }
  });

  // ============= ITEMS =============
  app.get("/api/projects/:projectId/items", isAuthenticated, async (req, res) => {
    try {
      const items = await storage.getItemsByProject(req.params.projectId);
      res.json(items);
    } catch (error) {
      console.error("Error fetching items:", error);
      res.status(500).json({ message: "Failed to fetch items" });
    }
  });

  app.get("/api/projects/:projectId/comment-counts", isAuthenticated, async (req, res) => {
    try {
      const counts = await storage.getCommentCountsByProject(req.params.projectId);
      res.json(counts);
    } catch (error) {
      console.error("Error fetching comment counts:", error);
      res.status(500).json({ message: "Failed to fetch comment counts" });
    }
  });

  app.post("/api/projects/:projectId/items", isAuthenticated, async (req, res) => {
    try {
      if ("inventoryReservedNote" in req.body || "inventory_reserved_note" in req.body) {
        return res.status(400).json({ message: "Inventory status is read-only" });
      }
      const user = (req as any).user;
      
      // Validate item data
      const createItemSchema = z.object({
        itemName: z.string().min(1).optional(),
        group: z.string().optional(),
        location: z.string().optional(),
        itemType: z.string().optional(),
        system: z.string().optional(),
        qtyRequired: z.coerce.number().int().min(0).optional(),
        qtyOrdered: z.coerce.number().int().min(0).optional(),
        qtyFromLocker: z.coerce.number().int().min(0).optional(),
        qtyStaged: z.coerce.number().int().min(0).nullable().optional(),
        qtyInstalled: z.coerce.number().int().min(0).nullable().optional(),
        costPerUnit: moneyField,
        vendor: z.string().optional(),
        brand: z.string().optional(),
        inBinReady: z.string().optional(),
        installed: z.string().optional(),
        pickupLocation1: z.string().optional(),
        pickupLocation2: z.string().optional(),
        lastUpdatedStatus1: z.string().optional(),
        lastUpdatedStatus2: z.string().optional(),
        installLocation: z.string().optional(),
        serialMacIp: z.string().optional(),
        comments: z.string().optional(),
      });
      
      const parsed = createItemSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid item data", errors: parsed.error.flatten() });
      }
      
      const blocked = humanRequired(req, parsed.data);
      if (blocked) return res.status(403).json(blocked);
      if (parsed.data.lastUpdatedStatus1 !== undefined) parsed.data.lastUpdatedStatus1 = normalizeEquipmentStatus(parsed.data.lastUpdatedStatus1);
      const itemData = {
        ...parsed.data,
        projectId: req.params.projectId,
        updatedByUserId: user?.claims?.sub || null,
        costPerUnit: parsed.data.costPerUnit !== undefined ? String(parsed.data.costPerUnit) : undefined,
      };

      // Pickup fields are locked to the active pickup_location dropdown.
      if (PICKUP_FIELDS.some(field => itemData[field] !== undefined)) {
        const pickupError = applyPickupRules(itemData, await activePickupLocationOptions());
        if (pickupError) return res.status(400).json(pickupErrorBody(pickupError));
      }
      
      const item = await storage.createItem(itemData as any);
      res.status(201).json(item);
    } catch (error) {
      console.error("Error creating item:", error);
      res.status(500).json({ message: "Failed to create item" });
    }
  });

  app.get("/api/items/:id", isAuthenticated, async (req, res) => {
    try {
      if (req.query.refreshInventoryNote === "1") {
        const { syncInventoryReservedNotes } = await import("./inventory-reserved-notes");
        await syncInventoryReservedNotes([req.params.id]);
      }
      const item = await storage.getItem(req.params.id);
      if (!item) {
        return res.status(404).json({ message: "Item not found" });
      }
      res.json(item);
    } catch (error) {
      console.error("Error fetching item:", error);
      res.status(500).json({ message: "Failed to fetch item" });
    }
  });

  app.patch("/api/items/:id", isAuthenticated, async (req, res) => {
    try {
      if ("inventoryReservedNote" in req.body || "inventory_reserved_note" in req.body) {
        return res.status(400).json({ message: "Inventory status is read-only" });
      }
      const user = (req as any).user;
      
      // Validate item update data
      const updateItemSchema = z.object({
        itemName: z.string().optional(),
        itemDescription: z.string().optional(),
        group: z.string().optional(),
        location: z.string().optional(),
        itemType: z.string().optional(),
        system: z.string().optional(),
        qtyRequired: z.coerce.number().int().min(0).optional(),
        qtyOrdered: z.coerce.number().int().min(0).optional(),
        qtyFromLocker: z.coerce.number().int().min(0).optional(),
        qtyStaged: z.coerce.number().int().min(0).nullable().optional(),
        qtyInstalled: z.coerce.number().int().min(0).nullable().optional(),
        costPerUnit: moneyField,
        discount: moneyField,
        vendor: z.string().optional(),
        brand: z.string().optional(),
        modelPartSku: z.string().optional(),
        inBinReady: z.string().optional(),
        installed: z.string().optional(),
        // Ben (Dec 9): the table sends Tested = No with Returned; the Replit app's schema dropped it.
        testedProvisioned: z.string().optional(),
        pickupLocation1: z.string().optional(),
        pickupLocation2: z.string().optional(),
        lastUpdatedStatus1: z.string().optional(),
        lastUpdatedStatus2: z.string().optional(),
        installLocation: z.string().optional(),
        serialMacIp: z.string().optional(),
        comments: z.string().optional(),
      });
      
      const parsed = updateItemSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid item data", errors: parsed.error.flatten() });
      }
      
      const oldItem = await storage.getItem(req.params.id);
      const blocked = humanRequired(req, parsed.data, oldItem as Record<string, unknown> | undefined);
      if (blocked) return res.status(403).json(blocked);
      if (parsed.data.lastUpdatedStatus1 !== undefined) parsed.data.lastUpdatedStatus1 = normalizeEquipmentStatus(parsed.data.lastUpdatedStatus1);
      
      const updateData: Record<string, any> = {
        ...parsed.data,
        updatedByUserId: user?.id || null,
        costPerUnit: parsed.data.costPerUnit !== undefined ? String(parsed.data.costPerUnit) : undefined,
        discount: parsed.data.discount !== undefined ? String(parsed.data.discount) : undefined,
      };

      // Pickup fields are locked to the active pickup_location dropdown. A
      // value equal to the one already stored is accepted as-is, so items
      // with older nonstandard values stay editable; only changes are checked.
      let pickupOptions: string[] | undefined;
      const loadPickupOptions = async () => (pickupOptions ??= await activePickupLocationOptions());
      if (PICKUP_FIELDS.some(field => updateData[field] !== undefined && String(updateData[field]).trim() !== "" &&
          String(updateData[field]).trim().toLowerCase() !== String(oldItem?.[field] ?? "").trim().toLowerCase())) {
        await loadPickupOptions();
      }
      {
        const pickupError = applyPickupRules(updateData, pickupOptions ?? [], oldItem ?? null);
        if (pickupError) return res.status(400).json(pickupErrorBody(pickupError));
      }

      const statusChanged = parsed.data.lastUpdatedStatus1 && 
        (!oldItem || parsed.data.lastUpdatedStatus1.toLowerCase() !== (oldItem.lastUpdatedStatus1 || "").toLowerCase());

      const naStatuses = ["couriered", "client supplied", "on-site", "onsite"];

      if (parsed.data.lastUpdatedStatus1) {
        const statusLower = parsed.data.lastUpdatedStatus1.toLowerCase();
        if (naStatuses.includes(statusLower)) {
          updateData.inBinReady = "N/A";
        } else if (statusLower === "van") {
          updateData.inBinReady = "Taken";
        } else if (statusChanged && oldItem && naStatuses.includes((oldItem.lastUpdatedStatus1 || "").toLowerCase())) {
          updateData.inBinReady = "No";
        }
        // Auto-fill only when Pickup 1 would otherwise be empty (nothing sent
        // and nothing stored); never overwrite an existing value.
        const effectivePickup1 = updateData.pickupLocation1 !== undefined
          ? updateData.pickupLocation1
          : oldItem?.pickupLocation1;
        if (statusChanged && !String(effectivePickup1 ?? "").trim()) {
          if (statusLower === "courier" || statusLower === "couriered") {
            updateData.pickupLocation1 = officialPickupSpelling(ON_SITE_PICKUP, await loadPickupOptions());
          } else if (statusLower === "inventory") {
            updateData.pickupLocation1 = officialPickupSpelling(LOCKER_PICKUP, await loadPickupOptions());
          }
        }
        if (statusChanged && statusLower === "ordered" && oldItem) {
          updateData.qtyOrdered = oldItem.qtyRequired || 0;
        }
      }

      if (parsed.data.inBinReady === "Taken" && !parsed.data.lastUpdatedStatus1) {
        updateData.lastUpdatedStatus1 = "Van";
      }
      
      const item = await storage.updateItem(req.params.id, updateData);
      
      if (!item) {
        return res.status(404).json({ message: "Item not found" });
      }

      // Log changes only if user is authenticated
      if (oldItem && user?.id) {
        const changes = Object.keys(updateData).filter(key => {
          if (key === "updatedByUserId" || updateData[key] === undefined) return false;
          const oldVal = String((oldItem as any)[key] ?? "");
          const newVal = String((item as any)[key] ?? "");
          return oldVal !== newVal;
        });

        for (const fieldName of changes) {
          await storage.createActivityLog({
            itemId: item.id,
            userId: user.id,
            userName: [user.firstName, user.lastName].filter(Boolean).join(" ") || "Unknown",
            fieldName,
            oldValue: String((oldItem as any)[fieldName] ?? ""),
            newValue: String((item as any)[fieldName] ?? ""),
            changeType: "update",
          });
        }
      }

      res.json(item);
    } catch (error) {
      console.error("Error updating item:", error);
      res.status(500).json({ message: "Failed to update item" });
    }
  });

  app.post("/api/items/:id/duplicate", isAuthenticated, async (req, res) => {
    try {
      const original = await storage.getItem(req.params.id);
      if (!original) {
        return res.status(404).json({ message: "Item not found" });
      }
      const user = (req as any).user;
      const { id, createdAt, updatedAt, ...rest } = original as any;
      const newItem = await storage.createItem({
        ...rest,
        updatedByUserId: user?.claims?.sub || null,
      });
      res.status(201).json(newItem);
    } catch (error) {
      console.error("Error duplicating item:", error);
      res.status(500).json({ message: "Failed to duplicate item" });
    }
  });

  app.delete("/api/items/:id", isAuthenticated, async (req, res) => {
    try {
      await storage.deleteItem(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting item:", error);
      res.status(500).json({ message: "Failed to delete item" });
    }
  });

  // Rename system or location for all items in a project
  app.patch("/api/projects/:id/rename-group", isAuthenticated, async (req, res) => {
    try {
      const { field, oldValue, newValue } = req.body;
      if (!field || !oldValue || !newValue) {
        return res.status(400).json({ message: "field, oldValue, and newValue are required" });
      }
      if (field !== "system" && field !== "location") {
        return res.status(400).json({ message: "field must be 'system' or 'location'" });
      }
      if (typeof newValue !== "string" || newValue.trim().length === 0) {
        return res.status(400).json({ message: "newValue must be a non-empty string" });
      }
      
      const projectId = req.params.id;
      const items = await storage.getItemsByProject(projectId);
      const matchingItems = items.filter(item => {
        if (field === "system") return (item.system || "Uncategorized") === oldValue;
        return (item.location || "General") === oldValue;
      });
      
      let updatedCount = 0;
      for (const item of matchingItems) {
        await storage.updateItem(item.id, { [field]: newValue.trim() });
        updatedCount++;
      }
      
      res.json({ updatedCount });
    } catch (error) {
      console.error("Error renaming group:", error);
      res.status(500).json({ message: "Failed to rename group" });
    }
  });

  // Item Activity Log
  app.get("/api/items/:id/activity", isAuthenticated, async (req, res) => {
    try {
      const logs = await storage.getActivityLogByItem(req.params.id);
      res.json(logs);
    } catch (error) {
      console.error("Error fetching activity log:", error);
      res.status(500).json({ message: "Failed to fetch activity log" });
    }
  });

  // Item Comments
  app.get("/api/items/:id/comments", isAuthenticated, async (req, res) => {
    try {
      const comments = await storage.getCommentsByItem(req.params.id);
      res.json(comments);
    } catch (error) {
      console.error("Error fetching comments:", error);
      res.status(500).json({ message: "Failed to fetch comments" });
    }
  });

  app.post("/api/items/:id/comments", isAuthenticated, async (req, res) => {
    try {
      const user = (req as any).user;
      
      // Validate comment data
      const createCommentSchema = z.object({
        content: z.string().min(1).max(10000),
      });
      
      const parsed = createCommentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid comment data", errors: parsed.error.flatten() });
      }
      
      const comment = await storage.createComment({
        itemId: req.params.id,
        userId: user?.claims?.sub || null,
        userName: user?.claims?.first_name ? `${user.claims.first_name} ${user.claims.last_name || ""}`.trim() : null,
        content: parsed.data.content,
      });
      res.status(201).json(comment);
    } catch (error) {
      console.error("Error creating comment:", error);
      res.status(500).json({ message: "Failed to create comment" });
    }
  });

  // ============= DROPDOWN OPTIONS =============
  app.get("/api/dropdown-options", isAuthenticated, async (req, res) => {
    try {
      const options = await storage.getDropdownOptions();
      res.json(options);
    } catch (error) {
      console.error("Error fetching dropdown options:", error);
      res.status(500).json({ message: "Failed to fetch dropdown options" });
    }
  });

  app.get("/api/item-locations", isAuthenticated, async (_req, res) => {
    try {
      res.json(await storage.getDToolsItemLocations());
    } catch (error) {
      console.error("Error fetching item locations:", error);
      res.status(500).json({ message: "Failed to fetch item locations" });
    }
  });

  app.post("/api/dropdown-options", isAuthenticated, async (req, res) => {
    try {
      // Validate dropdown option data
      const createOptionSchema = z.object({
        type: z.string().min(1).max(50),
        value: z.string().min(1).max(255),
        sortOrder: z.number().int().optional(),
        isActive: z.boolean().optional(),
      });
      
      const parsed = createOptionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid option data", errors: parsed.error.flatten() });
      }
      
      const option = await storage.createDropdownOption(parsed.data);
      res.status(201).json(option);
    } catch (error) {
      console.error("Error creating dropdown option:", error);
      res.status(500).json({ message: "Failed to create dropdown option" });
    }
  });

  app.patch("/api/dropdown-options/:id", isAuthenticated, requireRole(["Admin"]), async (req, res) => {
    try {
      // Validate dropdown option update data
      const updateOptionSchema = z.object({
        type: z.string().min(1).max(50).optional(),
        value: z.string().min(1).max(255).optional(),
        color: z.string().max(50).nullable().optional(),
        sortOrder: z.number().int().optional(),
        isActive: z.boolean().optional(),
      });
      
      const parsed = updateOptionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid option data", errors: parsed.error.flatten() });
      }
      
      const option = await storage.updateDropdownOption(req.params.id, parsed.data);
      if (!option) {
        return res.status(404).json({ message: "Option not found" });
      }
      res.json(option);
    } catch (error) {
      console.error("Error updating dropdown option:", error);
      res.status(500).json({ message: "Failed to update dropdown option" });
    }
  });

  app.post("/api/dropdown-options/reorder", isAuthenticated, requireRole(["Admin"]), async (req, res) => {
    try {
      const reorderSchema = z.object({
        items: z.array(z.object({
          id: z.string(),
          sortOrder: z.number().int(),
        })),
      });
      const parsed = reorderSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid reorder data", errors: parsed.error.flatten() });
      }
      for (const item of parsed.data.items) {
        await storage.updateDropdownOption(item.id, { sortOrder: item.sortOrder });
      }
      res.json({ success: true });
    } catch (error) {
      console.error("Error reordering dropdown options:", error);
      res.status(500).json({ message: "Failed to reorder options" });
    }
  });

  // SPN-040: adds the SOP statuses an install is missing, at the end of the list (existing options, their
  // order and colors are never changed, so package sync keeps its ranks). Admins only; safe to run again.
  app.post("/api/dropdown-options/sop-statuses", isAuthenticated, requireRole(["Admin"]), async (_req, res) => {
    try {
      const existing = await storage.getDropdownOptionsByType("status");
      const have = new Set(existing.map(o => normalizeEquipmentStatus(o.value.trim()).toLowerCase()));
      let next = existing.reduce((max, o) => Math.max(max, o.sortOrder || 0), 0) + 1;
      const added: string[] = [];
      for (const status of EQUIPMENT_STATUSES) {
        if (have.has(status.value.toLowerCase())) continue;
        await storage.createDropdownOption({ type: "status", value: status.value, color: status.color, sortOrder: next++, isActive: true });
        added.push(status.label);
      }
      res.json({ added });
    } catch (error) {
      console.error("Error adding SOP statuses:", error);
      res.status(500).json({ message: "Failed to add statuses" });
    }
  });

  app.delete("/api/dropdown-options/:id", isAuthenticated, requireRole(["Admin"]), async (req, res) => {
    try {
      await storage.deleteDropdownOption(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting dropdown option:", error);
      res.status(500).json({ message: "Failed to delete dropdown option" });
    }
  });

  // ============= EXCEL IMPORT/EXPORT =============
  
  // Column mapping from Excel headers to database fields
  const columnMapping: Record<string, string> = {
    "location": "location",
    "room": "location",
    "area": "location",
    "zone": "location",
    "group": "system",
    "system": "system",
    "entertainment": "system",
    "audio & video": "system",
    "audio/video": "system",
    "av": "system",
    "item type": "itemType",
    "item name / description": "itemName",
    "item name": "itemName",
    "name": "itemName",
    "short description": "itemDescription",
    "description": "itemDescription",
    "qty required": "qtyRequired",
    "quantity": "qtyRequired",
    "qty ordered": "qtyOrdered",
    "qty from locker": "qtyFromLocker",
    "pick up location 1": "pickupLocation1",
    "pickup location 1": "pickupLocation1",
    "pick up location 2": "pickupLocation2",
    "pickup location 2": "pickupLocation2",
    "last updated status 1": "lastUpdatedStatus1",
    "status 1": "lastUpdatedStatus1",
    "last updated status 2": "lastUpdatedStatus2",
    "status 2": "lastUpdatedStatus2",
    "in a bin/ready for pickup": "inBinReady",
    "in a bin": "inBinReady",
    "ready for pickup": "inBinReady",
    "install location": "installLocation",
    "installed?": "installed",
    "installed": "installed",
    "serial / mac / ip": "serialMacIp",
    "serial": "serialMacIp",
    "mac": "serialMacIp",
    "cost (per unit)": "costPerUnit",
    "cost per unit": "costPerUnit",
    "cost": "costPerUnit",
    "msrp": "costPerUnit",
    "discount": "discount",
    "discount %": "discount",
    "discount amount": "discount",
    "extended cost": "extendedCost",
    "warranty / return window": "warrantyReturnWindow",
    "warranty": "warrantyReturnWindow",
    "invoice / po #": "invoicePoNumber",
    "invoice": "invoicePoNumber",
    "po #": "invoicePoNumber",
    "comments / notes": "comments",
    "brand": "brand",
    "manufacturer": "brand",
    "part number": "modelPartSku",
    "part #": "modelPartSku",
    "model": "_model",
    "model number": "_model",
    "sku": "modelPartSku",
    "model / part # / sku": "modelPartSku",
    "supplier": "whoSuppliesItem",
    "who supplies": "whoSuppliesItem",
    "who supplies item": "whoSuppliesItem",
    "project name": "_projectName",
    "comments": "comments",
    "notes": "comments",
    "backend": "backend",
    "category": "category",
    "vendor": "vendor",
    "client supplied": "_clientSupplied",
    "client": "_clientSupplied",
    "order date": "orderDate",
    "estimated arrival date": "estimatedArrivalDate",
    "actual arrival date": "actualArrivalDate",
    "tested / provisioned?": "testedProvisioned",
    "tested": "testedProvisioned",
    "provisioned": "testedProvisioned",
  };

  app.post("/api/import/excel", isAuthenticated, requireRole(["Admin", "Manager"]), (upload.single("file") as any), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No file uploaded" });
      }

      const user = (req as any).user;
      const workbook = XLSX.read(req.file.buffer, { type: "buffer" });
      let pickupOptionsCache: string[] | undefined;
      const importPickupOptions = async () => (pickupOptionsCache ??= await activePickupLocationOptions());
      
      const result = {
        success: true,
        projectsCreated: 0,
        itemsCreated: 0,
        rowsSkipped: 0,
        unmappedColumns: [] as string[],
        errors: [] as string[],
        projects: [] as { name: string; itemCount: number; id: string }[],
      };

      // Skip template sheet
      const sheetsToImport = workbook.SheetNames.filter(
        name => !name.toLowerCase().includes("template")
      );

      for (const sheetName of sheetsToImport) {
        try {
          const worksheet = workbook.Sheets[sheetName];
          const jsonData = XLSX.utils.sheet_to_json(worksheet, { header: 1 }) as any[][];
          
          if (jsonData.length < 2) {
            result.rowsSkipped++;
            continue;
          }

          // First row is headers
          const headers = (jsonData[0] as string[]).map(h => String(h || "").toLowerCase().trim());
          
          // Track unmapped columns
          headers.forEach(header => {
            if (header && !columnMapping[header] && !result.unmappedColumns.includes(header)) {
              result.unmappedColumns.push(header);
            }
          });

          // Create project for this sheet
          const project = await storage.createProject({
            name: sheetName,
            status: "Active",
            createdById: user?.claims?.sub || null,
          });
          result.projectsCreated++;

          let sheetItemCount = 0;

          // Process data rows
          for (let i = 1; i < jsonData.length; i++) {
            const row = jsonData[i];
            if (!row || row.length === 0) {
              result.rowsSkipped++;
              continue;
            }

            // Build item from row
            const itemData: Partial<InsertItem> = {
              projectId: project.id,
              updatedByUserId: user?.claims?.sub || null,
            };

            let hasItemName = false;
            
            headers.forEach((header, colIndex) => {
              let cellValue = row[colIndex];
              if (cellValue === undefined || cellValue === null || cellValue === "") return;

              const fieldName = columnMapping[header];
              if (!fieldName) return;

              if (fieldName === "itemName" && cellValue) {
                hasItemName = true;
              }

              // Transform "Entertainment" to "Audio & Video" for the system field
              if (fieldName === "system" && String(cellValue).toLowerCase() === "entertainment") {
                cellValue = "Audio & Video";
              }
              
              // Transform "Extra Parts & Materials" to "Sundries" for the system field
              if (fieldName === "system" && String(cellValue).toLowerCase() === "extra parts & materials") {
                cellValue = "Sundries";
              }

              // Handle different data types
              if (["qtyRequired", "qtyOrdered", "qtyFromLocker"].includes(fieldName)) {
                (itemData as any)[fieldName] = parseInt(String(cellValue)) || 0;
              } else if (fieldName === "costPerUnit" || fieldName === "discount") {
                const numValue = parseFloat(String(cellValue).replace(/[$,%]/g, "")) || 0;
                (itemData as any)[fieldName] = String(numValue);
              } else if (["orderDate", "estimatedArrivalDate", "actualArrivalDate"].includes(fieldName)) {
                // Handle Excel date serial numbers
                if (typeof cellValue === "number") {
                  const date = XLSX.SSF.parse_date_code(cellValue);
                  if (date) {
                    (itemData as any)[fieldName] = `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`;
                  }
                } else {
                  (itemData as any)[fieldName] = String(cellValue);
                }
              } else {
                (itemData as any)[fieldName] = String(cellValue);
              }
            });

            // Construct itemName from Brand + Model (overrides any existing itemName that may include part numbers)
            const tempModel = (itemData as any)._model;
            const brand = (itemData as any).brand || "";
            if (brand || tempModel) {
              // Build item name from Brand + Model only (not Part Number)
              const nameParts = [brand, tempModel].filter(Boolean);
              if (nameParts.length > 0) {
                (itemData as any).itemName = nameParts.join(" ");
                hasItemName = true;
              }
            }
            // Remove temporary _model field
            delete (itemData as any)._model;

            // Skip rows without item names (likely section headers)
            if (!hasItemName) {
              result.rowsSkipped++;
              continue;
            }

            // Transform system to "Sundries" if item name is "Extra Parts & Materials"
            const itemName = (itemData as any).itemName || "";
            if (itemName.toLowerCase() === "extra parts & materials") {
              (itemData as any).system = "Sundries";
            }

            // Unknown pickup values become empty; the import never fails on them.
            for (const dropped of sanitizeImportedPickups(itemData as Record<string, unknown>, await importPickupOptions())) {
              console.warn(`Excel import: cleared unknown ${dropped.field} ${JSON.stringify(dropped.value)} (project ${JSON.stringify(project.name)}, sheet ${JSON.stringify(sheetName)}, row ${i + 1})`);
            }

            await storage.createItem(itemData as InsertItem);
            result.itemsCreated++;
            sheetItemCount++;
          }

          const importedItems = await storage.getItemsByProject(project.id);
          autoMatchManualsForItems(importedItems.map(i => ({
            id: i.id, itemName: i.itemName, brand: i.brand, modelPartSku: i.modelPartSku,
          }))).catch(err => console.error("Auto-match manuals failed:", err.message));

          result.projects.push({
            name: sheetName,
            itemCount: sheetItemCount,
            id: project.id,
          });

        } catch (sheetError: any) {
          result.errors.push(`Error processing sheet "${sheetName}": ${sheetError.message}`);
        }
      }

      res.json(result);
    } catch (error: any) {
      console.error("Error importing Excel:", error);
      res.status(500).json({ message: error.message || "Failed to import Excel file" });
    }
  });

  // Import CSV with auto-mapping
  app.post("/api/import/csv", isAuthenticated, requireRole(["Admin", "Manager"]), (upload.single("file") as any), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No file uploaded" });
      }

      const user = (req as any).user;
      const defaultProjectName = req.body.projectName || req.file.originalname.replace(/\.csv$/i, "");
      let pickupOptionsCache: string[] | undefined;
      const importPickupOptions = async () => (pickupOptionsCache ??= await activePickupLocationOptions());
      
      const result = {
        success: true,
        projectsCreated: 0,
        itemsCreated: 0,
        rowsSkipped: 0,
        skippedRows: [] as { rowNumber: number; reason: string }[],
        unmappedColumns: [] as string[],
        errors: [] as string[],
        projects: [] as { name: string; itemCount: number; id: string }[],
      };

      // Parse CSV content using Papa Parse (handles multi-line cells correctly)
      const csvContent = req.file.buffer.toString("utf-8");
      const parseResult = parseCsvRecords(csvContent);
      
      if (parseResult.errors.length > 0) {
        console.warn("CSV parse warnings:", parseResult.errors);
      }
      
      const rows = parseResult.records;
      
      if (rows.length < 2) {
        return res.status(400).json({ message: "CSV file must have at least a header row and one data row" });
      }

      const headers = rows[0].values.map(h => String(h || "").toLowerCase().trim());
      
      // Check if there's a "project name" column
      const projectNameColIndex = headers.findIndex(h => columnMapping[h] === "_projectName");
      
      // Track unmapped columns (exclude internal markers like _projectName)
      headers.forEach(header => {
        const mapped = columnMapping[header];
        if (header && !mapped && !result.unmappedColumns.includes(header)) {
          result.unmappedColumns.push(header);
        }
      });

      // Group rows by project name if column exists
      const projectsMap = new Map<string, { id: string; itemCount: number }>();

      // Find system column index and collect unique system values
      const systemColIndex = headers.findIndex(h => columnMapping[h] === "system");
      const uniqueSystems = new Set<string>();
      
      if (systemColIndex >= 0) {
        for (let i = 1; i < rows.length; i++) {
          const row = rows[i].values;
          if (!row || row.length === 0) continue;
          
          let systemValue = row[systemColIndex];
          if (systemValue && typeof systemValue === "string") {
            systemValue = systemValue.trim();
            if (systemValue.toLowerCase() === "entertainment") {
              systemValue = "Audio & Video";
            }
            if (systemValue.toLowerCase() === "extra parts & materials") {
              systemValue = "Sundries";
            }
            if (systemValue) {
              uniqueSystems.add(systemValue);
            }
          }
        }
      }

      // Create missing system dropdown options
      if (uniqueSystems.size > 0) {
        const existingOptions = await storage.getDropdownOptionsByType("system");
        const existingValues = new Set(existingOptions.map(o => o.value.toLowerCase()));
        
        for (const systemValue of Array.from(uniqueSystems)) {
          if (!existingValues.has(systemValue.toLowerCase())) {
            await storage.createDropdownOption({
              type: "system",
              value: systemValue,
            });
          }
        }
      }

      // Process data rows
      for (let i = 1; i < rows.length; i++) {
        const record = rows[i];
        const row = record.values;

        // Get project name from row or use default
        let projectName = defaultProjectName;
        if (projectNameColIndex >= 0 && row[projectNameColIndex]) {
          projectName = row[projectNameColIndex];
        }

        // Validate mapped item fields before creating a project. This prevents
        // section/description-only rows from leaving empty projects behind.
        const mappedItem = mapCsvItemRow(headers, row, columnMapping);
        if (mappedItem.skipReason) {
          result.rowsSkipped++;
          result.skippedRows.push({
            rowNumber: record.rowNumber,
            reason: mappedItem.skipReason,
          });
          continue;
        }

        // Get or create project
        let projectInfo = projectsMap.get(projectName);
        if (!projectInfo) {
          const project = await storage.createProject({
            name: projectName,
            status: "Active",
            createdById: user?.claims?.sub || null,
          });
          projectInfo = { id: project.id, itemCount: 0 };
          projectsMap.set(projectName, projectInfo);
          result.projectsCreated++;
        }

        // Build item from mapped fields. Missing optional trailing columns are valid.
        const itemData: Partial<InsertItem> & Record<string, unknown> = {
          ...mappedItem.itemData,
          projectId: projectInfo.id,
          updatedByUserId: user?.claims?.sub || null,
        };

        const itemName = (itemData as any).itemName || "";

        // Transform system to "Sundries" if item name is "Extra Parts & Materials"
        if (itemName.toLowerCase() === "extra parts & materials") {
          (itemData as any).system = "Sundries";
        }

        // Handle client supplied items
        const clientSupplied = (itemData as any)._clientSupplied;
        if (clientSupplied && String(clientSupplied).toLowerCase() === "yes") {
          (itemData as any).lastUpdatedStatus1 = "Client Supplied";
          (itemData as any).inBinReady = "Yes";
        }
        delete (itemData as any)._clientSupplied;

        // Unknown pickup values become empty; the import never fails on them.
        for (const dropped of sanitizeImportedPickups(itemData as Record<string, unknown>, await importPickupOptions())) {
          console.warn(`CSV import: cleared unknown ${dropped.field} ${JSON.stringify(dropped.value)} (project ${JSON.stringify(projectName)}, row ${record.rowNumber})`);
        }

        await storage.createItem(itemData as InsertItem);
        result.itemsCreated++;
        projectInfo.itemCount++;
      }

      // Auto-match manuals for all imported projects
      const projectEntries = Array.from(projectsMap.values());
      for (const info of projectEntries) {
        const importedItems = await storage.getItemsByProject(info.id);
        autoMatchManualsForItems(importedItems.map(i => ({
          id: i.id, itemName: i.itemName, brand: i.brand, modelPartSku: i.modelPartSku,
        }))).catch(err => console.error("Auto-match manuals failed:", err.message));
      }

      // Pull client info from Google Calendar for each imported project (non-blocking per project)
      projectsMap.forEach((info, name) => {
        syncProjectClientInfoFromCalendar(info.id, name).catch(err =>
          console.error(`Calendar client info sync failed for "${name}":`, err.message)
        );
      });

      // Build projects result
      projectsMap.forEach((info, name) => {
        result.projects.push({
          name,
          itemCount: info.itemCount,
          id: info.id,
        });
      });

      res.json(result);
    } catch (error: any) {
      console.error("Error importing CSV:", error);
      res.status(500).json({ message: error.message || "Failed to import CSV file" });
    }
  });

  // Export project to Excel
  app.get("/api/projects/:id/export/excel", isAuthenticated, requireFeature("exports"), async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }

      const items = await storage.getItemsByProject(req.params.id);
      if ((req as any).mcpFileLimit && items.length > 2000) return res.status(413).json({ message: "Maximum 2000 items per MCP export" });

      // Create worksheet data with canonical column order
      const headers = [
        "Group", "System", "Item Type", "Item Name / Description",
        "Qty Required", "Qty Ordered", "Qty From Locker",
        "Pick Up Location 1", "Pick Up Location 2",
        "Last Updated Status 1", "Last Updated Status 2",
        "In a Bin/Ready for pickup", "Install Location", "Installed?",
        "Serial / MAC / IP", "Cost (per unit)", "Extended Cost",
        "Warranty / Return Window", "Invoice / PO #", "Comments / Notes",
        "Backend", "Brand", "Category", "Who Supplies Item", "Vendor",
        "Order Date", "Estimated Arrival Date", "Actual Arrival Date",
        "Model / Part # / SKU", "Tested / Provisioned?"
      ];

      const data = items.map(item => [
        item.group || "",
        item.system || "",
        item.itemType || "",
        item.itemName || "",
        item.qtyRequired || 0,
        item.qtyOrdered || 0,
        item.qtyFromLocker || 0,
        item.pickupLocation1 || "",
        item.pickupLocation2 || "",
        item.lastUpdatedStatus1 || "",
        item.lastUpdatedStatus2 || "",
        item.inBinReady || "",
        item.installLocation || "",
        item.installed || "",
        item.serialMacIp || "",
        parseFloat(item.costPerUnit || "0"),
        parseFloat(item.extendedCost || "0"),
        item.warrantyReturnWindow || "",
        item.invoicePoNumber || "",
        item.comments || "",
        item.backend || "",
        item.brand || "",
        item.category || "",
        item.whoSuppliesItem || "",
        item.vendor || "",
        item.orderDate || "",
        item.estimatedArrivalDate || "",
        item.actualArrivalDate || "",
        item.modelPartSku || "",
        item.testedProvisioned || "",
      ]);

      const worksheet = XLSX.utils.aoa_to_sheet([headers, ...data]);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, project.name.substring(0, 31));

      const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });

      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${project.name}.xlsx"`);
      res.send(buffer);
    } catch (error) {
      console.error("Error exporting to Excel:", error);
      res.status(500).json({ message: "Failed to export to Excel" });
    }
  });

  // Export project to CSV
  app.get("/api/projects/:id/export/csv", isAuthenticated, requireFeature("exports"), async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }

      const items = await storage.getItemsByProject(req.params.id);
      if ((req as any).mcpFileLimit && items.length > 2000) return res.status(413).json({ message: "Maximum 2000 items per MCP export" });

      const headers = [
        "Group", "System", "Item Type", "Item Name",
        "Qty Required", "Qty Ordered", "Qty From Locker",
        "Pickup Location 1", "Pickup Location 2",
        "Status 1", "Status 2", "Ready for Pickup",
        "Install Location", "Installed", "Serial/MAC/IP",
        "Cost Per Unit", "Extended Cost", "Warranty",
        "Invoice/PO", "Comments", "Backend", "Brand",
        "Category", "Who Supplies", "Vendor", "Order Date",
        "Est. Arrival", "Actual Arrival", "Model/SKU", "Tested"
      ];

      const data = items.map(item => [
        item.group || "",
        item.system || "",
        item.itemType || "",
        item.itemName || "",
        item.qtyRequired || 0,
        item.qtyOrdered || 0,
        item.qtyFromLocker || 0,
        item.pickupLocation1 || "",
        item.pickupLocation2 || "",
        item.lastUpdatedStatus1 || "",
        item.lastUpdatedStatus2 || "",
        item.inBinReady || "",
        item.installLocation || "",
        item.installed || "",
        item.serialMacIp || "",
        item.costPerUnit || 0,
        item.extendedCost || 0,
        item.warrantyReturnWindow || "",
        item.invoicePoNumber || "",
        item.comments || "",
        item.backend || "",
        item.brand || "",
        item.category || "",
        item.whoSuppliesItem || "",
        item.vendor || "",
        item.orderDate || "",
        item.estimatedArrivalDate || "",
        item.actualArrivalDate || "",
        item.modelPartSku || "",
        item.testedProvisioned || "",
      ]);

      const worksheet = XLSX.utils.aoa_to_sheet([headers, ...data]);
      const csv = XLSX.utils.sheet_to_csv(worksheet);

      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename="${project.name}.csv"`);
      res.send(csv);
    } catch (error) {
      console.error("Error exporting to CSV:", error);
      res.status(500).json({ message: "Failed to export to CSV" });
    }
  });

  // ============= ADMIN: USER MANAGEMENT =============
  
  // Get all users (admin only)
  // ProTech OS: the app's user list and role/status/delete routes are replaced by Admin → Users (D-07).

  // Google Calendar integration - pull client contact info from a matching calendar event
  app.post("/api/projects/:id/sync-calendar", isAuthenticated, requireFeature("calendar_sync"), async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }
      // ProTech OS: say plainly that Google Calendar isn't connected (rather than "no match found"), and don't
      // record a check that didn't happen. It reads the calendar connected in Admin → Integrations (D-44).
      if (!(await calendarConnected())) return res.status(503).json({ message: CALENDAR_NOT_CONNECTED });
      const searchName = project.clientName || project.name;
      const info = await findClientInfoInCalendar(searchName);
      if (!info) {
        await storage.updateProject(project.id, { calendarLastSyncAt: new Date() } as any);
        return res.json({ found: false, message: `No calendar event with client details found for "${searchName}"` });
      }
      const updates: Record<string, any> = { calendarLastSyncAt: new Date() };
      if (info.address && !project.siteAddress) updates.siteAddress = info.address;
      if (info.phone) updates.clientPhone = info.phone;
      if (info.email) updates.clientEmail = info.email;
      const updated = await storage.updateProject(project.id, updates as any);
      res.json({ found: true, eventTitle: info.eventTitle, eventDate: info.eventDate, info, project: updated });
    } catch (error: any) {
      console.error("Error syncing calendar client info:", error);
      res.status(500).json({ message: error.message || "Failed to sync client info from Google Calendar" });
    }
  });

  app.get("/api/settings/package-sync", isAuthenticated, async (_req, res) => {
    try {
      const enabled = await storage.getPackageSyncEnabled();
      res.json({ enabled });
    } catch (error) {
      console.error("Error loading package sync setting:", error);
      res.status(500).json({ message: "Failed to load package sync setting" });
    }
  });

  app.patch("/api/settings/package-sync", isAuthenticated, requireRole(["Admin"]), async (req, res) => {
    try {
      const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "enabled must be a boolean" });
      }
      const before = await getFeatureSettings();
      const settings = await setFeatureRequested("package_sync", parsed.data.enabled);
      await auditFeatureToggle(
        req,
        "package_sync",
        before.requestedFeatures.package_sync,
        parsed.data.enabled,
      );
      res.json({ enabled: settings.requestedFeatures.package_sync });
    } catch (error) {
      console.error("Error updating package sync setting:", error);
      res.status(500).json({ message: "Failed to update package sync setting" });
    }
  });

  // Existing page/manual/MCP trigger; deterministic implementation.
  app.post("/api/projects/:id/sync-packages", isAuthenticated, requireFeature("package_sync"), async (req, res) => {
    try {
      const { syncProjectPackages } = await import("./package-sync");
      res.json(await syncProjectPackages(req.params.id, (req as any).mcpFileLimit ? "mcp" : "project_request"));
    } catch (error) {
      res.status(502).json({ matches: [], synced: 0, message: "Package sync unavailable; check tracker configuration" });
    }
  });

  // Get audit logs (admin only)

  app.get("/api/admin/audit", isAuthenticated, requireAdmin, async (req, res) => {
    try {
      const limit = parseInt(req.query.limit as string) || 100;
      const offset = parseInt(req.query.offset as string) || 0;
      
      const logs = await authStorage.getAuditLogs(limit, offset);
      res.json(logs);
    } catch (error) {
      console.error("Error fetching audit logs:", error);
      res.status(500).json({ message: "Failed to fetch audit logs" });
    }
  });

  // ============= PRODUCT MANUALS =============

  app.get("/api/manuals", isAuthenticated, requireFeature("manuals"), async (_req, res) => {
    try {
      const manuals = await storage.getProductManuals();
      res.json(manuals);
    } catch (error) {
      console.error("Error fetching manuals:", error);
      res.status(500).json({ message: "Failed to fetch manuals" });
    }
  });

  app.post("/api/manuals/upload", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manual_uploads"), (pdfUpload.single("file") as any), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No PDF file uploaded" });
      }
      const name = req.body.name || req.file.originalname.replace(/\.pdf$/i, "");
      const user = (req as any).user;

      const objectName = `manuals/${req.file.filename}`;
      let fileUrl: string;
      try {
        fileUrl = await uploadToObjectStorage(req.file.path, objectName);
        fs.unlinkSync(req.file.path);
      } catch (osErr) {
        console.error("Object storage upload failed, using local file:", osErr);
        fileUrl = `/uploads/manuals/${req.file.filename}`;
      }

      const manual = await storage.createProductManual({
        name,
        fileName: req.file.originalname,
        fileUrl,
        fileSize: req.file.size,
        uploadedBy: user?.claims?.sub || null,
      });

      res.status(201).json(manual);
    } catch (error) {
      console.error("Error uploading manual:", error);
      res.status(500).json({ message: "Failed to upload manual" });
    }
  });

  app.post("/api/manuals/add-link", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manual_uploads"), requireFeature("manual_matching"), async (req, res) => {
    try {
      const { name, url } = req.body;
      if (!name || !url) {
        return res.status(400).json({ message: "Name and URL are required" });
      }
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        return res.status(400).json({ message: "Invalid URL" });
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        return res.status(400).json({ message: "URL must use http or https" });
      }
      const user = (req as any).user;
      const manual = await storage.createProductManual({
        name,
        fileName: "__link__",
        fileUrl: url,
        fileSize: 0,
        uploadedBy: user?.claims?.sub || null,
      });
      res.status(201).json(manual);
    } catch (error) {
      console.error("Error adding manual link:", error);
      res.status(500).json({ message: "Failed to add manual link" });
    }
  });

  app.delete("/api/manuals/:id", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manual_uploads"), async (req, res) => {
    try {
      const manual = await storage.getProductManual(req.params.id);
      if (!manual) {
        return res.status(404).json({ message: "Manual not found" });
      }
      const location = manualLocation(manual.fileUrl);
      if (location.objectName) {
        await deleteFromObjectStorage(location.objectName);
      } else if (location.local && fs.existsSync(location.local)) {
        const local = await checkedLocalManual(manual.fileUrl);
        fs.unlinkSync(local.path);
      }
      await storage.deleteProductManual(req.params.id);
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting manual:", error);
      res.status(500).json({ message: "Failed to delete manual" });
    }
  });

  app.get("/api/items/:id/manuals", isAuthenticated, requireFeature("manuals"), async (req, res) => {
    try {
      const manuals = await storage.getItemManuals(req.params.id);
      res.json(manuals);
    } catch (error) {
      console.error("Error fetching item manuals:", error);
      res.status(500).json({ message: "Failed to fetch item manuals" });
    }
  });

  app.post("/api/items/:id/manuals", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manual_matching"), async (req, res) => {
    try {
      const { manualId } = req.body;
      if (!manualId) return res.status(400).json({ message: "manualId required" });
      const link = await storage.linkItemManual(req.params.id, manualId);
      res.status(201).json(link);
    } catch (error) {
      console.error("Error linking manual:", error);
      res.status(500).json({ message: "Failed to link manual" });
    }
  });

  app.delete("/api/item-manuals/:id", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manual_matching"), async (req, res) => {
    try {
      await storage.unlinkItemManual(req.params.id);
      res.json({ success: true });
    } catch (error) {
      console.error("Error unlinking manual:", error);
      res.status(500).json({ message: "Failed to unlink manual" });
    }
  });

  app.get("/api/projects/:id/item-manuals", isAuthenticated, requireFeature("manuals"), async (req, res) => {
    try {
      const manuals = await storage.getItemManualsByProject(req.params.id);
      res.json(manuals);
    } catch (error) {
      console.error("Error fetching project item manuals:", error);
      res.status(500).json({ message: "Failed to fetch project item manuals" });
    }
  });

  app.patch("/api/manuals/:id", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manual_uploads"), async (req, res) => {
    try {
      const { name } = req.body;
      if (!name || typeof name !== "string" || name.trim().length === 0) {
        return res.status(400).json({ message: "Name is required" });
      }
      await storage.updateProductManualName(req.params.id, name.trim());
      res.json({ success: true });
    } catch (error) {
      console.error("Error renaming manual:", error);
      res.status(500).json({ message: "Failed to rename manual" });
    }
  });

  app.get("/api/manuals/download-zip", isAuthenticated, requireFeature("manuals"), async (req, res) => {
    try {
      const archiver = (await import("archiver7")).default; // the app uses archiver 7 (ProTech OS has 8 for Sign)
      const allManuals = await storage.getProductManuals();
      const mcpFileLimit = (req as any).mcpFileLimit as number | undefined;
      if (mcpFileLimit && allManuals.length > 50) return res.status(413).json({ message: "Maximum 50 manuals per MCP archive" });
      if (allManuals.length === 0) {
        return res.status(404).json({ message: "No manuals to download" });
      }

      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="Product_Manuals.zip"');

      const archive = archiver("zip", { zlib: { level: 9 } });
      if (mcpFileLimit) res.once("close", () => archive.abort());
      archive.on("error", (err: Error) => {
        console.error("Archive error:", err);
        if (!res.headersSent) res.status(500).json({ message: "Failed to create zip" });
      });
      archive.pipe(res);

      const usedNames = new Set<string>();
      let sourceBytes = 0;
      for (const manual of allManuals) {
        if (res.destroyed) break;
        const location = manualLocation(manual.fileUrl);
        if (location.link) continue;
        let safeName = manual.name.replace(/[<>:"/\\|?*]/g, "_").trim();
        if (!safeName.toLowerCase().endsWith(".pdf")) safeName += ".pdf";

        let finalName = safeName;
        let counter = 1;
        while (usedNames.has(finalName.toLowerCase())) {
          const base = safeName.replace(/\.pdf$/i, "");
          finalName = `${base} (${counter}).pdf`;
          counter++;
        }
        usedNames.add(finalName.toLowerCase());

        if (location.objectName) {
          const buffer = await downloadFromObjectStorage(location.objectName, mcpFileLimit ? mcpFileLimit - sourceBytes : undefined);
          sourceBytes += buffer.length;
          archive.append(buffer, { name: finalName });
        } else {
          const local = await checkedLocalManual(manual.fileUrl);
          sourceBytes += local.size;
          if (mcpFileLimit && sourceBytes > mcpFileLimit) {
            archive.abort();
            return res.status(413).json({ message: "Manual source files exceed 5 MiB" });
          }
          archive.file(local.path, { name: finalName });
        }
      }

      await archive.finalize();
    } catch (error) {
      console.error("Error creating zip:", error);
      if (!res.headersSent) res.status(500).json({ message: "Failed to create zip" });
    }
  });

  app.post("/api/manuals/migrate-to-cloud", isAuthenticated, requireAdmin, requireFeature("manual_uploads"), async (req, res) => {
    try {
      const allManuals = await storage.getProductManuals();
      const mcpFileLimit = (req as any).mcpFileLimit as number | undefined;
      if (mcpFileLimit && allManuals.length > 50) return res.status(413).json({ message: "Maximum 50 manuals per MCP migration" });
      let sourceBytes = 0;
      let migrated = 0;
      let skipped = 0;
      let failed = 0;
      for (const manual of allManuals) {
        const location = manualLocation(manual.fileUrl);
        if (location.objectName || location.link) {
          skipped++;
          continue;
        }
        if (!location.local || !fs.existsSync(location.local)) {
          failed++;
          continue;
        }
        try {
          const local = await checkedLocalManual(manual.fileUrl);
          sourceBytes += local.size;
          if (mcpFileLimit && sourceBytes > mcpFileLimit) return res.status(413).json({ message: "Manual source files exceed 5 MiB" });
          const localFilename = path.basename(manual.fileUrl);
          const objectName = `manuals/${localFilename}`;
          const newUrl = await uploadToObjectStorage(local.path, objectName);
          await storage.updateProductManualFileUrl(manual.id, newUrl);
          migrated++;
        } catch (err) {
          console.error(`Failed to migrate manual ${manual.id}:`, err);
          failed++;
        }
      }
      res.json({ migrated, skipped, failed, total: allManuals.length });
    } catch (error) {
      console.error("Error migrating manuals:", error);
      res.status(500).json({ message: "Failed to migrate manuals" });
    }
  });

  app.post("/api/manuals/match", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manual_matching"), async (req, res) => {
    try {
      const { projectId } = req.body;
      if (projectId) {
        const projectItems = await storage.getItemsByProject(projectId);
        await autoMatchManualsForItems(projectItems.map(i => ({
          id: i.id,
          itemName: i.itemName,
          brand: i.brand,
          modelPartSku: i.modelPartSku,
        })));
        const manuals = await storage.getItemManualsByProject(projectId);
        res.json({ matched: Object.keys(manuals).length, manuals });
      } else {
        const allProjects = await storage.getProjects();
        let totalLinked = 0;
        for (const proj of allProjects) {
          const projectItems = await storage.getItemsByProject(proj.id);
          await autoMatchManualsForItems(projectItems.map(i => ({
            id: i.id,
            itemName: i.itemName,
            brand: i.brand,
            modelPartSku: i.modelPartSku,
          })));
          const manuals = await storage.getItemManualsByProject(proj.id);
          totalLinked += Object.keys(manuals).length;
        }
        res.json({ matched: totalLinked, message: `Linked manuals across ${allProjects.length} projects` });
      }
    } catch (error) {
      console.error("Error matching manuals:", error);
      res.status(500).json({ message: "Failed to match manuals" });
    }
  });

  app.post("/api/manuals/ai-match", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("dtools"), requireFeature("ai_manual_matching"), async (req, res) => {
    try {
      const { manualIds } = req.body;
      console.log(`AI match: request received for ${manualIds?.length || 0} manuals`);
      if (!manualIds || !Array.isArray(manualIds) || manualIds.length === 0) {
        return res.status(400).json({ message: "manualIds array required" });
      }

      if (!isDToolsConfigured()) {
        console.log("AI match: D-Tools not configured");
        return res.status(400).json({ message: "D-Tools is not configured" });
      }

      const openai = new OpenAI({
        apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
        baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
      });

      console.log("AI match: fetching D-Tools product library...");
      const productLibrary = await fetchDToolsProductLibrary();
      console.log(`AI match: product library has ${productLibrary.length} items`);
      if (productLibrary.length === 0) {
        return res.status(400).json({ message: "No products found in D-Tools library" });
      }

      const productList = productLibrary.map((entry, i) => {
        const parts = [entry.itemName];
        if (entry.partNumber) parts.push(`(Part#: ${entry.partNumber})`);
        if (entry.category) parts.push(`[${entry.category}]`);
        return `${i}: ${parts.join(" ")}`;
      }).join("\n");

      const results: Array<{ manualId: string; oldName: string; newName: string; matched: boolean }> = [];

      for (const manualId of manualIds) {
        const manual = await storage.getProductManual(manualId);
        if (!manual) {
          results.push({ manualId, oldName: "Unknown", newName: "", matched: false });
          continue;
        }

        try {
          let pdfText = "";
          try {
            let pdfBuffer: Buffer;
            const location = manualLocation(manual.fileUrl);
            if (location.objectName) {
              pdfBuffer = await downloadFromObjectStorage(location.objectName);
            } else {
              const local = await checkedLocalManual(manual.fileUrl);
              const { promises: fsp } = await import("fs");
              pdfBuffer = await fsp.readFile(local.path);
            }
            const uint8 = new Uint8Array(pdfBuffer);
            const PDFParseClass = await getPDFParse();
            const parser = new PDFParseClass(uint8);
            await parser.load();
            const textResult = await parser.getText();
            pdfText = (textResult?.pages || [])
              .map((p: any) => p.text || "")
              .join("\n")
              .substring(0, 3000);
          } catch {
            console.log(`AI match: could not read PDF for "${manual.name}", using filename only`);
          }

          console.log(`AI match: calling OpenAI for "${manual.name}" (pdf text: ${pdfText.length} chars)...`);
          const response = await openai.chat.completions.create({
            model: "gpt-4o",
            messages: [
              {
                role: "system",
                content: `You are a product identification expert for audio/video installation equipment. You will be given a filename and text from a product manual/datasheet PDF.

Your job is to identify the product and provide a clean product name.

You will also receive a numbered list of products from a D-Tools database.

MATCHING RULES:
1. If the PDF matches ONE specific D-Tools product EXACTLY (same brand AND same specific model), set dtoolsIndex to that product's index number. The manual will be renamed to that exact D-Tools item name automatically.
2. If the PDF does NOT match any D-Tools product, set dtoolsIndex to -1 and provide your best "Brand Model" name (e.g. "Sonos Sub Mini", "Control4 Zigbee IO Extender").
3. If the PDF covers MULTIPLE sizes/SKUs of the same product line (e.g. a rack manual covering 10U, 12U, 15U sizes, or a switch manual covering 8-port, 16-port, 24-port, or a subwoofer manual covering ADS8, ADS10, ADS12), use a GENERIC product line name WITHOUT the specific size/SKU/port-count. Examples:
   - A manual for Strong FS racks (10U, 12U, 15U) → "Strong FS Rack" (not "Strong FS 12U Rack")
   - A manual for Araknis 110 switches (8, 16, 24 port) → "Araknis Networks 110 Series Switch" (not the 16-port specifically)
   - A manual for Adept Audio subwoofers (ADS8, ADS10, ADS12) → "Adept Audio ADS Subwoofer"
   In this multi-SKU case, set dtoolsIndex to -1 even if individual SKUs exist in D-Tools.

NAMING RULES:
- Use the format "Brand Model" or "Brand Product Name"
- Do NOT include generic words like "Manual", "Guide", "Datasheet", "Brochure", "Install", "Quick Start" in the name
- If the PDF is about a specific model (e.g. "Zigbee IO"), do NOT name it after a different model (e.g. "CORE 1") just because they share a brand
- Always respond with a product name — never return an empty name

Respond with ONLY a JSON object: {"name": "Brand Model", "dtoolsIndex": <number or -1>}`
              },
              {
                role: "user",
                content: `Filename: ${manual.fileName || manual.name}\n\nPDF Text (first 3000 chars):\n${pdfText || "(no text extracted - image-based PDF)"}\n\n---\nD-Tools Product Database:\n${productList}`
              }
            ],
            temperature: 0.1,
            max_tokens: 150,
          });

          const content = response.choices[0]?.message?.content || "";
          let matchResult: { name: string; dtoolsIndex: number } = { name: "", dtoolsIndex: -1 };
          try {
            const jsonStr = content.replace(/```json\n?|\n?```/g, "").trim();
            matchResult = JSON.parse(jsonStr);
          } catch {
            console.log(`AI match: failed to parse response for "${manual.name}": ${content}`);
          }

          if (matchResult.name && matchResult.name.trim().length > 0) {
            const newName = matchResult.dtoolsIndex >= 0 && matchResult.dtoolsIndex < productLibrary.length
              ? productLibrary[matchResult.dtoolsIndex].itemName
              : matchResult.name.trim();
            console.log(`AI match: "${manual.name}" → "${newName}" (D-Tools: ${matchResult.dtoolsIndex >= 0 ? 'yes' : 'no'})`);
            await storage.updateProductManualName(manualId, newName);
            results.push({ manualId, oldName: manual.name, newName, matched: true });
          } else {
            console.log(`AI match: no identification for "${manual.name}"`);
            results.push({ manualId, oldName: manual.name, newName: "", matched: false });
          }
        } catch (err: any) {
          console.error(`AI match error for manual "${manual.name}":`, err.message, err.stack?.substring(0, 200));
          results.push({ manualId, oldName: manual.name, newName: "", matched: false });
        }
      }

      const matched = results.filter(r => r.matched).length;
      console.log(`AI match: complete. ${matched}/${manualIds.length} matched`);

      if (matched > 0) {
        console.log("AI match: re-running manual-to-item linking for all projects...");
        const allProjects = await storage.getProjects();
        for (const proj of allProjects) {
          const projectItems = await storage.getItemsByProject(proj.id);
          await autoMatchManualsForItems(projectItems.map(i => ({
            id: i.id,
            itemName: i.itemName,
            brand: i.brand,
            modelPartSku: i.modelPartSku,
          })));
        }
        console.log("AI match: manual-to-item linking complete for all projects");
      }

      res.json({ results, matched, total: manualIds.length });
    } catch (error: any) {
      console.error("Error in AI manual matching:", error.message, error.stack?.substring(0, 300));
      res.status(500).json({ message: "Failed to run AI matching" });
    }
  });

  app.get("/api/dtools/product-library", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("dtools"), async (_req, res) => {
    try {
      if (!isDToolsConfigured()) {
        return res.status(400).json({ message: "D-Tools is not configured" });
      }
      const products = await fetchDToolsProductLibrary();
      res.json({ products, count: products.length });
    } catch (error) {
      console.error("Error fetching D-Tools product library:", error);
      res.status(500).json({ message: "Failed to fetch product library" });
    }
  });

  // ============= D-TOOLS INTEGRATION =============

  app.get("/api/dtools/status", isAuthenticated, requireAdmin, requireFeature("dtools"), async (_req, res) => {
    res.json({ configured: isDToolsConfigured() });
  });

  // Automatic D-Tools import status/history and enable/pause controls are
  // deliberately admin-only. The response contains scheduling metadata but
  // never includes API credentials or response payloads.
  app.get("/api/admin/dtools/import", isAuthenticated, requireAdmin, requireFeature("dtools"), async (_req, res) => {
    try {
      const status = await getDToolsImportStatus(
        isDToolsSchedulerEnabled(),
      );
      res.json({
        ...status,
        running: isDToolsSchedulerRunning(),
        scheduler: getDToolsSchedulerContract(),
      });
    } catch (error: any) {
      console.error("Error loading D-Tools import status:", error?.message || error);
      res.status(500).json({ message: "Failed to load D-Tools import status" });
    }
  });

  // Explicit status alias for callers that prefer separate status/history
  // resources; both responses share the same authenticated contract.
  app.get("/api/admin/dtools/import/status", isAuthenticated, requireAdmin, requireFeature("dtools"), async (_req, res) => {
    try {
      const status = await getDToolsImportStatus(isDToolsSchedulerEnabled());
      res.json({
        ...status,
        running: isDToolsSchedulerRunning(),
        scheduler: getDToolsSchedulerContract(),
      });
    } catch (error: any) {
      console.error("Error loading D-Tools import status:", error?.message || error);
      res.status(500).json({ message: "Failed to load D-Tools import status" });
    }
  });

  app.get("/api/admin/dtools/import/history", isAuthenticated, requireAdmin, requireFeature("dtools"), async (_req, res) => {
    try {
      const status = await getDToolsImportStatus(isDToolsSchedulerEnabled());
      res.json({ history: status.history });
    } catch (error: any) {
      console.error("Error loading D-Tools import history:", error?.message || error);
      res.status(500).json({ message: "Failed to load D-Tools import history" });
    }
  });

  app.patch("/api/admin/dtools/import/settings", isAuthenticated, requireAdmin, async (req, res) => {
    const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "enabled must be a boolean" });
    }
    try {
      const before = await getFeatureSettings();
      const status = await setDToolsImportEnabled(parsed.data.enabled);
      await auditFeatureToggle(
        req,
        "dtools_auto_import",
        before.requestedFeatures.dtools_auto_import,
        parsed.data.enabled,
      );
      res.json({
        ...status,
        running: isDToolsSchedulerRunning(),
        scheduler: getDToolsSchedulerContract(),
      });
    } catch (error: any) {
      console.error("Error updating D-Tools automatic import setting:", error?.message || error);
      res.status(500).json({ message: "Failed to update D-Tools automatic import setting" });
    }
  });

  app.post("/api/admin/dtools/import/run", isAuthenticated, requireAdmin, requireFeature("dtools"), async (req, res) => {
    try {
      if (!isDToolsConfigured()) return res.status(400).json({ message: "D-Tools API key is not configured" });
      const result = await runDToolsImport({
        trigger: "automatic",
        force: true,
        createdById: (req as any).user?.claims?.sub || null,
      });
      res.json(result);
    } catch (error) {
      console.error("D-Tools sync now failed:", error);
      res.status(500).json({ message: "Failed to run D-Tools sync" });
    }
  });

  app.get("/api/dtools/projects", isAuthenticated, requireAdmin, requireFeature("dtools"), async (_req, res) => {
    try {
      if (!isDToolsConfigured()) {
        return res.status(400).json({ message: "D-Tools API key is not configured" });
      }
      const dtoolsProjects = await fetchDToolsProjects();

      const allProjects = await storage.getProjects();
      const linkedDToolsIds = new Set(
        allProjects
          .filter((p) => p.dtoolsProjectId)
          .map((p) => p.dtoolsProjectId)
      );

      const enriched = dtoolsProjects.map((dp) => ({
        ...dp,
        alreadyImported: linkedDToolsIds.has(dp.id),
        localProjectId: allProjects.find((p) => p.dtoolsProjectId === dp.id)?.id || null,
      }));

      res.json(enriched);
    } catch (error: any) {
      console.error("Error fetching D-Tools projects:", error);
      res.status(500).json({ message: error.message || "Failed to fetch D-Tools projects" });
    }
  });

  // ---------- SPN-050..053: merge from D-Tools and the difference report ----------

  // Re-reads the job's D-Tools project and merges its lines into this list (never a second copy).
  app.post("/api/projects/:id/dtools-merge", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("dtools"), async (req, res) => {
    try {
      if (!isDToolsConfigured()) return res.status(400).json({ message: "D-Tools API key is not configured" });
      const project = await storage.getProject(req.params.id);
      if (!project) return res.status(404).json({ message: "Project not found" });
      let dtoolsId = project.dtoolsProjectId;
      if (!dtoolsId && project.coreProjectId) {
        const job = await db.execute(sql`SELECT dtools_id FROM core.projects WHERE id = ${project.coreProjectId}`);
        dtoolsId = ((job.rows[0] as { dtools_id?: string | null } | undefined)?.dtools_id) ?? null;
      }
      if (!dtoolsId) return res.status(400).json({ message: "This project is not linked to a D-Tools project. Link it to its job first." });
      const detail = await fetchDToolsProjectDetail(dtoolsId);
      if (!detail) return res.status(404).json({ message: "D-Tools did not return that project" });
      let changeOrders: Awaited<ReturnType<typeof fetchDToolsChangeOrders>> = [];
      try { changeOrders = await fetchDToolsChangeOrders(dtoolsId); } catch { /* merge without change orders, as the import does */ }
      const user = (req as any).user;
      const report = await db.transaction((tx) => mergeDToolsIntoProject(tx, project, detail, detail, changeOrders, user?.id ?? null));
      res.json(report);
    } catch (error: any) {
      console.error("Error merging from D-Tools:", error?.message ?? error);
      res.status(500).json({ message: "Failed to merge from D-Tools" });
    }
  });

  app.get("/api/projects/:id/dtools-diff", isAuthenticated, async (req, res) => {
    const project = await storage.getProject(req.params.id);
    if (!project) return res.status(404).json({ message: "Project not found" });
    const report = await latestDToolsDiff(project.id);
    res.json({ report, reconciled: !!report?.reconciledAt });
  });

  // Only a person, in the app, marks the differences reconciled (purchasing will require it).
  app.post("/api/projects/:id/dtools-diff/reconcile", isAuthenticated, requireRole(["Admin", "Manager"]), async (req, res) => {
    if ((req as any).principal?.via !== "session") {
      return res.status(403).json({ message: "Only a person can mark the equipment list reconciled.", code: HUMAN_REQUIRED_CODE });
    }
    const user = (req as any).user;
    const report = await reconcileDToolsDiff(req.params.id, { id: user.id, name: [user.firstName, user.lastName].filter(Boolean).join(" ") });
    if (!report) return res.status(404).json({ message: "There is no D-Tools difference report for this project yet." });
    await authStorage.createAuditLog({ actorId: user.id, actorName: [user.firstName, user.lastName].filter(Boolean).join(" "), action: "dtools_reconciled", details: `Project ${req.params.id}, report ${report.id}` });
    res.json(report);
  });

  app.post("/api/dtools/import", isAuthenticated, requireAdmin, requireFeature("dtools"), async (req, res) => {
    try {
      const importSchema = z.object({
        dtoolsProjectIds: z.array(z.string()).min(1),
      });

      const parsed = importSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid request", errors: parsed.error.flatten() });
      }

      const user = (req as any).user;
      if (!isDToolsConfigured()) {
        const failedResult = await runDToolsImport({
          trigger: "manual",
          dtoolsProjectIds: parsed.data.dtoolsProjectIds,
          createdById: user?.claims?.sub || null,
        });
        return res.status(400).json({
          message: "D-Tools API key is not configured",
          runId: failedResult.runId,
        });
      }
      const result = await runDToolsImport({
        trigger: "manual",
        dtoolsProjectIds: parsed.data.dtoolsProjectIds,
        createdById: user?.claims?.sub || null,
      });

      if (result.candidates === 0 && result.imported.length === 0 && result.errors.length === 0 && !result.merged?.length) {
        return res.status(400).json({ message: "All selected projects have already been imported" });
      }

      res.status(result.status === "failed" && result.imported.length === 0 && !result.merged?.length ? 500 : 201).json({
        imported: result.imported,
        count: result.count,
        merged: result.merged,
        errors: result.errors.length > 0 ? result.errors : undefined,
        message: result.errors.length > 0 ? "One or more D-Tools projects could not be imported" : undefined,
        runId: result.runId,
        status: result.status,
      });
    } catch (error: any) {
      console.error("Error importing D-Tools projects:", error);
      res.status(500).json({ message: error.message || "Failed to import D-Tools projects" });
    }
  });

  return httpServer;
}
