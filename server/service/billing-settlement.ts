import { sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Db } from '../db';
import { localDate } from '../lifecycle/store';
import type { Contract } from './billing-rules';

type Settlement = { day?: string; issue?: string; waiting?: boolean };
const invalid = 'Review designated completion invoice and settlement';
const waiting = { issue: 'Waiting for cleared substantial completion', waiting: true };

/** Read and lock the allocation, not a closeout flag or the invoice's display name. */
export async function settlement(db: Db, c: Contract, live: boolean, stripe?: Stripe): Promise<Settlement> {
  if (!c.job_id || c.family !== 'support') return {};
  const ms = (await db.execute(sql`
    select m.id::text, m.archived_at, m.is_service_completion, m.scheduled_cents, m.amount_cents, m.percent, m.paid_at,
      (select count(*) from core.invoice_milestones where job_id=m.job_id and archived_at is null) as parts,
      exists(select 1 from core.service_choices sc where sc.publication_id=${c.proposal_ref}
        and sc.result='linked' and sc.customer_id=${c.customer_id} and sc.job_id=m.job_id and sc.chosen_at<=m.created_at) as same_proposal
    from core.invoice_milestones m join core.projects p on p.id=m.job_id and p.customer_id=${c.customer_id}
    where m.job_id=${c.job_id} and m.trigger='substantial_completion' for update of m`)).rows;
  const m = ms[0];
  if (ms.length !== 1 || !m.same_proposal || !m.is_service_completion || m.archived_at || (c.milestone_id && m.id !== c.milestone_id) ||
      Number(m.parts) < 2 || Number(m.percent) >= 100 || Number(m.amount_cents) <= 0 || m.amount_cents !== m.scheduled_cents) return { issue: invalid };
  if (!c.milestone_id) await db.execute(sql`update core.service_contracts set milestone_id=${m.id} where id=${c.id} and milestone_id is null`);
  const invoices = (await db.execute(sql`select id,job_id,customer_id,change_order_id,kind,source_key,status,amount_cents,
    paid_cents,pending_cents,voided_at,paid_at,issued_at,jsonb_array_length(lines) line_count
    from core.invoices where milestone_id=${m.id} for update`)).rows;
  if (!invoices.length) return waiting;
  const i = invoices[0];
  if (invoices.length !== 1 || i.kind !== 'final' || i.job_id !== c.job_id || i.customer_id !== c.customer_id ||
      i.source_key !== 'milestone:' + m.id || i.change_order_id || i.voided_at || i.line_count !== 1 ||
      i.amount_cents !== m.amount_cents) return { issue: invalid };
  const rows = (await db.execute(sql`select p.id, p.status,p.provider,p.provider_ref,p.applied_cents,p.amount_cents,
    p.voided_at,p.refunded_cents,p.settled_at,p.customer_id,p.job_id,p.livemode,p.milestone_id,
    exists(select 1 from core.payment_refunds r where r.payment_id=p.id and r.status<>'failed') reversing
    from core.payments p where p.invoice_id=${i.id} for update of p`)).rows;
  if (rows.some(p => p.reversing || Number(p.refunded_cents) || ['refunded','partially_refunded','disputed'].includes(String(p.status)))) return { issue: 'Completion payment reversed or disputed' };
  if (i.status !== 'paid' || !i.paid_at || !m.paid_at || i.paid_cents !== i.amount_cents || Number(i.pending_cents) ||
      rows.some(p => p.status === 'pending')) return waiting;
  const paid = rows.filter(p => p.status === 'succeeded' && !p.voided_at);
  if (paid.reduce((n,p) => n + Number(p.applied_cents), 0) !== Number(i.amount_cents)) return { issue: invalid };
  const dates: string[] = [];
  for (const p of paid) {
    if ((p.milestone_id && p.milestone_id!==m.id) || p.customer_id !== c.customer_id || p.job_id !== c.job_id || !p.settled_at || Number(p.applied_cents) <= 0) return { issue: invalid };
    const when = localDate(new Date(p.settled_at as Date));
    if (p.provider === 'stripe') {
      if (p.livemode !== live || !p.provider_ref) return { issue: invalid };
      if (stripe) {
        const pi = await stripe.paymentIntents.retrieve(String(p.provider_ref), { expand: ['latest_charge'] });
        const charge = pi.latest_charge;
        if (pi.status !== 'succeeded' || pi.livemode !== live || pi.metadata.protech_invoice_id !== i.id ||
          pi.amount_received !== Number(p.amount_cents) || pi.currency !== 'usd' || !charge || typeof charge === 'string' ||
          charge.status !== 'succeeded' || charge.disputed || charge.amount_refunded) return { issue: invalid };
      }
      dates.push(when);
    } else {
      const proof = c.manual_clearance;
      if (p.provider !== 'manual' || !proof?.actor || !proof.evidence?.trim() || i.id !== proof.invoiceId ||
        !proof.clearedOn || proof.clearedOn < when || proof.clearedOn > localDate()) return { issue: 'Confirm manual funds cleared with dated evidence' };
      dates.push(proof.clearedOn);
    }
  }
  return { day: dates.sort().at(-1) };
}
