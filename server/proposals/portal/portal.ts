// The client's portal page for a job (CLP-040..045): one link to keep, with their proposals, change orders, invoices
// (with pay buttons), payments made and signed documents. Everything here is the client's own; nothing internal
// (costs, margins, notes, ids beyond the ones in their own links) is returned.
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { clientDocuments, clientPortalInvoices, clientPortalPayments, clientPortals, signDocuments, type ClientPortal } from '@shared/schema';
import type { Db } from '../../db';
import { conflict, notFound } from '../../lib/http';
import { hash } from '../../sign/core';
import { fileBytes } from '../../sign/files';
import { getJobSummary } from '../../spine/summary';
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
  const docs = await db.select().from(clientDocuments).where(eq(clientDocuments.jobId, portal.jobId));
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

export async function portalOverview(db: Db, portal: ClientPortal) {
  const job = await getJobSummary(db, portal.jobId);
  if (!job) throw notFound('This link is not valid any more. Ask ProTech for a new one.');
  const docs = await db.select().from(clientDocuments).where(eq(clientDocuments.jobId, portal.jobId)).orderBy(desc(clientDocuments.createdAt));

  // Proposals: the newest copy of each one put on the portal, with its state.
  const proposalDocs = docs.filter((d) => d.kind === 'proposal' && d.customerId);
  const byQuote = await proposalIdsByQuote(proposalDocs.map((d) => d.refId));
  const shared = proposalDocs.length ? await sharedProposalsFor(proposalDocs[0]!.customerId!) : [];
  const proposals = proposalDocs.flatMap((d) => {
    const ids = byQuote.get(d.refId) ?? [];
    const accepted = shared.find((s) => ids.includes(s.id) && s.state === 'accepted');
    const latest = accepted ?? shared.find((s) => s.id === ids[0]);
    return latest ? [{ ...latest, sentAt: d.firstSentAt?.toISOString() ?? null }] : [];
  });

  const changeOrders = [];
  for (const d of docs.filter((x) => x.kind === 'change_order')) {
    const v = await portalChangeOrder(db, portal, d.refId).catch(() => null);
    if (v) changeOrders.push({ id: v.id, number: v.number, title: v.title, totalCents: v.totalCents, state: v.state, sentAt: v.sentAt, paid: v.payment?.paid ?? false });
  }

  const invoiceRows = await db.select().from(clientPortalInvoices).where(eq(clientPortalInvoices.jobId, portal.jobId)).orderBy(desc(clientPortalInvoices.issuedAt));
  const invoices = [];
  for (const i of invoiceRows) {
    const balance = Math.max(0, i.amountCents - i.paidCents);
    let payUrl: string | null = null;
    if (balance > 0) payUrl = await invoicePayUrl(db, i.invoiceId).catch(() => null);
    invoices.push({ id: i.invoiceId, number: i.number, kind: i.kind, label: INVOICE_LABELS[i.kind] ?? 'Invoice', amountCents: i.amountCents, paidCents: i.paidCents, balanceCents: balance, dueDate: i.dueDate, issuedAt: i.issuedAt.toISOString(), payUrl });
  }
  const payments = (await db.select().from(clientPortalPayments).where(eq(clientPortalPayments.jobId, portal.jobId)).orderBy(desc(clientPortalPayments.receivedAt)))
    .filter((p) => p.status !== 'failed')
    .map((p) => ({ id: p.paymentId, amountCents: p.amountCents, method: p.method, status: p.status, receivedAt: p.receivedAt.toISOString(), invoiceNumber: invoiceRows.find((i) => i.invoiceId === p.invoiceId)?.number ?? null }));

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
  if (!i) throw notFound('This invoice is not on your page.');
  if (i.paidCents >= i.amountCents) throw conflict('This invoice is paid. Thank you!', 'paid');
  try {
    return { payUrl: await invoicePayUrl(db, invoiceId) };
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
  const docs = await db.select({ refId: clientDocuments.refId }).from(clientDocuments).where(and(eq(clientDocuments.jobId, portal.jobId), eq(clientDocuments.kind, 'proposal')));
  const needle = `/api/assets/${assetId}`;
  let shown = false;
  for (const d of docs) {
    const r = await ctx.db.prepare('SELECT 1 AS ok FROM publications WHERE tenant_id = ? AND quote_id = ? AND shared_at IS NOT NULL AND document LIKE ? LIMIT 1').get(tenantId, d.refId, `%${needle}%`) as Row | undefined;
    if (r) { shown = true; break; }
  }
  if (!shown) throw notFound('Image not found.');
  return readAsset(ctx, tenantId, assetId);
}
