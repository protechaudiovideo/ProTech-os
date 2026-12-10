// Timeclock (TimeTrack Pro) → timeclock schema (docs/features/timeclock.md, "ProTech OS status"). A sub-app
// bridge: the tables and columns keep the app's names, so rows are copied as they are, keeping their ids.
// Source schema: the app's Drizzle schema (shared/schema.ts) plus connect-pg-simple's session table.
//  - users (workers): every row is copied, with its Replit role (admin, technician, manager, project_manager;
//    D-34 only changes what a ProTech OS person without Timeclock manage acts as). Employees are linked to the
//    ProTech OS person with the same email (core_user_id); an unmatched employee is copied unlinked and is
//    linked by email when that person first opens Timeclock. Subcontractors are tracking-only rows with no
//    ProTech OS login, so they are never matched. Password hashes are not copied (ProTech OS login, D-07).
//  - projects: client names go through the CRM customer matching, so clients with no D-Tools customer are on
//    the unmatched list. timeclock.projects has no customer link column, so nothing is stored from the match.
//  - wise_recipients: account_details may hold bank numbers (A-TCK-19, Q11): never copied.
//  - app_settings: the app's keys (approval switch, paycheck provenance, alert markers, the time-change audit
//    outbox), plus the company settings (A-TCK-09). In the app the notification switches, reminder times and
//    drive allowance lived on the admin's own row, and its jobs read "the first admin": the first active admin
//    in the order the app's unordered user list returns them (table order). That account's values are written
//    as the company:* keys ProTech OS reads (server/timeclock/company-settings.ts), as the app's defaults where
//    its row has none, so ProTech OS does not have to guess the admin. Each worker's own copied values still
//    apply to that worker (payroll reads each worker's drive allowance).
import {
  appSettings,
  clockInRequests,
  clockOutRequests,
  mcpAuditEvents,
  paychecks,
  projects,
  ptoAllowances,
  ptoRequests,
  quickbooksEmployeeMap,
  quickbooksSyncLog,
  timeEntries,
  users,
  wiseRecipients,
} from '@shared/schema/timeclock';
import { pick, type Copier, type CopyStep } from '../types';

const USER_COLUMNS = [
  'id', 'username', 'email', 'first_name', 'last_name', 'role', 'employment_type', 'login_enabled', 'vendor_company', 'end_date', 'display_name',
  'digest_excluded_emails', 'hourly_rate', 'follow_up_reminders', 'clock_out_reminder_snoozed_until', 'clock_in_reminder_snoozed_until',
  'clock_in_reminder_time', 'clock_out_reminder_time', 'reminders_muted_until', 'drive_time_allowance', 'notify_clock_events', 'notify_reminders',
  'notify_approvals', 'notify_calendar_digest', 'notify_drive_alerts', 'is_active',
];
const PROJECT_COLUMNS = ['id', 'name', 'client_name', 'address', 'status'];
const TIME_ENTRY_COLUMNS = [
  'id', 'user_id', 'clock_in_time', 'clock_out_time', 'location_type', 'project_id', 'notes', 'break_minutes', 'break_start_time', 'is_manual',
  'latitude', 'longitude', 'address',
];
const CLOCK_IN_REQUEST_COLUMNS = [
  'id', 'user_id', 'requested_clock_in_time', 'requested_clock_out_time', 'break_minutes', 'location_type', 'project_id', 'notes', 'latitude',
  'longitude', 'address', 'time_entry_id', 'status', 'created_at', 'reviewed_at', 'reviewed_by', 'rejection_reason',
];
const CLOCK_OUT_REQUEST_COLUMNS = [
  'id', 'user_id', 'time_entry_id', 'requested_clock_out_time', 'original_clock_out_time', 'address', 'notes', 'status', 'created_at', 'reviewed_at',
  'reviewed_by', 'rejection_reason',
];
const PAYCHECK_COLUMNS = [
  'id', 'user_id', 'period_start', 'period_end', 'hourly_rate', 'total_minutes', 'overtime_minutes', 'pto_minutes', 'total_pay', 'notes', 'created_at',
  'created_by', 'auto_generated', 'wise_transfer_id', 'wise_status', 'wise_currency',
];
const PTO_ALLOWANCE_COLUMNS = ['id', 'user_id', 'year', 'leave_type', 'minutes'];
const PTO_REQUEST_COLUMNS = ['id', 'user_id', 'date', 'leave_type', 'source_event_id', 'minutes', 'notes', 'status', 'review_note', 'reviewed_by', 'reviewed_at', 'created_at'];
const WISE_COLUMNS = ['id', 'user_id', 'wise_recipient_id', 'name', 'email', 'currency', 'account_type', 'created_at'];
const QB_MAP_COLUMNS = ['id', 'user_id', 'qb_employee_id', 'qb_employee_name', 'created_at'];
const QB_LOG_COLUMNS = ['id', 'period_start', 'period_end', 'status', 'entries_synced', 'regular_minutes', 'overtime_minutes', 'error_message', 'synced_by', 'created_at'];
const MCP_AUDIT_COLUMNS = [
  'id', 'service_account_id', 'tool_name', 'action', 'target_type', 'target_id', 'reason', 'input_hash', 'before_data', 'after_data', 'outcome',
  'error_message', 'created_at',
];
const SETTING_COLUMNS = ['key', 'value', 'updated_at'];

