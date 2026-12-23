// Build the signed schedule once. Forecasts, approvals, invoice issuance and client payment are independent.
import { billingIdentity, customerConflict, customerReview } from './identity';
import { contractCapacity } from './contract-cap';
import { jobInvoiceHistory } from './job-archive';
import { scheduleInstructions } from './payment-settings';
import { lockBillingJob, reviewEvidence } from './evidence';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import {
  invoiceMilestones, invoiceReminders, invoiceSchedules, invoices, jobLifecycle, type InvoiceMilestone, type InvoiceSchedule,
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

interface SignedTerm { label: string; percent: number; due: string; amountCents: number }
export interface ProposalFacts {
  customerId: string | null; identityConflict?: boolean;
  totalCents: number; schedule: SignedTerm[] | null; acceptedOn: string | null; signedAt: Date | null; laborHours: number | null; names: string[];
}

/** Preserve the agreed penny allocation. Later accepted changes have separate invoices. Never apply the
 * first proposal's percentages to the combined value of several signed projects or to a change order. */
function signedTerms(row: Row): SignedTerm[] | null {
  try {
    const items = JSON.parse(String(row.payment_schedule ?? '[]'));
    if (!Array.isArray(items) || !items.length || items.some(m => !m?.label || !Number.isInteger(m.basisPoints) || m.basisPoints <= 0)) return null;
    if (items.reduce((sum, m) => sum + m.basisPoints, 0) !== 10000) return null;
    const total = Number(row.base_contract_cents);
    const estimated = items.every(m => m.amountCents == null)
      ? splitByPercent(total, items.map(m => m.basisPoints / 100)) : null;
    const terms = items.map((m, i) => ({
      label: String(m.label), percent: m.basisPoints / 100, due: String(m.due ?? ''), amountCents: estimated?.[i] ?? m.amountCents as number,
    }));
    return terms.every(m => Number.isSafeInteger(m.amountCents) && m.amountCents >= 0)
      && terms.reduce((sum, m) => sum + m.amountCents, 0) === total ? terms : null;
  } catch { return null; }
}

/** The accepted proposal(s) linked to the job (Proposals projects are created from an Accepted proposal). */
export async function proposalFacts(db: Db, jobId: string, includeLabor = true): Promise<ProposalFacts | null> {
  const owner = await billingIdentity(db, jobId);
  if (!owner.valid) return {
    customerId: null, identityConflict: true, schedule: null, acceptedOn: null, signedAt: null,
    totalCents: 0, laborHours: null, names: [],
  };
  const rows = (await db.execute(sql`select name, base_contract_cents, payment_schedule, ${includeLabor ? sql`contract_quote` : sql`null as contract_quote`}, accepted from proposals.projects where core_project_id = ${jobId} order by created_at`)).rows as Row[];
  if (!rows.length) return null;
  const schedule = rows.length === 1 ? signedTerms(rows[0]!) : null;
  let signedAt: Date | null = null;
  try {
    const at = JSON.parse(String(rows[0]?.accepted ?? '{}')).acceptedAt;
    if (at && Number.isFinite(Date.parse(at))) signedAt = new Date(at);
  } catch { /* use the acceptance handoff or confirmed lifecycle event */ }
  let hours = 0;
  let anyHours = false;
  for (const r of includeLabor ? rows : []) {
    try {
      const totals = calculateQuote(JSON.parse(String(r.contract_quote ?? '{}')));
      hours += totals.hours;
      anyHours = true;
    } catch { /* no labor lines readable */ }
  }
  return { customerId: owner.customerId, totalCents: rows.reduce((t, r) => t + Number(r.base_contract_cents ?? 0), 0), schedule, acceptedOn: signedAt ? localDate(signedAt) : null, signedAt, laborHours: anyHours ? Math.round(hours * 100) / 100 : null, names: rows.map((r) => String(r.name)) };
}

export type Terms = 'standard' | 'newConstruction' | 'wholeHome' | 'proposal' | 'custom';

export interface ScheduleInput {
  terms?: Terms;
  /** For custom terms on a job without a signed ProTech OS proposal: label, percent and the due point in words or as a trigger. */
  milestones?: Array<{ label: string; percent: number; trigger?: MilestoneTrigger; due?: string }>;
  totalCents?: number;
  acceptedOn?: string | null;
  userId: string | null;
}

function termsMilestones(rules: BusinessRules, terms: 'standard' | 'newConstruction' | 'wholeHome') {
  const s = rules.paymentTerms[terms];
  return { name: s.name, milestones: s.milestones.map((m) => ({ label: m.label, percent: m.percent, trigger: triggerFromText(m.due, m.label) })) };
}

/**
 * Builds (or rebuilds) a job's milestone schedule. Refused once anything is invoiced or paid; otherwise old rows
 * are hidden (never deleted). Proposals (wave 5.9) call this when a proposal is accepted.
 */
export async function createMilestoneSchedule(db: Db, jobId: string, input: ScheduleInput): Promise<{ schedule: InvoiceSchedule; milestones: InvoiceMilestone[] }> {
  return db.transaction(async tx => {
    await lockBillingJob(tx, jobId);
    return buildSchedule(tx, jobId, input);
  });
}

async function buildSchedule(db: Db, jobId: string, input: ScheduleInput) {
  const job = await jobOr404(db, jobId);
  const proposal = await proposalFacts(db, jobId, false);
  if (proposal?.identityConflict) throw customerConflict();
  const existing = await db.select().from(invoiceMilestones).where(and(eq(invoiceMilestones.jobId, jobId), isNull(invoiceMilestones.archivedAt))).for('update');
  // The acceptance hand-off may run more than once (proposals, automations, payments): building the same schedule
  // from the accepted proposal again by the system returns the one already there.
  if (input.terms === 'proposal' && input.userId === null && !input.milestones?.length && input.totalCents == null && existing.length) {
    const [current] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, jobId));
    if (current?.terms === 'proposal') return { schedule: current, milestones: existing.sort((a, b) => a.seq - b.seq) };
  }
  if (existing.some((m) => m.invoicedAt || m.paidAt || m.paidCents || m.invoiceNumber)) throw conflict('Part of this schedule is already invoiced or paid, so it cannot be rebuilt. Change one milestone at a time instead.', 'schedule_locked');

  const rules = await getBusinessRules(db);
  if (proposal && !proposal.schedule)
    throw conflict('Review the signed payment schedule. The accepted terms are missing, inconsistent or linked to more than one contract.', 'signed_schedule_review');
  if (proposal && ((input.terms && input.terms !== 'proposal') || input.milestones?.length || input.totalCents != null))
    throw conflict('This job uses the signed proposal. Record any changes separately.', 'signed_schedule_locked');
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
  if (!Number.isFinite(sum) || ms.some(m => m.percent <= 0) || Math.abs(sum - 100) > 0.001) throw badRequest(`Milestones add up to ${sum}%; they must add up to 100%.`);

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
  const acceptedOn = proposal?.acceptedOn ?? input.acceptedOn ?? (accepted ? localDate(new Date(accepted)) : localDate());
  const amounts = proposal?.schedule?.map(m => m.amountCents) ?? splitByPercent(totalCents, ms.map((m) => m.percent));

  if (existing.length) await db.update(invoiceMilestones).set({ archivedAt: new Date(), updatedAt: new Date() }).where(and(eq(invoiceMilestones.jobId, jobId), isNull(invoiceMilestones.archivedAt)));
  // Existing D-Tools jobs remain on manual billing, including acceptance replays.
  const autoInvoice = input.userId === null && !(await jobInvoiceHistory(db, jobId));
  const values = { terms, termsName: name, totalCents, totalSource, acceptedOn, updatedById: input.userId, updatedAt: new Date(), autoInvoice };
  const paymentTerms = await scheduleInstructions(db, proposal?.signedAt ?? null);
  const [schedule] = await db.insert(invoiceSchedules).values({ jobId: job.id, ...values, paymentTerms, createdById: input.userId })
    .onConflictDoUpdate({ target: invoiceSchedules.jobId, set: values }).returning();
  const milestones = await db.insert(invoiceMilestones).values(ms.map((m, i) => ({
    isServiceCompletion: m.trigger === 'substantial_completion' && (
      ('trigger' in source[i] && source[i].trigger === 'substantial_completion') ||
      /^substantial[ _]completion$/i.test(source[i].due?.trim() ?? '')
    ),
    jobId, seq: i + 1, label: m.label, percent: m.percent, trigger: m.trigger, scheduledCents: amounts[i]!, amountCents: amounts[i]!, createdById: input.userId,
  }))).returning();
  return { schedule: schedule!, milestones };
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

