// ProTrack (the Replit "ProTrack" package tracker) tables, ported from its shared/schema.ts into the `protrack`
// schema with the app's table and column names (plan §8: production data is copied across in Phase 6).
// Changes for ProTech OS:
//  - users.core_user_id links the app's user row (scan settings, Gmail connection) to the ProTech OS person
//    who signs in (D-07). The password hash, profile image, Amazon cookie and UniFi columns are gone: ProTech OS
//    login replaces the app's own, and the Amazon cookie sync and UniFi automation were never reachable
//    (audit A-TRK-12, A-TRK-20). Gmail tokens are stored sealed (AES-GCM, server/lib/seal.ts), never in plain text.
//  - No table is cascade-deleted with a user (audit A-TRK-04): packages, labels, photos and audit rows keep their
//    creator, and the database refuses to delete a user who still owns them.
//  - One package per tracking number (audit A-TRK-07; blank numbers excepted) and one link per package/label,
//    plus the indexes from audit A-TRK-17.
//  - gmail_oauth_states holds the one-time "Connect Gmail" state (the app kept it in memory).
//  - scan_state replaces the app's in-memory scan lock and cadence (audit A-TRK-07): one row per user, a lease
//    so two scans never run at once for the same mailbox, and when the last scan started (start-to-start timing).
//  - Dropped tables: sessions, mcp_credentials, mcp_activity (ProTech OS login and bot tokens), push_subscriptions
//    (ProTech OS notifications push to phones, D-16), unifi_automation (unused).
import { sql, relations } from "drizzle-orm";
import { pgSchema, index, timestamp, varchar, text, boolean, uuid, uniqueIndex } from "drizzle-orm/pg-core";

export const protrackSchema = pgSchema("protrack");
const pgTable = protrackSchema.table;

// User roles (the app's two roles; in ProTech OS they come from the ProTrack level: manage → admin, else technician)
export const userRoleEnum = ['admin', 'technician'] as const;
export type UserRole = typeof userRoleEnum[number];

export const scanIntervalEnum = ['manual', '15min', '30min', '1hour', '6hours', 'daily'] as const;
export type ScanInterval = typeof scanIntervalEnum[number];

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  coreUserId: uuid("core_user_id").unique(),
  email: varchar("email").unique(),
  firstName: varchar("first_name"),
  lastName: varchar("last_name"),
  role: varchar("role").default('technician').$type<UserRole>(),
  emailScanEnabled: boolean("email_scan_enabled").default(false),
  emailScanInterval: varchar("email_scan_interval").default('manual').$type<ScanInterval>(),
  lastEmailScan: timestamp("last_email_scan"),
  /** Sealed (server/lib/seal.ts). */
  gmailAccessToken: text("gmail_access_token"),
  /** Sealed (server/lib/seal.ts). */
  gmailRefreshToken: text("gmail_refresh_token"),
  gmailTokenExpiry: timestamp("gmail_token_expiry"),
  gmailEmail: varchar("gmail_email"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type UpsertUser = typeof users.$inferInsert;
export type User = typeof users.$inferSelect;

// Package carrier types
export const carrierEnum = ['fedex', 'ups', 'usps', 'amazon', 'other'] as const;
export type Carrier = typeof carrierEnum[number];

// Package status types
export const packageStatusEnum = ['pending', 'in_transit', 'out_for_delivery', 'delivered', 'picked_up', 'processed', 'exception', 'unknown', 'canceled'] as const;
export type PackageStatus = typeof packageStatusEnum[number];

// Processed location options
export const processedLocationPresets = ['locker', 'on_site', 'van', "Ben's House"] as const;
export type ProcessedLocationPreset = typeof processedLocationPresets[number];
export type ProcessedLocation = string;

export const packages = pgTable("packages", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: 'restrict' }),
  trackingNumber: varchar("tracking_number").notNull(),
  carrier: varchar("carrier").notNull().$type<Carrier>(),
  name: varchar("name"),
  description: text("description"),
  status: varchar("status").notNull().default('pending').$type<PackageStatus>(),
  estimatedDelivery: timestamp("estimated_delivery"),
  actualDelivery: timestamp("actual_delivery"),
  currentLocation: varchar("current_location"),
  fromEmail: boolean("from_email").default(false),
  emailSubject: varchar("email_subject"),
  amazonOrderRef: text("amazon_order_ref"),
  amazonShipmentHash: text("amazon_shipment_hash"),
  amazonPackageRef: text("amazon_package_ref"),
  amazonTrackingUrl: text("amazon_tracking_url"),
  poNumber: varchar("po_number"),
  deliveryLocation: varchar("delivery_location"),
  nameManuallyEdited: boolean("name_manually_edited").default(false),
  photos: text("photos").array().default(sql`'{}'::text[]`),
  isArchived: boolean("is_archived").default(false),
  processedLocation: varchar("processed_location").$type<ProcessedLocation>(),
  processedBy: varchar("processed_by").references(() => users.id, { onDelete: 'set null' }),
  // ProTech OS (Ben, Dec 13): a return going back to a vendor (outbound). Kept out of the receiving feed (lists,
  // counts, Today, delivery notifications) and shown on ProTrack's Returns tab; linked from purchasing.returns.package_id.
  isReturn: boolean("is_return").notNull().default(false),
  lastUpdated: timestamp("last_updated").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  // A-TRK-07: one package per tracking number (a cleared number is blank and may repeat).
  uniqueIndex("packages_tracking_number_unique").on(t.trackingNumber).where(sql`${t.trackingNumber} <> ''`),
  uniqueIndex("packages_amazon_box_unique").on(t.amazonOrderRef, t.amazonShipmentHash, sql`coalesce(${t.amazonPackageRef}, '')`).where(sql`${t.amazonShipmentHash} IS NOT NULL`),
  index("packages_status_idx").on(t.status),
  index("packages_is_archived_idx").on(t.isArchived),
  index("packages_created_at_idx").on(t.createdAt),
]);

