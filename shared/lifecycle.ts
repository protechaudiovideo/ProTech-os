// The job lifecycle (plan 5.3, 5.5, 5.6; docs/features/lifecycle.md): the stage list, the kickoff checklist,
// the daily report sections, the client message kinds, change-order math and who may do what. Shared by the
// server (which enforces it) and the pages (which only show it).
import { z } from 'zod';
import { changeOrderHourlyCents } from './field-change';
import { DRAFT_TYPES } from './job-messages';
import { atLeast, type AccessLevel } from './modules';

// ---------- Stages (LIF-001) ----------

export const STAGES = [
  { key: 'lead', label: 'Lead' },
  { key: 'intake', label: 'Intake' },
  { key: 'proposal', label: 'Proposal' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'deposit_cleared', label: 'Deposit cleared' },
  { key: 'reconciled', label: 'Reconciled' },
  { key: 'ordered', label: 'Ordered' },
  { key: 'ready', label: 'Ready' },
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'installing', label: 'Installing' },
  { key: 'punch_list', label: 'Punch list' },
  { key: 'complete', label: 'Complete' },
  { key: 'final_invoice', label: 'Final invoice' },
  { key: 'service', label: 'Service' },
] as const;
export type StageKey = (typeof STAGES)[number]['key'];
export const STAGE_KEYS = STAGES.map((s) => s.key) as StageKey[];
export const isStageKey = (v: unknown): v is StageKey => typeof v === 'string' && (STAGE_KEYS as string[]).includes(v);
export const stageLabel = (k: string) => STAGES.find((s) => s.key === k)?.label ?? k;

/**
 * Stages a person may confirm by hand. Reconciled is set in Projects (the D-Tools comparison) and Ready only
 * through "Mark ready" (which checks the blockers), so neither is here.
 */
export const MANUAL_STAGES: readonly StageKey[] = [
  'lead', 'intake', 'proposal', 'accepted', 'deposit_cleared', 'ordered', 'scheduled', 'installing', 'punch_list', 'complete', 'final_invoice', 'service',
];

export interface StageState {
  key: StageKey;
  label: string;
  done: boolean;
  /** auto: worked out from module data; manual: confirmed by a person. */
  how: 'auto' | 'manual' | null;
  /** Plain-language detail ("Confirmed by Mike, Dec 3", "2 lines not ordered"). */
  detail: string | null;
  /** Why it is not done yet. */
  blockers: string[];
  canConfirm: boolean;
}

// ---------- Kickoff (LIF-020) ----------

export const KICKOFF_ITEMS = [
  { key: 'kickoff_meeting', label: 'Kickoff meeting held' },
  { key: 'plan_markups', label: 'Engineering and plan markups done' },
  { key: 'rack_design', label: 'Rack design done' },
  { key: 'pm_ack', label: 'Project manager acknowledged the job' },
] as const;
export type KickoffKey = (typeof KICKOFF_ITEMS)[number]['key'];
export const isKickoffKey = (v: unknown): v is KickoffKey => typeof v === 'string' && KICKOFF_ITEMS.some((k) => k.key === v);

// ---------- Readiness (LIF-030) ----------

export const DEFAULT_SUNDRIES = [
  'Cat6 cable (box)', 'RJ45 ends and boots', 'Keystone jacks', 'Velcro and zip ties', 'Wall plates and brushes', 'Low-voltage brackets',
  'Drywall anchors and screws', 'Speaker wire', 'HDMI cables (assorted)', 'Power strip and extension cord', 'Labels and label maker tape', 'Fish tape and glow rods',
];

// ---------- Daily report (LIF-060) ----------

export const DAILY_REPORT_TEXT_SECTIONS = [
  { key: 'done', label: 'What got done' },
  { key: 'left', label: 'What’s left' },
  { key: 'wentWell', label: 'What went well' },
  { key: 'didntGoWell', label: 'What didn’t go well' },
  { key: 'notes', label: 'Notes' },
  { key: 'changeOrders', label: 'Change orders (discussed or signed)' },
] as const;

export { dailyReportSchema, type DailyReportInput } from './daily-reports';

