// Timeclock Pro (the Replit "TimeTrack Pro" app) tables, ported from its shared/schema.ts into the `timeclock`
// schema with the app's table and column names (plan §8: production data is copied across in Phase 6).
// Changes for ProTech OS:
//  - users.core_user_id links an employee worker to the ProTech OS person who signs in (D-07). Subcontractors
//    stay tracking-only rows with no ProTech OS login. The password column is kept only for the data copy and
//    is never read: ProTech OS login replaces the app's own (sign-up and login schemas are gone).
//  - wise_recipients.account_details is kept so the table shape matches, but ProTech OS never writes or returns
//    it (audit A-TCK-19); Phase 6 must not copy its contents (bank details, Q11).
//  - quickbooks_* are kept as read-only history (the app's QuickBooks sync was removed before the port, TCK-179).
import { sql } from "drizzle-orm";
import { workTypeChange } from "../timeclock/work-type";
import { pgSchema, text, varchar, timestamp, integer, boolean, doublePrecision, jsonb, uniqueIndex, check, uuid, index } from "drizzle-orm/pg-core";
import { projects as coreProjects } from "./core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const timeclockSchema = pgSchema("timeclock");
const pgTable = timeclockSchema.table;

import { LOCATION_TYPES, JOB_LOCATION_TYPES, USER_ROLES, type LocationType } from "../timeclock/constants";
export { LOCATION_TYPES, JOB_LOCATION_TYPES, USER_ROLES, type LocationType };
export const userRoleSchema = z.enum(USER_ROLES);

// Users table
export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  username: text("username").notNull().unique(),
  email: text("email").unique(),
  password: text("password"),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  role: text("role").default("technician"),
  employmentType: text("employment_type").notNull().default("employee"),
  loginEnabled: boolean("login_enabled").notNull().default(true),
  vendorCompany: text("vendor_company"),
  endDate: text("end_date"),
  displayName: text("display_name"),
  digestExcludedEmails: text("digest_excluded_emails").array().default(sql`'{}'::text[]`),
  hourlyRate: doublePrecision("hourly_rate"),
  followUpReminders: boolean("follow_up_reminders").default(false),
  clockOutReminderSnoozedUntil: timestamp("clock_out_reminder_snoozed_until"),
  clockInReminderSnoozedUntil: timestamp("clock_in_reminder_snoozed_until"),
  clockInReminderTime: text("clock_in_reminder_time").default("09:00"),
  clockOutReminderTime: text("clock_out_reminder_time").default("17:00"),
  remindersMutedUntil: timestamp("reminders_muted_until"),
  driveTimeAllowance: integer("drive_time_allowance").default(45),
  notifyClockEvents: boolean("notify_clock_events").default(true),
  notifyReminders: boolean("notify_reminders").default(true),
  notifyApprovals: boolean("notify_approvals").default(true),
  notifyCalendarDigest: boolean("notify_calendar_digest").default(true),
  notifyDriveAlerts: boolean("notify_drive_alerts").default(true),
  isActive: boolean("is_active").notNull().default(true),
  /** ProTech OS: the ProTech OS user who signs in as this employee (null for subcontractors and unlinked rows). */
  coreUserId: uuid("core_user_id").unique(),
}, table => [
  check("users_employment_type_check", sql`${table.employmentType} in ('employee', 'subcontractor')`),
  check("users_tracking_only_check", sql`${table.employmentType} <> 'subcontractor' or (${table.loginEnabled} = false and ${table.password} is null and ${table.role} is null)`),
]);

export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;

// Projects/Jobs table
export const projects = pgTable("projects", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  clientName: text("client_name"),
  address: text("address"),
  status: text("status").notNull().default("active"), // "active" or "archived"
  // The job (CRM project) this Timeclock project tracks time for (plan 5.1, SPN-001).
  coreProjectId: uuid("core_project_id").references(() => coreProjects.id, { onDelete: "set null" }),
}, (t) => [index("timeclock_projects_core_project_idx").on(t.coreProjectId)]);

