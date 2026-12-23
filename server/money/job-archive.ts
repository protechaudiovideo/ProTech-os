import type { Request } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { JobInvoiceHistory, HistoricalInvoice, ManualBillingReview } from '@shared/job-invoice-history';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict } from '../lib/http';
import { unseal } from '../lib/seal';

export const archiveReview = z.strictObject({ revision: z.string().regex(/^[a-f0-9]{64}$/), distinctCharge: z.literal(true) });
export type SignedReview = { req: Request; review: ManualBillingReview };
type Stored = { kind: string; source: string; sealed: string };
type Fields = Record<string, unknown>;
type Project = {
  customer: string | null; number: string | null; site: string | null; price: string | null;
  legacy: boolean; ambiguous: boolean;
};
type Ledger = { id: string; kind: 'external' | 'native' | 'schedule'; number: string | null; amount: string; state: string };

function decode(row: Stored): Fields | null {
  try {
    const record = unseal<{ kind: string; key: string; data: Fields } | null>(row.sealed, null);
    return record?.kind === row.kind && record.key === row.source && record.data && typeof record.data === 'object'
      ? record.data : null;
  } catch {
    // Never log archive contents or surface a decryption exception in the UI.
    return null;
  }
}
const reference = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? String(value)
  : typeof value === 'string' && /^[A-Za-z0-9#][A-Za-z0-9 ._/#-]{0,59}$/.test(value.trim()) ? value.trim() : null;

function invoiceDate(value: unknown) {
  if (typeof value !== 'string') return null;
  const day = value.split('T')[0];
  if (z.iso.date().safeParse(day).success) return day!;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  return us ? z.iso.date().safeParse(us[3] + '-' + us[1]!.padStart(2, '0') + '-' + us[2]!.padStart(2, '0')).data ?? null : null;
}

/** Only invoke from finance projections or inside the native issue transaction.
 * The archive importer binds each invoice to a customer through its account.
 * Verify that binding again and compare the entire project number. Never match
 * a name, a substring, an address, a price or a status to a customer. */
export async function jobInvoiceHistory(db: Db, jobId: string, customerId?: string) {
  const [job] = (await db.execute<Project>(sql`
    select j.customer_id as customer,j.number,j.property_id as site,j.price_cents::text as price,j.dtools_id is not null as legacy,
      exists(select 1 from core.projects other where other.id<>j.id
        and other.customer_id=j.customer_id and btrim(other.number)=btrim(j.number)) as ambiguous
    from core.projects j where j.id=${jobId}`)).rows;
  if (!job || (customerId && customerId !== job.customer) || (!job.legacy && (!job.customer || !job.number))) return null;
  const source = !job.customer || !job.number ? [] : (await db.execute<Stored>(sql`
    select kind,source_key as source,sealed from core.dtools_archive
    where customer_id=${job.customer} and kind in ('account','invoice') order by kind,source_key`)).rows;
  const accounts = new Set<string>();
  const matches: Fields[] = [];
  let unreadable = false, uncertain = false, relevant = false;
  for (const entry of source) {
    const data = decode(entry);
    if (!data) { unreadable = true; continue; }
    if (entry.kind === 'account') {
      if (data.accountNumber === entry.source && (!data.customerId || data.customerId === job.customer)) accounts.add(entry.source);
      continue;
    }
    if (!job.number?.trim() || !['number','string'].includes(typeof data.projectNumber)
        || String(data.projectNumber).trim() !== job.number.trim()) continue;
    relevant = true;
    if (job.ambiguous || typeof data.accountNumber !== 'string' || !accounts.has(data.accountNumber) || (data.customerId && data.customerId !== job.customer)) {
      uncertain = true;
      continue;
    }
    if (Array.isArray(data.discrepancies) && data.discrepancies.length) uncertain = true;
    matches.push(data);
  }
  if (!job.legacy && !relevant) return null;
  // This is a snapshot for one manual issuance, not an authorization to bill
  // every milestone. A new invoice, void, payment or changed schedule invalidates it.
  const ledger = (await db.execute<Ledger>(sql`
    select id::text,'native' as kind,number,amount_cents::text as amount,
      concat_ws('/',status,paid_cents,pending_cents,voided_at) as state
      from core.invoices where job_id=${jobId}
    union all
    select id::text,case when invoice_number is not null and invoiced_at is not null then 'external' else 'schedule' end,
      invoice_number,amount_cents::text,concat_ws('/',trigger,paid_cents,paid_at,invoiced_at,due_date_manual,updated_at)
      from core.invoice_milestones where job_id=${jobId} and archived_at is null
    order by kind,id`)).rows;
  const rows = matches.map((data): HistoricalInvoice => {
    const number = reference(data.invoiceNumber ?? data.number);
    const amountCents = (!data.currency || data.currency === 'USD') && typeof data.amountCents === 'number'
      && Number.isSafeInteger(data.amountCents) ? data.amountCents : null;
    const same = ledger.filter(item => number && item.number === number);
    const duplicate = matches.filter(other => number && reference(other.invoiceNumber ?? other.number) === number).length > 1;
    const recorded = !duplicate && same.length === 1 && same[0]!.kind === 'external'
      && amountCents != null && amountCents === Number(same[0]!.amount);
    const possible = duplicate || same.length || ledger.some(item => item.kind !== 'schedule' && Number(item.amount) === amountCents);
    return { number, date: invoiceDate(data.date), amountCents, match: recorded ? 'external' : possible ? 'possible_duplicate' : 'unmatched' };
  }).sort((a,b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const needsReconciliation = unreadable || uncertain || !rows.length || rows.some(r => r.match !== 'external');
  const warning = unreadable ? 'Some archived records could not be verified. Reconcile against the original invoices.'
    : uncertain || !rows.length ? 'The project and customer could not be matched to a complete invoice history. Reconcile the original records.'
    : needsReconciliation ? 'Reconcile prior invoices against the signed terms before billing this job.'
    : 'The archived numbers and amounts are recorded on the schedule. Check receipts separately.';
  const history: JobInvoiceHistory = { readOnly: true, needsReconciliation, warning, rows };
  return { history, revision: sha256(JSON.stringify([jobId, job, history, ledger])) };
}

export async function reviewBeforeIssue(db: Db, jobId: string, userId: string | null, signed?: SignedReview) {
  const context = await jobInvoiceHistory(db, jobId);
  if (!context) {
    if (signed) throw conflict('This job changed. Reopen the invoice and check its history again.', 'archive_changed');
    return null;
  }
  if (!userId) throw conflict('The office needs to review prior billing before issuing this invoice.', 'archive_review');
  if (!context.history.needsReconciliation && !signed) return null;
  if (!signed || signed.req.principal?.via !== 'session' || signed.req.principal.userId !== userId ||
      !signed.review.distinctCharge || signed.review.revision !== context.revision)
    throw conflict('Reconcile prior invoices in the job’s Invoices tab and confirm this is a separate charge.', 'archive_review');
  return async (invoiceId: string) => audit(db, signed.req, {
    module: 'balances', action: 'invoice.archive_reconciled', entity: 'invoice', entityId: invoiceId,
    after: { jobId, revision: context.revision, records: context.history.rows.length, distinctCharge: true },
  });
}