/**
 * The company settings ProTech OS reads (server/timeclock/company-settings.ts KEYS), each from the app's admin
 * account with the app's own default where the row has none (routes.ts: `?? true`, `|| '09:00'`, `?? 45`).
 */
export const COMPANY_SETTINGS: Array<[key: string, sql: string]> = [
  ['company:notify-clock-events', `coalesce(a.notify_clock_events, true)::text`],
  ['company:notify-reminders', `coalesce(a.notify_reminders, true)::text`],
  ['company:notify-approvals', `coalesce(a.notify_approvals, true)::text`],
  ['company:notify-calendar-digest', `coalesce(a.notify_calendar_digest, true)::text`],
  ['company:notify-drive-alerts', `coalesce(a.notify_drive_alerts, true)::text`],
  ['company:clock-in-reminder-time', `coalesce(nullif(a.clock_in_reminder_time, ''), '09:00')`],
  ['company:clock-out-reminder-time', `coalesce(nullif(a.clock_out_reminder_time, ''), '17:00')`],
  ['company:drive-time-allowance', `coalesce(a.drive_time_allowance, 45)::text`],
];

/**
 * The app's settings rows plus the company settings from its admin account. The admin is the first active
 * admin in table order (ctid), which is the order the app's `select * from users where is_active` returned
 * and so the row its reminder job read. The users row has no timestamp, so those rows carry the epoch as
 * updated_at ("not known"); nothing reads it. A key the app already has is never replaced.
 */
const SETTINGS_QUERY = `
  select key, value, updated_at from public.app_settings
  union all
  select s.key, s.value, timestamp 'epoch' as updated_at
  from (select * from public.users where role = 'admin' and is_active order by ctid limit 1) a
  cross join lateral (values ${COMPANY_SETTINGS.map(([k, v]) => `('${k}', ${v})`).join(', ')}) as s(key, value)
  where not exists (select 1 from public.app_settings x where x.key = s.key)`;

/** A table copied as it is: same name, same columns. */
function plain(key: string, label: string, target: CopyStep['target'], columns: string[], extra: Partial<CopyStep> = {}): CopyStep {
  return { key, label, source: { table: key, key: 'id', columns }, target, transform: (row) => pick(row, columns), ...extra };
}

