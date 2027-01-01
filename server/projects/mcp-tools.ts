import { libraryAccess, libraryInput, listLibrary, renameInput } from "./document-filing";
import { isFeatureEnabled } from "./feature-settings";
import { PROJECT_DOCUMENT_CATEGORIES } from "@shared/schema/projects";
import { registerDocumentRestore } from "./document-restore";
import { acceptedEquipment } from './accepted-equipment';
import { audit } from '../core/audit';
import { sql } from 'drizzle-orm';
import { allowanceLabor, transferLabor } from './transfer-labor';
import { canSync } from '../dtools/access';
import { forbidden } from '../lib/http';
import type { Db } from '../db';
import { importInitialEquipment, initialEquipment } from "./initial-equipment";
import type { Express } from "express4";
import { z } from "zod";
import { companyCamUrlField } from "@shared/projects/company-cam";
import { WIFI_FIELDS, WIFI_PASSWORD_KEYS, wifiTextField, wifiChangeRequestedField } from "@shared/projects/project-wifi";
import { laborSummary, plannedLaborSummary } from "@shared/projects/labor";
import { type Item, projectLaborFields, insertProjectSchema, insertItemSchema, technicianChecklistSectionsSchema, DROPDOWN_TYPES } from "@shared/schema/projects";
import { FEATURE_DEFINITIONS } from "@shared/projects/feature-settings";
import { routeOperation, MCP_FILE_LIMIT } from "./mcp-route-adapter";
import { uploadInput, validatedUpload, preflightFileOperation } from "./mcp-files";
import { daySummary, readDays, setDailyTask } from "./mcp-daily";
import { registerTool } from "../platform/mcp";
import type { Principal } from "../access/permissions";

