// Progress invoicing (PAY-040..PAY-044): when a milestone's due point is reached, its ProTech OS invoice is issued by
// itself, then emailed with its pay link ("Send invoices automatically" on) or put in Ben's inbox for one-tap
// approve-and-send (off, the default). Due points (MNY-011): the deposit on acceptance (so it is payable right at
// signing), the equipment invoice on the first install day, progress on its date, the final invoice when the
// closeout triggers it or the job is complete.
//
// Runs: on acceptance (onProposalAccepted), when the closeout triggers the final invoice, and every morning
// (money-daily). Only schedules marked "Issue invoices automatically" take part: schedules made from an accepted
// ProTech OS proposal are; schedules typed in on older D-Tools jobs are not until someone switches it on, so
// invoices D-Tools already sent are never issued twice.
import { and, eq, isNull } from 'drizzle-orm';
import { invoiceMilestones, invoiceSchedules } from '@shared/schema';
import type { Db } from '../db';
import { getDb } from '../db';
import { localDate } from '../lifecycle/store';
import { onProposalAccepted } from '../proposals/os/accepted';
import { invoicesForMilestones, issue, kindForMilestone, milestoneDueDate } from './invoices';
import { createMilestoneSchedule, getSchedule } from './milestones';

export interface AutomationResult { issued: Array<{ jobId: string; milestoneId: string; invoiceId: string; number: string }>; skipped: number }

/** Issues the invoices whose milestones are due (today or earlier) on schedules that invoice by themselves. */
export async function runInvoiceAutomation(db: Db, opts: { jobId?: string; today?: string } = {}): Promise<AutomationResult> {
  const today = opts.today ?? localDate();
  const schedules = await db.select().from(invoiceSchedules)
    .where(opts.jobId ? and(eq(invoiceSchedules.jobId, opts.jobId), eq(invoiceSchedules.autoInvoice, true)) : eq(invoiceSchedules.autoInvoice, true));
  const out: AutomationResult = { issued: [], skipped: 0 };
  for (const s of schedules) {
    const ms = await db.select().from(invoiceMilestones).where(and(eq(invoiceMilestones.jobId, s.jobId), isNull(invoiceMilestones.archivedAt)));
    const live = new Set((await invoicesForMilestones(db, ms.map((m) => m.id))).map((i) => i.milestoneId));
    for (const m of ms.sort((a, b) => a.seq - b.seq)) {
      if (live.has(m.id) || m.paidAt || m.invoicedAt || m.invoiceNumber || m.amountCents <= 0) continue;
      const due = await milestoneDueDate(db, m);
      if (!due || due > today) continue;
      try {
        const { invoice, created } = await issue(db, {
          sourceKey: `milestone:${m.id}`, kind: kindForMilestone(m), jobId: m.jobId, customerId: null, milestoneId: m.id,
          label: m.label, amountCents: m.amountCents, dueDate: due < today ? today : due,
          lines: [{ label: `${m.label} (${Number(m.percent)}% of ${usd(s.totalCents)})`, amountCents: m.amountCents }],
        });
        if (created) out.issued.push({ jobId: m.jobId, milestoneId: m.id, invoiceId: invoice.id, number: invoice.number });
      } catch (err) {
        out.skipped++;
        console.error('invoice automation skipped a milestone', m.id, err instanceof Error ? err.message : err);
      }
    }
  }
  return out;
}

const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The deposit is payable right at signing: on acceptance, make sure the schedule exists and issue what is due. */
export async function onAccepted(db: Db, jobId: string, acceptedOn: string) {
  const { schedule } = await getSchedule(db, jobId);
  if (!schedule) await createMilestoneSchedule(db, jobId, { terms: 'proposal', acceptedOn, userId: null });
  else if (!schedule.autoInvoice && schedule.terms === 'proposal') await db.update(invoiceSchedules).set({ autoInvoice: true }).where(eq(invoiceSchedules.jobId, jobId));
  return runInvoiceAutomation(db, { jobId });
}

onProposalAccepted(async (e) => {
  await onAccepted(getDb(), e.coreProjectId, localDate(new Date(e.acceptedAt)));
});