// ---------- Client messages (LIF-050) ----------

export const COMM_KINDS = [
  ...DRAFT_TYPES.map(({ key, label }) => ({ key, label, channel: 'email' as const, when: 'When prepared on the job' })),
  { key: 'accounts_wifi_email', label: 'App accounts and Wi-Fi email', channel: 'email', when: '4 days before the install' },
  { key: 'confirm_24h', label: 'Confirmation text', channel: 'sms', when: '24 hours before the install' },
  { key: 'morning_eta', label: 'Morning-of ETA text', channel: 'sms', when: 'Install morning' },
  { key: 'review_request', label: 'Review request', channel: 'email', when: '7 days after the final invoice' },
  { key: 'checkin_2mo', label: 'Two-month check-in', channel: 'email', when: '2 months after completion, if no contact since' },
] as const;
export type CommKind = (typeof COMM_KINDS)[number]['key'];
export const isCommKind = (v: unknown): v is CommKind => typeof v === 'string' && COMM_KINDS.some((k) => k.key === v);

export const commKindSettingSchema = z.object({
  enabled: z.boolean(),
  subject: z.string().trim().max(200).default(''),
  body: z.string().trim().min(1).max(3000),
});
export const commSettingsSchema = z.object({
  /** "Name <address>" emails are sent from. Empty: email stays held. */
  fromEmail: z.string().trim().max(200).default(''),
  kinds: z.object(Object.fromEntries(COMM_KINDS.map((k) => [k.key, commKindSettingSchema])) as Record<CommKind, typeof commKindSettingSchema>),
});
export type CommSettings = z.infer<typeof commSettingsSchema>;

/** Placeholders: {first_name} {job_name} {install_date} {sender_name} {company_name}. */
export const DEFAULT_COMM_SETTINGS: CommSettings = {
  fromEmail: '',
  kinds: {
    ...Object.fromEntries(DRAFT_TYPES.map(t => [t.key, {
      enabled: false, subject: t.subject, body: 'Hi {first_name},\n\n' + t.body + '\n\nThanks,\n{sender_name}\n{company_name}',
    }])) as Record<typeof DRAFT_TYPES[number]['key'], z.infer<typeof commKindSettingSchema>>,
    accounts_wifi_email: {
      enabled: false,
      subject: 'Getting ready for your install on {install_date}',
      body: 'Hi {first_name},\n\nWe’re getting ready for your visit on {install_date}. Please have your devices available so you can sign in yourself. If temporary access is needed, we’ll arrange a private form separately. Please keep sensitive information out of email and texts.\n\nThank you,\n{sender_name}\n{company_name}',
    },
    confirm_24h: {
      enabled: false,
      subject: '',
      body: "Hi {first_name}, this is {sender_name} from {company_name}. We're scheduled to start your project tomorrow, {install_date}. Please reply YES to confirm or NO if you need to reschedule.",
    },
    morning_eta: {
      enabled: false,
      subject: '',
      body: 'Good morning {first_name}, this is {sender_name} from {company_name}. We’re scheduled to visit today. Please let us know if access has changed.',
    },
    review_request: {
      enabled: false,
      subject: 'How did we do?',
      body: 'Hi {first_name},\n\nThank you for choosing {company_name}. If you are happy with your system, a short review would mean a lot to our small team.\n\nThank you,\n{sender_name}',
    },
    checkin_2mo: {
      enabled: false,
      subject: 'Checking in on your system',
      body: 'Hi {first_name},\n\nIt has been a couple of months since we finished {job_name}. How is everything working? If anything needs a look, just reply and we will set up a visit.\n\nThank you,\n{sender_name}\n{company_name}',
    },
  },
};

export const sundriesTemplateSchema = z.object({ items: z.array(z.string().trim().min(1).max(200)).max(80) });

export function renderComm(body: string, v: { firstName?: string | null; jobName?: string; installDate?: string | null; senderName?: string; companyName?: string }) {
  return body
    .replace(/\{first_name\}/g, v.firstName?.trim() || 'there')
    .replace(/\{job_name\}/g, v.jobName ?? 'your project')
    .replace(/\{install_date\}/g, v.installDate ?? 'the install day')
    .replace(/\{sender_name\}/g, v.senderName ?? 'Ben')
    .replace(/\{company_name\}/g, v.companyName ?? 'ProTech Audio & Video');
}

