import { and, eq, sql } from 'drizzle-orm';
import { clientDocuments, invoices, type ClientDocument, type Invoice } from '@shared/schema';
import type { Db } from '../../db';
import { invoiceIdentity } from '../../money/identity';
import { heldSettlement, invoiceLedgers, type InvoiceLedger } from '../../money/settlement';

// A job can have several proposal versions and documents. Never settle all of them
// from one receipt, or take the first unrelated invoice on this customer's account.
export async function paymentDocumentFor(db: Db, inv: Invoice) {
  if (!inv.jobId || !inv.customerId || !['deposit', 'change_order'].includes(inv.kind)) return null;
  const deposit = inv.kind === 'deposit';
  const rows = await db.select().from(clientDocuments).where(and(
    eq(clientDocuments.jobId, inv.jobId), eq(clientDocuments.customerId, inv.customerId),
    eq(clientDocuments.kind, deposit ? 'proposal' : 'change_order'),
    sql`${clientDocuments.acceptedAt} is not null and ${clientDocuments.signedAt} is not null
      and ${clientDocuments.declinedAt} is null and
      (${clientDocuments.invoiceId} is null or ${clientDocuments.invoiceId} = ${inv.id})`,
    deposit ? sql`exists (select 1 from proposals.job_handoffs h
      join core.invoice_milestones m on m.job_id=h.core_project_id and m.id=${inv.milestoneId}
      where h.quote_id=${clientDocuments.refId} and h.core_project_id=${inv.jobId}
        and m.trigger='acceptance' and m.amount_cents=${inv.amountCents} and m.archived_at is null)`
      : sql`${clientDocuments.refId}=${inv.changeOrderId} and ${clientDocuments.changeOrderId}::text=${inv.changeOrderId}
        and ${clientDocuments.acceptedTotalCents} >= ${inv.amountCents}
        and (${clientDocuments.signingTotalCents} is null or ${clientDocuments.signingTotalCents}=${clientDocuments.acceptedTotalCents})
        and exists (select 1 from core.change_orders c join core.projects j on j.id=c.job_id
          where c.id=${clientDocuments.changeOrderId} and j.id=${inv.jobId} and c.status='sent'
            and c.field->>'kind' is distinct from 'courtesy'
            and (c.reviewed_site is null or c.reviewed_site=jsonb_build_object(
              'customerId',j.customer_id,'propertyId',j.property_id)))`,
  )).limit(2);
  const d = rows[0];
  if (!d || rows.length !== 1 || !(await invoiceIdentity(db, inv, {
    jobId: d.jobId, customerId: d.customerId, kind: inv.kind, changeOrderId: d.changeOrderId,
    ...(deposit ? { quoteId: d.refId } : { milestoneId: null }),
  }))) return null;
  return d;
}

export function linkedSettlement(d: ClientDocument, ledger: InvoiceLedger) {
  if (ledger.settlement.paid && d.kind === 'change_order' && ledger.invoice.amountCents !== d.acceptedTotalCents) {
    // The agreed acceptance share may be less than the total signed change.
    return { ...ledger.settlement, state: 'installment_paid' as const, paid: false, paidAt: null };
  }
  return ledger.settlement;
}

export async function documentPayment(db: Db, d: ClientDocument, amountCents: number | null = null) {
  let invoiceId = d.invoiceId;
  if (!invoiceId) {
    // A missed issue event must not make a paid invoice look payable. Resolve
    // only one exact source and still verify the accepted document below.
    const candidates = await db.select({ id: invoices.id }).from(invoices).where(and(
      eq(invoices.jobId, d.jobId),
      d.kind === 'proposal' ? eq(invoices.kind, 'deposit')
        : and(eq(invoices.kind, 'change_order'), eq(invoices.changeOrderId, d.refId)),
    )).limit(2);
    if (candidates.length > 1 || (!candidates.length && d.paidAt)) return { invoiceId: null, ...heldSettlement() };
    if (!candidates.length) {
      return { invoiceId: null, ...heldSettlement(), state: 'open' as const, balanceCents: amountCents ?? 0 };
    }
    invoiceId = candidates[0]!.id;
  }
  const ledger = (await invoiceLedgers(db, [invoiceId])).get(invoiceId);
  if (!ledger || (d.kind === 'proposal' && amountCents != null && ledger.invoice.amountCents !== amountCents)
      || (await paymentDocumentFor(db, ledger.invoice))?.id !== d.id) {
    return { invoiceId: null, ...heldSettlement() };
  }
  return { invoiceId, ...linkedSettlement(d, ledger) };
}
