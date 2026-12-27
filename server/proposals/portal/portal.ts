// The client's portal page for a job (CLP-040..045): one link to keep, with their proposals, change orders, invoices
// (with pay buttons), payments made and signed documents. Everything here is the client's own; nothing internal
// (costs, margins, notes, ids beyond the ones in their own links) is returned.
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { clientDocuments, clientPortalInvoices, payments as ledgerPayments, clientPortals, signDocuments, type ClientPortal, type Payment } from '@shared/schema';
import type { Db } from '../../db';
import { conflict, notFound } from '../../lib/http';
import { hash } from '../../sign/core';
import { fileBytes } from '../../sign/files';
import { getJobSummary } from '../../spine/summary';
import { invoiceIdentity } from '../../money/identity';
import { invoiceLedgers, requireOpenBalance } from '../../money/settlement';
import { paymentDocumentFor } from './settlement';
import { invoicePayUrl } from '../../money/invoices-api';
import { sharedProposalsFor } from '../os/client-link';
import { os } from '../os/context';
import { readAsset } from '../services/assets';
import { portalChangeOrder } from './change-order';

type Row = Record<string, unknown>;

export const INVOICE_LABELS: Record<string, string> = {
  deposit: 'Deposit', progress: 'Progress payment', final: 'Final payment', change_order: 'Change order', service: 'Service', other: 'Invoice',
};

/** Each opening of the portal page counts (not by signed-in ProTech OS people). */
export async function touchPortal(db: Db, portal: ClientPortal, staff: boolean) {
  if (staff) return;
  await db.update(clientPortals).set({ viewCount: sql`${clientPortals.viewCount} + 1`, lastViewedAt: new Date() }).where(eq(clientPortals.id, portal.id));
}

async function proposalIdsByQuote(quoteIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!quoteIds.length) return out;
  const { ctx, tenantId } = await os();
  for (const q of quoteIds) {
    const rows = await ctx.db.prepare('SELECT id FROM publications WHERE tenant_id = ? AND quote_id = ? AND shared_at IS NOT NULL ORDER BY shared_at DESC, created_at DESC').all<Row>(tenantId, q);
    out.set(q, rows.map((r) => String(r.id)));
  }
  return out;
}

/** Sign documents the client signed for this job (proposals and change orders), newest first. */
async function signedDocuments(db: Db, portal: ClientPortal) {
  if (!portal.customerId) throw notFound();
  const docs = await db.select().from(clientDocuments).where(and(eq(clientDocuments.jobId, portal.jobId),eq(clientDocuments.customerId,portal.customerId)));
  const ids = new Map<string, string>();
  for (const d of docs) if (d.kind === 'change_order' && d.signDocumentId && d.acceptedAt) ids.set(d.signDocumentId, d.title);
  const quoteIds = docs.filter((d) => d.kind === 'proposal').map((d) => d.refId);
  if (quoteIds.length) {
    const { ctx, tenantId } = await os();
    for (const d of docs.filter((x) => x.kind === 'proposal')) {
      const rows = await ctx.db.prepare("SELECT sign_document_id FROM signature_requests WHERE tenant_id = ? AND quote_id = ? AND status = 'accepted'").all<Row>(tenantId, d.refId);
      for (const r of rows) ids.set(String(r.sign_document_id), d.title);
    }
  }
  if (!ids.size) return [];
  const rows = await db.select().from(signDocuments).where(and(inArray(signDocuments.id, [...ids.keys()]), eq(signDocuments.status, 'Completed'))).orderBy(desc(signDocuments.completedAt));
  return rows.map((r) => ({ id: r.id, title: ids.get(r.id) ?? r.title, signedAt: r.completedAt?.toISOString() ?? null }));
}

type PortalBill = typeof clientPortalInvoices.$inferSelect;
const targetFor = (portal: ClientPortal, i: PortalBill) => ({
  jobId: portal.jobId, customerId: portal.customerId, kind: i.kind,
  changeOrderId: i.changeOrderId, milestoneId: i.milestoneId,
});

