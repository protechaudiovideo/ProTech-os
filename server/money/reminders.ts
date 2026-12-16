import { mayDeliver } from '../platform/delivery-controls';
// Overdue invoice reminders (plan 5.7: "reminders at 7, 14 and 30 days past due"; MNY-030..MNY-032).
// A daily job prepares one reminder per invoiced, unpaid milestone at each level it has reached, tells the admins
// (in the app), and hands the client email to the platform sender only when the "email clients" switch is on
// (off by default), a send-from address is set AND OUTBOUND_ENABLED=true. Otherwise the reminder is kept as
// "held" with the reason, so Ben can send it himself. Each level is prepared once per milestone.
import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { customers, invoiceMilestones, invoiceReminders, invoices, invoiceSchedules, moneySettings } from '@shared/schema';
import { BUSINESS_FROM_EMAIL, DEFAULT_MONEY_SETTINGS, fillTemplate, moneySettingsSchema, REMINDER_DAYS, daysOverdue, type MoneySettings } from '@shared/money';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { emailSender } from '../platform/email';
import { notify } from '../platform/notifications';
import { adminIds } from '../lifecycle/approvals';
import { jobRef, localDate, prettyDate } from '../lifecycle/store';
import { dueDateFor, dueFacts } from './milestones';

/** The pay link (same as invoices.ts payUrlFor; kept here so reminders do not import the invoicing module). */
function payLinkFor(token: string) {
  const e = env();
  const host = e.APP_URL ? e.APP_URL.replace(/\/$/, '') : (() => { const h = e.VERCEL_ENV === 'production' ? e.VERCEL_PROJECT_PRODUCTION_URL : e.VERCEL_BRANCH_URL ?? e.VERCEL_URL; return h ? `https://${h}` : 'http://localhost:5000'; })();
  return `${host}/pay/${token}`;
}

export async function getMoneySettings(db: Db): Promise<MoneySettings> {
  const [row] = await db.select().from(moneySettings).where(eq(moneySettings.key, 'reminders'));
  const parsed = moneySettingsSchema.safeParse({ ...DEFAULT_MONEY_SETTINGS, ...((row?.value as object) ?? {}) });
  const out = parsed.success ? parsed.data : DEFAULT_MONEY_SETTINGS;
  return { ...out, fromEmail: out.fromEmail || BUSINESS_FROM_EMAIL };
}

export async function saveMoneySettings(db: Db, value: MoneySettings, userId: string) {
  await db.insert(moneySettings).values({ key: 'reminders', value, updatedById: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: moneySettings.key, set: { value, updatedById: userId, updatedAt: new Date() } });
}

const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

interface ReminderTarget {
  milestoneId: string | null; invoiceId: string | null; jobId: string | null; customerId: string | null; due: string | null;
  label: string; invoice: string; amountCents: number; payLink: string | null; url: string;
}

/** Customer facts for the greeting and the address (from the job, else the invoice's customer). */
async function who(db: Db, t: ReminderTarget) {
  const job = t.jobId ? await jobRef(db, t.jobId) : null;
  if (job) return { name: job.customerName ?? job.name, jobName: job.name, firstName: job.firstName, email: job.email };
  if (!t.customerId) return null;
  const [c] = await db.select().from(customers).where(eq(customers.id, t.customerId));
  return c ? { name: c.displayName, jobName: t.label, firstName: c.firstName, email: c.email } : null;
}

/**
 * Prepares the reminders that are due today; returns how many were prepared, sent and held. Covers invoiced
 * milestones and ProTech OS invoices that are not milestones (change orders, service); every reminder carries the
 * invoice's pay link when ProTech OS issued it (PAY-043).
 */
