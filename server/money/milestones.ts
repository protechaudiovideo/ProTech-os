// Milestone invoicing per job (plan 5.7; MNY-010..MNY-025). The schedule comes from the accepted proposal's payment
// schedule, else the business rules' payment terms (50/40/10 standard or 30/30/30/10 whole-home); the total from the
// accepted proposal, else the D-Tools job price, else typed in. Each milestone has a due point (acceptance, first
// install day = equipment delivery day, mid-project, substantial completion, or a set date), an amount, a
// pre-send check, Ben's approval, the invoice number and link (D-Tools / QuickBooks stay the invoice author), and
// the payment. Nothing here sends an invoice or moves money.
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import {
  invoiceMilestones, invoiceReminders, invoiceSchedules, jobLifecycle, type InvoiceMilestone, type InvoiceSchedule,
} from '@shared/schema';
import {
  daysOverdue, milestoneStatus, preSendChecks, splitByPercent, TRIGGER_LABELS, triggerFromText, type Check, type MilestoneStatus, type MilestoneTrigger,
} from '@shared/money';
import { calculateQuote } from '@shared/proposals/calc';
import type { BusinessRules } from '@shared/business-rules';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { getBusinessRules } from '../rules/store';
import { jobOr404, localDate, type JobRef } from '../lifecycle/store';

type Row = Record<string, unknown>;

export interface ProposalFacts { totalCents: number; schedule: Array<{ label: string; percent: number; due: string }> | null; laborHours: number | null; names: string[] }

/** The accepted proposal(s) linked to the job (Proposals projects are created from an Accepted proposal). */
export async function proposalFacts(db: Db, jobId: string): Promise<ProposalFacts | null> {
  const rows = (await db.execute(sql`select name, contract_cents, payment_schedule, contract_quote from proposals.projects where core_project_id = ${jobId} order by created_at`)).rows as Row[];
  if (!rows.length) return null;
  let schedule: ProposalFacts['schedule'] = null;
  let hours = 0;
  let anyHours = false;
  for (const r of rows) {
    try {
      const s = JSON.parse(String(r.payment_schedule ?? '[]')) as Array<{ label?: string; basisPoints?: number; due?: string }>;
      if (!schedule && s.length) schedule = s.map((m) => ({ label: String(m.label ?? 'Milestone'), percent: Number(m.basisPoints ?? 0) / 100, due: String(m.due ?? '') }));
    } catch { /* keep the business-rules terms */ }
    try {
      const totals = calculateQuote(JSON.parse(String(r.contract_quote ?? '{}')));
      hours += totals.hours;
      anyHours = true;
    } catch { /* no labor lines readable */ }
  }
  return { totalCents: rows.reduce((t, r) => t + Number(r.contract_cents ?? 0), 0), schedule, laborHours: anyHours ? Math.round(hours * 100) / 100 : null, names: rows.map((r) => String(r.name)) };
}

export type Terms = 'standard' | 'wholeHome' | 'proposal' | 'custom';

export interface ScheduleInput {
  terms?: Terms;
  /** For custom terms (or to override the proposal's): label, percent and the due point in words or as a trigger. */
  milestones?: Array<{ label: string; percent: number; trigger?: MilestoneTrigger; due?: string }>;
  totalCents?: number;
  acceptedOn?: string | null;
  userId: string | null;
}

function termsMilestones(rules: BusinessRules, terms: 'standard' | 'wholeHome') {
  const s = rules.paymentTerms[terms];
  return { name: s.name, milestones: s.milestones.map((m) => ({ label: m.label, percent: m.percent, trigger: triggerFromText(m.due, m.label) })) };
}

/**
 * Builds (or rebuilds) a job's milestone schedule. Refused once anything is invoiced or paid; otherwise old rows
 * are hidden (never deleted). Proposals (wave 5.9) call this when a proposal is accepted.
 */
