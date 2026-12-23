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
      (select jsonb_build_object('outcome', a.outcome, 'note', a.note, 'at', a.created_at)
        from core.lead_call_outcomes a where a.lead_id=l.id order by a.created_at desc, a.id limit 1) as "lastOutcome",
      (select jsonb_build_object('kind', e.kind, 'at', e.occurred_at) from core.timeline_events e
        where e.customer_id=l.customer_id and e.kind in ('call','email','text') and e.occurred_at >= l.created_at
          and e.module is distinct from 'crm.calls' and ${timelineVisibility(principal,sql`e.module`)} order by e.occurred_at desc, e.id limit 1) as "lastContact"
    from core.leads l
    left join core.customers c on c.id = l.customer_id
    left join core.users u on u.id=l.owner_user_id
    left join core.properties site on site.id=l.property_id and site.customer_id=l.customer_id
    cross join lateral (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', f.id, 'dueOn', f.due_on, 'note', f.note, 'assigneeId', f.assignee_user_id, 'assignee', a.name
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

export async function listCalls(db: Db, p: Principal, query: CallQuery, today = easternDate()): Promise<CallPage> {
  if (!canReadCalls(p)) throw forbidden();
  const rows = await candidates(db, p, query.leadId);
  const canPass = rows.length > 0 && p.via === 'session' && await isOperationsOwner(db, p);
  const items = rows.flatMap(row => {
    const reminders = row.reminders.filter(r => p.isAdmin || r.assigneeId === p.userId || (!r.assigneeId && row.ownerId === p.userId));
    if (!reminders.length && (row.reminders.length || (!p.isAdmin && row.ownerId !== p.userId))) return [];
    const first = reminders[0];
    const dueOn = first?.dueOn ?? null;
    const future = !!dueOn && dueOn > today;
    if ((query.scope === 'today' && future) || (query.scope === 'scheduled' && !future)) return [];
    const { score, reasons } = priority(row);
    const owner = first ? first.assignee : row.owner;
    const badge = !dueOn ? 'No next step' : dueOn < today ? 'Overdue' : future ? 'Scheduled' : 'Due today';
    const call: CallDetails = {
      version: sha256(JSON.stringify(row)),
      customerId: row.customerId, propertyId: row.propertyId, property: row.property,
      phone: dialNumber(row.mobile) ?? dialNumber(row.phone) ?? dialNumber(row.primaryPhone),
      email: row.email, owner, title: row.title, source: row.source, sources: [],
      receivedAt: new Date(row.createdAt).toISOString(), notes: row.notes, dueOn,
      reminders: reminders.map(({ id, dueOn, note }) => ({ id, dueOn, note })),
      reasons, lastOutcome: row.lastOutcome, lastContact: row.lastContact,
      allowedOutcomes: allowedOutcomes(p, row, reminders, canPass),
    };
    const item: TodayCardItem = {
      id: row.id, title: row.name || row.title, call, badge,
      subtitle: [row.title, first?.note, row.lastOutcome ? CALL_LABELS[row.lastOutcome.outcome] : 'Check last contact'].filter(Boolean).join(' · '),
      href: row.customerId ? `/customers/${row.customerId}` : '/pipeline',
      tone: dueOn && dueOn < today ? 'attention' : 'default',
    };
    return [{ item, score, dueOn, owner, created: Date.parse(row.createdAt) }];
  });
  items.sort((a, b) => (a.dueOn ?? 'z').localeCompare(b.dueOn ?? 'z')
    || b.score - a.score || a.created - b.created || a.item.id.localeCompare(b.item.id));
  const page = items.slice(query.offset, query.offset + query.limit).map(i => i.item);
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