const id = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);
const short = z.string().trim().min(1).max(255);
const empty = z.object({}).strict();
const project = insertProjectSchema.omit({
  createdById: true, calendarLastSyncAt: true, dtoolsLastSyncAt: true,
  dtoolsProjectId: true, dtoolsProjectNumber: true,
}).strict();
const projectCreate = z.object({
  name: short, clientName: z.string().max(255).optional(), siteAddress: z.string().max(2000).optional(),
  clientPhone: z.string().max(50).optional(), clientEmail: z.string().max(255).optional(),
  companyCamUrl: companyCamUrlField,
  notes: z.string().max(20000).optional(), scopeOfWork: z.string().max(20000).optional(),
  projectDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), fromTemplate: z.boolean().optional(),
  // WiFi Details (strings trimmed, max 200, "" stored as null).
  wifiCurrentName: wifiTextField.describe("Current WiFi network name"),
  wifiCurrentPassword: wifiTextField.describe("Current WiFi password; returned only by get/create/update project"),
  wifiChangeRequested: wifiChangeRequestedField.describe("Client wants the WiFi network changed"),
  wifiNewName: wifiTextField.describe("New WiFi network name"),
  wifiNewPassword: wifiTextField.describe("New WiFi password; returned only by get/create/update project"),
}).strict();
const projectUpdate = projectCreate.omit({ fromTemplate: true }).partial().extend({
  clientName: z.string().max(255).nullable().optional(),
  clientPhone: z.string().max(50).nullable().optional(),
  clientEmail: z.string().max(255).nullable().optional(),
  siteAddress: z.string().max(2000).nullable().optional(),
  notes: z.string().max(20000).nullable().optional(),
  scopeOfWork: z.string().max(20000).nullable().optional(),
  projectDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  status: z.enum(["Active", "Complete", "On Hold", "Archived"]).optional(),
}).strict();
export const MCP_PROJECT_CREATE_SCHEMA = projectCreate;
export const MCP_PROJECT_UPDATE_SCHEMA = projectUpdate;
const item = insertItemSchema.omit({
  projectId: true, updatedByUserId: true, status1UpdatedAt: true, status2UpdatedAt: true,
}).strict();
const itemWrite = z.object({
  ...projectLaborFields,
  itemName: z.string().min(1).max(2000).optional(),
  itemDescription: z.string().max(10000).optional(),
  group: z.string().max(100).optional(), location: z.string().max(255).optional(),
  itemType: z.string().max(100).optional(), system: z.string().max(255).optional(),
  qtyRequired: z.number().int().min(0).max(1000000).optional(),
  qtyOrdered: z.number().int().min(0).max(1000000).optional(),
  qtyFromLocker: z.number().int().min(0).max(1000000).optional().describe("Optional From Inventory quantity. A line marked Inventory with positive qtyRequired and zero qtyOrdered needs no additional count."),
  // Accepted so the bot gets the plain "needs a person" answer; a bot token can never set them (SPN-041).
  qtyStaged: z.number().int().min(0).max(1000000).optional(),
  qtyInstalled: z.number().int().min(0).max(1000000).optional(),
  costPerUnit: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).optional(),
  discount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).optional(),
  vendor: z.string().max(255).optional(), brand: z.string().max(255).optional(),
  modelPartSku: z.string().max(255).optional(), inBinReady: z.string().max(50).optional()
    .describe("Only a signed-in person may mark Yes. Staging sets Pickup 1 to Locker. Read back the item to verify."),
  installed: z.string().max(50).optional(), pickupLocation1: z.string().max(255).optional()
    .describe("Primary pickup location. Human staging confirms replacement of another location with Locker."),
  pickupLocation2: z.string().max(255).optional(), lastUpdatedStatus1: z.string().max(255).optional().describe("Only a person in Projects can select Inventory to reserve stock. Verify the quantity with inventory_reservation_overview."),
  lastUpdatedStatus2: z.string().max(255).optional(), installLocation: z.string().max(2000).optional(),
  serialMacIp: z.string().max(2000).optional(), comments: z.string().max(10000).optional(),
}).strict();
const option = z.object({
  type: z.enum(DROPDOWN_TYPES),
  value: short, sortOrder: z.number().int().min(0).max(10000).optional(),
  isActive: z.boolean().optional(), color: z.string().max(50).nullable().optional(),
}).strict();
type Definition = { name: string; method: string; path: string; scope: "read" | "write" | "settings" | "delete"; body: z.ZodObject<z.ZodRawShape>; confirm?: boolean; upload?: "document" | "manual"; binary?: boolean };
const definitions: Definition[] = [];
function tool(name: string, method: string, path: string, scope: Definition["scope"], body = empty, confirm = false, files: Pick<Definition, "upload" | "binary"> = {}) {
  definitions.push({ name, method, path, scope, body, confirm: confirm || method === "DELETE", ...files });
}
tool("list_projects", "GET", "/api/projects", "read");
tool("get_project", "GET", "/api/projects/:id", "read");
tool("create_project", "POST", "/api/projects", "write", projectCreate);
tool("update_project", "PATCH", "/api/projects/:id", "write", projectUpdate);
tool("delete_project", "DELETE", "/api/projects/:id", "delete");
tool("duplicate_project", "POST", "/api/projects/:id/duplicate", "write", z.object({ newName: short.optional() }).strict());
tool("format_project_scope", "POST", "/api/projects/:id/format-scope", "write", z.object({ scope: z.string().min(1).max(20000) }).strict());
tool("get_technician_checklist", "GET", "/api/projects/:id/technician-checklist", "read");
tool("generate_technician_checklist", "POST", "/api/projects/:id/technician-checklist/generate", "write", z.object({ force: z.boolean().optional() }).strict(), true);
tool("save_technician_checklist", "PATCH", "/api/projects/:id/technician-checklist", "write", z.object({ sections: technicianChecklistSectionsSchema, revision: z.string().min(1).max(100) }).strict());
tool("rename_project_document", "PATCH", "/api/project-documents/:id", "write", renameInput);
tool("list_project_documents", "GET", "/api/projects/:id/documents", "read");
tool("delete_project_document", "DELETE", "/api/project-documents/:id", "delete");
tool("list_project_items", "GET", "/api/projects/:projectId/items", "read");
tool("get_item", "GET", "/api/items/:id", "read");
tool("create_item", "POST", "/api/projects/:projectId/items", "write", itemWrite.omit({ itemDescription: true }));
tool("update_item", "PATCH", "/api/items/:id", "write", itemWrite.extend({
  qtyOrdered: itemWrite.shape.qtyOrdered.describe("Total units ordered, including a partial count or zero. On a change to Ordered, omission fills the new or current qtyRequired."),
}));
tool("list_inventory_deduction_outbox", "GET", "/api/internal/inventory-deduction-outbox", "read");
tool("duplicate_item", "POST", "/api/items/:id/duplicate", "write");
tool("delete_item", "DELETE", "/api/items/:id", "delete");
tool("rename_project_group", "PATCH", "/api/projects/:id/rename-group", "write", z.object({ field: z.enum(["system", "location"]), oldValue: short, newValue: short }).strict(), true);
tool("list_item_activity", "GET", "/api/items/:id/activity", "read");
tool("list_comment_counts", "GET", "/api/projects/:projectId/comment-counts", "read");
tool("list_item_locations", "GET", "/api/item-locations", "read");
tool("add_sop_statuses", "POST", "/api/dropdown-options/sop-statuses", "settings", empty, true);
tool("list_daily_checklists", "GET", "/api/projects/:id/daily-checklist", "read");
tool("set_daily_task", "PUT", "/api/projects/:id/daily-checklist", "write", z.object({
  date: z.iso.date(), revision: z.number().int().min(1).max(2147483646), rowId: z.string().min(1).max(128), done: z.boolean(),
}).strict());
tool("list_item_comments", "GET", "/api/items/:id/comments", "read");
tool("add_item_comment", "POST", "/api/items/:id/comments", "write", z.object({ content: z.string().min(1).max(10000) }).strict());
tool("list_dropdown_options", "GET", "/api/dropdown-options", "read");
tool("create_dropdown_option", "POST", "/api/dropdown-options", "settings", option.omit({ color: true }));
tool("update_dropdown_option", "PATCH", "/api/dropdown-options/:id", "settings", option.partial());
tool("delete_dropdown_option", "DELETE", "/api/dropdown-options/:id", "delete");
tool("reorder_dropdown_options", "POST", "/api/dropdown-options/reorder", "settings", z.object({ items: z.array(z.object({ id, sortOrder: z.number().int().min(0).max(10000) }).strict()).min(1).max(200) }).strict());
tool("get_feature_settings", "GET", "/api/settings/features", "read");
tool("set_feature_setting", "PATCH", "/api/settings/features", "settings", z.object({ id: z.enum(FEATURE_DEFINITIONS.map(f => f.id) as [string, ...string[]]), enabled: z.boolean() }).strict(), true);
tool("get_package_sync_settings", "GET", "/api/settings/package-sync", "read");
tool("set_package_sync_settings", "PATCH", "/api/settings/package-sync", "settings", z.object({ enabled: z.boolean() }).strict(), true);
tool("sync_project_calendar", "POST", "/api/projects/:id/sync-calendar", "write");
tool("sync_project_packages", "POST", "/api/projects/:id/sync-packages", "write");
tool("link_package_item", "POST", "/api/internal/package-item-links/link", "write",
  z.object({ packageId: short, projectItemId: id }).strict());