export async function createMilestoneSchedule(db: Db, jobId: string, input: ScheduleInput): Promise<{ schedule: InvoiceSchedule; milestones: InvoiceMilestone[] }> {
  const job = await jobOr404(db, jobId);
  const existing = await db.select().from(invoiceMilestones).where(and(eq(invoiceMilestones.jobId, jobId), isNull(invoiceMilestones.archivedAt)));
  // The acceptance hand-off may run more than once (proposals, automations, payments): building the same schedule
  // from the accepted proposal again by the system returns the one already there.
  if (input.terms === 'proposal' && input.userId === null && !input.milestones?.length && input.totalCents == null && existing.length) {
    const [current] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, jobId));
    if (current?.terms === 'proposal') return { schedule: current, milestones: existing.sort((a, b) => a.seq - b.seq) };
  }
  if (existing.some((m) => m.invoicedAt || m.paidAt || m.paidCents || m.invoiceNumber)) throw conflict('Part of this schedule is already invoiced or paid, so it cannot be rebuilt. Change one milestone at a time instead.', 'schedule_locked');

  const rules = await getBusinessRules(db);
  const proposal = await proposalFacts(db, jobId);
  let terms: Terms = input.terms ?? (input.milestones?.length ? 'custom' : proposal?.schedule ? 'proposal' : 'standard');
  let name: string;
  let ms: Array<{ label: string; percent: number; trigger: MilestoneTrigger }>;
  if (terms === 'custom') {
    if (!input.milestones?.length) throw badRequest('Add at least one milestone.');
    name = 'Custom';
    ms = input.milestones.map((m) => ({ label: m.label, percent: m.percent, trigger: m.trigger ?? triggerFromText(m.due ?? '', m.label) }));
  } else if (terms === 'proposal') {
    if (!proposal?.schedule) { terms = 'standard'; ({ name, milestones: ms } = termsMilestones(rules, 'standard')); }
    else { name = 'From the accepted proposal'; ms = proposal.schedule.map((m) => ({ label: m.label, percent: m.percent, trigger: triggerFromText(m.due, m.label) })); }
  } else {
    ({ name, milestones: ms } = termsMilestones(rules, terms));
  }
  // The invoice UI may infer "final" from a label. Service billing requires a
  // deliberate designation in this schedule, never a historical label match.
  const source = terms === 'custom' ? input.milestones! : terms === 'proposal'
    ? proposal!.schedule! : rules.paymentTerms[terms].milestones;
  const sum = ms.reduce((t, m) => t + m.percent, 0);
  if (Math.abs(sum - 100) > 0.001) throw badRequest(`Milestones add up to ${sum}%; they must add up to 100%.`);

  let totalCents: number;
  let totalSource: string;
  if (input.totalCents != null) { totalCents = input.totalCents; totalSource = 'manual'; }
  else if (proposal && proposal.totalCents > 0) { totalCents = proposal.totalCents; totalSource = 'proposal'; }
  else {
    const [p] = (await db.execute(sql`select price_cents from core.projects where id = ${jobId}`)).rows as Row[];
    if (p?.price_cents == null || Number(p.price_cents) <= 0) throw badRequest('There is no accepted proposal or job price for this job. Type the contract total.', 'total_needed');
    totalCents = Number(p.price_cents);
    totalSource = 'dtools';
  }
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw badRequest('The contract total must be more than $0.');

  const [life] = await db.select().from(jobLifecycle).where(eq(jobLifecycle.jobId, jobId));
  const accepted = life?.stageConfirmations?.accepted?.at;
  const acceptedOn = input.acceptedOn ?? (accepted ? localDate(new Date(accepted)) : localDate());
  const amounts = splitByPercent(totalCents, ms.map((m) => m.percent));

  return db.transaction(async (tx) => {
    // A payment or invoice may have arrived while the new schedule was prepared.
    const locked = await tx.select().from(invoiceMilestones)
      .where(and(eq(invoiceMilestones.jobId, jobId), isNull(invoiceMilestones.archivedAt))).for('update');
    if (locked.length !== existing.length || locked.some(m => m.invoicedAt || m.paidAt || m.paidCents || m.invoiceNumber))
      throw conflict('This schedule changed. Review its payments before rebuilding.', 'schedule_locked');
    if (existing.length) await tx.update(invoiceMilestones).set({ archivedAt: new Date(), updatedAt: new Date() }).where(and(eq(invoiceMilestones.jobId, jobId), isNull(invoiceMilestones.archivedAt)));
    // Schedules the system builds on acceptance invoice by themselves (PAY-040); ones a person types in start off.
    const values = { terms, termsName: name, totalCents, totalSource, acceptedOn, updatedById: input.userId, updatedAt: new Date(), ...(input.userId === null ? { autoInvoice: true } : {}) };
    const [schedule] = await tx.insert(invoiceSchedules).values({ jobId: job.id, ...values, createdById: input.userId })
      .onConflictDoUpdate({ target: invoiceSchedules.jobId, set: values }).returning();
    const milestones = await tx.insert(invoiceMilestones).values(ms.map((m, i) => ({
      isServiceCompletion: m.trigger === 'substantial_completion' && (
        ('trigger' in source[i] && source[i].trigger === 'substantial_completion') ||
        /^substantial[ _]completion$/i.test(source[i].due?.trim() ?? '')
      ),
      jobId, seq: i + 1, label: m.label, percent: m.percent, trigger: m.trigger, scheduledCents: amounts[i]!, amountCents: amounts[i]!, createdById: input.userId,
    }))).returning();
    return { schedule: schedule!, milestones };
  });
}

