import { availabilityFor } from "./availability";
import express, { type Express, type Request, type Response, type NextFunction } from "express4";
import { createServer, type Server } from "http";
import { randomBytes } from "crypto";
import multer from "multer";
import path from "path";
import fs from "fs";
import { storage } from "./storage";
import { getStorage } from "../platform/files";
import { notify } from "../platform/notifications";
import { getDb } from "../db";
import { inventoryUser } from "./protech-auth";
import { pool } from "./db";
import { registerProjectDeductionRoutes } from "./integrations/project-deduction-routes";
import { auditRequestContext } from "./audit-source";
import { itemWithReservation, reservedLocationData } from "./reserved-inventory";
import { isProjectsLocation } from "@shared/inventory/reserved-items";
import {
  loginSchema,
  signupSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  createUserSchema,
  insertItemSchema,
  insertFolderSchema,
  insertFolderGroupSchema,
  insertFolderSectionSchema,
  insertLocationSchema,
  updateAppSettingsSchema,
  batchUpdateItemsSchema,
  voiceParseRequestSchema,
  voiceConfirmRequestSchema,
  voiceCreateRequestSchema,
  voiceDeleteRequestSchema,
  parsedVoiceCommandSchema,
  projectWebhookSchema,
  type User,
  type ProjectWebhookResponse,
  type ConsumableStatus,
  type Folder,
  type Location,
  type Item,
  type ParsedVoiceCommand,
  type VoiceParseResponse,
  type VoiceConfirmResponse,
  type VoiceCreateResponse,
  type VoiceDeleteResponse,
} from "@shared/schema/inventory";
import { z } from "zod";
import { searchAndRank } from "./search-scoring";
import { matchItems } from "./voice-matching";
import { normalizeInventoryTranscript } from "./transcript-normalizer";
import { generateSlug, generateUniqueSlug } from "./utils/slug";
import OpenAI from "openai";


const SALT_ROUNDS = 12;

// Helper function to check if a string is a UUID
function isUUID(str: string): boolean {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return uuidRegex.test(str);
}

// Resolve location by ID or slug
async function resolveLocation(idOrSlug: string): Promise<Location | undefined> {
  if (isUUID(idOrSlug)) {
    return storage.getLocation(idOrSlug);
  }
  return storage.getLocationBySlug(idOrSlug);
}

// Resolve folder by ID or slug (needs locationId for slug lookup)
async function resolveFolder(idOrSlug: string, locationIdOrSlug?: string): Promise<Folder | undefined> {
  if (isUUID(idOrSlug)) {
    return storage.getFolder(idOrSlug);
  }
  if (locationIdOrSlug) {
    // Resolve locationId if it's a slug
    let locationId = locationIdOrSlug;
    if (!isUUID(locationIdOrSlug)) {
      const location = await storage.getLocationBySlug(locationIdOrSlug);
      if (!location) return undefined;
      locationId = location.id;
    }
    return storage.getFolderBySlug(idOrSlug, locationId);
  }
  return undefined;
}

// ProTech OS: item photos go to private storage (Vercel Blob in production) under inventory/uploads/, instead
// of the app's local disk (not kept on Vercel; open question 4). Their URLs stay /uploads/<file>.
const uploadsDir = path.join(process.cwd(), "uploads"); // only for legacy file names; nothing is written here
const photoKey = (filename: string) => `inventory/uploads/${path.basename(filename)}`;
const imageStorage: multer.StorageEngine = {
  _handleFile(_req, file, cb) {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "");
    const filename = `item-${uniqueSuffix}${ext}`;
    const chunks: Buffer[] = [];
    file.stream.on("data", (c: Buffer) => chunks.push(c));
    file.stream.on("error", cb);
    file.stream.on("end", () => {
      const data = Buffer.concat(chunks);
      getStorage().put(photoKey(filename), data, file.mimetype).then(() => cb(null, { filename, size: data.length }), cb);
    });
  },
  _removeFile(_req, file, cb) {
    getStorage().delete(photoKey(file.filename)).then(() => cb(null), cb);
  },
};

const upload = multer({
  storage: imageStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowedMimes = ["image/jpeg", "image/png", "image/gif", "image/webp"];
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Invalid file type. Only JPEG, PNG, GIF, and WebP are allowed."));
    }
  },
});

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === "text/csv" || file.originalname.endsWith(".csv")) {
      cb(null, true);
    } else {
      cb(new Error("Invalid file type. Only CSV files are allowed."));
    }
  },
});

function parseCSV(content: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let insideQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    const nextChar = content[i + 1];

    if (insideQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i++;
      } else if (char === '"') {
        insideQuotes = false;
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        insideQuotes = true;
      } else if (char === ',') {
        currentRow.push(currentField);
        currentField = "";
      } else if (char === '\n' || char === '\r') {
        if (char === '\r' && nextChar === '\n') {
          i++;
        }
        currentRow.push(currentField);
        if (currentRow.some(field => field.trim() !== "")) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = "";
      } else {
        currentField += char;
      }
    }
  }

  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some(field => field.trim() !== "")) {
      rows.push(currentRow);
    }
  }

  return rows;
}

function parseNumber(value: string | undefined): number | undefined {
  if (!value || value.trim() === "") return undefined;
  const cleaned = value.replace(/[$,\s]/g, "");
  const num = parseFloat(cleaned);
  return isNaN(num) ? undefined : num;
}

function parseInteger(value: string | undefined): number {
  if (!value || value.trim() === "") return 0;
  const cleaned = value.replace(/[$,\s]/g, "");
  const num = parseInt(cleaned, 10);
  return isNaN(num) ? 0 : num;
}

// ProTech OS signs people in (D-07) and bots use ProTech OS bot tokens; the bridge (./index.ts) has checked
// the Inventory level. The user object keeps the app's shape: manage -> admin, edit -> technician, view -> viewer.
async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = inventoryUser(req);
  if (!user) return res.status(401).json({ message: "Unauthorized" });
  if (req.body && typeof req.body === "object" && (req as any).principal?.via === "token") {
    delete req.body.skipAuditLog;
    delete req.body.deferAlerts;
  }
  (req as any).user = user;
  next();
}

async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const user = (req as any).user as User;
  if (user.role !== "admin") {
    return res.status(403).json({ message: "Admin access required" });
  }
  next();
}

