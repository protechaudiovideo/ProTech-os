// ProTech Projects (Materials Checklist) → projects schema (docs/features/projects.md, "ProTech OS status").
// The app runs in ProTech OS as a sub-app bridge with its own table and column names, so every table is
// copied as it is, keeping its ids. That keeps the links to Inventory (inventory.items.source_item_id, the
// deduction ledger, explicit links and review flags all hold Projects item ids) and the package-sync log.
// Source schema: the app's Drizzle schema (shared/schema.ts and shared/models), which includes what its
// start-up guards add.
//
// People: the columns that held the app's user ids (who made a project, changed an item, uploaded a file,
// ...) now hold ProTech OS user ids, so each is mapped by email; one with no ProTech OS user becomes empty
// (the row is still copied, with the name the app stored) and is listed under "People not matched".
// Customers: projects carry the client's name, email, phone and address but ProTech OS has no customer
// column on them, so the client details only go through the customer matching for the unmatched list.
import {
  adminAuditLogs, dropdownOptions, dtoolsImportBaseline, dtoolsImportRuns, dtoolsImportSettings, featureSettings, inventoryDeductionOutbox,
  itemActivityLog, itemComments, itemManuals, items, packageItemLinks, packageSyncLog, packageSyncState, productManuals, projectDocuments, projects,
  technicianChecklists,
} from '@shared/schema/projects';
import { keyCols, keyText } from '../keys';
import { loadSourceUsers, type SourceUser } from '../matching';
import { pick, type Copier, type CopyStep, type Row, type StepContext } from '../types';

/** The app writes this when it does not know who acted (admin_audit_logs.actor_id is required). */
export const UNKNOWN_ACTOR = 'unknown';

/** The unique pair that identifies package_item_links and package_sync_state rows (no id column). */
const PACKAGE_PAIR = ['package_id', 'project_item_id'];

async function readUsers(ctx: StepContext) {
  ctx.state.users = await loadSourceUsers(ctx.source, { table: 'users', id: 'id', email: 'email', name: ['first_name', 'last_name'] });
}

/** A source user id → the ProTech OS user id with the same email, or null (listed as unmatched). */
function person(ctx: StepContext, sourceId: unknown, what: string, ref: string): string | null {
  if (sourceId === null || sourceId === undefined || sourceId === '') return null;
  const u = (ctx.state.users as Map<string, SourceUser>).get(String(sourceId));
  return ctx.person(u?.email, { name: u?.name || `Projects user ${sourceId}`, what, ref });
}

/** A step for a table that keeps its columns, with optional user-id columns mapped to ProTech OS people. */
function table(
  key: string,
  label: string,
  target: CopyStep['target'],
  columns: string[],
  opts: { people?: string[]; what?: string; sourceKey?: string | string[]; replaceSeeded?: boolean; money?: CopyStep['money'] } = {},
): CopyStep {
  const people = opts.people ?? [];
  const sourceKey = opts.sourceKey ?? 'id';
  return {
    key,
    label,
    source: { table: key, key: sourceKey, columns },
    target,
    ...(sourceKey !== 'id' ? { targetKey: sourceKey } : {}),
    ...(opts.replaceSeeded ? { replaceSeeded: true } : {}),
    ...(opts.money ? { money: opts.money } : {}),
    ...(people.length ? { prepare: readUsers } : {}),
    transform(row, ctx) {
      const out: Row = pick(row, columns);
      for (const col of people) out[col] = person(ctx, row[col], opts.what ?? label, `${key} ${keyText(row, keyCols(sourceKey))}`);
      return out;
    },
  };
}

const PROJECT_COLUMNS = [
  'id', 'name', 'project_date', 'notes', 'scope_of_work', 'client_name', 'site_address', 'client_phone', 'client_email', 'company_cam_url',
  'wifi_current_name', 'wifi_current_password', 'wifi_change_requested', 'wifi_new_name', 'wifi_new_password', 'calendar_last_sync_at', 'status',
  'created_by_id', 'dtools_project_id', 'dtools_project_number', 'dtools_last_sync_at', 'created_at', 'updated_at',
];