export async function getSchedule(db: Db, jobId: string) {
  const [schedule] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, jobId));
  const milestones = await db.select().from(invoiceMilestones).where(and(eq(invoiceMilestones.jobId, jobId), isNull(invoiceMilestones.archivedAt))).orderBy(asc(invoiceMilestones.seq));
  return { schedule: schedule ?? null, milestones };
}

export async function lockMilestone(db: Db, id: string): Promise<InvoiceMilestone> {
  const [m] = await db.select().from(invoiceMilestones).where(and(eq(invoiceMilestones.id, id), isNull(invoiceMilestones.archivedAt))).for('update');
  if (!m) throw notFound('No such milestone.');
  return m;
}

export async function loadMilestone(db: Db, id: string): Promise<InvoiceMilestone> {
  const [m] = await db.select().from(invoiceMilestones).where(and(eq(invoiceMilestones.id, id), isNull(invoiceMilestones.archivedAt)));
  if (!m) throw notFound('No such milestone.');
  return m;
}

export interface DueFacts { acceptedOn: string | null; installStart: string | null; completeOn: string | null }

export async function dueFacts(db: Db, jobId: string, schedule: InvoiceSchedule | null): Promise<DueFacts> {
  const [life] = await db.select().from(jobLifecycle).where(eq(jobLifecycle.jobId, jobId));
  const [p] = (await db.execute(sql`select completed_at from core.projects where id = ${jobId}`)).rows as Row[];
  const complete = life?.stageConfirmations?.complete?.at ?? (p?.completed_at ? String(p.completed_at) : null);
  return { acceptedOn: schedule?.acceptedOn ?? null, installStart: life?.installStart ?? null, completeOn: complete ? localDate(new Date(complete)) : null };
}

/** When a milestone is due, and why (plan 5.7: the 40% on the first install day; the 10% at substantial completion). */
export function dueDateFor(m: InvoiceMilestone, f: DueFacts): { date: string | null; source: string } {
  if (m.dueDateManual) return { date: m.dueDateManual, source: 'Set by hand' };
  switch (m.trigger as MilestoneTrigger) {
    case 'acceptance': return { date: f.acceptedOn, source: 'On acceptance' };
    case 'first_install_day': return f.installStart ? { date: f.installStart, source: 'First install day' } : { date: null, source: 'When the install date is set' };
    case 'substantial_completion':
      if (m.triggeredAt) return { date: m.triggeredAt, source: 'Final invoice triggered at closeout' };
      return f.completeOn ? { date: f.completeOn, source: 'Job complete' } : { date: null, source: 'At substantial completion (closeout)' };
    case 'mid_project': return { date: null, source: 'Set the mid-project date' };
    default: return { date: null, source: 'Set a date' };
  }
}

