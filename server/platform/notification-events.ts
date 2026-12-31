import { ACTIVITY_APPS } from '@shared/activity';
import { canReadFinances } from '../access/financial-activity';
import { notificationCategory, NOTIFICATION_CATEGORIES, type NotificationPreferencesView, type NotificationPreferenceView } from '@shared/notifications';
import { notificationPreferences } from '@shared/schema';
import { eq } from 'drizzle-orm';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { recipientCheck } from './notification-privacy';

// A preference maps existing senders to the app a person opens. Keep the
// stored source and kind unchanged for receipts, privacy filters and dedupe.
function event(module: string, kind: string, label: string, description: string,
  options: { app?: string; legacy?: string; aliases?: string[]; local?: boolean; admin?: boolean } = {}) {
  const app = options.app ?? module;
  return {
    module, kind, app, label, description, category: `event:${app}:${kind}`,
    admin: options.admin, legacy: options.legacy ?? 'other', pushSupported: !options.local, aliases: options.aliases ?? [],
  };
}

export const notificationEvents = [
  event('feedback', 'feedback.reply', 'Feedback replies', 'Someone replies to your feedback.', { local: true }),
  event('feedback', 'feedback.live', 'Released updates', 'A change you requested is live.', { local: true }),
  event('feedback', 'feedback.planned', 'Development plans', 'A requested plan is ready for review.', { local: true, admin: true }),
  event('feedback', 'feedback.blocked', 'Development questions', 'A request needs your input before work can continue.', { local: true, admin: true }),
  event('missioncontrol', 'inbox_item', 'New decisions', 'One or more items arrive in your inbox.', { legacy: 'inbox', aliases: ['inbox_items'] }),
  event('missioncontrol', 'inbox_reminder', 'Pending decisions', 'Items in your inbox still need a decision.', { legacy: 'inbox' }),
  event('protrack', 'new_package', 'New packages', 'A package is added manually or found in email.'),
  event('protrack', 'out_for_delivery', 'Out for delivery', 'A carrier is bringing a package today.'),
  event('protrack', 'delivered', 'Delivered', 'A carrier reports a delivery.', { aliases: ['test'] }),
  event('protrack', 'package_exception', 'Package problems', 'A carrier reports a delivery problem.', { legacy: 'package_exception' }),
  event('protrack', 'photo', 'Photos added', 'Someone adds a package photo.'),
  event('protrack', 'processed', 'Packages processed', 'A package goes into storage.'),
  event('protrack', 'pickup', 'Picked up', 'Someone marks a package as picked up.', { aliases: ['picked_up'] }),
  event('inventory', 'low_stock', 'Low stock', 'A count drops below the threshold or a stock check finds a shortage.', { legacy: 'low_stock' }),
  event('inventory', 'low_wire', 'Low wire', 'A wire spool reaches its reorder point.'),
  event('inventory', 'ordered', 'Orders placed', 'An item is marked as ordered.'),
  event('inventory', 'reserved_conflict', 'Reserved stock conflicts', 'A reservation prevents a stock deduction. Only the designated reviewer receives these alerts.', { aliases: ['test'] }),
  event('rackbuilder', 'rack_locked', 'Rack locked', 'Someone locks a rack for installation.', { legacy: 'rack_lock' }),
  event('rackbuilder', 'rack_unlocked', 'Rack unlocked', 'Someone unlocks a rack.', { legacy: 'rack_lock' }),
  event('sign', 'sign_completed', 'Agreements signed', 'Everyone has signed an agreement.'),
  event('sign', 'sign_declined', 'Agreements declined', 'A signer declines an agreement.'),
  event('intake', 'intake_client_answers', 'Client responses', 'A client submits answers.'),
  event('autosms', 'autosms_confirmed', 'Appointments confirmed', 'A client confirms by text.'),
  event('autosms', 'autosms_reschedule', 'Reschedule requests', 'A client asks to change an appointment by text.'),
  event('balances', 'balance_problem', 'Balance unavailable', 'A balance check fails.', { legacy: 'balances' }),
  event('balances', 'balance_change', 'Balance changes', 'A vendor balance changes.'),
  event('balances', 'verification_needed', 'Verification needed', 'A vendor requests a verification code.'),
  event('balances', 'login_refused', 'Sign-in problems', 'A vendor refuses sign-in.'),
  event('balances', 'summary', 'Three-day summary', 'A summary of vendor balances is ready.'),
  event('crm', 'follow_ups_due', 'Follow-ups due', 'Clients are due for a follow-up.'),
  event('crm', 'accounting_token', 'QuickBooks connection', 'QuickBooks needs to reconnect.', { app: 'accounting' }),
  event('crm', 'invoice_approval', 'Invoice approvals', 'An invoice needs approval.', { app: 'invoices' }),
  event('crm', 'invoice_overdue', 'Overdue invoices', 'An invoice is past due.', { app: 'invoices' }),
  event('crm', 'invoice_held', 'Invoices on hold', 'An invoice needs attention before it can go out.', { app: 'invoices' }),
  event('crm', 'final_invoice_due', 'Final invoices', 'A job is ready for final billing.', { app: 'invoices' }),
  event('crm', 'payment_received', 'Payment received', 'A client payment comes in.', { app: 'payments' }),
  event('crm', 'payment_failed', 'Payment failed', 'A bank payment fails.', { app: 'payments' }),
  event('crm', 'payment_disputed', 'Payment disputes', 'A client disputes a payment.', { app: 'payments' }),
  event('crm', 'automation_proposal_accepted', 'Project setup', 'An accepted proposal creates a project.', { app: 'projects' }),
  event('crm', 'automation_labor_hours', 'Labor budget', 'A project reaches a labor budget threshold.', { app: 'projects' }),
  event('crm', 'change_order_ready', 'Change order approvals', 'A change order needs approval.', { app: 'projects' }),
  event('crm', 'change_orders_unsent', 'Unsent change orders', 'Change orders are still waiting to go out.', { app: 'projects' }),
  event('crm', 'daily_report', 'Daily reports', 'Someone files a daily project report.', { app: 'projects' }),
  event('proposals', 'client_viewed', 'First views', 'A client opens a proposal or change order for the first time.'),
  event('proposals', 'client_signed', 'Document signed', 'A client signs a proposal or change order.'),
  event('proposals', 'client_accepted', 'Document accepted', 'A client accepts a proposal or change order.'),
  event('proposals', 'client_declined', 'Change order declined', 'A client declines a change order.'),
  event('proposals', 'client_paid', 'Document paid', 'A client pays a deposit or change order.'),
  event('proposals', 'engineering.test', 'Equipment tests', 'An equipment test needs review.'),
  event('proposals', 'engineering.correction', 'Equipment corrections', 'A protected equipment change needs review.'),
  event('proposals', 'engineering.allowance', 'Extra reviews', 'Engineering requests another review.'),
  event('purchasing', 'purchase_approval', 'Order approvals', 'A purchase needs approval.'),
  event('purchasing', 'purchase_notice', 'Approved orders', 'An order qualifies for an approval notice.'),
  event('purchasing', 'purchase_failed', 'Checkout failures', 'An order could not be placed.'),
  event('purchasing', 'purchase_mismatch', 'Vendor checks', 'An order needs verification or differs from its approval.'),
  event('purchasing', 'payment_run', 'Vendor payment review', 'A vendor payment proposal is ready.'),
  event('purchasing', 'package_problem', 'Shipping problems', 'A carrier reports a problem with a purchase.'),
  event('purchasing', 'order_delivered', 'Order deliveries', 'A purchase arrives at its destination.'),
  event('purchasing', 'install_date_moved', 'Install date changes', 'An installation moves and affects an order.'),
  event('purchasing', 'automation_courier', 'Courier checks', 'Outstanding equipment may need a courier.'),
  event('purchasing', 'automation_recheck', 'Delivery checks', 'An upcoming installation needs delivery confirmation.'),
  event('purchasing', 'automation_missing_tomorrow', 'Next-day shortages', 'Equipment is missing or needs verification for tomorrow.'),
  event('purchasing', 'return_label_ready', 'Return labels', 'A return label is ready.'),
  event('purchasing', 'return_failed', 'Return problems', 'A return fails.'),
  event('purchasing', 'return_waiting', 'Pending returns', 'A return still needs attention.'),
  event('service', 'service_billing_approval', 'Billing approval', 'Service billing needs approval.'),
  event('service', 'service_safety', 'Safety alerts', 'A service issue needs a safety review.'),
  event('service', 'service_overdue', 'Overdue tickets', 'A service ticket needs follow-up.'),
  event('service', 'service_expiry', 'Coverage ending', 'Complimentary service coverage ends in seven days.'),
  event('service', 'plan_renewal', 'Plan renewals', 'A service plan is up for renewal.'),
  event('parkingtickets', 'parking_auto_approved', 'Automatic approvals', 'A ticket is approved automatically.'),
  event('parkingtickets', 'parking_paid', 'Tickets paid', 'A parking ticket is paid.'),
  event('parkingtickets', 'parking_failed', 'Payment problems', 'A ticket payment fails.'),
  event('parkingtickets', 'parking_due', 'Tickets due', 'A parking ticket is due soon.'),
  event('timeclock', 'clock-event', 'Clock-ins and clock-outs', 'A worker clocks in, switches activities or clocks out.'),
  event('timeclock', 'clock-request', 'Approval requests', 'A worker requests a clock-in or clock-out correction.'),
  event('timeclock', 'request-rejected', 'Declined requests', 'Your time change request is declined.'),
  event('timeclock', 'time-change-audit', 'Time entry changes', 'A saved time entry changes.'),
  event('timeclock', 'daily-clock-in-reminder', 'Clock-in reminders', 'Your scheduled first stop begins.'),
  event('timeclock', 'daily-clock-out-reminder', 'Clock-out reminders', 'You are still on the clock after your shift.'),
  event('timeclock', 'open_clock', 'Long shifts', 'A time entry has been open for too long.'),
  event('timeclock', 'overtime-watch', 'Overtime watch', 'Weekly billable hours reach the warning threshold.'),
  event('timeclock', 'drive-time-alert', 'Drive time', 'Drive time reaches the daily alert threshold.'),
  event('timeclock', 'calendar-digest', 'Calendar digest', 'The weekday schedule is ready.'),
  event('timeclock', 'reminder-snoozed', 'Snoozed reminders', 'Someone snoozes a shift reminder.'),
  event('timeclock', 'reminder-day-off', 'Day off confirmed', 'Someone confirms a day off.'),
  event('timeclock', 'reminder-drive-clock-out', 'Drive clock-out confirmed', 'A worker clocks out from a drive reminder.'),
  event('onboarding', 'training', 'Training assignments', 'A training path or mentor assignment is ready.'),
  event('onboarding', 'access', 'App access', 'Someone requests or updates access to a work tool.'),
  event('onboarding', 'signoff', 'Training reviews', 'A trainee submits work or a reviewer updates a step.'),
  event('onboarding', 'readiness', 'Readiness decisions', 'A reviewer updates what a trainee can do.'),
  event('onboarding', 'help', 'Help requests', 'Someone asks for help, replies or resolves a request.'),
  event('onboarding', 'equipment', 'Equipment receipts', 'Someone asks you to confirm receipt of equipment.'),
];