tool("unlink_package_item", "POST", "/api/internal/package-item-links/unlink", "write",
  z.object({ packageId: short, projectItemId: id }).strict());
tool("list_package_item_links", "GET", "/api/internal/package-item-links", "read");
tool("list_package_sync_log", "GET", "/api/internal/package-sync-log", "read");
tool("link_catalog_manuals", "POST", "/api/manuals/link-catalog", "write", empty, true);
tool("restore_manual", "PUT", "/api/manuals/:id/restore/content", "write", z.object({
  projectId: id, documentId: id, expectedFileName: z.string().min(1).max(500),
}).strict(), true);
tool("list_manuals", "GET", "/api/manuals", "read");
tool("add_manual_link", "POST", "/api/manuals/add-link", "write", z.object({
  name: short, url: z.string().max(1000).url().refine(value => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  }, "Use an HTTPS URL without credentials, query parameters or fragments"),
}).strict());
tool("rename_manual", "PATCH", "/api/manuals/:id", "write", z.object({ name: short }).strict());
tool("delete_manual", "DELETE", "/api/manuals/:id", "delete");
tool("list_item_manuals", "GET", "/api/items/:id/manuals", "read");
tool("list_project_manuals", "GET", "/api/projects/:id/item-manuals", "read");
tool("link_item_manual", "POST", "/api/items/:id/manuals", "write", z.object({ manualId: id }).strict());
tool("unlink_item_manual", "DELETE", "/api/item-manuals/:id", "delete");
tool("match_manuals", "POST", "/api/manuals/match", "write", z.object({ projectId: id.optional() }).strict(), true);
tool("ai_match_manuals", "POST", "/api/manuals/ai-match", "write", z.object({ manualIds: z.array(id).min(1).max(20) }).strict(), true);
// D-51: the D-Tools tools (status, project and product lists, import, import settings, sync now, scope refresh) were
// removed: ProTech OS no longer reads from D-Tools.
tool("upload_project_document", "POST", "/api/projects/:id/documents", "write", z.object({ category: z.enum(PROJECT_DOCUMENT_CATEGORIES), displayName: z.string().trim().min(1).max(240).optional() }).strict(), false, { upload: "document" });
tool("download_project_document", "GET", "/api/project-documents/:id/file", "read", empty, false, { binary: true });
tool("upload_manual", "POST", "/api/manuals/upload", "write", z.object({ name: short.optional() }).strict(), false, { upload: "manual" });
tool("download_manual", "GET", "/api/manuals/:id/file", "read", empty, false, { binary: true });
tool("download_manual_zip", "GET", "/api/manuals/download-zip", "read", empty, false, { binary: true });
tool("migrate_manuals_to_cloud", "POST", "/api/manuals/migrate-to-cloud", "settings", empty, true);
// import_csv and import_excel went with the CSV / Excel job import (cut list A10).
tool("export_project_csv", "GET", "/api/projects/:id/export/csv", "read", empty, false, { binary: true });
tool("export_project_excel", "GET", "/api/projects/:id/export/excel", "read", empty, false, { binary: true });
tool("list_admin_audit", "GET", "/api/admin/audit", "settings");