export const trackingEvents = pgTable("tracking_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  packageId: varchar("package_id").notNull().references(() => packages.id, { onDelete: 'cascade' }),
  status: varchar("status").notNull().$type<PackageStatus>(),
  location: varchar("location"),
  latitude: varchar("latitude"),
  longitude: varchar("longitude"),
  description: text("description"),
  timestamp: timestamp("timestamp").notNull().defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [index("tracking_events_package_idx").on(t.packageId)]);

export const labels = pgTable("labels", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: 'restrict' }),
  name: varchar("name").notNull(),
  color: varchar("color").notNull().default('#6366f1'),
  createdAt: timestamp("created_at").defaultNow(),
});

export const packageLabels = pgTable("package_labels", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  packageId: varchar("package_id").notNull().references(() => packages.id, { onDelete: 'cascade' }),
  labelId: varchar("label_id").notNull().references(() => labels.id, { onDelete: 'cascade' }),
}, (t) => [
  uniqueIndex("package_labels_package_label_unique").on(t.packageId, t.labelId),
  index("package_labels_label_idx").on(t.labelId),
]);

export const unassignedPhotos = pgTable("unassigned_photos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: 'restrict' }),
  photoUrl: text("photo_url").notNull(),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [index("unassigned_photos_created_at_idx").on(t.createdAt)]);

export const auditActionEnum = ['create', 'update', 'rename', 'edit_tracking', 'edit_location', 'edit_status', 'delete', 'archive', 'unarchive', 'process', 'cancel', 'restore', 'add_photo', 'remove_photo', 'add_label', 'remove_label', 'bulk_archive', 'bulk_delete', 'bulk_process', 'bulk_unarchive', 'email_scan', 'refresh', 'gmail_connect', 'gmail_disconnect', 'settings_update', 'login'] as const;
export type AuditAction = typeof auditActionEnum[number];

export interface AuditLogFilters {
  actions?: AuditAction[];
  userId?: string;
  startDate?: Date;
  endDate?: Date;
  search?: string;
  limit?: number;
}