// ---------- Change orders (LIF-040) ----------

/** scope: a change described in words (a field capture or a report's scope change) that the office prices. */
export const CO_ITEM_KINDS = ['scope', 'equipment', 'labor', 'credit', 'note'] as const;
export const CO_KIND_LABELS: Record<string, string> = { scope: 'Scope change', equipment: 'Equipment', labor: 'Labor', credit: 'Credit', note: 'Note' };
export type CoItemKind = (typeof CO_ITEM_KINDS)[number];
export const CO_SOURCES = ['field', 'daily_report', 'bot', 'purchasing', 'office'] as const;
export type CoSource = (typeof CO_SOURCES)[number];
export const CO_STATUS_LABELS: Record<string, string> = {
  courtesy: 'No charge recorded', draft: 'Draft', ready: 'Ready for Ben', approved: 'Approved, ready to send', sent: 'Sent to client', declined: 'Sent back',
};

/** "extra parts", "misc", "sundries" and the like are not allowed as a change-order line (plan 5.5). */
export function isCatchAll(description: string): boolean {
  return /^\s*(misc(ellaneous)?\.?|extra (parts|items|stuff|materials)|various( items| parts)?|sundries|parts|materials|other|stuff)\s*$/i.test(description);
}

/** Normalised text for de-duplicating change-order lines and purchase requests. */
export const normText = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export type ChangeLaborUnit = 'elapsed_crew_hour' | 'technician_hour' | 'capped_technician_hour';
export interface CoLineMoney { kind: string; quantity: number; unitPriceCents: number | null; technicians: number | null; hours: number | null; creditCents: number | null }

/** One line's amount in cents (credits negative); null when it is not priced yet. */
export function lineAmountCents(l: CoLineMoney, laborRateCents: number, unit?: ChangeLaborUnit | null): number | null {
  switch (l.kind) {
    case 'scope':
    case 'equipment': return l.unitPriceCents == null ? null : Math.round(l.unitPriceCents * l.quantity);
    case 'labor':
      if (unit === 'elapsed_crew_hour') return l.hours ? Math.round(laborRateCents * l.hours) : null;
      if (!l.technicians || !l.hours) return null;
      return Math.round(l.hours * (unit === 'capped_technician_hour'
        ? changeOrderHourlyCents(l.technicians, laborRateCents)
        : laborRateCents * l.technicians));
    case 'credit': return l.creditCents == null ? null : -Math.abs(l.creditCents);
    default: return 0;
  }
}

export function changeOrderTotals(lines: CoLineMoney[], laborRateCents: number, unit?: ChangeLaborUnit | null) {
  let total = 0;
  let unpriced = 0;
  for (const l of lines) {
    const a = lineAmountCents(l, laborRateCents, unit);
    if (a == null) unpriced++;
    else total += a;
  }
  return { totalCents: total, unpriced };
}

// ---------- Who may do what (enforced on the server) ----------

export interface Who { isAdmin: boolean; access: Record<string, AccessLevel | string> }
const lvl = (p: Who, m: string) => (p.access[m] ?? 'none') as AccessLevel;

/** Project managers (Projects "manage") and admins run the job: stages, kickoff, readiness, logins, change orders. */
export const runsJobs = (p: Who) => p.isAdmin || lvl(p, 'projects') === 'manage';
/** Field people (Projects "edit" or more): My day, daily report, field change-order capture, logins (view). */
export const isFieldUser = (p: Who) => p.isAdmin || atLeast(lvl(p, 'projects'), 'edit');
/** Prices and totals: admins, and people with Proposals or Account Balances access (as the business rules). */
export const seesMoney = (p: Who) => p.isAdmin || atLeast(lvl(p, 'proposals'), 'view') || atLeast(lvl(p, 'balances'), 'view');
/** Approving a change order is Ben's (admins). */
export const approvesChangeOrders = (p: Who) => p.isAdmin;
