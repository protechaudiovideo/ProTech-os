import { sql } from "drizzle-orm";
import { pgSchema, text, varchar, integer, boolean, timestamp, decimal, json, uniqueIndex, index } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// ProTech Inventory tables, ported from the Replit app's shared/schema.ts into the `inventory` schema.
// The users, MCP-token and OAuth tables are kept only so existing records can be copied over (plan §8);
// people sign in to ProTech OS and bots use ProTech OS bot tokens. Audit logs hold the ProTech OS user id.
export const inventorySchema = pgSchema("inventory");
const pgTable = inventorySchema.table;
const pgEnum = inventorySchema.enum.bind(inventorySchema) as typeof inventorySchema.enum;

// Enums
export const userRoleEnum = pgEnum("user_role", ["admin", "technician", "viewer"]);
export const locationTypeEnum = pgEnum("location_type", ["van", "packout", "warehouse"]);
export const itemCategoryEnum = pgEnum("item_category", ["device", "equipment", "consumable", "wire"]);
export const consumableStatusEnum = pgEnum("consumable_status", ["filled", "good", "mid", "low", "empty", "ordered"]);
export const itemConditionEnum = pgEnum("item_condition", ["brand_new", "new_opened", "used"]);
export const projectStatusEnum = pgEnum("project_status", ["inventory", "locker", "van", "on_site"]);
export const sundryTrackingModeEnum = pgEnum("sundry_tracking_mode", ["status", "quantity"]);

// Users table
export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: userRoleEnum("role").notNull().default("technician"),
  isDisabled: boolean("is_disabled").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  lastLoginAt: timestamp("last_login_at"),
  resetToken: text("reset_token"),
  resetTokenExpiry: timestamp("reset_token_expiry"),
});

// MCP credentials are user-bound, revocable, and never stored in plaintext.
export const mcpTokens = pgTable("mcp_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
  revokedAt: timestamp("revoked_at"),
  // Nullable for all legacy/manual tokens. Stable across OAuth access rotation.
  oauthGrantId: varchar("oauth_grant_id"),
});