export interface MilestoneView {
  id: string; seq: number; label: string; percent: number; trigger: string; triggerLabel: string;
  dueDate: string | null; dueSource: string; status: MilestoneStatus; daysOverdue: number;
  scheduledCents: number; amountCents: number; amountChanged: boolean;
  approvalStatus: string; approvalNote: string | null; approvedAt: Date | null;
  invoiceNumber: string | null; invoiceUrl: string | null; invoicedAt: Date | null;
  paidAt: Date | null; paidCents: number | null; paidSource: string | null; paymentRef: string | null;
  reminders: Array<{ level: number; status: string; detail: string | null; preparedAt: Date }>;
}

export async function milestoneViews(db: Db, jobId: string, today = localDate()): Promise<{ schedule: InvoiceSchedule | null; milestones: MilestoneView[] }> {
  const { schedule, milestones } = await getSchedule(db, jobId);
  const facts = await dueFacts(db, jobId, schedule);
  const reminders = milestones.length ? await db.select().from(invoiceReminders).where(eq(invoiceReminders.jobId, jobId)) : [];
  return {
    schedule,
    milestones: milestones.map((m) => {
      const due = dueDateFor(m, facts);
      return {
        id: m.id, seq: m.seq, label: m.label, percent: Number(m.percent), trigger: m.trigger, triggerLabel: TRIGGER_LABELS[m.trigger as MilestoneTrigger] ?? m.trigger,
        dueDate: due.date, dueSource: due.source, status: milestoneStatus({ ...m, dueDate: due.date }, today), daysOverdue: m.paidAt ? 0 : daysOverdue(due.date, today),
        scheduledCents: m.scheduledCents, amountCents: m.amountCents, amountChanged: m.amountCents !== m.scheduledCents,
        approvalStatus: m.approvalStatus, approvalNote: m.approvalNote, approvedAt: m.approvedAt,
        invoiceNumber: m.invoiceNumber, invoiceUrl: m.invoiceUrl, invoicedAt: m.invoicedAt,
        paidAt: m.paidAt, paidCents: m.paidCents, paidSource: m.paidSource, paymentRef: m.paymentRef,
        reminders: reminders.filter((r) => r.milestoneId === m.id).sort((a, b) => a.level - b.level).map((r) => ({ level: r.level, status: r.status, detail: r.detail, preparedAt: r.preparedAt })),
      };
    }),
  };
}

/** The pre-send check (MNY-020): customer, greeting with a real name, amount = schedule, not already invoiced. */
export async function checkMilestone(db: Db, m: InvoiceMilestone, job?: JobRef, invoiceNumber?: string | null): Promise<Check[]> {
  const j = job ?? (await jobOr404(db, m.jobId));
  let taken = false;
  if (invoiceNumber) {
    const [dup] = await db.select({ id: invoiceMilestones.id }).from(invoiceMilestones)
      .where(and(eq(invoiceMilestones.invoiceNumber, invoiceNumber), isNull(invoiceMilestones.archivedAt), ne(invoiceMilestones.id, m.id)));
    taken = !!dup;
  }
  const checks = preSendChecks({
    customerName: j.customerName, customerEmail: j.email, greetingName: j.firstName, amountCents: m.amountCents,
    scheduledCents: m.scheduledCents, alreadyInvoiced: !!m.invoicedAt, invoiceNumberTaken: taken,
  });
  if (m.paidCents && !m.paidAt) {
    const amount = checks.find(c => c.key === 'amount')!;
    amount.ok = false;
    amount.detail = 'A payment was already recorded directly. Reconcile the remaining amount before invoicing.';
  }
  return checks;
}

export async function updateMilestone(db: Db, id: string, patch: Partial<typeof invoiceMilestones.$inferInsert>) {
  const [row] = await db.update(invoiceMilestones).set({ ...patch, updatedAt: new Date() }).where(eq(invoiceMilestones.id, id)).returning();
  return row!;
}

/** The final milestone: the last one at substantial completion, else the last in the schedule. */
export function finalMilestone(ms: InvoiceMilestone[]): InvoiceMilestone | null {
  const sorted = [...ms].sort((a, b) => a.seq - b.seq);
  return [...sorted].reverse().find((m) => m.trigger === 'substantial_completion') ?? sorted[sorted.length - 1] ?? null;
}