const ITEM_COLUMNS = [
  'id', 'project_id', 'group', 'location', 'system', 'item_type', 'item_name', 'item_description', 'qty_required', 'qty_ordered', 'qty_from_locker',
  'pickup_location_1', 'pickup_location_2', 'last_updated_status_1', 'last_updated_status_2', 'status_1_updated_at', 'status_2_updated_at',
  'in_bin_ready', 'bin_label', 'install_location', 'installed', 'serial_mac_ip', 'cost_per_unit', 'discount', 'extended_cost',
  'warranty_return_window', 'invoice_po_number', 'comments', 'inventory_reserved_note', 'backend', 'brand', 'category', 'who_supplies_item',
  'vendor', 'order_date', 'estimated_arrival_date', 'actual_arrival_date', 'model_part_sku', 'tested_provisioned', 'updated_by_user_id',
  'created_at', 'updated_at',
];

const projectsStep: CopyStep = {
  key: 'projects',
  label: 'Projects (jobs)',
  source: { table: 'projects', key: 'id', columns: PROJECT_COLUMNS },
  target: projects,
  prepare: readUsers,
  async transform(row, ctx) {
    const out = pick(row, PROJECT_COLUMNS);
    out.created_by_id = person(ctx, row.created_by_id, 'Projects jobs (created by)', `projects ${row.id}`);
    // Client details go through the customer matching so Ben sees which clients are not in the customer list.
    const client = { email: row.client_email as string | null, phone: row.client_phone as string | null, name: row.client_name as string | null, address1: row.site_address as string | null };
    const id = [client.email, client.phone, client.name, client.address1].find((v) => v?.trim());
    if (id) await ctx.customer(client, { key: `projects client: ${id.trim().toLowerCase()}`, label: client.name || String(row.name), what: 'Projects jobs', ref: `projects "${row.name}"` });
    return out;
  },
};