// Direct MCP action, with no second public upload route.
const initialImport = { name: "import_initial_equipment", method: "POST", scope: "write", confirm: true } as const;
export const MCP_TOOL_MANIFEST = [...definitions, initialImport];
const extraDescriptions: Record<string, string> = {
  update_project: "Update verified project fields only. Field history is read-only. Requires projects:write. Single project results may contain private contact and WiFi details.",
  delete_project: "Delete an authorized project with explicit confirmation. Lists with field history and their retained records are protected. Requires Projects management.",
  list_projects: "List materials projects with stored name and displayProjectName, which may describe equipment. Use the project ID to distinguish repeat work. historyOfId and historyJobId identify retained field history. Count equipment only on the primary list. Requires projects:read.",
  get_project: "Read the materials project, displayProjectName (may be equipment-derived), and its coreProjectId for Project Details and Rack Layout. Historical field lists have historyOfId and historyJobId, with no separate equipment commitment. OS admins also receive originalProposalDocumentId when a proposal PDF can be identified. Requires projects:read.",
  list_project_documents: "List crew uploads and floor plans. See projects_list_file_library for quotes, rack designs and restricted originals. See projects_list_field_reports for reports. Requires projects:read. Admins can check get_project for the original proposal.",
  rename_project_document: "Rename a project file using exact expectedFileName and descriptive displayName. Preserve extension and include brand, system, purpose, reference and revision when known. Does not change the original bytes or access. Signed proposals and report sources are protected.",
  upload_project_document: "Upload an intentional project file with fileName and canonical base64 data in file, up to 5 MiB. Set body.displayName with brand, system, purpose, reference and revision. Use Vendor Quote for dealer prices (OS admin with purchasing read), Rack Design for rack specs (rackbuilder read). Proposals require OS admin. Never upload reports or manuals here. Save reviewed text via projects_create_field_report, and manuals via projects_upload_manual. Requires projects:write.",
  download_project_document: "Download a project document by ID. Requires projects:read. Proposals are restricted to OS admins. Returns base64 content with MIME type and byteLength, maximum 5 MiB.",
  delete_project_document: "Delete a project document by ID. Requires projects:write, edit access and explicit confirmation. Proposals are restricted to OS admins.",
  sync_project_packages: "Sync exact project and shipment evidence when enabled. A unique PO or job number still needs separate line evidence. Confirm links with projects_list_package_item_links and inspect skipped matches with projects_list_package_sync_log. Do not treat a shipment as a receipt.",
  list_package_item_links: "Read durable package and material line pairs from Purchasing, manual links and verified sync. Filter by the materials projectId. Check split shipments individually.",
  unlink_package_item: "Remove a verified incorrect package and line pair. A new explicit link is required before automatic sync resumes for that package and materials list.",
  list_project_items: "List project items by room and system with estimated prewire, install and programming hours per unit and per line. Quantities read Required / Ordered. Inventory status alone is a source request. fulfilledFromInventory requires confirmed coverage for the full quantity from assigned stock or a recorded locker transfer. Check reservations before pulling. Staging and installation are separate. The Projects Labor column defaults to labor.planned.totalHours. Its breakdown uses labor.planned.installHours and labor.planned.programmingHours. projectLabor covers the full project before pagination. Its planned total includes separately identified projectLabor.allowance hours outside equipment groups. Set laborGroupBy to return sections instead of items. installed uses installed quantities, planned uses required quantities. Missing estimates are not zero. Requires projects:read.",
  get_item: "Read qtyRequired / qtyOrdered. Inventory status alone is a source request. fulfilledFromInventory requires confirmed coverage for the full quantity from assigned stock or a recorded locker transfer. Check reservations before pulling. Check staging (inBinReady), pickupLocation1, delivery and installation separately. Read an item with admin-only msrpCents and ourCostCents (null if unverified), per-unit estimates and the Projects Labor breakdown including separately recorded prewireHours. Use labor.planned for required quantities (default view) and labor.installed for installed quantities. Requires projects:read.",
  create_item: "Create a project item. Only a person can select Inventory or mark it staged or installed. Only OS admins can submit costPerUnit or discount. Optional prewireHoursPerUnit, installHoursPerUnit and programmingHoursPerUnit are estimates in decimal hours per unit, not actual time. Requires projects:write.",
  update_item: "Edit a project item. Only a person can choose Inventory in Projects. qtyFromLocker alone never reserves stock. Staging an Inventory line deducts once. Van, Onsite and installation never deduct. Only OS admins can submit costPerUnit or discount. An open equipment check in Receiving and staging blocks changes to the name, brand or SKU and new stock pulls, packing or installation. Receipts and corrections remain available. Only people may mark staged or installed. Staging sets pickupLocation1 to Locker with in-app confirmation for a different location. A person can undo a fresh change. When changing lastUpdatedStatus1 to Ordered, include qtyOrdered for a partial count or zero. Omit it to use qtyRequired from this update or the existing item. Set prewireHoursPerUnit, installHoursPerUnit and programmingHoursPerUnit in decimal hours, null to clear or zero for none. Requires projects:write.",
  list_comment_counts: "Find which materials have comments, by projectId. Read the thread with projects_list_item_comments.",
  list_item_locations: "List distinct room names already stored on imported equipment. Does not contact D-Tools.",
  add_sop_statuses: "Projects manage only. Append missing standard equipment statuses without replacing existing options. Confirm add_sop_statuses:all.",
  get_technician_checklist: "Read the original technician checklist by materials project id. Plans linked to an accepted proposal include workRelease, either pending_deposit or released. A customer or job mismatch holds completion even if an earlier deposit cleared. This applies even if a checklist already existed. This never regenerates a plan.",
  save_technician_checklist: "Save technician checklist sections with the current revision. While workRelease is pending_deposit, only planning is allowed.",
  list_daily_checklists: "Read dated crew checklists for project id, including workRelease for accepted drafts. Optionally filter by date. Use the revision and task or step id for projects_set_daily_task.",
  set_daily_task: "Mark one existing daily checklist row done or undone. New completions require deposit clearance for accepted drafts. Supply project id and body with date, revision, rowId and done. Does not change equipment staging or installation status.",
  list_manuals: "Find manual metadata by query or fileStatus (stored, missing or link). Missing files require a verified source before restoration.",
  link_catalog_manuals: "Link stored catalog manuals to exact manufacturer and model matches across projects. Existing links remain. Confirm link_catalog_manuals:all.",
  restore_manual: "Restore one missing manual by id from a stored Other project document PDF with matching filename and size, up to 4 MiB. Provide body.projectId, documentId and expectedFileName. Confirm restore_manual:<id>. Never overwrites a file.",
};