export interface DueFacts {
  acceptedOn: string | null;
  evidence: Awaited<ReturnType<typeof reviewEvidence>>;
  signed: ProposalFacts | null;
  schedule: InvoiceSchedule | null;
  capacity: Awaited<ReturnType<typeof contractCapacity>>;
  prewireRequired: boolean;
  installExpected: boolean;
  handoverExpected: boolean;
}

export async function dueFacts(db: Db, jobId: string, schedule: InvoiceSchedule | null): Promise<DueFacts> {
  const evidence = await reviewEvidence(db, jobId);
  const signed = await proposalFacts(db, jobId, false);
  const prewireRequired = signed?.schedule?.some(m => triggerFromText(m.due, m.label) === 'prewire_complete') ??
    !!(await db.select({ id: invoiceMilestones.id }).from(invoiceMilestones).where(and(eq(invoiceMilestones.jobId, jobId),
      eq(invoiceMilestones.trigger, 'prewire_complete'), isNull(invoiceMilestones.archivedAt))).limit(1))[0];
  const [life] = await db.select({ installStart: jobLifecycle.installStart, confirmations: jobLifecycle.stageConfirmations })
    .from(jobLifecycle).where(eq(jobLifecycle.jobId, jobId));
  const capacity = schedule ? await contractCapacity(db, jobId, schedule.totalCents) : null;
  return { capacity, installExpected: !!life?.installStart && life.installStart <= localDate(),
    handoverExpected: !!life?.confirmations?.complete, acceptedOn: signed?.acceptedOn ?? schedule?.acceptedOn ?? null, evidence, signed, schedule, prewireRequired };
}

