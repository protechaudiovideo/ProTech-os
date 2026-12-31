import { itemPower } from '@shared/rack-power';
import { availabilityFor } from "./availability";
import express, { type Express, type Request, type Response, type NextFunction } from "express4";
import { createServer, type Server } from "http";
import { randomBytes } from "crypto";
import multer from "multer";
import path from "path";
import { storage } from "./storage";
import { getStorage } from "../platform/files";
import { notify } from "../platform/notifications";
import { getDb } from "../db";
import { inventoryUser } from "./protech-auth";
import { HttpError } from "../lib/http";
import { pool } from "./db";
import { registerProjectDeductionRoutes } from "./integrations/project-deduction-routes";
import { auditRequestContext } from "./audit-source";
import { itemWithReservation, reservedLocationData } from "./reserved-inventory";
import { rackArtwork } from "@shared/rack-art";
import { isProjectsLocation } from "@shared/inventory/reserved-items";
import {
  loginSchema,
  signupSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  createUserSchema,
  insertItemSchema,
  guardedQuantitySchema,
  type QuantityGuards,
  insertFolderSchema,
  insertFolderGroupSchema,
  insertFolderSectionSchema,
  insertLocationSchema,
  updateAppSettingsSchema,
  batchUpdateItemsSchema,
  projectWebhookSchema,
  type User,
  type ProjectWebhookResponse,
  type ConsumableStatus,
  type Folder,
  type Location,
  type Item,
} from "@shared/schema/inventory";
import { z } from "zod";
import { matchesInventoryText, searchAndRank } from "./search-scoring";
import { inventoryBrowseFilters, inventoryCatalogInput } from "@shared/inventory-catalog";
import { setInventoryCatalog, withInventoryCatalog } from "./catalog";
import { generateSlug, generateUniqueSlug } from "./utils/slug";


const SALT_ROUNDS = 12;

