// ProTrack → protrack schema (docs/features/protrack.md, "ProTech OS status"). A sub-app bridge: the tables
// and columns keep the app's names, so rows are copied as they are, keeping their ids. Source schema: the
// app's Drizzle schema (shared/schema.ts).
//  - users: every row is copied (packages, labels, photos and audit rows point at them) and linked to the
//    ProTech OS person with the same email (core_user_id); an unmatched row is copied unlinked and is linked
//    by email when that person first opens ProTrack. Password hashes, the Gmail connection (tokens, expiry,
//    mailbox) and the Amazon/UniFi cookies are never copied: Gmail is reconnected in ProTech OS.
//  - packages: ProTech OS allows one package per tracking number (A-TRK-07; blank numbers excepted). Where
//    production has the same number more than once, the oldest package is copied and the others are
//    reported as rejected (a failed check for Ben), never forced in; their events and label links are
//    skipped with them.
//  - package_labels: one link per package and label (A-TRK-17); a repeated link is copied once.
// Photos (/objects/uploads/<id>) are files: they come from the export bundle, not these steps.
import {
  appSettings as protrackAppSettings,
  auditLogs as protrackAuditLogs,
  labels as protrackLabels,
  packageLabels as protrackPackageLabels,
  packages as protrackPackages,
  trackingEvents as protrackTrackingEvents,
  unassignedPhotos as protrackUnassignedPhotos,
  users as protrackUsers,
} from '@shared/schema/protrack';
import { REJECTED } from '../checks';
import { pick, skip, type Copier, type StepContext } from '../types';

export const DUPLICATE_TRACKING = `${REJECTED}: tracking number already used by an older package (one package per tracking number, A-TRK-07)`;
export const PACKAGE_NOT_COPIED = 'its package was not copied (duplicate tracking number)';
export const DUPLICATE_LINK = 'the same label is already linked to this package (one link per package and label)';

const USER_COLUMNS = ['id', 'email', 'first_name', 'last_name', 'role', 'email_scan_enabled', 'email_scan_interval', 'last_email_scan', 'created_at', 'updated_at'];
const PACKAGE_COLUMNS = [
  'id', 'user_id', 'tracking_number', 'carrier', 'name', 'description', 'status', 'estimated_delivery', 'actual_delivery', 'current_location',
  'from_email', 'email_subject', 'amazon_tracking_url', 'po_number', 'delivery_location', 'name_manually_edited', 'photos', 'is_archived',
  'processed_location', 'processed_by', 'last_updated', 'created_at',
];
const EVENT_COLUMNS = ['id', 'package_id', 'status', 'location', 'latitude', 'longitude', 'description', 'timestamp', 'created_at'];
const LABEL_COLUMNS = ['id', 'user_id', 'name', 'color', 'created_at'];
const LINK_COLUMNS = ['id', 'package_id', 'label_id'];
const PHOTO_COLUMNS = ['id', 'user_id', 'photo_url', 'notes', 'created_at'];
const AUDIT_COLUMNS = ['id', 'user_id', 'action', 'entity_type', 'entity_id', 'details', 'ip_address', 'created_at'];
const SETTINGS_COLUMNS = [
  'id', 'slack_notifications_enabled', 'slack_out_for_delivery_notifications', 'slack_delivered_notifications', 'slack_pickup_notifications',
  'slack_archive_notifications', 'slack_photo_notifications', 'slack_processed_notifications', 'slack_new_package_notifications',
  'photo_required_for_processing', 'updated_at',
];

const NOT_LOGIN = 'ProTech OS login replaces the app’s own (D-07).';
const GMAIL = 'Part of the Gmail connection: never copied; an admin reconnects Gmail in ProTrack Settings (Q4).';
const AMAZON = 'Amazon cookie sync is not carried over (A-TRK-12, Q7); the cookies are never copied.';
const UNIFI = 'UniFi automation is retired (TRK-066, A-TRK-20).';
const WORKSPACE =
  'Workspaces (added to the Replit app after this copy was written): ProTech OS is one company, so nothing is split by workspace. The copy stops if the source has any workspace.';


/** Packages left out because an older package has the same tracking number (oldest first, then id). */
async function duplicatePackages(ctx: StepContext): Promise<Set<string>> {
  const rows = await ctx.source.query<{ id: string }>(`
    select id from (
      select id, row_number() over (partition by tracking_number order by created_at asc nulls last, id) as n
      from public.packages where tracking_number <> ''
    ) d where n > 1`);
  return new Set(rows.map((r) => r.id));
}

