// ProTech Inventory → inventory schema (docs/features/inventory.md, "ProTech OS status"). The app runs in
// ProTech OS as a sub-app bridge with its own table and column names, so its tables are copied as they are,
// keeping their ids. That keeps the links from Projects: reserved copies (items.source_item_id), the
// deduction ledger, explicit links and review flags all hold Projects item ids, which the Projects copier
// keeps too. Source schema: the app's Drizzle schema (shared/schema.ts) plus connect-pg-simple's session table.
//
// People: audit_logs.user_id now holds the ProTech OS user id, so it is mapped by email (none → empty, and
// listed). Everything else names people by text (set_by, actor_name), which is copied as it is.
import {
  alertOutbox, appSettings, auditLogs, folderGroups, folders, folderSections, items, locations, projectDeductionFlags, projectInventoryDeductions,
  projectItemInventoryLinks, smsApprovedNumbers, smsLogs, voiceAliases,
} from '@shared/schema/inventory';
import { loadSourceUsers, type SourceUser } from '../matching';
import { pick, type Copier, type CopyStep } from '../types';

type Extra = Omit<Partial<CopyStep>, 'source'> & { sourceKey?: string; ignore?: Record<string, string> };

/** A step for a table that keeps its columns (and its key, "id" unless given). */
function table(key: string, label: string, target: CopyStep['target'], columns: string[], extra: Extra = {}): CopyStep {
  const { sourceKey = 'id', ignore, ...rest } = extra;
  return {
    key,
    label,
    target,
    source: { table: key, key: sourceKey, columns, ...(ignore ? { ignore } : {}) },
    ...(sourceKey !== 'id' ? { targetKey: sourceKey } : {}),
    transform: (row) => pick(row, columns),
    ...rest,
  };
}

const ITEM_COLUMNS = [
  'id', 'folder_id', 'group_id', 'origin_folder_id', 'name', 'category', 'quantity', 'low_stock_threshold', 'low_stock_length_ft', 'wire_length_ft',
  'consumable_status', 'wire_notes', 'cost', 'sale_price', 'tags', 'image_url', 'barcode', 'group_name', 'variant_label', 'condition', 'is_ordered',
  'low_stock_dismissed', 'source_item_id', 'project_status', 'sundry_tracking_mode', 'sort_order', 'updated_at', 'created_at',
];

const AUDIT_COLUMNS = ['id', 'user_id', 'action', 'entity_type', 'entity_id', 'entity_name', 'location_path', 'before_values', 'after_values', 'created_at'];

const DEDUCTION_COLUMNS = [
  'id', 'project_item_id', 'deduct_cycle', 'project_id', 'project_name', 'item_name', 'model_part_sku', 'from_status', 'to_status', 'requested_qty',
  'inventory_item_id', 'qty_before', 'qty_after', 'result', 'reason', 'actor_name', 'source_event_id', 'attempts', 'restored_qty', 'restored_at',
  'restore_event_id', 'restore_audit_id', 'restore_event_ids', 'created_at', 'updated_at',
];

const SETTINGS_COLUMNS = [
  'id', 'allowed_email_domain', 'lock_timeout_seconds', 'slack_enabled', 'slack_channel_name', 'icon_color', 'sms_enabled', 'clicksend_username',
  'clicksend_api_key', 'clicksend_number',
];

