import { withPromises } from "./availability";
import { db } from "./db";
import { protechUser, protechUserByEmail, protechUsers } from "./protech-auth";
import { eq, and, like, or, desc, asc, isNull, sql } from "drizzle-orm";
import { generateSlug, generateUniqueSlug } from "./utils/slug";
import { isProjectsLocation, reservationFields } from "@shared/inventory/reserved-items";
import type { ReservationFields } from "@shared/inventory/reserved-items";
import { originLocationsForItems } from "./reserved-inventory";
import { moveAuditSource } from "./audit-source";
import {
  users,
  locations,
  folders,
  folderGroups,
  folderSections,
  items,
  auditLogs,
  appSettings,
  smsApprovedNumbers,
  smsLogs,
  voiceAliases,
  type User,
  type InsertUser,
  type Location,
  type InsertLocation,
  type Folder,
  type InsertFolder,
  type FolderGroup,
  type InsertFolderGroup,
  type FolderSection,
  type InsertFolderSection,
  type Item,
  type InsertItem,
  type AuditLog,
  type InsertAuditLog,
  type AppSettings,
  type UpdateAppSettings,
  type SmsApprovedNumber,
  type InsertSmsApprovedNumber,
  type SmsLog,
  type InsertSmsLog,
  type VoiceAlias,
  type InsertVoiceAlias,
} from "@shared/schema/inventory";