// D-16: Inventory's Slack alerts (low stock, low wire, order placed) become ProTech OS notifications for
// people who manage Inventory, in the app and as phone push when that is set up. Nothing is sent to Slack.
async function sendSlackNotification(message: string) {
  try {
    const admins = (await storage.getAllUsers()).filter((u) => u.role === "admin" && !u.isDisabled);
    if (!admins.length) return;
    const [title, ...rest] = message.replace(/[*_`]/g, "").split("\n");
    await notify(getDb(), {
      userIds: admins.map((u) => u.id),
      module: "inventory",
      kind: "alert",
      title: title.slice(0, 200),
      body: rest.join("\n").trim().slice(0, 1000) || undefined,
      url: "/inventory",
    });
  } catch (error) {
    console.error("Failed to send Inventory notification:", error);
  }
}

async function createAuditLog(
  userId: string,
  action: string,
  entityType: string,
  entityId?: string,
  entityName?: string,
  locationPath?: string,
  beforeValues?: any,
  afterValues?: any
) {
  await storage.createAuditLog({
    userId,
    action,
    entityType,
    entityId,
    entityName,
    locationPath,
    beforeValues,
    afterValues,
  });
}

async function getBreadcrumbPath(folderId: string): Promise<string> {
  const parts: string[] = [];
  let currentFolder = await storage.getFolder(folderId);
  
  while (currentFolder) {
    parts.unshift(currentFolder.name);
    if (currentFolder.parentFolderId) {
      currentFolder = await storage.getFolder(currentFolder.parentFolderId);
    } else {
      const location = await storage.getLocation(currentFolder.locationId);
      if (location) {
        parts.unshift(location.name);
      }
      break;
    }
  }
  
  return parts.join(" > ");
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  app.use(auditRequestContext);
  // Health check endpoint - responds immediately without any DB operations
  // Must be registered before session middleware to avoid delays
  app.get("/api/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.set("trust proxy", 1);

  await storage.initSettings();
  await seedDefaultData();
  await migrateSlugs();
  await deduplicateFolderGroups();

  // ProTech OS: sign-up, login, logout and password reset are ProTech OS's (D-07; open question 2).
  app.get("/api/auth/me", requireAuth, async (req, res) => {
    const user = (req as any).user as User;
    const { passwordHash: _, ...safeUser } = user;
    res.json({ user: safeUser });
  });

  app.post("/api/alerts/flush", requireAuth, async (req, res) => {
    try {
      const { alerts } = req.body;
      
      if (!Array.isArray(alerts) || alerts.length === 0) {
        return res.json({ sent: 0 });
      }

      const user = (req as any).user as User;
      let sentCount = 0;

      for (const alert of alerts) {
        // Re-fetch item to validate current status before sending alert
        const currentItem = await storage.getItem(alert.itemId);
        if (!currentItem) {
          continue;
        }

        const currentStatus = currentItem.consumableStatus;
        
        if (alert.alertType === "low_stock") {
          // Only send low_stock alert if item is still low or empty
          if (currentStatus === "low" || currentStatus === "empty") {
            await sendSlackNotification(
              `Low stock alert: ${alert.itemName} is now ${currentStatus.toUpperCase()} at ${alert.locationPath || "Unknown location"}`
            );
            sentCount++;
          } else if (
            currentItem.category === "wire" &&
            currentItem.lowStockLengthFt !== null &&
            currentItem.wireLengthFt !== null &&
            parseFloat(currentItem.wireLengthFt) <= parseFloat(currentItem.lowStockLengthFt)
          ) {
            await sendSlackNotification(
              `Low wire alert: ${alert.itemName} is now ${Math.round(parseFloat(currentItem.wireLengthFt))}ft (threshold: ${Math.round(parseFloat(currentItem.lowStockLengthFt))}ft) at ${alert.locationPath || "Unknown location"}`
            );
            sentCount++;
          } else if (
            (currentItem.category === "device" || currentItem.category === "equipment") &&
            currentItem.lowStockThreshold !== null &&
            currentItem.quantity !== null &&
            currentItem.quantity <= currentItem.lowStockThreshold
          ) {
            await sendSlackNotification(
              `Low stock alert: ${alert.itemName} quantity is ${currentItem.quantity} (threshold: ${currentItem.lowStockThreshold}) at ${alert.locationPath || "Unknown location"}`
            );
            sentCount++;
          }
        } else if (alert.alertType === "ordered") {
          // Only send ordered alert if item is still marked as ordered
          if (currentItem.isOrdered || currentStatus === "ordered") {
            await sendSlackNotification(
              `Order placed: ${alert.itemName} has been marked as ORDERED at ${alert.locationPath || "Unknown location"} by ${user.name}`
            );
            sentCount++;
          }
        }
      }

      res.json({ sent: sentCount });
    } catch (error) {
      console.error("Failed to flush alerts:", error);
      res.status(500).json({ message: "Failed to send alerts" });
    }
  });

  // Flush pending audit logs when leaving edit mode
  app.post("/api/audit-logs/flush", requireAuth, async (req, res) => {
    try {
      const { logs } = req.body;
      
      if (!Array.isArray(logs) || logs.length === 0) {
        return res.json({ created: 0 });
      }

      const user = (req as any).user as User;
      let createdCount = 0;

      for (const log of logs) {
        // Skip if no actual changes
        if (!log.beforeState || !log.afterState) continue;
        
        // Calculate what actually changed
        const changedFields: Record<string, unknown> = {};
        const ignoredFields = ["deferAlerts", "skipAuditLog"];
        
        for (const key of Object.keys(log.afterState)) {
          if (ignoredFields.includes(key)) continue;
          const beforeVal = log.beforeState[key];
          const afterVal = log.afterState[key];
          const beforeNorm = (beforeVal === null || beforeVal === undefined || beforeVal === "") ? null : beforeVal;
          const afterNorm = (afterVal === null || afterVal === undefined || afterVal === "") ? null : afterVal;
          if (JSON.stringify(beforeNorm) !== JSON.stringify(afterNorm)) {
            changedFields[key] = afterVal;
          }
        }
        
        // Only create audit log if there were actual changes
        if (Object.keys(changedFields).length > 0) {
          const locationPath = await getBreadcrumbPath(log.folderId);
          await createAuditLog(
            user.id,
            "updated",
            "item",
            log.itemId,
            log.itemName,
            locationPath,
            log.beforeState,
            changedFields
          );
          createdCount++;
        }
      }

      res.json({ created: createdCount });
    } catch (error) {
      console.error("Failed to flush audit logs:", error);
      res.status(500).json({ message: "Failed to create audit logs" });
    }
  });

  app.get("/api/locations", requireAuth, async (req, res) => {
    const locations = await storage.getAllLocations();
    res.json(locations);
  });

  app.get("/api/locations/:id", requireAuth, async (req, res) => {
    const location = await resolveLocation(req.params.id);
    if (!location) {
      return res.status(404).json({ message: "Location not found" });
    }
    res.json(location);
  });

  app.get("/api/locations/:locationId/page-data", requireAuth, async (req, res) => {
    try {
      const location = await resolveLocation(req.params.locationId);
      if (!location) {
        return res.status(404).json({ message: "Location not found" });
      }

      const folderIdOrSlug = req.query.folderId as string | undefined;
      let currentFolder = folderIdOrSlug
        ? await resolveFolder(folderIdOrSlug, req.params.locationId)
        : undefined;

      if (folderIdOrSlug && !currentFolder) {
        return res.status(404).json({ message: "Folder not found" });
      }

      const resolvedFolderId = currentFolder?.id;

      const [folders, items, folderGroups, folderSections, breadcrumbs] = await Promise.all([
        resolvedFolderId
          ? storage.getChildFolders(resolvedFolderId)
          : storage.getRootFolders(location.id),
        resolvedFolderId
          ? storage.getItemsByFolder(resolvedFolderId)
          : Promise.resolve([]),
        resolvedFolderId
          ? storage.getFolderGroupsByFolder(resolvedFolderId)
          : Promise.resolve([]),
        resolvedFolderId
          ? storage.getFolderSectionsByFolder(resolvedFolderId)
          : Promise.resolve([]),
        resolvedFolderId
          ? (async () => {
              const crumbs: { id: string; name: string; slug: string | null; type: "location" | "folder" }[] = [];
              let f: typeof currentFolder | undefined = currentFolder;
              while (f) {
                crumbs.unshift({ id: f.id, name: f.name, slug: f.slug, type: "folder" });
                if (f.parentFolderId) {
                  f = await storage.getFolder(f.parentFolderId);
                } else {
                  crumbs.unshift({ id: location.id, name: location.name, slug: location.slug, type: "location" });
                  break;
                }
              }
              return crumbs;
            })()
          : Promise.resolve([{ id: location.id, name: location.name, slug: location.slug, type: "location" as const }]),
      ]);

      if (resolvedFolderId && items.length > 0) {
        const existingGroupNames = new Set(folderGroups.map(g => g.name));
        const uniqueGroupNames = new Set<string>();
        items.forEach(item => {
          if (item.groupName && !existingGroupNames.has(item.groupName)) {
            uniqueGroupNames.add(item.groupName);
          }
        });
        const groupNamesArray = Array.from(uniqueGroupNames);
        for (let i = 0; i < groupNamesArray.length; i++) {
          const newGroup = await storage.createFolderGroup({
            folderId: resolvedFolderId,
            name: groupNamesArray[i],
            sortOrder: folderGroups.length + i,
          });
          folderGroups.push(newGroup);
        }
      }

      res.json({
        location,
        currentFolder: currentFolder || null,
        folders,
        items: isProjectsLocation(location.name) ? await Promise.all(items.map(itemWithReservation)) : items,
        folderGroups,
        folderSections,
        breadcrumbs,
        ...(isProjectsLocation(location.name) ? { reservedItems: [], folderAvailability: {} }
          : await reservedLocationData(location.id, resolvedFolderId)),
      });
    } catch (error) {
      console.error("Failed to fetch location page data:", error);
      res.status(500).json({ message: "Failed to fetch page data" });
    }
  });

  app.post("/api/locations", requireAuth, requireAdmin, async (req, res) => {
    try {
      const data = insertLocationSchema.parse(req.body);
      const location = await storage.createLocation(data);
      await createAuditLog((req as any).user.id, "created", "location", location.id, location.name);
      res.json(location);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to create location" });
    }
  });

  app.patch("/api/locations/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      const existingLocation = await storage.getLocation(req.params.id);
      if (!existingLocation) {
        return res.status(404).json({ message: "Location not found" });
      }
      const location = await storage.updateLocation(req.params.id, req.body);
      await createAuditLog((req as any).user.id, "updated", "location", location?.id, location?.name, undefined, existingLocation, req.body);
      res.json(location);
    } catch (error) {
      res.status(500).json({ message: "Failed to update location" });
    }
  });

  app.delete("/api/locations/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      const location = await storage.getLocation(req.params.id);
      if (!location) {
        return res.status(404).json({ message: "Location not found" });
      }
      const folders = await storage.getFoldersByLocation(location.id);
      if (folders.length > 0) {
        return res.status(400).json({ message: "Cannot delete location with folders. Delete all folders first." });
      }
      await storage.deleteLocation(req.params.id);
      await createAuditLog((req as any).user.id, "deleted", "location", location.id, location.name, undefined, location);
      res.json({ message: "Location deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete location" });
    }
  });

  app.get("/api/folders", requireAuth, async (req, res) => {
    const { locationId, parentFolderId } = req.query;
    
    if (parentFolderId) {
      const folders = await storage.getChildFolders(parentFolderId as string);
      return res.json(folders);
    }
    
    if (locationId) {
      const folders = await storage.getRootFolders(locationId as string);
      return res.json(folders);
    }
    
    res.status(400).json({ message: "locationId or parentFolderId required" });
  });

  app.get("/api/folders/all", requireAuth, async (req, res) => {
    const folders = await storage.getAllFolders();
    res.json(folders);
  });

  app.get("/api/folders/:id", requireAuth, async (req, res) => {
    const locationId = req.query.locationId as string | undefined;
    const folder = await resolveFolder(req.params.id, locationId);
    if (!folder) {
      return res.status(404).json({ message: "Folder not found" });
    }
    res.json(folder);
  });

  app.get("/api/folders/:id/breadcrumbs", requireAuth, async (req, res) => {
    const breadcrumbs: { id: string; name: string; slug: string | null; type: "location" | "folder" }[] = [];
    const locationId = req.query.locationId as string | undefined;
    let currentFolder = await resolveFolder(req.params.id, locationId);
    
    while (currentFolder) {
      breadcrumbs.unshift({ id: currentFolder.id, name: currentFolder.name, slug: currentFolder.slug, type: "folder" });
      if (currentFolder.parentFolderId) {
        currentFolder = await storage.getFolder(currentFolder.parentFolderId);
      } else {
        const location = await storage.getLocation(currentFolder.locationId);
        if (location) {
          breadcrumbs.unshift({ id: location.id, name: location.name, slug: location.slug, type: "location" });
        }
        break;
      }
    }
    
    res.json(breadcrumbs);
  });

  app.post("/api/folders", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot create folders" });
      }
      
      const data = insertFolderSchema.parse(req.body);
      const folder = await storage.createFolder(data);
      
      const locationPath = await getBreadcrumbPath(folder.id);
      await createAuditLog(user.id, "created", "folder", folder.id, folder.name, locationPath);
      
      res.json(folder);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to create folder" });
    }
  });

  const updateFolderSchema = z.object({
    name: z.string().min(1).optional(),
    icon: z.string().nullable().optional(),
    iconColor: z.string().nullable().optional(),
  });

  app.patch("/api/folders/:id", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot update folders" });
      }
      
      const existingFolder = await storage.getFolder(req.params.id);
      if (!existingFolder) {
        return res.status(404).json({ message: "Folder not found" });
      }
      
      const validatedData = updateFolderSchema.parse(req.body);
      const updateData: { name?: string; icon?: string | null; iconColor?: string | null } = {};
      if (validatedData.name !== undefined) updateData.name = validatedData.name;
      if (validatedData.icon !== undefined) updateData.icon = validatedData.icon;
      if (validatedData.iconColor !== undefined) updateData.iconColor = validatedData.iconColor;
      
      const folder = await storage.updateFolder(req.params.id, updateData);
      if (!folder) {
        return res.status(500).json({ message: "Failed to update folder" });
      }
      
      const locationPath = await getBreadcrumbPath(folder.id);
      await createAuditLog(user.id, "updated", "folder", folder.id, folder.name, locationPath, existingFolder, updateData);
      
      res.json(folder);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to update folder" });
    }
  });

  app.delete("/api/folders/:id", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot delete folders" });
      }
      
      const folder = await storage.getFolder(req.params.id);
      if (!folder) {
        return res.status(404).json({ message: "Folder not found" });
      }

      const childFolders = await storage.getChildFolders(folder.id);
      if (childFolders.length > 0) {
        return res.status(400).json({ message: "Cannot delete folder with subfolders. Delete subfolders first." });
      }

      const items = await storage.getItemsByFolder(folder.id);
      if (items.length > 0) {
        return res.status(400).json({ message: "Cannot delete folder with items. Move or delete items first." });
      }

      const locationPath = await getBreadcrumbPath(folder.id);
      await storage.deleteFolder(req.params.id);
      await createAuditLog(user.id, "deleted", "folder", folder.id, folder.name, locationPath, folder);
      
      res.json({ message: "Folder deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete folder" });
    }
  });

  app.post("/api/folders/reorder", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot reorder folders" });
      }
      
      const { folderIds } = req.body;
      if (!Array.isArray(folderIds)) {
        return res.status(400).json({ message: "folderIds must be an array" });
      }
      
      await storage.reorderFolders(folderIds);
      res.json({ message: "Folders reordered" });
    } catch (error) {
      res.status(500).json({ message: "Failed to reorder folders" });
    }
  });

  app.get("/api/folder-groups", requireAuth, async (req, res) => {
    const { folderId } = req.query;
    if (!folderId) {
      return res.status(400).json({ message: "folderId required" });
    }
    const groups = await storage.getFolderGroupsByFolder(folderId as string);
    res.json(groups);
  });

  app.get("/api/folder-groups/:id", requireAuth, async (req, res) => {
    const group = await storage.getFolderGroup(req.params.id);
    if (!group) {
      return res.status(404).json({ message: "Group not found" });
    }
    res.json(group);
  });

  app.post("/api/folder-groups", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot create groups" });
      }
      
      const data = insertFolderGroupSchema.parse(req.body);
      const group = await storage.createFolderGroup(data);
      res.json(group);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to create group" });
    }
  });

  app.patch("/api/folder-groups/:id", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot update groups" });
      }
      
      const group = await storage.updateFolderGroup(req.params.id, req.body);
      if (!group) {
        return res.status(404).json({ message: "Group not found" });
      }
      res.json(group);
    } catch (error) {
      res.status(500).json({ message: "Failed to update group" });
    }
  });

  app.delete("/api/folder-groups/:id", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot delete groups" });
      }
      
      await storage.deleteFolderGroup(req.params.id);
      res.json({ message: "Group deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete group" });
    }
  });

  app.post("/api/folder-groups/reorder", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot reorder groups" });
      }
      
      const { groupIds } = req.body;
      if (!Array.isArray(groupIds)) {
        return res.status(400).json({ message: "groupIds must be an array" });
      }
      
      await storage.reorderFolderGroups(groupIds);
      res.json({ message: "Groups reordered" });
    } catch (error) {
      res.status(500).json({ message: "Failed to reorder groups" });
    }
  });

  // Folder Sections routes
  app.get("/api/folder-sections", requireAuth, async (req, res) => {
    const { folderId } = req.query;
    if (!folderId) {
      return res.status(400).json({ message: "folderId required" });
    }
    const sections = await storage.getFolderSectionsByFolder(folderId as string);
    res.json(sections);
  });

  app.get("/api/folder-sections/:id", requireAuth, async (req, res) => {
    const section = await storage.getFolderSection(req.params.id);
    if (!section) {
      return res.status(404).json({ message: "Section not found" });
    }
    res.json(section);
  });

  app.post("/api/folder-sections", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot create sections" });
      }
      
      const data = insertFolderSectionSchema.parse(req.body);
      const section = await storage.createFolderSection(data);
      res.json(section);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to create section" });
    }
  });

  app.patch("/api/folder-sections/:id", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot update sections" });
      }
      
      const section = await storage.updateFolderSection(req.params.id, req.body);
      if (!section) {
        return res.status(404).json({ message: "Section not found" });
      }
      res.json(section);
    } catch (error) {
      res.status(500).json({ message: "Failed to update section" });
    }
  });

  app.delete("/api/folder-sections/:id", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot delete sections" });
      }
      
      await storage.deleteFolderSection(req.params.id);
      res.json({ message: "Section deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete section" });
    }
  });

  app.post("/api/folders/:folderId/reorder-contents", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot reorder folder contents" });
      }
      
      const { folderId } = req.params;
      const { orderedList } = req.body;
      
      if (!Array.isArray(orderedList)) {
        return res.status(400).json({ message: "orderedList must be an array" });
      }
      
      for (const entry of orderedList) {
        if (!entry.type || !entry.id || !['section', 'group', 'item'].includes(entry.type)) {
          return res.status(400).json({ message: "Each entry must have type ('section', 'group' or 'item') and id" });
        }
      }
      
      await storage.reorderFolderContents(folderId, orderedList);
      res.json({ message: "Folder contents reordered" });
    } catch (error) {
      res.status(500).json({ message: "Failed to reorder folder contents" });
    }
  });

  app.get("/api/items", requireAuth, async (req, res) => {
    const { folderId } = req.query;
    if (!folderId) {
      return res.status(400).json({ message: "folderId required" });
    }
    const items = await storage.getItemsByFolder(folderId as string);
    
    // Auto-create folder_groups for items that have groupName but no folder_group record
    const existingGroups = await storage.getFolderGroupsByFolder(folderId as string);
    const existingGroupNames = new Set(existingGroups.map(g => g.name));
    const uniqueGroupNames = new Set<string>();
    
    items.forEach(item => {
      if (item.groupName && !existingGroupNames.has(item.groupName)) {
        uniqueGroupNames.add(item.groupName);
      }
    });
    
    // Create missing folder_groups
    const groupNamesArray = Array.from(uniqueGroupNames);
    for (let i = 0; i < groupNamesArray.length; i++) {
      await storage.createFolderGroup({
        folderId: folderId as string,
        name: groupNamesArray[i],
        sortOrder: existingGroups.length + i,
      });
    }
    
    res.json(items);
  });

  // SPN-060: availability by product, counting stock in project folders and stock promised to jobs.
  app.get("/api/availability", requireAuth, async (req, res) => {
    const query = String(req.query.q ?? "").trim();
    if (query.length < 2) return res.status(400).json({ message: "Type at least 2 characters" });
    res.json(await availabilityFor(query.slice(0, 100)));
  });

  app.get("/api/items/search", requireAuth, async (req, res) => {
    const { q, category, locationId, folderId } = req.query;
    const query = (q as string || "").trim();
    
    // Fetch items matching the query via database ILIKE (broad matching)
    const items = await storage.searchItems(query, {
      category: category as string,
      locationId: locationId as string,
      folderId: folderId as string,
    });
    
    // Apply smart ranking to reorder results by relevance
    if (query) {
      const rankedItems = searchAndRank(query, items, 50);
      res.json(rankedItems);
    } else {
      res.json(items);
    }
  });

  app.get("/api/items/export", requireAuth, async (req, res) => {
    try {
      const allItems = (await storage.searchItems("")).filter(item => !item.isReserved);
      const allFolders = await storage.getAllFolders();
      const allLocations = await storage.getAllLocations();
      
      const folderMap = new Map(allFolders.map((f: Folder) => [f.id, f]));
      const locationMap = new Map(allLocations.map((l: Location) => [l.id, l]));
      
      const csvHeaders = ["Name", "Category", "Quantity", "Wire Length (ft)", "Consumable Status", "Barcode", "Tags", "Folder", "Location"];
      const csvRows = allItems.map((item: Item) => {
        const folder = folderMap.get(item.folderId);
        const location = folder ? locationMap.get(folder.locationId) : null;
        return [
          `"${(item.name || "").replace(/"/g, '""')}"`,
          item.category || "",
          item.quantity?.toString() || "0",
          item.wireLengthFt?.toString() || "",
          item.consumableStatus || "",
          item.barcode || "",
          `"${(item.tags || []).join(", ")}"`,
          `"${(folder?.name || "").replace(/"/g, '""')}"`,
          `"${(location?.name || "").replace(/"/g, '""')}"`,
        ].join(",");
      });
      
      const csv = [csvHeaders.join(","), ...csvRows].join("\n");
      
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename="inventory-export-${new Date().toISOString().split('T')[0]}.csv"`);
      res.send(csv);
    } catch (error) {
      res.status(500).json({ message: "Failed to export inventory" });
    }
  });

  app.post("/api/folders/:folderId/import-csv", requireAuth, (csvUpload.single("file") as any), async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot import items" });
      }

      const { folderId } = req.params;
      const folder = await storage.getFolder(folderId);
      if (!folder) {
        return res.status(404).json({ message: "Folder not found" });
      }

      const file = req.file;
      if (!file) {
        return res.status(400).json({ message: "No CSV file uploaded" });
      }

      const csvContent = file.buffer.toString("utf-8");
      const rows = parseCSV(csvContent);

      if (rows.length < 2) {
        return res.status(400).json({ message: "CSV file is empty or has no data rows" });
      }

      const headers = rows[0].map(h => h.toLowerCase().trim());
      const dataRows = rows.slice(1);

      const nameIndex = headers.findIndex(h => h === "name");
      const categoryIndex = headers.findIndex(h => h === "category");
      const quantityIndex = headers.findIndex(h => h === "quantity");
      const wireLengthIndex = headers.findIndex(h => h.includes("wire") && h.includes("length"));
      const consumableStatusIndex = headers.findIndex(h => h.includes("consumable") || h.includes("status"));
      const barcodeIndex = headers.findIndex(h => h === "barcode");
      const tagsIndex = headers.findIndex(h => h === "tags");
      const costIndex = headers.findIndex(h => h === "cost");
      const salePriceIndex = headers.findIndex(h => h.includes("sale") || h.includes("price"));
      const conditionIndex = headers.findIndex(h => h === "condition");

      if (nameIndex === -1) {
        return res.status(400).json({ message: "CSV must have a 'Name' column" });
      }

      const validCategories = ["device", "equipment", "consumable", "wire"];
      const validConsumableStatuses = ["filled", "good", "mid", "low", "empty"];
      const validConditions = ["brand_new", "new_opened", "used"];

      const createdItems: Item[] = [];
      const errors: { row: number; error: string }[] = [];

      for (let i = 0; i < dataRows.length; i++) {
        const row = dataRows[i];
        const rowNum = i + 2;

        try {
          const name = row[nameIndex]?.trim();
          if (!name) {
            errors.push({ row: rowNum, error: "Name is required" });
            continue;
          }

          let category = row[categoryIndex]?.toLowerCase().trim() || "equipment";
          if (!validCategories.includes(category)) {
            category = "equipment";
          }

          const quantity = parseInteger(row[quantityIndex]);
          const wireLengthFt = parseNumber(row[wireLengthIndex]);

          let consumableStatus: string | undefined = row[consumableStatusIndex]?.toLowerCase().trim();
          if (consumableStatus && !validConsumableStatuses.includes(consumableStatus)) {
            consumableStatus = undefined;
          }

          const barcode = row[barcodeIndex]?.trim() || undefined;

          const tagsStr = row[tagsIndex]?.trim();
          const tags = tagsStr ? tagsStr.split(",").map(t => t.trim()).filter(t => t) : undefined;

          const cost = parseNumber(row[costIndex]);
          const salePrice = parseNumber(row[salePriceIndex]);

          let condition: string | undefined = row[conditionIndex]?.toLowerCase().trim().replace(/\s+/g, "_");
          if (condition && !validConditions.includes(condition)) {
            condition = undefined;
          }

          const itemData: any = {
            folderId,
            name,
            category: category as any,
            quantity,
          };

          if (wireLengthFt !== undefined) {
            itemData.wireLengthFt = wireLengthFt.toString();
          }
          if (consumableStatus) {
            itemData.consumableStatus = consumableStatus;
          }
          if (barcode) {
            itemData.barcode = barcode;
          }
          if (tags && tags.length > 0) {
            itemData.tags = tags;
          }
          if (cost !== undefined) {
            itemData.cost = cost.toString();
          }
          if (salePrice !== undefined) {
            itemData.salePrice = salePrice.toString();
          }
          if (condition) {
            itemData.condition = condition;
          }

          const item = await storage.createItem(itemData);
          createdItems.push(item);

          const locationPath = await getBreadcrumbPath(folderId);
          await createAuditLog(user.id, "created", "item", item.id, item.name, locationPath, null, itemData);
        } catch (err) {
          errors.push({ row: rowNum, error: err instanceof Error ? err.message : "Unknown error" });
        }
      }

      res.json({
        imported: createdItems.length,
        errors: errors.length,
        errorDetails: errors.slice(0, 10),
        items: createdItems,
      });
    } catch (error) {
      console.error("CSV import error:", error);
      res.status(500).json({ message: "Failed to import CSV" });
    }
  });

  app.get("/api/items/low-stock", requireAuth, async (req, res) => {
    const items = await storage.getLowStockItems();
    res.json(items);
  });

  app.post("/api/items/reorder", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot reorder items" });
      }
      
      const { itemIds } = req.body;
      if (!Array.isArray(itemIds)) {
        return res.status(400).json({ message: "itemIds must be an array" });
      }
      
      await storage.reorderItems(itemIds);
      res.json({ message: "Items reordered" });
    } catch (error) {
      res.status(500).json({ message: "Failed to reorder items" });
    }
  });

  app.get("/api/items/by-sort-order", requireAuth, async (req, res) => {
    const { folderId } = req.query;
    if (!folderId) {
      return res.status(400).json({ message: "folderId required" });
    }
    const items = await storage.getItemsByFolderWithSortOrder(folderId as string);
    res.json(items);
  });

  app.get("/api/items/filter-by-tags", requireAuth, async (req, res) => {
    const { folderId, tags } = req.query;
    if (!folderId) {
      return res.status(400).json({ message: "folderId required" });
    }
    if (!tags) {
      return res.status(400).json({ message: "tags required" });
    }
    const tagArray = (tags as string).split(",").filter(t => t.trim());
    const items = await storage.filterItemsByTags(folderId as string, tagArray);
    res.json(items);
  });

  app.get("/api/items/barcode/:barcode", requireAuth, async (req, res) => {
    const item = await storage.getItemByBarcode(req.params.barcode);
    if (!item) {
      return res.status(404).json({ message: "Item not found" });
    }
    const folder = await storage.getFolder(item.folderId);
    const location = folder ? await storage.getLocation(folder.locationId) : null;
    res.json({ item, folder, location });
  });

  app.get("/api/items/:id", requireAuth, async (req, res) => {
    const item = await storage.getItem(req.params.id);
    if (!item) {
      return res.status(404).json({ message: "Item not found" });
    }
    res.json(await itemWithReservation(item));
  });

  app.post("/api/items", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot create items" });
      }
      
      const data = insertItemSchema.parse({ ...req.body, originFolderId: undefined });
      
      // Resolve groupId from groupName if provided
      if (data.groupName && data.folderId) {
        const existingGroups = await storage.getFolderGroupsByFolder(data.folderId);
        const matchingGroup = existingGroups.find((g: { name: string }) => g.name === data.groupName);
        if (matchingGroup) {
          (data as any).groupId = matchingGroup.id;
        } else {
          const newGroup = await storage.createFolderGroup({
            folderId: data.folderId,
            name: data.groupName,
            sortOrder: existingGroups.length,
          });
          (data as any).groupId = newGroup.id;
        }
      }
      
      const item = await storage.createItem(data);
      
      const locationPath = await getBreadcrumbPath(item.folderId);
      await createAuditLog(user.id, "created", "item", item.id, item.name, locationPath, null, data);
      
      res.json(item);
    } catch (error) {
      console.error("Create item error:", error);
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      const errorMessage = error instanceof Error ? error.message : "Failed to create item";
      res.status(500).json({ message: errorMessage });
    }
  });

  app.patch("/api/items/:id", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot update items" });
      }
      
      const existingItem = await storage.getItem(req.params.id);
      if (!existingItem) {
        return res.status(404).json({ message: "Item not found" });
      }

      const beforeStatus = existingItem.consumableStatus;
      
      // Auto-create folder_group if groupName is being set and doesn't exist
      // Also resolve groupId from groupName so the item is properly assigned
      if (req.body.groupName !== undefined) {
        const folderId = req.body.folderId || existingItem.folderId;
        const existingGroups = await storage.getFolderGroupsByFolder(folderId);
        
        if (req.body.groupName) {
          const matchingGroup = existingGroups.find((g: { name: string }) => g.name === req.body.groupName);
          if (matchingGroup) {
            req.body.groupId = matchingGroup.id;
          } else {
            const newGroup = await storage.createFolderGroup({
              folderId,
              name: req.body.groupName,
              sortOrder: existingGroups.length,
            });
            req.body.groupId = newGroup.id;
          }
        } else {
          req.body.groupId = null;
          req.body.groupName = null;
        }
      }
      
      const item = await storage.updateItem(req.params.id, req.body);
      const afterStatus = item?.consumableStatus;
      
      const locationPath = await getBreadcrumbPath(existingItem.folderId);
      
      // Skip audit log if in edit mode (will be created when leaving edit mode)
      const skipAuditLog = req.body.skipAuditLog === true;
      
      if (!skipAuditLog || (typeof req.body.folderId === "string" && req.body.folderId !== existingItem.folderId)) {
        // Only log fields that actually changed (compare before/after values)
        const changedFields: Record<string, unknown> = {};
        const ignoredFields = ["deferAlerts", "skipAuditLog"];
        for (const key of Object.keys(req.body)) {
          if (ignoredFields.includes(key)) continue;
          const beforeVal = (existingItem as any)[key];
          const afterVal = req.body[key];
          // Normalize for comparison: treat null, undefined, empty string as equivalent
          const beforeNorm = (beforeVal === null || beforeVal === undefined || beforeVal === "") ? null : beforeVal;
          const afterNorm = (afterVal === null || afterVal === undefined || afterVal === "") ? null : afterVal;
          if (JSON.stringify(beforeNorm) !== JSON.stringify(afterNorm)) {
            changedFields[key] = afterVal;
          }
        }
        
        // Only create audit log if there were actual changes
        if (Object.keys(changedFields).length > 0) {
          await createAuditLog(
            user.id,
            "updated",
            "item",
            item?.id,
            item?.name,
            locationPath,
            existingItem,
            changedFields
          );
        }
      }

      // Check if alerts should be deferred (sent when lock is re-enabled)
      const deferAlerts = req.body.deferAlerts === true;
      const pendingAlerts: Array<{ alertType: string; status?: string; locationPath: string }> = [];

      // Trigger low stock alert when status changes TO low/empty (from anything else including null)
      if (
        afterStatus &&
        !["low", "empty"].includes(beforeStatus || "") &&
        ["low", "empty"].includes(afterStatus)
      ) {
        if (deferAlerts) {
          pendingAlerts.push({ alertType: "low_stock", status: afterStatus, locationPath });
        } else {
          await sendSlackNotification(
            `Low stock alert: ${item?.name} is now ${afterStatus.toUpperCase()} at ${locationPath}`
          );
        }
      }

      // Notification when consumable status is marked as ordered
      if (afterStatus === "ordered" && beforeStatus !== "ordered") {
        if (deferAlerts) {
          pendingAlerts.push({ alertType: "ordered", locationPath });
        } else {
          await sendSlackNotification(
            `Order placed: ${item?.name} has been marked as ORDERED at ${locationPath} by ${user.name}`
          );
        }
      }

      // Notification when isOrdered flag is toggled on
      if (req.body.isOrdered === true && !existingItem.isOrdered) {
        if (deferAlerts) {
          pendingAlerts.push({ alertType: "ordered", locationPath });
        } else {
          await sendSlackNotification(
            `Order placed: ${item?.name} has been marked as ORDERED at ${locationPath} by ${user.name}`
          );
        }
      }

      // Low stock threshold check for device/equipment items
      if (
        item &&
        (item.category === "device" || item.category === "equipment") &&
        item.lowStockThreshold !== null &&
        item.lowStockThreshold !== undefined &&
        item.quantity !== null &&
        item.quantity !== undefined
      ) {
        const beforeQty = existingItem.quantity ?? 0;
        const afterQty = item.quantity ?? 0;
        const threshold = item.lowStockThreshold;
        
        // Alert when quantity drops to or below threshold (and wasn't already below)
        if (beforeQty > threshold && afterQty <= threshold) {
          if (deferAlerts) {
            pendingAlerts.push({ alertType: "low_stock", status: `${afterQty} units`, locationPath });
          } else {
            await sendSlackNotification(
              `Low stock alert: ${item.name} quantity is now ${afterQty} (threshold: ${threshold}) at ${locationPath}`
            );
          }
        }
      }

      // Wire low stock length check
      if (
        item &&
        item.category === "wire" &&
        item.lowStockLengthFt !== null &&
        item.wireLengthFt !== null
      ) {
        const beforeLength = existingItem.wireLengthFt ? parseFloat(existingItem.wireLengthFt) : null;
        const afterLength = parseFloat(item.wireLengthFt);
        const threshold = parseFloat(item.lowStockLengthFt);
        
        // Alert when wire length drops to or below threshold (and wasn't already below)
        if ((beforeLength === null || beforeLength > threshold) && afterLength <= threshold) {
          if (deferAlerts) {
            pendingAlerts.push({ alertType: "low_stock", status: `${Math.round(afterLength)}ft remaining`, locationPath });
          } else {
            await sendSlackNotification(
              `Low wire alert: ${item.name} is now ${Math.round(afterLength)}ft (threshold: ${Math.round(threshold)}ft) at ${locationPath}`
            );
          }
        }
      }
      
      // Return item with any pending alerts that frontend should queue
      res.json({ ...item, pendingAlerts: pendingAlerts.length > 0 ? pendingAlerts : undefined });
    } catch (error) {
      res.status(500).json({ message: "Failed to update item" });
    }
  });

  // IMPORTANT: Batch delete must be registered BEFORE /api/items/:id to avoid route matching issues
  app.delete("/api/items/batch", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot delete items" });
      }

      const { itemIds } = req.body;
      if (!Array.isArray(itemIds) || itemIds.length === 0) {
        return res.status(400).json({ message: "itemIds must be a non-empty array" });
      }

      const deletedItems: string[] = [];
      const errors: { itemId: string; error: string }[] = [];

      for (const itemId of itemIds) {
        try {
          const item = await storage.getItem(itemId);
          if (!item) {
            errors.push({ itemId, error: "Item not found" });
            continue;
          }

          const locationPath = await getBreadcrumbPath(item.folderId);
          
          await storage.deleteItem(itemId);
          
          await createAuditLog(
            user.id,
            "deleted",
            "item",
            item.id,
            item.name,
            locationPath,
            item,
            null
          );

          deletedItems.push(itemId);
        } catch (error: any) {
          errors.push({ itemId, error: error.message || "Delete failed" });
        }
      }

      res.json({
        success: true,
        deletedCount: deletedItems.length,
        errorCount: errors.length,
        deletedItems,
        errors,
      });
    } catch (error) {
      console.error("Batch delete items error:", error);
      res.status(500).json({ message: "Failed to delete items" });
    }
  });

  app.delete("/api/items/:id", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot delete items" });
      }
      
      const item = await storage.getItem(req.params.id);
      if (!item) {
        return res.status(404).json({ message: "Item not found" });
      }

      const locationPath = await getBreadcrumbPath(item.folderId);
      await storage.deleteItem(req.params.id);
      await createAuditLog(user.id, "deleted", "item", item.id, item.name, locationPath, item);
      
      res.json({ message: "Item deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete item" });
    }
  });

  // Bulk move items to a different folder
  app.post("/api/items/move", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot move items" });
      }

      const { itemIds, targetFolderId, targetGroupId, quantity } = req.body;
      
      if (!Array.isArray(itemIds) || itemIds.length === 0) {
        return res.status(400).json({ message: "No items specified" });
      }
      
      if (!targetFolderId) {
        return res.status(400).json({ message: "Target folder is required" });
      }

      // Verify target folder exists
      const targetFolder = await storage.getFolder(targetFolderId);
      if (!targetFolder) {
        return res.status(404).json({ message: "Target folder not found" });
      }

      // If a target group is specified, verify it exists and belongs to the target folder
      let targetGroup: { id: string; name: string } | null = null;
      if (targetGroupId) {
        const groups = await storage.getFolderGroupsByFolder(targetFolderId);
        targetGroup = groups.find((g: { id: string; name: string }) => g.id === targetGroupId) || null;
        if (!targetGroup) {
          return res.status(404).json({ message: "Target group not found in destination folder" });
        }
      }

      const targetPath = await getBreadcrumbPath(targetFolderId);
      const movedItems: string[] = [];
      let splitCreated = false;

      for (const itemId of itemIds) {
        const item = await storage.getItem(itemId);
        if (!item) continue;
        
        const isSameFolder = item.folderId === targetFolderId;
        const newGroupId = targetGroup?.id || null;
        const newGroupName = targetGroup?.name || null;
        const isGroupChange = item.groupId !== newGroupId;
        
        // Handle partial quantity move (split)
        if (quantity && itemIds.length === 1 && item.quantity && quantity < item.quantity) {
          const sourcePath = await getBreadcrumbPath(item.folderId);
          const remainingQty = item.quantity - quantity;
          
          // Reduce quantity of original item
          await storage.updateItem(itemId, { quantity: remainingQty });
          
          // Create new item at destination with moved quantity
          const newItem = await storage.createItem({
            folderId: targetFolderId,
            originFolderId: await (async () => {
              const sourceFolder = await storage.getFolder(item.folderId);
              const sourceLocation = sourceFolder && await storage.getLocation(sourceFolder.locationId);
              const destination = await storage.getLocation(targetFolder.locationId);
              return sourceLocation && destination && !isProjectsLocation(sourceLocation.name) && isProjectsLocation(destination.name)
                ? item.folderId : item.originFolderId;
            })(),
            groupId: newGroupId,
            groupName: newGroupName,
            name: item.name,
            category: item.category,
            quantity: quantity,
            lowStockThreshold: item.lowStockThreshold,
            wireLengthFt: item.wireLengthFt,
            consumableStatus: item.consumableStatus,
            wireNotes: item.wireNotes,
            cost: item.cost,
            salePrice: item.salePrice,
            tags: item.tags,
            imageUrl: item.imageUrl,
            barcode: item.barcode,
            variantLabel: item.variantLabel,
            condition: item.condition,
            isOrdered: false,
            lowStockDismissed: false,
          });
          
          await createAuditLog(
            user.id,
            "split",
            "item",
            item.id,
            item.name,
            `Split ${quantity} of ${item.quantity} to ${targetPath}`,
            { quantity: item.quantity, folderId: item.folderId },
            { quantity: remainingQty, newItemId: newItem.id, movedQuantity: quantity, toFolderId: targetFolderId }
          );
          
          movedItems.push(newItem.id);
          splitCreated = true;
          continue;
        }
        
        // Process if moving to different folder OR changing group within same folder
        if (!isSameFolder || isGroupChange) {
          const sourcePath = await getBreadcrumbPath(item.folderId);
          
          // Move item - set group if specified, otherwise clear group metadata
          await storage.updateItem(itemId, { 
            folderId: targetFolderId,
            groupName: newGroupName,
            groupId: newGroupId,
          });
          
          const actionDescription = isSameFolder 
            ? `${sourcePath} (group: ${item.groupName || 'none'} → ${newGroupName || 'none'})`
            : `${sourcePath} → ${targetPath}`;
          
          await createAuditLog(
            user.id,
            "moved",
            "item",
            item.id,
            item.name,
            actionDescription,
            { folderId: item.folderId, groupId: item.groupId },
            { folderId: targetFolderId, groupId: newGroupId }
          );
          
          movedItems.push(itemId);
        }
      }

      res.json({ message: `Moved ${movedItems.length} items`, movedItems, splitCreated });
    } catch (error) {
      console.error("Move items error:", error);
      res.status(500).json({ message: "Failed to move items" });
    }
  });

  app.post("/api/items/batch", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot update items" });
      }

      const data = batchUpdateItemsSchema.parse(req.body);
      const { itemIds, updates } = data;

      const results: any[] = [];
      const errors: { itemId: string; error: string }[] = [];

      for (const itemId of itemIds) {
        try {
          const existingItem = await storage.getItem(itemId);
          if (!existingItem) {
            errors.push({ itemId, error: "Item not found" });
            continue;
          }

          const updateData: any = {};

          if (updates.quantity !== undefined) {
            updateData.quantity = updates.quantity;
          } else if (updates.quantityDelta !== undefined) {
            const currentQty = existingItem.quantity || 0;
            updateData.quantity = Math.max(0, currentQty + updates.quantityDelta);
          }

          if (updates.consumableStatus !== undefined) {
            updateData.consumableStatus = updates.consumableStatus;
          }

          if (updates.folderId !== undefined) {
            updateData.folderId = updates.folderId;
          }

          if (Object.keys(updateData).length > 0) {
            const updatedItem = await storage.updateItem(itemId, updateData);
            
            const locationPath = await getBreadcrumbPath(existingItem.folderId);
            await createAuditLog(
              user.id,
              "batch_updated",
              "item",
              updatedItem?.id,
              updatedItem?.name,
              locationPath,
              existingItem,
              updateData
            );

            results.push(updatedItem);
          } else {
            results.push(existingItem);
          }
        } catch (error: any) {
          errors.push({ itemId, error: error.message || "Update failed" });
        }
      }

      res.json({
        success: true,
        updatedCount: results.length,
        errorCount: errors.length,
        results,
        errors,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to batch update items" });
    }
  });

  app.post("/api/items/:id/image", requireAuth, (upload.single("image") as any), async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot upload images" });
      }

      const item = await storage.getItem(req.params.id);
      if (!item) {
        return res.status(404).json({ message: "Item not found" });
      }

      if (!req.file) {
        return res.status(400).json({ message: "No image file provided" });
      }

      if (item.imageUrl) {
        await getStorage().delete(photoKey(item.imageUrl)).catch(() => undefined);
      }

      const imageUrl = `/uploads/${req.file.filename}`;
      const updatedItem = await storage.updateItem(req.params.id, { imageUrl });

      const locationPath = await getBreadcrumbPath(item.folderId);
      await createAuditLog(
        user.id,
        "uploaded_image",
        "item",
        item.id,
        item.name,
        locationPath,
        { imageUrl: item.imageUrl },
        { imageUrl }
      );

      res.json(updatedItem);
    } catch (error: any) {
      if (error.message?.includes("Invalid file type")) {
        return res.status(400).json({ message: error.message });
      }
      res.status(500).json({ message: "Failed to upload image" });
    }
  });

  app.delete("/api/items/:id/image", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") {
        return res.status(403).json({ message: "Viewers cannot delete images" });
      }

      const item = await storage.getItem(req.params.id);
      if (!item) {
        return res.status(404).json({ message: "Item not found" });
      }

      if (item.imageUrl) {
        await getStorage().delete(photoKey(item.imageUrl)).catch(() => undefined);
      }

      const updatedItem = await storage.updateItem(req.params.id, { imageUrl: null });

      const locationPath = await getBreadcrumbPath(item.folderId);
      await createAuditLog(
        user.id,
        "deleted_image",
        "item",
        item.id,
        item.name,
        locationPath,
        { imageUrl: item.imageUrl },
        { imageUrl: null }
      );

      res.json(updatedItem);
    } catch (error) {
      res.status(500).json({ message: "Failed to delete image" });
    }
  });

  // Item photos from private storage (signed-in people with Inventory access; the app served them publicly).
  app.get("/uploads/:file", requireAuth, async (req, res) => {
    const name = String(req.params.file);
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(png|jpe?g|webp|gif)$/i.test(name)) return res.status(404).end();
    const data = await getStorage().get(photoKey(name));
    if (!data) return res.status(404).end();
    const ext = path.extname(name).toLowerCase();
    res.setHeader("Content-Type", ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".gif" ? "image/gif" : "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(data);
  });

  app.get("/api/stats", requireAuth, async (req, res) => {
    const locations = await storage.getAllLocations();
    const lowStockItems = await storage.getLowStockItems();
    
    const locationsWithStats = await Promise.all(
      locations.map(async (loc) => {
        const folders = await storage.getFoldersByLocation(loc.id);
        let itemCount = 0;
        let lowStockCount = 0;
        
        for (const folder of folders) {
          const items = isProjectsLocation(loc.name) ? [] : await storage.getItemsByFolder(folder.id);
          itemCount += items.length;
          lowStockCount += items.filter(
            (i) =>
              !i.lowStockDismissed &&
              ((i.category === "consumable" && (i.consumableStatus === "low" || i.consumableStatus === "empty")) ||
              ((i.category === "device" || i.category === "equipment") && (i.quantity === 0 || i.quantity === null)) ||
              (i.category === "wire" && i.lowStockLengthFt !== null && i.wireLengthFt !== null && parseFloat(i.wireLengthFt) <= parseFloat(i.lowStockLengthFt)))
          ).length;
        }
        
        return {
          ...loc,
          folderCount: folders.length,
          itemCount,
          lowStockCount,
        };
      })
    );

    const allItems = (await storage.searchItems("")).filter(item => !item.isReserved);
    const recentItems = allItems
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 10);
    
    // Add location/folder slugs to items for navigation
    const allFolders = await storage.getAllFolders();
    const folderMap = new Map(allFolders.map(f => [f.id, f]));
    const locationMap = new Map(locations.map(l => [l.id, l]));
    
    const enrichedLowStockItems = lowStockItems.map(item => {
      const folder = folderMap.get(item.folderId);
      const location = folder ? locationMap.get(folder.locationId) : null;
      return {
        ...item,
        locationId: folder?.locationId || null,
        locationSlug: location?.slug || null,
        folderSlug: folder?.slug || null,
      };
    });
    
    const enrichedRecentItems = recentItems.map(item => {
      const folder = folderMap.get(item.folderId);
      const location = folder ? locationMap.get(folder.locationId) : null;
      return {
        ...item,
        locationId: folder?.locationId || null,
        locationSlug: location?.slug || null,
        folderSlug: folder?.slug || null,
      };
    });
    
    res.json({
      locations: locationsWithStats,
      recentItems: enrichedRecentItems,
      lowStockItems: enrichedLowStockItems,
    });
  });

  app.get("/api/settings/public", requireAuth, async (req, res) => {
    const settings = await storage.getSettings();
    res.json({ iconColor: settings?.iconColor || null });
  });

  app.get("/api/settings", requireAuth, requireAdmin, async (req, res) => {
    const settings = await storage.getSettings();
    res.json(settings);
  });

  app.patch("/api/settings", requireAuth, requireAdmin, async (req, res) => {
    try {
      const user = (req as any).user as User;
      const data = updateAppSettingsSchema.parse(req.body);
      const settings = await storage.updateSettings(data);
      
      await createAuditLog(user.id, "updated", "settings", "1", "App Settings", undefined, undefined, data);
      
      res.json(settings);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      res.status(500).json({ message: "Failed to update settings" });
    }
  });

  // ProTech OS: the user list is read-only here (for names on the activity log); adding, changing and
  // removing users is ProTech OS Admin -> Users (D-07).
  app.get("/api/users", requireAuth, requireAdmin, async (_req, res) => {
    res.json(await storage.getAllUsers());
  });

  app.get("/api/audit-logs", requireAuth, async (req, res) => {
    const { userId, entityType, startDate, endDate } = req.query;
    
    const filters: any = {};
    if (userId) filters.userId = userId;
    if (entityType) filters.entityType = entityType;
    if (startDate) filters.startDate = new Date(startDate as string);
    if (endDate) filters.endDate = new Date(endDate as string);
    
    const logs = await storage.getAuditLogs(filters);
    
    const users = await storage.getAllUsers();
    const userMap = new Map(users.map((u) => [u.id, u.name]));
    
    const logsWithUserNames = logs.map((log) => ({
      ...log,
      userName: log.userId ? userMap.get(log.userId) || "Deleted User" : "Deleted User",
    }));
    
    res.json(logsWithUserNames);
  });

  app.get("/api/audit-logs/export", requireAuth, async (req, res) => {
    const logs = await storage.getAuditLogs();
    const users = await storage.getAllUsers();
    const userMap = new Map(users.map((u) => [u.id, u.name]));
    
    const csvRows = [
      ["Timestamp", "User", "Action", "Entity Type", "Entity Name", "Location Path"].join(","),
      ...logs.map((log) =>
        [
          log.createdAt.toISOString(),
          log.userId ? userMap.get(log.userId) || "Deleted User" : "Deleted User",
          log.action,
          log.entityType,
          log.entityName || "",
          log.locationPath || "",
        ]
          .map((v) => `"${v}"`)
          .join(",")
      ),
    ];

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=audit-logs.csv");
    res.send(csvRows.join("\n"));
  });

  // Voice Inventory Endpoints
  // Use Replit AI Integrations for text-based AI (GPT parsing)
  // ProTech OS: created on first use, so the module loads without a key (the OpenAI client throws without
  // one). AI_INTEGRATIONS_* were Replit's; OPENAI_API_KEY works for both when set in Vercel.
  let openaiClient: OpenAI | undefined;
  const openai = {
    get chat() {
      openaiClient ??= new OpenAI({
        apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY || process.env.OPENAI_API_KEY,
        baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL || undefined,
      });
      return openaiClient.chat;
    },
  };
  
  // Use direct OpenAI API key for Whisper audio transcription
  // (Replit AI Integrations doesn't support audio/transcription endpoints)
  const whisperClient = process.env.OPENAI_API_KEY 
    ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
    : null;

  const audioUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      if (file.mimetype.startsWith("audio/") || file.mimetype === "application/octet-stream") {
        cb(null, true);
      } else {
        cb(new Error("Only audio files are allowed"));
      }
    },
  });

  function getAudioExtension(mimetype: string): string {
    if (mimetype.includes("webm")) return "webm";
    if (mimetype.includes("mp4") || mimetype.includes("m4a") || mimetype.includes("x-m4a")) return "m4a";
    if (mimetype.includes("ogg")) return "ogg";
    if (mimetype.includes("wav") || mimetype.includes("wave")) return "wav";
    if (mimetype.includes("mpeg") || mimetype.includes("mp3")) return "mp3";
    return "webm";
  }

  async function convertToWav(inputBuffer: Buffer, inputExt: string): Promise<{ wavBuffer: Buffer | null; error: string | null }> {
    const { spawn } = await import("child_process");
    const tmpDir = path.join((await import("node:os")).tmpdir(), "protech-inventory"); // writable on Vercel too
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    
    const timestamp = Date.now();
    const inputPath = path.join(tmpDir, `input-${timestamp}.${inputExt}`);
    const outputPath = path.join(tmpDir, `output-${timestamp}.wav`);
    
    try {
      fs.writeFileSync(inputPath, inputBuffer);
      
      return new Promise((resolve) => {
        const ffmpeg = spawn("ffmpeg", [
          "-y",
          "-i", inputPath,
          "-ac", "1",
          "-ar", "16000",
          "-f", "wav",
          outputPath
        ]);
        
        let stderr = "";
        ffmpeg.stderr.on("data", (data) => {
          stderr += data.toString();
        });
        
        ffmpeg.on("close", (code) => {
          try {
            fs.unlinkSync(inputPath);
          } catch {}
          
          if (code !== 0) {
            console.error("[FFmpeg] Conversion failed:", stderr);
            resolve({ wavBuffer: null, error: stderr });
            return;
          }
          
          try {
            const wavBuffer = fs.readFileSync(outputPath);
            fs.unlinkSync(outputPath);
            resolve({ wavBuffer, error: null });
          } catch (err) {
            resolve({ wavBuffer: null, error: "Failed to read converted file" });
          }
        });
        
        ffmpeg.on("error", (err) => {
          console.error("[FFmpeg] Spawn error:", err);
          try { fs.unlinkSync(inputPath); } catch {}
          resolve({ wavBuffer: null, error: err.message });
        });
        
        setTimeout(() => {
          ffmpeg.kill();
          resolve({ wavBuffer: null, error: "FFmpeg timeout" });
        }, 30000);
      });
    } catch (err: any) {
      try { fs.unlinkSync(inputPath); } catch {}
      return { wavBuffer: null, error: err.message };
    }
  }

  app.post("/api/voice/transcribe", requireAuth, (audioUpload.single("audio") as any), async (req, res) => {
    const audioFile = req.file;
    const isDev = process.env.NODE_ENV !== "production";
    
    // Debug info for dev
    const debug: Record<string, any> = {};
    
    console.log("[Transcribe] Request headers:", {
      contentType: req.headers["content-type"],
    });
    
    if (!audioFile) {
      console.error("[Transcribe] NO_FILE_RECEIVED");
      return res.status(400).json({ 
        error: "NO_FILE_RECEIVED",
        message: "No audio file received" 
      });
    }
    
    if (!audioFile.buffer || audioFile.buffer.length === 0) {
      console.error("[Transcribe] EMPTY_FILE");
      return res.status(400).json({ 
        error: "EMPTY_FILE",
        message: "Empty audio file" 
      });
    }
    
    if (audioFile.buffer.length < 2000) {
      console.error("[Transcribe] FILE_TOO_SMALL:", audioFile.buffer.length);
      return res.status(400).json({ 
        error: "FILE_TOO_SMALL",
        message: "Recording too short. Try speaking longer." 
      });
    }

    console.log("[Transcribe] Received audio:", {
      mimetype: audioFile.mimetype,
      size: audioFile.buffer.length,
      originalname: audioFile.originalname,
    });
    
    debug.receivedMime = audioFile.mimetype;
    debug.receivedSize = audioFile.buffer.length;

    try {
      const inputExt = getAudioExtension(audioFile.mimetype);
      let audioBuffer = audioFile.buffer;
      let filename = `voice-input.wav`;
      let usedFormat: "wav" | "original" = "original";
      
      // Try to convert to WAV using ffmpeg for better compatibility
      const { wavBuffer, error: conversionError } = await convertToWav(audioFile.buffer, inputExt);
      debug.conversionAttempted = true;
      
      if (wavBuffer) {
        console.log("[Transcribe] FFmpeg conversion successful, size:", wavBuffer.length);
        audioBuffer = wavBuffer;
        usedFormat = "wav";
        debug.conversionError = null;
      } else {
        console.log("[Transcribe] FFmpeg conversion failed, using original:", conversionError);
        filename = `voice-input.${inputExt}`;
        debug.conversionError = conversionError;
      }
      
      const audioBlob = new Blob([new Uint8Array(audioBuffer)], { type: usedFormat === "wav" ? "audio/wav" : audioFile.mimetype });
      const file = new File([audioBlob], filename, { type: usedFormat === "wav" ? "audio/wav" : audioFile.mimetype });
      
      console.log("[Transcribe] Sending to Whisper:", { filename, size: audioBuffer.length, format: usedFormat });
      
      // Check if direct OpenAI API key is available for Whisper
      if (!whisperClient) {
        debug.sttError = "OPENAI_API_KEY not configured for Whisper transcription";
        return res.json({
          transcript: "",
          normalizedTranscript: "",
          errorCode: "TRANSCRIPTION_FAILED",
          message: "Voice transcription requires OpenAI API key. Please add OPENAI_API_KEY to secrets.",
          ...(isDev ? { debug } : {})
        });
      }
      
      const transcription = await whisperClient.audio.transcriptions.create({
        file: file,
        model: "whisper-1",
        language: "en",
        prompt: "Inventory management for AV installation. Common terms: LV1, LV2, AP1, cat5, cat5e, cat6, RJ45, HDMI, USB-C, PoE, 16/2 wire, cable staples.",
      });

      const transcript = transcription.text;
      
      // Always return 200 with transcript (even if empty) - let client decide
      const normalizedTranscript = normalizeInventoryTranscript(transcript || "");
      debug.sttError = null;
      debug.usedFormat = usedFormat;
      
      const isEmpty = !transcript || transcript.trim().length === 0;
      console.log("[Transcribe] Result:", { isEmpty, transcript, normalizedTranscript });

      res.json({ 
        transcript: transcript || "", 
        normalizedTranscript, 
        errorCode: isEmpty ? "EMPTY_TRANSCRIPT" : undefined,
        ...(isDev ? { debug } : {})
      });
    } catch (error: any) {
      console.error("[Transcribe] Error:", error?.message || error);
      debug.sttError = error?.message || "Unknown error";
      
      const errorMessage = error?.message?.toLowerCase() || "";
      if (errorMessage.includes("format") || errorMessage.includes("codec") || errorMessage.includes("unsupported")) {
        return res.status(400).json({ 
          error: "FORMAT_ERROR",
          message: "Audio format not supported. Please try again.",
          ...(isDev ? { debug } : {})
        });
      }
      
      res.status(500).json({ 
        error: "TRANSCRIPTION_FAILED",
        message: "Couldn't hear that clearly. Try again.",
        ...(isDev ? { debug } : {})
      });
    }
  });

  // Normalize transcript endpoint - used by manual edit feature
  app.post("/api/voice/normalize", requireAuth, async (req, res) => {
    try {
      const { transcript } = req.body;
      if (!transcript || typeof transcript !== "string") {
        return res.status(400).json({ error: "Missing transcript" });
      }
      const normalizedTranscript = normalizeInventoryTranscript(transcript);
      res.json({ transcript, normalizedTranscript });
    } catch (error: any) {
      console.error("[Normalize] Error:", error?.message || error);
      res.status(500).json({ error: "Normalization failed" });
    }
  });

  app.post("/api/voice/parse", requireAuth, async (req, res) => {
    try {
      const { transcript } = voiceParseRequestSchema.parse(req.body);
      const normalizedTranscript = normalizeInventoryTranscript(transcript);
      
      const allLocations = await storage.getAllLocations();
      const locationNames = allLocations
        .filter(l => l.name !== "Projects")
        .map(l => `"${l.name}"`)
        .join(", ");

      const productCatalog = await storage.getVoiceAliases();
      const catalogNames = productCatalog.map(a => a.canonicalName);
      let relevantVoiceCatalog = catalogNames;
      if (catalogNames.length > 50) {
        const msgWords = normalizedTranscript.toLowerCase().split(/\s+/).filter(w => w.length > 2);
        const actionWords = new Set(["add", "remove", "set", "put", "take", "added", "removed", "used", "took", "warehouse", "van", "truck", "packout", "the", "one", "two", "three", "four", "five"]);
        const searchWords = msgWords.filter(w => !actionWords.has(w));
        if (searchWords.length > 0) {
          relevantVoiceCatalog = catalogNames.filter(name => {
            const lowerName = name.toLowerCase();
            return searchWords.some(w => lowerName.includes(w));
          });
          if (relevantVoiceCatalog.length === 0) relevantVoiceCatalog = catalogNames.slice(0, 200);
        } else {
          relevantVoiceCatalog = catalogNames.slice(0, 200);
        }
      }
      const catalogSection = relevantVoiceCatalog.length > 0
        ? `\n\nPRODUCT CATALOG (${relevantVoiceCatalog.length} matching products${catalogNames.length > relevantVoiceCatalog.length ? ` of ${catalogNames.length} total` : ""}):\nWhen the user mentions an item, find the best matching product name below and use it as rawItemText. Fix speech-to-text errors (e.g. "Arachne" = "Araknis", "unified" = "UniFi"). Match on brand + model/type. Do NOT match to a completely different product type (e.g. don't match "switch" to "access point"). If no product matches well, use the spoken name as-is.\n${relevantVoiceCatalog.slice(0, 200).join("\n")}${relevantVoiceCatalog.length > 200 ? `\n... and ${relevantVoiceCatalog.length - 200} more` : ""}\n`
        : "";

      const systemPrompt = `You are an inventory management assistant. Parse the user's voice command into a structured JSON object.

Your job is to infer the user's INTENT from natural speech. Do NOT rely on hard-coded keywords - understand what the user means.

Supported actions:
- "add": User wants to ADD quantity to an existing item (e.g., "added 5 HDMI cables", "put 3 more switches in")
- "remove": User wants to REMOVE/USE quantity from an existing item (e.g., "used 2 LV1s", "took out 5 cables")
- "set": User wants to SET quantity to a specific number (e.g., "there are now 10 staples", "count is 5")
- "status": User wants to CHANGE STATUS of a consumable (e.g., "batteries are running low", "mark tape as empty")
- "item_create": User wants to CREATE/ADD A NEW ITEM TYPE to inventory (e.g., "add a new item called network switch", "create a new product fiber optic cable", "I need to add a new inventory item")
- "item_delete": User wants to DELETE/REMOVE AN ITEM TYPE entirely (e.g., "delete the LV1 item", "remove the network switch from inventory", "get rid of that old cable item")

KEY DISTINCTION:
- "add 5 cables" = action "add" (adding quantity to existing item)
- "add a new item called cables" = action "item_create" (creating new item type)
- "remove 3 switches" = action "remove" (removing quantity)
- "delete the switch item" = action "item_delete" (removing item from system)

Extract these fields:
- action: "add", "remove", "set", "status", "item_create", or "item_delete"
- quantity: the number (integer). Set to null for status changes, item_create (unless initial qty specified), item_delete. IMPORTANT: If the user says "add 2 X", the quantity is 2 - do not confuse "2" with filler words like "to".
- rawItemText: the item name mentioned. IMPORTANT: If the item matches a product from the catalog below, use the EXACT catalog product name. For example if the user says "unified door hub" and the catalog has "Ubiquiti UniFi Access Reader G2", use your judgment to find the best match. Do NOT include words like "to", "the", "boxes of" etc.
- statusChange: only for action="status" - one of: "filled", "good", "mid", "low", "empty", "ordered". Otherwise null.
- location: The location name if mentioned. Available locations are: ${locationNames}. Use the exact location name. If no location is mentioned, use "unknown".
- folder: folder name if mentioned, otherwise null
- category: for item_create - "device", "equipment", "consumable", or "wire" if inferable, otherwise null
- confidence: "high", "medium", or "low"
- needsClarification: true if intent is unclear or critical info is missing
- clarificationReason: explanation if needsClarification is true
${catalogSection}
EXAMPLES:
Input: "Remove 3 LV1"
Output: {"action":"remove","quantity":3,"rawItemText":"LV1","statusChange":null,"location":"unknown","folder":null,"category":null,"confidence":"high","needsClarification":false}

Input: "Add 2 cat6 to the van"
Output: {"action":"add","quantity":2,"rawItemText":"cat6","statusChange":null,"location":"van","folder":null,"category":null,"confidence":"high","needsClarification":false}

Input: "Create a new item called fiber patch cable"
Output: {"action":"item_create","quantity":null,"rawItemText":"fiber patch cable","statusChange":null,"location":"unknown","folder":null,"category":"wire","confidence":"high","needsClarification":false}

Input: "Add a new product network switch to the warehouse"
Output: {"action":"item_create","quantity":null,"rawItemText":"network switch","statusChange":null,"location":"warehouse","folder":null,"category":"equipment","confidence":"high","needsClarification":false}

Input: "Delete the old junction box item"
Output: {"action":"item_delete","quantity":null,"rawItemText":"junction box","statusChange":null,"location":"unknown","folder":null,"category":null,"confidence":"high","needsClarification":false}

Input: "Remove that broken speaker wire from the system"
Output: {"action":"item_delete","quantity":null,"rawItemText":"speaker wire","statusChange":null,"location":"unknown","folder":null,"category":null,"confidence":"high","needsClarification":false}

Input: "Mark HDMI cables as low"
Output: {"action":"status","quantity":null,"rawItemText":"HDMI cables","statusChange":"low","location":"unknown","folder":null,"category":null,"confidence":"high","needsClarification":false}

Input: "I want to add something new"
Output: {"action":"item_create","quantity":null,"rawItemText":null,"statusChange":null,"location":"unknown","folder":null,"category":null,"confidence":"low","needsClarification":true,"clarificationReason":"item_name_missing"}

Return ONLY valid JSON, no extra text.`;

      const response = await openai.chat.completions.create({
        model: "gpt-5.1",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: normalizedTranscript }
        ],
        response_format: { type: "json_object" },
        max_completion_tokens: 256,
      });

      const content = response.choices[0]?.message?.content || "{}";
      console.log("[Voice Parse] LLM raw response:", content);
      
      let parsed: ParsedVoiceCommand;
      
      try {
        const rawParsed = JSON.parse(content);
        console.log("[Voice Parse] Parsed JSON:", rawParsed);
        
        // Normalize the response - handle variations in LLM output
        const normalized = {
          action: rawParsed.action || "remove",
          quantity: typeof rawParsed.quantity === "number" ? rawParsed.quantity : 
                    typeof rawParsed.qty === "number" ? rawParsed.qty : null,
          rawItemText: rawParsed.rawItemText || rawParsed.item || rawParsed.itemText || null,
          statusChange: rawParsed.statusChange || rawParsed.status || null,
          location: rawParsed.location || "unknown",
          folder: rawParsed.folder || null,
          category: rawParsed.category || null,
          confidence: rawParsed.confidence || "medium",
          needsClarification: rawParsed.needsClarification ?? false,
          clarificationReason: rawParsed.clarificationReason || undefined,
        };
        
        parsed = parsedVoiceCommandSchema.parse(normalized);
      } catch (parseError: any) {
        console.error("[Voice Parse] Schema validation failed:", parseError?.message || parseError);
        parsed = {
          action: "remove",
          quantity: null,
          rawItemText: null,
          location: "unknown",
          folder: null,
          category: null,
          confidence: "low",
          needsClarification: true,
          clarificationReason: "Could not parse command",
        };
      }

      let matchCandidates: VoiceParseResponse["matchCandidates"] = [];
      
      // For item_create, we don't need to match existing items
      // For item_delete and other actions, we do need to match
      if (parsed.action === "item_create") {
        // No matching needed - user is creating a new item
        // Just validate we have a name
        if (!parsed.rawItemText) {
          parsed.needsClarification = true;
          parsed.clarificationReason = "item_name_missing";
          parsed.confidence = "low";
        }
      } else if (parsed.rawItemText) {
        // For delete and other actions, match against existing items
        const allItems = await storage.getAllItems();
        const locations = await storage.getAllLocations();
        const locationMap = new Map(locations.map(l => [l.id, l]));
        const allFolders = await storage.getAllFolders();
        const folderMap = new Map(allFolders.map(f => [f.id, f]));
        
        const itemsWithContext = allItems.map(item => {
          const folder = folderMap.get(item.folderId);
          const location = folder ? locationMap.get(folder.locationId) : null;
          return {
            ...item,
            folderName: folder?.name || "Unknown",
            folderSlug: folder?.slug || "",
            locationName: location?.name || "Unknown",
            locationSlug: location?.slug || "",
            locationType: location?.type || "unknown",
          };
        });
        
        let filteredItems = itemsWithContext;
        let locationSpecified = false;
        if (parsed.location && parsed.location !== "unknown") {
          locationSpecified = true;
          const loc = parsed.location.toLowerCase();
          const nameFiltered = itemsWithContext.filter(item =>
            item.locationName.toLowerCase().includes(loc) ||
            item.locationSlug.toLowerCase().includes(loc)
          );
          if (nameFiltered.length > 0) {
            filteredItems = nameFiltered;
          } else {
            const typeFiltered = itemsWithContext.filter(item => item.locationType === loc);
            if (typeFiltered.length > 0) {
              filteredItems = typeFiltered;
            }
          }
        }
        if (parsed.folder) {
          const folderFiltered = filteredItems.filter(item =>
            item.folderName.toLowerCase().includes(parsed.folder!.toLowerCase())
          );
          if (folderFiltered.length > 0) {
            filteredItems = folderFiltered;
          }
        }
        
        let matches = matchItems(parsed.rawItemText, filteredItems);
        
        if (matches.length === 0 && !locationSpecified && filteredItems !== itemsWithContext) {
          matches = matchItems(parsed.rawItemText, itemsWithContext);
        }
        
        matchCandidates = matches.map(m => ({
          id: m.id,
          label: m.label,
          folderId: m.folderId,
          folderName: m.folderName,
          folderSlug: (m as any).folderSlug || "",
          locationName: m.locationName,
          locationSlug: (m as any).locationSlug || "",
          quantity: m.quantity,
          category: m.category,
          consumableStatus: m.consumableStatus || null,
        }));
        
        if (matchCandidates.length === 0) {
          parsed.needsClarification = true;
          parsed.clarificationReason = "item_not_found";
          parsed.confidence = "low";
        } else if (matchCandidates.length > 1) {
          const topScore = matches[0]?.score || 0;
          if (topScore >= 0.9) {
            matchCandidates = [matchCandidates[0]];
          } else {
            parsed.needsClarification = true;
            parsed.clarificationReason = "item_ambiguous";
            if (parsed.confidence === "high") {
              parsed.confidence = "medium";
            }
          }
        }
      }

      const result: VoiceParseResponse = {
        command: parsed,
        matchCandidates,
        transcript,
        normalizedTranscript,
      };

      res.json(result);
    } catch (error) {
      console.error("Voice parse error:", error);
      res.status(500).json({ message: "Failed to parse voice command" });
    }
  });

  app.post("/api/voice/confirm", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      const { command, chosenItemId, transcript } = voiceConfirmRequestSchema.parse(req.body);
      
      const item = await storage.getItem(chosenItemId);
      if (!item) {
        return res.status(404).json({ message: "Item not found" });
      }
      
      const beforeQuantity = item.quantity || 0;
      const beforeStatus = item.consumableStatus || null;
      let afterQuantity = beforeQuantity;
      let afterStatus = beforeStatus;
      
      if (command.action === "status") {
        if (!command.statusChange) {
          return res.status(400).json({ message: "Status change not specified" });
        }
        afterStatus = command.statusChange;
        await storage.updateItem(chosenItemId, { consumableStatus: afterStatus });
      } else {
        if (command.quantity === null || command.quantity === undefined || command.quantity < 0) {
          return res.status(400).json({ message: "Invalid quantity" });
        }
        
        if (command.action === "set") {
          afterQuantity = command.quantity;
        } else if (command.action === "add") {
          afterQuantity = beforeQuantity + command.quantity;
        } else {
          afterQuantity = beforeQuantity - command.quantity;
        }
        
        if (afterQuantity < 0) {
          return res.status(400).json({ 
            message: `Cannot remove ${command.quantity} items. Only ${beforeQuantity} available.` 
          });
        }
        
        await storage.updateItem(chosenItemId, { quantity: afterQuantity });
      }
      
      const locationPath = await getBreadcrumbPath(item.folderId);
      const auditLog = await storage.createAuditLog({
        userId: user.id,
        action: `voice_${command.action}`,
        entityType: "item",
        entityId: item.id,
        entityName: item.name,
        locationPath,
        beforeValues: command.action === "status" ? {
          status: beforeStatus || "none",
        } : { 
          quantity: beforeQuantity,
        },
        afterValues: command.action === "status" ? {
          status: afterStatus,
        } : { 
          quantity: afterQuantity,
        },
      });
      
      const result: VoiceConfirmResponse = {
        success: true,
        item: {
          id: item.id,
          name: item.name,
          beforeQuantity,
          afterQuantity,
          beforeStatus,
          afterStatus,
        },
        auditLogId: auditLog.id,
      };
      
      res.json(result);
    } catch (error) {
      console.error("Voice confirm error:", error);
      res.status(500).json({ message: "Failed to apply voice command" });
    }
  });

  // Voice Create Item endpoint
  app.post("/api/voice/create", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      const { itemName, category, quantity, folderId, transcript } = voiceCreateRequestSchema.parse(req.body);
      
      // Verify folder exists
      const folder = await storage.getFolder(folderId);
      if (!folder) {
        return res.status(404).json({ message: "Folder not found" });
      }
      
      // Get location for the folder
      const location = await storage.getLocation(folder.locationId);
      if (!location) {
        return res.status(404).json({ message: "Location not found" });
      }
      
      // Get max sort order for items in folder
      const existingItems = await storage.getItemsByFolder(folderId);
      const maxSortOrder = existingItems.reduce((max, item) => Math.max(max, item.sortOrder ?? 0), -1);
      
      // Create the new item
      const newItem = await storage.createItem({
        name: itemName,
        category,
        quantity: quantity || 0,
        folderId,
        sortOrder: maxSortOrder + 1,
        consumableStatus: category === "consumable" ? "good" : null,
        condition: null,
        isOrdered: false,
        // The app also passed label/labelColor/notes here; items has no such columns, so they were never saved.
      });
      
      // Create audit log
      const locationPath = `${location.name} > ${folder.name}`;
      const auditLog = await storage.createAuditLog({
        userId: user.id,
        action: "voice_create",
        entityType: "item",
        entityId: newItem.id,
        entityName: newItem.name,
        locationPath,
        beforeValues: null,
        afterValues: {
          name: itemName,
          category,
          quantity: quantity || 0,
          folder: folder.name,
          transcript,
        },
      });
      
      const result: VoiceCreateResponse = {
        success: true,
        item: {
          id: newItem.id,
          name: newItem.name,
          folderId: folder.id,
          folderName: folder.name,
          folderSlug: folder.slug || "",
          locationSlug: location.slug || "",
          quantity: newItem.quantity || 0,
        },
        auditLogId: auditLog.id,
      };
      
      res.json(result);
    } catch (error) {
      console.error("Voice create error:", error);
      res.status(500).json({ message: "Failed to create item via voice command" });
    }
  });

  // Voice Delete Item endpoint
  app.post("/api/voice/delete", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user as User;
      const { itemId, transcript } = voiceDeleteRequestSchema.parse(req.body);
      
      // Get item before deletion
      const item = await storage.getItem(itemId);
      if (!item) {
        return res.status(404).json({ message: "Item not found" });
      }
      
      // Get folder and location for audit trail
      const folder = await storage.getFolder(item.folderId);
      const location = folder ? await storage.getLocation(folder.locationId) : null;
      const locationPath = location && folder ? `${location.name} > ${folder.name}` : "Unknown";
      
      // Store item details for response
      const deletedItemDetails = {
        id: item.id,
        name: item.name,
        quantity: item.quantity || 0,
      };
      
      // Delete the item
      await storage.deleteItem(itemId);
      
      // Create audit log
      const auditLog = await storage.createAuditLog({
        userId: user.id,
        action: "voice_delete",
        entityType: "item",
        entityId: item.id,
        entityName: item.name,
        locationPath,
        beforeValues: {
          name: item.name,
          category: item.category,
          quantity: item.quantity,
          folder: folder?.name || "Unknown",
        },
        afterValues: {
          deleted: true,
          transcript,
        },
      });
      
      const result: VoiceDeleteResponse = {
        success: true,
        deletedItem: deletedItemDetails,
        auditLogId: auditLog.id,
      };
      
      res.json(result);
    } catch (error) {
      console.error("Voice delete error:", error);
      res.status(500).json({ message: "Failed to delete item via voice command" });
    }
  });

  // ==========================================
  // External Projects Integration Webhook
  // ==========================================
  registerProjectDeductionRoutes(app, requireAuth);
  app.post("/api/integrations/projects/webhook", async (req: Request, res: Response) => {
    try {
      const apiKey = req.headers["x-api-key"] as string;
      const expectedKey = process.env.PROJECTS_API_KEY;
      
      if (!expectedKey || apiKey !== expectedKey) {
        return res.status(401).json({ success: false, message: "Unauthorized: Invalid or missing API key" });
      }

      const parsed = projectWebhookSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ 
          success: false, 
          message: "Invalid request body", 
          errors: parsed.error.flatten().fieldErrors 
        });
      }

      const { projectName, itemName, quantity, status, category, itemId: sourceItemId } = parsed.data;

      const statusToProjectStatus: Record<string, "inventory" | "locker" | "van" | "on_site"> = {
        "Locker": "locker",
        "Inventory": "inventory",
        "Van": "van",
        "On-Site": "on_site",
      };
      const projectStatusValue = statusToProjectStatus[status];

      const PROJECTS_LOCATION_NAME = "Projects";
      
      let projectsLocation = await storage.getLocationByName(PROJECTS_LOCATION_NAME);
      if (!projectsLocation) {
        const slug = generateSlug(PROJECTS_LOCATION_NAME);
        projectsLocation = await storage.createLocation({
          name: PROJECTS_LOCATION_NAME,
          type: "warehouse",
          slug,
          sortOrder: 999,
        });
        await storage.createAuditLog({
          action: "create",
          entityType: "location",
          entityId: projectsLocation.id,
          entityName: PROJECTS_LOCATION_NAME,
          locationPath: PROJECTS_LOCATION_NAME,
        });
      }

      const existingBySourceId = sourceItemId ? await storage.findItemBySourceItemId(sourceItemId) : undefined;

      if (status === "Locker") {
        let projectFolder = await storage.getFolderByNameAndLocation(projectName, projectsLocation.id);
        if (!projectFolder) {
          const existingFolders = await storage.getFoldersByLocation(projectsLocation.id);
          const existingSlugs = existingFolders.map(f => f.slug).filter(Boolean) as string[];
          const folderSlug = generateUniqueSlug(projectName, existingSlugs);
          projectFolder = await storage.createFolder({
            locationId: projectsLocation.id,
            name: projectName,
            slug: folderSlug,
            sortOrder: existingFolders.length,
          });
          await storage.createAuditLog({
            action: "create",
            entityType: "folder",
            entityId: projectFolder.id,
            entityName: projectName,
            locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
          });
        }

        if (existingBySourceId) {
          await storage.updateItem(existingBySourceId.id, {
            name: itemName,
            quantity,
            projectStatus: projectStatusValue,
            folderId: projectFolder.id,
          });
          await storage.createAuditLog({
            action: "update",
            entityType: "item",
            entityId: existingBySourceId.id,
            entityName: itemName,
            locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
            beforeValues: { quantity: existingBySourceId.quantity, name: existingBySourceId.name },
            afterValues: { quantity, name: itemName },
          });

          const response: ProjectWebhookResponse = {
            success: true,
            action: "item_updated",
            details: {
              projectName,
              itemName,
              folderId: projectFolder.id,
              itemId: existingBySourceId.id,
            },
          };
          return res.json(response);
        }

        const existingItems = await storage.getItemsByFolder(projectFolder.id);
        const existingItem = existingItems.find(
          i => i.name.toLowerCase() === itemName.toLowerCase()
        );

        if (existingItem) {
          const combinedQuantity = (existingItem.quantity || 0) + (quantity || 0);
          const updateData: Record<string, any> = { quantity: combinedQuantity, projectStatus: projectStatusValue };
          if (sourceItemId && !existingItem.sourceItemId) updateData.sourceItemId = sourceItemId;
          await storage.updateItem(existingItem.id, updateData);
          await storage.createAuditLog({
            action: "update",
            entityType: "item",
            entityId: existingItem.id,
            entityName: itemName,
            locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
            beforeValues: { quantity: existingItem.quantity },
            afterValues: { quantity: combinedQuantity, note: "Combined with same-name item" },
          });

          const response: ProjectWebhookResponse = {
            success: true,
            action: "item_updated",
            details: {
              projectName,
              itemName,
              folderId: projectFolder.id,
              itemId: existingItem.id,
            },
          };
          return res.json(response);
        }

        const newItem = await storage.createItem({
          folderId: projectFolder.id,
          name: itemName,
          category: category || "equipment",
          quantity,
          projectStatus: projectStatusValue,
          sortOrder: existingItems.length,
          ...(sourceItemId ? { sourceItemId } : {}),
        });
        await storage.createAuditLog({
          action: "create",
          entityType: "item",
          entityId: newItem.id,
          entityName: itemName,
          locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
          afterValues: { name: itemName, quantity, category, projectStatus: projectStatusValue },
        });

        const response: ProjectWebhookResponse = {
          success: true,
          action: "item_created",
          details: {
            projectName,
            itemName,
            folderId: projectFolder.id,
            itemId: newItem.id,
          },
        };
        return res.json(response);

      } else if (status === "Inventory") {
        let projectFolder = await storage.getFolderByNameAndLocation(projectName, projectsLocation.id);
        if (!projectFolder) {
          const existingFolders = await storage.getFoldersByLocation(projectsLocation.id);
          const existingSlugs = existingFolders.map(f => f.slug).filter(Boolean) as string[];
          const folderSlug = generateUniqueSlug(projectName, existingSlugs);
          projectFolder = await storage.createFolder({
            locationId: projectsLocation.id,
            name: projectName,
            slug: folderSlug,
            sortOrder: existingFolders.length,
          });
          await storage.createAuditLog({
            action: "create",
            entityType: "folder",
            entityId: projectFolder.id,
            entityName: projectName,
            locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
          });
        }

        if (existingBySourceId) {
          const oldFolderId = existingBySourceId.folderId;
          await storage.updateItem(existingBySourceId.id, {
            name: itemName,
            folderId: projectFolder.id,
            groupId: null,
            groupName: null,
            projectStatus: projectStatusValue,
            ...(quantity > 0 ? { quantity } : {}),
          });
          await storage.createAuditLog({
            action: "update",
            entityType: "item",
            entityId: existingBySourceId.id,
            entityName: itemName,
            locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
            beforeValues: { folderId: oldFolderId, name: existingBySourceId.name },
            afterValues: { folderId: projectFolder.id, name: itemName, projectStatus: projectStatusValue },
          });

          const response: ProjectWebhookResponse = {
            success: true,
            action: "item_updated",
            details: {
              projectName,
              itemName,
              folderId: projectFolder.id,
              itemId: existingBySourceId.id,
            },
          };
          return res.json(response);
        }

        const matchingItems = await storage.findItemByName(itemName);
        const nonProjectItem = matchingItems.find(
          i => i.folder.locationId !== projectsLocation!.id
        );

        if (nonProjectItem) {
          const oldFolderName = nonProjectItem.folder.name;
          const oldLocation = await storage.getLocation(nonProjectItem.folder.locationId);
          const fromPath = `${oldLocation?.name || "Unknown"} > ${oldFolderName}`;

          await storage.updateItem(nonProjectItem.id, {
            folderId: projectFolder.id,
            groupId: null,
            groupName: null,
            projectStatus: projectStatusValue,
            ...(sourceItemId ? { sourceItemId } : {}),
          });
          if (quantity > 0) {
            await storage.updateItem(nonProjectItem.id, { quantity });
          }
          await storage.createAuditLog({
            action: "move",
            entityType: "item",
            entityId: nonProjectItem.id,
            entityName: itemName,
            locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
            beforeValues: { folderId: nonProjectItem.folderId, location: fromPath },
            afterValues: { folderId: projectFolder.id, location: `${PROJECTS_LOCATION_NAME} > ${projectName}` },
          });

          const response: ProjectWebhookResponse = {
            success: true,
            action: "item_moved",
            details: {
              projectName,
              itemName,
              folderId: projectFolder.id,
              itemId: nonProjectItem.id,
              movedFrom: fromPath,
            },
          };
          return res.json(response);
        }

        const folderItems = await storage.getItemsByFolder(projectFolder.id);
        const sameNameItem = folderItems.find(
          i => i.name.toLowerCase() === itemName.toLowerCase()
        );

        if (sameNameItem) {
          const combinedQuantity = (sameNameItem.quantity || 0) + (quantity || 0);
          const updateData: Record<string, any> = { quantity: combinedQuantity, projectStatus: projectStatusValue };
          if (sourceItemId && !sameNameItem.sourceItemId) updateData.sourceItemId = sourceItemId;
          await storage.updateItem(sameNameItem.id, updateData);
          await storage.createAuditLog({
            action: "update",
            entityType: "item",
            entityId: sameNameItem.id,
            entityName: itemName,
            locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
            beforeValues: { quantity: sameNameItem.quantity },
            afterValues: { quantity: combinedQuantity, note: "Combined with same-name item" },
          });

          const response: ProjectWebhookResponse = {
            success: true,
            action: "item_updated",
            details: {
              projectName,
              itemName,
              folderId: projectFolder.id,
              itemId: sameNameItem.id,
            },
          };
          return res.json(response);
        }

        const newItem = await storage.createItem({
          folderId: projectFolder.id,
          name: itemName,
          category: category || "equipment",
          quantity,
          projectStatus: projectStatusValue,
          sortOrder: folderItems.length,
          ...(sourceItemId ? { sourceItemId } : {}),
        });
        await storage.createAuditLog({
          action: "create",
          entityType: "item",
          entityId: newItem.id,
          entityName: itemName,
          locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
          afterValues: { name: itemName, quantity, category, projectStatus: projectStatusValue, note: "Item not found in existing inventory, created new" },
        });

        const response: ProjectWebhookResponse = {
          success: true,
          action: "item_created",
          details: {
            projectName,
            itemName,
            folderId: projectFolder.id,
            itemId: newItem.id,
          },
        };
        return res.json(response);

      } else if (status === "Van" || status === "On-Site") {
        const projectFolder = await storage.getFolderByNameAndLocation(projectName, projectsLocation.id);
        if (!projectFolder) {
          const response: ProjectWebhookResponse = {
            success: true,
            action: "no_action",
            details: {
              projectName,
              itemName,
              folderDeleted: false,
            },
          };
          return res.json(response);
        }

        const itemToRemove = existingBySourceId
          ? existingBySourceId
          : (await storage.getItemsByFolder(projectFolder.id)).find(
              i => i.name.toLowerCase() === itemName.toLowerCase()
            );

        if (itemToRemove) {
          await storage.deleteItem(itemToRemove.id);
          await storage.createAuditLog({
            action: "delete",
            entityType: "item",
            entityId: itemToRemove.id,
            entityName: itemName,
            locationPath: `${PROJECTS_LOCATION_NAME} > ${projectName}`,
            beforeValues: { name: itemName, quantity: itemToRemove.quantity, status },
          });
        }

        const remainingCount = await storage.getItemCountByFolder(projectFolder.id);
        let folderDeleted = false;
        if (remainingCount === 0) {
          await storage.deleteFolder(projectFolder.id);
          await storage.createAuditLog({
            action: "delete",
            entityType: "folder",
            entityId: projectFolder.id,
            entityName: projectName,
            locationPath: PROJECTS_LOCATION_NAME,
          });
          folderDeleted = true;
        }

        const response: ProjectWebhookResponse = {
          success: true,
          action: itemToRemove ? "item_removed" : "no_action",
          details: {
            projectName,
            itemName,
            folderId: folderDeleted ? undefined : projectFolder.id,
            itemId: itemToRemove?.id,
            folderDeleted,
          },
        };
        return res.json(response);
      }

      return res.status(400).json({ success: false, message: `Unknown status: ${status}` });
    } catch (error) {
      console.error("Projects webhook error:", error);
      res.status(500).json({ success: false, message: "Internal server error processing webhook" });
    }
  });

  // ==========================================
  // SMS Voice Bridge (ClickSend)
  // ==========================================

  // Approved numbers CRUD
  app.get("/api/sms/approved-numbers", requireAuth, requireAdmin, async (_req, res) => {
    try {
      const numbers = await storage.getSmsApprovedNumbers();
      res.json(numbers);
    } catch (error) {
      console.error("Get SMS approved numbers error:", error);
      res.status(500).json({ message: "Failed to get approved numbers" });
    }
  });

  app.post("/api/sms/approved-numbers", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { phone, label } = req.body;
      if (!phone || typeof phone !== "string") {
        return res.status(400).json({ message: "Phone number is required" });
      }
      const normalized = phone.replace(/\s+/g, "").replace(/^00/, "+");
      if (!/^\+?[1-9]\d{6,14}$/.test(normalized)) {
        return res.status(400).json({ message: "Invalid phone number format. Use E.164 format (e.g., +12675551234)" });
      }
      const existing = await storage.getSmsApprovedNumber(normalized);
      if (existing) {
        return res.status(409).json({ message: "Phone number is already approved" });
      }
      const number = await storage.createSmsApprovedNumber({ phone: normalized, label: label || null });
      res.status(201).json(number);
    } catch (error) {
      console.error("Create SMS approved number error:", error);
      res.status(500).json({ message: "Failed to add approved number" });
    }
  });

  app.delete("/api/sms/approved-numbers/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      await storage.deleteSmsApprovedNumber(req.params.id);
      res.json({ success: true });
    } catch (error) {
      console.error("Delete SMS approved number error:", error);
      res.status(500).json({ message: "Failed to remove approved number" });
    }
  });

  // SMS Logs
  app.get("/api/sms/logs", requireAuth, requireAdmin, async (req, res) => {
    try {
      const status = req.query.status as string | undefined;
      const limit = req.query.limit ? parseInt(req.query.limit as string) : undefined;
      const logs = await storage.getSmsLogs({ status, limit });
      res.json(logs);
    } catch (error) {
      console.error("Get SMS logs error:", error);
      res.status(500).json({ message: "Failed to get SMS logs" });
    }
  });

  // Voice Aliases CRUD
  app.get("/api/voice-aliases", requireAuth, requireAdmin, async (_req, res) => {
    try {
      const aliases = await storage.getVoiceAliases();
      res.json(aliases);
    } catch (error) {
      console.error("Get voice aliases error:", error);
      res.status(500).json({ message: "Failed to get voice aliases" });
    }
  });

  app.post("/api/voice-aliases", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { spokenName, canonicalName } = req.body;
      if (!spokenName || !canonicalName) {
        return res.status(400).json({ message: "Both spoken name and item name are required" });
      }
      const alias = await storage.createVoiceAlias({
        spokenName: spokenName.trim(),
        canonicalName: canonicalName.trim(),
      });
      res.json(alias);
    } catch (error) {
      console.error("Create voice alias error:", error);
      res.status(500).json({ message: "Failed to create voice alias" });
    }
  });

  app.delete("/api/voice-aliases/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      await storage.deleteVoiceAlias(req.params.id);
      res.json({ success: true });
    } catch (error) {
      console.error("Delete voice alias error:", error);
      res.status(500).json({ message: "Failed to delete voice alias" });
    }
  });

  app.post("/api/voice-aliases/upload-csv", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { csvContent, replaceExisting } = req.body;
      if (!csvContent || typeof csvContent !== "string") {
        return res.status(400).json({ message: "CSV content is required" });
      }

      const cleanedContent = csvContent.replace(/^\uFEFF/, "");
      const rows = parseCSV(cleanedContent);
      if (rows.length === 0) {
        return res.status(400).json({ message: "CSV file is empty" });
      }

      const aliases: { spokenName: string; canonicalName: string }[] = [];
      const firstRow = rows[0];

      const headerLower = firstRow.map(h => h.trim().toLowerCase());
      const brandIdx = headerLower.indexOf("brand");
      const modelIdx = headerLower.indexOf("model");
      const isDToolsFormat = brandIdx >= 0 && modelIdx >= 0;

      if (isDToolsFormat) {
        const seen = new Set<string>();
        for (let i = 1; i < rows.length; i++) {
          const row = rows[i];
          const brand = (row[brandIdx] || "").trim();
          const model = (row[modelIdx] || "").trim();
          if (!brand || !model) continue;

          const canonicalName = `${brand} ${model}`;
          if (seen.has(canonicalName.toLowerCase())) continue;
          seen.add(canonicalName.toLowerCase());

          aliases.push({ spokenName: model, canonicalName });
        }
      } else {
        const isHeader = firstRow.length >= 2 && (
          firstRow[0].toLowerCase().includes("spoken") ||
          firstRow[0].toLowerCase().includes("alias") ||
          firstRow[0].toLowerCase().includes("name") ||
          firstRow[1].toLowerCase().includes("item") ||
          firstRow[1].toLowerCase().includes("canonical")
        );
        const startIdx = isHeader ? 1 : 0;

        for (let i = startIdx; i < rows.length; i++) {
          const row = rows[i];
          if (row.length >= 2) {
            const spokenName = row[0].trim();
            const canonicalName = row[1].trim();
            if (spokenName && canonicalName) {
              aliases.push({ spokenName, canonicalName });
            }
          }
        }
      }

      if (aliases.length === 0) {
        return res.status(400).json({ message: "No valid rows found. Expected D-Tools format (Brand, Model columns) or two columns (spoken name, item name)" });
      }

      if (replaceExisting) {
        await storage.deleteAllVoiceAliases();
      }

      const created = await storage.bulkCreateVoiceAliases(aliases);
      res.json({
        success: true,
        count: created.length,
        format: isDToolsFormat ? "d-tools" : "simple",
        aliases: created,
      });
    } catch (error) {
      console.error("Upload voice aliases CSV error:", error);
      res.status(500).json({ message: "Failed to upload CSV" });
    }
  });

  // Internal helper: process SMS text through voice pipeline
  async function processSmsCommand(messageText: string, senderPhone: string): Promise<{
    success: boolean;
    parsedIntent?: any;
    result?: any;
    auditLogId?: string;
    error?: string;
  }> {
    const normalizedTranscript = normalizeInventoryTranscript(messageText.trim());

    const allLocations = await storage.getAllLocations();
    const locationNames = allLocations
      .filter(l => l.name !== "Projects")
      .map(l => `"${l.name}"`)
      .join(", ");

    const productCatalog = await storage.getVoiceAliases();
    const catalogNames = productCatalog.map(a => a.canonicalName);
    let relevantCatalog = catalogNames;
    if (catalogNames.length > 50) {
      const msgWords = normalizedTranscript.toLowerCase().split(/\s+/).filter(w => w.length > 2);
      const actionWords = new Set(["add", "remove", "set", "put", "take", "added", "removed", "used", "took", "warehouse", "van", "truck", "packout", "the", "one", "two", "three", "four", "five"]);
      const searchWords = msgWords.filter(w => !actionWords.has(w));
      if (searchWords.length > 0) {
        relevantCatalog = catalogNames.filter(name => {
          const lowerName = name.toLowerCase();
          return searchWords.some(w => lowerName.includes(w));
        });
        if (relevantCatalog.length === 0) relevantCatalog = catalogNames.slice(0, 200);
      } else {
        relevantCatalog = catalogNames.slice(0, 200);
      }
      console.log(`[SMS] Catalog pre-filter: ${catalogNames.length} → ${relevantCatalog.length} products (keywords: ${searchWords.join(", ")})`);
    }
    const catalogSection = relevantCatalog.length > 0
      ? `\n\nPRODUCT CATALOG (${relevantCatalog.length} matching products${catalogNames.length > relevantCatalog.length ? ` of ${catalogNames.length} total` : ""}):\nWhen the user mentions an item, find the best matching product name below and use it as rawItemText. Fix speech-to-text errors (e.g. "Arachne" = "Araknis", "unified" = "UniFi"). Match on brand + model/type. Do NOT match to a completely different product type (e.g. don't match "switch" to "access point"). If no product matches well, use the spoken name as-is.\n${relevantCatalog.slice(0, 200).join("\n")}${relevantCatalog.length > 200 ? `\n... and ${relevantCatalog.length - 200} more` : ""}\n`
      : "";

    const systemPrompt = `You are an inventory management assistant. Parse the user's SMS command into a structured JSON object.

Your job is to infer the user's INTENT from natural speech. Do NOT rely on hard-coded keywords - understand what the user means.

Supported actions:
- "add": User wants to ADD quantity to an existing item (e.g., "added 5 HDMI cables", "put 3 more switches in")
- "remove": User wants to REMOVE/USE quantity from an existing item (e.g., "used 2 LV1s", "took out 5 cables")
- "set": User wants to SET quantity to a specific number (e.g., "there are now 10 staples", "count is 5")
- "status": User wants to CHANGE STATUS of a consumable (e.g., "batteries are running low", "mark tape as empty")
- "item_create": User wants to CREATE/ADD A NEW ITEM TYPE to inventory (e.g., "add a new item called network switch")
- "item_delete": User wants to DELETE/REMOVE AN ITEM TYPE entirely (e.g., "delete the LV1 item")

Extract these fields:
- action: "add", "remove", "set", "status", "item_create", or "item_delete"
- quantity: the number (integer). Set to null for status changes, item_create, item_delete. IMPORTANT: If the user says "add 2 X", the quantity is 2 - do not confuse "2" with filler words like "to".
- rawItemText: the item name mentioned. IMPORTANT: If the item matches a product from the catalog below, use the EXACT catalog product name. Do NOT include words like "to", "the", "boxes of" etc.
- statusChange: only for action="status" - one of: "filled", "good", "mid", "low", "empty", "ordered". Otherwise null.
- location: The location name if mentioned. Available locations are: ${locationNames}. Use the exact location name. If no location is mentioned, use "unknown".
- folder: folder name if mentioned, otherwise null
- category: for item_create - "device", "equipment", "consumable", or "wire" if inferable, otherwise null
- confidence: "high", "medium", or "low"
- needsClarification: true if intent is unclear or critical info is missing
- clarificationReason: explanation if needsClarification is true
${catalogSection}
Return ONLY valid JSON, no extra text.`;

    try {
      const response = await openai.chat.completions.create({
        model: "gpt-5.1",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: normalizedTranscript }
        ],
        response_format: { type: "json_object" },
        max_completion_tokens: 256,
      });

      const content = response.choices[0]?.message?.content || "{}";
      console.log("[SMS Parse] LLM raw response:", content);

      let parsed: ParsedVoiceCommand;
      try {
        const rawParsed = JSON.parse(content);
        const normalized = {
          action: rawParsed.action || "remove",
          quantity: typeof rawParsed.quantity === "number" ? rawParsed.quantity :
                    typeof rawParsed.qty === "number" ? rawParsed.qty : null,
          rawItemText: rawParsed.rawItemText || rawParsed.item || rawParsed.itemText || null,
          statusChange: rawParsed.statusChange || rawParsed.status || null,
          location: rawParsed.location || "unknown",
          folder: rawParsed.folder || null,
          category: rawParsed.category || null,
          confidence: rawParsed.confidence || "medium",
          needsClarification: rawParsed.needsClarification ?? false,
          clarificationReason: rawParsed.clarificationReason || undefined,
        };
        parsed = parsedVoiceCommandSchema.parse(normalized);
      } catch {
        return { success: false, error: "Could not parse command from message text" };
      }

      if (parsed.needsClarification || parsed.confidence === "low") {
        return {
          success: false,
          parsedIntent: parsed,
          error: parsed.clarificationReason || "Command was unclear",
        };
      }

      // item_create is not supported via SMS (needs folder selection UI)
      if (parsed.action === "item_create") {
        return {
          success: false,
          parsedIntent: parsed,
          error: "Item creation is not supported via SMS. Please use the app directly.",
        };
      }

      // item_delete requires explicit confirmation - not safe via SMS
      if (parsed.action === "item_delete") {
        return {
          success: false,
          parsedIntent: parsed,
          error: "Item deletion is not supported via SMS for safety. Please use the app directly.",
        };
      }

      if (!parsed.rawItemText) {
        return { success: false, parsedIntent: parsed, error: "No item name found in message" };
      }

      // Match items
      const allItems = await storage.getAllItems();
      const allLocations = await storage.getAllLocations();
      const locationMap = new Map(allLocations.map(l => [l.id, l]));
      const allFolders = await storage.getAllFolders();
      const folderMap = new Map(allFolders.map(f => [f.id, f]));

      const itemsWithContext = allItems.map(item => {
        const folder = folderMap.get(item.folderId);
        const location = folder ? locationMap.get(folder.locationId) : null;
        return {
          ...item,
          folderName: folder?.name || "Unknown",
          folderSlug: folder?.slug || "",
          locationName: location?.name || "Unknown",
          locationSlug: location?.slug || "",
          locationType: location?.type || "unknown",
        };
      });

      let filteredItems = itemsWithContext;
      let locationSpecified = false;
      if (parsed.location && parsed.location !== "unknown") {
        locationSpecified = true;
        const loc = parsed.location.toLowerCase();
        const nameFiltered = itemsWithContext.filter(item =>
          item.locationName.toLowerCase().includes(loc) ||
          item.locationSlug.toLowerCase().includes(loc)
        );
        if (nameFiltered.length > 0) {
          filteredItems = nameFiltered;
        } else {
          const typeFiltered = itemsWithContext.filter(item => item.locationType === loc);
          if (typeFiltered.length > 0) {
            filteredItems = typeFiltered;
          }
        }
      }
      if (parsed.folder) {
        const folderFiltered = filteredItems.filter(item =>
          item.folderName.toLowerCase().includes(parsed.folder!.toLowerCase())
        );
        if (folderFiltered.length > 0) {
          filteredItems = folderFiltered;
        }
      }

      let matches = matchItems(parsed.rawItemText, filteredItems);

      if (matches.length === 0 && !locationSpecified && filteredItems !== itemsWithContext) {
        matches = matchItems(parsed.rawItemText, itemsWithContext);
      }

      if (matches.length === 0 && locationSpecified && (parsed.action === "add" || parsed.action === "set")) {
        const loc = parsed.location.toLowerCase();
        const targetLocation = allLocations.find(l =>
          l.name.toLowerCase().includes(loc) || (l.slug || "").toLowerCase().includes(loc)
        ) || allLocations.find(l => l.type === loc);

        if (!targetLocation) {
          return { success: false, parsedIntent: parsed, error: `Location "${parsed.location}" not found.` };
        }

        const locationFolders = allFolders.filter(f => f.locationId === targetLocation.id && !f.parentFolderId);
        let targetFolder = parsed.folder
          ? locationFolders.find(f => f.name.toLowerCase().includes(parsed.folder!.toLowerCase()))
          : null;

        if (!targetFolder) {
          if (locationFolders.length > 0) {
            targetFolder = locationFolders[0];
          } else {
            targetFolder = await storage.createFolder({
              name: "General",
              locationId: targetLocation.id,
              parentFolderId: null,
              icon: null,
              iconColor: null,
            });
          }
        }

        const itemName = parsed.rawItemText;
        const category = parsed.category || "equipment";
        const qty = parsed.quantity ?? 0;

        const newItem = await storage.createItem({
          folderId: targetFolder.id,
          name: itemName,
          category,
          quantity: qty,
        });

        const locationPath = `${targetLocation.name} > ${targetFolder.name}`;
        const auditLog = await storage.createAuditLog({
          userId: null,
          action: "sms_item_create",
          entityType: "item",
          entityId: newItem.id,
          entityName: newItem.name,
          locationPath,
          beforeValues: {},
          afterValues: { quantity: qty, category, createdVia: "sms_auto" },
        });

        console.log(`[SMS] Auto-created item "${itemName}" in ${locationPath} with qty ${qty}`);

        return {
          success: true,
          parsedIntent: parsed,
          result: {
            itemId: newItem.id,
            itemName: newItem.name,
            action: "item_create",
            beforeQuantity: 0,
            afterQuantity: qty,
            beforeStatus: null,
            afterStatus: null,
            locationPath,
          },
          auditLogId: auditLog.id,
        };
      }

      if (matches.length === 0) {
        const locationHint = locationSpecified ? ` in "${parsed.location}"` : "";
        return { success: false, parsedIntent: parsed, error: `No item found matching "${parsed.rawItemText}"${locationHint}` };
      }

      const topMatch = matches[0];
      const topScore = topMatch?.score || 0;

      if (topScore < 0.6) {
        if (locationSpecified && (parsed.action === "add" || parsed.action === "set")) {
          const loc = parsed.location.toLowerCase();
          const targetLocation = allLocations.find(l =>
            l.name.toLowerCase().includes(loc) || (l.slug || "").toLowerCase().includes(loc)
          ) || allLocations.find(l => l.type === loc);

          if (targetLocation) {
            const locationFolders = allFolders.filter(f => f.locationId === targetLocation.id && !f.parentFolderId);
            let targetFolder = parsed.folder
              ? locationFolders.find(f => f.name.toLowerCase().includes(parsed.folder!.toLowerCase()))
              : null;

            if (!targetFolder) {
              if (locationFolders.length > 0) {
                targetFolder = locationFolders[0];
              } else {
                targetFolder = await storage.createFolder({
                  name: "General",
                  locationId: targetLocation.id,
                  parentFolderId: null,
                  icon: null,
                  iconColor: null,
                });
              }
            }

            const itemName = parsed.rawItemText;
            const category = parsed.category || "equipment";
            const qty = parsed.quantity ?? 0;

            const newItem = await storage.createItem({
              folderId: targetFolder.id,
              name: itemName,
              category,
              quantity: qty,
            });

            const locationPath = `${targetLocation.name} > ${targetFolder.name}`;
            const auditLog = await storage.createAuditLog({
              userId: null,
              action: "sms_item_create",
              entityType: "item",
              entityId: newItem.id,
              entityName: newItem.name,
              locationPath,
              beforeValues: {},
              afterValues: { quantity: qty, category },
            });

            console.log(`[SMS] Low match score (${Math.round(topScore * 100)}%) - created new item "${itemName}" instead of matching "${topMatch.label}"`);

            return {
              success: true,
              parsedIntent: parsed,
              result: {
                itemId: newItem.id,
                itemName: newItem.name,
                action: "item_create",
                beforeQuantity: 0,
                afterQuantity: qty,
                beforeStatus: null,
                afterStatus: null,
                locationPath,
              },
              auditLogId: auditLog.id,
            };
          }
        }
        return {
          success: false,
          parsedIntent: parsed,
          error: `No close match found for "${parsed.rawItemText}". The closest match was "${topMatch.label}" (${Math.round(topScore * 100)}% match) which doesn't seem right.`,
        };
      }

      if (matches.length > 1 && topScore < 0.9) {
        return {
          success: false,
          parsedIntent: parsed,
          error: `Multiple items matched "${parsed.rawItemText}". Please be more specific.`,
        };
      }

      // Apply the command
      const item = await storage.getItem(topMatch.id);
      if (!item) {
        return { success: false, parsedIntent: parsed, error: "Matched item no longer exists" };
      }

      const beforeQuantity = item.quantity || 0;
      const beforeStatus = item.consumableStatus || null;
      let afterQuantity = beforeQuantity;
      let afterStatus = beforeStatus;

      if (parsed.action === "status") {
        if (!parsed.statusChange) {
          return { success: false, parsedIntent: parsed, error: "Status change not specified" };
        }
        afterStatus = parsed.statusChange;
        await storage.updateItem(item.id, { consumableStatus: afterStatus });
      } else {
        if (parsed.quantity === null || parsed.quantity === undefined || parsed.quantity < 0) {
          return { success: false, parsedIntent: parsed, error: "Invalid quantity" };
        }
        if (parsed.action === "set") {
          afterQuantity = parsed.quantity;
        } else if (parsed.action === "add") {
          afterQuantity = beforeQuantity + parsed.quantity;
        } else {
          afterQuantity = beforeQuantity - parsed.quantity;
        }
        if (afterQuantity < 0) {
          return {
            success: false,
            parsedIntent: parsed,
            error: `Cannot remove ${parsed.quantity} items. Only ${beforeQuantity} available.`,
          };
        }
        await storage.updateItem(item.id, { quantity: afterQuantity });
      }

      const locationPath = await getBreadcrumbPath(item.folderId);
      const auditLog = await storage.createAuditLog({
        userId: null,
        action: `sms_${parsed.action}`,
        entityType: "item",
        entityId: item.id,
        entityName: item.name,
        locationPath,
        beforeValues: parsed.action === "status" ? { status: beforeStatus || "none" } : { quantity: beforeQuantity },
        afterValues: parsed.action === "status" ? { status: afterStatus } : { quantity: afterQuantity },
      });

      return {
        success: true,
        parsedIntent: parsed,
        result: {
          itemId: item.id,
          itemName: item.name,
          action: parsed.action,
          beforeQuantity,
          afterQuantity,
          beforeStatus,
          afterStatus,
          locationPath,
        },
        auditLogId: auditLog.id,
      };
    } catch (error: any) {
      console.error("[SMS] Processing error:", error);
      return { success: false, error: error?.message || "Internal processing error" };
    }
  }

  // Send SMS reply via ClickSend
  async function sendSmsReply(toPhone: string, message: string): Promise<boolean> {
    try {
      // ProTech OS: no texts go out until Ben switches outbound messages on (plan §1).
      if (process.env.OUTBOUND_ENABLED !== "true") {
        console.log("[SMS Reply] Outbound messages are off in ProTech OS; reply not sent");
        return false;
      }
      const settings = await storage.getSettings();
      if (!settings?.clicksendUsername || !settings?.clicksendApiKey) {
        console.log("[SMS Reply] No ClickSend credentials configured, skipping reply");
        return false;
      }

      const auth = Buffer.from(`${settings.clicksendUsername}:${settings.clicksendApiKey}`).toString("base64");
      const fromNumber = settings.clicksendNumber ? `+1${settings.clicksendNumber.replace(/\D/g, "")}` : undefined;

      const response = await fetch("https://rest.clicksend.com/v3/sms/send", {
        method: "POST",
        headers: {
          "Authorization": `Basic ${auth}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: [{
            to: toPhone,
            body: message,
            from: fromNumber,
            source: "inventory-app",
          }],
        }),
      });

      const result = await response.json();
      const msgData = result?.data?.messages?.[0];
      console.log("[SMS Reply] Sent to", toPhone, "- API Status:", result?.response_code || "unknown",
        "- Message Status:", msgData?.status || "unknown",
        "- From:", msgData?.from || fromNumber || "default",
        "- Body preview:", message.substring(0, 60));
      return result?.response_code === "SUCCESS";
    } catch (error: any) {
      console.error("[SMS Reply] Failed to send:", error?.message || error);
      return false;
    }
  }

  function buildReplyMessage(outcome: { success: boolean; parsedIntent?: any; result?: any; error?: string }): string {
    if (!outcome.success) {
      const reason = outcome.error || "Unknown error";
      return `Could not process: ${reason}`;
    }

    const r = outcome.result;
    if (!r) return "Command processed.";

    if (r.action === "item_create") {
      return `Created "${r.itemName}" in ${r.locationPath} with qty ${r.afterQuantity}`;
    }

    if (r.action === "status") {
      return `${r.itemName}: status → ${r.afterStatus} (${r.locationPath})`;
    }

    const actionWord = r.action === "add" ? "Added" : r.action === "remove" ? "Removed" : "Set";
    const diff = Math.abs(r.afterQuantity - r.beforeQuantity);
    if (r.action === "set") {
      return `${r.itemName}: qty set to ${r.afterQuantity} (${r.locationPath})`;
    }
    return `${actionWord} ${diff} ${r.itemName}: ${r.beforeQuantity} → ${r.afterQuantity} (${r.locationPath})`;
  }

  // In-memory set for rapid deduplication of concurrent webhook calls
  const processingMessageIds = new Set<string>();

  // ClickSend Inbound SMS Webhook
  app.post("/api/sms/inbound", async (req: Request, res: Response) => {
    try {
      const settings = await storage.getSettings();
      if (!settings?.smsEnabled) {
        return res.status(200).json({ success: false, message: "SMS bridge is disabled" });
      }

      // ClickSend inbound format
      const senderPhone = req.body.from || req.body.sender || "";
      const messageBody = req.body.body || req.body.message || "";
      const messageId = req.body.message_id || req.body.messageId || req.body.id || null;

      console.log("[SMS Inbound] Received:", { senderPhone, messageId, bodyLength: messageBody?.length });

      // Idempotency check (in-memory for concurrent duplicates + DB for restarts)
      if (messageId) {
        const msgIdStr = String(messageId);
        if (processingMessageIds.has(msgIdStr)) {
          console.log("[SMS Inbound] Concurrent duplicate, skipping:", messageId);
          return res.status(200).json({ success: true, message: "Already processing" });
        }
        processingMessageIds.add(msgIdStr);
        setTimeout(() => processingMessageIds.delete(msgIdStr), 60000);

        const existing = await storage.getSmsLogByMessageId(msgIdStr);
        if (existing) {
          processingMessageIds.delete(msgIdStr);
          console.log("[SMS Inbound] Duplicate message, skipping:", messageId);
          return res.status(200).json({ success: true, message: "Already processed" });
        }
      }

      // Approved sender check
      const normalizedPhone = senderPhone.replace(/\s+/g, "").replace(/^00/, "+");
      const approved = await storage.getSmsApprovedNumber(normalizedPhone);

      if (!approved) {
        await storage.createSmsLog({
          messageId: messageId ? String(messageId) : null,
          senderPhone: normalizedPhone,
          messageBody: null,
          status: "rejected",
          rejectionReason: "not_in_approved_list",
          parsedIntent: null,
          result: null,
          auditLogId: null,
        });
        console.log("[SMS Inbound] Rejected - sender not approved:", normalizedPhone);
        return res.status(200).json({ success: true });
      }

      if (!messageBody || messageBody.trim().length === 0) {
        await storage.createSmsLog({
          messageId: messageId ? String(messageId) : null,
          senderPhone: normalizedPhone,
          messageBody: "",
          status: "rejected",
          rejectionReason: "empty_message",
          parsedIntent: null,
          result: null,
          auditLogId: null,
        });
        return res.status(200).json({ success: true });
      }

      // Process through voice pipeline
      const outcome = await processSmsCommand(messageBody.trim(), normalizedPhone);

      await storage.createSmsLog({
        messageId: messageId ? String(messageId) : null,
        senderPhone: normalizedPhone,
        messageBody: messageBody.trim(),
        status: outcome.success ? "accepted" : "failed",
        rejectionReason: outcome.error || null,
        parsedIntent: outcome.parsedIntent || null,
        result: outcome.result || null,
        auditLogId: outcome.auditLogId || null,
      });

      console.log("[SMS Inbound] Processed:", { success: outcome.success, error: outcome.error });

      // Send confirmation reply
      const replyText = buildReplyMessage(outcome);
      sendSmsReply(normalizedPhone, replyText).catch(err =>
        console.error("[SMS Reply] Background send failed:", err)
      );

      return res.status(200).json({ success: true });
    } catch (error) {
      console.error("[SMS Inbound] Error:", error);
      return res.status(200).json({ success: true });
    }
  });

  // Test SMS processing (admin only)
  app.post("/api/sms/test", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { message, senderPhone } = req.body;
      if (!message || typeof message !== "string") {
        return res.status(400).json({ message: "Message text is required" });
      }

      const testPhone = senderPhone || "+10000000000";
      const outcome = await processSmsCommand(message.trim(), testPhone);

      await storage.createSmsLog({
        messageId: `test-${Date.now()}`,
        senderPhone: testPhone,
        messageBody: message.trim(),
        status: outcome.success ? "accepted" : "failed",
        rejectionReason: outcome.error || null,
        parsedIntent: outcome.parsedIntent || null,
        result: outcome.result || null,
        auditLogId: outcome.auditLogId || null,
      });

      res.json(outcome);
    } catch (error) {
      console.error("SMS test error:", error);
      res.status(500).json({ message: "Failed to test SMS command" });
    }
  });

  // ProTech OS: the tools are on the one ProTech OS MCP endpoint (./tools.ts), not the app's own /mcp.
  return httpServer;
}

async function migrateSlugs() {
  console.log("Migrating slugs for locations and folders...");
  const { generateUniqueSlug } = await import("./utils/slug");
  
  // Migrate locations
  const locations = await storage.getAllLocations();
  const existingLocationSlugs: string[] = [];
  for (const loc of locations) {
    if (!loc.slug) {
      const slug = generateUniqueSlug(loc.name, existingLocationSlugs);
      existingLocationSlugs.push(slug);
      await storage.updateLocation(loc.id, { slug });
      console.log(`  Location "${loc.name}" -> slug: ${slug}`);
    } else {
      existingLocationSlugs.push(loc.slug);
    }
  }
  
  // Migrate folders (per location)
  for (const loc of locations) {
    const folders = await storage.getFoldersByLocation(loc.id);
    const existingFolderSlugs: string[] = [];
    for (const folder of folders) {
      if (!folder.slug) {
        const slug = generateUniqueSlug(folder.name, existingFolderSlugs);
        existingFolderSlugs.push(slug);
        await storage.updateFolder(folder.id, { slug });
        console.log(`  Folder "${folder.name}" in ${loc.name} -> slug: ${slug}`);
      } else {
        existingFolderSlugs.push(folder.slug);
      }
    }
  }
  
  console.log("Slug migration complete");
}

async function seedDefaultData() {
  console.log("Checking if locations need to be seeded...");
  const existingLocations = await storage.getAllLocations();
  console.log(`Found ${existingLocations.length} existing locations`);
  if (existingLocations.length > 0) return;

  const van = await storage.createLocation({ type: "van", name: "Van Stock", sortOrder: 0 });
  const packout = await storage.createLocation({ type: "packout", name: "Packout", sortOrder: 1 });
  const warehouse = await storage.createLocation({ type: "warehouse", name: "Warehouse", sortOrder: 2 });

  const vanFolders = [
    "Networking",
    "Cameras",
    "Audio",
    "Video",
    "Control",
    "Lighting",
    "Power",
    "Cables",
    "Tools",
    "Misc",
  ];

  for (let i = 0; i < vanFolders.length; i++) {
    await storage.createFolder({
      locationId: van.id,
      parentFolderId: null,
      name: vanFolders[i],
      sortOrder: i,
    });
  }

  const packoutFolders = ["Active Jobs", "Returns", "Staging"];
  for (let i = 0; i < packoutFolders.length; i++) {
    await storage.createFolder({
      locationId: packout.id,
      parentFolderId: null,
      name: packoutFolders[i],
      sortOrder: i,
    });
  }

  const warehouseFolders = ["Bulk Storage", "New Equipment", "Repair Queue"];
  for (let i = 0; i < warehouseFolders.length; i++) {
    await storage.createFolder({
      locationId: warehouse.id,
      parentFolderId: null,
      name: warehouseFolders[i],
      sortOrder: i,
    });
  }

  console.log("Default locations and folders seeded");
}

async function deduplicateFolderGroups() {
  try {
    const result = await pool.query(`
      SELECT folder_id, name, COUNT(*) as cnt
      FROM inventory.folder_groups
      GROUP BY folder_id, name
      HAVING COUNT(*) > 1
    `);
    
    if (result.rows.length === 0) return;
    
    console.log(`Found ${result.rows.length} duplicate folder group(s), cleaning up...`);
    
    for (const row of result.rows) {
      const dupes = await pool.query(
        `SELECT id FROM inventory.folder_groups WHERE folder_id = $1 AND name = $2 ORDER BY sort_order ASC, id ASC`,
        [row.folder_id, row.name]
      );
      
      const keepId = dupes.rows[0].id;
      const deleteIds = dupes.rows.slice(1).map((r: any) => r.id);
      
      await pool.query(
        `UPDATE inventory.items SET group_id = $1 WHERE group_id = ANY($2::varchar[])`,
        [keepId, deleteIds]
      );
      
      await pool.query(
        `DELETE FROM inventory.folder_groups WHERE id = ANY($1::varchar[])`,
        [deleteIds]
      );
      
      console.log(`  Deduplicated "${row.name}": kept ${keepId}, removed ${deleteIds.length} duplicate(s)`);
    }
    
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_folder_groups_folder_name
      ON inventory.folder_groups (folder_id, name)
    `);
    
    console.log("Folder group deduplication complete");
  } catch (error) {
    console.error("Folder group deduplication error (non-fatal):", error);
  }
}