interface Due { date: string | null; source: string; trigger: MilestoneTrigger; review: boolean }

/** Use the original signed clause on historical rows too. Never rewrite the signed record or its amount. */
export function dueDateFor(m: InvoiceMilestone, f: DueFacts): Due {
  const { row: r, prewireConflict, installConflict, handoverConflict } = f.evidence;
  const term = f.signed?.schedule?.[m.seq - 1];
  const stored = m.trigger as MilestoneTrigger;
  const trigger = term ? triggerFromText(term.due, term.label)
    : stored === 'substantial_completion' && triggerFromText('', m.label) === 'prewire_complete' ? 'prewire_complete' : stored;
  const hold = (source: string, review = false): Due => ({ date: null, source, trigger, review });
  const earned = (on: string, source: string): Due => {
    if (trigger !== 'acceptance' && f.acceptedOn && on < f.acceptedOn)
      return hold('The work predates acceptance. Review the signed dates with the office.', true);
    const date = m.dueDateManual && (!term || trigger === 'date' || trigger === 'mid_project') ? m.dueDateManual : null;
    if (date && date < on && trigger !== 'acceptance') return hold('The entered date predates the work. Review the signed date.', true);
    return { date: date ?? on, source: date ? 'Date confirmed by the office' : source, trigger, review: false };
  };
  if (f.signed?.identityConflict || (f.schedule?.terms === 'proposal' && !f.signed))
    return hold(customerReview, true);
  if (!f.schedule || (f.signed && (!term || f.schedule.totalCents !== f.signed.totalCents
    || term.amountCents !== m.scheduledCents || term.percent !== Number(m.percent) || term.label !== m.label)))
    return hold('Review the accepted schedule and amount with the office.', true);
  if (m.scheduledCents !== m.amountCents) return hold('Review the amount against the agreed schedule.', true);
  const kind = trigger === 'acceptance' ? 'deposit' : ['substantial_completion', 'punch_complete'].includes(trigger) ? 'final' : 'progress';
  const additional = m.invoiceNumber || m.invoicedAt || m.paidAt ? 0 : m.amountCents;
  if (f.capacity && (f.capacity.uncertain || additional > f.capacity.unbilled))
    return hold('Reconcile signed changes, credits and earlier invoices before billing this amount.', true);
  if (additional && f.capacity?.unlinked.includes(kind))
    return hold('An existing invoice may cover this installment. Reconcile the earlier invoice first.', true);
  if (trigger === 'acceptance') return f.acceptedOn ? earned(f.acceptedOn, 'On acceptance') : hold('Confirm the date of acceptance.', true);
  if (trigger === 'date' || trigger === 'mid_project')
    return m.dueDateManual ? earned(m.dueDateManual, 'Date confirmed by the office')
      : hold(term?.due ? 'Check the signed terms and set the date. ' + term.due : 'Check the signed terms and set the date.', true);
  if (trigger === 'prewire_complete') {
    if (prewireConflict) return hold(prewireConflict, true);
    if (r?.prewireReturnOn) return hold('Return work remains. Confirm all prewire when the crew finishes.', true);
    return r?.prewireCompleteOn ? earned(r.prewireCompleteOn, 'All prewire finished') : hold('Confirm all prewire work in Closeout.', f.installExpected || !!r?.firstInstallOn);
  }
  if (installConflict) return hold(installConflict, true);
  if (!r?.firstInstallOn) return hold(r?.installCanceledOn
    ? 'Installation was canceled. Confirm when equipment is installed.' : 'Record the first actual equipment installation in Closeout.', !!r?.installCanceledOn || f.installExpected || f.handoverExpected);
  if (f.prewireRequired && (prewireConflict || !r.prewireCompleteOn || r.prewireCompleteOn > r.firstInstallOn))
    return hold('Review the prewire return and equipment dates. Confirm all prewire first.', true);
  if (trigger === 'first_install_day') return earned(r.firstInstallOn, 'First equipment installation');
  if (trigger !== 'substantial_completion' && trigger !== 'punch_complete') return hold('Review this milestone with the office.', true);
  if (handoverConflict) return hold(handoverConflict, true);
  if (prewireConflict || r.prewireReturnOn) return hold('Resolve the remaining prewire work before handover.', true);
  if (!r.handoverOn) return hold('Record training and confirm the client can use the system in Closeout.', f.handoverExpected);
  if (trigger === 'punch_complete') {
    if (!r.punchCompleteOn) return hold('Confirm final punch work in Closeout.');
    return earned(r.punchCompleteOn > r.handoverOn ? r.punchCompleteOn : r.handoverOn, 'Handover and punch work finished');
  }
  return earned(r.handoverOn, 'Client trained and using the system');
}

