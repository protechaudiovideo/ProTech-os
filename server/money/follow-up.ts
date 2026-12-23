import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { invoiceMilestones, invoices, payments, type Invoice, type InvoiceMilestone } from '@shared/schema';
import type { FollowUpHold } from '@shared/money';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { localDate } from '../lifecycle/store';
import { lockMilestone } from './milestones';

export const holdInput = z.object({
  hold: z.discriminatedUnion('reason', [
    z.object({ reason: z.literal('promise'), through: z.iso.date() }).strict(),
    z.object({ reason: z.enum(['reply', 'dispute']), through: z.null() }).strict(),
  ]).nullable(),
}).strict();

export function holdActive(hold: FollowUpHold | null, today: string) {
  return !!hold && (hold.reason !== 'promise' || !hold.through || hold.through >= today);
}

/** Holds apply equally to the native invoice and a milestone invoiced outside ProTech OS. */
export async function reminderPaused(db: Db, inv: Invoice | null, milestone: InvoiceMilestone | null, today: string) {
  if (inv?.pendingCents || holdActive(inv?.followUpHold ?? null, today) || holdActive(milestone?.followUpHold ?? null, today)) return true;
  const [open] = await db.select({ id: payments.id }).from(payments).where(and(
    or(inv ? eq(payments.invoiceId, inv.id) : undefined, milestone ? eq(payments.milestoneId, milestone.id) : undefined),
    isNull(payments.voidedAt), inArray(payments.status, ['pending', 'disputed']),
  )).limit(1);
  return !!open;
}

/** Call from the same signed-in office transaction as the audit log. */
export async function setHold(db: Db, subject: 'milestones' | 'invoices', id: string, hold: FollowUpHold | null) {
  if (hold?.through && hold.through < localDate()) throw badRequest('Choose today or a later promise date.');
  if (subject === 'milestones') {
    const m = await lockMilestone(db, id);
    if (!m.invoicedAt || m.paidAt) throw conflict('Only sent, unpaid invoices have follow-up reminders.');
    const [native] = await db.select({ id: invoices.id }).from(invoices)
      .where(and(eq(invoices.milestoneId, id), isNull(invoices.voidedAt))).limit(1);
    if (native) throw conflict('Update reminders on the issued ProTech OS invoice.');
    await db.update(invoiceMilestones).set({ followUpHold: hold, updatedAt: new Date() }).where(eq(invoiceMilestones.id, id));
    return { before: m.followUpHold, hold };
  }
  const [inv] = await db.select().from(invoices).where(eq(invoices.id, id)).for('update');
  if (!inv) throw notFound('No such invoice.');
  if (!inv.sentAt || !['sent', 'partially_paid'].includes(inv.status))
    throw conflict('Only sent, unpaid invoices have follow-up reminders.');
  await db.update(invoices).set({ followUpHold: hold, updatedAt: new Date() }).where(eq(invoices.id, id));
  return { before: inv.followUpHold, hold };
}