async function portalLedger(db: Db, portal: ClientPortal, rows: PortalBill[]) {
  const ledger = await invoiceLedgers(db, rows.map(row => row.invoiceId));
  const hasSignedProposal = rows.some(row => row.kind === 'deposit') && !!(await db.select({ id: clientDocuments.id })
    .from(clientDocuments).where(and(eq(clientDocuments.jobId, portal.jobId), eq(clientDocuments.kind, 'proposal'),
      sql`${clientDocuments.signedAt} is not null`)).limit(1)).length;
  for (const row of rows) {
    const item = ledger.get(row.invoiceId);
    if (!item) continue;
    const i = item.invoice;
    const checkDocument = i.kind === 'change_order' || (hasSignedProposal && i.kind === 'deposit');
    if (i.status === 'draft' || !(await invoiceIdentity(db, i, targetFor(portal, row))) ||
        (checkDocument && !(await paymentDocumentFor(db, i)))) {
      ledger.delete(row.invoiceId);
    }
  }
  return ledger;
}

export async function portalOverview(db: Db, portal: ClientPortal) {
  const job = await getJobSummary(db, portal.jobId);
  if (!job || !portal.customerId || job.customer?.id !== portal.customerId) throw notFound('This link is not valid any more. Ask ProTech for a new one.');
  const docs = await db.select().from(clientDocuments).where(and(eq(clientDocuments.jobId, portal.jobId),eq(clientDocuments.customerId,portal.customerId))).orderBy(desc(clientDocuments.createdAt));

  // Proposals: the newest copy of each one put on the portal, with its state.
  const proposalDocs = docs.filter((d) => d.kind === 'proposal' && d.customerId);
  const byQuote = await proposalIdsByQuote(proposalDocs.map((d) => d.refId));
  const shared = proposalDocs.length ? await sharedProposalsFor(proposalDocs[0]!.customerId!) : [];
  const proposals = proposalDocs.flatMap((d) => {
    const ids = byQuote.get(d.refId) ?? [];
    // Re-sharing an older snapshot reuses its original shared_at timestamp.
    // Prefer the actual accepted or active offer over the most recent timestamp.
    const offers = shared.filter((s) => ids.includes(s.id));
    const latest = offers.find(s => s.state === 'accepted')
      ?? offers.find(s => s.state === 'open' || s.state === 'signing' || s.state === 'expired')
      ?? offers.find(s => s.id === ids[0]);
    return latest ? [{ ...latest, sentAt: d.firstSentAt?.toISOString() ?? null }] : [];
  });

  const changeOrders = [];
  for (const d of docs.filter((x) => x.kind === 'change_order')) {
    const v = await portalChangeOrder(db, portal, d.refId).catch(() => null);
    if (v) changeOrders.push({ id: v.id, number: v.number, title: v.title, totalCents: v.totalCents, state: v.state, sentAt: v.sentAt, paid: v.payment?.paid ?? false });
  }

  const invoiceRows = await db.select().from(clientPortalInvoices).where(and(eq(clientPortalInvoices.jobId, portal.jobId),eq(clientPortalInvoices.customerId,portal.customerId))).orderBy(desc(clientPortalInvoices.issuedAt));
  const ledger = await portalLedger(db, portal, invoiceRows);
  const invoices = [];
  // Preserve individually recorded milestone receipts. They have no native
  // invoice and must never be allocated to a proposal or change by guesswork.
  const receipts: (Payment & { refundPending?: boolean })[] = await db.select().from(ledgerPayments).where(and(eq(ledgerPayments.jobId, portal.jobId),
    eq(ledgerPayments.customerId, portal.customerId), sql`${ledgerPayments.invoiceId} is null and exists (
      select 1 from core.invoice_milestones m where m.id=${ledgerPayments.milestoneId}
        and m.job_id=${portal.jobId} and m.archived_at is null)`));
  for (const row of invoiceRows) {
    const entry = ledger.get(row.invoiceId);
    if (!entry) continue;
    const { invoice: i, settlement: s } = entry;
    receipts.push(...entry.payments);
    const payUrl = s.state === 'open' || s.state === 'partial'
      ? await invoicePayUrl(db, i.id, targetFor(portal, row)).catch(() => null) : null;
    invoices.push({ id: i.id, number: i.number, kind: i.kind, label: INVOICE_LABELS[i.kind] ?? 'Invoice',
      amountCents: i.amountCents, ...s, dueDate: i.dueDate, issuedAt: i.issuedAt.toISOString(), payUrl });
  }
  const payments = receipts.filter(p => p.customerId === portal.customerId && p.jobId === portal.jobId &&
      p.status !== 'failed' && !p.voidedAt)
    .sort((a, b) => +b.receivedAt - +a.receivedAt)
    .map(p => ({ id: p.id, amountCents: p.amountCents, surchargeCents: p.surchargeCents,
      refundedCents: p.refundPending ? null : p.refundedCents, method: p.method,
      status: p.refundPending ? 'refund_pending' : p.status, receivedAt: p.receivedAt.toISOString(),
      invoiceNumber: p.invoiceId ? ledger.get(p.invoiceId)?.invoice.number ?? null : null }));

  return {
    customerName: job.customer?.name ?? '',
    job: { name: job.name, number: job.number, address: job.address },
    proposals,
    changeOrders,
    invoices,
    payments,
    signed: await signedDocuments(db, portal),
  };
}

