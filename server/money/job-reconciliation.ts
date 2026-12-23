import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { creditedCents } from '@shared/payments';
import { calculateQuote, isLineIncluded } from '@shared/proposals/calc';
import { quoteContentSchema } from '@shared/proposals/schemas';
import { invoiceMilestones, invoiceSchedules, invoices, payments } from '@shared/schema';
import type { BillingComparison, EstimateEvidence } from '@shared/job-profit';
import type { Db } from '../db';
import { PROTECH_TENANT } from '../proposals/services/tenants';

const blank: EstimateEvidence = {
  source: null, baseCents: null, netCents: null, taxCents: null, equipmentCents: null, laborCents: null, hours: null,
};

// Preserve the original accepted economics. A project's current contract_quote
// may already include a portal change, so never add changes to that snapshot.
export function acceptedEstimate(content: string, baseCents: number, source: string): EstimateEvidence {
  const estimate = { ...blank, baseCents, source };
  try {
    const raw = JSON.parse(content);
    const quote = quoteContentSchema.parse(raw);
    const totals = calculateQuote(quote);
    if (!totals.includedLineCount || totals.totalCents !== baseCents) return estimate;
    const lines = quote.lines.filter(isLineIncluded);
    if (new Set(lines.map(l => l.id)).size !== lines.length) return estimate;
    const missingEquipment = lines.some(line => line.kind !== 'labor' && !line.costCents &&
      !['pm','mobilization','invisible_labor'].includes(line.ruleKey));
    const missingLabor = lines.some(line => line.kind === 'labor' ? !line.costCents
      : line.laborHours > 0 && !(line.laborCostCents ?? raw.laborCostCents));
    const labor = totals.attachedLaborCostCents + lines.reduce((sum, line) =>
      sum + (line.kind === 'labor' ? totals.lines[line.id]!.extendedCostCents : 0), 0);
    return {
      ...estimate, netCents: totals.netCents, taxCents: totals.taxCents, hours: totals.hours,
      equipmentCents: missingEquipment ? null : totals.costCents - labor, laborCents: missingLabor ? null : labor,
    };
  } catch {
    return estimate;
  }
}

async function jobEstimate(db: Db, jobId: string, customerId: string | null, schedule: number | null, issues: Set<string>) {
  const rows = (await db.execute<{
    status: string; content: string; number: string; version: string; base: string; customer: string | null;
  }>(sql`
    select q.status, q.content, q.number, q.version, p.base_contract_cents as base, c.customer_id as customer
      from proposals.projects p join proposals.quotes q on q.tenant_id=p.tenant_id and q.id=p.quote_id
      join proposals.clients c on c.tenant_id=p.tenant_id and c.id=p.client_id
      where p.core_project_id=${jobId} and p.tenant_id=${PROTECH_TENANT}
        and not exists (select 1 from proposals.change_order_links l where l.tenant_id=p.tenant_id and l.kind='quote' and l.ref_id=p.quote_id)
    union all
    select q.status, q.content, q.number, q.version, q.total_cents as base, c.customer_id as customer
      from proposals.opportunities o join proposals.quotes q on q.tenant_id=o.tenant_id and q.opportunity_id=o.id
      join proposals.clients c on c.tenant_id=o.tenant_id and c.id=o.client_id
      where o.core_project_id=${jobId} and o.tenant_id=${PROTECH_TENANT} and q.status='accepted' and q.source='dtools'
      and not exists (select 1 from proposals.projects p where p.tenant_id=q.tenant_id and p.quote_id=q.id)
  `)).rows;
  if (!customerId) issues.add('Link a customer to this job.');
  if (!rows.length) return { ...blank, source: schedule == null ? null : 'Invoice schedule · verify signed base', baseCents: schedule };
  const row = rows[0]!;
  if (rows.length !== 1 || row.status !== 'accepted' || !row.customer || row.customer !== customerId) {
    issues.add('Resolve conflicting accepted proposals or customer links.');
    return blank;
  }
  if (schedule != null && Number(row.base) !== schedule)
    issues.add('The invoice schedule differs from the original accepted contract. Check for changes already included.');
  return acceptedEstimate(row.content, Number(row.base), row.number + ' v' + row.version);
}