export const insertProjectSchema = createInsertSchema(projects).omit({
  id: true,
});

export type InsertProject = z.infer<typeof insertProjectSchema>;
export type Project = typeof projects.$inferSelect;

// Time entries table
export const timeEntries = pgTable("time_entries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull(),
  clockInTime: timestamp("clock_in_time").notNull(),
  clockOutTime: timestamp("clock_out_time"),
  locationType: text("location_type").notNull(), // warehouse, remote, on-site, service-call
  projectId: varchar("project_id"), // required for on-site and service-call
  notes: text("notes"),
  breakMinutes: integer("break_minutes").default(0),
  breakStartTime: timestamp("break_start_time"), // null when not on break, set when break starts
  isManual: boolean("is_manual").default(false),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  address: text("address"), // reverse geocoded address from coordinates
});

export const insertTimeEntrySchema = createInsertSchema(timeEntries).omit({
  id: true,
});

export type InsertTimeEntry = z.infer<typeof insertTimeEntrySchema>;
export type TimeEntry = typeof timeEntries.$inferSelect;

// Extended type for time entries with project info
export type TimeEntryWithProject = TimeEntry & {
  project?: Project;
  user?: User;
};

// Manual entry validation schema
export const manualEntrySchema = z.object({
  date: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  locationType: z.enum(LOCATION_TYPES),
  projectId: z.string().optional(),
  breakMinutes: z.number().min(0).default(0),
  notes: z.string().optional(),
  userId: z.string().optional(),
  address: z.string().optional(),
});

export type ManualEntryInput = z.infer<typeof manualEntrySchema>;

// Clock in validation schema
export const clockInSchema = z.object({
  locationType: z.enum(LOCATION_TYPES),
  projectId: z.string().optional(),
  notes: z.string().optional(),
  latitude: z.number().finite().min(-90).max(90).optional(),
  longitude: z.number().finite().min(-180).max(180).optional(),
  address: z.string().optional(),
}).superRefine((data, ctx) => {
  if ((data.latitude === undefined) !== (data.longitude === undefined)) {
    ctx.addIssue({
      code: "custom",
      message: "Latitude and longitude must be provided together",
      path: data.latitude === undefined ? ["latitude"] : ["longitude"],
    });
  }
});

export type ClockInInput = z.infer<typeof clockInSchema>;

export const switchTimeEntrySchema = clockInSchema.and(z.object({
  currentEntryId: z.string().min(1, "Current entry ID is required"),
  previousNotes: z.string().optional(),
  workTypeChange: workTypeChange.optional(),
}));

export type SwitchTimeEntryInput = z.infer<typeof switchTimeEntrySchema>;

// User calendar credentials for per-user Google Calendar integration
export const userCalendarCredentials = pgTable("user_calendar_credentials", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().unique(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  expiresAt: timestamp("expires_at"),
  scope: text("scope"),
  googleEmail: text("google_email"), // The Google account email that was connected
});

export const insertUserCalendarCredentialsSchema = createInsertSchema(userCalendarCredentials).omit({
  id: true,
});

export type InsertUserCalendarCredentials = z.infer<typeof insertUserCalendarCredentialsSchema>;
export type UserCalendarCredentials = typeof userCalendarCredentials.$inferSelect;

// Clock-in requests for late technicians
export const clockInRequests = pgTable("clock_in_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull(),
  requestedClockInTime: timestamp("requested_clock_in_time").notNull(),
  requestedClockOutTime: timestamp("requested_clock_out_time"),
  breakMinutes: integer("break_minutes"),
  locationType: text("location_type").notNull(),
  projectId: varchar("project_id"),
  notes: text("notes"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  address: text("address"),
  timeEntryId: varchar("time_entry_id"),
  status: text("status").notNull().default("pending"), // "pending", "approved", "rejected"
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
  reviewedAt: timestamp("reviewed_at"),
  reviewedBy: varchar("reviewed_by"),
  rejectionReason: text("rejection_reason"),
});