export async function milestoneEvidence(db: Db, m: InvoiceMilestone): Promise<Due> {
  const [schedule] = await db.select().from(invoiceSchedules).where(eq(invoiceSchedules.jobId, m.jobId));
  return dueDateFor(m, await dueFacts(db, m.jobId, schedule ?? null));
}

/** Enforce this under the same lock used for issuance, even if a worker or UI preview checked earlier. */
export async function requireEarned(db: Db, m: InvoiceMilestone) {
  const due = await milestoneEvidence(db, m);
  if (!due.date || due.date > localDate())
    throw conflict(due.date ? 'This installment is not yet due.' : due.source, 'milestone_unearned');
  return { ...due, date: due.date };
}

export interface MilestoneView {
  id: string; seq: number; label: string; percent: number; trigger: string; triggerLabel: string;
  dueDate: string | null; dueSource: string; requiresReview: boolean; status: MilestoneStatus; daysOverdue: number;
  scheduledCents: number; amountCents: number; amountChanged: boolean;
  approvalStatus: string; approvalNote: string | null; approvedAt: Date | null;
  invoiceNumber: string | null; invoiceUrl: string | null; invoicedAt: Date | null;
  paidAt: Date | null; paidCents: number | null; paidSource: string | null; paymentRef: string | null;
  followUpHold: InvoiceMilestone['followUpHold'];
  reminders: Array<{ level: number; status: string; textStatus: string | null; detail: string | null; preparedAt: Date }>;
}