type Change = {
  id: string; status: string; customer: string | null; signed: boolean; declined: boolean;
  accepted: string | null; items: number; unpriced: number; partial: boolean;
}
async function changeEvidence(db: Db, jobId: string) {
  return (await db.execute<Change>(sql`
    select coalesce(co.id,d.id) as id, co.status, d.customer_id as customer,
      d.signed_at is not null and d.accepted_at is not null and d.declined_at is null as signed,
      d.declined_at is not null as declined, d.accepted_total_cents as accepted,
      ((d.accepted_at is not null) <> (d.signed_at is not null)
        or (d.accepted_at is not null and (
          d.ref_id is distinct from co.id::text or d.job_id is distinct from co.job_id
          or d.declined_at is not null or co.status in ('courtesy','declined')))) as partial,
      count(ci.id)::int as items,
      count(ci.id) filter (where (ci.kind in ('scope','equipment') and ci.unit_price_cents is null)
        or (ci.kind='credit' and ci.credit_cents is null)
        or (ci.kind='labor' and (ci.hours is null or ci.technicians is null)))::int as unpriced
    from core.change_orders co
      full join core.client_documents d on d.kind='change_order' and d.change_order_id=co.id
      left join core.change_order_items ci on ci.change_order_id=co.id and ci.job_id=co.job_id and ci.removed_at is null and ci.kind<>'note'
    where co.job_id=${jobId}
      or (d.job_id=${jobId} and d.kind='change_order' and (d.accepted_at is not null or d.signed_at is not null))
    group by co.id, d.id order by co.id, d.id
  `)).rows;
}

/** Internal only. Call after owner authorization. Select amounts and linkage,
 * never credentials, pay links, invoice notes, processor or employee details. */