// Deliberate field allowlist: no authentication records, actor identities,
// contact details, storage paths, signed URLs, integration errors or secrets.
const safeFields = new Set([
  'displayProjectName', 'historyOfId', 'historyJobId',
  ...Object.keys(project.shape).filter(k => !["clientEmail", "clientPhone", "siteAddress", "clientName", ...WIFI_PASSWORD_KEYS].includes(k)),
  ...Object.keys(item.shape).filter(k => !["serialMacIp", "backend"].includes(k)),
  ...FEATURE_DEFINITIONS.map(f => f.id),
  ..."fulfilledFromInventory msrpCents ourCostCents allowanceLabor prewireHours installHours programmingHours".split(" "),
  ..."workRelease role projectsCreated itemsCreated rowsSkipped unmappedColumns migrated errorCount partialFailure".split(" "),
  ..."completed why whyInferred formatted history scheduler schedulerEnabled schedulerProcessLifetimeOnly schedulerReason products total missingItems unaccountedItems readyItems installedItems testedItems percentReady percentComplete matchScore changeType oldName newName systemState stageGroup stage priority completedDate createdDate modifiedDate isArchived".split(" "),
  ..."id projectId itemId manualId name status createdAt updatedAt projectDate extendedCost totalCost itemCount totalItems unstagedCount orderedCount installedCount readyCount dtoolsProjectId dtoolsProjectNumber dtoolsLastSyncAt type value color sortOrder isActive enabled success updatedCount count matched unmatched imported skipped failed settings features requestedFeatures effectiveFeatures definitions label description category parent requires configured connected available checklist needsGeneration stale pendingExpired sections tasks title text checked revision sourceHash generatedAt content fieldName oldValue newValue action fileName fileSize mimeType originalName documents category manual manuals items projects productId manufacturer model sku price quantity results summary runs runId trigger startedAt finishedAt nextCheckAt lastCheckedAt lastSuccessfulAt baselineEstablishedAt running importedCount skippedCount failedCount discoveredCount baselineCount projectNumber number alreadyImported localProjectId scope formattedScope changed warning warnings message oldLength newLength".split(" "),
]);
/** Project tools whose single-project result may carry contact and WiFi Details. */
export const PROJECT_DETAIL_TOOLS = ["get_project", "create_project", "update_project"];
const PROJECT_DETAIL_FIELDS = ["clientName", "clientPhone", "clientEmail", "siteAddress", ...WIFI_FIELDS];

/**
 * Deliberately expose contact and WiFi Details fields (passwords included)
 * only on single-project tools. Lists and every other tool keep the redaction.
 */
export function withProjectDetailFields(toolName: string, result: unknown, output: unknown): unknown {
  if (!PROJECT_DETAIL_TOOLS.includes(toolName) || !result || typeof result !== "object" || Array.isArray(result) || !output || typeof output !== "object") return output;
  const source = result as Record<string, unknown>;
  const next = { ...(output as Record<string, unknown>) };
  if (toolName === "get_project" && typeof source.originalProposalDocumentId === "string") {
    next.originalProposalDocumentId = source.originalProposalDocumentId;
  }
  for (const key of PROJECT_DETAIL_FIELDS) {
    next[key] = key === "wifiChangeRequested" ? source[key] === true : source[key] ?? null;
  }
  return next;
}

export function safeOutput(value: unknown, depth = 0): unknown {
  if (depth > 12) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 200).map(v => safeOutput(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([key]) => safeFields.has(key)).map(([key, v]) => [key, safeOutput(v, depth + 1)]));
  }
  if (typeof value === "string") return value.slice(0, 20000);
  return value;
}

function estimates(rows: Item[]) {
  return { installed: laborSummary(rows), planned: plannedLaborSummary(rows) };
}

function itemWithLabor(row: Item) {
  return { ...safeOutput(row) as Record<string, unknown>, labor: estimates([row]) };
}

function laborPage(rows: Item[], offset: number, limit: number, allowance: Awaited<ReturnType<typeof allowanceLabor>>, by?: "location" | "system" | "locationSystem") {
  const projectLabor = { ...estimates(rows), ...(allowance && { planned: plannedLaborSummary(rows, allowance), allowance }) };
  if (!by) {
    return { projectLabor, total: rows.length, offset, limit, data: rows.slice(offset, offset + limit).map(itemWithLabor) };
  }
  const groups = new Map<string, { location?: string; system?: string; items: Item[] }>();
  for (const row of rows) {
    const location = by === "system" ? undefined : row.location || "General";
    const system = by === "location" ? undefined : row.system || "Uncategorized";
    const key = JSON.stringify([location, system]);
    const group = groups.get(key) ?? { location, system, items: [] as Item[] };
    group.items.push(row);
    groups.set(key, group);
  }
  const data = [...groups.values()].slice(offset, offset + limit).map(({ items, location, system }) => ({
    location, system, itemCount: items.length, labor: estimates(items),
  }));
  return { projectLabor, total: groups.size, offset, limit, data };
}

