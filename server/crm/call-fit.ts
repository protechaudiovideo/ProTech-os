import { and, eq, inArray, sql } from 'drizzle-orm';
import { CALL_LABELS, type CallFit } from '@shared/calls';
import type { OperationsReview } from '@shared/operations-review';
import { customers, leads, salesInquiries } from '@shared/schema';
import type { Db } from '../db';
import { directoryClient } from './visible';

type Kind = CallFit['kind'];
const labels: Record<Kind, string> = {
  target: 'Estimate meets target',
  middle: 'Between lower end and target',
  lower: 'Estimate near lower end',
  below: 'Below usual range',
  tv: 'Looks like TV mounting only',
  exception: 'Check existing work or relationship',
  unknown: 'Project value unknown',
};
const range = 'Aim for $20,000 or more. The lower end is about $12,000–$13,000.';
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0 });

// Match a complete request. A mention of a TV in larger or ambiguous work
// (even in another message) is never sufficient to classify it as standalone.
function mountOnly(value: string) {
  const text = value.toLowerCase().trim().replace(/\s+/g, ' ')
    .replace(/[.?!]+$/, '')
    .replace(/^(?:(?:i|we) (?:want|need|would like)(?: to)? |(?:can|could) you |please )/, '')
    .replace(/^(?:just |only |stand[ -]?alone )/, '')
    .replace(/ (?:only|please)$/, '')
    .replace(/\b\d{2,3}(?:[- ]?inch|["″]) /, '');
  return /^(?:(?:wall[ -]?)?mount(?:ing)? (?:a |one |my |our |the )?(?:tv|television)(?: on (?:a |the )?wall)?|(?:a |one |my |our |the )?(?:tv|television) (?:wall[ -]?)?mount(?:ing|ed)?)$/.test(text);
}

interface RequestFacts {
  title: string;
  source: string | null;
  notes: string | null;
  stage: string;
  reminders: { note: string | null }[];
  lastOutcome: { note: string | null } | null;
}
interface Message {
  work: string | null;
  message: string | null;
  place: string;
  service: boolean;
  plans: boolean;
}

export function suggestedFit(
  row: RequestFacts, cents: number | null, existing: boolean, messages: Message[],
): CallFit {
  const fit = (kind: Kind, detail: string): CallFit => ({ kind, label: labels[kind], detail });
  const places = new Set(messages.map(m => m.place));
  const scope = [
    row.title, ...(row.notes ?? '').split('\n').filter(line => !places.has(line.trim())),
    ...messages.flatMap(m => [m.work, m.message]),
    ...row.reminders.map(r => r.note).filter(note => !Object.values(CALL_LABELS).includes(note ?? '')),
    row.lastOutcome?.note,
  ].filter((s): s is string => !!s?.trim());
  const exception = /\b(?:warrant(?:y|ies)|service|support|repair|troubleshoot(?:ing)?|approved (?:extras?|add[ -]?ons?)|change order|existing (?:job|project|client|customer)|(?:past|repeat|returning|current|long[ -]?time) (?:client|customer)|relationship|goodwill)\b/i;
  if (existing || !['lead', 'discovery_call'].includes(row.stage) || messages.some(m => m.service)
    || [row.source, ...scope].some(s => s && exception.test(s))) {
    return fit('exception', 'This may involve an existing client, service or approved work. Review the context separately from new business.');
  }
  // Only the lead's structured project estimate qualifies. Prices in free
  // text, property values and amounts from other work are never estimates.
  const known = cents !== null && Number.isSafeInteger(cents) && cents > 0;
  const estimate = known ? `The saved estimate is ${money.format(cents / 100)}.` : 'No project estimate recorded.';
  const parts = scope.filter(s => !/^(?:website|sales email|missed call|text) inquiry$/i.test(s));
  const otherScope = /\b(?:new (?:build|home|construction)|renovation|network|lighting|audio|speakers?|theater|whole[ -]home|shades)\b/i;
  if (parts.length && parts.every(mountOnly) && !messages.some(m => m.plans) && !otherScope.test(row.source ?? '')) {
    return fit('tv', `${estimate}${known ? ' ' + range : ''} Check whether the TV is part of a larger project.`);
  }
  if (!known) return fit('unknown', 'No project estimate is on file. Use the request details and timing.');
  const kind = cents >= 2_000_000 ? 'target' : cents > 1_300_000 ? 'middle' : cents >= 1_200_000 ? 'lower' : 'below';
  return fit(kind, `${estimate} ${range}`);
}

// Only the owner requests this context. Keep original text inside CRM and
// never copy it into the suggestion, audit receipt or owner review.
export async function callFits(db: Db, rows: (RequestFacts & { id: string })[]) {
  const i = salesInquiries;
  const evidence = await db.select({
    id: leads.id, cents: leads.estimatedValueCents,
    existing: sql<boolean>`${customers.id} is not null and ${directoryClient()}`,
    work: sql<string | null>`${i.facts}->>'work'`,
    message: sql<string | null>`${i.facts}->>'message'`,
    place: sql<string>`concat_ws(' ', ${i.facts}->>'city', ${i.facts}->>'state', ${i.facts}->>'postalCode')`,
    service: sql<boolean>`coalesce(${i.facts}->>'intent'='service',false)`,
    plans: sql<boolean>`coalesce(${i.facts}->>'plansAttached'='true',false)`,
  }).from(leads).leftJoin(customers, eq(customers.id, leads.customerId))
    .leftJoin(i, and(eq(i.leadId, leads.id), eq(i.customerId, leads.customerId), eq(i.state, 'lead')))
    .where(inArray(leads.id, rows.map(row => row.id)));
  const byLead = new Map<string, typeof evidence>();
  for (const e of evidence) {
    const group = byLead.get(e.id) ?? [];
    group.push(e);
    byLead.set(e.id, group);
  }
  const fits = new Map<string, CallFit>();
  for (const row of rows) {
    const group = byLead.get(row.id);
    if (group?.length) fits.set(row.id, suggestedFit(row, group[0].cents, group[0].existing, group));
  }
  return fits;
}

// Only count actual signed-in owner choices. A retry, a bot, or an edit
// to the lead months later cannot create or revise a historical suggestion.
export async function callFitReview(db: Db, ownerId: string, start: string, end: string): Promise<OperationsReview['callFit']> {
  const results = await db.execute<{ kind: string | null; booked: number; passed: number }>(sql`
    select receipt.kind, count(*) filter (where o.outcome='booked')::int as booked,
      count(*) filter (where o.outcome='pass')::int as passed
    from core.lead_call_outcomes o
    join lateral (
      select a.after->>'fit' as kind from core.audit_log a
      where a.module='crm' and a.action='lead.call_recorded' and a.entity='lead'
        and a.entity_id=o.lead_id::text and a.actor_user_id=o.actor_user_id and a.actor_kind='user'
        and a.after->>'requestId'=o.id::text and a.after->>'outcome'=o.outcome
      order by a.at, a.id limit 1
    ) receipt on true
    where o.actor_user_id=${ownerId} and o.outcome in ('pass','booked')
      and o.created_at>=${start}::timestamptz and o.created_at<${end}::timestamptz
    group by receipt.kind`);
  const totals = new Map<string, { label: string; booked: number; passed: number }>();
  for (const row of results.rows) {
    const label = row.kind && Object.hasOwn(labels, row.kind) ? labels[row.kind as Kind] : 'No saved suggestion';
    const total = totals.get(label) ?? { label, booked: 0, passed: 0 };
    total.booked += row.booked;
    total.passed += row.passed;
    totals.set(label, total);
  }
  return [...Object.values(labels), 'No saved suggestion'].flatMap(label => totals.get(label) ?? []);
}