export const inventoryCopier: Copier = {
  key: 'inventory',
  label: 'Inventory',
  envVar: 'SRC_INVENTORY_DATABASE_URL',
  ignoredTables: {
    users: 'Logins: ProTech OS login replaces them (D-07). Read only to match audit-log people by email.',
    session: 'Login sessions: ProTech OS login replaces them.',
    mcp_tokens: 'MCP tokens: ProTech OS bot tokens replace them (INV-088).',
    oauth_clients: 'MCP OAuth: removed; bots use ProTech OS bot tokens (INV-089).',
    oauth_codes: 'MCP OAuth: removed; bots use ProTech OS bot tokens (INV-089).',
    oauth_grants: 'MCP OAuth: removed; bots use ProTech OS bot tokens (INV-089).',
    oauth_refresh_tokens: 'MCP OAuth: removed; bots use ProTech OS bot tokens (INV-089).',
    conversations: 'Unused Replit chat template table (open question 7: not carried over).',
    messages: 'Unused Replit chat template table (open question 7: not carried over).',
    api_keys: 'Legacy table not in the app’s code (open question 7: not carried over).',
  },
  steps: [
    // Location and folder ids are random; ProTech OS seeds its own default locations and folders (new ids)
    // on an empty database, so a copy after the module first started leaves those beside production's
    // (listed as extra rows).
    table('locations', 'Locations', locations, ['id', 'type', 'name', 'slug', 'icon_color', 'sort_order']),
    table('folders', 'Folders', folders, ['id', 'location_id', 'parent_folder_id', 'name', 'slug', 'icon', 'icon_color', 'sort_order']),
    table('folder_groups', 'Item groups', folderGroups, ['id', 'folder_id', 'name', 'sort_order']),
    table('folder_sections', 'Folder sections', folderSections, ['id', 'folder_id', 'name', 'sort_order']),
    table('items', 'Items (stock; photos come from the export bundle)', items, ITEM_COLUMNS, {
      money: [
        { label: 'Item cost', source: 'cost', target: 'cost' },
        { label: 'Item sale price', source: 'sale_price', target: 'sale_price' },
      ],
    }),
    table('audit_logs', 'Audit log', auditLogs, AUDIT_COLUMNS, {
      async prepare(ctx) {
        ctx.state.users = await loadSourceUsers(ctx.source, { table: 'users', id: 'id', email: 'email', name: ['name'] });
      },
      transform(row, ctx) {
        const out = pick(row, AUDIT_COLUMNS);
        if (row.user_id !== null && row.user_id !== undefined) {
          const u = (ctx.state.users as Map<string, SourceUser>).get(String(row.user_id));
          out.user_id = ctx.person(u?.email, { name: u?.name || `Inventory user ${row.user_id}`, what: 'Inventory audit log', ref: `audit_logs ${row.id}` });
        }
        return out;
      },
    }),
    table('project_inventory_deductions', 'Projects deduction ledger', projectInventoryDeductions, DEDUCTION_COLUMNS),
    table('project_item_inventory_links', 'Projects item → stock links', projectItemInventoryLinks, ['project_item_id', 'inventory_item_id', 'set_by', 'created_at'], {
      sourceKey: 'project_item_id',
    }),
    table('project_deduction_flags', 'Deduction review flags', projectDeductionFlags,
      ['id', 'project_item_id', 'kind', 'ledger_id', 'source_event_id', 'from_status', 'to_status', 'actor_name', 'details', 'created_at', 'resolved_at']),
    // Gavin alerts with their send state. Unsent ones stay queued until OUTBOUND_ENABLED=true.
    table('alert_outbox', 'Gavin alert outbox', alertOutbox, ['flag_id', 'payload', 'status', 'attempts', 'next_attempt_at', 'last_error', 'sent_at', 'created_at'], {
      sourceKey: 'flag_id',
    }),
    table('sms_approved_numbers', 'SMS approved numbers', smsApprovedNumbers, ['id', 'phone', 'label', 'created_at']),
    table('sms_logs', 'SMS log', smsLogs, ['id', 'message_id', 'sender_phone', 'message_body', 'status', 'rejection_reason', 'parsed_intent', 'result', 'audit_log_id', 'created_at']),
    table('voice_aliases', 'Voice aliases (product catalog)', voiceAliases, ['id', 'spoken_name', 'canonical_name', 'created_at']),
    // The single settings row (id 1). ProTech OS start-up creates it with defaults, so production's replaces it.
    table('app_settings', 'Settings', appSettings, SETTINGS_COLUMNS, {
      replaceSeeded: true,
      ignore: { slack_webhook_url: 'Slack is replaced by ProTech OS notifications (D-16); ProTech OS ignores this URL, so the secret is not copied.' },
    }),
  ],
};
