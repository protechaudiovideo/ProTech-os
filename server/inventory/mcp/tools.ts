import { z } from "zod";
import {
  insertItemSchema, insertFolderSchema, insertFolderGroupSchema,
  insertFolderSectionSchema, insertLocationSchema, updateAppSettingsSchema,
  batchUpdateItemsSchema, createUserSchema, projectWebhookSchema,
  voiceParseRequestSchema, voiceConfirmRequestSchema,
  voiceCreateRequestSchema, voiceDeleteRequestSchema,
} from "@shared/schema/inventory";
import { deductionLinkSchema, deductionListSchema, deductionFlagListSchema } from "@shared/inventory/project-deductions";
import { sendTestReservedConflictAlert } from "./test-reserved-conflict-alert";

interface ToolDefinition {
  name: string;
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
  admin?: boolean;
  readOnly?: boolean;
  destructive?: boolean;
  openWorld?: boolean;
}
export interface ApiInventoryTool extends ToolDefinition {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  upload?: { field: string; kind: "csv" | "image" | "audio" };
  duplicate?: boolean;
}
export type InventoryTool = ApiInventoryTool | (ToolDefinition & { execute: () => Promise<unknown> });

const id = z.string().min(1).max(200);
const ids = z.array(id).min(1).max(1000);
const empty = z.object({});
const folderQuery = z.object({ folderId: id });
const idArgs = z.object({ id });
const dataArgs = (data: z.ZodTypeAny) => z.object({ data });
const editArgs = (data: z.ZodTypeAny) => z.object({ id, data });
const read = (name: string, description: string, path: string, schema = empty, admin = false): ApiInventoryTool =>
  ({ name, description, method: "GET", path, schema, readOnly: true, admin });
const write = (name: string, description: string, method: ApiInventoryTool["method"], path: string, schema: z.ZodObject<z.ZodRawShape>, admin = false, destructive = false): ApiInventoryTool =>
  ({ name, description, method, path, schema, admin, destructive });
const fileArgs = {
  base64: z.string().min(1).max(4_000_000).describe("File bytes encoded as base64, without a data-URL prefix; maximum 3 MB decoded."),
  filename: z.string().min(1).max(120),
  mimeType: z.string().max(100),
};
const logsQuery = z.object({
  query: z.object({
    userId: id.optional(), entityType: z.string().optional(),
    startDate: z.string().optional(), endDate: z.string().optional(),
  }).default({}),
});
const itemUpdates = insertItemSchema.partial();
const userUpdates = z.object({
  role: z.enum(["admin", "technician", "viewer"]).optional(),
  isDisabled: z.boolean().optional(),
});