export const insertClockInRequestSchema = createInsertSchema(clockInRequests).omit({
  id: true,
  status: true,
  createdAt: true,
  reviewedAt: true,
  reviewedBy: true,
  rejectionReason: true,
});

export type InsertClockInRequest = z.infer<typeof insertClockInRequestSchema>;
export type ClockInRequest = typeof clockInRequests.$inferSelect;

export type ClockInRequestWithUser = ClockInRequest & {
  user?: User;
  project?: Project;
};

// Schema for submitting a clock-in request
export const submitClockInRequestSchema = z.object({
  requestedClockInTime: z.string(),
  requestedClockOutTime: z.string().nullable().optional(),
  breakMinutes: z.number().nullable().optional(),
  locationType: z.enum(LOCATION_TYPES),
  projectId: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  address: z.string().nullable().optional(),
  timeEntryId: z.string().nullable().optional(),
});

export type SubmitClockInRequestInput = z.infer<typeof submitClockInRequestSchema>;

// Clock-out requests for technicians who need to adjust their clock-out time
export const clockOutRequests = pgTable("clock_out_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull(),
  timeEntryId: varchar("time_entry_id").notNull(),
  requestedClockOutTime: timestamp("requested_clock_out_time").notNull(),
  originalClockOutTime: timestamp("original_clock_out_time"),
  address: text("address"),
  notes: text("notes"),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
  reviewedAt: timestamp("reviewed_at"),
  reviewedBy: varchar("reviewed_by"),
  rejectionReason: text("rejection_reason"),
});

export const insertClockOutRequestSchema = createInsertSchema(clockOutRequests).omit({
  id: true,
  status: true,
  createdAt: true,
  reviewedAt: true,
  reviewedBy: true,
  rejectionReason: true,
});

export type InsertClockOutRequest = z.infer<typeof insertClockOutRequestSchema>;
export type ClockOutRequest = typeof clockOutRequests.$inferSelect;

export type ClockOutRequestWithDetails = ClockOutRequest & {
  user?: User;
  timeEntry?: TimeEntry;
};

// Schema for submitting a clock-out request
export const submitClockOutRequestSchema = z.object({
  timeEntryId: z.string(),
  requestedClockOutTime: z.string(),
  originalClockOutTime: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});

export type SubmitClockOutRequestInput = z.infer<typeof submitClockOutRequestSchema>;

// Paychecks table
export const paychecks = pgTable("paychecks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull(),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  hourlyRate: doublePrecision("hourly_rate").notNull(),
  totalMinutes: integer("total_minutes").notNull(),
  overtimeMinutes: integer("overtime_minutes").notNull().default(0),
  ptoMinutes: integer("pto_minutes").notNull().default(0),
  totalPay: doublePrecision("total_pay").notNull(),
  notes: text("notes"),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
  createdBy: varchar("created_by").notNull(),
  autoGenerated: boolean("auto_generated").default(false),
  wiseTransferId: varchar("wise_transfer_id"),
  wiseStatus: text("wise_status"),
  wiseCurrency: text("wise_currency").default("USD"),
});

export const insertPaycheckSchema = createInsertSchema(paychecks).omit({
  id: true,
  createdAt: true,
});

export type InsertPaycheck = z.infer<typeof insertPaycheckSchema>;
export type Paycheck = typeof paychecks.$inferSelect;

export const ptoAllowances = pgTable("pto_allowances", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id),
  year: integer("year").notNull(),
  leaveType: text("leave_type").notNull().default("pto"),
  minutes: integer("minutes").notNull().default(0),
}, table => [uniqueIndex("pto_allowances_user_year_type").on(table.userId, table.year, table.leaveType)]);

export const ptoRequests = pgTable("pto_requests", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id),
  date: text("date").notNull(),
  leaveType: text("leave_type").notNull().default("pto"),
  sourceEventId: text("source_event_id"),
  minutes: integer("minutes").notNull(),
  notes: text("notes"),
  status: text("status").notNull().default("pending"),
  reviewNote: text("review_note"),
  reviewedBy: varchar("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at"),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
}, table => [uniqueIndex("pto_requests_source_event_day").on(table.userId, table.sourceEventId, table.date)]);