export const timeclockCopier: Copier = {
  key: 'timeclock',
  label: 'Timeclock',
  envVar: 'SRC_TIMECLOCK_DATABASE_URL',
  ignoredTables: {
    session: 'Login sessions: ProTech OS login replaces the app’s own (D-07).',
    user_calendar_credentials: 'Google Calendar tokens: never copied; Calendar is reconnected once it is set up in ProTech OS (TCK-043/044, Q9).',
    quickbooks_tokens: 'QuickBooks tokens: never copied; the sync was removed before the port (TCK-179).',
    mcp_service_accounts: 'The app’s own bot credentials: ProTech OS bot tokens replace them (TCK-170–173).',
    mcp_idempotency_records: 'Stored results for the app’s own bot credentials, which are not carried over; no ProTech OS token can send their keys.',
  },
  steps: [
    {
      key: 'users',
      label: 'Workers',
      source: { table: 'users', key: 'id', columns: USER_COLUMNS, ignore: { password: 'Password hashes: ProTech OS login replaces the app’s own (D-07).' } },
      target: users,
      transform(row, ctx) {
        let coreUserId: string | null = null;
        if (row.employment_type !== 'subcontractor') {
          const name = String(row.display_name ?? '').trim() || [row.first_name, row.last_name].map((v) => String(v ?? '').trim()).filter(Boolean).join(' ');
          coreUserId = ctx.person(row.email as string | null, {
            name: name || String(row.username),
            what: 'Timeclock workers (copied; linked when they first open Timeclock)',
            ref: `users ${row.username}`,
          });
        }
        return { ...pick(row, USER_COLUMNS), core_user_id: coreUserId };
      },
    },
    {
      key: 'projects',
      label: 'Projects',
      source: { table: 'projects', key: 'id', columns: PROJECT_COLUMNS },
      target: projects,
      async transform(row, ctx) {
        const client = String(row.client_name ?? '').trim();
        if (client) {
          await ctx.customer(
            { name: client, address1: (row.address as string | null) ?? null },
            { key: `projects ${row.id}`, label: client, what: 'Timeclock projects (no customer link is stored; listed for review)', ref: `projects ${row.id}` },
          );
        }
        return pick(row, PROJECT_COLUMNS);
      },
    },
    plain('time_entries', 'Time entries', timeEntries, TIME_ENTRY_COLUMNS),
    plain('clock_in_requests', 'Clock-in requests', clockInRequests, CLOCK_IN_REQUEST_COLUMNS),
    plain('clock_out_requests', 'Clock-out requests', clockOutRequests, CLOCK_OUT_REQUEST_COLUMNS),
    plain('paychecks', 'Paychecks', paychecks, PAYCHECK_COLUMNS, { money: [{ label: 'Paycheck totals', source: 'total_pay', target: 'total_pay' }] }),
    plain('pto_allowances', 'Paid leave allowances', ptoAllowances, PTO_ALLOWANCE_COLUMNS),
    plain('pto_requests', 'Paid leave', ptoRequests, PTO_REQUEST_COLUMNS),
    {
      key: 'wise_recipients',
      label: 'Wise recipients',
      source: {
        table: 'wise_recipients',
        key: 'id',
        columns: WISE_COLUMNS,
        ignore: { account_details: 'May hold bank account numbers (A-TCK-19, Q11): never copied; ProTech OS never stores bank details.' },
      },
      target: wiseRecipients,
      transform: (row) => pick(row, WISE_COLUMNS),
    },
    plain('quickbooks_employee_map', 'QuickBooks employee map (history)', quickbooksEmployeeMap, QB_MAP_COLUMNS),
    plain('quickbooks_sync_log', 'QuickBooks sync log (history)', quickbooksSyncLog, QB_LOG_COLUMNS),
    plain('mcp_audit_events', 'Bot audit list', mcpAuditEvents, MCP_AUDIT_COLUMNS),
    {
      key: 'app_settings',
      label: 'Settings (with company settings from the admin account)',
      source: { table: 'app_settings', key: 'key', columns: SETTING_COLUMNS, query: SETTINGS_QUERY },
      target: appSettings,
      targetKey: 'key',
      transform: (row) => pick(row, SETTING_COLUMNS),
    },
  ],
};
