import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { CALL_LABELS, type CallDetails, type CallOutcome, type CallPage } from '@shared/calls';
import { atLeast } from '@shared/modules';
import { easternDate, type TodayCardItem } from '@shared/today';
import { hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { timelineVisibility } from './timeline';
import { appointmentChecks, appointmentReview, canCheckBookingSources } from './inquiries/bookings';
import { callFits } from './call-fit';
import { callSources } from './intake-sources';
import { forbidden } from '../lib/http';

export const callPageInput = {
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  leadId: z.string().uuid().optional(),
  scope: z.enum(['today', 'scheduled', 'all']).default('today'),
};
export type CallQuery = z.infer<z.ZodObject<typeof callPageInput>>;

export function canReadCalls(p: Principal) {
  return p.via !== 'device' && p.roleKey !== 'technician' && atLeast(p.access.crm ?? 'none', 'edit') && hasScope(p, 'crm', 'view');
}

export function canBookCall(p: Principal) {
  return atLeast(p.access.proposals ?? 'none', 'edit') && hasScope(p, 'proposals', 'edit');
}

interface Reminder {
  id: string;
  dueOn: string;
  note: string | null;
  assigneeId: string | null;
  assignee: string | null;
  sameDayRetry: boolean;
}

interface Candidate extends Record<string, unknown> {
  id: string;
  title: string;
  status: string;
  stage: string;
  customerId: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  primaryPhone: string | null;
  propertyId: string | null;
  property: string | null;
  sites: CallDetails['sites'];
  opportunities: CallDetails['opportunities'];
  city: string | null;
  source: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  ownerId: string | null;
  owner: string | null;
  reminders: Reminder[];
  lastOutcome: CallDetails['lastOutcome'];
  lastContact: CallDetails['lastContact'];
}

// CRM follow-ups are not a contact log. A checkmark, a missed call, and
// activity on another property cannot prove a conversation about this job.
async function candidates(db: Db, principal: Principal, leadId?: string) {
  return (await db.execute<Candidate>(sql`
    select l.id, l.title, l.stage, l.status, l.source, l.notes, l.created_at as "createdAt", l.updated_at as "updatedAt",
      l.customer_id as "customerId", c.display_name as name, c.email, c.mobile, c.phone,
      (select coalesce(nullif(ct.mobile, ''), ct.phone) from core.contacts ct
        where ct.customer_id=c.id and ct.is_primary order by ct.created_at, ct.id limit 1) as "primaryPhone",
      l.owner_user_id as "ownerId", u.name as owner, l.property_id as "propertyId",
      nullif(concat_ws(', ', site.address1, site.address2, site.city, site.state, site.postal_code), '') as property,
      site.city, pending.reminders,
      (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'address',
          concat_ws(', ', p.address1, p.address2, p.city, nullif(concat_ws(' ', p.state, p.postal_code), ''))
        ) order by p.address1, p.id), '[]'::jsonb)
        from core.properties p where p.customer_id=l.customer_id and trim(p.address1)<>'') as sites,
      (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'propertyId', j.property_id)
        order by o.created_at desc, o.id), '[]'::jsonb)
        from proposals.opportunities o join proposals.clients pc on pc.id=o.client_id and pc.tenant_id=o.tenant_id
        left join core.projects j on j.id=o.core_project_id
        where pc.customer_id=l.customer_id and pc.tenant_id='protech'
          and o.deleted_at is null and o.source<>'dtools' and o.stage not in ('won','lost')
          and (j.id is null or (j.customer_id=l.customer_id and j.lead_id is null))
          and (j.property_id is null or l.property_id is null or j.property_id=l.property_id)
          and not exists (select 1 from core.lead_call_outcomes a where a.opportunity_id=o.id)
          and not exists (select 1 from core.lead_call_outcomes a where a.lead_id=l.id and a.opportunity_id is not null)
          and not exists (select 1 from core.projects j2 join proposals.opportunities o2 on o2.core_project_id=j2.id where j2.lead_id=l.id)
          and not exists (select 1 from proposals.quotes q where q.opportunity_id=o.id and q.status in ('presented','accepted'))
      ) as opportunities,
      (select jsonb_build_object('outcome', a.outcome, 'note', a.note, 'at', a.created_at)
        from core.lead_call_outcomes a where a.lead_id=l.id order by a.created_at desc, a.id limit 1) as "lastOutcome",
      (select jsonb_build_object('kind', e.kind, 'at', e.occurred_at) from core.timeline_events e
        where e.customer_id=l.customer_id and e.kind in ('call','email','text') and e.occurred_at >= l.created_at
          and e.module is distinct from 'crm.calls' and ${timelineVisibility(principal, { module: sql`e.module`, ref: sql`e.source_ref` })} order by e.occurred_at desc, e.id limit 1) as "lastContact"
    from core.leads l
    left join core.customers c on c.id = l.customer_id
    left join core.users u on u.id=l.owner_user_id
    left join core.properties site on site.id=l.property_id and site.customer_id=l.customer_id
    cross join lateral (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', f.id, 'dueOn', f.due_on, 'note', f.note, 'assigneeId', f.assignee_user_id, 'assignee', a.name,
        'sameDayRetry', exists (
          select 1 from core.lead_call_outcomes missed
          where missed.lead_id=f.lead_id and missed.follow_up_id=f.id and missed.outcome='no_answer'
            and missed.retry_on=f.due_on and (missed.created_at at time zone 'America/New_York')::date=f.due_on
        )
      ) order by f.due_on, f.id), '[]'::jsonb) as reminders
      from core.follow_ups f left join core.users a on a.id=f.assignee_user_id
      where f.lead_id=l.id and f.done_at is null
    ) pending
    where l.status='open' and c.merged_into_id is null and c.removed_at is null
      and (l.stage in ('lead','discovery_call') or jsonb_array_length(pending.reminders)>0)
      ${leadId ? sql`and l.id=${leadId}` : sql``}
      ${principal.isAdmin ? sql`` : sql`and (l.owner_user_id=${principal.userId} or exists (
        select 1 from core.follow_ups f where f.lead_id=l.id and f.assignee_user_id=${principal.userId} and f.done_at is null))`}
  `)).rows;
}

// Ranking uses what the request actually mentions. It never assigns a
// budget, excludes an unfamiliar scope, or claims an attachment exists.
function priority(row: Candidate) {
  const text = [row.title, row.source, row.notes].filter(Boolean).join(' ');
  const mentions = [
    [/\b(builder|architect|referral|referred)\b/i, 'referral or builder'],
    [/\b(new build|new construction|whole[ -]home|renovation|new house|new home|theater|simulator)\b/i, 'project scope'],
    [/\b(plans?|drawings?|blueprints?)\b/i, 'plans'],
    [/\b(drywall|framing|deadline|move[ -]?in|starts? (in|on)|next (month|week))\b/i, 'timing'],
  ] as const;
  const signals: string[] = mentions.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
  const systems = [/\b(network|wi-?fi|internet)\b/i, /\b(audio|speakers?)\b/i, /\b(cameras?|security)\b/i, /\blighting\b/i, /\b(shades?|blinds?)\b/i];
  if (systems.filter(pattern => pattern.test(text)).length >= 2) signals.push('multiple systems');
  return {
    score: signals.length + Number(!!row.property),
    reasons: [signals.length ? `Mentions ${signals.join(', ')}` : '', row.city].filter((s): s is string => !!s),
  };
}

function allowedOutcomes(p: Principal, row: Candidate, reminders: Reminder[], canPass: boolean): CallOutcome[] {
  if (!hasScope(p, 'crm', 'edit')) return [];
  const choices: CallOutcome[] = ['no_answer', 'call_later', 'waiting'];
  const inquiry = ['lead', 'discovery_call', 'design_agreement'].includes(row.stage);
  if (!inquiry) return choices;
  if (row.customerId && canBookCall(p) && (p.isAdmin || reminders.length === row.reminders.length)) choices.unshift('booked');
  if (canPass) choices.push('pass');
  return choices;
}

export function dialNumber(value: string | null) {
  if (!value) return null;
  // Keep digits from extensions out of the number and never dial USSD codes.
  const phone = value.trim().split(/\s*(?:ext\.?|x)\s*\d+$/i)[0];
  if (!/^\+?[\d().\s-]+$/.test(phone)) return null;
  const number = phone.replace(/[^\d+]/g, '');
  return /^\+?\d{7,15}$/.test(number) ? number : null;
}

// The caller includes only unplanned calls and same-day No answer retries.
// An appointment is a reason to review, never a reason to mark a call done.
function applyAppointmentChecks(page: TodayCardItem[], reasons: Map<string, string>, p: Principal) {
  for (const item of page) {
    const call = item.call;
    const reason = reasons.get(item.id);
    if (!call || !reason) continue;
    call.bookingReview = reason;
    call.version = sha256(JSON.stringify([call.version, reason]));
    if (p.via !== 'session') call.phone = null;
    if (!call.dueOn) item.badge = 'Check booking';
    item.subtitle = reason;
    item.tone = 'attention';
  }
}

export async function listCalls(db: Db, p: Principal, query: CallQuery, today = easternDate()): Promise<CallPage> {
  if (!canReadCalls(p)) throw forbidden();
  const rows = await candidates(db, p, query.leadId);
  const isOwner = rows.length > 0 && await isOperationsOwner(db, p);
  const canPass = isOwner && p.via === 'session';
  // A missing suggestion must never hide a call.
  const fits = isOwner ? await callFits(db, rows).catch(() => null) : null;
  const items = rows.flatMap(row => {
    const reminders = row.reminders.filter(r => p.isAdmin || r.assigneeId === p.userId || (!r.assigneeId && row.ownerId === p.userId));
    if (!reminders.length && (row.reminders.length || (!p.isAdmin && row.ownerId !== p.userId))) return [];
    const first = reminders[0];
    const dueOn = first?.dueOn ?? null;
    const future = !!dueOn && dueOn > today;
    if ((query.scope === 'today' && future) || (query.scope === 'scheduled' && !future)) return [];
    const { score, reasons } = priority(row);
    const fit = fits?.get(row.id);
    const owner = first ? first.assignee : row.owner;
    const badge = !dueOn ? 'No next step' : dueOn < today ? 'Overdue' : future ? 'Scheduled' : 'Due today';
    const allowed = allowedOutcomes(p, row, reminders, canPass);
    const call: CallDetails = {
      // A specific suggestion changes the evidence to review. No estimate
      // or suggestion preserves the original role-independent version.
      version: sha256(JSON.stringify(fit && fit.kind !== 'unknown' ? [row, fit] : row)),
      ...(fit ? { fit } : {}),
      customerId: row.customerId, propertyId: row.propertyId, property: row.property,
      phone: dialNumber(row.mobile) ?? dialNumber(row.phone) ?? dialNumber(row.primaryPhone),
      email: row.email, owner, title: row.title, source: row.source, sources: [],
      receivedAt: new Date(row.createdAt).toISOString(), notes: row.notes, dueOn,
      reminders: reminders.map(({ id, dueOn, note }) => ({ id, dueOn, note })),
      reasons, lastOutcome: row.lastOutcome, lastContact: row.lastContact,
      sites: allowed.includes('booked') ? row.sites : [],
      opportunities: allowed.includes('booked') ? row.opportunities : [],
      allowedOutcomes: allowed,
    };
    const item: TodayCardItem = {
      id: row.id, title: row.name || row.title, call, badge,
      subtitle: [row.title, first?.note, row.lastOutcome ? CALL_LABELS[row.lastOutcome.outcome] : 'Check last contact'].filter(Boolean).join(' · '),
      href: row.customerId ? `/customers/${row.customerId}` : '/pipeline',
      tone: dueOn && dueOn < today ? 'attention' : 'default',
    };
    // The target breaks ties only between equally ranked unscheduled leads.
    const target = !dueOn && fit?.kind === 'target';
    // A separate promise due now takes priority, even if this lead also has
    // an automatic retry. A later reminder must not mask a new booking today.
    const checkBooking = !dueOn || (!future && reminders.every(r => r.dueOn > today || r.sameDayRetry));
    return [{ item, score, target, dueOn, owner, checkBooking, created: Date.parse(row.createdAt) }];
  });
  items.sort((a, b) => (a.dueOn ?? 'z').localeCompare(b.dueOn ?? 'z')
    || b.score - a.score || Number(b.target) - Number(a.target) || a.created - b.created || a.item.id.localeCompare(b.item.id));
  const slice = items.slice(query.offset, query.offset + query.limit);
  const page = slice.map(i => i.item);
  // A new inbound message must invalidate an older decision even when the
  // contact and CRM notes are unchanged. Preserve the queue on a read outage.
  const sources = await callSources(db, page.map(item => item.id)).catch(() => null);
  for (const item of page) {
    const call = item.call!;
    if (sources) {
      call.sources = sources.get(item.id) ?? [];
      call.version = sha256(JSON.stringify([call.version, call.sources]));
    } else {
      call.sourcesUnavailable = true;
      call.allowedOutcomes = [];
    }
  }
  const review = slice.filter(i => i.checkBooking).map(i => i.item);
  const bookingChecks = new Map(review.filter(item => item.call?.opportunities.length)
    .map(item => [item.id, 'An open opportunity may already cover this work. Check before calling.']));
  const subjects = review.flatMap(({ id, call }) => !call ? [] : [{
    id, customerId: call.customerId, propertyId: call.propertyId, createdAt: call.receivedAt,
    phone: call.phone, email: call.email,
  }]);
  const visitEvidence = await appointmentChecks(db, p, subjects).catch(() => null);
  if (visitEvidence) {
    for (const [id, reason] of visitEvidence) bookingChecks.set(id, reason);
  } else {
    for (const { id } of subjects) bookingChecks.set(id, appointmentReview);
  }
  // A restricted caller sees the same generic retry check with or without
  // an appointment in an inaccessible source. Do not reveal its existence.
  if (!canCheckBookingSources(p)) {
    for (const item of review) {
      if (item.call?.dueOn && !bookingChecks.has(item.id)) bookingChecks.set(item.id, appointmentReview);
    }
  }
  applyAppointmentChecks(review, bookingChecks, p);
  return {
    date: today, count: items.length, items: page,
    callCounts: {
      overdue: items.filter(i => i.dueOn && i.dueOn < today).length,
      dueToday: items.filter(i => i.dueOn === today).length,
      unassigned: items.filter(i => !i.owner).length,
      missingNextStep: items.filter(i => !i.dueOn).length,
    },
  };
}
