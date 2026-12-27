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
import { activityFilter, atHandoff } from './activity';
import { isReturnName } from './review-evidence';
import { db } from "./db";
import { getTableColumns, eq, ne, desc, asc, and, inArray, gte, lte, ilike, or, sql, type SQL } from "drizzle-orm";

// Show technician instructions, not the templates Purchasing used to put in Notes.
// Require a linked source and an exact match. Keep the original data and any edits,
// including a technician's instruction appended to an old order reference.
const packageColumns = {
  ...getTableColumns(packages),
  description: sql<string | null>`case
    when packages.description is null then null
    when packages.description like '% order%' and exists (
      select 1 from purchasing.shipments s join purchasing.orders o on o.id = s.order_id
      where s.package_id = packages.id and packages.description =
        o.vendor || ' order' || coalesce(' ' || nullif(o.vendor_order_number, ''), '')
    ) then null
    when packages.description like 'Return to %' and exists (
      select 1 from purchasing.returns r where r.package_id = packages.id and packages.description =
        'Return to ' || coalesce(r.vendor, 'the vendor') || coalesce(' · RMA ' || nullif(r.rma_number, ''), '')
    ) then null
    when packages.description like '% shipment' and exists (
      select 1 from purchasing.native_returns n where n.package_id = packages.id
        and packages.description = (n.details->>'purpose') || ' shipment'
    ) then null
    else packages.description end`,
};

// Keep the partial search on the processed screen and the assistant feed in sync.
export function packageSearch(search: string) {
  const pattern = `%${search}%`;
  return or(
    ilike(packages.trackingNumber, pattern),
    ilike(packages.name, pattern),
    ilike(packages.carrier, pattern),
    ilike(packages.poNumber, pattern),
  );
}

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

// Legacy packages can have several links. Preserve the first in the previous
// display order, and use the same choice for every list, detail and filter.
function visiblePackageLabels(packageIds?: string[]) {
  return db.selectDistinctOn([packageLabels.packageId], {
    packageId: packageLabels.packageId,
    labelId: packageLabels.labelId,
  }).from(packageLabels)
    .where(packageIds ? inArray(packageLabels.packageId, packageIds) : undefined)
    .orderBy(asc(packageLabels.packageId), asc(packageLabels.id));
}