export const protrackCopier: Copier = {
  key: 'protrack',
  label: 'ProTrack',
  envVar: 'SRC_PROTRACK_DATABASE_URL',
  ignoredTables: {
    sessions: `Login sessions: ${NOT_LOGIN}`,
    mcp_credentials: 'The app’s own bot credentials: ProTech OS bot tokens replace them (TRK-110–114).',
    mcp_activity: 'The log of the app’s own bot credentials, which are not carried over.',
    push_subscriptions: 'Web push subscriptions: ProTech OS notifications push to phones instead (TRK-103, D-16).',
    unifi_automation: UNIFI,
    workspaces: WORKSPACE,
    workspace_join_requests: WORKSPACE,
  },
  steps: [
    {
      key: 'users',
      label: 'Users (scan settings)',
      source: {
        table: 'users',
        key: 'id',
        columns: USER_COLUMNS,
        ignore: {
          password_hash: `Password hashes: ${NOT_LOGIN}`,
          profile_image_url: 'Replit sign-in profile picture: not used in ProTech OS.',
          gmail_access_token: GMAIL,
          gmail_refresh_token: GMAIL,
          gmail_token_expiry: GMAIL,
          gmail_email: GMAIL,
          amazon_session_cookies: AMAZON,
          amazon_email: AMAZON,
          amazon_connected: AMAZON,
          last_amazon_sync: AMAZON,
          amazon_sync_enabled: AMAZON,
          unifi_session_cookies: UNIFI,
          unifi_connected: UNIFI,
          workspace_id: WORKSPACE,
        },
      },
      target: protrackUsers,
      async prepare(ctx) {
        // Workspaces are not copied (one company); stop rather than merge rows from several workspaces.
        const [t] = await ctx.source.query<{ n: string }>(`select count(*) as n from information_schema.tables where table_schema = 'public' and table_name = 'workspaces'`);
        if (Number(t?.n) === 0) return;
        const [w] = await ctx.source.query<{ n: string }>('select count(*) as n from public.workspaces');
        if (Number(w?.n) > 0) {
          throw new Error(`The ProTrack source has ${w.n} workspace(s); the copy does not split rows by workspace, so it needs updating first.`);
        }
      },
      transform(row, ctx) {
        const name = [row.first_name, row.last_name].map((v) => String(v ?? '').trim()).filter(Boolean).join(' ');
        const coreUserId = ctx.person(row.email as string | null, {
          name: name || `ProTrack user ${row.id}`,
          what: 'ProTrack users (copied; linked when they first open ProTrack)',
          ref: `users ${row.id}`,
        });
        return { ...pick(row, USER_COLUMNS), core_user_id: coreUserId };
      },
    },
    {
      key: 'packages',
      label: 'Packages',
      source: { table: 'packages', key: 'id', columns: PACKAGE_COLUMNS, ignore: { workspace_id: WORKSPACE } },
      target: protrackPackages,
      async prepare(ctx) {
        ctx.state.duplicates = await duplicatePackages(ctx);
      },
      transform(row, ctx) {
        if ((ctx.state.duplicates as Set<string>).has(String(row.id))) return skip(DUPLICATE_TRACKING);
        return pick(row, PACKAGE_COLUMNS);
      },
    },
    {
      key: 'tracking_events',
      label: 'Tracking events',
      source: { table: 'tracking_events', key: 'id', columns: EVENT_COLUMNS },
      target: protrackTrackingEvents,
      async prepare(ctx) {
        ctx.state.duplicates = await duplicatePackages(ctx);
      },
      transform(row, ctx) {
        if ((ctx.state.duplicates as Set<string>).has(String(row.package_id))) return skip(PACKAGE_NOT_COPIED);
        return pick(row, EVENT_COLUMNS);
      },
    },
    {
      key: 'labels',
      label: 'Labels',
      source: { table: 'labels', key: 'id', columns: LABEL_COLUMNS, ignore: { workspace_id: WORKSPACE } },
      target: protrackLabels,
      transform: (row) => pick(row, LABEL_COLUMNS),
    },
    {
      key: 'package_labels',
      label: 'Package labels',
      source: { table: 'package_labels', key: 'id', columns: LINK_COLUMNS },
      target: protrackPackageLabels,
      async prepare(ctx) {
        ctx.state.duplicates = await duplicatePackages(ctx);
        const repeated = await ctx.source.query<{ id: string }>(`
          select id from (
            select id, row_number() over (partition by package_id, label_id order by id) as n from public.package_labels
          ) d where n > 1`);
        ctx.state.repeated = new Set(repeated.map((r) => r.id));
      },
      transform(row, ctx) {
        if ((ctx.state.duplicates as Set<string>).has(String(row.package_id))) return skip(PACKAGE_NOT_COPIED);
        if ((ctx.state.repeated as Set<string>).has(String(row.id))) return skip(DUPLICATE_LINK);
        return pick(row, LINK_COLUMNS);
      },
    },
    {
      key: 'unassigned_photos',
      label: 'Received photos',
      source: { table: 'unassigned_photos', key: 'id', columns: PHOTO_COLUMNS, ignore: { workspace_id: WORKSPACE } },
      target: protrackUnassignedPhotos,
      transform: (row) => pick(row, PHOTO_COLUMNS),
    },
    {
      key: 'audit_logs',
      label: 'Activity log',
      source: { table: 'audit_logs', key: 'id', columns: AUDIT_COLUMNS, ignore: { workspace_id: WORKSPACE } },
      target: protrackAuditLogs,
      transform: (row) => pick(row, AUDIT_COLUMNS),
    },
    {
      key: 'app_settings',
      label: 'Settings (notifications, photo rule)',
      source: { table: 'app_settings', key: 'id', columns: SETTINGS_COLUMNS, ignore: { workspace_id: WORKSPACE } },
      target: protrackAppSettings,
      transform: (row) => pick(row, SETTINGS_COLUMNS),
    },
  ],
};
