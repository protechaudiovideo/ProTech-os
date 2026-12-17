// The app's storage layer (server/storage.ts), on the `protrack` schema. ProTech OS changes:
//  - users: the app's password, role and delete operations are gone (ProTech OS login and Admin → Users, D-07);
//    a row is found or made for each signed-in person in protech-auth.ts.
//  - push subscriptions are gone (ProTech OS notifications push to phones, D-16).
//  - createPackage is a true upsert on the tracking number and a label is linked to a package once
//    (audit A-TRK-07); photo writes append/remove in one statement so two uploads cannot drop a photo (A-TRK-23).
//  - Lists that are sorted by text sort by byte order (collate "C") so every database gives the same order.
import {
  users,
  packages,
  trackingEvents,
  labels,
  packageLabels,
  unassignedPhotos,
  auditLogs,
  appSettings,
  type User,
  type Package,
  type InsertPackage,
  type Carrier,
  type TrackingEvent,
  type InsertTrackingEvent,
  type Label,
  type InsertLabel,
  type PackageLabel,
  type UnassignedPhoto,
  type InsertUnassignedPhoto,
  type AuditLog,
  type InsertAuditLog,
  type AuditLogFilters,
  type AppSettings,
} from "@shared/schema/protrack";
import { isReturnName } from './review-evidence';
import { db } from "./db";
import { eq, ne, desc, asc, and, inArray, gte, lte, ilike, or, sql, type SQL } from "drizzle-orm";

export interface ProcessedPackageFilters {
  search?: string;
  carrier?: Carrier;
  labelId?: string;
  limit: number;
  offset: number;
}

export interface PackageStatusCounts {
  deployed: number;
  processed: number;
  canceled: number;
}

/**
 * Returns going back to a vendor (packages.is_return, Ben Dec 13) are kept out of the receiving feed: the package
 * lists, counts and the Projects lookup below leave them out; ProTrack's Returns tab reads getReturnPackages().
 * The carrier refresh still follows them (getPackages({ includeReturns: true })).
 */
const notReturn = eq(packages.isReturn, false);

type ReturnDeliveredListener = (pkg: Package) => Promise<void> | void;
const returnDeliveredListeners = new Set<ReturnDeliveredListener>();
/** Purchasing listens here: a return package the carrier delivered marks the return "delivered to the vendor". */
export function onReturnPackageDelivered(fn: ReturnDeliveredListener): () => void {
  returnDeliveredListeners.add(fn);
  return () => returnDeliveredListeners.delete(fn);
}

export class DatabaseStorage {
  // User operations
  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getAllUsers(): Promise<User[]> {
    return db.select().from(users).orderBy(sql`${users.email} collate "C"`, asc(users.id));
  }

