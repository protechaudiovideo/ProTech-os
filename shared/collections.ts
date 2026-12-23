// Billing follow-up is independent of sales outreach. Only legacy_email is eligible for
// the pre-existing, switched email sender. Every other action stays inside the office.
import { daysOverdue, REMINDER_DAYS } from './money';

export const COLLECTION_ACTIONS = {
  legacy_email: 'Overdue email',
  progress_email: 'Progress email draft',
  progress_both: 'Email and text review',
  personal: 'Personal note for Ben',
  installation: 'Review installation and purchasing',
  owner: 'Owner decision',
  grace: 'Final balance grace period',
  final_timing: 'Confirm final reminder timing',
  weekend: 'Confirm weekend follow-up',
  change_timing: 'Confirm signed change follow-up',
  dates: 'Review invoice dates',
  evidence: 'Review billing evidence',
  reply: 'Review client contact',
  pause: 'Reminders paused',
  provider: 'Check reminder delivery',
  invoice_delivery: 'Check invoice delivery',
  waiting: 'No reminder due',
} as const;

export type CollectionAction = keyof typeof COLLECTION_ACTIONS;
export type CollectionSubject = 'invoices' | 'milestones';

export type CollectionReview = {
  subject: CollectionSubject; id: string; invoiceNumber: string; jobId: string | null; milestoneId: string | null;
  amountCents: number; customer: string; url: string; day: number; today: string; level: number;
  action: CollectionAction; detail: string; finished: boolean;
  email: string | null; text: string | null; emailStatus: string | null; textStatus: string | null;
  permission: 'unavailable' | 'opted_out' | 'needs_evidence' | 'confirmed';
  eventId: string | null; contactAt: string | null;
};

export function collectionPolicy(input: {
  kind: string; due: string | null; sent: string; today: string;
  reviewed: ReadonlySet<number>;
}) {
  const { kind, due, sent, today, reviewed } = input;
  const day = daysOverdue(due, today);
  const step = (action: CollectionAction, detail: string, level = day) => ({ action, detail, level, day });
  const weekday = new Date(today + 'T12:00:00Z').getUTCDay();
  const weekend = weekday === 0 || weekday === 6;
  if (!due || sent > today) return step('dates', 'Confirm when the request was delivered and when payment was due.', 0);
  if (sent > due) return step('dates', 'Delivery was after the due date. Review timing before following up.', 0);
  if (!day) return step('waiting', 'The invoice is still within terms.');
  if (kind === 'final') {
    if (day < 3) return step('grace', 'Payment is due at handover. Allow three to four days before following up.');
    return step('final_timing', 'Confirm the end of the three to four day grace period before contacting the client.', 3);
  }
  if (kind === 'change_order') return step('change_timing', 'Review the signed change and agree on a follow-up date.', 1);
  if (kind === 'progress') {
    if (day >= 14) return step('owner', 'Ben decides the next step. Work and purchasing stay unchanged.', 14);
    if (day === 10 || (day > 10 && !reviewed.has(10))) return step('installation', 'Review the next installation and open purchases with the project manager. Work stays scheduled.', 10);
    if (day === 7 || (day > 7 && day < 10 && !reviewed.has(7))) return step('personal', 'Ben reviews a personal note before any further follow-up.', 7);
    if (weekend) return step('weekend', 'Weekend timing needs a decision. Keep client contact on hold.');
    return day < 4
      ? step('progress_email', 'Review the email privately before contacting the client.')
      : step('progress_both', 'Review the email and confirm text permission. A client reply pauses both.');
  }
  const level = [...REMINDER_DAYS].reverse().find(d => day >= d);
  if (!level) return step('waiting', 'No overdue reminder is due yet.');
  if (weekend) return step('weekend', 'Weekend timing needs a decision. Keep client contact on hold.', level);
  return step('legacy_email', 'Existing email settings and delivery limits apply.', level);
}
