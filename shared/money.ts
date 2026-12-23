// Money (plan 5.7; docs/features/money-service.md, MNY-xxx): milestone invoicing per job, the pre-send check,
// overdue reminders, labor variance and the job closeout. Shared by the server (which enforces it) and the pages
// (which only show it).
//
// Who sees money here (MNY-002): invoice amounts, payments, balances and QuickBooks data are "business finances"
// (D-39: Mike sees sundry prices but not the business's finances). They are shown only to admins and people with
// Account Balances access (`seesFinances`). This is stricter than the job lifecycle's `seesMoney` (admins,
// Proposals or Account Balances), which covers scope prices such as change-order lines; project managers have
// Proposals access, so they keep change-order prices but never see invoices or payments. Technicians see neither.
import { z } from 'zod';
import { atLeast, type AccessLevel } from './modules';
import type { Who } from './lifecycle';

const lvl = (p: Who, m: string) => (p.access[m] ?? 'none') as AccessLevel;

/** Invoices, payments, QuickBooks, service billing amounts: admins and Account Balances users only (MNY-002). */
export const seesFinances = (p: Who) => p.isAdmin || atLeast(lvl(p, 'balances'), 'view');

// ---------- Milestones (MNY-010) ----------

/** What starts a milestone's clock. */
export const MILESTONE_TRIGGERS = ['acceptance', 'prewire_complete', 'first_install_day', 'mid_project', 'substantial_completion', 'punch_complete', 'date'] as const;
export type MilestoneTrigger = (typeof MILESTONE_TRIGGERS)[number];
export const TRIGGER_LABELS: Record<MilestoneTrigger, string> = {
  acceptance: 'On acceptance',
  prewire_complete: 'All prewire complete',
  first_install_day: 'First day of equipment installation',
  mid_project: 'Mid-project milestone',
  substantial_completion: 'Substantial completion at client handover',
  punch_complete: 'Final punch work complete',
  date: 'On a set date',
};

/**
 * Read known terms from signed copies and configurable templates. The due clause takes precedence over
 * a short label (e.g. "Progress"). Unknown or conditional wording needs a person to check the signed date.
 * This classifies the contract only. The words themselves never attest that the work happened.
 */
export function triggerFromText(due: string, label = ''): MilestoneTrigger {
  const t = (due.trim() || label).toLowerCase().replace(/[-_]/g, ' ').replace(/\s+/g, ' ')
    .replace(/^(?:due )?(?:(?:at|on|upon|when|after) (?:the )?)?/, '').replace(/[. ]+$/, '');
  if (/^(?:proposal |contract )?(?:acceptance|signing|signature|signed|deposit)$/.test(t)) return 'acceptance';
  const work = t.replace(/pre wir(e|ing)/g, 'prewir$1');
  if (/^(?:all )?(?:prewir(?:e|ing)|rough in)(?: work)?(?: (?:is |has been )?(?:complete[d]?|finished|done|completion))?$/.test(work)
    || /^completion of (?:all )?prewir(?:e|ing)(?: work)?$/.test(work)) return 'prewire_complete';
  if (/^(?:first (?:actual )?(?:equipment )?install(?:ation)? day(?: \(equipment delivery day\)| \(equipment installed on site\))?|first day of (?:actual )?equipment installation|equipment installation (?:starts|begins))$/.test(t))
    return 'first_install_day';
  if (/^(?:substantial completion|client handover|handover|completion|final payment|final)$/.test(t)) return 'substantial_completion';
  if (/^(?:final )?punch(?: list)?(?: work)? (?:completion|completed?|finished)$/.test(t)) return 'punch_complete';
  if (/^(?:mid project(?: milestone)?|progress)$/.test(t)) return 'mid_project';
  return 'date';
}

export const MILESTONE_STATUSES = ['not_invoiced', 'issued', 'invoiced', 'paid', 'overdue'] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];
export const MILESTONE_STATUS_LABELS: Record<MilestoneStatus, string> = {
  not_invoiced: 'Not invoiced', issued: 'Issued', invoiced: 'Sent', paid: 'Paid', overdue: 'Overdue',
};

/** An unsent request is still with the office, never a late payment by the client. */
export function milestoneStatus(m: { invoiceNumber?: string | null; invoicedAt: Date | string | null; paidAt: Date | string | null; dueDate: string | null }, today: string): MilestoneStatus {
  if (m.paidAt) return 'paid';
  if (!m.invoicedAt) return m.invoiceNumber ? 'issued' : 'not_invoiced';
  return m.dueDate && m.dueDate < today ? 'overdue' : 'invoiced';
}

