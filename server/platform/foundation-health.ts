import { registeredHere } from './push-registration';
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db';

export interface FoundationCheck {
  id: string;
  name: string;
  value: number | null;
  detail: string;
  attention: boolean;
  href: string | null;
  job?: string;
}

interface Check extends Omit<FoundationCheck, 'attention' | 'value'> {
  count: SQL;
  review: 'empty' | 'nonempty' | 'info';
}

// Count existing work only. A zero does not predict what a future scheduler
// run may create. No module startup, provider requests or queue claims here.
const buildChecks = (): Check[] => [
  {
    id: 'admins', name: 'Active admins', href: '/admin/roles', review: 'empty',
    detail: 'Enabled admins with a password or linked Google account, excluding unaccepted invitations.',
    count: sql`select count(*) from core.users u join core.roles r on r.id = u.role_id
      where r.is_admin and u.is_active and (u.auth_method is null or u.invite_accepted_at is not null)
      and (u.password_hash is not null or u.google_sub is not null)`,
  },
  {
    id: 'invites', name: 'Open invitations', href: '/admin/users', review: 'info',
    detail: 'Unused, unexpired invitation links for enabled accounts. Delivery must be tested separately.',
    count: sql`select count(*) from core.account_links a join core.users u on u.id = a.user_id
      where a.purpose = 'invite' and a.used_at is null and a.expires_at > now() and u.is_active
      and (u.auth_method is null or u.invite_accepted_at is null)`,
  },
  {
    id: 'overrides', name: 'Project manager exceptions', href: '/admin/users', review: 'nonempty',
    detail: 'Enabled project managers with individual permissions. Review these alongside the role defaults.',
    count: sql`select count(distinct u.id) from core.users u join core.roles r on r.id = u.role_id
      join core.user_permission_overrides o on o.user_id = u.id where u.is_active and r.key = 'project_manager'`,
  },
  {
    id: 'files', name: 'Upload issues', href: '/files', review: 'nonempty',
    detail: 'Files app uploads unfinished after 24 hours, empty storage keys or invalid sizes. This checks metadata only. Verify private objects and launch exceptions separately.',
    count: sql`select count(*) from core.drive_items where deleted_at is null and
      ((status = 'uploading' and updated_at < now() - interval '24 hours') or btrim(storage_key) = '' or size < 0)`,
  },
  {
    id: 'push', name: 'Push subscriptions', href: '/notifications', review: 'info',
    detail: 'Registered devices for enabled accounts. Test delivery on one opted-in phone.',
    count: sql`select count(*) from core.push_subscriptions p join core.users u on p.user_id = u.id where u.is_active and ${registeredHere(sql`p.created_at`)}`,
  },
  {
    id: 'unread', name: 'Unread notifications', href: '/notifications', review: 'info',
    detail: 'Across all enabled accounts. Opening Notifications shows your own feed.',
    count: sql`select count(*) from core.notifications n join core.users u on n.user_id = u.id
      where u.is_active and n.read_at is null`,
  },
  {
    id: 'inbox', name: 'Inbox reminders due', href: '/inbox', review: 'nonempty', job: 'inbox-reminders',
    detail: 'Open decisions with a reminder due now or earlier.',
    count: sql`select count(*) from core.inbox_items where status = 'open' and remind_at <= now()`,
  },
  {
    id: 'stock', name: 'Stock changes pending', href: '/inventory', review: 'nonempty', job: 'projects-inventory-sync',
    detail: 'Undelivered deductions and reversals, including future retries. Reconcile stock before enabling.',
    count: sql`select count(*) from projects.inventory_deduction_outbox where delivered_at is null and result is null`,
  },
  {
    id: 'sign', name: 'Sign emails queued', href: '/sign', review: 'nonempty', job: 'sign-worker',
    detail: 'Includes retries and claimed messages. Review older documents and recipients first.',
    count: sql`select count(*) from sign.email_jobs where status = 'Queued'`,
  },
  {
    id: 'sms', name: 'Unsent texts', href: '/auto-sms', review: 'nonempty', job: 'autosms-scheduler',
    detail: 'Queued, held or in-flight outbound texts. New calendar events can create more.',
    count: sql`select count(*) from autosms.messages where direction = 'outbound' and status in ('queued', 'held', 'sending')`,
  },
  {
    id: 'invoice', name: 'Invoice messages pending', href: '/invoices', review: 'nonempty', job: 'money-daily',
    detail: 'Unsent invoices awaiting review or delivery plus prepared or held reminders. Check future billing schedules separately.',
    count: sql`select
      (select count(*) from core.invoices where send_state in ('awaiting_approval', 'approved', 'held', 'sending', 'uncertain')
        and status not in ('paid', 'void')) +
      (select count(*) from core.invoice_reminders where status in ('prepared', 'held', 'uncertain'))`,
  },
  {
    id: 'accounting', name: 'Unresolved accounting entries', href: '/accounting', review: 'nonempty', job: 'accounting-qbo-sync',
    detail: 'Waiting, pending, failed or review entries in both directions. Compare with QuickBooks before syncing.',
    count: sql`select count(*) from core.accounting_records where status in ('waiting', 'pending', 'review', 'failed')`,
  },
  {
    id: 'outbox', name: 'Inbox replies held', href: '/inbox/answered', review: 'nonempty', job: 'missioncontrol-outbox',
    detail: 'Previously held replies. Check the destination and age before releasing any.',
    count: sql`select count(*) from missioncontrol.answer_attempts where status = 'held'`,
  },
];

// A single statement gives all counters the same snapshot. Only aggregate
// integers leave PostgreSQL. Unavailable counters must never look like zero.
export async function getFoundationHealth(db: Db): Promise<FoundationCheck[]> {
  const checks = buildChecks();
  const columns = checks.map(({ count, id }) => sql`(${count})::int as ${sql.identifier(id)}`);
  let counts: Record<string, number> | undefined;
  try {
    counts = (await db.execute<Record<string, number>>(sql`select ${sql.join(columns, sql`, `)}`)).rows[0];
  } catch {
    // Never return database diagnostics, which may contain private information.
  }
  return checks.map(({ count: _count, review, ...check }) => {
    const value = counts?.[check.id] ?? null;
    const attention = value === null || (review === 'empty' && value === 0) || (review === 'nonempty' && value > 0);
    return { ...check, value, attention, detail: value === null ? 'Count unavailable. Retry before enabling any work.' : check.detail };
  });
}
