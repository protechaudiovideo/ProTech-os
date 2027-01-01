import { canReadDocument, checkFiling, crewDocument, libraryInput, listLibrary, projectActor, renameDocument, renameInput } from './document-filing';
import { isProjectLibrary } from '@shared/projects/document-names';
import { holdMessage, workRelease } from "./accepted-plan";
import { registerDailyChecklists } from "./daily-checklist";
import os from "node:os";
import express, { type Express, type RequestHandler } from "express4";
import { createServer, type Server } from "http";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";
import { storage } from "./storage";
import { FIELD_HISTORY, isFieldHistory } from "./field-history";
import { inventoryFulfillment } from "./inventory-fulfillment";
import { adminItemPrices, canSeeProjectPrices, priceField, visibleItem, visibleProject } from "./item-prices";
import { HttpError } from "../lib/http";
import { originalProposalDocumentId } from "./proposal-documents";
import { atLeast } from "@shared/modules";
import type { Principal } from "../access/permissions";
import { preservesScopeWording } from "./scope-formatting";
import { isAuthenticated, requireRole, requireAdmin, authStorage } from "./replit_integrations/auth";
import multer from "multer";
import * as XLSX from "xlsx";
import { activePickupLocationOptions } from "./pickup-locations";
import { checkStageSnapshot, stageAtLocker, stageSnapshot } from "./staging";
import { companyCamUrlField } from "@shared/projects/company-cam";
import { wifiTextField, wifiChangeRequestedField } from "@shared/projects/project-wifi";
import { formatDToolsScope } from "@shared/projects/dtools-scope-format";
import {
  applyPickupRules,
  INVALID_PICKUP_LOCATION_CODE,
  LOCKER_PICKUP,
  officialPickupSpelling,
  ON_SITE_PICKUP,
  PICKUP_FIELDS,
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
  projectLaborFields,
  insertDropdownOptionSchema,
  PROJECT_DOCUMENT_CATEGORIES,
  technicianChecklistSectionsSchema,
  type InsertItem, 
  type InsertProject,
} from "@shared/schema/projects";
import { z } from "zod";
import { inventorySource, unreservedCopy } from "./stock-stage";
import { EQUIPMENT_STATUSES, HUMAN_REQUIRED_CODE, marksStagedOrInstalled, normalizeEquipmentStatus } from "@shared/projects/equipment-status";
import { isDToolsConfigured, fetchDToolsProductLibrary, type DToolsProductEntry } from "./dtools";
import { ensureDToolsImportSchema, getDToolsImportStatus } from "./dtools-import";
import { latestDToolsDiff } from "./dtools-merge";
import { dtoolsRemoved } from "../lib/dtools-removed";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { getDToolsSchedulerContract, isDToolsSchedulerEnabled, isDToolsSchedulerRunning } from "./dtools-scheduler";
import { autoMatchManualsForItems } from "./manual-matching";
import { findClientInfoInCalendar, calendarConnected, CALENDAR_NOT_CONNECTED } from "./googleCalendar";
import { AUTH_USER_ROLES } from "@shared/schema/projects";
import { checkedLocalManual, manualLocation } from "./mcp-files";
import {
  forgetStoredManualFiles, manualFileStatuses, manualUnavailablePage, manualZipTooLarge, manualZipTooLargePage, MANUAL_ZIP_MAX_BYTES,
  sendStoredManual, ZIP_TOO_LARGE_TEXT,
} from "./manual-files";
import { getStorage } from "../platform/files";
import { registerManualRestoreRoutes } from "./manual-restore";
import { isManualCategory } from "@shared/projects/manual-categories";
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
  if (via === "session") return null;
  const fromStock = inventorySource(String(before?.lastUpdatedStatus1 ?? ""));
  if ((!fromStock && inventorySource(String(change.lastUpdatedStatus1 ?? ""))) ||
      (fromStock && change.inBinReady !== undefined && change.inBinReady !== before?.inBinReady))
    return { message: "Choose Inventory and change stock staging in Projects as a person.", code: HUMAN_REQUIRED_CODE };
  if (!marksStagedOrInstalled(change, before)) return null;
  return { message: "Only a person can mark equipment staged or installed. Ask Mike or a technician to confirm it in the app.", code: HUMAN_REQUIRED_CODE };
}

