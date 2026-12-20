import { and, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { calendarBookings, customers, properties, smsEvents, matchReviews } from '@shared/schema';
import { easternWallTime } from '@shared/timeclock/payroll-period';
import { calendarSource, listEvents } from '../../integrations/calendar';
import { matchCustomer, normPhone, normName, sameNameCustomers, sameAddressCustomers } from '../../crm/matching';
import type { Db } from '../../db';
import { contactsIn, nameFromTitle } from './customer';

export function recordingTime(label: string) {
  // Only recorder metadata. Never infer an appointment from the quote, CRM or editor title.
  const m = /\b([A-Z][a-z]{2} \d{1,2}, \d{4})\s*·\s*(\d{1,2}):(\d{2}) (AM|PM) ET\b/.exec(label);
  if (m) {
    const d = new Date(m[1] + ' 00:00:00 UTC');
    if (Number.isFinite(+d) && +m[2] >= 1 && +m[2] <= 12 && +m[3] < 60)
      return easternWallTime(
        d.getUTCFullYear(),
        d.getUTCMonth() + 1,
        d.getUTCDate(),
        (+m[2] % 12) + (m[4] === 'PM' ? 12 : 0),
        +m[3],
      );
  }
  const iso = label.match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/)?.[0];
  return iso && Number.isFinite(Date.parse(iso)) ? new Date(iso) : null;
}
type Visit = {
  title: string;
  description: string;
  location: string;
  start: Date;
  end: Date;
  linked?: string | null;
  origin: 'Google Calendar' | 'ProTech booking' | 'Calendar sync';
};
export async function consultationVisit(db: Db, at: Date | null) {
  if (!at) return null;
  const min = new Date(+at - 4 * 3600000),
    max = new Date(+at + 15 * 60000);
  const visits: Visit[] = [];
  const bookings = await db
    .select()
    .from(calendarBookings)
    .where(
      and(lt(calendarBookings.startsAt, max), gt(calendarBookings.endsAt, at), ne(calendarBookings.status, 'cancelled')),
    );
  for (const b of bookings)
    if (b.eventType === 'consultation' || /\bconsult(?:ation)?\b/i.test(b.title))
      visits.push({
        title: b.title,
        description: b.description,
        location: b.location || '',
        start: b.startsAt,
        end: b.endsAt,
        linked: b.customerId,
        origin: 'ProTech booking',
      });
  if (await calendarSource(db)) {
    const events = await listEvents(db, { timeMin: at, timeMax: max });
    for (const e of events)
      if (
        !e.allDay &&
        e.status === 'confirmed' &&
        /\bconsult(?:ation)?\b/i.test(e.title) &&
        !bookings.some((b) => b.googleEventId && b.googleEventId === e.id && b.calendarId === e.calendarId)
      )
        visits.push({ ...e, origin: 'Google Calendar' });
  } else {
    const rows = await db
      .select()
      .from(smsEvents)
      .where(and(gt(smsEvents.eventStart, min), lt(smsEvents.eventStart, max), eq(smsEvents.eventType, 'consultation')));
    for (const e of rows)
      if (
        !['reschedule_requested', 'skipped', 'error'].includes(e.status) &&
        !bookings.some((b) => b.googleEventId && b.googleEventId === e.calendarEventId)
      )
        visits.push({
          title: e.rawTitle,
          description: [e.rawDescription, e.phone].filter(Boolean).join(' '),
          location: e.rawLocation || e.address || '',
          start: e.eventStart,
          end: e.eventEnd || new Date(+e.eventStart + 3600000),
          origin: 'Calendar sync',
        });
  }
  const hits = visits.filter((e) => +e.start >= +min && +e.end > +at && +e.start < +max);
  return hits.length === 1 ? hits[0] : null;
}
export function corroborates(visit: Visit, transcript: string) {
  const name = normName(nameFromTitle(visit.title))?.split(' ')[0];
  const speech = ' ' + normName(transcript) + ' ';
  const phones = contactsIn(visit.description).phones.map(normPhone);
  return Boolean(
    (name &&
      name.length >= 2 &&
      !['the', 'new', 'home', 'client', 'sales', 'consultation'].includes(name) &&
      speech.includes(' ' + name + ' ')) ||
      contactsIn(transcript).phones.some((p) => phones.includes(normPhone(p))),
  );
}