export async function milestoneViews(db: Db, jobId: string, today = localDate()): Promise<{ schedule: InvoiceSchedule | null; milestones: MilestoneView[] }> {
  const { schedule, milestones } = await getSchedule(db, jobId);
  const facts = await dueFacts(db, jobId, schedule);
  const native = milestones.length ? await db.select({ milestone: invoices.milestoneId, hold: invoices.followUpHold })
    .from(invoices).where(and(eq(invoices.jobId, jobId), ne(invoices.status, 'void'))) : [];
  const reminders = milestones.length ? await db.select().from(invoiceReminders).where(eq(invoiceReminders.jobId, jobId)) : [];
  return {
    schedule,
    milestones: milestones.map((m) => {
      const due = dueDateFor(m, facts);
      return {
        id: m.id, seq: m.seq, label: m.label, percent: Number(m.percent), trigger: due.trigger, triggerLabel: TRIGGER_LABELS[due.trigger] ?? due.trigger,
        dueDate: due.date, dueSource: due.source, requiresReview: due.review, status: milestoneStatus({ ...m, dueDate: due.date }, today), daysOverdue: !m.invoicedAt || m.paidAt ? 0 : daysOverdue(due.date, today),
        scheduledCents: m.scheduledCents, amountCents: m.amountCents, amountChanged: m.amountCents !== m.scheduledCents,
        approvalStatus: m.approvalStatus, approvalNote: m.approvalNote, approvedAt: m.approvedAt,
        invoiceNumber: m.invoiceNumber, invoiceUrl: facts.signed?.identityConflict ? null : m.invoiceUrl, invoicedAt: m.invoicedAt,
        paidAt: m.paidAt, paidCents: m.paidCents, paidSource: m.paidSource, paymentRef: m.paymentRef,
        followUpHold: native.find(i => i.milestone === m.id)?.hold ?? m.followUpHold,
        reminders: reminders.filter((r) => r.milestoneId === m.id).sort((a, b) => b.preparedAt.valueOf() - a.preparedAt.valueOf()).map((r) => ({ level: r.level, status: r.status, textStatus: r.smsStatus, detail: r.detail, preparedAt: r.preparedAt })),
      };
    }),
  };
}

/** The pre-send check (MNY-020): customer, greeting with a real name, amount = schedule, not already invoiced. */
export async function checkMilestone(db: Db, m: InvoiceMilestone, job?: JobRef, invoiceNumber?: string | null, preview?: MilestoneView): Promise<Check[]> {
  const j = job ?? (await jobOr404(db, m.jobId));
  let taken = false;
  if (invoiceNumber) {
    const [dup] = await db.select({ id: invoiceMilestones.id }).from(invoiceMilestones)
      .where(and(eq(invoiceMilestones.invoiceNumber, invoiceNumber), isNull(invoiceMilestones.archivedAt), ne(invoiceMilestones.id, m.id)));
    taken = !!dup || !!(await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.number, invoiceNumber)).limit(1))[0];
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
  const due = preview ? { date: preview.dueDate, source: preview.dueSource } : await milestoneEvidence(db, m);
  checks.push({ key: 'evidence', label: 'Agreed milestone', ok: !!due.date && due.date <= localDate(),
    detail: due.date && due.date > localDate() ? 'This installment is not yet due.' : due.source });
  return checks;
}

export async function updateMilestone(db: Db, id: string, patch: Partial<typeof invoiceMilestones.$inferInsert>) {
  const [row] = await db.update(invoiceMilestones).set({ ...patch, updatedAt: new Date() }).where(eq(invoiceMilestones.id, id)).returning();
  return row!;
}

/** A generic last row or a prewire label cannot authorize handover billing. */
export function finalMilestone(ms: InvoiceMilestone[]): InvoiceMilestone | null {
  const sorted = [...ms].sort((a, b) => a.seq - b.seq);
  return [...sorted].reverse().find((m) => m.trigger === 'substantial_completion' && triggerFromText('', m.label) !== 'prewire_complete') ?? null;
}