/** The structured output Claude returns for one manual (PRJ-107, cut list A11). */
const MANUAL_MATCH_JSON_SCHEMA = {
  type: "object",
  properties: { name: { type: "string" }, dtoolsIndex: { type: "integer" } },
  required: ["name", "dtoolsIndex"],
  additionalProperties: false,
};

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
import { askClaudeForJson, ClaudeNotConfiguredError, projectsClaude } from "./claude";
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

// MCP runs the registered route handlers directly. Attach these guards to
// each write route so neither the app nor an agent can replay a field list.
function editable(kind: "project" | "item"): RequestHandler {
  return async (req, res, next) => {
    try {
      const ids = kind === "item" ? { itemId: req.params.id } : { projectId: req.params.projectId ?? req.params.id };
      if (await isFieldHistory(db, ids)) return res.status(409).json({ message: FIELD_HISTORY });
      next();
    } catch (err) { next(err); }
  };
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  app.get("/os-manuals/:objectPath(*)", isAuthenticated, requireFeature("manuals"), async (req, res) => {
    const objectName = req.params.objectPath;
    if (!objectName || !objectName.startsWith("manuals/") || objectName.split(/[\\/]/).includes("..")) {
      console.log(`[os-manuals] Access denied - invalid path: ${objectName}`);
      return res.status(403).json({ message: "Access denied" });
    }
    // ProTech OS: on Blob a redirect to a signed URL that expires in five minutes (big PDFs never pass through the
    // server, whose responses stop at about 4.5 MB on Vercel); locally the bytes come from here.
    let notMoved = false;
    try {
      if ((await sendStoredManual(res, `projects/${objectName}`, path.basename(objectName))) === "sent") return;
      notMoved = true;
    } catch (error: any) {
      console.error("[os-manuals] Error serving manual:", error?.message || error);
      if (res.headersSent) return void res.destroy();
    }
    // ProTech OS (D-51): a missing file is a manual whose PDF has not been moved from the Replit app yet. A browser
    // opening the manual gets a plain page that says so (never raw JSON); API callers keep the JSON answer.
    const message = notMoved ? "File not moved yet" : "File not found";
    res.status(404);
    res.setHeader("Cache-Control", "no-store");
    if (req.accepts(["json", "html"]) === "html") {
      const fileUrl = `/os-manuals/${req.params.objectPath}`;
      const manual = (await storage.getProductManuals().catch(() => [])).find((m) => m.fileUrl === fileUrl);
      return res.type("html").send(manualUnavailablePage({ name: manual?.name, notMoved }));
    }
    res.json({ message, code: notMoved ? "file_not_moved" : "file_unavailable" });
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
      // ProTech OS (D-51): manuals without a category get one from their name (idempotent; the list does it too).
      await storage.classifyUncategorizedManuals();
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
      const viewer = (req as { principal?: Principal }).principal;
      const withClients = viewer?.via === "session" && atLeast(viewer.access.crm ?? "none", "view");
      const projects = await storage.getProjects(withClients);
      res.json(projects.map(project => visibleProject(req, project)));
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
      const original = canSeeProjectPrices(req)
        ? originalProposalDocumentId(await storage.getProjectDocuments(project.id))
        : undefined;
      const visible = visibleProject(req, project);
      res.json(original ? { ...visible, originalProposalDocumentId: original } : visible);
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
  // D-51: D-Tools is no longer used; this only started D-Tools work, so it answers 410 Gone.
  // @mcp skip D-51 retired this integration. The endpoint returns 410 Gone.
  app.post("/api/projects/:id/refresh-scope-from-dtools", isAuthenticated, requireRole(["Admin", "Manager"]), dtoolsRemoved);

  // ============= TECHNICIAN CHECKLIST =============
  registerDailyChecklists(app);

  app.get("/api/projects/:id/technician-checklist", isAuthenticated, async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) return res.status(404).json({ message: "Project not found" });
      const checklist = await storage.getTechnicianChecklist(req.params.id);
      const release = await workRelease(db, project.id);
      res.json({ ...technicianChecklistResponse(checklist, project.scopeOfWork), ...(release ? { workRelease: release } : {}) });
    } catch (error) {
      console.error("Error fetching technician checklist:", error);
      res.status(500).json({ message: "Failed to fetch technician checklist" });
    }
  });

  app.post(
    "/api/projects/:id/technician-checklist/generate",
    isAuthenticated,
    requireRole(["Admin", "Manager", "user", "Technician"]),
    editable("project"),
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
    editable("project"),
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
        const prior = technicianChecklistSectionsSchema.safeParse(current.sections);
        const done = new Set(prior.data?.flatMap(s => s.tasks.filter(t => t.completed).map(t => t.id)) ?? []);
        if (parsed.data.sections.some(s => s.tasks.some(t => t.completed && !done.has(t.id))) &&
          await workRelease(db, project.id) === "pending_deposit")
          return res.status(423).json({ message: holdMessage });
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

  app.patch("/api/projects/:id", isAuthenticated, editable("project"), async (req, res) => {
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

      // D-51: the scope of work is edited here for every project, including ones imported from D-Tools (D-Tools is
      // no longer read, so it can no longer be refreshed from there).
      const updates = { ...parsed.data };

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
      const id = req.params.id;
      // A restrictive FK alone would reject the deletion too late, after
      // removal of the document bytes. Lock the target against new children.
      const protectedList = await db.transaction(async tx => {
        const [row] = (await tx.execute<{ history_of_id: string | null }>(sql`
          select history_of_id from projects.projects where id=${id} for update`)).rows;
        if (!row) return false;
        if (row.history_of_id || (await tx.execute(sql`
          select 1 from projects.projects where history_of_id=${id} limit 1`)).rowCount) return true;
        const documents = await tx.execute<{ storage_key: string }>(sql`
          select storage_key from projects.project_documents where project_id=${id} for update`);
        await tx.execute(sql`delete from projects.projects where id=${id}`);
        for (const document of documents.rows) await deleteFromObjectStorage(document.storage_key);
        return false;
      });
      if (protectedList) return res.status(409).json({ message: "This project has preserved field history and cannot be deleted." });
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting project:", error);
      res.status(500).json({ message: "Failed to delete project" });
    }
  });

  // ============= PROJECT DOCUMENTS =============

  // @mcp projects_list_file_library
  app.get("/api/file-library", isAuthenticated, requireFeature("project_documents"), async (req, res, next) => {
    try {
      const input = libraryInput.safeParse(req.query);
      if (!input.success) return res.status(400).json({message:"Choose a project file library."});
      res.setHeader("Cache-Control", "private, no-store");
      res.json(await listLibrary(db, projectActor(req), input.data));
    } catch (error) { next(error); }
  });

  // @mcp projects_rename_project_document
  app.patch("/api/project-documents/:id", isAuthenticated, requireRole(["Admin", "Manager"]),
    requireFeature("project_documents"), async (req, res, next) => {
      try {
        const input = renameInput.safeParse(req.body);
        if (!input.success) return res.status(400).json({message:"Check the current and new file names."});
        res.json(await renameDocument(db,projectActor(req),req.params.id,input.data));
      } catch (error) { next(error); }
    });

  app.get("/api/projects/:id/documents", isAuthenticated, async (req, res) => {
    try {
      const project = await storage.getProject(req.params.id);
      if (!project) {
        return res.status(404).json({ message: "Project not found" });
      }
      const documents = await storage.getProjectDocuments(req.params.id);
      res.json(documents.filter(crewDocument));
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
    editable("project"),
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
          return res.status(400).json({ message: "Choose a document category or a project file library." });
        }

        const safeFileName = path.basename(req.file.originalname).slice(0, 500);
        const display = z.string().max(240).optional().safeParse(req.body.displayName);
        if (!display.success) {
          removeTemporaryUpload(req.file.path);
          return res.status(400).json({ message: 'Choose one name up to 240 characters.' });
        }
        const filing = checkFiling(projectActor(req),categoryResult.data,safeFileName,display.data);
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
          originalFileName: safeFileName,
          storageKey,
          ...filing,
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
        if (error instanceof HttpError) return res.status(error.status).json({message:error.message});
        console.error("Error uploading project document:", error);
        res.status(500).json({ message: "Failed to upload project document" });
      }
    }
  );

  app.get("/api/project-documents/:id/file", isAuthenticated, async (req, res) => {
    try {
      const document = await storage.getProjectDocument(req.params.id);
      if (!document || !canReadDocument(projectActor(req),document)) {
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
      res.setHeader("Cache-Control", !crewDocument(document) ? "private, no-store" : "private, max-age=3600");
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
        if (!document || !canReadDocument(projectActor(req),document)) {
          return res.status(404).json({ message: "Document not found" });
        }

        if (isProjectLibrary(document.category)) return res.status(403).json({message:"Preserve the source in its project library."});
        if (await isFieldHistory(db, { projectId: document.projectId }))
          return res.status(409).json({ message: FIELD_HISTORY });
        await deleteFromObjectStorage(document.storageKey);
        await storage.deleteProjectDocument(document.id);
        res.json({ success: true });
      } catch (error) {
        console.error("Error deleting project document:", error);
        res.status(500).json({ message: "Failed to delete project document" });
      }
    }
  );

  app.post("/api/projects/:id/duplicate", isAuthenticated, editable("project"), async (req, res) => {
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
  // @mcp projects_list_project_items
  app.get("/api/projects/:projectId/items", isAuthenticated, async (req, res) => {
    try {
      const items = await storage.getItemsByProject(req.params.projectId);
      const fulfilled = await inventoryFulfillment(db, items);
      res.json(items.map(item => ({ ...visibleItem(req, item), fulfilledFromInventory: fulfilled.has(item.id) })));
    } catch (error) {
      console.error("Error fetching items:", error);
      res.status(500).json({ message: "Failed to fetch items" });
    }
  });

  // @mcp projects_list_comment_counts
  app.get("/api/projects/:projectId/comment-counts", isAuthenticated, async (req, res) => {
    try {
      const counts = await storage.getCommentCountsByProject(req.params.projectId);
      res.json(counts);
    } catch (error) {
      console.error("Error fetching comment counts:", error);
      res.status(500).json({ message: "Failed to fetch comment counts" });
    }
  });

  // @mcp projects_create_item
  app.post("/api/projects/:projectId/items", isAuthenticated, editable("project"), async (req, res) => {
    try {
      if (!canSeeProjectPrices(req) && Object.keys(req.body).some(priceField)) {
        return res.status(403).json({ message: "Only administrators can edit project pricing." });
      }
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
        ...projectLaborFields,
        qtyRequired: z.coerce.number().int().min(0).optional(),
        qtyOrdered: z.coerce.number().int().min(0).optional(),
        qtyFromLocker: z.coerce.number().int().min(0).optional(),
        qtyStaged: z.coerce.number().int().min(0).nullable().optional(),
        qtyInstalled: z.coerce.number().int().min(0).nullable().optional(),
        costPerUnit: moneyField,
        discount: moneyField,
        vendor: z.string().optional(),
        brand: z.string().optional(),
        modelPartSku: z.string().max(255).optional(),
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
        discount: parsed.data.discount !== undefined ? String(parsed.data.discount) : undefined,
      };

      let pickupOptions: string[] | undefined;
      const loadPickupOptions = async () => (pickupOptions ??= await activePickupLocationOptions());
      if (inventorySource(itemData.lastUpdatedStatus1) && itemData.inBinReady?.trim().toLowerCase() === "yes")
        return res.status(409).json({ code: "stage_stock_review", message: "Save the Inventory item first, then mark it staged." });
      const stagedNow = await stageAtLocker(itemData, undefined, loadPickupOptions);
      if (PICKUP_FIELDS.some(field => itemData[field] !== undefined)) {
        const pickupError = applyPickupRules(itemData, await loadPickupOptions(), null, stagedNow);
        if (pickupError) return res.status(400).json(pickupErrorBody(pickupError));
      }
      
      const item = await storage.createItem(itemData as any);
      res.status(201).json(visibleItem(req, item));
    } catch (error) {
      if (error instanceof HttpError && error.code?.startsWith("stage_")) {
        return res.status(error.status).json({ code: error.code, message: error.message });
      }
      console.error("Error creating item:", error);
      res.status(500).json({ message: "Failed to create item" });
    }
  });

  // @mcp projects_get_item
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
      res.setHeader("Cache-Control", "private, no-store");
      const visible = canSeeProjectPrices(req)
        ? { ...item, ...await adminItemPrices(db, item) }
        : visibleItem(req, item);
      const fulfilled = await inventoryFulfillment(db, [item]);
      res.json({ ...visible, fulfilledFromInventory: fulfilled.has(item.id) });
    } catch (error) {
      console.error("Error fetching item:", error);
      res.status(500).json({ message: "Failed to fetch item" });
    }
  });

  // @mcp projects_update_item
  app.patch("/api/items/:id", isAuthenticated, editable("item"), async (req, res) => {
    try {
      if (!canSeeProjectPrices(req) && Object.keys(req.body).some(priceField)) {
        return res.status(403).json({ message: "Only administrators can edit project pricing." });
      }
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
        ...projectLaborFields,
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
        inBinReady: z.string().nullable().optional(),
        expectedStage: stageSnapshot.optional(),
        installed: z.string().optional(),
        // Ben (Dec 9): the table sends Tested = No with Returned; the Replit app's schema dropped it.
        testedProvisioned: z.string().optional(),
        pickupLocation1: z.string().nullable().optional(),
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
      
      const { expectedStage, ...change } = parsed.data;
      if (expectedStage && oldItem) checkStageSnapshot(oldItem, expectedStage);
      const updateData: Record<string, any> = {
        ...change,
        updatedByUserId: user?.id || null,
        costPerUnit: parsed.data.costPerUnit !== undefined ? String(parsed.data.costPerUnit) : undefined,
        discount: parsed.data.discount !== undefined ? String(parsed.data.discount) : undefined,
      };

      // Pickup fields are locked to the active pickup_location dropdown. A
      // value equal to the one already stored is accepted as-is, so items
      // with older nonstandard values stay editable; only changes are checked.
      let pickupOptions: string[] | undefined;
      const loadPickupOptions = async () => (pickupOptions ??= await activePickupLocationOptions());
      const stagedNow = await stageAtLocker(updateData, oldItem, loadPickupOptions);
      if (PICKUP_FIELDS.some(field => updateData[field] !== undefined && String(updateData[field]).trim() !== "" &&
          String(updateData[field]).trim().toLowerCase() !== String(oldItem?.[field] ?? "").trim().toLowerCase())) {
        await loadPickupOptions();
      }
      {
        const allowed = pickupOptions ?? [];
        let pickupError = applyPickupRules(updateData, allowed, oldItem ?? null, stagedNow);
        // Undo may restore an exact, since-retired pickup value. Only accept
        // this actor's recorded prior location on the same, unchanged item.
        if (pickupError?.field === "pickupLocation1" && oldItem && user?.id &&
            expectedStage?.updatedAt && oldItem.inBinReady === "Yes" && oldItem.updatedByUserId === user.id &&
            change.inBinReady !== undefined && change.inBinReady !== "Yes") {
          const lastPickup = (await storage.getActivityLogByItem(oldItem.id)).find(log => log.fieldName === "pickupLocation1");
          if (lastPickup?.userId === user.id && lastPickup?.oldValue === change.pickupLocation1 &&
              lastPickup?.newValue === oldItem.pickupLocation1 && lastPickup?.oldValue) {
            pickupError = applyPickupRules(updateData, allowed, oldItem, lastPickup.oldValue);
          }
        }
        if (pickupError) return res.status(400).json(pickupErrorBody(pickupError));
        if (change.pickupLocation1 === null && !stagedNow) updateData.pickupLocation1 = null;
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
        } else if (!stagedNow && statusChanged && oldItem && naStatuses.includes((oldItem.lastUpdatedStatus1 || "").toLowerCase())) {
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
        // PRJ-054 defaults a new order to the requirement in this save.
        // An explicit count, including zero, is the actual order quantity.
        if (statusChanged && statusLower === "ordered" && oldItem && parsed.data.qtyOrdered === undefined) {
          updateData.qtyOrdered = parsed.data.qtyRequired ?? oldItem.qtyRequired ?? 0;
        }
      }

      if (parsed.data.inBinReady === "Taken" && !parsed.data.lastUpdatedStatus1) {
        updateData.lastUpdatedStatus1 = "Van";
      }
      
      // The confirmation, pickup validation and activity log use the same pre-edit values.
      const guard = oldItem && (expectedStage || change.inBinReady !== undefined) ? {
        updatedAt: oldItem.updatedAt?.toISOString() ?? null,
        inBinReady: oldItem.inBinReady,
        pickupLocation1: oldItem.pickupLocation1,
      } : undefined;
      const item = await storage.updateItem(req.params.id, updateData, guard);
      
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

      res.json(visibleItem(req, item));
    } catch (error) {
      if (error instanceof HttpError && (error.code === "product_check" || error.code?.startsWith("stage_"))) {
        return res.status(error.status).json({ code: error.code, message: error.message });
      }
      console.error("Error updating item:", error);
      res.status(500).json({ message: "Failed to update item" });
    }
  });

  app.post("/api/items/:id/duplicate", isAuthenticated, editable("item"), async (req, res) => {
    try {
      const original = await storage.getItem(req.params.id);
      if (!original) {
        return res.status(404).json({ message: "Item not found" });
      }
      const user = (req as any).user;
      const { id, createdAt, updatedAt, ...rest } = original as any;
      const newItem = await storage.createItem({
        ...unreservedCopy(rest),
        updatedByUserId: user?.claims?.sub || null,
      });
      res.status(201).json(visibleItem(req, newItem));
    } catch (error) {
      console.error("Error duplicating item:", error);
      res.status(500).json({ message: "Failed to duplicate item" });
    }
  });

  app.delete("/api/items/:id", isAuthenticated, editable("item"), async (req, res) => {
    try {
      await storage.deleteItem(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting item:", error);
      res.status(500).json({ message: "Failed to delete item" });
    }
  });

  // Rename system or location for all items in a project
  app.patch("/api/projects/:id/rename-group", isAuthenticated, editable("project"), async (req, res) => {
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
      res.json(canSeeProjectPrices(req) ? logs : logs.filter(log => !priceField(log.fieldName)));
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

  app.post("/api/items/:id/comments", isAuthenticated, editable("item"), async (req, res) => {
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

  // @mcp projects_list_item_locations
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
  // @mcp projects_add_sop_statuses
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

  // ============= EXCEL / CSV EXPORT =============
  // The CSV and Excel job imports (Jobs → Import, PRJ-066..070) were removed (cut list A10, Ben Dec 14 2026): an
  // accepted proposal now creates the job (server/proposals/os/handoff.ts).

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
      const prices = canSeeProjectPrices(req);
      const headers = [
        "Group", "System", "Item Type", "Item Name / Description",
        "Qty Required", "Qty Ordered", "Qty From Inventory",
        "Pick Up Location 1", "Pick Up Location 2",
        "Last Updated Status 1", "Last Updated Status 2",
        "In a Bin/Ready for pickup", "Install Location", "Installed?",
        "Serial / MAC / IP", ...(prices ? ["Cost (per unit)", "Extended Cost"] : []),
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
        ...(prices ? [parseFloat(item.costPerUnit || "0"), parseFloat(item.extendedCost || "0")] : []),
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

      const prices = canSeeProjectPrices(req);
      const headers = [
        "Group", "System", "Item Type", "Item Name",
        "Qty Required", "Qty Ordered", "Qty From Inventory",
        "Pickup Location 1", "Pickup Location 2",
        "Status 1", "Status 2", "Ready for Pickup",
        "Install Location", "Installed", "Serial/MAC/IP",
        ...(prices ? ["Cost Per Unit", "Extended Cost"] : []), "Warranty",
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
        ...(prices ? [item.costPerUnit || 0, item.extendedCost || 0] : []),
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
  app.post("/api/projects/:id/sync-calendar", isAuthenticated, editable("project"), requireFeature("calendar_sync"), async (req, res) => {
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
  app.post("/api/projects/:id/sync-packages", isAuthenticated, editable("project"), requireFeature("package_sync"), async (req, res) => {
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

  // @mcp projects_list_manuals
  app.get("/api/manuals", isAuthenticated, requireFeature("manuals"), async (req, res) => {
    try {
      const category = typeof req.query.category === "string" ? req.query.category : undefined;
      if (category !== undefined && !isManualCategory(category)) return res.status(400).json({ message: "Unknown category" });
      let manuals = await storage.getProductManuals();
      // ProTech OS (D-51): rows from before categories, or copied by the data move, get theirs on first read.
      if (manuals.some((m) => !m.category)) {
        await storage.classifyUncategorizedManuals();
        manuals = await storage.getProductManuals();
      }
      // ?category=audio: one category only (the page filters its own copy, so its counts stay whole).
      if (category) manuals = manuals.filter((m) => m.category === category);
      // fileStatus: "stored" | "link" | "missing" (the PDF has not been moved from the Replit app yet).
      const statuses = await manualFileStatuses(manuals);
      res.json(manuals.map((m) => ({ ...m, fileStatus: statuses.get(m.id) ?? "stored" })));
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
      forgetStoredManualFiles();

      res.status(201).json(manual);
    } catch (error) {
      console.error("Error uploading manual:", error);
      res.status(500).json({ message: "Failed to upload manual" });
    }
  });

  // ProTech OS (D-51): PDFs restored from a zip, straight to storage at the key each copied row already points to.
  registerManualRestoreRoutes(app);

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
      forgetStoredManualFiles();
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

  app.post("/api/items/:id/manuals", isAuthenticated, requireRole(["Admin", "Manager"]), editable("item"), requireFeature("manual_matching"), async (req, res) => {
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
      const { name, category } = req.body ?? {};
      // ProTech OS (D-51): the same call changes a manual's category (admins and managers, from its row menu).
      if (category !== undefined) {
        if (!isManualCategory(category)) return res.status(400).json({ message: "Unknown category" });
        if (name !== undefined && (typeof name !== "string" || name.trim().length === 0)) {
          return res.status(400).json({ message: "Name is required" });
        }
        const manual = await storage.getProductManual(req.params.id);
        if (!manual) return res.status(404).json({ message: "Manual not found" });
        if (name !== undefined) await storage.updateProductManualName(req.params.id, name.trim());
        await storage.updateProductManualCategory(req.params.id, category);
        return res.json({ success: true });
      }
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
      // ProTech OS: on Blob the zip is one response, which Vercel stops at about 4.5 MB, so a bigger library is refused
      // up front (manuals open one by one through signed links). ?check=1 asks first, without the zip (the page's button).
      const zipLimited = !mcpFileLimit && getStorage().kind === "blob";
      if (zipLimited && await manualZipTooLarge(allManuals)) {
        res.status(413).setHeader("Cache-Control", "no-store");
        if (req.query.check !== "1" && req.accepts(["json", "html"]) === "html") return res.type("html").send(manualZipTooLargePage());
        return res.json({ message: ZIP_TOO_LARGE_TEXT, code: "zip_too_large" });
      }
      if (req.query.check === "1") return res.json({ ok: true });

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
          let buffer: Buffer;
          try {
            buffer = await downloadFromObjectStorage(location.objectName, mcpFileLimit ? mcpFileLimit - sourceBytes : undefined);
          } catch (error: any) {
            // ProTech OS (D-51): a manual whose PDF has not been moved over yet is left out, not a broken archive.
            if (error?.code === 404) { usedNames.delete(finalName.toLowerCase()); continue; }
            throw error;
          }
          sourceBytes += buffer.length;
          if (zipLimited && sourceBytes > MANUAL_ZIP_MAX_BYTES) { archive.abort(); return void res.destroy(); } // sizes were off
          archive.append(buffer, { name: finalName });
        } else {
          if (!location.local || !fs.existsSync(location.local)) { usedNames.delete(finalName.toLowerCase()); continue; }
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

  app.post("/api/manuals/reuse-pdf", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manuals"), requireFeature("manual_uploads"), requireFeature("manual_matching"), async (req, res) => {
    try {
      const { reuseManual } = await import('./reuse-manual');
      const result = await reuseManual(req.body, downloadFromObjectStorage);
      res.status(result.status).json(result);
    } catch {
      res.status(500).json({ message: 'Could not compare the stored PDF. Please retry.' });
    }
  });

  // @mcp projects_link_catalog_manuals
  app.post("/api/manuals/link-catalog", isAuthenticated, requireRole(["Admin", "Manager"]), requireFeature("manuals"), requireFeature("manual_matching"), async (_req, res) => {
    try {
      const { getDb } = await import('../db');
      const { linkScopedGuides } = await import('./catalog-linking');
      res.json({ added: await linkScopedGuides(getDb()) });
    } catch {
      res.status(500).json({ message: 'Could not link manuals. Existing links are unchanged.' });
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
        return res.status(400).json({ message: "The product library is not available" });
      }

      // Cut list A11: Claude instead of OpenAI (server/projects/claude.ts). Without a key nothing is renamed and the
      // request fails as before (500 "Failed to run AI matching").
      if (!(await projectsClaude())) throw new ClaudeNotConfiguredError("Automatic manual matching is disabled.");

      console.log("AI match: fetching D-Tools product library...");
      const productLibrary = await fetchDToolsProductLibrary();
      console.log(`AI match: product library has ${productLibrary.length} items`);
      if (productLibrary.length === 0) {
        return res.status(400).json({ message: "No products found in the product library" });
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

          console.log(`AI match: calling Claude for "${manual.name}" (pdf text: ${pdfText.length} chars)...`);
          const content = await askClaudeForJson({
            effort: "low",
            maxTokens: 4_000,
            schema: MANUAL_MATCH_JSON_SCHEMA,
            system: `You are a product identification expert for audio/video installation equipment. You will be given a filename and text from a product manual/datasheet PDF.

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

Respond with ONLY a JSON object: {"name": "Brand Model", "dtoolsIndex": <number or -1>}`,
            user: `Filename: ${manual.fileName || manual.name}\n\nPDF Text (first 3000 chars):\n${pdfText || "(no text extracted - image-based PDF)"}\n\n---\nD-Tools Product Database:\n${productList}`,
          });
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
        return res.status(400).json({ message: "The product library is not available" });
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

  // D-51: D-Tools is no longer used; this only started D-Tools work, so it answers 410 Gone.
  app.patch("/api/admin/dtools/import/settings", isAuthenticated, requireAdmin, dtoolsRemoved);

  // D-51: D-Tools is no longer used; this only started D-Tools work, so it answers 410 Gone.
  app.post("/api/admin/dtools/import/run", isAuthenticated, requireAdmin, dtoolsRemoved);

  // D-51: D-Tools is no longer used; this only started D-Tools work, so it answers 410 Gone.
  app.get("/api/dtools/projects", isAuthenticated, requireAdmin, dtoolsRemoved);

  // ---------- SPN-050..053: merge from D-Tools and the difference report ----------

  // Re-reads the job's D-Tools project and merges its lines into this list (never a second copy).
  // D-51: D-Tools is no longer used; this only started D-Tools work, so it answers 410 Gone.
  app.post("/api/projects/:id/dtools-merge", isAuthenticated, requireRole(["Admin", "Manager"]), dtoolsRemoved);

  app.get("/api/projects/:id/dtools-diff", isAuthenticated, async (req, res) => {
    const project = await storage.getProject(req.params.id);
    if (!project) return res.status(404).json({ message: "Project not found" });
    const report = await latestDToolsDiff(project.id);
    res.json({ report, reconciled: !!report?.reconciledAt });
  });

  // Only a person, in the app, marks the differences reconciled (purchasing will require it).
  // D-51: D-Tools is no longer used; this only started D-Tools work, so it answers 410 Gone.
  app.post("/api/projects/:id/dtools-diff/reconcile", isAuthenticated, requireRole(["Admin", "Manager"]), dtoolsRemoved);

  // D-51: D-Tools is no longer used; this only started D-Tools work, so it answers 410 Gone.
  app.post("/api/dtools/import", isAuthenticated, requireAdmin, dtoolsRemoved);

  return httpServer;
}