/**
 * ProTech OS: the app's tools on the one ProTech OS MCP endpoint (plan §5), named projects_<tool>. Read tools
 * need projects:read; write, settings and delete tools need projects:write, and the token's user needs the
 * matching Projects level (role checks and feature gates in the routes still apply). The app's own MCP
 * credentials, audit table and user-admin tools are replaced by ProTech OS bot tokens and its audit log.
 */
export function registerProjectsTools(getApp: () => Promise<Express>) {
  registerDocumentRestore();
  registerTool({
    name:"projects_list_file_library", module:"projects", access:"read", strictInput:true,
    permitted: p => libraryInput.shape.category.options.some(c => libraryAccess(p,c)),
    description:"Find project files outside crew Documents. Vendor Quote requires OS admin and purchasing read. Report Source requires OS admin and drive read. Rack Design requires rackbuilder read. All require projects read. Omit jobId for unlinked projects. For visit text use projects_list_field_reports. Use projects_download_project_document for authorized originals.",
    input:{...libraryInput.shape, limit:z.number().int().min(1).max(100).default(50),offset:z.number().int().min(0).max(100000).default(0)},
    handler:async ({limit,offset,...filter},{db,principal})=>{
      if (!await isFeatureEnabled("project_documents")) throw forbidden();
      const rows = await listLibrary(db,principal,filter);
      return {data:rows.slice(offset,offset+limit),total:rows.length,limit,offset};
    }
  });
  const info = (name: string, description: string, data: unknown) =>
    registerTool({ name: `projects_${name}`, module: "projects", access: "read", description, input: {}, handler: async () => data });
  registerTool({
    name: "projects_accepted_equipment", module: "projects", access: "write", permitted: canSync, strictInput: true,
    description: "D-Tools sync administrators. Preview or import a missing list for one authorized active converted job from the complete accepted version and project in a pinned refresh. No existing lists, changes, historical sweep, purchases or stock actions. Check prior orders separately. Apply requires accepted_equipment:<jobId>:<quoteId>.",
    input: { jobId: z.uuid(), sourceId: z.uuid(), quoteId: z.uuid(), propertyId: z.uuid().optional().describe("Verified site for a job without a property. Must belong to this client."), runId: z.number().int().positive(),
      mode: z.enum(["preview","apply"]), confirm: short.optional() },
    async handler({ mode, confirm, ...target }, { db, req }) {
      if (mode === 'apply' && confirm !== `accepted_equipment:${target.jobId}:${target.quoteId}`)
        throw forbidden("Confirm the exact job and quote.");
      return acceptedEquipment(db, target, mode, req);
    },
  });
  registerTool({
    name: "projects_confirm_order_review", module: "projects", access: "write", permitted: canSync, strictInput: true,
    description: "Only after an authorized reconciliation of existing vendor orders and approved variants, remove the duplicate-order hold on one imported materials list. Supply an evidence reference. Does not approve or place orders.",
    input: { projectId: z.uuid(), jobId: z.uuid(), quoteId: z.uuid(), evidence: short.min(8),
      confirm: short.describe("Exactly reviewed_orders:<projectId>:<quoteId>") },
    async handler({ projectId, jobId, quoteId, evidence, confirm }, { db, req }) {
      if (confirm !== `reviewed_orders:${projectId}:${quoteId}`) throw forbidden("Confirm the exact order review.");
      return db.transaction(async tx => {
        const result = await tx.execute(sql`update projects.accepted_equipment a set review_orders=false
          from projects.projects p where p.id=a.project_id and p.core_project_id=a.job_id and p.dtools_project_id=a.source_id
          and a.project_id=${projectId} and a.job_id=${jobId} and a.quote_id=${quoteId} and a.review_orders returning a.project_id`);
        if (!result.rows.length) throw forbidden("Check the imported list, job, quote and current hold.");
        await audit(tx, req, { module: "projects", action: "projects.confirm_order_review", entity: "project",
          entityId: projectId, after: { jobId, quoteId, evidence } });
        return { projectId, reviewOrders: false };
      });
    },
  });
  registerTool({
    name: "projects_transfer_labor", module: "projects", access: "write", permitted: canSync, strictInput: true,
    description: "Admin with D-Tools sync access. Preview or fill blank estimates from one exact linked archived project. Reconciles per-unit installation, programming and explicitly identified prewire with the source header. No equipment, stock, pricing, contract or purchasing changes. Pin the run and check preview before applying.",
    input: { projectId: id, sourceId: z.uuid(), runId: z.number().int().positive(), mode: z.enum(["preview","apply"]),
      confirm: short.optional().describe("Apply requires transfer_labor:<projectId>.") },
    async handler({ projectId, sourceId, mode, runId, confirm }, { db, principal }) {
      if (mode === 'apply' && confirm !== `transfer_labor:${projectId}`) throw new Error("Confirm the exact target project.");
      return db.transaction(tx => transferLabor(tx, projectId, sourceId, { mode, runId, userId: principal.userId }));
    },
  });
  registerTool({
    name: `projects_${initialImport.name}`, module: "projects", access: "write", strictInput: true,
    description: "With projects:write and approved scope, load a verified, converted D-Tools job's entire equipment list once into an existing empty active materials project. Check client/site first. Only admins may supply costPerUnit. A verified project UUID enables automatic per-unit labor from the archived project now or after refresh. Combined hours are receipt-only. No merge, orders, inventory, client contact or purchasing release. Replay identical inputs only.",
    input: { projectId: id, body: initialEquipment, confirm: short.describe("Exactly import_initial_equipment:<projectId>.") },
    async handler({ projectId, body, confirm }, { db, principal }) {
      if (confirm !== `import_initial_equipment:${projectId}`) throw new Error("Confirm the exact target project.");
      if (!principal.isAdmin && body.lines.some(line => line.costPerUnit !== undefined)) throw forbidden('Only administrators can import prices.');
      return importInitialEquipment(db, principal.userId, projectId, body);
    },
  });
  info("get_app_overview", "Application capabilities, safety boundaries and tool scopes.", {
    purpose: "Protech project equipment, procurement, installation and integration management",
    architecture: "Runs inside ProTech OS; tools call the same authorized route handlers and feature gates as the UI.",
    scopes: ["projects:read", "projects:write"],
    confirmation: "Destructive/bulk operations require confirm equal to tool_name:target_id (or tool_name:all), using the tool name without the projects_ prefix.",
    limitations: "Files are bounded to 5 MiB; initial equipment up to 500 approved lines, no CSV/Excel import; export up to 2000 items; ZIP/migration up to 50 manuals/5 MiB total. External manual URLs are never fetched. Users and tokens are managed in ProTech OS.",
    tools: MCP_TOOL_MANIFEST.map(({ name, scope, confirm }) => ({ name: `projects_${name}`, scope, confirmationRequired: confirm })),
  });
  info("list_features", "Implemented feature definitions; use projects_get_feature_settings for current gates.", FEATURE_DEFINITIONS);
  info("get_data_model", "Public entity relationships, without authentication data.", {
    projects: "Projects own equipment items, documents and a versioned technician checklist.",
    items: "Equipment, quantities, costs, status, comments and per-unit install and programming estimates. Use projects_list_project_items for section and project totals.",
    manuals: "Product manual metadata linked to items by item-manual relationships.",
    settings: "Dropdown configuration and feature switches.",
  });
  for (const def of definitions) {
    let operation: ReturnType<typeof routeOperation> | undefined;
    const paramNames = Array.from(def.path.matchAll(/:([a-zA-Z]+)/g)).map(m => m[1]);
    const shape: Record<string, z.ZodType> = {};
    for (const name of paramNames) shape[name] = id;
    if (def.method !== "GET") shape.body = def.body;
    if (def.upload) shape.file = uploadInput;
    if (def.method === "GET" && !def.binary) {
      shape.offset = z.number().int().min(0).max(100000).default(0);
      shape.limit = z.number().int().min(1).max(100).default(50);
    }
    if (["list_package_item_links", "list_package_sync_log"].includes(def.name)) shape.projectId = id.optional();
    if (def.name === "list_package_sync_log") shape.decision = z.enum(["matched", "unmatched", "ambiguous", "applied", "skipped", "no_mapping"]).optional();
    if (def.name === "list_project_items") {
      shape.laborGroupBy = z.enum(["location", "system", "locationSystem"]).optional()
        .describe("Return paginated labor sections instead of items. locationSystem splits each room by system.");
    }
    if (def.name === "list_daily_checklists") shape.date = z.iso.date().optional();
    if (def.name === "list_manuals") {
      shape.fileStatus = z.enum(["stored", "link", "missing"]).optional();
      shape.query = z.string().trim().min(1).max(120).optional();
    }
    if (def.confirm) shape.confirm = z.string().max(220).describe(`Exactly ${def.name}:<target id>, or ${def.name}:all when there is no target id.`);
    registerTool({
      name: `projects_${def.name}`,
      module: "projects",
      access: def.method === "GET" ? "read" : "write",
      strictInput: !!extraDescriptions[def.name],
      description: extraDescriptions[def.name] ?? `${def.name.replace(/_/g, " ")}. Requires projects:${def.method === "GET" ? "read" : "write"}. Existing role checks and feature gates apply.${def.confirm ? " Explicit confirmation required; may overwrite or delete data." : ""}${def.upload ? " Supply fileName and canonical base64 data in file; maximum 5 MiB." : ""}${def.binary ? " Returns base64 content with MIME type and byteLength, maximum 5 MiB." : ""}${PROJECT_DETAIL_TOOLS.includes(def.name) ? " Result includes contact details and WiFi Details (wifiCurrentName, wifiCurrentPassword, wifiChangeRequested, wifiNewName, wifiNewPassword). Keep app logins out of these fields. Admins can check counts with projects_account_status and manage logins in the project Passwords panel." : def.name === "list_projects" ? " WiFi names and passwords are never listed; only wifiChangeRequested." : ""}`,
      input: shape,
      async handler(raw, { principal, db }: { principal: Principal; db: Db }) {
        // Strict validation avoids accidental unrecognized arguments.
        const args = z.object(shape).strict().parse(raw) as Record<string, any>;
        const params = Object.fromEntries(paramNames.map(name => [name, String(args[name])]));
        if (def.confirm && args.confirm !== `${def.name}:${Object.values(params)[0] || "all"}`) {
          throw new Error("Explicit destructive confirmation does not match the operation and target");
        }
        if (def.name === "list_daily_checklists") {
          const plan = await readDays(await getApp(), principal, params.id);
          const days = plan.days.filter(d => !args.date || d.date === args.date);
          const data = days.slice(args.offset, args.offset + args.limit).map(daySummary);
          if (JSON.stringify(data).length > 250000) throw new Error("Result too large. Request a single date.");
          return { data, total: days.length, offset: args.offset, limit: args.limit, ...(plan.workRelease ? { workRelease: plan.workRelease } : {}) };
        }
        if (def.name === "set_daily_task") return setDailyTask(await getApp(), principal, params.id, args.body);
        operation ??= routeOperation(await getApp(), def.method, def.path);
        const upload = def.upload ? validatedUpload(def.upload, args.file) : undefined;
        await preflightFileOperation(def.name, params, args.body || {});
        let result = await operation(principal, params, args.body || {}, ["list_admin_audit", "list_inventory_deduction_outbox", "list_package_item_links", "list_package_sync_log"].includes(def.name) ? { limit: args.limit, offset: args.offset, ...(args.projectId ? { projectId: args.projectId } : {}), ...(args.decision ? { decision: args.decision } : {}) } : {}, upload, def.binary);
        // The operation already succeeded (failures reject above). An empty body, such as a 204, becomes success.
        if (result === undefined || result === "") result = { success: true };
        if (result && typeof result === "object" && Array.isArray((result as any).errors)) {
          result = { ...result, errorCount: (result as any).errors.length, partialFailure: (result as any).errors.length > 0 };
        }
        if (def.name === "list_admin_audit") result = (result as any[]).map(({ id, action, createdAt }) => ({ id, action, createdAt }));
        // These application routes wrap lists or key them by item id. Convert them to the same bounded, pageable shape.
        if (def.name === "list_comment_counts") result = Object.entries(result as Record<string, number>)
          .sort(([a], [b]) => a.localeCompare(b)).map(([itemId, count]) => ({ itemId, count }));
        if (def.name === "list_manuals" && Array.isArray(result)) {
          const term = args.query?.toLowerCase();
          const rows = result.filter(m => (!args.fileStatus || args.fileStatus === m.fileStatus) &&
            (!term || [m.name, m.fileName].some(v => String(v).toLowerCase().includes(term))));
          const data = rows.slice(args.offset, args.offset + args.limit).map(m => ({
            ...safeOutput(m) as Record<string, unknown>, fileStatus: m.fileStatus,
          }));
          if (JSON.stringify(data).length > 250000) throw new Error("Result too large. Request fewer records.");
          return { data, total: rows.length, offset: args.offset, limit: args.limit };
        }
        if (def.name === "add_sop_statuses" || def.name === "link_catalog_manuals") return { added: (result as { added: string[] | number }).added };
        if (def.name === "restore_manual") return { id: params.id, restored: true, size: (result as { size: number }).size };
        if (def.name === "list_project_manuals") result = Object.entries(result as Record<string, unknown>).map(([itemId, manuals]) => ({ itemId, manuals }));
        if (def.name === "list_item_activity" && Array.isArray(result)) {
          result = result.filter(row => !["serialMacIp", "backend", "updatedByUserId"].includes(row.fieldName));
        }
        const offset = Number(args.offset || 0);
        const limit = Number(args.limit || 100);
        const projected = def.name === "list_project_items" && Array.isArray(result)
          ? laborPage(result, offset, limit, await allowanceLabor(db, params.projectId!), args.laborGroupBy)
          : def.name === "get_item" ? itemWithLabor(result as Item)
          : ["list_inventory_deduction_outbox", "list_package_item_links", "list_package_sync_log", "sync_project_packages"].includes(def.name) ? result : def.binary ? result : def.name === "list_admin_audit"
          ? { data: safeOutput(result), offset, limit, hasMore: (result as any[]).length === limit }
          : Array.isArray(result)
          ? { data: safeOutput(result.slice(offset, offset + limit)), total: result.length, offset, limit }
          : safeOutput(result);
        // Contact and WiFi Details only on single-project tools; lists stay redacted.
        const output = withProjectDetailFields(def.name, result, projected);
        if (JSON.stringify(output).length > (def.binary ? Math.ceil(MCP_FILE_LIMIT / 3) * 4 + 1000 : 250000)) throw new Error("Result too large; request fewer records");
        return output;
      },
    });
  }
}