  async updateUserEmailSettings(id: string, settings: { emailScanEnabled?: boolean; emailScanInterval?: User["emailScanInterval"]; lastEmailScan?: Date }): Promise<User | undefined> {
    const [updated] = await db
      .update(users)
      .set({ ...settings, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return updated;
  }

  /** Tokens arrive sealed (gmail.ts sealToken). */
  async updateUserGmailTokens(id: string, tokens: {
    gmailAccessToken: string;
    gmailRefreshToken?: string;
    gmailTokenExpiry: Date;
    gmailEmail?: string;
  }): Promise<User | undefined> {
    const [updated] = await db
      .update(users)
      .set({ ...tokens, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return updated;
  }

  async clearUserGmailTokens(id: string): Promise<void> {
    await db
      .update(users)
      .set({
        gmailAccessToken: null,
        gmailRefreshToken: null,
        gmailTokenExpiry: null,
        gmailEmail: null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, id));
  }

  async getUsersWithScheduledScans(): Promise<User[]> {
    return db.select().from(users).where(eq(users.emailScanEnabled, true)).orderBy(asc(users.id));
  }

  // Package operations (shared across all users)
  async getPackages(opts: { includeReturns?: boolean } = {}): Promise<Package[]> {
    return db.select().from(packages).where(opts.includeReturns ? undefined : notReturn).orderBy(desc(packages.createdAt), asc(packages.id));
  }

  async getActivePackages(): Promise<Package[]> {
    return db
      .select()
      .from(packages)
      .where(and(ne(packages.status, 'processed'), notReturn))
      .orderBy(desc(packages.createdAt), asc(packages.id));
  }

  /** ProTrack's Returns tab: every return package, newest first. */
  async getReturnPackages(): Promise<Package[]> {
    return db.select().from(packages).where(eq(packages.isReturn, true)).orderBy(desc(packages.createdAt), asc(packages.id));
  }

  async getProcessedPackagesPage(filters: ProcessedPackageFilters): Promise<{ packages: Package[]; total: number }> {
    const conditions: SQL[] = [eq(packages.status, 'processed'), notReturn];

    if (filters.search) {
      const searchPattern = `%${filters.search}%`;
      const searchCondition = or(
        ilike(packages.trackingNumber, searchPattern),
        ilike(packages.name, searchPattern),
        ilike(packages.carrier, searchPattern),
        ilike(packages.poNumber, searchPattern),
      );
      if (searchCondition) conditions.push(searchCondition);
    }

    if (filters.carrier) {
      conditions.push(eq(packages.carrier, filters.carrier));
    }

    if (filters.labelId) {
      const packagesWithLabel = db
        .select({ packageId: packageLabels.packageId })
        .from(packageLabels)
        .where(eq(packageLabels.labelId, filters.labelId));
      conditions.push(inArray(packages.id, packagesWithLabel));
    }

    const whereClause = and(...conditions);
    const [page, countRows] = await Promise.all([
      db
        .select()
        .from(packages)
        .where(whereClause)
        .orderBy(desc(packages.lastUpdated), desc(packages.createdAt), asc(packages.id))
        .limit(filters.limit)
        .offset(filters.offset),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(packages)
        .where(whereClause),
    ]);

    return {
      packages: page,
      total: countRows[0]?.total ?? 0,
    };
  }

  async getPackageStatusCounts(): Promise<PackageStatusCounts> {
    const rows = await db
      .select({
        status: packages.status,
        total: sql<number>`count(*)::int`,
      })
      .from(packages)
      .where(notReturn)
      .groupBy(packages.status);

    const counts: PackageStatusCounts = { deployed: 0, processed: 0, canceled: 0 };
    for (const row of rows) {
      if (row.status === 'processed') counts.processed += row.total;
      else if (row.status === 'canceled') counts.canceled += row.total;
      else counts.deployed += row.total;
    }
    return counts;
  }

  async getPackage(id: string): Promise<Package | undefined> {
    const [pkg] = await db.select().from(packages).where(eq(packages.id, id));
    return pkg;
  }

  async createPackage(pkg: InsertPackage): Promise<Package | undefined> {
    // One package per tracking number (unique index): if another scan or person created it first, return that one.
    const [created] = await db
      .insert(packages)
      .values({ ...pkg, isReturn: pkg.isReturn ?? isReturnName(pkg.name) })
      .onConflictDoNothing()
      .returning();

    if (!created) {
      // Permanently removed shipments intentionally have no existing row.
      return this.getPackageByTrackingNumber(pkg.trackingNumber);
    }
    return created;
  }

  async updatePackage(id: string, updates: Partial<Package>, expected?: Pick<Package, 'status'|'isArchived'|'trackingNumber'|'carrier'>): Promise<Package | undefined> {
    const [updated] = await db
      .update(packages)
      .set({ ...(isReturnName(updates.name) ? { isReturn: true } : {}), ...updates, lastUpdated: new Date() })
      .where(and(eq(packages.id, id), expected ? and(
        eq(packages.status, expected.status),
        eq(packages.trackingNumber, expected.trackingNumber),
        eq(packages.carrier, expected.carrier),
        sql`${packages.isArchived} is not distinct from ${expected.isArchived}`,
      ) : undefined))
      .returning();
    if (updated?.isReturn && updates.status === 'delivered') {
      for (const fn of returnDeliveredListeners) {
        try {
          await fn(updated);
        } catch (err) {
          console.error('[protrack] return delivered listener failed', err instanceof Error ? err.message : err);
        }
      }
    }
    return updated;
  }

  /** Adds one photo in a single statement (audit A-TRK-23: no read-modify-write of the array). */
  async appendPackagePhoto(id: string, photoUrl: string): Promise<Package | undefined> {
    const [updated] = await db
      .update(packages)
      .set({ photos: sql`array_append(coalesce(${packages.photos}, '{}'::text[]), ${photoUrl})`, lastUpdated: new Date() })
      .where(eq(packages.id, id))
      .returning();
    return updated;
  }

  /** Removes one photo in a single statement (audit A-TRK-23). */
  async removePackagePhoto(id: string, photoUrl: string): Promise<Package | undefined> {
    const [updated] = await db
      .update(packages)
      .set({ photos: sql`array_remove(coalesce(${packages.photos}, '{}'::text[]), ${photoUrl})`, lastUpdated: new Date() })
      .where(eq(packages.id, id))
      .returning();
    return updated;
  }

  async deletePackage(id: string): Promise<void> {
    await db.transaction(async tx => {
      // Only an explicit user/bot deletion suppresses future imports. Rehearsal
      // resets and maintenance deletes should not create permanent exclusions.
      await tx.execute(sql`select set_config('protrack.remember_delete','on',true)`);
      // The intake FK is SET NULL on delete. Keep a hashed match for manually
      // linked portal receipts, which often contain only a store order number.
      await tx.execute(sql`
        update protrack.mail_intake m set tracking_key=protrack.tracking_key(p.tracking_number)
        from protrack.packages p where p.id=${id} and m.package_id=p.id and m.state='linked'`);
      await tx.delete(packages).where(eq(packages.id, id));
    });
  }

  async getPackageByTrackingNumber(trackingNumber: string): Promise<Package | undefined> {
    const [pkg] = await db
      .select()
      .from(packages)
      .where(eq(packages.trackingNumber, trackingNumber))
      .orderBy(asc(packages.createdAt), asc(packages.id))
      .limit(1);
    return pkg;
  }

  // Tracking event operations
  async getTrackingEvents(packageId: string): Promise<TrackingEvent[]> {
    return db
      .select()
      .from(trackingEvents)
      .where(eq(trackingEvents.packageId, packageId))
      .orderBy(asc(trackingEvents.timestamp), asc(trackingEvents.createdAt), asc(trackingEvents.id));
  }

  async createTrackingEvent(event: InsertTrackingEvent): Promise<TrackingEvent> {
    const [created] = await db.insert(trackingEvents).values(event).returning();
    return created!;
  }

  // Label operations (shared across all users)
  async getLabels(): Promise<Label[]> {
    return db.select().from(labels).orderBy(sql`${labels.name} collate "C"`, asc(labels.id));
  }

  async getLabel(id: string): Promise<Label | undefined> {
    const [label] = await db.select().from(labels).where(eq(labels.id, id));
    return label;
  }

  async createLabel(label: InsertLabel): Promise<Label> {
    const [created] = await db.insert(labels).values(label).returning();
    return created!;
  }

  async updateLabel(id: string, updates: Partial<Pick<Label, "name" | "color">>): Promise<Label | undefined> {
    const [updated] = await db.update(labels).set(updates).where(eq(labels.id, id)).returning();
    return updated;
  }

  async deleteLabel(id: string): Promise<void> {
    await db.delete(labels).where(eq(labels.id, id));
  }

  // Package-Label operations
  async getPackageLabels(packageId: string): Promise<Label[]> {
    const result = await db
      .select({ label: labels })
      .from(packageLabels)
      .innerJoin(labels, eq(packageLabels.labelId, labels.id))
      .where(eq(packageLabels.packageId, packageId))
      .orderBy(asc(packageLabels.id));
    return result.map(r => r.label);
  }

  async getAllPackageLabelsMap(): Promise<Record<string, Label[]>> {
    const result = await db
      .select({ packageId: packageLabels.packageId, label: labels })
      .from(packageLabels)
      .innerJoin(labels, eq(packageLabels.labelId, labels.id))
      .orderBy(asc(packageLabels.id));
    const map: Record<string, Label[]> = {};
    for (const row of result) (map[row.packageId] ??= []).push(row.label);
    return map;
  }

  async getPackageLabelsMapForIds(packageIds: string[]): Promise<Record<string, Label[]>> {
    if (packageIds.length === 0) return {};
    const result = await db
      .select({ packageId: packageLabels.packageId, label: labels })
      .from(packageLabels)
      .innerJoin(labels, eq(packageLabels.labelId, labels.id))
      .where(inArray(packageLabels.packageId, packageIds))
      .orderBy(asc(packageLabels.id));
    const map: Record<string, Label[]> = {};
    for (const row of result) (map[row.packageId] ??= []).push(row.label);
    return map;
  }

  async getAllPackageLabelMappings(): Promise<Record<string, string[]>> {
    const result = await db
      .select({ packageId: packageLabels.packageId, labelId: packageLabels.labelId })
      .from(packageLabels)
      .orderBy(asc(packageLabels.id));
    const mappings: Record<string, string[]> = {};
    for (const row of result) (mappings[row.packageId] ??= []).push(row.labelId);
    return mappings;
  }

  async addLabelToPackage(packageId: string, labelId: string): Promise<PackageLabel> {
    // A package carries a label once (audit A-TRK-07): adding it again returns the existing link.
    const [created] = await db.insert(packageLabels).values({ packageId, labelId }).onConflictDoNothing().returning();
    if (created) return created;
    const [existing] = await db.select().from(packageLabels)
      .where(and(eq(packageLabels.packageId, packageId), eq(packageLabels.labelId, labelId)));
    return existing!;
  }

  async removeLabelFromPackage(packageId: string, labelId: string): Promise<void> {
    await db
      .delete(packageLabels)
      .where(and(eq(packageLabels.packageId, packageId), eq(packageLabels.labelId, labelId)));
  }

  // Unassigned photo operations
  async getUnassignedPhotos(): Promise<UnassignedPhoto[]> {
    return db.select().from(unassignedPhotos).orderBy(desc(unassignedPhotos.createdAt), asc(unassignedPhotos.id));
  }

  async getUnassignedPhoto(id: string): Promise<UnassignedPhoto | undefined> {
    const [photo] = await db.select().from(unassignedPhotos).where(eq(unassignedPhotos.id, id));
    return photo;
  }

  async createUnassignedPhoto(photo: InsertUnassignedPhoto): Promise<UnassignedPhoto> {
    const [created] = await db.insert(unassignedPhotos).values(photo).returning();
    return created!;
  }

  async updateUnassignedPhoto(id: string, updates: Partial<Pick<UnassignedPhoto, "notes">>): Promise<UnassignedPhoto | undefined> {
    const [updated] = await db.update(unassignedPhotos).set(updates).where(eq(unassignedPhotos.id, id)).returning();
    return updated;
  }

  async deleteUnassignedPhoto(id: string): Promise<void> {
    await db.delete(unassignedPhotos).where(eq(unassignedPhotos.id, id));
  }

  /**
   * Moves an unassigned photo onto a package in one transaction with both rows locked, and audits it
   * (audit A-TRK-23; the same steps the app's MCP tool took).
   */
  async assignUnassignedPhoto(photoId: string, packageId: string, actorId: string, details: (pkg: Package, count: number) => string, ipAddress?: string) {
    return db.transaction(async (tx) => {
      const [photo] = await tx.select().from(unassignedPhotos).where(eq(unassignedPhotos.id, photoId)).for("update");
      if (!photo) return { error: "photo" as const };
      const [pkg] = await tx.select().from(packages).where(eq(packages.id, packageId)).for("update");
      if (!pkg) return { error: "package" as const };
      const current = pkg.photos || [];
      const assigned = current.includes(photo.photoUrl) ? current : [...current, photo.photoUrl];
      await tx.update(packages).set({ photos: assigned, lastUpdated: new Date() }).where(eq(packages.id, pkg.id));
      await tx.delete(unassignedPhotos).where(eq(unassignedPhotos.id, photo.id));
      await tx.insert(auditLogs).values({ userId: actorId, action: "add_photo", entityType: "package", entityId: pkg.id, details: details(pkg, assigned.length), ipAddress });
      return { pkg: { ...pkg, photos: assigned }, photo };
    });
  }

  // Audit log operations
  async getAuditLogs(filters: AuditLogFilters = {}): Promise<AuditLog[]> {
    const { actions, userId, startDate, endDate, search, limit = 200 } = filters;
    const conditions: SQL[] = [];

    if (actions && actions.length > 0) conditions.push(inArray(auditLogs.action, actions));
    if (userId) conditions.push(eq(auditLogs.userId, userId));
    if (startDate) conditions.push(gte(auditLogs.createdAt, startDate));
    if (endDate) conditions.push(lte(auditLogs.createdAt, endDate));
    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      const searchCondition = or(
        ilike(auditLogs.details, term),
        ilike(auditLogs.entityType, term),
        ilike(auditLogs.entityId, term),
      );
      if (searchCondition) conditions.push(searchCondition);
    }

    return db
      .select()
      .from(auditLogs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(Math.min(limit, 1000));
  }

  async createAuditLog(log: InsertAuditLog): Promise<AuditLog> {
    const [created] = await db.insert(auditLogs).values(log).returning();
    return created!;
  }

  // App settings operations
  async getAppSettings(): Promise<AppSettings> {
    const [settings] = await db.select().from(appSettings).where(eq(appSettings.id, 'default'));
    if (!settings) {
      // Create default settings if they don't exist
      await db.insert(appSettings).values({ id: 'default', slackNotificationsEnabled: true }).onConflictDoNothing();
      const [created] = await db.select().from(appSettings).where(eq(appSettings.id, 'default'));
      return created!;
    }
    return settings;
  }

  async updateAppSettings(updates: Partial<AppSettings>): Promise<AppSettings> {
    await this.getAppSettings();
    const [updated] = await db
      .update(appSettings)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(appSettings.id, 'default'))
      .returning();
    return updated!;
  }
}

export const storage = new DatabaseStorage();
