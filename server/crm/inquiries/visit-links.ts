// Use only visits already included in a complete Auto SMS calendar read.
// The working set lives in memory for this refresh. Persist local IDs only.
import { and, eq, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { inquiryFeeds, inquiryVisitLinks } from '@shared/schema';
import type { Db } from '../../db';
import { loadPrincipal } from '../../access/permissions';
import { normEmail } from '../matching';
import { environment } from './feeds';

const activeFeeds = () => and(eq(inquiryFeeds.environment, environment()), eq(inquiryFeeds.enabled, true));

export async function mayLinkAttendees(db: Db) {
  const feeds = await db.select({ owner: inquiryFeeds.configuredBy }).from(inquiryFeeds).where(activeFeeds());
  for (const owner of new Set(feeds.map((f) => f.owner))) {
    const actor = owner ? await loadPrincipal(db, owner) : null;
    if (actor?.isAdmin && atLeast(actor.access.autosms ?? 'none', 'view')) return true;
  }
  return false;
}

export async function clearUnusedVisitLinks(db: Db) {
  if (!(await mayLinkAttendees(db))) {
    await db.delete(inquiryVisitLinks).where(eq(inquiryVisitLinks.environment, environment()));
  }
}

interface Guest {
  email?: string | null;
  responseStatus?: string | null;
  self?: boolean | null;
  resource?: boolean | null;
}
export interface GuestCheck {
  calendarId: string;
  guests: Guest[];
}

// Never retain attendee lists, visitor emails, titles, calendar IDs or
// descriptions in this table. Only a matching local contact or an unresolved
// inquiry gets a pointer, which expires with or shortly after the appointment.
export async function refreshVisitLinks(db: Db, visits: Map<string, GuestCheck>, eligible: Set<string>, start: Date) {
  const pairs: Array<{ event: string; calendar: string; email: string }> = [];
  for (const [event, visit] of visits) {
    if (!eligible.has(event)) continue;
    for (const guest of visit.guests) {
      const email = normEmail(guest.email);
      if (
        !email ||
        !email.includes('@') ||
        email.endsWith('@protechaudiovideo.com') ||
        guest.self ||
        guest.resource ||
        guest.responseStatus === 'declined'
      )
        continue;
      pairs.push({ event, calendar: visit.calendarId, email });
    }
  }
  const env = environment();
  await db.transaction(async (tx) => {
    // A pause while the calendar was being read invalidates new matches.
    const active = await tx.select({ id: inquiryFeeds.channel }).from(inquiryFeeds).where(activeFeeds()).for('share');
    if (!active.length || !(await mayLinkAttendees(tx))) return;
    await tx.execute(sql`delete from core.inquiry_visit_links l using autosms.events e
       where l.environment=${env} and l.event_id=e.id
         and (e.event_start >= ${start.toISOString()}::timestamptz or e.event_start < now() - interval '30 days'
           or e.status in ('skipped','error','reschedule_requested'))`);
    if (!pairs.length) return;
    await tx.execute(sql`
      with attendees as (
        select distinct e.id as event_id, a.email
        from jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) as a(event text, calendar text, email text)
        join autosms.events e on e.id=a.event and e.calendar_id=a.calendar
        where e.status not in ('skipped','error','reschedule_requested') and e.event_start >= ${start.toISOString()}::timestamptz
      ), people as (
        select id, lower(trim(email)) as email from core.customers
        union all select id, lower(trim(secondary_email)) from core.customers
        union all select customer_id, lower(trim(email)) from core.contacts
      )
      insert into core.inquiry_visit_links(environment,event_id,customer_id,inquiry_id)
        select distinct ${env}, a.event_id, c.id, null::uuid from attendees a
          join people p on p.email=a.email join core.customers c on c.id=p.id
          where c.is_active and c.removed_at is null and c.merged_into_id is null
        union all
        select distinct ${env}, a.event_id, null::uuid, i.id from attendees a
          join core.sales_inquiries i on lower(i.facts->>'email')=a.email
          where i.state='review'
      on conflict do nothing`);
  });
}