export const auditLogs = pgTable("audit_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: 'restrict' }),
  action: varchar("action").notNull().$type<AuditAction>(),
  entityType: varchar("entity_type").notNull(),
  entityId: varchar("entity_id"),
  details: text("details"),
  ipAddress: varchar("ip_address"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [index("IDX_audit_logs_user").on(table.userId), index("IDX_audit_logs_created").on(table.createdAt)]);

export const usersRelations = relations(users, ({ many }) => ({
  packages: many(packages),
  labels: many(labels),
}));

export const packagesRelations = relations(packages, ({ one, many }) => ({
  user: one(users, { fields: [packages.userId], references: [users.id] }),
  trackingEvents: many(trackingEvents),
  packageLabels: many(packageLabels),
}));

export const trackingEventsRelations = relations(trackingEvents, ({ one }) => ({
  package: one(packages, { fields: [trackingEvents.packageId], references: [packages.id] }),
}));

export const labelsRelations = relations(labels, ({ one, many }) => ({
  user: one(users, { fields: [labels.userId], references: [users.id] }),
  packageLabels: many(packageLabels),
}));

export const packageLabelsRelations = relations(packageLabels, ({ one }) => ({
  package: one(packages, { fields: [packageLabels.packageId], references: [packages.id] }),
  label: one(labels, { fields: [packageLabels.labelId], references: [labels.id] }),
}));

// App settings (single row "default"). The slack_* switches now control the matching ProTech OS notifications
// (D-16); the column names are kept for the data copy.
export const appSettings = pgTable("app_settings", {
  id: varchar("id").primaryKey().default('default'),
  slackNotificationsEnabled: boolean("slack_notifications_enabled").default(true),
  slackOutForDeliveryNotifications: boolean("slack_out_for_delivery_notifications").default(true),
  slackDeliveredNotifications: boolean("slack_delivered_notifications").default(true),
  slackPickupNotifications: boolean("slack_pickup_notifications").default(true),
  slackArchiveNotifications: boolean("slack_archive_notifications").default(true),
  slackPhotoNotifications: boolean("slack_photo_notifications").default(true),
  slackProcessedNotifications: boolean("slack_processed_notifications").default(true),
  slackNewPackageNotifications: boolean("slack_new_package_notifications").default(true),
  photoRequiredForProcessing: boolean("photo_required_for_processing").default(true),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type AppSettings = typeof appSettings.$inferSelect;

// ProTech OS: the scan lock and cadence per user (audit A-TRK-07; replaces the app's in-memory runner).
export const scanState = pgTable("scan_state", {
  userId: varchar("user_id").primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  /** A scan holds the lock until this time (a lease, so a stopped server cannot hold it for ever). */
  lockedUntil: timestamp("locked_until"),
  lockedBy: varchar("locked_by"),
  phase: varchar("phase"),
  lastStartedAt: timestamp("last_started_at"),
  /** A scan asked for outside the schedule (bot scan_email); the next job run starts it. */
  requestedAt: timestamp("requested_at"),
});

// ProTech OS: the one-time "Connect Gmail" state (5 minutes), in Postgres instead of the app's in-memory map so the
// Google callback works on any server.
export const gmailOauthStates = pgTable("gmail_oauth_states", {
  stateHash: varchar("state_hash").primaryKey(),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: 'cascade' }),
  redirectUri: text("redirect_uri").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
});

export type InsertPackage = typeof packages.$inferInsert;
export type Package = typeof packages.$inferSelect;
export type InsertTrackingEvent = typeof trackingEvents.$inferInsert;
export type TrackingEvent = typeof trackingEvents.$inferSelect;
export type InsertLabel = typeof labels.$inferInsert;
export type Label = typeof labels.$inferSelect;
export type InsertPackageLabel = typeof packageLabels.$inferInsert;
export type PackageLabel = typeof packageLabels.$inferSelect;
export type InsertUnassignedPhoto = typeof unassignedPhotos.$inferInsert;
export type UnassignedPhoto = typeof unassignedPhotos.$inferSelect;
export type InsertAuditLog = typeof auditLogs.$inferInsert;
export type AuditLog = typeof auditLogs.$inferSelect;

export type PackageWithEvents = Package & { trackingEvents: TrackingEvent[] };
export type PackageWithLabels = Package & { labels: Label[] };