// Stock entries have free-form names and variants rather than a catalog SKU. Only the
// rack registry can approve the illustration, never a stock photo or a barcode.
function withArtwork<T extends Item>(item: T) {
  const input = { name: item.name, model: item.variantLabel, category: item.category };
  const art = rackArtwork(input);
  return { ...item, rackArtwork: art, power: itemPower(input, art.status) };
}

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
  // The removed edit lock (cut list A3) sent these; a tab opened before the change may still send them.
  if (req.body && typeof req.body === "object") {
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
async function sendSlackNotification(preferenceKind: "low_stock" | "low_wire" | "ordered", message: string) {
  try {
    const admins = (await storage.getAllUsers()).filter((u) => u.role === "admin" && !u.isDisabled);
    if (!admins.length) return;
    const [title, ...rest] = message.replace(/[*_`]/g, "").split("\n");
    await notify(getDb(), {
      userIds: admins.map((u) => u.id),
      module: "inventory",
      kind: "alert", preferenceKind,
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

  // @mcp inventory_get_location_page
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

      if (folderIdOrSlug && (!currentFolder || currentFolder.locationId !== location.id)) {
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

      // Project folders use the recorded staging status. Viewing them never needs to create groups.
      if (resolvedFolderId && items.length > 0 && !isProjectsLocation(location.name)) {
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
        items: await withInventoryCatalog(isProjectsLocation(location.name)
          ? await Promise.all(items.map(itemWithReservation))
          : items.map(item => ({ ...item, folderName: currentFolder!.name, locationName: location.name }))),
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

  // @mcp inventory_list_items
  app.get("/api/items", requireAuth, async (req, res, next) => {
    try {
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

      if (!items.length) return res.json([]);
      const folder = await storage.getFolder(folderId as string);
      const location = folder && await storage.getLocation(folder.locationId);
      if (!folder || !location) return res.status(404).json({ message: "Folder not found" });
      const rows = items.map(item => ({ ...item, folderName: folder.name, locationName: location.name }));
      res.json((await withInventoryCatalog(rows)).map(withArtwork));
    } catch (error) {
      next(error instanceof HttpError ? error : new Error("Could not load inventory items"));
    }
  });

  // SPN-060: availability by product, counting stock in project folders and stock promised to jobs.
  app.get("/api/availability", requireAuth, async (req, res) => {
    const query = String(req.query.q ?? "").trim();
    if (query.length < 2) return res.status(400).json({ message: "Type at least 2 characters" });
    res.json(await availabilityFor(query.slice(0, 100)));
  });

  // @mcp inventory_search_items
  app.get("/api/items/search", requireAuth, async (req, res, next) => {
    try {
      const page = z.object({
        q: z.string().trim().default(""),
        category: z.enum(["device", "equipment", "consumable", "wire"]).optional(),
        locationId: z.string().optional(), folderId: z.string().optional(),
        ...inventoryBrowseFilters,
        offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }).safeParse(req.query);
      if (!page.success) return res.status(400).json({ message: "Invalid inventory page" });
      const { q, area, productGroup, catalogStatus, offset, limit, ...filters } = page.data;

      // Resolve the catalog before text matching so original and current names both
      // find the same stock. Filters and ranking operate on the complete result set.
      const stock = await withInventoryCatalog(await storage.searchItems("", filters));
      const matches = stock.filter(item =>
        (!area || item.area === area) &&
        (!productGroup || item.productGroup === productGroup) &&
        (!catalogStatus || (item.catalog?.status ?? "unmatched") === catalogStatus) &&
        (!q || matchesInventoryText(q, item))
      ).map(withArtwork);
      const selected = req.query.artworkPendingOnly === "true" || req.query.artworkPendingOnly === "1"
        ? matches.filter(item => item.rackArtwork.status === "pending") : matches;
      const end = offset + (limit ?? (q ? 50 : selected.length));
      res.json((q ? searchAndRank(q, selected, end) : selected).slice(offset, end));
    } catch (error) {
      next(error instanceof HttpError ? error : new Error("Could not load inventory items"));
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

  // @mcp inventory_get_item
  app.get("/api/items/:id", requireAuth, async (req, res, next) => {
    try {
      const item = await storage.getItem(req.params.id);
      if (!item) return res.status(404).json({ message: "Item not found" });
      const [row] = await withInventoryCatalog([await itemWithReservation(item)]);
      res.json(withArtwork(row));
    } catch (error) {
      next(error instanceof HttpError ? error : new Error("Could not load inventory items"));
    }
  });

  // @mcp inventory_set_catalog_link
  app.patch("/api/items/:id/catalog", requireAuth, async (req, res, next) => {
    try {
      const user = (req as any).user as User;
      if (user.role === "viewer") return res.status(403).json({ message: "Viewers cannot update items" });
      const input = inventoryCatalogInput.safeParse(req.body);
      if (!input.success) return res.status(400).json({ message: "Provide an existing product ID or null" });
      res.json(await setInventoryCatalog(req.params.id, input.data.productId, user.id));
    } catch (error) {
      next(error instanceof HttpError ? error : new Error("Could not update inventory catalog link"));
    }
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
      
      res.json(withArtwork(item));
    } catch (error) {
      console.error("Create item error:", error);
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.issues[0].message });
      }
      const errorMessage = error instanceof Error ? error.message : "Failed to create item";
      res.status(500).json({ message: errorMessage });
    }
  });

  // @mcp inventory_update_item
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

      let guards: QuantityGuards | undefined;
      if (req.body?.expectedUpdatedAt !== undefined || req.body?.expectedQuantity !== undefined) {
        const input = guardedQuantitySchema.safeParse(req.body);
        if (!input.success) return res.status(400).json({ message: "Stock checks require a quantity-only update" });
        const { quantity, ...conditions } = input.data;
        guards = conditions;
        req.body = { quantity };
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
      
      const item = await storage.updateItem(req.params.id, req.body, guards);
      if (!item && guards) return res.status(409).json({ message: "Stock changed. Refresh the item before adjusting it." });
      const afterStatus = item?.consumableStatus;
      
      const locationPath = await getBreadcrumbPath(existingItem.folderId);
      
      // Only log fields that actually changed (compare before/after values)
      const changedFields: Record<string, unknown> = {};
      for (const key of Object.keys(req.body)) {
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

      // Trigger low stock alert when status changes TO low/empty (from anything else including null)
      if (
        afterStatus &&
        !["low", "empty"].includes(beforeStatus || "") &&
        ["low", "empty"].includes(afterStatus)
      ) {
        await sendSlackNotification("low_stock",
          `Low stock alert: ${item?.name} is now ${afterStatus.toUpperCase()} at ${locationPath}`
        );
      }

      // Notification when consumable status is marked as ordered
      if (afterStatus === "ordered" && beforeStatus !== "ordered") {
        await sendSlackNotification("ordered",
          `Order placed: ${item?.name} has been marked as ORDERED at ${locationPath} by ${user.name}`
        );
      }

      // Notification when isOrdered flag is toggled on
      if (req.body.isOrdered === true && !existingItem.isOrdered) {
        await sendSlackNotification("ordered",
          `Order placed: ${item?.name} has been marked as ORDERED at ${locationPath} by ${user.name}`
        );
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
          await sendSlackNotification("low_stock",
            `Low stock alert: ${item.name} quantity is now ${afterQty} (threshold: ${threshold}) at ${locationPath}`
          );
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
          await sendSlackNotification("low_wire",
            `Low wire alert: ${item.name} is now ${Math.round(afterLength)}ft (threshold: ${Math.round(threshold)}ft) at ${locationPath}`
          );
        }
      }
      
      res.json(item && withArtwork(item));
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
  // @mcp inventory_audit_user_choices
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