export async function runInvoiceReminders(db: Db, today = localDate()): Promise<{ prepared: number; sent: number; held: number }> {
  const settings = await getMoneySettings(db);
  const targets: ReminderTarget[] = [];
  const open = await db.select().from(invoiceMilestones)
    .where(and(isNull(invoiceMilestones.archivedAt), isNull(invoiceMilestones.paidAt), isNotNull(invoiceMilestones.invoicedAt)));
  const live = open.length ? await db.select().from(invoices).where(and(inArray(invoices.milestoneId, open.map((m) => m.id)), ne(invoices.status, 'void'))) : [];
  for (const m of open) {
    const inv = live.find((i) => i.milestoneId === m.id) ?? null;
    if (inv?.status === 'paid') continue;
    const [schedule] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, m.jobId));
    const due = inv?.dueDate ?? dueDateFor(m, await dueFacts(db, m.jobId, schedule ?? null)).date;
    targets.push({
      milestoneId: m.id, invoiceId: inv?.id ?? null, jobId: m.jobId, customerId: null, due, label: m.label, invoice: m.invoiceNumber ?? m.label,
      amountCents: inv ? inv.amountCents - inv.paidCents : m.amountCents, payLink: inv ? payLinkFor(inv.payToken) : null, url: `/projects/${m.jobId}?tab=invoices`,
    });
  }
  const standalone = await db.select().from(invoices).where(and(isNull(invoices.milestoneId), inArray(invoices.status, ['sent', 'partially_paid'])));
  for (const inv of standalone) {
    targets.push({
      milestoneId: null, invoiceId: inv.id, jobId: inv.jobId, customerId: inv.customerId, due: inv.dueDate, label: inv.label, invoice: inv.number,
      amountCents: inv.amountCents - inv.paidCents, payLink: payLinkFor(inv.payToken), url: `/invoices/${inv.id}`,
    });
  }
  let prepared = 0, sent = 0, held = 0;
  const admins = targets.length ? await adminIds(db) : [];
  for (const t of targets) {
    const late = daysOverdue(t.due, today);
    const level = [...REMINDER_DAYS].reverse().find((d) => late >= d);
    if (!level || t.amountCents <= 0) continue;
    const c = await who(db, t);
    if (!c) continue;
    const vars = {
      firstName: c.firstName ?? '', job: c.jobName, invoice: t.invoice, amount: usd(t.amountCents), dueDate: prettyDate(t.due) ?? t.due ?? '', days: String(late), payLink: t.payLink ?? '',
    };
    const subject = fillTemplate(settings.reminderSubject, vars);
    let body = fillTemplate(settings.reminderBody, vars);
    if (t.payLink && !settings.reminderBody.includes('{payLink}')) body += `\n\nPay online by card or bank transfer: ${t.payLink}`;
    const [row] = await db.insert(invoiceReminders).values({ milestoneId: t.milestoneId, invoiceId: t.invoiceId, jobId: t.jobId, level, recipient: c.email, subject, body })
      .onConflictDoNothing().returning();
    if (!row) continue; // this level is already prepared
    prepared++;
    await notify(db, {
      userIds: admins, module: 'crm', kind: 'invoice_overdue',
      title: `Invoice ${level} days overdue: ${c.name}`,
      body: `${c.jobName}: ${t.label}${t.invoice !== t.label ? ` (invoice ${t.invoice})` : ''}, ${usd(t.amountCents)}, was due ${prettyDate(t.due) ?? t.due}.`,
      url: t.url, dedupeKey: `invoice-overdue:${t.milestoneId ?? t.invoiceId}:${level}`,
    });
    const why = !settings.remindersToClient ? 'Emailing clients is switched off (Invoices settings).'
      : !outboundEnabled() ? 'Sending is off (OUTBOUND_ENABLED).'
        : !settings.fromEmail ? 'No send-from address is set.'
          : !c.email ? 'The customer has no email address.'
            : !c.firstName ? 'The customer has no first name for the greeting.'
              : null;
    const sender = !why && await mayDeliver(db, 'billing', c!.email!) ? emailSender() : null;
    if (!sender) {
      held++;
      await db.update(invoiceReminders).set({ status: 'held', detail: why ?? 'Email is not set up.', handledAt: new Date() }).where(eq(invoiceReminders.id, row.id));
      continue;
    }
    const result = await sender.send({
      from: settings.fromEmail, to: c.email!, subject,
      text: body, html: `<p>${escapeHtml(body).replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>')}</p>`,
    }, `invoice-reminder:${row.id}`).catch(() => ({ ok: false, status: 0 }));
    if (result.ok) sent++;
    else held++;
    await db.update(invoiceReminders).set({ status: result.ok ? 'sent' : 'held', detail: result.ok ? null : `The email service refused it (${result.status}).`, handledAt: new Date() })
      .where(eq(invoiceReminders.id, row.id));
  }
  return { prepared, sent, held };
}