export interface IStorage {
  getUser(id: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  getUserByResetToken(token: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
  updateUser(id: string, data: Partial<User>): Promise<User | undefined>;
  deleteUser(id: string): Promise<void>;
  getAllUsers(): Promise<User[]>;
  getUserCount(): Promise<number>;
  
  getLocation(id: string): Promise<Location | undefined>;
  getLocationBySlug(slug: string): Promise<Location | undefined>;
  getAllLocations(): Promise<Location[]>;
  createLocation(location: InsertLocation): Promise<Location>;
  updateLocation(id: string, data: Partial<Location>): Promise<Location | undefined>;
  deleteLocation(id: string): Promise<void>;
  
  getFolder(id: string): Promise<Folder | undefined>;
  getFolderBySlug(slug: string, locationId: string): Promise<Folder | undefined>;
  getAllFolders(): Promise<Folder[]>;
  getFoldersByLocation(locationId: string): Promise<Folder[]>;
  getChildFolders(parentFolderId: string): Promise<Folder[]>;
  getRootFolders(locationId: string): Promise<Folder[]>;
  createFolder(folder: InsertFolder): Promise<Folder>;
  updateFolder(id: string, data: Partial<Folder>): Promise<Folder | undefined>;
  deleteFolder(id: string): Promise<void>;
  reorderFolders(folderIds: string[]): Promise<void>;
  
  getFolderGroup(id: string): Promise<FolderGroup | undefined>;
  getFolderGroupsByFolder(folderId: string): Promise<FolderGroup[]>;
  createFolderGroup(group: InsertFolderGroup): Promise<FolderGroup>;
  updateFolderGroup(id: string, data: Partial<FolderGroup>): Promise<FolderGroup | undefined>;
  deleteFolderGroup(id: string): Promise<void>;
  reorderFolderGroups(groupIds: string[]): Promise<void>;
  reorderFolderContents(folderId: string, orderedList: Array<{ type: 'section' | 'group' | 'item'; id: string }>): Promise<void>;
  
  getFolderSection(id: string): Promise<FolderSection | undefined>;
  getFolderSectionsByFolder(folderId: string): Promise<FolderSection[]>;
  createFolderSection(section: InsertFolderSection): Promise<FolderSection>;
  updateFolderSection(id: string, data: Partial<FolderSection>): Promise<FolderSection | undefined>;
  deleteFolderSection(id: string): Promise<void>;
  
  getItem(id: string): Promise<Item | undefined>;
  getItemByBarcode(barcode: string): Promise<Item | undefined>;
  getItemsByFolder(folderId: string): Promise<Item[]>;
  getAllItems(): Promise<Item[]>;
  searchItems(query: string, filters?: { category?: string; locationId?: string; folderId?: string }): Promise<(Item & ReservationFields)[]>;
  createItem(item: InsertItem): Promise<Item>;
  updateItem(id: string, data: Partial<Item>): Promise<Item | undefined>;
  deleteItem(id: string): Promise<void>;
  getLowStockItems(): Promise<Item[]>;
  reorderItems(itemIds: string[]): Promise<void>;
  getItemsByFolderWithSortOrder(folderId: string): Promise<Item[]>;
  filterItemsByTags(folderId: string, tags: string[]): Promise<Item[]>;
  
  getAuditLogs(filters?: { userId?: string; entityType?: string; startDate?: Date; endDate?: Date }): Promise<AuditLog[]>;
  createAuditLog(log: InsertAuditLog): Promise<AuditLog>;
  
  getSettings(): Promise<AppSettings | undefined>;
  updateSettings(data: UpdateAppSettings): Promise<AppSettings>;
  initSettings(): Promise<AppSettings>;

  getLocationByName(name: string): Promise<Location | undefined>;
  getFolderByNameAndLocation(name: string, locationId: string): Promise<Folder | undefined>;
  findItemByName(name: string): Promise<(Item & { folder: Folder })[]>;
  findItemBySourceItemId(sourceItemId: string): Promise<Item | undefined>;
  getItemCountByFolder(folderId: string): Promise<number>;

  getSmsApprovedNumbers(): Promise<SmsApprovedNumber[]>;
  getSmsApprovedNumber(phone: string): Promise<SmsApprovedNumber | undefined>;
  createSmsApprovedNumber(data: InsertSmsApprovedNumber): Promise<SmsApprovedNumber>;
  deleteSmsApprovedNumber(id: string): Promise<void>;

  getSmsLogs(filters?: { status?: string; limit?: number }): Promise<SmsLog[]>;
  getSmsLogByMessageId(messageId: string): Promise<SmsLog | undefined>;
  createSmsLog(data: InsertSmsLog): Promise<SmsLog>;

  getVoiceAliases(): Promise<VoiceAlias[]>;
  createVoiceAlias(data: InsertVoiceAlias): Promise<VoiceAlias>;
  deleteVoiceAlias(id: string): Promise<void>;
  deleteAllVoiceAliases(): Promise<void>;
  bulkCreateVoiceAliases(data: InsertVoiceAlias[]): Promise<VoiceAlias[]>;
}

export class DatabaseStorage implements IStorage {
  // ProTech OS: people are ProTech OS users (./protech-auth.ts). Creating, changing and removing them is
  // ProTech OS Admin → Users (D-07), and password reset is ProTech OS's.
  async getUser(id: string): Promise<User | undefined> {
    return protechUser(id);
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    return protechUserByEmail(email);
  }

  async getUserByResetToken(_token: string): Promise<User | undefined> {
    return undefined;
  }

  async createUser(_insertUser: InsertUser): Promise<User> {
    throw new Error("Users are managed in ProTech OS (Admin → Users).");
  }

  async updateUser(_id: string, _data: Partial<User>): Promise<User | undefined> {
    throw new Error("Users are managed in ProTech OS (Admin → Users).");
  }

  async deleteUser(_id: string): Promise<void> {
    throw new Error("Users are managed in ProTech OS (Admin → Users).");
  }

  async getAllUsers(): Promise<User[]> {
    return protechUsers();
  }

  async getUserCount(): Promise<number> {
    return (await protechUsers()).length;
  }

  async getLocation(id: string): Promise<Location | undefined> {
    const [location] = await db.select().from(locations).where(eq(locations.id, id));
    return location;
  }

  async getLocationBySlug(slug: string): Promise<Location | undefined> {
    const [location] = await db.select().from(locations).where(eq(locations.slug, slug));
    return location;
  }

  async getAllLocations(): Promise<Location[]> {
    return db.select().from(locations).orderBy(asc(locations.sortOrder));
  }

  async createLocation(insertLocation: InsertLocation): Promise<Location> {
    const allLocations = await this.getAllLocations();
    const existingSlugs = allLocations.map(l => l.slug).filter((s): s is string => !!s);
    const slug = generateUniqueSlug(insertLocation.name, existingSlugs);
    
    const [location] = await db
      .insert(locations)
      .values({ ...insertLocation, slug })
      .returning();
    return location;
  }

  async updateLocation(id: string, data: Partial<Location>): Promise<Location | undefined> {
    let updateData = { ...data };
    
    if (data.name) {
      const allLocations = await this.getAllLocations();
      const existingSlugs = allLocations
        .filter(l => l.id !== id)
        .map(l => l.slug)
        .filter((s): s is string => !!s);
      updateData.slug = generateUniqueSlug(data.name, existingSlugs);
    }
    
    const [location] = await db
      .update(locations)
      .set(updateData)
      .where(eq(locations.id, id))
      .returning();
    return location;
  }

  async deleteLocation(id: string): Promise<void> {
    await db.delete(locations).where(eq(locations.id, id));
  }

  async getFolder(id: string): Promise<Folder | undefined> {
    const [folder] = await db.select().from(folders).where(eq(folders.id, id));
    return folder;
  }

  async getFolderBySlug(slug: string, locationId: string): Promise<Folder | undefined> {
    const [folder] = await db
      .select()
      .from(folders)
      .where(and(eq(folders.slug, slug), eq(folders.locationId, locationId)));
    return folder;
  }

  async getAllFolders(): Promise<Folder[]> {
    return db.select().from(folders).orderBy(asc(folders.name));
  }

  async getFoldersByLocation(locationId: string): Promise<Folder[]> {
    return db.select().from(folders).where(eq(folders.locationId, locationId)).orderBy(asc(folders.sortOrder));
  }

  async getChildFolders(parentFolderId: string): Promise<Folder[]> {
    return db.select().from(folders).where(eq(folders.parentFolderId, parentFolderId)).orderBy(asc(folders.sortOrder));
  }

  async getRootFolders(locationId: string): Promise<Folder[]> {
    return db
      .select()
      .from(folders)
      .where(and(eq(folders.locationId, locationId), isNull(folders.parentFolderId)))
      .orderBy(asc(folders.sortOrder));
  }

  async createFolder(insertFolder: InsertFolder): Promise<Folder> {
    const locationFolders = await this.getFoldersByLocation(insertFolder.locationId);
    const existingSlugs = locationFolders.map(f => f.slug).filter((s): s is string => !!s);
    const slug = generateUniqueSlug(insertFolder.name, existingSlugs);
    
    const [folder] = await db.insert(folders).values({ ...insertFolder, slug }).returning();
    return folder;
  }

  async updateFolder(id: string, data: Partial<Folder>): Promise<Folder | undefined> {
    let updateData = { ...data };
    
    if (data.name) {
      const existingFolder = await this.getFolder(id);
      if (existingFolder) {
        const locationFolders = await this.getFoldersByLocation(existingFolder.locationId);
        const existingSlugs = locationFolders
          .filter(f => f.id !== id)
          .map(f => f.slug)
          .filter((s): s is string => !!s);
        updateData.slug = generateUniqueSlug(data.name, existingSlugs);
      }
    }
    
    const [folder] = await db.update(folders).set(updateData).where(eq(folders.id, id)).returning();
    return folder;
  }

  async deleteFolder(id: string): Promise<void> {
    await db.delete(folders).where(eq(folders.id, id));
  }

  async reorderFolders(folderIds: string[]): Promise<void> {
    for (let i = 0; i < folderIds.length; i++) {
      await db.update(folders).set({ sortOrder: i }).where(eq(folders.id, folderIds[i]));
    }
  }

  async getFolderGroup(id: string): Promise<FolderGroup | undefined> {
    const [group] = await db.select().from(folderGroups).where(eq(folderGroups.id, id));
    return group;
  }

  async getFolderGroupsByFolder(folderId: string): Promise<FolderGroup[]> {
    return db.select().from(folderGroups).where(eq(folderGroups.folderId, folderId)).orderBy(asc(folderGroups.sortOrder));
  }

  async createFolderGroup(insertGroup: InsertFolderGroup): Promise<FolderGroup> {
    const existing = await db.select().from(folderGroups)
      .where(and(eq(folderGroups.folderId, insertGroup.folderId), eq(folderGroups.name, insertGroup.name)));
    if (existing.length > 0) {
      return existing[0];
    }
    const [group] = await db.insert(folderGroups).values(insertGroup).returning();
    return group;
  }

  async updateFolderGroup(id: string, data: Partial<FolderGroup>): Promise<FolderGroup | undefined> {
    const [group] = await db.update(folderGroups).set(data).where(eq(folderGroups.id, id)).returning();
    return group;
  }

  async deleteFolderGroup(id: string): Promise<void> {
    await db.delete(folderGroups).where(eq(folderGroups.id, id));
  }

  async reorderFolderGroups(groupIds: string[]): Promise<void> {
    for (let i = 0; i < groupIds.length; i++) {
      await db.update(folderGroups).set({ sortOrder: i }).where(eq(folderGroups.id, groupIds[i]));
    }
  }

  async reorderFolderContents(folderId: string, orderedList: Array<{ type: 'section' | 'group' | 'item'; id: string }>): Promise<void> {
    for (let i = 0; i < orderedList.length; i++) {
      const entry = orderedList[i];
      if (entry.type === 'section') {
        await db.update(folderSections).set({ sortOrder: i }).where(eq(folderSections.id, entry.id));
      } else if (entry.type === 'group') {
        await db.update(folderGroups).set({ sortOrder: i }).where(eq(folderGroups.id, entry.id));
      } else {
        await db.update(items).set({ sortOrder: i }).where(eq(items.id, entry.id));
      }
    }
  }

  async getFolderSection(id: string): Promise<FolderSection | undefined> {
    const [section] = await db.select().from(folderSections).where(eq(folderSections.id, id));
    return section;
  }

  async getFolderSectionsByFolder(folderId: string): Promise<FolderSection[]> {
    return db.select().from(folderSections).where(eq(folderSections.folderId, folderId)).orderBy(asc(folderSections.sortOrder));
  }

  async createFolderSection(section: InsertFolderSection): Promise<FolderSection> {
    const [newSection] = await db.insert(folderSections).values(section).returning();
    return newSection;
  }

  async updateFolderSection(id: string, data: Partial<FolderSection>): Promise<FolderSection | undefined> {
    const [section] = await db.update(folderSections).set(data).where(eq(folderSections.id, id)).returning();
    return section;
  }

  async deleteFolderSection(id: string): Promise<void> {
    await db.delete(folderSections).where(eq(folderSections.id, id));
  }

  async getItem(id: string): Promise<Item | undefined> {
    const [item] = await db.select().from(items).where(eq(items.id, id));
    return item;
  }

  async getItemByBarcode(barcode: string): Promise<Item | undefined> {
    const [item] = await db.select().from(items).where(eq(items.barcode, barcode));
    return item;
  }

  async getItemsByFolder(folderId: string): Promise<Item[]> {
    return db.select().from(items).where(eq(items.folderId, folderId)).orderBy(asc(items.name));
  }

  async getAllItems(): Promise<Item[]> {
    return db.select().from(items).orderBy(asc(items.name));
  }

  async searchItems(query: string, filters?: { category?: string; locationId?: string; folderId?: string }): Promise<(Item & ReservationFields)[]> {
    const searchPattern = `%${query}%`;
    
    let baseQuery = db
      .select({
        item: items,
        folder: folders,
        location: locations,
      })
      .from(items)
      .innerJoin(folders, eq(items.folderId, folders.id))
      .innerJoin(locations, eq(folders.locationId, locations.id))
      .leftJoin(folderGroups, eq(items.groupId, folderGroups.id));

    const conditions = [];
    
    if (query) {
      conditions.push(
        or(
          sql`${items.name} ILIKE ${searchPattern}`,
          sql`${items.barcode} ILIKE ${searchPattern}`,
          sql`${items.tags}::text ILIKE ${searchPattern}`,
          sql`${folders.name} ILIKE ${searchPattern}`,
          sql`${folderGroups.name} ILIKE ${searchPattern}`
        )
      );
    }
    
    if (filters?.category) {
      conditions.push(eq(items.category, filters.category as any));
    }
    
    if (filters?.locationId) {
      conditions.push(eq(folders.locationId, filters.locationId));
    }
    
    if (filters?.folderId) {
      conditions.push(eq(items.folderId, filters.folderId));
    }

    let result;
    if (conditions.length > 0) {
      result = await baseQuery.where(and(...conditions)).orderBy(asc(locations.name), asc(folders.name), asc(items.name));
    } else {
      result = await baseQuery.orderBy(asc(locations.name), asc(folders.name), asc(items.name));
    }
    const origins = await originLocationsForItems(result.map(row => row.item));
    // SPN-060: stock promised to a job ("Inventory" status on its line) is not available to anyone else.
    return withPromises(result.map((r) => ({
      ...r.item,
      folderName: r.folder.name,
      folderSlug: r.folder.slug,
      locationId: r.location.id,
      locationName: r.location.name,
      locationSlug: r.location.slug,
      ...reservationFields(r.item, r.folder, r.location, origins.get(r.item.originFolderId ?? "")),
    })));
  }

  async createItem(insertItem: InsertItem): Promise<Item> {
    const [item] = await db.insert(items).values(insertItem).returning();
    return item;
  }

  async updateItem(id: string, data: Partial<Item>): Promise<Item | undefined> {
    // Origin is forward-only move metadata, never a client-supplied backfill.
    const changes = { ...data };
    delete changes.originFolderId;
    if (data.folderId) {
      const existing = await this.getItem(id);
      if (existing && existing.folderId !== data.folderId) {
        const source = await this.getFolder(existing.folderId);
        const target = await this.getFolder(data.folderId);
        const sourceLocation = source && await this.getLocation(source.locationId);
        const targetLocation = target && await this.getLocation(target.locationId);
        if (sourceLocation && targetLocation && !isProjectsLocation(sourceLocation.name) && isProjectsLocation(targetLocation.name)) {
          changes.originFolderId = existing.folderId;
        }
      }
    }
    const [item] = await db
      .update(items)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(items.id, id))
      .returning();
    return item;
  }

  async deleteItem(id: string): Promise<void> {
    await db.delete(items).where(eq(items.id, id));
  }

  async getLowStockItems(): Promise<Item[]> {
    return db
      .select()
      .from(items)
      .where(
        and(
          sql`NOT EXISTS (SELECT 1 FROM ${folders} JOIN ${locations} ON ${folders.locationId} = ${locations.id} WHERE ${folders.id} = ${items.folderId} AND LOWER(TRIM(${locations.name})) = 'projects')`,
          or(eq(items.lowStockDismissed, false), sql`${items.lowStockDismissed} IS NULL`),
          or(
            and(eq(items.category, "consumable"), or(eq(items.consumableStatus, "low"), eq(items.consumableStatus, "empty"))),
            and(eq(items.category, "device"), sql`${items.quantity} = 0`),
            and(eq(items.category, "equipment"), sql`${items.quantity} = 0`),
            and(
              eq(items.category, "wire"),
              sql`${items.lowStockLengthFt} IS NOT NULL`,
              sql`${items.wireLengthFt} IS NOT NULL`,
              sql`CAST(${items.wireLengthFt} AS NUMERIC) <= CAST(${items.lowStockLengthFt} AS NUMERIC)`
            )
          )
        )
      )
      .orderBy(desc(items.updatedAt));
  }

  async reorderItems(itemIds: string[]): Promise<void> {
    for (let i = 0; i < itemIds.length; i++) {
      await db.update(items).set({ sortOrder: i, updatedAt: new Date() }).where(eq(items.id, itemIds[i]));
    }
  }

  async getItemsByFolderWithSortOrder(folderId: string): Promise<Item[]> {
    return db.select().from(items).where(eq(items.folderId, folderId)).orderBy(asc(items.sortOrder), asc(items.name));
  }

  async filterItemsByTags(folderId: string, tags: string[]): Promise<Item[]> {
    const tagConditions = tags.map(tag => sql`${items.tags}::text[] @> ARRAY[${tag}]::text[]`);
    return db
      .select()
      .from(items)
      .where(and(eq(items.folderId, folderId), or(...tagConditions)))
      .orderBy(asc(items.sortOrder), asc(items.name));
  }

  async getAuditLogs(filters?: { userId?: string; entityType?: string; startDate?: Date; endDate?: Date }): Promise<AuditLog[]> {
    const conditions = [];
    
    if (filters?.userId) {
      conditions.push(eq(auditLogs.userId, filters.userId));
    }
    if (filters?.entityType) {
      conditions.push(eq(auditLogs.entityType, filters.entityType));
    }
    if (filters?.startDate) {
      conditions.push(sql`${auditLogs.createdAt} >= ${filters.startDate}`);
    }
    if (filters?.endDate) {
      conditions.push(sql`${auditLogs.createdAt} <= ${filters.endDate}`);
    }

    if (conditions.length > 0) {
      return db.select().from(auditLogs).where(and(...conditions)).orderBy(desc(auditLogs.createdAt)).limit(500);
    }
    return db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(500);
  }

  async createAuditLog(insertLog: InsertAuditLog): Promise<AuditLog> {
    const before = insertLog.beforeValues as Record<string, unknown> | null;
    const after = insertLog.afterValues as Record<string, unknown> | null;
    const changesFolder = typeof before?.folderId === "string" && typeof after?.folderId === "string" &&
      before.folderId !== after.folderId;
    if (["move", "moved", "split"].includes(insertLog.action) || changesFolder) {
      const actor = insertLog.userId ? await this.getUser(insertLog.userId) : undefined;
      const source = moveAuditSource();
      insertLog = { ...insertLog, afterValues: {
        ...after, source, actorName: actor?.name ?? (source === "webhook" ? "Projects webhook" : null),
        fromFolderId: before?.folderId ?? after?.fromFolderId ?? null,
        toFolderId: after?.folderId ?? after?.toFolderId ?? null,
      } };
    }
    const [log] = await db.insert(auditLogs).values(insertLog).returning();
    return log;
  }

  async getSettings(): Promise<AppSettings | undefined> {
    const [settings] = await db.select().from(appSettings).where(eq(appSettings.id, 1));
    return settings;
  }

  async updateSettings(data: UpdateAppSettings): Promise<AppSettings> {
    const [settings] = await db
      .update(appSettings)
      .set(data)
      .where(eq(appSettings.id, 1))
      .returning();
    return settings;
  }

  async initSettings(): Promise<AppSettings> {
    const existing = await this.getSettings();
    if (existing) return existing;
    
    const [settings] = await db
      .insert(appSettings)
      .values({ id: 1 })
      .returning();
    return settings;
  }

  async getLocationByName(name: string): Promise<Location | undefined> {
    const [location] = await db.select().from(locations).where(eq(locations.name, name));
    return location;
  }

  async getFolderByNameAndLocation(name: string, locationId: string): Promise<Folder | undefined> {
    const [folder] = await db
      .select()
      .from(folders)
      .where(and(sql`LOWER(${folders.name}) = LOWER(${name})`, eq(folders.locationId, locationId)));
    return folder;
  }

  async findItemByName(name: string): Promise<(Item & { folder: Folder })[]> {
    const results = await db
      .select()
      .from(items)
      .innerJoin(folders, eq(items.folderId, folders.id))
      .where(sql`LOWER(${items.name}) = LOWER(${name})`);
    return results.map(r => ({ ...r.items, folder: r.folders }));
  }

  async findItemBySourceItemId(sourceItemId: string): Promise<Item | undefined> {
    const [item] = await db.select().from(items).where(eq(items.sourceItemId, sourceItemId)).limit(1);
    return item;
  }

  async getItemCountByFolder(folderId: string): Promise<number> {
    const [result] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(items)
      .where(eq(items.folderId, folderId));
    return result?.count ?? 0;
  }

  async getSmsApprovedNumbers(): Promise<SmsApprovedNumber[]> {
    return db.select().from(smsApprovedNumbers).orderBy(asc(smsApprovedNumbers.createdAt));
  }

  async getSmsApprovedNumber(phone: string): Promise<SmsApprovedNumber | undefined> {
    const normalized = phone.replace(/\s+/g, "").replace(/^00/, "+");
    const [exact] = await db.select().from(smsApprovedNumbers).where(eq(smsApprovedNumbers.phone, normalized));
    if (exact) return exact;

    // Ben (Dec 9): whole numbers only. The Replit app also accepted a sender whose digits were the tail of an
    // approved number (or empty). Compare the last 10 digits, so "+1 610…" and "610…" still match.
    const last10 = (value: string) => {
      const d = value.replace(/\D/g, "");
      return d.length >= 10 ? d.slice(-10) : null;
    };
    const sender = last10(normalized);
    if (!sender) return undefined;
    const allNumbers = await db.select().from(smsApprovedNumbers);
    return allNumbers.find(n => last10(n.phone) === sender);
  }

  async createSmsApprovedNumber(data: InsertSmsApprovedNumber): Promise<SmsApprovedNumber> {
    const normalized = { ...data, phone: data.phone.replace(/\s+/g, "").replace(/^00/, "+") };
    const [num] = await db.insert(smsApprovedNumbers).values(normalized).returning();
    return num;
  }

  async deleteSmsApprovedNumber(id: string): Promise<void> {
    await db.delete(smsApprovedNumbers).where(eq(smsApprovedNumbers.id, id));
  }

  async getSmsLogs(filters?: { status?: string; limit?: number }): Promise<SmsLog[]> {
    let query = db.select().from(smsLogs).orderBy(desc(smsLogs.createdAt));
    if (filters?.status) {
      query = query.where(eq(smsLogs.status, filters.status)) as any;
    }
    if (filters?.limit) {
      query = query.limit(filters.limit) as any;
    } else {
      query = query.limit(100) as any;
    }
    return query;
  }

  async getSmsLogByMessageId(messageId: string): Promise<SmsLog | undefined> {
    const [log] = await db.select().from(smsLogs).where(eq(smsLogs.messageId, messageId));
    return log;
  }

  async createSmsLog(data: InsertSmsLog): Promise<SmsLog> {
    const [log] = await db.insert(smsLogs).values(data).returning();
    return log;
  }

  async getVoiceAliases(): Promise<VoiceAlias[]> {
    return db.select().from(voiceAliases).orderBy(asc(voiceAliases.spokenName));
  }

  async createVoiceAlias(data: InsertVoiceAlias): Promise<VoiceAlias> {
    const [alias] = await db.insert(voiceAliases).values(data).returning();
    return alias;
  }

  async deleteVoiceAlias(id: string): Promise<void> {
    await db.delete(voiceAliases).where(eq(voiceAliases.id, id));
  }

  async deleteAllVoiceAliases(): Promise<void> {
    await db.delete(voiceAliases);
  }

  async bulkCreateVoiceAliases(data: InsertVoiceAlias[]): Promise<VoiceAlias[]> {
    if (data.length === 0) return [];
    return db.insert(voiceAliases).values(data).returning();
  }
}

export const storage = new DatabaseStorage();
