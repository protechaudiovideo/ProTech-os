// Which customer a consultation is for (CNS-030..CNS-032). The CRM matcher's rule holds: one clear match links,
// anything else is a suggestion and Ben picks. Clear matches: an email or phone number said in the call (CRM
// matcher), or a consultation booked in ProTech OS for a customer at the time of the recording. Suggestions: a
// consultation on the calendar at that time whose title names a customer ("Consultation (Theater) - Jane Smith"),
// or a customer named in the recording's title.
import { and, asc, desc, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm';
import { calendarBookings, customers, projects, properties } from '@shared/schema';
import type { CustomerSuggestion, TranscriptSegmentRow } from '@shared/schema/consultations';
import type { Db } from '../../db';
import { matchCustomer, sameNameCustomers } from '../../crm/matching';
import { busyBetween } from '../../integrations/google-calendar';
import { os } from '../os/context';
import type { DraftCustomerView } from './draft-tools';

export interface CustomerGuess {
  customerId: string | null;
  source: 'matched' | 'calendar' | null;
  suggestions: CustomerSuggestion[];
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// US numbers as people say or type them: 610-555-0142, (610) 555 0142, 610.555.0142, 6105550142.
const PHONE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g;

export function contactsIn(text: string): { emails: string[]; phones: string[] } {
  const emails = [...new Set((text.match(EMAIL) ?? []).map((e) => e.toLowerCase()))].filter((e) => !e.endsWith('@protechaudiovideo.com')).slice(0, 10);
  const phones = [...new Set((text.match(PHONE) ?? []).map((p) => p.replace(/\D/g, '').slice(-10)))].filter((p) => p.length === 10).slice(0, 10);
  return { emails, phones };
}

/** "Consultation (Theater) - Jane Smith" → "Jane Smith"; "Jane Smith consultation" → "Jane Smith". */
export function nameFromTitle(title: string): string | null {
  const dash = title.split(/\s[-–—]\s/);
  if (dash.length > 1) return dash[dash.length - 1]!.replace(/\(.*?\)/g, '').trim() || null;
  const m = /^(.*?)\s+(?:consult(?:ation)?|walkthrough|site visit)\b/i.exec(title);
  return m?.[1]?.trim() || null;
}

async function names(db: Db, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: customers.id, name: customers.displayName }).from(customers).where(inArray(customers.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function guessCustomer(db: Db, input: { title: string; recordedAt: Date | null; transcript: string | null; segments: TranscriptSegmentRow[] }): Promise<CustomerGuess> {
  const clear = new Map<string, string>();
  const maybe = new Map<string, string>();
  let calendarHit: string | null = null;
  const text = input.transcript ?? input.segments.map((s) => s.text).join('\n');
  const { emails, phones } = contactsIn(text);
  for (const email of emails) {
    const r = await matchCustomer(db, { email });
    if (r.status === 'matched') clear.set(r.customerId, `Email ${email} was said in the call`);
    else if (r.status === 'several') for (const id of r.candidateIds) maybe.set(id, `Email ${email} was said in the call (several customers have it)`);
  }
  for (const phone of phones) {
    const r = await matchCustomer(db, { phone });
    const shown = `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}`;
    if (r.status === 'matched') clear.set(r.customerId, `Phone ${shown} was said in the call`);
    else if (r.status === 'several') for (const id of r.candidateIds) maybe.set(id, `Phone ${shown} was said in the call (several customers have it)`);
  }
  if (input.recordedAt) {
    const from = new Date(input.recordedAt.getTime() - 90 * 60_000);
    const to = new Date(input.recordedAt.getTime() + 90 * 60_000);
    const booked = await db
      .select({ customerId: calendarBookings.customerId, title: calendarBookings.title })
      .from(calendarBookings)
      .where(and(lt(calendarBookings.startsAt, to), gt(calendarBookings.endsAt, from), ne(calendarBookings.status, 'cancelled'), sql`${calendarBookings.customerId} is not null`, sql`(${calendarBookings.eventType} = 'consultation' or ${calendarBookings.title} ilike 'consult%')`));
    const bookedIds = [...new Set(booked.map((b) => b.customerId!).filter(Boolean))];
    if (bookedIds.length === 1) {
      calendarHit = bookedIds[0]!;
      clear.set(calendarHit, 'Consultation booked in ProTech OS at the time of the recording');
    } else for (const id of bookedIds) maybe.set(id, 'Consultation booked around the time of the recording');
    try {
      const busy = await busyBetween(db, from, to);
      for (const e of busy.complete ? busy.events : []) {
        if (!/consult/i.test(e.title)) continue;
        const name = nameFromTitle(e.title);
        for (const id of await sameNameCustomers(db, name)) if (!clear.has(id)) maybe.set(id, 'A consultation on the work calendar matches this name and recording time');
      }
    } catch {
      /* the calendar is a hint only */
    }
  }
  const titleName = nameFromTitle(input.title);
  for (const id of await sameNameCustomers(db, titleName)) if (!clear.has(id) && !maybe.has(id)) maybe.set(id, `The recording is titled “${input.title.slice(0, 120)}”`);

  const clearIds = [...clear.keys()];
  const all = [...clearIds, ...[...maybe.keys()].filter((id) => !clear.has(id))].slice(0, 8);
  const nameOf = await names(db, all);
  const suggestions = all.filter((id) => nameOf.has(id)).map((id) => ({ customerId: id, name: nameOf.get(id)!, why: clear.get(id) ?? maybe.get(id)! }));
  if (clearIds.length === 1 && nameOf.has(clearIds[0]!)) {
    return { customerId: clearIds[0]!, source: calendarHit === clearIds[0] && !emails.length && !phones.length ? 'calendar' : 'matched', suggestions };
  }
  return { customerId: null, source: null, suggestions };
}

/** What get_customer shows the drafter: the picked customer (site, earlier jobs and proposals) or the suggestions. */
export async function customerView(db: Db, customerId: string | null, suggestions: CustomerSuggestion[]): Promise<DraftCustomerView> {
  if (!customerId) {
    return { chosen: false, name: null, address: null, priorJobs: [], priorProposals: [], suggestions: suggestions.map((s) => ({ name: s.name, why: s.why })) };
  }
  const [c] = await db.select({ name: customers.displayName }).from(customers).where(eq(customers.id, customerId));
  const [addr] = await db.select().from(properties).where(eq(properties.customerId, customerId)).orderBy(asc(properties.isBilling), asc(properties.createdAt)).limit(1);
  const jobs = await db.select({ name: projects.name, stage: projects.dtoolsStage, status: projects.status, createdAt: projects.createdAt }).from(projects).where(eq(projects.customerId, customerId)).orderBy(desc(projects.createdAt)).limit(10);
  const { ctx, tenantId } = await os();
  const quotes = (await ctx.db
    .prepare(`SELECT q.content, q.status FROM quotes q JOIN opportunities o ON o.id = q.opportunity_id JOIN clients c ON c.id = o.client_id
               WHERE q.tenant_id = ? AND o.deleted_at IS NULL AND c.customer_id = ? ORDER BY q.created_at DESC LIMIT 10`)
    .all(tenantId, customerId)) as Array<{ content: string; status: string }>;
  return {
    chosen: true,
    name: c?.name ?? null,
    address: addr ? [addr.address1, addr.city, addr.state, addr.postalCode].filter(Boolean).join(', ') : null,
    priorJobs: jobs.map((j) => ({ name: j.name, stage: j.stage ?? j.status, year: j.createdAt ? j.createdAt.getFullYear() : null })),
    priorProposals: quotes.map((q) => {
      let title = '';
      try {
        title = String((JSON.parse(q.content) as { title?: string }).title ?? '');
      } catch {
        /* ignore */
      }
      return { title, status: q.status };
    }),
    suggestions: [],
  };
}
