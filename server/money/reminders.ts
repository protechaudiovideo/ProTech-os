// Overdue invoice reminders (plan 5.7: "reminders at 7, 14 and 30 days past due"; MNY-030..MNY-032).
// A daily job prepares one reminder per invoiced, unpaid milestone at each level it has reached, tells the admins
// (in the app), and hands the client email to the platform sender only when the "email clients" switch is on
// (off by default), a send-from address is set AND OUTBOUND_ENABLED=true. Otherwise the reminder is kept as
// "held" with the reason, so Ben can send it himself. Each level is prepared once per milestone.
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { invoiceMilestones, invoiceReminders, invoiceSchedules, moneySettings } from '@shared/schema';
import { DEFAULT_MONEY_SETTINGS, fillTemplate, moneySettingsSchema, REMINDER_DAYS, daysOverdue, type MoneySettings } from '@shared/money';
import type { Db } from '../db';
import { outboundEnabled } from '../env';
import { emailSender } from '../platform/email';
import { notify } from '../platform/notifications';
import { adminIds } from '../lifecycle/approvals';
import { jobRef, localDate, prettyDate } from '../lifecycle/store';
import { dueDateFor, dueFacts } from './milestones';

export async function getMoneySettings(db: Db): Promise<MoneySettings> {
  const [row] = await db.select().from(moneySettings).where(eq(moneySettings.key, 'reminders'));
  const parsed = moneySettingsSchema.safeParse({ ...DEFAULT_MONEY_SETTINGS, ...((row?.value as object) ?? {}) });
  return parsed.success ? parsed.data : DEFAULT_MONEY_SETTINGS;
}

export async function saveMoneySettings(db: Db, value: MoneySettings, userId: string) {
  await db.insert(moneySettings).values({ key: 'reminders', value, updatedById: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: moneySettings.key, set: { value, updatedById: userId, updatedAt: new Date() } });
}

const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Prepares the reminders that are due today; returns how many were prepared, sent and held. */
export async function runInvoiceReminders(db: Db, today = localDate()): Promise<{ prepared: number; sent: number; held: number }> {
  const settings = await getMoneySettings(db);
  const open = await db.select().from(invoiceMilestones)
    .where(and(isNull(invoiceMilestones.archivedAt), isNull(invoiceMilestones.paidAt), isNotNull(invoiceMilestones.invoicedAt)));
  let prepared = 0, sent = 0, held = 0;
  const admins = open.length ? await adminIds(db) : [];
  for (const m of open) {
    const [schedule] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, m.jobId));
    const due = dueDateFor(m, await dueFacts(db, m.jobId, schedule ?? null)).date;
    const late = daysOverdue(due, today);
    const level = [...REMINDER_DAYS].reverse().find((d) => late >= d);
    if (!level) continue;
    const job = await jobRef(db, m.jobId);
    if (!job) continue;
    const vars = {
      firstName: job.firstName ?? '', job: job.name, invoice: m.invoiceNumber ?? m.label, amount: usd(m.amountCents), dueDate: prettyDate(due) ?? due ?? '', days: String(late),
    };
    const subject = fillTemplate(settings.reminderSubject, vars);
    const body = fillTemplate(settings.reminderBody, vars);
    const [row] = await db.insert(invoiceReminders).values({ milestoneId: m.id, jobId: m.jobId, level, recipient: job.email, subject, body })
      .onConflictDoNothing().returning();
    if (!row) continue; // this level is already prepared
    prepared++;
    await notify(db, {
      userIds: admins, module: 'crm', kind: 'invoice_overdue',
      title: `Invoice ${level} days overdue: ${job.customerName ?? job.name}`,
      body: `${job.name}: ${m.label}${m.invoiceNumber ? ` (invoice ${m.invoiceNumber})` : ''}, ${usd(m.amountCents)}, was due ${prettyDate(due) ?? due}.`,
      url: `/projects/${m.jobId}?tab=invoices`, dedupeKey: `invoice-overdue:${m.id}:${level}`,
    });
    const why = !settings.remindersToClient ? 'Emailing clients is switched off (Invoices settings).'
      : !outboundEnabled() ? 'Sending is off (OUTBOUND_ENABLED).'
        : !settings.fromEmail ? 'No send-from address is set.'
          : !job.email ? 'The customer has no email address.'
            : !job.firstName ? 'The customer has no first name for the greeting.'
              : null;
    const sender = why ? null : emailSender();
    if (!sender) {
      held++;
      await db.update(invoiceReminders).set({ status: 'held', detail: why ?? 'Email is not set up.', handledAt: new Date() }).where(eq(invoiceReminders.id, row.id));
      continue;
    }
    const result = await sender.send({
      from: settings.fromEmail, to: job.email!, subject,
      text: body, html: `<p>${escapeHtml(body).replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>')}</p>`,
    }, `invoice-reminder:${row.id}`).catch(() => ({ ok: false, status: 0 }));
    if (result.ok) sent++;
    else held++;
    await db.update(invoiceReminders).set({ status: result.ok ? 'sent' : 'held', detail: result.ok ? null : `The email service refused it (${result.status}).`, handledAt: new Date() })
      .where(eq(invoiceReminders.id, row.id));
  }
  return { prepared, sent, held };
}