type Event = typeof notificationEvents[number];
const bySender = new Map<string, Event>();
for (const e of notificationEvents) {
  for (const kind of [e.kind, ...e.aliases]) bySender.set(`${e.module}:${kind}`, e);
}
export const eventFor = (module: string, kind: string) => bySender.get(`${module}:${kind}`);
export const muteKey = (app: string) => `app:${app}`;

const apps = [
  ...ACTIVITY_APPS.filter(a => a.key !== 'core').map(a => ({ module: a.key, name: a.name, access: a.permission })),
  { module: 'feedback', name: 'Feedback', access: null },
].sort((a, b) => a.name.localeCompare(b.name));

export async function notificationSettings(db: Db, p: Principal): Promise<NotificationPreferencesView> {
  const rows = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, p.userId));
  const mine = new Map(rows.map(r => [r.category, r]));
  const visible = (module: string | null) => module === null || (p.access[module] ?? 'none') !== 'none';
  function view(key: string, label: string, description: string, legacy: string): NotificationPreferenceView {
    const choice = mine.get(key) ?? mine.get(legacy);
    return { category: key, label, description, inApp: choice?.inApp ?? true, push: choice?.push ?? notificationCategory(legacy).push };
  }
  return {
    categories: NOTIFICATION_CATEGORIES.filter(c => visible(c.module)).map(c => view(c.key, c.label, c.description, c.key)),
    apps: apps.filter(a => visible(a.access) && (a.module !== 'photos' || visible('crm')) &&
      (a.access !== 'balances' || canReadFinances(p))).map(({ module, name }) => {
      const events = notificationEvents.filter(e => e.app === module && (!e.admin || p.isAdmin) && (recipientCheck(e)?.(p) ?? true)).map(e => {
        const choice = view(e.category, e.label, e.description, e.legacy);
        if (!e.pushSupported) choice.push = false;
        // Before app controls, stock scans used low_stock, while immediate
        // admin alerts used other. Do not quietly opt anyone into either.
        if (e.legacy === 'low_stock' && p.access.inventory === 'manage' && !mine.has(e.category)) {
          const direct = mine.get('other');
          if ((direct?.inApp ?? true) !== choice.inApp || (direct?.push ?? true) !== choice.push) {
            const status = direct?.inApp === false ? 'off' : direct?.push === false ? 'in the app' : 'in the app and on the phone';
            choice.description = `These switches show stock checks. Immediate alerts are currently ${status}. Changes apply to both.`;
          }
        }
        return { ...choice, pushSupported: e.pushSupported };
      });
      return { module, name, enabled: !!events.length && mine.get(muteKey(module))?.inApp !== false, events };
    }),
  };
}