/** Days past due (0 when not due yet or paid). */
export function daysOverdue(dueDate: string | null, today: string): number {
  if (!dueDate || dueDate >= today) return 0;
  return Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${dueDate}T12:00:00Z`)) / 86_400_000);
}

/** Splits a total by percents; the last milestone takes the remainder so the parts always add up (cents). */
export function splitByPercent(totalCents: number, percents: number[]): number[] {
  let left = totalCents;
  return percents.map((p, i) => {
    if (i === percents.length - 1) return left;
    const part = Math.min(left, Math.round((totalCents * p) / 100));
    left -= part;
    return part;
  });
}

/** What the schedule says a milestone should be (cents). */
export const scheduledAmount = (totalCents: number, percents: number[], index: number) => splitByPercent(totalCents, percents)[index] ?? 0;

// ---------- Pre-send check (MNY-020) ----------

export interface PreSendInput {
  customerName: string | null;
  customerEmail: string | null;
  /** The name the invoice greeting uses ("Hi Emil,"). */
  greetingName: string | null;
  amountCents: number;
  scheduledCents: number | null;
  alreadyInvoiced: boolean;
  invoiceNumberTaken: boolean;
}
export interface Check { key: 'customer' | 'greeting' | 'amount' | 'not_invoiced' | 'evidence'; label: string; ok: boolean; detail: string }

const PLACEHOLDER = /[{}[\]<>]|^(name|first ?name|client|customer|sir|madam|there|hi|hello|dear|n\/?a|tbd|test)$/i;

/** A greeting name is real when it is a word or two of letters, not a placeholder like "{Name}" or "Customer". */
export function realGreetingName(name: string | null | undefined): boolean {
  const n = (name ?? '').trim();
  if (n.length < 2 || n.length > 40 || PLACEHOLDER.test(n)) return false;
  return /^[\p{L}][\p{L}'’.\- ]*$/u.test(n);
}

/** Catches "Hi {Name}," and the duplicate invoice before it goes out (plan 5.7). */
export function preSendChecks(i: PreSendInput): Check[] {
  const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return [
    { key: 'customer', label: 'Customer', ok: !!i.customerName && !!i.customerEmail, detail: i.customerName ? (i.customerEmail ? `${i.customerName} (${i.customerEmail})` : `${i.customerName} has no email address.`) : 'The job has no customer.' },
    { key: 'greeting', label: 'Greeting', ok: realGreetingName(i.greetingName), detail: realGreetingName(i.greetingName) ? `“Hi ${i.greetingName!.trim()},”` : `The greeting would read “Hi ${i.greetingName?.trim() || '{Name}'},”. Add the client’s first name on the customer.` },
    {
      key: 'amount', label: 'Amount', ok: i.amountCents > 0 && (i.scheduledCents == null || i.scheduledCents === i.amountCents),
      detail: i.amountCents <= 0 ? 'No amount yet.' : i.scheduledCents == null || i.scheduledCents === i.amountCents ? `${money(i.amountCents)} matches the schedule.` : `${money(i.amountCents)} does not match the schedule (${money(i.scheduledCents)}).`,
    },
    { key: 'not_invoiced', label: 'Not already invoiced', ok: !i.alreadyInvoiced && !i.invoiceNumberTaken, detail: i.alreadyInvoiced ? 'This milestone is already invoiced.' : i.invoiceNumberTaken ? 'That invoice number is already used on another milestone.' : 'Not invoiced yet.' },
  ];
}

// ---------- Reminders (MNY-030) ----------

/** Existing approved email levels for ordinary invoices. Progress and final balances use a private review plan. */
export const REMINDER_DAYS = [7, 14, 30] as const;

export const moneySettingsSchema = z.object({
  /** Email overdue reminders to the client (still only with OUTBOUND_ENABLED=true). Off by default. */
  remindersToClient: z.boolean(),
  /** Reply-to / from address for reminders. */
  fromEmail: z.string().trim().email().or(z.literal('')),
  reminderSubject: z.string().trim().min(1).max(200),
  reminderBody: z.string().trim().min(1).max(4000),
});
export type MoneySettings = z.infer<typeof moneySettingsSchema>;
/** Ben, Dec 13: "the invoices should come from Ben at protechaudiovideo.com". Used wherever no send-from address is set. */
export const BUSINESS_FROM_EMAIL = 'ben@protechaudiovideo.com';

export const DEFAULT_MONEY_SETTINGS: MoneySettings = {
  remindersToClient: false,
  fromEmail: '',
  reminderSubject: 'Friendly reminder: invoice {invoice} for {job}',
  reminderBody: 'Hi {firstName},\n\nJust a friendly reminder that invoice {invoice} ({amount}) for {job} was due on {dueDate}. If it is already on its way, thank you and please ignore this note.\n\nThank you,\nProTech Audio & Video',
};

export function fillTemplate(t: string, v: Record<string, string>): string {
  return t.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? v[k]! : m));
}

// ---------- Labor variance (MNY-050) ----------

export interface LaborVariance { budgetHours: number | null; actualHours: number; varianceHours: number | null; usedPercent: number | null }
export function laborVariance(budgetHours: number | null, actualHours: number): LaborVariance {
  const actual = Math.round(actualHours * 100) / 100;
  if (budgetHours == null || budgetHours <= 0) return { budgetHours: budgetHours ?? null, actualHours: actual, varianceHours: null, usedPercent: null };
  return { budgetHours, actualHours: actual, varianceHours: Math.round((actual - budgetHours) * 100) / 100, usedPercent: Math.round((actual / budgetHours) * 100) };
}

// ---------- Closeout (MNY-070) ----------

export const CLOSEOUT_STEPS = [
  { key: 'installed', label: 'Every line confirmed installed' },
  { key: 'change_orders', label: 'No open change orders' },
  { key: 'register', label: 'Equipment added to the service register' },
  { key: 'guide', label: 'Owner’s guide generated' },
  { key: 'plan', label: 'Service plan: enrolled or declined' },
  { key: 'final_invoice', label: 'Final invoice triggered' },
] as const;
export type CloseoutStepKey = (typeof CLOSEOUT_STEPS)[number]['key'];

/** The payer promised a date, replied, or disputed the balance. No outreach during a hold. */
export type FollowUpHold = { reason: 'promise'; through: string } | { reason: 'reply' | 'dispute'; through: null };