export async function reconcileJob(db: Db, jobId: string, customerId: string | null) {
  const issues = new Set<string>();
  const [[schedule], milestones, allInvoices, receipts, changes] = await Promise.all([
    db.select({ total: invoiceSchedules.totalCents }).from(invoiceSchedules).where(eq(invoiceSchedules.jobId, jobId)),
    db.select({
      id: invoiceMilestones.id, paid: invoiceMilestones.paidCents, paidAt: invoiceMilestones.paidAt,
      amount: invoiceMilestones.amountCents, invoicedAt: invoiceMilestones.invoicedAt, number: invoiceMilestones.invoiceNumber,
    }).from(invoiceMilestones).where(and(eq(invoiceMilestones.jobId, jobId), isNull(invoiceMilestones.archivedAt))),
    db.select({
      id: invoices.id, kind: invoices.kind, status: invoices.status, customer: invoices.customerId, number: invoices.number,
      milestone: invoices.milestoneId, change: invoices.changeOrderId, amount: invoices.amountCents,
      paid: invoices.paidCents, pending: invoices.pendingCents, voided: invoices.voidedAt,
    }).from(invoices).where(and(eq(invoices.jobId, jobId), ne(invoices.kind, 'service'))),
    db.select({
      milestone: payments.milestoneId, invoice: payments.invoiceId, status: payments.status, customer: payments.customerId,
      job: payments.jobId, invoiceKind: invoices.kind,
      appliedCents: payments.appliedCents, refundedCents: payments.refundedCents, settledAt: payments.settledAt,
      voidedAt: payments.voidedAt,
    }).from(payments).leftJoin(invoices, eq(invoices.id, payments.invoiceId))
      .where(or(eq(payments.jobId, jobId), eq(invoices.jobId, jobId))),
    changeEvidence(db, jobId),
  ]);
  const estimate = await jobEstimate(db, jobId, customerId, schedule?.total ?? null, issues);
  const allocations = new Map<string, number>();
  const pending = new Map<string, number>();
  const invoiceIds = new Set(allInvoices.map(i => i.id));
  const milestoneIds = new Set(milestones.map(m => m.id));
  for (const receipt of receipts) {
    if (receipt.invoiceKind === 'service') continue;
    const key = receipt.invoice ?? receipt.milestone;
    // A native receipt supersedes cached totals, even after a reversal or
    // while pending. Otherwise a stale paid amount could be counted as cash.
    if (key && !allocations.has(key)) allocations.set(key, 0);
    if (receipt.voidedAt || receipt.status === 'failed') continue;
    if (!key || receipt.job !== jobId || receipt.customer !== customerId
      || (receipt.invoice ? !invoiceIds.has(receipt.invoice) : !milestoneIds.has(key))) {
      issues.add('Verify an unmatched receipt.');
      continue;
    }
    if (receipt.status === 'pending') {
      pending.set(key, (pending.get(key) ?? 0) + receipt.appliedCents);
      continue;
    }
    if (!receipt.settledAt || receipt.status === 'disputed') {
      issues.add('Resolve a disputed or unsettled payment.');
      continue;
    }
    allocations.set(key, (allocations.get(key) ?? 0) + creditedCents(receipt));
  }

  let invoicedCents = 0, collectedCents = 0, directCents = 0, receivableCents = 0, pendingCents = 0;
  const billedChanges = new Map<string, number>();
  const billedMilestones = new Set<string>();
  const invoiceNumbers = new Map(allInvoices.map(i => [i.number, i]));
  const count = (amount: number, paid: number, onInvoice: boolean) => {
    if (paid > amount) issues.add('Verify an overpayment or misapplied receipt.');
    if (onInvoice) {
      invoicedCents += amount;
      receivableCents += Math.max(0, amount - paid);
    } else directCents += paid;
    collectedCents += paid;
  };
  for (const i of allInvoices) {
    if (i.status === 'void' || i.status === 'draft' || i.voided) {
      if (allocations.get(i.id) || pending.get(i.id)) issues.add('Review a receipt linked to an inactive invoice.');
      continue;
    }
    if (!i.customer || i.customer !== customerId) {
      issues.add('Verify the invoice customer.');
      continue;
    }
    if (i.milestone) {
      if (!milestoneIds.has(i.milestone) || billedMilestones.has(i.milestone))
        issues.add('Review duplicate or inactive milestone allocations.');
      billedMilestones.add(i.milestone);
    }
    if (i.change) billedChanges.set(i.change, (billedChanges.get(i.change) ?? 0) + i.amount);
    else if (i.kind === 'change_order') issues.add('Link the change order invoice to its signed document.');
    const paid = allocations.get(i.id) ?? i.paid;
    const processing = allocations.has(i.id) ? pending.get(i.id) ?? 0 : i.pending;
    if (paid !== i.paid || processing !== i.pending) issues.add('Check the difference between receipts and the invoice ledger.');
    pendingCents += processing;
    count(i.amount, paid, true);
  }
  for (const m of milestones) {
    if (billedMilestones.has(m.id)) {
      if (allocations.get(m.id) || pending.get(m.id)) issues.add('Check direct receipts on a milestone with an invoice.');
      continue;
    }
    if (m.number && invoiceNumbers.has(m.number)) {
      const invoice = invoiceNumbers.get(m.number)!;
      if (invoice.milestone !== m.id || allocations.get(m.id) || pending.get(m.id))
        issues.add('Verify the milestone matching an existing invoice number.');
      continue;
    }
    const external = !!(m.invoicedAt && m.number);
    if (!!m.invoicedAt !== !!m.number) issues.add('Verify the external invoice number and issue date.');
    const paid = allocations.get(m.id) ?? m.paid ?? (m.paidAt ? m.amount : 0);
    if ((m.paid != null && paid !== m.paid) || (m.paidAt && paid < m.amount)) issues.add('Check direct payment allocations against the milestone.');
    pendingCents += pending.get(m.id) ?? 0;
    count(m.amount, paid, external);
  }

  let signedChangesCents = 0, signedCreditsCents = 0, unsigned = 0, unpriced = 0, courtesy = 0, unbilledChangesCents = 0;
  let uncertain = false;
  const signed = new Set<string>();
  for (const change of changes) {
    if (change.partial || (change.signed && (change.accepted == null || !customerId || change.customer !== customerId || signed.has(change.id)))) {
      uncertain = true;
      issues.add('Check the signature, customer and accepted total of each change.');
      continue;
    }
    if (change.status === 'courtesy') { courtesy++; continue; }
    if (change.declined || change.status === 'declined') continue;
    if (!change.signed) {
      if (change.items) unsigned++;
      unpriced += change.unpriced;
      continue;
    }
    signed.add(change.id);
    const amount = Number(change.accepted);
    if (amount < 0) signedCreditsCents += -amount;
    else signedChangesCents += amount;
    const billed = billedChanges.get(change.id) ?? 0;
    if (billed > Math.max(0, amount)) issues.add('A change was invoiced above its signed amount.');
    unbilledChangesCents += Math.max(0, amount - billed);
  }
  if ([...billedChanges.keys()].some(id => !signed.has(id))) issues.add('Check the signed authorization behind each change invoice.');
  const authorizedCents = !customerId || uncertain || estimate.baseCents == null
    ? null : estimate.baseCents + signedChangesCents - signedCreditsCents;
  const difference = authorizedCents == null ? null : authorizedCents - invoicedCents - directCents;
  const billing: BillingComparison = {
    authorizedCents, signedChangesCents, signedCreditsCents, unsigned, unpriced, courtesy,
    unbilledChangesCents: uncertain ? null : unbilledChangesCents,
    invoicedCents, collectedCents, directCents, receivableCents, pendingCents,
    unbilledCents: difference == null ? null : Math.max(0, difference),
    excessCents: difference == null ? null : Math.max(0, -difference),
    conflicts: Array.from(issues).sort(),
  };
  return { estimate, billing };
}