export type EstimateMatch = {
  customerId: string | null;
  name: string | null;
  reason: string;
  site: string;
  conflict?: boolean;
};
export async function matchVisit(
  db: Db,
  visit: Visit | null,
  existing: string | null,
  create: boolean,
): Promise<EstimateMatch> {
  const hold = (reason: string): EstimateMatch => ({ customerId: null, name: null, reason, site: '', conflict: true });
  const name = visit && nameFromTitle(visit.title);
  const { phones, emails } = contactsIn(visit?.description || '');
  const numbers = [...new Set(phones.map(normPhone).filter(Boolean))];
  const phone = numbers[0],
    email = emails[0];
  const site = visit?.location || '';
  const [address1, city, stateZip] = site.split(',').map((s) => s.trim());
  return db.transaction(async (tx) => {
    if (phone) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('justcall'),hashtext(${phone}))`);
    if (name) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('estimate'),hashtext(${normName(name)}))`);
    const ids = new Set([existing, visit?.linked].filter((x): x is string => Boolean(x)));
    if (numbers.length > 1 || emails.length > 1) return hold('The appointment lists several contacts. Verify the client.');
    for (const contact of [{ phone }, { email }, { name, address1 }]) {
      const hit = await matchCustomer(tx, contact);
      if (hit.status === 'several') return hold('Multiple CRM records match the appointment.');
      if (hit.status === 'matched') ids.add(hit.customerId);
    }
    if (ids.size > 1) return hold('Appointment and CRM identifiers disagree.');
    const id = [...ids][0];
    if (id) {
      const [c] = await tx.select().from(customers).where(eq(customers.id, id));
      if (
        !c?.isActive ||
        c.removedAt ||
        c.mergedIntoId ||
        (name && !visit?.linked && normName(name) !== normName(c.displayName))
      )
        return hold('Verify the calendar name against the customer.');
      const sites = await tx.select().from(properties).where(eq(properties.customerId, id)).limit(2);
      return {
        customerId: id,
        name: c.displayName,
        reason: visit ? visit.origin + ' and a unique CRM identity.' : 'Existing consultation customer.',
        site:
          site ||
          (sites.length === 1 ? [sites[0].address1, sites[0].city, sites[0].state, sites[0].postalCode].join(' ') : ''),
      };
    }
    const state = /^([A-Z]{2})\s+(\d{5})(?:-\d{4})?$/.exec(stateZip || '');
    if (
      !visit ||
      !name ||
      !/^[\p{L}.'’-]+(?: +[\p{L}.'’-]+)+$/u.test(name) ||
      !phone ||
      !/^\d{10}$/.test(phone) ||
      !city ||
      !state ||
      !/^\d+ /.test(address1)
    )
      return hold('No unique client match. Confirm the appointment and site.');
    if ((await sameNameCustomers(tx, name)).length || (await sameAddressCustomers(tx, address1)).length)
      return hold('Review a possible existing client before creating a record.');
    const [pending] = await tx
      .select({ id: matchReviews.id })
      .from(matchReviews)
      .where(and(eq(matchReviews.source, 'import:justcall'), eq(matchReviews.sourceRef, 'phone:' + phone)));
    if (pending) return hold('Resolve the existing JustCall match before creating a client.');
    if (!create || visit.origin === 'Calendar sync')
      return {
        customerId: null,
        name,
        reason: 'New appointment contact. No customer created in preview or from cached events.',
        site,
      };
    const [created] = await tx
      .insert(customers)
      .values({ displayName: name, phone, email, source: 'consultation' })
      .returning();
    await tx.insert(properties).values({ customerId: created.id, address1, city, state: state[1], postalCode: state[2] });
    return {
      customerId: created.id,
      name,
      reason: 'Created from a confirmed consultation with unique phone and address.',
      site,
    };
  });
}