// OAuth is additive: existing MCP credentials and inventory are unchanged.
export const oauthClients = pgTable("oauth_clients", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  redirectUris: json("redirect_uris").$type<string[]>().notNull(),
  tokenEndpointAuthMethod: text("token_endpoint_auth_method").notNull(),
  secretHash: text("secret_hash"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const oauthCodes = pgTable("oauth_codes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  codeHash: text("code_hash").notNull().unique(),
  clientId: varchar("client_id").notNull().references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope").notNull(),
  resource: text("resource").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const oauthGrants = pgTable("oauth_grants", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  clientId: varchar("client_id").notNull().references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  accessTokenId: varchar("access_token_id").notNull().references(() => mcpTokens.id, { onDelete: "cascade" }),
  scope: text("scope").notNull(),
  resource: text("resource").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const oauthRefreshTokens = pgTable("oauth_refresh_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  tokenHash: text("token_hash").notNull().unique(),
  grantId: varchar("grant_id").notNull().references(() => oauthGrants.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// App Settings table (singleton)
export const appSettings = pgTable("app_settings", {
  id: integer("id").primaryKey().default(1),
  allowedEmailDomain: text("allowed_email_domain"),
  lockTimeoutSeconds: integer("lock_timeout_seconds").notNull().default(90),
  slackWebhookUrl: text("slack_webhook_url"),
  slackEnabled: boolean("slack_enabled").notNull().default(false),
  slackChannelName: text("slack_channel_name"),
  iconColor: text("icon_color"),
  smsEnabled: boolean("sms_enabled").notNull().default(false),
  clicksendUsername: text("clicksend_username"),
  clicksendApiKey: text("clicksend_api_key"),
  clicksendNumber: text("clicksend_number"),
});

// SMS Approved Numbers table
export const smsApprovedNumbers = pgTable("sms_approved_numbers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  phone: text("phone").notNull().unique(),
  label: text("label"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Voice Aliases table (CSV-uploaded name mappings for voice/SMS recognition)
export const voiceAliases = pgTable("voice_aliases", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  spokenName: text("spoken_name").notNull(),
  canonicalName: text("canonical_name").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// SMS Logs table
export const smsLogs = pgTable("sms_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  messageId: text("message_id").unique(),
  senderPhone: text("sender_phone").notNull(),
  messageBody: text("message_body"),
  status: text("status").notNull().default("rejected"),
  rejectionReason: text("rejection_reason"),
  parsedIntent: json("parsed_intent"),
  result: json("result"),
  auditLogId: varchar("audit_log_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Locations table
export const locations = pgTable("locations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  type: text("type").notNull().default("warehouse"),
  name: text("name").notNull(),
  slug: text("slug"),
  iconColor: text("icon_color"),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Folders table (supports nesting)
export const folders = pgTable("folders", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  locationId: varchar("location_id").notNull().references(() => locations.id, { onDelete: "cascade" }),
  parentFolderId: varchar("parent_folder_id"),
  name: text("name").notNull(),
  slug: text("slug"),
  icon: text("icon"),
  iconColor: text("icon_color"),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Folder Groups table (visual sections within folders)
export const folderGroups = pgTable("folder_groups", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  folderId: varchar("folder_id").notNull().references(() => folders.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
}, (table) => [
  uniqueIndex("idx_folder_groups_folder_name").on(table.folderId, table.name),
]);

// Folder Sections table (header dividers within folders - different from groups)
export const folderSections = pgTable("folder_sections", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  folderId: varchar("folder_id").notNull().references(() => folders.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
});

// Items table
export const items = pgTable("items", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  folderId: varchar("folder_id").notNull().references(() => folders.id, { onDelete: "cascade" }),
  groupId: varchar("group_id").references(() => folderGroups.id, { onDelete: "set null" }),
  originFolderId: text("origin_folder_id"),
  name: text("name").notNull(),
  category: itemCategoryEnum("category").notNull(),
  quantity: integer("quantity").default(0),
  lowStockThreshold: integer("low_stock_threshold"),
  lowStockLengthFt: decimal("low_stock_length_ft", { precision: 10, scale: 2 }),
  wireLengthFt: decimal("wire_length_ft", { precision: 10, scale: 2 }),
  consumableStatus: consumableStatusEnum("consumable_status"),
  wireNotes: text("wire_notes"),
  cost: decimal("cost", { precision: 10, scale: 2 }),
  salePrice: decimal("sale_price", { precision: 10, scale: 2 }),
  tags: text("tags").array(),
  imageUrl: text("image_url"),
  barcode: text("barcode"),
  groupName: text("group_name"),
  variantLabel: text("variant_label"),
  condition: itemConditionEnum("condition"),
  isOrdered: boolean("is_ordered").default(false),
  lowStockDismissed: boolean("low_stock_dismissed").default(false),
  sourceItemId: varchar("source_item_id"),
  projectStatus: projectStatusEnum("project_status"),
  sundryTrackingMode: sundryTrackingModeEnum("sundry_tracking_mode").default("status"),
  sortOrder: integer("sort_order").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("idx_items_source_item_id").on(table.sourceItemId).where(sql`${table.sourceItemId} IS NOT NULL`),
]);

// Audit Logs table
export const auditLogs = pgTable("audit_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id"), // ProTech OS user id (core.users)
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: varchar("entity_id"),
  entityName: text("entity_name"),
  locationPath: text("location_path"),
  beforeValues: json("before_values"),
  afterValues: json("after_values"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Permanent deduplication keys: never cascade these records with inventory.
export const projectInventoryDeductions = pgTable("project_inventory_deductions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectItemId: text("project_item_id").notNull(),
  deductCycle: integer("deduct_cycle").notNull().default(1),
  projectId: text("project_id").notNull().default(""),
  projectName: text("project_name").notNull().default(""),
  itemName: text("item_name").notNull().default(""),
  modelPartSku: text("model_part_sku").notNull().default(""),
  fromStatus: text("from_status").notNull(),
  toStatus: text("to_status").notNull(),
  requestedQty: integer("requested_qty").notNull(),
  inventoryItemId: varchar("inventory_item_id"),
  qtyBefore: integer("qty_before"),
  qtyAfter: integer("qty_after"),
  result: text("result").$type<"applied" | "needs_match" | "needs_review" | "ignored">().notNull(),
  reason: text("reason").notNull().default(""),
  actorName: text("actor_name").notNull().default(""),
  sourceEventId: text("source_event_id").notNull().default(""),
  attempts: integer("attempts").notNull().default(0),
  restoredQty: integer("restored_qty"),
  restoredAt: timestamp("restored_at"),
  restoreEventId: text("restore_event_id").unique(),
  restoreAuditId: varchar("restore_audit_id"),
  // Includes no-op revert deliveries so an old event cannot restore a later cycle.
  restoreEventIds: json("restore_event_ids").$type<string[]>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("idx_project_inventory_deductions_item_cycle").on(table.projectItemId, table.deductCycle),
]);

export const projectItemInventoryLinks = pgTable("project_item_inventory_links", {
  projectItemId: text("project_item_id").primaryKey(),
  inventoryItemId: varchar("inventory_item_id").notNull(),
  setBy: text("set_by").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const projectDeductionFlags = pgTable("project_deduction_flags", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectItemId: text("project_item_id").notNull(),
  kind: text("kind").$type<"revert" | "reserved_conflict">().notNull().default("revert"),
  ledgerId: varchar("ledger_id"),
  sourceEventId: text("source_event_id").notNull().unique(),
  fromStatus: text("from_status").notNull(),
  toStatus: text("to_status").notNull(),
  actorName: text("actor_name").notNull().default(""),
  details: json("details").$type<Record<string, unknown>>().notNull().default(sql`'{}'::json`),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at"),
}, (table) => [
  uniqueIndex("idx_project_deduction_flags_one_open_revert").on(table.projectItemId)
    .where(sql`${table.kind} = 'revert' AND ${table.resolvedAt} IS NULL`),
  uniqueIndex("idx_project_deduction_flags_one_open_reserved_conflict").on(table.projectItemId)
    .where(sql`${table.kind} = 'reserved_conflict' AND ${table.resolvedAt} IS NULL`),
]);

export const alertOutbox = pgTable("alert_outbox", {
  flagId: varchar("flag_id").primaryKey(),
  payload: text("payload").notNull(),
  status: text("status").$type<"queued" | "sending" | "sent" | "failed">().notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lastError: text("last_error"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_alert_outbox_due").on(table.nextAttemptAt)
    .where(sql`${table.status} IN ('queued', 'sending')`),
]);

// Relations
export const usersRelations = relations(users, ({ many }) => ({
  auditLogs: many(auditLogs),
}));

export const locationsRelations = relations(locations, ({ many }) => ({
  folders: many(folders),
}));

export const foldersRelations = relations(folders, ({ one, many }) => ({
  location: one(locations, {
    fields: [folders.locationId],
    references: [locations.id],
  }),
  parentFolder: one(folders, {
    fields: [folders.parentFolderId],
    references: [folders.id],
    relationName: "folderChildren",
  }),
  childFolders: many(folders, { relationName: "folderChildren" }),
  items: many(items),
  groups: many(folderGroups),
  sections: many(folderSections),
}));

export const folderGroupsRelations = relations(folderGroups, ({ one, many }) => ({
  folder: one(folders, {
    fields: [folderGroups.folderId],
    references: [folders.id],
  }),
  items: many(items),
}));

export const folderSectionsRelations = relations(folderSections, ({ one }) => ({
  folder: one(folders, {
    fields: [folderSections.folderId],
    references: [folders.id],
  }),
}));

export const itemsRelations = relations(items, ({ one }) => ({
  folder: one(folders, {
    fields: [items.folderId],
    references: [folders.id],
  }),
  group: one(folderGroups, {
    fields: [items.groupId],
    references: [folderGroups.id],
  }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  user: one(users, {
    fields: [auditLogs.userId],
    references: [users.id],
  }),
}));

// Insert Schemas
export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
  createdAt: true,
  lastLoginAt: true,
  resetToken: true,
  resetTokenExpiry: true,
});

export const insertLocationSchema = createInsertSchema(locations).omit({
  id: true,
});

export const insertFolderSchema = createInsertSchema(folders).omit({
  id: true,
});

export const insertFolderGroupSchema = createInsertSchema(folderGroups).omit({
  id: true,
});

export const insertFolderSectionSchema = createInsertSchema(folderSections).omit({
  id: true,
});

export const insertItemSchema = createInsertSchema(items).omit({
  id: true,
  updatedAt: true,
  createdAt: true,
});

export const insertAuditLogSchema = createInsertSchema(auditLogs).omit({
  id: true,
  createdAt: true,
});

export const updateAppSettingsSchema = createInsertSchema(appSettings).omit({
  id: true,
}).partial();

export const insertSmsApprovedNumberSchema = createInsertSchema(smsApprovedNumbers).omit({
  id: true,
  createdAt: true,
});

export const insertSmsLogSchema = createInsertSchema(smsLogs).omit({
  id: true,
  createdAt: true,
});

export const insertVoiceAliasSchema = createInsertSchema(voiceAliases).omit({
  id: true,
  createdAt: true,
});

// Auth Schemas
export const loginSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
});

export const signupSchema = z.object({
  name: z.string().min(1, "Full name is required"),
  email: z.string().email("Invalid email address"),
  password: z.string()
    .min(10, "Password must be at least 10 characters")
    .regex(/\d/, "Password must contain at least one number"),
  confirmPassword: z.string(),
}).refine((data) => data.password === data.confirmPassword, {
  message: "Passwords don't match",
  path: ["confirmPassword"],
});

export const createUserSchema = z.object({
  name: z.string().min(1, "Full name is required"),
  email: z.string().email("Invalid email address"),
  password: z.string()
    .min(10, "Password must be at least 10 characters")
    .regex(/\d/, "Password must contain at least one number"),
  role: z.enum(["admin", "technician", "viewer"]).default("technician"),
});

export const forgotPasswordSchema = z.object({
  email: z.string().email("Invalid email address"),
});

export const resetPasswordSchema = z.object({
  token: z.string(),
  password: z.string()
    .min(10, "Password must be at least 10 characters")
    .regex(/\d/, "Password must contain at least one number"),
  confirmPassword: z.string(),
}).refine((data) => data.password === data.confirmPassword, {
  message: "Passwords don't match",
  path: ["confirmPassword"],
});

// Batch Update Schema
export const batchUpdateItemsSchema = z.object({
  itemIds: z.array(z.string()).min(1, "At least one item is required"),
  updates: z.object({
    quantity: z.number().int().min(0).optional(),
    quantityDelta: z.number().int().optional(),
    consumableStatus: z.enum(["filled", "good", "mid", "low", "empty", "ordered"]).optional(),
    projectStatus: z.enum(["inventory", "locker", "van", "on_site"]).nullable().optional(),
    folderId: z.string().optional(),
  }),
});

export type BatchUpdateItems = z.infer<typeof batchUpdateItemsSchema>;

// Types
export type User = typeof users.$inferSelect;
export type InsertUser = z.infer<typeof insertUserSchema>;
export type Location = typeof locations.$inferSelect;
export type InsertLocation = z.infer<typeof insertLocationSchema>;
export type Folder = typeof folders.$inferSelect;
export type InsertFolder = z.infer<typeof insertFolderSchema>;
export type FolderGroup = typeof folderGroups.$inferSelect;
export type InsertFolderGroup = z.infer<typeof insertFolderGroupSchema>;
export type FolderSection = typeof folderSections.$inferSelect;
export type InsertFolderSection = z.infer<typeof insertFolderSectionSchema>;
export type Item = typeof items.$inferSelect;
export type InsertItem = z.infer<typeof insertItemSchema>;
export type AuditLog = typeof auditLogs.$inferSelect;
export type InsertAuditLog = z.infer<typeof insertAuditLogSchema>;
export type AppSettings = typeof appSettings.$inferSelect;
export type UpdateAppSettings = z.infer<typeof updateAppSettingsSchema>;
export type SmsApprovedNumber = typeof smsApprovedNumbers.$inferSelect;
export type InsertSmsApprovedNumber = z.infer<typeof insertSmsApprovedNumberSchema>;
export type SmsLog = typeof smsLogs.$inferSelect;
export type InsertSmsLog = z.infer<typeof insertSmsLogSchema>;
export type VoiceAlias = typeof voiceAliases.$inferSelect;
export type InsertVoiceAlias = z.infer<typeof insertVoiceAliasSchema>;

export type UserRole = "admin" | "technician" | "viewer";
export type LocationType = "van" | "packout" | "warehouse";
export type ItemCategory = "device" | "equipment" | "consumable" | "wire";
export type ConsumableStatus = "filled" | "good" | "mid" | "low" | "empty" | "ordered";
export type ItemCondition = "brand_new" | "new_opened" | "used";
export type ProjectStatus = "inventory" | "locker" | "van" | "on_site";

// Re-export chat models for AI integration
// The Replit chat boilerplate tables (models/chat) are not carried over (unused, open question 7).

// Voice Command Types
export type InventoryVoiceAction = "add" | "remove" | "set" | "status" | "item_create" | "item_delete";

export const parsedVoiceCommandSchema = z.object({
  action: z.enum(["add", "remove", "set", "status", "item_create", "item_delete"]),
  quantity: z.number().nullable(),
  rawItemText: z.string().nullable(),
  statusChange: z.enum(["filled", "good", "mid", "low", "empty", "ordered"]).nullable().optional(),
  location: z.string().default("unknown"),
  folder: z.string().nullable().optional(),
  category: z.enum(["device", "equipment", "consumable", "wire"]).nullable().optional(),
  confidence: z.enum(["high", "medium", "low"]),
  needsClarification: z.boolean(),
  clarificationReason: z.string().optional(),
});

export type ParsedVoiceCommand = z.infer<typeof parsedVoiceCommandSchema>;

export const voiceParseRequestSchema = z.object({
  transcript: z.string().min(1),
});

export type VoiceParseRequest = z.infer<typeof voiceParseRequestSchema>;

export const voiceParseResponseSchema = z.object({
  command: parsedVoiceCommandSchema,
  matchCandidates: z.array(z.object({
    id: z.string(),
    label: z.string(),
    folderId: z.string(),
    folderName: z.string(),
    folderSlug: z.string(),
    locationName: z.string(),
    locationSlug: z.string(),
    quantity: z.number(),
    category: z.enum(["device", "equipment", "consumable", "wire"]),
    consumableStatus: z.enum(["filled", "good", "mid", "low", "empty", "ordered"]).nullable(),
    // The voice screen reads this; the Replit schema did not list it.
    sundryTrackingMode: z.enum(["status", "quantity"]).nullable().optional(),
  })),
  transcript: z.string(),
  normalizedTranscript: z.string().optional(),
});

export const voiceTranscribeResponseSchema = z.object({
  transcript: z.string(),
  normalizedTranscript: z.string(),
  errorCode: z.enum(["EMPTY_TRANSCRIPT", "FILE_TOO_SMALL", "FORMAT_ERROR", "TRANSCRIPTION_FAILED"]).optional(),
  debug: z.object({
    receivedMime: z.string().optional(),
    receivedSize: z.number().optional(),
    conversionAttempted: z.boolean().optional(),
    conversionError: z.string().nullable().optional(),
    usedFormat: z.string().optional(),
    sttError: z.string().nullable().optional(),
  }).optional(),
});

export type VoiceTranscribeResponse = z.infer<typeof voiceTranscribeResponseSchema>;

export type VoiceParseResponse = z.infer<typeof voiceParseResponseSchema>;

export const voiceConfirmRequestSchema = z.object({
  command: parsedVoiceCommandSchema,
  chosenItemId: z.string(),
  transcript: z.string(),
});

export type VoiceConfirmRequest = z.infer<typeof voiceConfirmRequestSchema>;

export const voiceConfirmResponseSchema = z.object({
  success: z.boolean(),
  item: z.object({
    id: z.string(),
    name: z.string(),
    beforeQuantity: z.number(),
    afterQuantity: z.number(),
    beforeStatus: z.string().nullable().optional(),
    afterStatus: z.string().nullable().optional(),
  }),
  auditLogId: z.string(),
});

export type VoiceConfirmResponse = z.infer<typeof voiceConfirmResponseSchema>;

// Voice Create schemas
export const voiceCreateRequestSchema = z.object({
  itemName: z.string().min(1),
  category: z.enum(["device", "equipment", "consumable", "wire"]),
  quantity: z.number().min(0).default(0),
  folderId: z.string(),
  transcript: z.string(),
});

export type VoiceCreateRequest = z.infer<typeof voiceCreateRequestSchema>;

export const voiceCreateResponseSchema = z.object({
  success: z.boolean(),
  item: z.object({
    id: z.string(),
    name: z.string(),
    folderId: z.string(),
    folderName: z.string(),
    folderSlug: z.string(),
    locationSlug: z.string(),
    quantity: z.number(),
  }),
  auditLogId: z.string(),
});

export type VoiceCreateResponse = z.infer<typeof voiceCreateResponseSchema>;

// Voice Delete schemas
export const voiceDeleteRequestSchema = z.object({
  itemId: z.string(),
  transcript: z.string(),
});

export type VoiceDeleteRequest = z.infer<typeof voiceDeleteRequestSchema>;

export const voiceDeleteResponseSchema = z.object({
  success: z.boolean(),
  deletedItem: z.object({
    id: z.string(),
    name: z.string(),
    quantity: z.number(),
  }),
  auditLogId: z.string(),
});

export type VoiceDeleteResponse = z.infer<typeof voiceDeleteResponseSchema>;

// External Projects Integration schemas
export const projectWebhookSchema = z.object({
  projectName: z.string().min(1, "Project name is required"),
  projectId: z.string().optional(),
  itemId: z.string().optional(),
  itemName: z.string().min(1, "Item name is required"),
  quantity: z.number().int().min(0).default(1),
  status: z.enum(["Locker", "Inventory", "Van", "On-Site"]),
  category: z.enum(["device", "equipment", "consumable", "wire"]).optional().default("equipment"),
});

export type ProjectWebhookRequest = z.infer<typeof projectWebhookSchema>;

export type ProjectWebhookResponse = {
  success: boolean;
  action: string;
  details: {
    projectName: string;
    itemName: string;
    folderId?: string;
    itemId?: string;
    movedFrom?: string;
    folderDeleted?: boolean;
  };
};