/** The signed PDF of one of this job's documents (only ones listed on the portal). */
export async function signedPdf(db: Db, portal: ClientPortal, signDocumentId: string): Promise<{ bytes: Buffer; name: string }> {
  const list = await signedDocuments(db, portal);
  if (!list.some((d) => d.id === signDocumentId)) throw notFound('This document is not on your page.');
  const [d] = await db.select().from(signDocuments).where(eq(signDocuments.id, signDocumentId));
  if (!d?.finalKey) throw notFound('This document is not on your page.');
  const bytes = await fileBytes(d.finalKey);
  if (hash(bytes) !== d.finalHash) throw conflict('Document integrity check failed.');
  return { bytes: Buffer.from(bytes), name: `${d.title.replace(/[^A-Za-z0-9 _.-]/g, '').trim().slice(0, 80) || 'signed'}.pdf` };
}

/** "Pay" on one of this job's invoices. */
export async function invoicePay(db: Db, portal: ClientPortal, invoiceId: string) {
  const [i] = await db.select().from(clientPortalInvoices).where(and(eq(clientPortalInvoices.invoiceId, invoiceId), eq(clientPortalInvoices.jobId, portal.jobId)));
  if (!i || !portal.customerId || i.customerId !== portal.customerId) throw notFound('This invoice is not on your page.');
  const entry = (await portalLedger(db, portal, [i])).get(invoiceId);
  if (!entry) throw notFound('This invoice is not on your page.');
  requireOpenBalance(entry.settlement);
  try {
    return { payUrl: await invoicePayUrl(db, invoiceId, targetFor(portal, i)) };
  } catch {
    throw conflict('Online payment is not available yet. Please use the payment instructions on your invoice.', 'payments_unavailable');
  }
}

/**
 * An image of one of this job's proposals (line pictures and covers uploaded in Proposals live at /api/assets/<id>,
 * which needs a login): served only when a proposal on this portal shows it.
 */
export async function portalAsset(db: Db, portal: ClientPortal, assetId: string) {
  const { ctx, tenantId } = await os();
  if (!portal.customerId) throw notFound();
  const docs = await db.select({ refId: clientDocuments.refId }).from(clientDocuments).where(and(eq(clientDocuments.jobId, portal.jobId), eq(clientDocuments.customerId,portal.customerId), eq(clientDocuments.kind, 'proposal')));
  const needle = `/api/assets/${assetId}`;
  let shown = false;
  for (const d of docs) {
    const r = await ctx.db.prepare('SELECT 1 AS ok FROM publications WHERE tenant_id = ? AND quote_id = ? AND shared_at IS NOT NULL AND document LIKE ? LIMIT 1').get(tenantId, d.refId, `%${needle}%`) as Row | undefined;
    if (r) { shown = true; break; }
  }
  if (!shown) throw notFound('Image not found.');
  return readAsset(ctx, tenantId, assetId);
}
