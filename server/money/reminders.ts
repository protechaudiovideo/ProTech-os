import { mayDeliver } from '../platform/delivery-controls';
// Only the previous, explicitly configured invoice email cadence can send.
// Project follow-up and all text messages are private plans for staff.
import { and, eq } from 'drizzle-orm';
import { invoiceReminders, moneySettings } from '@shared/schema';
import { BUSINESS_FROM_EMAIL, DEFAULT_MONEY_SETTINGS, fillTemplate, moneySettingsSchema, type MoneySettings } from '@shared/money';
import { deliveryReceipt } from './delivery';
import { inspectCollection, openSubjects, prepareCollection, type CollectionContext } from './collections';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { emailSender } from '../platform/email';
import { notify } from '../platform/notifications';
import { adminIds } from '../lifecycle/approvals';
import { localDate, prettyDate } from '../lifecycle/store';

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

function legacyEmail(ctx: CollectionContext, settings: MoneySettings) {
  const { customer, inv, job, m, due, view } = ctx;
  const vars = {
    firstName: customer?.firstName ?? '', job: job?.name ?? inv?.label ?? m?.label ?? '',
    invoice: view.invoiceNumber, amount: usd(view.amountCents), dueDate: prettyDate(due) ?? due ?? '',
    days: String(view.day), payLink: inv ? payLinkFor(inv.payToken) : '',
  };
  const subject = fillTemplate(settings.reminderSubject, vars);
  let body = fillTemplate(settings.reminderBody, vars);
  if (vars.payLink && !settings.reminderBody.includes('{payLink}')) body += '\n\nPay online by bank transfer (ACH) or card: ' + vars.payLink;
  return { subject, body };
}

/** Each morning claims one stable row. A process that exits before recording a
 * provider response leaves a claim for review, never a blind second attempt. */
export async function runInvoiceReminders(db: Db, today = localDate()) {
  const settings = await getMoneySettings(db);
  let prepared = 0, sent = 0, held = 0;
  for (const target of await openSubjects(db)) {
    const claim = await db.transaction(async tx => {
      const ctx = await inspectCollection(tx, target, today, true);
      if (!ctx?.canPrepare) return null;
      const mail = ctx.view.action === 'legacy_email' ? legacyEmail(ctx, settings) : undefined;
      const row = await prepareCollection(tx, ctx, mail);
      return row ? { row, ctx, mail } : null;
    });
    if (!claim) continue;
    prepared++;
    const { row, ctx, mail } = claim;
    if (!mail) {
      held++;
      continue;
    }
    const { view } = ctx;
    await notify(db, {
      userIds: await adminIds(db), module: 'crm', kind: 'invoice_overdue',
      title: 'Invoice ' + view.day + ' days overdue · ' + view.customer,
      body: view.invoiceNumber + ' · ' + usd(view.amountCents) + ' due ' + (prettyDate(ctx.due) ?? ''),
      url: view.url, dedupeKey: 'invoice-overdue:' + (row.milestoneId ?? row.invoiceId) + ':' + row.level,
    });
    // Never hold a transaction open across the mail provider. Recheck switches,
    // current recipient, silence, balance and message immediately before dispatch.
    const fresh = await getMoneySettings(db);
    const current = await inspectCollection(db, target, today);
    const currentMail = current && legacyEmail(current, fresh);
    const why = !fresh.remindersToClient ? 'Emailing clients is switched off (Invoices settings).'
      : !outboundEnabled() ? 'Sending is off (OUTBOUND_ENABLED).'
      : !fresh.fromEmail ? 'No send-from address is set.'
      : !row.recipient ? 'The customer has no email address.'
      : !current?.customer?.firstName ? 'Confirm the current customer and greeting.'
      : current.view.action !== 'legacy_email' || current.view.finished || current.event?.id !== row.id ||
        current.event.status !== 'prepared' || current.view.amountCents !== view.amountCents ||
        current.customer.email !== row.recipient || currentMail?.subject !== mail.subject || currentMail.body !== mail.body
        ? 'The invoice, customer or contact status changed. Review before following up.'
        : null;
    const sender = !why && row.recipient && await mayDeliver(db, 'billing', row.recipient) ? emailSender() : null;
    if (!sender) {
      held++;
      await db.update(invoiceReminders).set({ status: 'held', detail: why ?? 'Email delivery is unavailable.', handledAt: new Date() })
        .where(and(eq(invoiceReminders.id, row.id), eq(invoiceReminders.status, 'prepared')));
      continue;
    }
    const result = await sender.send({
      from: fresh.fromEmail, to: row.recipient!, subject: mail.subject,
      text: mail.body, html: '<p>' + escapeHtml(mail.body).replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>') + '</p>',
    }, 'invoice-reminder:' + row.id).catch(() => ({ ok: false, status: 0, id: undefined }));
    const receipt = deliveryReceipt(result);
    if (receipt.state === 'sent') sent++;
    else held++;
    await db.update(invoiceReminders).set({
      status: receipt.state, providerId: receipt.providerId,
      detail: receipt.state === 'sent' ? null : receipt.state === 'uncertain' ? 'Check delivery with the provider before any retry.'
        : 'The email provider refused this reminder (' + result.status + ').',
      handledAt: new Date(),
    }).where(and(eq(invoiceReminders.id, row.id), eq(invoiceReminders.status, 'prepared')));
  }
  return { prepared, sent, held };
}