// Every destination is fixed here. Clients cannot supply arbitrary URLs,
// HTTP headers, or skip-audit/deferred-alert flags.
export const inventoryTools: InventoryTool[] = [
  read("get_current_user", "Read the account and role used by this MCP connection.", "/api/auth/me"),
  read("list_locations", "List all inventory locations, including Projects.", "/api/locations"),
  read("get_location", "Read a location by ID or slug.", "/api/locations/:id", idArgs),
  read("get_location_page", "Read a location's folders, items, groups, sections and breadcrumbs.", "/api/locations/:locationId/page-data",
    z.object({ locationId: id, query: z.object({ folderId: id.optional() }).default({}) })),
  write("create_location", "Create an inventory location.", "POST", "/api/locations", dataArgs(insertLocationSchema), true),
  write("update_location", "Rename a location or change its icon, color and order.", "PATCH", "/api/locations/:id", editArgs(insertLocationSchema.partial()), true),
  write("delete_location", "Permanently delete an empty location. The app rejects locations with folders.", "DELETE", "/api/locations/:id", idArgs, true, true),
  read("list_folders", "List folders within a location or parent folder.", "/api/folders",
    z.object({ query: z.object({ locationId: id.optional(), parentFolderId: id.optional() }).default({}) })),
  read("list_all_folders", "List all folders across locations.", "/api/folders/all"),
  read("get_folder", "Read a folder.", "/api/folders/:id", idArgs),
  read("get_folder_breadcrumbs", "Read the full location/folder path.", "/api/folders/:id/breadcrumbs", idArgs),
  write("create_folder", "Create a folder or subfolder.", "POST", "/api/folders", dataArgs(insertFolderSchema)),
  write("update_folder", "Rename a folder or change its icon/color.", "PATCH", "/api/folders/:id",
    editArgs(z.object({ name: z.string().min(1).optional(), icon: z.string().nullable().optional(), iconColor: z.string().nullable().optional() }))),
  write("delete_folder", "Delete an empty folder; the app rejects folders with items or subfolders. Obtain user approval first.", "DELETE", "/api/folders/:id", idArgs, false, true),
  write("reorder_folders", "Set the order of folders using folder IDs.", "POST", "/api/folders/reorder", dataArgs(z.object({ folderIds: ids }))),
  read("list_groups", "List groups within a folder.", "/api/folder-groups", z.object({ query: folderQuery })),
  read("get_group", "Read a folder group.", "/api/folder-groups/:id", idArgs),
  write("create_group", "Create an item group inside a folder.", "POST", "/api/folder-groups", dataArgs(insertFolderGroupSchema)),
  write("update_group", "Rename or reorder a group.", "PATCH", "/api/folder-groups/:id", editArgs(insertFolderGroupSchema.partial())),
  write("delete_group", "Delete a group using the app's normal group deletion behavior.", "DELETE", "/api/folder-groups/:id", idArgs, false, true),
  write("reorder_groups", "Set group order using group IDs.", "POST", "/api/folder-groups/reorder", dataArgs(z.object({ groupIds: ids }))),
  read("list_sections", "List folder sections.", "/api/folder-sections", z.object({ query: folderQuery })),
  read("get_section", "Read a folder section.", "/api/folder-sections/:id", idArgs),
  write("create_section", "Create a folder section.", "POST", "/api/folder-sections", dataArgs(insertFolderSectionSchema)),
  write("update_section", "Update a folder section.", "PATCH", "/api/folder-sections/:id", editArgs(insertFolderSectionSchema.partial())),
  write("delete_section", "Delete a folder section.", "DELETE", "/api/folder-sections/:id", idArgs, false, true),
  write("reorder_folder_contents", "Reorder mixed sections, groups and items inside a folder.", "POST", "/api/folders/:folderId/reorder-contents",
    z.object({ folderId: id, data: z.object({ orderedList: z.array(z.object({ type: z.enum(["section", "group", "item"]), id })).max(1000) }) })),
  read("list_items", "List all items inside a folder.", "/api/items", z.object({ query: folderQuery })),
  read("search_items", "Search names, tags, barcodes, folders and groups, including reserved project items with reservation details and available quantities (available already excludes units promised to jobs; see promisedTo).", "/api/items/search",
    z.object({ query: z.object({ q: z.string().optional(), category: z.enum(["device", "equipment", "consumable", "wire"]).optional(), locationId: id.optional(), folderId: id.optional() }).default({}) })),
  read("check_availability", "How many of a product are truly free: stock on hand outside project folders, minus units already promised to jobs (job lines in the Inventory status), plus what already sits in project folders. Use this before promising stock to a job.", "/api/availability",
    z.object({ query: z.object({ q: z.string().min(2).max(100) }) })),
  read("get_item", "Read all fields of an inventory item.", "/api/items/:id", idArgs),
  read("read_item_image", "Read an item's saved product photo as an MCP image for visual inspection.", "/api/items/:id", idArgs),
  read("find_item_by_barcode", "Find an inventory item by barcode.", "/api/items/barcode/:barcode", z.object({ barcode: id })),
  read("list_items_by_order", "Read items in manual display order.", "/api/items/by-sort-order", z.object({ query: folderQuery })),
  read("filter_items_by_tags", "Filter a folder's items by comma-separated tags.", "/api/items/filter-by-tags",
    z.object({ query: z.object({ folderId: id, tags: z.string() }) })),
  read("list_low_stock", "Read items requiring replenishment.", "/api/items/low-stock"),
  write("create_item", "Create an item with quantity, condition, group, barcode, tags, wire length, costs and low-stock settings.", "POST", "/api/items", dataArgs(insertItemSchema)),
  write("update_item", "Update item details, quantity, consumable/project status, tracking mode, tags, prices or low-stock dismissal. Audit logs and alerts are always enabled.", "PATCH", "/api/items/:id", editArgs(itemUpdates)),
  { ...write("duplicate_item", "Copy an item to a specified folder, preserving its details but not its source-project identity.", "POST", "/api/items",
    z.object({ id, targetFolderId: id, name: z.string().min(1).optional() })), duplicate: true },
  write("delete_item", "Permanently delete an item; obtain user approval first.", "DELETE", "/api/items/:id", idArgs, false, true),
  write("batch_update_items", "Set quantities, adjust quantity by a delta, change status, or move multiple items.", "POST", "/api/items/batch", dataArgs(batchUpdateItemsSchema)),
  write("batch_delete_items", "Permanently delete multiple items; obtain user approval first.", "DELETE", "/api/items/batch", dataArgs(z.object({ itemIds: ids })), false, true),
  write("move_items", "Move items into a folder/group, optionally splitting off a quantity.", "POST", "/api/items/move",
    dataArgs(z.object({ itemIds: ids, targetFolderId: id, targetGroupId: id.nullable().optional(), quantity: z.number().int().positive().optional() }))),
  write("reorder_items", "Set manual item display order.", "POST", "/api/items/reorder", dataArgs(z.object({ itemIds: ids }))),
  read("export_inventory_csv", "Export inventory as CSV text.", "/api/items/export"),
  { ...write("import_inventory_csv", "Import CSV rows into a folder; existing import validation and audit behavior apply.", "POST", "/api/folders/:folderId/import-csv",
    z.object({ folderId: id, csv: z.string().min(1).max(4_000_000) })), upload: { field: "file", kind: "csv" } },
  { ...write("upload_item_image", "Attach an image to an item from base64 file bytes.", "POST", "/api/items/:id/image",
    z.object({ id, ...fileArgs })), upload: { field: "image", kind: "image" } },
  write("delete_item_image", "Remove an item's image.", "DELETE", "/api/items/:id/image", idArgs, false, true),
  read("get_inventory_stats", "Read inventory totals and low-stock statistics.", "/api/stats"),
  read("get_public_settings", "Read shared appearance settings.", "/api/settings/public"),
  read("get_settings", "Read app settings; saved secret values are redacted.", "/api/settings", empty, true),
  write("update_settings", "Update app settings, Slack and SMS integration configuration. Existing secret values are never returned.", "PATCH", "/api/settings", dataArgs(updateAppSettingsSchema), true),
  read("list_users", "Read users and roles; password hashes and reset tokens are never returned.", "/api/users", empty, true),
  write("create_user", "Create a user with an admin, technician or viewer role.", "POST", "/api/users", dataArgs(createUserSchema), true),
  write("update_user", "Update a user's role or disabled state.", "PATCH", "/api/users/:id", editArgs(userUpdates), true),
  write("delete_user", "Delete a user; obtain user approval first. Existing self-deletion restrictions apply.", "DELETE", "/api/users/:id", idArgs, true, true),
  read("list_audit_logs", "Read audit history, optionally filtered by user, entity and dates.", "/api/audit-logs", logsQuery),
  read("export_audit_logs_csv", "Export the full audit history as CSV text.", "/api/audit-logs/export"),
  write("flush_alerts", "Deliver queued inventory alerts via the app's notification channels.", "POST", "/api/alerts/flush",
    dataArgs(z.object({ alerts: z.array(z.object({ itemId: id, itemName: z.string(), alertType: z.string(), status: z.string().optional(), locationPath: z.string().optional() })).max(1000) }))),
  read("list_sms_approved_numbers", "List approved SMS command senders.", "/api/sms/approved-numbers", empty, true),
  write("add_sms_approved_number", "Authorize a phone number to send inventory commands.", "POST", "/api/sms/approved-numbers",
    dataArgs(z.object({ phone: z.string().min(1), label: z.string().optional() })), true),
  write("delete_sms_approved_number", "Remove SMS authorization for a phone number.", "DELETE", "/api/sms/approved-numbers/:id", idArgs, true, true),
  read("list_sms_logs", "Read SMS command processing history.", "/api/sms/logs", empty, true),
  write("run_sms_command", "Process a text command through the SMS bridge. This can change inventory; obtain approval for requested changes.", "POST", "/api/sms/test",
    dataArgs(z.object({ message: z.string().min(1) })), true),
  read("list_voice_aliases", "Read spoken-name to product-name aliases.", "/api/voice-aliases", empty, true),
  write("create_voice_alias", "Create a spoken product-name alias.", "POST", "/api/voice-aliases",
    dataArgs(z.object({ spokenName: z.string().min(1), canonicalName: z.string().min(1) })), true),
  write("delete_voice_alias", "Remove a product-name alias.", "DELETE", "/api/voice-aliases/:id", idArgs, true, true),
  write("import_voice_aliases_csv", "Import aliases from CSV, optionally replacing existing aliases.", "POST", "/api/voice-aliases/upload-csv",
    dataArgs(z.object({ csvContent: z.string().min(1).max(4_000_000), replaceExisting: z.boolean().default(false) })), true, true),
  { ...write("transcribe_audio", "Transcribe base64 audio into an inventory command without executing it.", "POST", "/api/voice/transcribe",
    z.object(fileArgs)), readOnly: true, upload: { field: "audio", kind: "audio" } },
  { ...write("normalize_transcript", "Normalize product names in a transcript without modifying inventory.", "POST", "/api/voice/normalize",
    dataArgs(z.object({ transcript: z.string().min(1) }))), readOnly: true },
  { ...write("parse_voice_command", "Parse a transcript and find candidate items, without executing changes.", "POST", "/api/voice/parse",
    dataArgs(voiceParseRequestSchema)), readOnly: true },
  write("confirm_voice_command", "Execute a parsed inventory command on a chosen item, with audit history.", "POST", "/api/voice/confirm", dataArgs(voiceConfirmRequestSchema)),
  write("create_item_from_voice", "Create an item from a confirmed voice command.", "POST", "/api/voice/create", dataArgs(voiceCreateRequestSchema)),
  write("delete_item_from_voice", "Delete an item from a confirmed voice command.", "POST", "/api/voice/delete", dataArgs(voiceDeleteRequestSchema), false, true),
  write("sync_project_item", "Apply a Projects webhook event using the server's integration credential. May move/create/delete inventory according to project status; obtain approval first.", "POST", "/api/integrations/projects/webhook",
    dataArgs(projectWebhookSchema), true, true),
  read("list_project_deductions", "Read the Projects deduction ledger and current revertMode (flag or restore), filtered by result, project ID or project name. Includes cycle and restore records.", "/api/integrations/projects/deductions",
    z.object({ query: deductionListSchema.default({} as never) })),
  write("link_project_item", "Explicitly map a Projects item to an inventory item, then retry a pending deduction exactly once. This can deduct stock.", "POST", "/api/integrations/projects/links",
    dataArgs(deductionLinkSchema), false, true),
  write("retry_project_deduction", "Retry the latest needs_match or needs_review Projects deduction using its original quantity. Applied and ignored cycles never deduct again.", "POST",
    "/api/integrations/projects/deductions/:projectItemId/retry", z.object({ projectItemId: z.string().min(1).max(500) }), false, true),
  read("list_project_deduction_flags", "List revert review flags by project or Projects item; defaults to unresolved flags. Includes missing restore-target reviews; listing never changes inventory.", "/api/integrations/projects/deduction-flags",
    z.object({ query: deductionFlagListSchema.default({} as never) })),
  write("resolve_project_deduction_flag", "Mark a revert review flag resolved without restoring or otherwise changing inventory. Safe to repeat.", "POST",
    "/api/integrations/projects/deduction-flags/:flagId/resolve", z.object({ flagId: id })),
  {
    name: "send_test_reserved_conflict_alert",
    description: "Send one clearly marked test alert to the configured Gavin webhook. This sends externally in production; obtain user approval first. Does not modify inventory or flags. One attempt per minute per server instance.",
    schema: empty.strict(),
    readOnly: false,
    openWorld: true,
    execute: sendTestReservedConflictAlert,
  },
];

export function canUseTool(tool: InventoryTool, role: string) {
  return (!tool.admin || role === "admin") && (tool.readOnly || role !== "viewer");
}