export const projectsCopier: Copier = {
  key: 'projects',
  label: 'Projects',
  envVar: 'SRC_PROJECTS_DATABASE_URL',
  ignoredTables: {
    users: 'Logins: ProTech OS login replaces them (D-07). Read only to match people by email.',
    sessions: 'Login sessions: ProTech OS login replaces them.',
    user_roles: 'Legacy role table that nothing reads; Projects access comes from ProTech OS roles (D-07).',
    mcp_credentials: 'MCP credentials: ProTech OS bot tokens replace them (PRJ-116).',
    mcp_audit: 'MCP credential events: the ProTech OS audit log replaces them (PRJ-122).',
    mcp_rate_limits: 'Short-lived MCP rate-limit windows.',
    conversations: 'Unused Replit chat template table (not registered).',
    messages: 'Unused Replit chat template table (not registered).',
  },
  steps: [
    // Dropdown ids are random; ProTech OS seeds its own default lists (new ids) on an empty database, so a
    // copy after the module first started leaves those beside production's (listed as extra rows).
    table('dropdown_options', 'Dropdown options', dropdownOptions, ['id', 'type', 'value', 'color', 'sort_order', 'is_active', 'created_at', 'updated_at']),
    // ProTech OS start-up seeds the same switches by the same ids (all on): production's values replace them.
    table('feature_settings', 'Feature switches', featureSettings, ['id', 'enabled', 'updated_at'], { replaceSeeded: true }),
    projectsStep,
    table('project_documents', 'Project documents (records; files come from the export bundle)', projectDocuments,
      ['id', 'project_id', 'file_name', 'storage_key', 'category', 'mime_type', 'file_size', 'uploaded_by', 'uploaded_by_name', 'created_at'],
      { people: ['uploaded_by'], what: 'Projects documents (uploaded by)' }),
    table('technician_checklists', 'Technician checklists', technicianChecklists,
      ['id', 'project_id', 'sections', 'source_scope', 'source_hash', 'status', 'generation_version', 'revision', 'generation_error', 'generated_at', 'updated_by', 'created_at', 'updated_at'],
      { people: ['updated_by'], what: 'Projects checklists (updated by)' }),
    table('items', 'Items (materials)', items, ITEM_COLUMNS, {
      people: ['updated_by_user_id'],
      what: 'Projects items (last changed by)',
      money: [
        { label: 'Item cost per unit', source: 'cost_per_unit', target: 'cost_per_unit' },
        { label: 'Item discounts', source: 'discount', target: 'discount' },
        { label: 'Item extended cost', source: 'extended_cost', target: 'extended_cost' },
      ],
    }),
    table('item_activity_log', 'Item activity log', itemActivityLog,
      ['id', 'item_id', 'user_id', 'user_name', 'field_name', 'old_value', 'new_value', 'change_type', 'created_at'],
      { people: ['user_id'], what: 'Projects item activity' }),
    table('item_comments', 'Item comments', itemComments, ['id', 'item_id', 'user_id', 'user_name', 'content', 'created_at'],
      { people: ['user_id'], what: 'Projects item comments' }),
    table('product_manuals', 'Product manuals (records; files come from the export bundle)', productManuals,
      ['id', 'name', 'file_name', 'file_url', 'file_size', 'uploaded_by', 'created_at'],
      { people: ['uploaded_by'], what: 'Projects manuals (uploaded by)' }),
    table('item_manuals', 'Item ↔ manual links', itemManuals, ['id', 'item_id', 'manual_id', 'match_score', 'created_at']),
    // ProTech OS creates the same single settings row ("dtools-auto-import") when its import first runs.
    table('dtools_import_settings', 'D-Tools automatic import settings', dtoolsImportSettings,
      ['id', 'enabled', 'baseline_established_at', 'next_check_at', 'last_checked_at', 'last_successful_at', 'last_error', 'updated_at'],
      { replaceSeeded: true }),
    // Keyed on the D-Tools project id. If ProTech OS already took its own baseline from D-Tools, production's
    // rows (with the "import consumed" flags that stop re-imports) replace those for the same projects.
    table('dtools_import_baseline', 'D-Tools import baseline', dtoolsImportBaseline,
      ['dtools_project_id', 'last_seen_at', 'baseline_at', 'last_system_state', 'last_stage_group', 'last_stage', 'last_is_archived', 'last_is_actual_project', 'auto_import_eligible', 'import_consumed'],
      { sourceKey: 'dtools_project_id', replaceSeeded: true }),
    table('dtools_import_runs', 'D-Tools import history', dtoolsImportRuns,
      ['id', 'trigger', 'status', 'started_at', 'completed_at', 'projects_seen', 'candidates', 'imported', 'skipped', 'error', 'details']),
    {
      key: 'admin_audit_logs',
      label: 'Admin audit log',
      source: { table: 'admin_audit_logs', key: 'id', columns: ['id', 'actor_id', 'actor_name', 'target_user_id', 'target_user_name', 'action', 'details', 'created_at'] },
      target: adminAuditLogs,
      prepare: readUsers,
      transform(row, ctx) {
        const ref = `admin_audit_logs ${row.id}`;
        const actor = row.actor_id === UNKNOWN_ACTOR ? null : person(ctx, row.actor_id, 'Projects admin audit log', ref);
        return {
          ...pick(row, ['id', 'actor_name', 'target_user_name', 'action', 'details', 'created_at']),
          actor_id: actor ?? UNKNOWN_ACTOR,
          target_user_id: person(ctx, row.target_user_id, 'Projects admin audit log', ref),
        };
      },
    },
    // Stock events for Inventory, with their delivery state. Pending ones are delivered to the Inventory
    // module by the projects-inventory-sync job; Inventory's ledger (copied by the Inventory copier) makes
    // an event it already applied answer "already processed", so nothing is taken out twice.
    table('inventory_deduction_outbox', 'Inventory stock events (outbox)', inventoryDeductionOutbox, [
      'id', 'project_item_id', 'event_kind', 'deduct_cycle', 'pending_departure', 'project_id', 'from_status', 'to_status', 'payload', 'attempts',
      'next_attempt_at', 'last_error', 'last_http_status', 'delivered_at', 'result', 'created_at', 'updated_at',
    ]),
    table('package_sync_log', 'Package-sync log', packageSyncLog,
      ['id', 'run_id', 'trigger', 'project_id', 'package_id', 'project_item_id', 'decision', 'reason', 'from_status', 'to_status', 'created_at']),
    // These two have no id column: each row is identified by its unique (package_id, project_item_id) pair,
    // so they are copied on that composite key. Package ids are the ProTrack module's, which keeps them.
    {
      key: 'package_item_links',
      label: 'Explicit package ↔ item links',
      source: { table: 'package_item_links', key: PACKAGE_PAIR, columns: ['package_id', 'project_item_id', 'set_by', 'created_at'] },
      target: packageItemLinks,
      prepare: readUsers,
      transform(row, ctx) {
        // set_by is required: who linked it, as a ProTech OS user, or "unknown" when they have none.
        const by = person(ctx, row.set_by, 'Projects package links (set by)', `package_item_links ${keyText(row, PACKAGE_PAIR)}`);
        return { ...pick(row, ['package_id', 'project_item_id', 'created_at']), set_by: by ?? UNKNOWN_ACTOR };
      },
    },
    table('package_sync_state', 'Package-sync state', packageSyncState,
      ['package_id', 'project_item_id', 'last_package_status', 'last_target_status', 'applied_at'], { sourceKey: PACKAGE_PAIR }),
  ],
};