type PackageLabelChange =
  | { kind: 'add' | 'remove'; userId: string; details: string; ipAddress?: string }
  | { kind: 'automatic'; repairFrom?: string };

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
    return db.select(packageColumns).from(packages).where(opts.includeReturns ? undefined : notReturn).orderBy(desc(packages.createdAt), asc(packages.id));
  }

  async getActivePackages(): Promise<Package[]> {
    return db
      .select(packageColumns)
      .from(packages)
      .where(and(ne(packages.status, 'processed'), notReturn))
      .orderBy(desc(packages.createdAt), asc(packages.id));
  }

  /** Serialize retries and commit the classification and its package audit together.
   * Changing the flag does not change carrier state or trigger the delivery listener. */
  async setPackageReturn(id: string, isReturn: boolean, actor: string, source: { kind: 'mcp' } | { kind: 'app'; ipAddress?: string }): Promise<Package | undefined> {
    return db.transaction(async tx => {
      const [pkg] = await tx.select(packageColumns).from(packages).where(eq(packages.id, id)).for('update');
      if (!pkg || pkg.isReturn === isReturn) return pkg;
      const [updated] = await tx.update(packages).set({ isReturn, lastUpdated: new Date() })
        .where(eq(packages.id, id)).returning(packageColumns);
      const action = isReturn ? 'Marked as a return' : 'No longer a return';
      await tx.insert(auditLogs).values({
        userId: actor, action: 'update', entityType: 'package', entityId: id,
        details: atHandoff(pkg, source.kind === 'app' ? `${action}: ${pkg.trackingNumber}` : `MCP: ${action}`),
        ipAddress: source.kind === 'app' ? source.ipAddress : undefined,
      });
      return updated;
    });
  }

  /** ProTrack's Returns tab: every return package, newest first. */
  async getReturnPackages(): Promise<Package[]> {
    return db.select(packageColumns).from(packages).where(eq(packages.isReturn, true)).orderBy(desc(packages.createdAt), asc(packages.id));
  }

  async getProcessedPackagesPage(filters: ProcessedPackageFilters): Promise<{ packages: Package[]; total: number }> {
    const conditions: SQL[] = [eq(packages.status, 'processed'), notReturn];

    if (filters.search) {
      const searchCondition = packageSearch(filters.search);
      if (searchCondition) conditions.push(searchCondition);
    }

    if (filters.carrier) {
      conditions.push(eq(packages.carrier, filters.carrier));
    }

    if (filters.labelId) {
      const visible = visiblePackageLabels().as('visible');
      const packagesWithLabel = db.select({ packageId: visible.packageId })
        .from(visible).where(eq(visible.labelId, filters.labelId));
      conditions.push(inArray(packages.id, packagesWithLabel));
    }

    const whereClause = and(...conditions);
    const [page, countRows] = await Promise.all([
      db
        .select(packageColumns)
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
    const [pkg] = await db.select(packageColumns).from(packages).where(eq(packages.id, id));
    return pkg;
  }

  async createPackage(pkg: InsertPackage): Promise<Package | undefined> {
    // One package per tracking number (unique index): if another scan or person created it first, return that one.
    const [created] = await db
      .insert(packages)
      .values({ ...pkg, isReturn: pkg.isReturn ?? isReturnName(pkg.name) })
      .onConflictDoNothing()
      .returning(packageColumns);

    if (!created) {
      // Permanently removed shipments intentionally have no existing row.
      return this.getPackageByTrackingNumber(pkg.trackingNumber);
    }
    return created;
  }

  async updatePackage(id: string, updates: Partial<Package>, expected?: Pick<Package, 'status'|'isArchived'|'trackingNumber'|'carrier'> & Partial<Pick<Package,'name'>>): Promise<Package | undefined> {
    const [updated] = await db
      .update(packages)
      .set({ ...(isReturnName(updates.name) ? { isReturn: true } : {}), ...updates, lastUpdated: new Date() })
      .where(and(eq(packages.id, id), expected ? and(
        updates.name !== undefined && 'name' in expected ? sql`${packages.name} is not distinct from ${expected.name} and ${packages.nameManuallyEdited} is not true` : undefined,
        eq(packages.status, expected.status),
        eq(packages.trackingNumber, expected.trackingNumber),
        eq(packages.carrier, expected.carrier),
        sql`${packages.isArchived} is not distinct from ${expected.isArchived}`,
      ) : undefined))
      .returning(packageColumns);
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
      .returning(packageColumns);
    return updated;
  }

  /** Removes one photo in a single statement (audit A-TRK-23). */
  async removePackagePhoto(id: string, photoUrl: string): Promise<Package | undefined> {
    const [updated] = await db
      .update(packages)
      .set({ photos: sql`array_remove(coalesce(${packages.photos}, '{}'::text[]), ${photoUrl})`, lastUpdated: new Date() })
      .where(eq(packages.id, id))
      .returning(packageColumns);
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
      .select(packageColumns)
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
    return (await this.getPackageLabelsMapForIds([packageId]))[packageId] ?? [];
  }

  async getAllPackageLabelsMap(): Promise<Record<string, Label[]>> {
    return this.getPackageLabelsMapForIds();
  }

  async getPackageLabelsMapForIds(packageIds?: string[]): Promise<Record<string, Label[]>> {
    if (packageIds?.length === 0) return {};
    const visible = visiblePackageLabels(packageIds).as('visible');
    const rows = await db.select({ packageId: visible.packageId, label: labels })
      .from(visible).innerJoin(labels, eq(visible.labelId, labels.id));
    return Object.fromEntries(rows.map(row => [row.packageId, [row.label]]));
  }

  async getAllPackageLabelMappings(): Promise<Record<string, string[]>> {
    const rows = await visiblePackageLabels();
    return Object.fromEntries(rows.map(row => [row.packageId, [row.labelId]]));
  }

  async changePackageLabel(packageId: string, labelId: string, change: PackageLabelChange): Promise<PackageLabel | undefined> {
    return db.transaction(async tx => {
      // Lock the package itself so even two first assignments serialize across scans, UI and MCP.
      const [pkg] = await tx.select({ id: packages.id }).from(packages).where(eq(packages.id, packageId)).for('update');
      if (!pkg) return;
      const links = eq(packageLabels.packageId, packageId);
      const [current, extra] = await tx.select().from(packageLabels).where(links).orderBy(asc(packageLabels.id)).limit(2);

      if (change.kind === 'automatic') {
        if (current && (current.labelId !== change.repairFrom || extra)) return;
        // Respect an explicit choice, including a user who cleared the label.
        const [edited] = await tx.select({ id: auditLogs.id }).from(auditLogs).where(and(
          eq(auditLogs.entityType, 'package'), eq(auditLogs.entityId, packageId),
          inArray(auditLogs.action, ['add_label', 'remove_label']),
        )).limit(1);
        if (edited) return;
        if (current) {
          const [repaired] = await tx.update(packageLabels).set({ labelId }).where(links).returning();
          return repaired;
        }
      } else {
        if (change.kind === 'add' && current) return current.labelId === labelId ? current : undefined;
        if (change.kind === 'remove' && current?.labelId !== labelId) return;
        await tx.insert(auditLogs).values({
          userId: change.userId, action: change.kind === 'add' ? 'add_label' : 'remove_label',
          entityType: 'package', entityId: packageId, details: change.details, ipAddress: change.ipAddress,
        });
        if (change.kind === 'remove') {
          // Clearing the displayed label must not reveal a second legacy link.
          await tx.delete(packageLabels).where(links);
          return current;
        }
      }
      const [created] = await tx.insert(packageLabels).values({ packageId, labelId }).returning();
      return created;
    });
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
  async getAuditLogs(filters: AuditLogFilters = {}) {
    const { actions, userId, startDate, endDate, search, limit = 200 } = filters;
    const conditions: SQL[] = [];

    const actionFilter = actions?.length ? activityFilter(actions) : undefined;
    if (actionFilter) conditions.push(actionFilter);
    if (userId) conditions.push(eq(auditLogs.userId, userId));
    if (startDate) conditions.push(gte(auditLogs.createdAt, startDate));
    if (endDate) conditions.push(lte(auditLogs.createdAt, endDate));
    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      const searchCondition = or(
        ilike(auditLogs.details, term),
        ilike(auditLogs.action, term),
        ilike(packages.name, term),
        ilike(packages.trackingNumber, term),
        ilike(sql`concat_ws(' ', ${users.firstName}, ${users.lastName})`, term),
        ilike(auditLogs.entityType, term),
        ilike(auditLogs.entityId, term),
      );
      if (searchCondition) conditions.push(searchCondition);
    }

    return db
      .select({ log: auditLogs, packageName: packages.name, trackingNumber: packages.trackingNumber, firstName: users.firstName, lastName: users.lastName, userEmail: users.email })
      .from(auditLogs)
      .leftJoin(packages, and(eq(auditLogs.entityType, 'package'), eq(auditLogs.entityId, packages.id)))
      .leftJoin(users, eq(auditLogs.userId, users.id))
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
