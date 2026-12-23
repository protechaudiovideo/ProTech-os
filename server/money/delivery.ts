// Only a single provider request may be active for an invoice. Keep the claim
// across process exits. An email timeout says nothing about client receipt.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { invoices, type Invoice } from '@shared/schema';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';

const claimWindow = 5 * 60_000;
export { deliveryReceipt } from '../platform/email';
export const unclearLegacy = (detail: string | null) => /service refused it \((0|408|5\d\d)\)/.test(detail ?? '');

export function deliveryState(inv: Invoice) {
  if (inv.sendState === 'held' && unclearLegacy(inv.sendDetail)) return 'uncertain';
  if (inv.sendState === 'sending' && (!inv.deliveryStartedAt || Date.now() - inv.deliveryStartedAt.valueOf() >= claimWindow)) return 'uncertain';
  return inv.sendState;
}

export function requireDeliveryIdle(inv: Invoice) {
  const state = deliveryState(inv);
  if (state === 'sending') throw conflict('Email delivery is in progress. Check again in a moment.', 'delivery_in_progress');
  if (state === 'uncertain') throw conflict('An administrator needs to verify the previous email with the provider.', 'delivery_uncertain');
}

/** A concurrent approval or hold cannot erase an active claim or a sent status. */
export const beforeDelivery = (id: string) => and(
  eq(invoices.id, id), isNull(invoices.sentAt),
  inArray(invoices.sendState, ['none', 'approved', 'awaiting_approval', 'held']),
  sql`(${invoices.sendState} <> 'held' or coalesce(${invoices.sendDetail}, '') !~ 'service refused it [(](0|408|5[0-9][0-9])[)]')`,
  inArray(invoices.status, ['issued', 'partially_paid']),
);

export async function lockInvoice(db: Db, id: string) {
  const [inv] = await db.select().from(invoices).where(eq(invoices.id, id)).for('update');
  if (!inv) throw notFound('No such invoice.');
  return inv;
}

export function checkAttempt(inv: Invoice, id: string | null) {
  if (inv.deliveryAttempt !== id) throw conflict('Another attempt was recorded. Refresh the invoice.', 'attempt_changed');
}
