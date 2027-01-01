// ProTech Projects (Materials Checklist) tables, ported from the Replit app's shared/schema.ts and
// shared/models (inventory-deduction, package-sync, and the admin audit log). They live in the `projects`
// schema. The app's own users, sessions, chat and MCP-credential tables are not carried over: ProTech OS
// sign-in (D-07), bot tokens and the one MCP endpoint replace them. Keep in step with the Replit app.
import { sql, relations } from "drizzle-orm";
import {
  pgSchema,
  check,
  text,
  varchar,
  integer,
  decimal,
  doublePrecision,
  boolean,
  timestamp,
  date,
  index,
  uniqueIndex,
  primaryKey,
  jsonb,
  uuid,
} from "drizzle-orm/pg-core";
import { projects as coreProjects } from "./core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod";

export const projectsSchema = pgSchema("projects");
const pgTable = projectsSchema.table;

// ============= DROPDOWN OPTIONS =============
export const dropdownOptions = pgTable("dropdown_options", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  type: varchar("type", { length: 50 }).notNull(), // 'pickup_location', 'status', 'group', 'system', 'item_type', 'vendor', 'brand', 'category', 'who_supplies', 'ready_status'
  value: varchar("value", { length: 255 }).notNull(),
  color: varchar("color", { length: 50 }),
  sortOrder: integer("sort_order").default(0),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertDropdownOptionSchema = createInsertSchema(dropdownOptions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertDropdownOption = z.infer<typeof insertDropdownOptionSchema>;
export type DropdownOption = typeof dropdownOptions.$inferSelect;
export const PACKAGE_SYNC_SETTING_ID = "system-package-sync-enabled";
export const PACKAGE_SYNC_SETTING_KEY = "package_sync_enabled";

// ============= ADMIN FEATURE SETTINGS =============
// `package_sync` and `dtools_auto_import` intentionally continue to use their
// existing authoritative setting tables. This table stores the remaining
// administrator feature preferences.
export const featureSettings = pgTable("feature_settings", {
  id: varchar("id", { length: 100 }).primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertFeatureSettingSchema = createInsertSchema(featureSettings);
export type InsertFeatureSetting = z.infer<typeof insertFeatureSettingSchema>;
export type FeatureSetting = typeof featureSettings.$inferSelect;

// ============= PROJECTS =============
export const projects = pgTable("projects", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name", { length: 255 }).notNull(),
  projectDate: date("project_date"),
  notes: text("notes"),
  scopeOfWork: text("scope_of_work"),
  clientName: varchar("client_name", { length: 255 }),
  siteAddress: text("site_address"),
  clientPhone: varchar("client_phone", { length: 50 }),
  clientEmail: varchar("client_email", { length: 255 }),
  companyCamUrl: text("company_cam_url"),
  // WiFi Details. Passwords are returned only by single-project reads and
  // project create/update responses, never by lists, exports or logs.
  wifiCurrentName: text("wifi_current_name"),
  wifiCurrentPassword: text("wifi_current_password"),
  wifiChangeRequested: boolean("wifi_change_requested").notNull().default(false),
  wifiNewName: text("wifi_new_name"),
  wifiNewPassword: text("wifi_new_password"),
  calendarLastSyncAt: timestamp("calendar_last_sync_at"),
  status: varchar("status", { length: 50 }).default("Active"), // 'Active', 'Completed', 'Archived'
  createdById: varchar("created_by_id"),
  dtoolsProjectId: varchar("dtools_project_id", { length: 255 }),
  dtoolsProjectNumber: varchar("dtools_project_number", { length: 50 }),
  dtoolsLastSyncAt: timestamp("dtools_last_sync_at"),
  // The job this materials list belongs to (plan 5.1, SPN-001): the CRM project from D-Tools.
  // 0144 pins this pair to a different live list on the same job.
  historyOfId: varchar("history_of_id"),
  historyJobId: uuid("history_job_id"),
  coreProjectId: uuid("core_project_id").references(() => coreProjects.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("projects_core_project_idx").on(table.coreProjectId),
  // A D-Tools project may only be imported once.  Keeping this constraint in
  // the database (rather than relying on a read-before-write check) also
  // protects imports when more than one application process is running.
  uniqueIndex("projects_dtools_project_id_unique").on(table.dtoolsProjectId),
]);

// Only the session-only account routes may open these envelopes.
export const projectAccounts = pgTable("project_accounts", {
  id: uuid("id").primaryKey(),
  projectId: varchar("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  version: integer("version").notNull().default(1),
  sealedDetails: text("sealed_details").notNull(),
  sealedPassword: text("sealed_password"),
}, table => [index("project_accounts_project_idx").on(table.projectId)]);

export const projectsRelations = relations(projects, ({ many }) => ({
  items: many(items),
}));

export const insertProjectSchema = createInsertSchema(projects).omit({
  historyOfId: true,
  historyJobId: true,
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertProject = z.infer<typeof insertProjectSchema>;
export type Project = typeof projects.$inferSelect;

// ============= PROJECT DOCUMENTS =============
export const PROJECT_DOCUMENT_CATEGORIES = ["Floor Plan", "Proposal", "Other", "Vendor Quote", "Rack Design"] as const;
export type ProjectDocumentCategory = typeof PROJECT_DOCUMENT_CATEGORIES[number];

export const projectDocuments = pgTable(
  "project_documents",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: varchar("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    originalFileName: varchar("original_file_name", { length: 500 }),
    fileName: varchar("file_name", { length: 500 }).notNull(),
    storageKey: varchar("storage_key", { length: 1000 }).notNull(),
    category: varchar("category", { length: 50 }).notNull(),
    mimeType: varchar("mime_type", { length: 255 }).notNull(),
    fileSize: integer("file_size").notNull(),
    uploadedBy: varchar("uploaded_by"),
    uploadedByName: varchar("uploaded_by_name", { length: 255 }),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("idx_project_documents_project_id").on(table.projectId),
  ]
);

export const insertProjectDocumentSchema = createInsertSchema(projectDocuments).omit({
  id: true,
  createdAt: true,
});
export type InsertProjectDocument = z.infer<typeof insertProjectDocumentSchema>;
export type ProjectDocument = typeof projectDocuments.$inferSelect;

// ============= TECHNICIAN CHECKLISTS =============
// A checklist is deliberately stored separately from the source scope. This
// lets imports refresh project metadata without overwriting technician edits.
export const technicianChecklists = pgTable(
  "technician_checklists",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: varchar("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    sections: jsonb("sections").notNull().default(sql`'[]'::jsonb`),
    sourceScope: text("source_scope"),
    sourceHash: varchar("source_hash", { length: 64 }),
    status: varchar("status", { length: 30 }).notNull().default("draft"), // draft | pending | failed
    generationVersion: varchar("generation_version", { length: 100 }),
    revision: varchar("revision", { length: 100 }).default(sql`gen_random_uuid()`),
    generationError: text("generation_error"),
    generatedAt: timestamp("generated_at"),
    updatedBy: varchar("updated_by"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    uniqueIndex("technician_checklists_project_id_unique").on(table.projectId),
  ],
);

export const technicianChecklistTaskSchema = z.object({
  id: z.string().min(1).max(100),
  text: z.string().min(1).max(500),
  completed: z.boolean().default(false),
});
export const technicianChecklistSectionSchema = z.object({
  id: z.string().min(1).max(100),
  title: z.string().min(1).max(255),
  why: z.string().min(1).max(500),
  whyInferred: z.boolean().default(false),
  tasks: z.array(technicianChecklistTaskSchema).max(30),
});
export const technicianChecklistSectionsSchema = z.array(technicianChecklistSectionSchema).max(30);
export const insertTechnicianChecklistSchema = createInsertSchema(technicianChecklists).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type TechnicianChecklistTask = z.infer<typeof technicianChecklistTaskSchema>;
export type TechnicianChecklistSection = z.infer<typeof technicianChecklistSectionSchema>;
export type TechnicianChecklistSections = z.infer<typeof technicianChecklistSectionsSchema>;
export type InsertTechnicianChecklist = z.infer<typeof insertTechnicianChecklistSchema>;
export type TechnicianChecklist = typeof technicianChecklists.$inferSelect;

// ============= ITEMS (Materials) =============
export const items = pgTable(
  "items",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: varchar("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    
    // Core fields from template
    group: varchar("group", { length: 100 }), // NETWORK, VIDEO, AUDIO, SECURITY, LIGHTING, RETURNS, OTHER SUNDRIES
    location: varchar("location", { length: 255 }), // Physical location for grouping items (e.g., Living Room, Kitchen)
    system: varchar("system", { length: 255 }),
    itemType: varchar("item_type", { length: 100 }), // Equipment, Sundries
    itemName: text("item_name"),
    itemDescription: text("item_description"), // Short description
    
    // Per-unit estimates. Null means unknown, zero means no labor of this type.
    prewireHoursPerUnit: doublePrecision("prewire_hours_per_unit"),
    installHoursPerUnit: doublePrecision("install_hours_per_unit"),
    programmingHoursPerUnit: doublePrecision("programming_hours_per_unit"),

    // Quantities
    qtyRequired: integer("qty_required").default(0),
    qtyOrdered: integer("qty_ordered").default(0),
    qtyFromLocker: integer("qty_from_locker").default(0),
    // Partial staging and installation (plan 5.1, SPN-041). Null = not counted yet (the Yes/No flags
    // in_bin_ready / installed still apply). Only a person (not a bot token) may change them.
    qtyStaged: integer("qty_staged"),
    qtyInstalled: integer("qty_installed"),
    // The D-Tools line this row came from, so a re-import merges instead of duplicating (SPN-050).
    dtoolsItemId: varchar("dtools_item_id", { length: 100 }),
    
    // Pickup locations
    pickupLocation1: varchar("pickup_location_1", { length: 255 }),
    pickupLocation2: varchar("pickup_location_2", { length: 255 }),
    
    // Status fields
    lastUpdatedStatus1: varchar("last_updated_status_1", { length: 255 }).default("Not Ordered"),
    lastUpdatedStatus2: varchar("last_updated_status_2", { length: 255 }),
    status1UpdatedAt: timestamp("status_1_updated_at"),
    status2UpdatedAt: timestamp("status_2_updated_at"),
    
    // Ready/Installation status
    inBinReady: varchar("in_bin_ready", { length: 50 }).default("No"), // 'Yes', 'No', 'N/A'
    binLabel: varchar("bin_label", { length: 100 }),
    installLocation: text("install_location"),
    installed: varchar("installed", { length: 50 }).default("No"), // 'Yes', 'No', 'N/A'
    
    // Identification
    serialMacIp: text("serial_mac_ip"),
    
    // Cost
    costPerUnit: decimal("cost_per_unit", { precision: 12, scale: 2 }).default("0"),
    discount: decimal("discount", { precision: 12, scale: 2 }).default("0"), // Discount amount or percentage
    extendedCost: decimal("extended_cost", { precision: 12, scale: 2 }).default("0"), // Computed: qtyRequired * costPerUnit
    
    // Warranty/Invoice
    warrantyReturnWindow: varchar("warranty_return_window", { length: 255 }),
    invoicePoNumber: varchar("invoice_po_number", { length: 255 }),
    
    // Comments
    comments: text("comments"),
    inventoryReservedNote: text("inventory_reserved_note"),
    
    // Backend/Technical details
    backend: varchar("backend", { length: 255 }),
    brand: varchar("brand", { length: 255 }),
    category: varchar("category", { length: 255 }),
    whoSuppliesItem: varchar("who_supplies_item", { length: 255 }),
    vendor: varchar("vendor", { length: 255 }),
    
    // Dates
    orderDate: date("order_date"),
    estimatedArrivalDate: date("estimated_arrival_date"),
    actualArrivalDate: date("actual_arrival_date"),
    
    // Model/Part info
    modelPartSku: varchar("model_part_sku", { length: 255 }),
    
    // Testing status
    testedProvisioned: varchar("tested_provisioned", { length: 50 }).default("No"), // 'Yes', 'No', 'N/A'
    
    // Audit fields
    updatedByUserId: varchar("updated_by_user_id"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    index("idx_items_project_id").on(table.projectId),
    index("idx_items_group").on(table.group),
    index("idx_items_in_bin_ready").on(table.inBinReady),
  ]
);

export const itemsRelations = relations(items, ({ one, many }) => ({
  project: one(projects, {
    fields: [items.projectId],
    references: [projects.id],
  }),
  activityLogs: many(itemActivityLog),
}));

const hoursPerUnit = z.number().finite().min(0).max(1_000_000).nullable().optional();
export const projectLaborFields = {
  prewireHoursPerUnit: hoursPerUnit,
  installHoursPerUnit: hoursPerUnit,
  programmingHoursPerUnit: hoursPerUnit,
};

export const insertItemSchema = createInsertSchema(items, projectLaborFields).omit({
  inventoryReservedNote: true,
  id: true,
  extendedCost: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertItem = z.infer<typeof insertItemSchema>;
export type Item = typeof items.$inferSelect;
// Derived on Projects reads only, never a writable delivery status.
export type ProjectItemView = Item & { readonly fulfilledFromInventory?: boolean };

// ============= ITEM ACTIVITY LOG =============
export const itemActivityLog = pgTable(
  "item_activity_log",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    itemId: varchar("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
    userId: varchar("user_id"),
    userName: varchar("user_name", { length: 255 }),
    fieldName: varchar("field_name", { length: 100 }).notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    changeType: varchar("change_type", { length: 50 }).default("update"), // 'create', 'update', 'delete', 'comment'
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("idx_activity_log_item_id").on(table.itemId),
  ]
);

export const itemActivityLogRelations = relations(itemActivityLog, ({ one }) => ({
  item: one(items, {
    fields: [itemActivityLog.itemId],
    references: [items.id],
  }),
}));

export const insertItemActivityLogSchema = createInsertSchema(itemActivityLog).omit({
  id: true,
  createdAt: true,
});
export type InsertItemActivityLog = z.infer<typeof insertItemActivityLogSchema>;
export type ItemActivityLog = typeof itemActivityLog.$inferSelect;

// ============= USER ROLES =============
export const userRoles = pgTable("user_roles", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull(),
  role: varchar("role", { length: 50 }).notNull().default("Technician"), // 'Admin', 'Manager', 'Technician'
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertUserRoleSchema = createInsertSchema(userRoles).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertUserRole = z.infer<typeof insertUserRoleSchema>;
export type UserRole = typeof userRoles.$inferSelect;

// ============= ITEM COMMENTS (Append-only) =============
export const itemComments = pgTable(
  "item_comments",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    itemId: varchar("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
    userId: varchar("user_id"),
    userName: varchar("user_name", { length: 255 }),
    content: text("content").notNull(),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("idx_item_comments_item_id").on(table.itemId),
  ]
);

export const itemCommentsRelations = relations(itemComments, ({ one }) => ({
  item: one(items, {
    fields: [itemComments.itemId],
    references: [items.id],
  }),
}));

export const insertItemCommentSchema = createInsertSchema(itemComments).omit({
  id: true,
  createdAt: true,
});
export type InsertItemComment = z.infer<typeof insertItemCommentSchema>;
export type ItemComment = typeof itemComments.$inferSelect;

// ============= PRODUCT MANUALS =============
export const productManuals = pgTable("product_manuals", {
  /** Original model-bearing title for matching and lookup after the library cleanup. */
  matchName: varchar("match_name", { length: 500 }),
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: varchar("name", { length: 500 }).notNull(),
  fileName: varchar("file_name", { length: 500 }).notNull(),
  fileUrl: varchar("file_url", { length: 1000 }).notNull(),
  fileSize: integer("file_size"),
  uploadedBy: varchar("uploaded_by"),
  createdAt: timestamp("created_at").defaultNow(),
  /** ProTech OS (D-51): networking, audio, video, control, power, cameras, shades or other (shared/projects/manual-categories.ts).
   * Worked out from the name when a manual is added (older rows: when the list is first read); admins can change it. */
  category: varchar("category", { length: 40 }),
});

export const insertProductManualSchema = createInsertSchema(productManuals).omit({
  matchName: true,
  id: true,
  createdAt: true,
});
export type InsertProductManual = z.infer<typeof insertProductManualSchema>;
export type ProductManual = typeof productManuals.$inferSelect;

// ============= ITEM MANUALS (Junction) =============
export const itemManuals = pgTable(
  "item_manuals",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    itemId: varchar("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
    manualId: varchar("manual_id").notNull().references(() => productManuals.id, { onDelete: "cascade" }),
    matchScore: decimal("match_score", { precision: 5, scale: 2 }),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("idx_item_manuals_item_id").on(table.itemId),
    index("idx_item_manuals_manual_id").on(table.manualId),
  ]
);

export const insertItemManualSchema = createInsertSchema(itemManuals).omit({
  id: true,
  createdAt: true,
});
export type InsertItemManual = z.infer<typeof insertItemManualSchema>;
export type ItemManual = typeof itemManuals.$inferSelect;

export type ItemManualWithDetails = ItemManual & {
  manual: ProductManual;
};

// ============= D-TOOLS AUTOMATIC IMPORT =============
// These tables intentionally keep the integration state in Postgres.  A
// process-local timer cannot be used as the source of truth because a Replit
// deployment may be stopped and started between checks.
export const dtoolsImportSettings = pgTable("dtools_import_settings", {
  id: varchar("id", { length: 100 }).primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  baselineEstablishedAt: timestamp("baseline_established_at"),
  nextCheckAt: timestamp("next_check_at"),
  lastCheckedAt: timestamp("last_checked_at"),
  lastSuccessfulAt: timestamp("last_successful_at"),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const dtoolsImportBaseline = pgTable("dtools_import_baseline", {
  // D-Tools IDs are globally unique within the configured account and make a
  // useful primary key for the persisted snapshot.
  dtoolsProjectId: varchar("dtools_project_id", { length: 255 }).primaryKey(),
  lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  baselineAt: timestamp("baseline_at").notNull().defaultNow(),
  lastSystemState: varchar("last_system_state", { length: 100 }),
  lastStageGroup: varchar("last_stage_group", { length: 100 }),
  lastStage: varchar("last_stage", { length: 100 }),
  lastIsArchived: boolean("last_is_archived"),
  lastIsActualProject: boolean("last_is_actual_project").notNull().default(false),
  // Set only for a new/converted project that still needs an automatic
  // import. This keeps failed detail retrievals eligible for the next run
  // without re-importing projects that were already present at baseline.
  autoImportEligible: boolean("auto_import_eligible").notNull().default(false),
  // A successful manual or automatic import consumes the D-Tools ID even if
  // an administrator later deletes the local project.
  importConsumed: boolean("import_consumed").notNull().default(false),
});

export const dtoolsImportRuns = pgTable(
  "dtools_import_runs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    trigger: varchar("trigger", { length: 30 }).notNull(), // automatic | manual
    status: varchar("status", { length: 30 }).notNull(), // running | succeeded | failed | skipped
    startedAt: timestamp("started_at").notNull().defaultNow(),
    completedAt: timestamp("completed_at"),
    projectsSeen: integer("projects_seen").notNull().default(0),
    candidates: integer("candidates").notNull().default(0),
    imported: integer("imported").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    error: text("error"),
    details: jsonb("details"),
  },
  (table) => [
    index("idx_dtools_import_runs_started_at").on(table.startedAt),
  ],
);

export const insertDToolsImportSettingSchema = createInsertSchema(dtoolsImportSettings);
export type DToolsImportSetting = typeof dtoolsImportSettings.$inferSelect;
export type DToolsImportBaseline = typeof dtoolsImportBaseline.$inferSelect;
export type DToolsImportRun = typeof dtoolsImportRuns.$inferSelect;

// ============= D-TOOLS DIFFERENCE REPORTS (plan 5.1, SPN-050) =============
// One row per D-Tools merge of a job's equipment lines: what was missing, extra or changed, units vs rows,
// what the merge changed by itself, and whether a person has reconciled the rest. Purchasing (plan 5.4)
// requires the latest report to be reconciled.
export const dtoolsDiffReports = pgTable(
  "dtools_diff_reports",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    projectId: varchar("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    dtoolsProjectId: varchar("dtools_project_id", { length: 255 }),
    trigger: varchar("trigger", { length: 30 }).notNull(), // import | merge
    summary: jsonb("summary").notNull(),
    lines: jsonb("lines").notNull(),
    /** Hash of the differences a person must look at; an unchanged signature keeps an earlier reconcile. */
    signature: varchar("signature", { length: 64 }).notNull(),
    needsReview: integer("needs_review").notNull().default(0),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    reconciledById: varchar("reconciled_by_id"),
    reconciledByName: varchar("reconciled_by_name", { length: 255 }),
    createdById: varchar("created_by_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("dtools_diff_reports_project_idx").on(table.projectId, table.createdAt)],
);
export type DToolsDiffReport = typeof dtoolsDiffReports.$inferSelect;

// ============= EXTENDED TYPES FOR FRONTEND =============
export type ProjectWithStats = Project & {
  originalProposalDocumentId?: string;
  allowanceLabor?: import('../projects/labor').AllowanceLabor;
  displayClientName?: string | null;
  /** A display label only. IDs and name remain the source of truth. */
  displayProjectName?: string | null;
  /** Confirmed CRM job property, distinct from the materials list’s editable siteAddress. */
  displaySiteAddress?: string | null;
  commercialName?: string | null;
  totalItems: number;
  missingItems: number;
  unaccountedItems: number;
  readyItems: number;
  installedItems: number;
  testedItems: number;
  totalCost: number;
  percentReady: number;
  percentComplete: number;
};

export type ItemWithProject = Item & {
  project?: Project;
};

// ============= DROPDOWN OPTION TYPES =============
export const DROPDOWN_TYPES = [
  "pickup_location",
  "status",
  "group",
  "system",
  "item_type",
  "vendor",
  "brand",
  "category",
  "who_supplies",
  "ready_status",
] as const;

export type DropdownType = typeof DROPDOWN_TYPES[number];

// ============= PROJECT STATUS OPTIONS =============
export const PROJECT_STATUSES = ["Active", "Completed", "Archived"] as const;
export type ProjectStatus = typeof PROJECT_STATUSES[number];

// ============= USER ROLE OPTIONS =============
export const USER_ROLES = ["Admin", "Manager", "Technician"] as const;
export type Role = typeof USER_ROLES[number];


// Admin Audit Log table
export const adminAuditLogs = pgTable(
  "admin_audit_logs",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    actorId: varchar("actor_id").notNull(),
    actorName: varchar("actor_name", { length: 255 }),
    targetUserId: varchar("target_user_id"),
    targetUserName: varchar("target_user_name", { length: 255 }),
    action: varchar("action", { length: 50 }).notNull(), // 'promote', 'demote', 'enable', 'disable', 'delete'
    details: text("details"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("idx_audit_logs_actor").on(table.actorId),
    index("idx_audit_logs_target").on(table.targetUserId),
    index("idx_audit_logs_created").on(table.createdAt),
  ]
);


// Internal delivery ledger; no UI, item columns, or cascading foreign keys.
// Retain per-cycle deduct keys even if a project/item is later deleted.
// Reverts have independent primary-key event IDs for each real transition.
export const inventoryDeductionOutbox = pgTable("inventory_deduction_outbox", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectItemId: varchar("project_item_id").notNull(),
  eventKind: varchar("event_kind", { length: 10 }).$type<"deduct" | "revert">().notNull().default("deduct"),
  deductCycle: integer("deduct_cycle").notNull().default(1),
  // Private movement snapshot for a delayed restore acknowledgement. It is
  // never posted to Inventory as an extra field or exposed in the UI.
  pendingDeparture: jsonb("pending_departure"),
  projectId: varchar("project_id").notNull(),
  fromStatus: varchar("from_status", { length: 255 }).notNull(),
  toStatus: varchar("to_status", { length: 255 }).notNull(),
  payload: jsonb("payload").notNull(),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lastError: text("last_error"),
  lastHttpStatus: integer("last_http_status"),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  result: varchar("result", { length: 50 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex("inventory_deduction_outbox_deduct_cycle_unique")
  .on(table.projectItemId, table.deductCycle).where(sql`${table.eventKind} = 'deduct'`)]);



export const packageItemLinks = pgTable("package_item_links", {
  packageId: varchar("package_id").notNull(),
  projectItemId: varchar("project_item_id").notNull(),
  setBy: varchar("set_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex("package_item_links_pair_unique").on(table.packageId, table.projectItemId)]);

export const packageSyncState = pgTable("package_sync_state", {
  packageId: varchar("package_id").notNull(),
  projectItemId: varchar("project_item_id").notNull(),
  lastPackageStatus: varchar("last_package_status").notNull(),
  lastTargetStatus: varchar("last_target_status"),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
}, table => [uniqueIndex("package_sync_state_pair_unique").on(table.packageId, table.projectItemId)]);

export const packageSyncLog = pgTable("package_sync_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  runId: varchar("run_id").notNull(),
  trigger: varchar("trigger").notNull(),
  projectId: varchar("project_id").notNull(),
  packageId: varchar("package_id").notNull(),
  projectItemId: varchar("project_item_id"),
  decision: varchar("decision").notNull(),
  reason: text("reason").notNull(),
  fromStatus: varchar("from_status"),
  toStatus: varchar("to_status"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("package_sync_log_project_created").on(table.projectId, table.createdAt)]);


// Roles and statuses from the app's models/auth.ts (users themselves are ProTech OS users).
export const AUTH_USER_ROLES = ["admin", "manager", "user"] as const;
export type AuthUserRole = typeof AUTH_USER_ROLES[number];
export const USER_STATUSES = ["active", "disabled"] as const;
export type UserStatus = typeof USER_STATUSES[number];

export const dailyChecklists = pgTable("daily_checklists", {
  projectId: varchar("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  date: date("work_date").notNull(),
  revision: integer("revision").notNull().default(1),
  critical: text("critical").notNull(),
  intent: text("intent").notNull(),
  crew: jsonb("crew").$type<import("../projects/daily-checklist").Tech[]>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, table => [primaryKey({ columns: [table.projectId, table.date] })]);

// Dashboard reminders belong to a CRM job, or to one list while it is unlinked.
// They never change the installation schedule, order windows or custody records.
export const equipmentDeadlines = pgTable("equipment_deadlines", {
  id: uuid("id").primaryKey().defaultRandom(),
  jobId: uuid("job_id").unique().references(() => coreProjects.id, { onDelete: "cascade" }),
  projectId: varchar("project_id").unique().references(() => projects.id, { onDelete: "cascade" }),
  accounted: date("accounted"),
  ordered: date("ordered"),
  processed: date("processed"),
  staged: date("staged"),
  revision: integer("revision").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  check("equipment_deadlines_target", sql`num_nonnulls(${table.jobId}, ${table.projectId}) = 1`),
  check("equipment_deadlines_revision", sql`${table.revision} > 0`),
]);