export type PtoRequest = typeof ptoRequests.$inferSelect;

export type PaycheckWithUser = Paycheck & {
  user?: User;
  createdByUser?: User;
};

// Wise Recipients table
export const wiseRecipients = pgTable("wise_recipients", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull(),
  wiseRecipientId: integer("wise_recipient_id"),
  name: text("name").notNull(),
  email: text("email"),
  currency: text("currency").notNull().default("USD"),
  accountType: text("account_type").notNull(),
  accountDetails: text("account_details"),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
});

export const insertWiseRecipientSchema = createInsertSchema(wiseRecipients).omit({
  id: true,
  createdAt: true,
});

export type InsertWiseRecipient = z.infer<typeof insertWiseRecipientSchema>;
export type WiseRecipient = typeof wiseRecipients.$inferSelect;

export const quickbooksTokens = pgTable("quickbooks_tokens", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  realmId: varchar("realm_id").notNull(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token").notNull(),
  accessTokenExpiresAt: timestamp("access_token_expires_at").notNull(),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
  updatedAt: timestamp("updated_at").notNull().default(sql`now()`),
});

export type QuickBooksTokens = typeof quickbooksTokens.$inferSelect;

export const quickbooksEmployeeMap = pgTable("quickbooks_employee_map", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull(),
  qbEmployeeId: varchar("qb_employee_id").notNull(),
  qbEmployeeName: text("qb_employee_name"),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
});

export type QuickBooksEmployeeMap = typeof quickbooksEmployeeMap.$inferSelect;

export const quickbooksSyncLog = pgTable("quickbooks_sync_log", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  status: text("status").notNull().default("success"),
  entriesSynced: integer("entries_synced").notNull().default(0),
  regularMinutes: integer("regular_minutes").notNull().default(0),
  overtimeMinutes: integer("overtime_minutes").notNull().default(0),
  errorMessage: text("error_message"),
  syncedBy: varchar("synced_by"),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
});

export type QuickBooksSyncLog = typeof quickbooksSyncLog.$inferSelect;

export const appSettings = pgTable("app_settings", {
  key: varchar("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").notNull().default(sql`now()`),
});

export type AppSetting = typeof appSettings.$inferSelect;

// Dedicated credentials and immutable audit trail for external MCP clients.
// Bearer tokens are never stored in plaintext.
export const mcpServiceAccounts = pgTable("mcp_service_accounts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  tokenPrefix: varchar("token_prefix", { length: 16 }).notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  scopes: text("scopes").array().notNull().default(sql`ARRAY['admin:read','admin:write']::text[]`),
  expiresAt: timestamp("expires_at"),
  revokedAt: timestamp("revoked_at"),
  lastUsedAt: timestamp("last_used_at"),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
  createdBy: varchar("created_by").notNull(),
});
export type McpServiceAccount = typeof mcpServiceAccounts.$inferSelect;

export const mcpAuditEvents = pgTable("mcp_audit_events", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  serviceAccountId: varchar("service_account_id"),
  toolName: text("tool_name").notNull(),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  reason: text("reason"),
  inputHash: text("input_hash"),
  beforeData: jsonb("before_data"),
  afterData: jsonb("after_data"),
  outcome: text("outcome").notNull(),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
});
export type McpAuditEvent = typeof mcpAuditEvents.$inferSelect;

export const mcpIdempotencyRecords = pgTable("mcp_idempotency_records", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  serviceAccountId: varchar("service_account_id").notNull(),
  idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
  inputHash: text("input_hash").notNull(),
  result: jsonb("result").notNull(),
  createdAt: timestamp("created_at").notNull().default(sql`now()`),
}, (table) => [
  uniqueIndex("mcp_idempotency_service_key_unique").on(table.serviceAccountId, table.idempotencyKey),
]);
export type McpIdempotencyRecord = typeof mcpIdempotencyRecords.$inferSelect;
