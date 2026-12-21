// The service desk (plan 5.8; docs/features/money-service.md, SVC-xxx): tickets, client sites and their
// equipment register, and service plans. Shared by the server (which enforces it) and the pages.
import { z } from 'zod';
import { atLeast, type AccessLevel } from './modules';
import type { Who } from './lifecycle';

const lvl = (p: Who) => (p.access.service ?? 'none') as AccessLevel;
/** Runs the desk: plans, billing, sites (project managers and admins: Service "manage"). */
export const runsService = (p: Who) => p.isAdmin || lvl(p) === 'manage';
/** Works tickets: create, update, log time (Service "edit"). */
export const worksTickets = (p: Who) => p.isAdmin || atLeast(lvl(p), 'edit');

// ---------- Plans (SVC-040) ----------

export const PLAN_TIERS = [
  { key: 'essentials_plus', name: 'Essentials+', monthlyCents: 6_900 },
  { key: 'priority', name: 'Priority', monthlyCents: 16_900 },
  { key: 'proactive', name: 'Proactive', monthlyCents: 24_900 },
  { key: 'signature', name: 'Signature', monthlyCents: 48_900 },
] as const;
export type PlanTier = (typeof PLAN_TIERS)[number]['key'];
export const PLAN_TIER_KEYS = PLAN_TIERS.map((t) => t.key) as PlanTier[];
export const planTier = (k: string) => PLAN_TIERS.find((t) => t.key === k);
export const BILLING_PERIODS = ['annual', 'monthly'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];
/** Annual billing is 10% off twelve months (the default). */
export const ANNUAL_DISCOUNT_PERCENT = 10;

/** The price for one billing period, in cents: monthly, or 12 months less 10% for annual. */
export function planPriceCents(tier: PlanTier, period: BillingPeriod): number {
  const t = planTier(tier)!;
  return period === 'monthly' ? t.monthlyCents : Math.round(t.monthlyCents * 12 * (100 - ANNUAL_DISCOUNT_PERCENT) / 100);
}

/** The next renewal: one month or one year after the start (YYYY-MM-DD). */
export function renewalDate(start: string, period: BillingPeriod): string {
  const d = new Date(`${start}T12:00:00Z`);
  const day = d.getUTCDate();
  if (period === 'annual') d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  if (d.getUTCDate() !== day) d.setUTCDate(0); // Jan 31 + 1 month → Feb 28
  return d.toISOString().slice(0, 10);
}

/** Renewal reminders are prepared this many days before the renewal. */
export const RENEWAL_NOTICE_DAYS = 30;

export const enrollSchema = z.object({
  customerId: z.string().uuid(),
  siteId: z.string().uuid().nullable().optional(),
  jobId: z.string().uuid().nullable().optional(),
  tier: z.enum(PLAN_TIER_KEYS as [PlanTier, ...PlanTier[]]),
  billingPeriod: z.enum(BILLING_PERIODS).default('annual'),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().trim().max(1000).optional(),
});

// ---------- Tickets (SVC-001) ----------

export const TICKET_STATUSES = ['new', 'scheduled', 'in_progress', 'waiting', 'resolved', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  new: 'New', scheduled: 'Scheduled', in_progress: 'In progress', waiting: 'Waiting on client or parts', resolved: 'Resolved', closed: 'Closed',
};
export const OPEN_STATUSES: readonly TicketStatus[] = ['new', 'scheduled', 'in_progress', 'waiting'];

export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export const PRIORITY_LABELS: Record<TicketPriority, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' };

export const TICKET_CHANNELS = ['phone', 'text', 'email', 'voice_line', 'in_person', 'other', 'staff', 'portal', 'monitoring'] as const;
export type TicketChannel = (typeof TICKET_CHANNELS)[number];
export const CHANNEL_LABELS: Record<TicketChannel, string> = { phone: 'Call', text: 'Text', email: 'Email', voice_line: 'AI voice line', in_person: 'In person', other: 'Other', staff:'Staff', portal:'Portal', monitoring:'Monitoring alert' };

/** covered: the client's plan covers it; billable: hours × rate; warranty: manufacturer or install warranty. */
export const COVERAGE = ['covered', 'billable', 'warranty','review'] as const;
export type Coverage = (typeof COVERAGE)[number];
export const COVERAGE_LABELS: Record<Coverage, string> = { covered: 'Covered by plan', billable: 'Billable', warranty: 'Warranty', review:'Check coverage' };

export const WORK_KINDS = ['remote_fix', 'phone', 'onsite', 'other'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
export const WORK_KIND_LABELS: Record<WorkKind, string> = { remote_fix: 'Remote fix', phone: 'Phone help', onsite: 'On site', other: 'Other' };

export const BILLING_STATUSES = ['none', 'prepared', 'pending_approval', 'approved', 'invoiced'] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];
export const BILLING_STATUS_LABELS: Record<BillingStatus, string> = {
  none: 'Not prepared', prepared: 'Prepared', pending_approval: 'Waiting for approval', approved: 'Approved', invoiced: 'Invoiced',
};

export const ticketCreateSchema = z.object({
  customerId: z.string().uuid().nullable().optional(),
  siteId: z.string().uuid().nullable().optional(),
  jobId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(5000).optional(),
  channel: z.enum(TICKET_CHANNELS).default('phone'),
  priority: z.enum(TICKET_PRIORITIES).default('normal'),
  contactName: z.string().trim().max(200).optional(),
  contactPhone: z.string().trim().max(40).optional(),
  contactEmail: z.string().trim().max(200).optional(),
});

/** The default coverage: an active plan covers remote and phone help; other work requires review. */
export function defaultCoverage(hasActivePlan: boolean): Coverage {
  return hasActivePlan ? 'covered' : 'review';
}

/** Billable minutes: Timeclock service-call time plus logged work that is not marked free; covered/warranty = 0. */
export function billableMinutes(coverage: Coverage, loggedMinutes: Array<{ minutes: number; free: boolean }>, timeclockMinutes: number): number {
  if (coverage !== 'billable') return 0;
  return loggedMinutes.filter((l) => !l.free).reduce((t, l) => t + l.minutes, 0) + timeclockMinutes;
}

/** Hours × rate, rounded up to the quarter hour (cents). */
export function serviceAmountCents(minutes: number, rateCents: number): number {
  const quarters = Math.ceil(minutes / 15);
  return Math.round((quarters * rateCents) / 4);
}

// ---------- Sites and equipment (SVC-020) ----------

const MAC = /\b([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b|\b[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}\b/;
const IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;

/** Projects keeps "serial / MAC / IP" in one text field; this splits it for the register. */
export function splitSerialMac(raw: string | null | undefined): { serial: string | null; mac: string | null; ip: string | null } {
  const text = (raw ?? '').trim();
  if (!text) return { serial: null, mac: null, ip: null };
  const mac = MAC.exec(text)?.[0] ?? null;
  const ip = IP.exec(text)?.[0] ?? null;
  let rest = text;
  for (const v of [mac, ip]) if (v) rest = rest.replace(v, ' ');
  rest = rest.replace(/\b(sn|s\/n|serial|mac|ip)\s*[:#]?/gi, ' ').replace(/[,;/|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return { serial: rest || null, mac: mac ? mac.toUpperCase().replace(/-/g, ':') : null, ip };
}
