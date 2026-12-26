import { and, eq, gte, inArray, lte, ne, notInArray, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import {
  calendarBookings,
  contacts,
  customers,
  inquiryVisitLinks,
  projects,
  smsEvents,
  smsSettings,
  type InquiryRow,
} from '@shared/schema';
import { consultations } from '@shared/schema/consultations';
import { hasScope } from '../../access/middleware';
import type { Principal } from '../../access/permissions';
import type { Db } from '../../db';
import { contactsIn } from '../../proposals/consultations/customer';
import { bookedSiteJoin } from '../../proposals/os/booked-site';
import { PROTECH_TENANT } from '../../proposals/services/tenants';
import { normEmail, normPhone } from '../matching';
import { visibleCustomer } from '../visible';
import { environment } from './feeds';

export const appointmentReview = 'Check for earlier contact or an appointment before starting a callback.';

export interface AppointmentSubject {
  id: string;
  customerId: string | null;
  propertyId: string | null;
  createdAt: string;
  inquiryId?: string;
  email?: string | null;
  phone?: string | null;
}
const day = 86_400_000;
const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const allowed = (p: Principal | null, module: string) =>
  !p || (atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view'));

export function canCheckBookingSources(p: Principal) {
  return allowed(p, 'autosms') && allowed(p, 'proposals');
}

/**
 * Local context only. Missing or inaccessible records never establish that
 * somebody did or did not book. A hit prompts verification, never a calendar
 * write, a change in stage or the cancellation of a promised callback.
 * Null principal is reserved for the server's verified, opted-in provider.
 */
export async function appointmentChecks(
  db: Db,
  p: Principal | null,
  leads: AppointmentSubject[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (
    !leads.length ||
    (p &&
      (p.via === 'device' ||
        p.roleKey === 'technician' ||
        !atLeast(p.access.crm ?? 'none', 'edit') ||
        !hasScope(p, 'crm', 'view')))
  )
    return result;
  const ids = [...new Set(leads.flatMap((l) => (l.customerId ? [l.customerId] : [])))];
  const earliest = new Date(
    Math.max(Date.now() - 90 * day, Math.min(...leads.map((l) => Date.parse(l.createdAt))) - day),
  );
  const latest = new Date(Date.now() + 120 * day);
  const byPerson = new Map<string, Set<string>>(),
    byInquiry = new Map<string, Set<string>>(),
    byContact = new Map<string, Set<string>>();
  const targets = new Map(leads.map((l) => [l.id, l]));
  const add = (index: Map<string, Set<string>>, key: string | null | undefined, value: string) => {
    if (!key) return;
    const found = index.get(key) ?? new Set<string>();
    found.add(value);
    index.set(key, found);
  };
  const addContact = (
    id: string,
    emails: Array<string | null | undefined>,
    phones: Array<string | null | undefined>,
  ) => {
    for (const value of emails) {
      const email = normEmail(value);
      if (email && !email.endsWith('@protechaudiovideo.com')) add(byContact, email, id);
    }
    for (const value of phones) {
      const phone = normPhone(value);
      if (phone?.length === 10) add(byContact, phone, id);
    }
  };
  for (const lead of leads) {
    add(byPerson, lead.customerId, lead.id);
    add(byInquiry, lead.inquiryId, lead.id);
    addContact(lead.id, [lead.email], [lead.phone]);
  }
  if (ids.length) {
    const people = await db
      .select({
        id: customers.id,
        email: customers.email,
        secondary: customers.secondaryEmail,
        phone: customers.phone,
        mobile: customers.mobile,
      })
      .from(customers)
      .where(and(visibleCustomer(), inArray(customers.id, ids)));
    const others = await db
      .select({ id: contacts.customerId, email: contacts.email, phone: contacts.phone, mobile: contacts.mobile })
      .from(contacts)
      .where(inArray(contacts.customerId, ids));
    for (const person of [...people, ...others]) {
      for (const id of byPerson.get(person.id) ?? [])
        addContact(
          id,
          [person.email, 'secondary' in person ? String(person.secondary ?? '') : null],
          [person.phone, person.mobile],
        );
    }
  }
  const flag = (
    matches: Iterable<string> | undefined,
    when: Date | null,
    source: string,
    site?: string | null,
    linkedLead?: string | null,
  ) => {
    for (const id of matches ?? []) {
      const lead = targets.get(id)!;
      if (result.has(id) || (site && lead.propertyId && site !== lead.propertyId)) continue;
      if (linkedLead && !lead.inquiryId && linkedLead !== id) continue;
      if (when && +when < Date.parse(lead.createdAt) - day) continue;
      result.set(id, 'Check ' + source + (when ? ' · ' + eastern.format(when) : ''));
    }
  };
  const matchContacts = (value: string) => {
    const { emails, phones } = contactsIn(value);
    return [...emails, ...phones].flatMap((key) => [...(byContact.get(key) ?? [])]);
  };
  // Before acceptance the exact site and lead live on the booked call, not
  // necessarily on a project. Reuse that same link for a selected calendar
  // record or consultation so it cannot flag unrelated work for this client.
  type OpportunityLink = {
    id: string;
    customer: string;
    site: string | null;
    lead: string | null;
    appointment: string | null;
    active: boolean;
  };
  const offers = new Map<string, OpportunityLink>();
  const appointments = new Map<string, OpportunityLink>();
  if (ids.length && allowed(p, 'proposals')) {
    const opportunities = await db.execute<OpportunityLink>(sql`
      select o.id, c.customer_id as customer, booking.calendar_id as appointment,
        coalesce(j.property_id, booking.verified_site) as site,
        coalesce(j.lead_id, case when booking.customer_id=c.customer_id then booking.lead_id end) as lead,
        o.deleted_at is null and o.stage in ('discovery','estimating','proposal','on_hold') as active
      from proposals.opportunities o
      join proposals.clients c on c.id=o.client_id and c.tenant_id=o.tenant_id
      left join core.projects j on j.id=o.core_project_id and j.customer_id=c.customer_id
      ${sql.raw(bookedSiteJoin)}
      where c.customer_id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`,`,
      )}) and o.tenant_id=${PROTECH_TENANT}`);
    for (const row of opportunities.rows) {
      offers.set(row.id, row);
      if (row.appointment) appointments.set(row.appointment, row);
    }
  }
  const b = calendarBookings;
  const bookings = await db
    .select({
      id: b.id,
      customerId: b.customerId,
      jobClient: projects.customerId,
      propertyId: projects.propertyId,
      leadId: projects.leadId,
      status: b.status,
      at: b.startsAt,
      description: b.description,
    })
    .from(b)
    .leftJoin(projects, eq(projects.id, b.projectId))
    .where(
      and(
        eq(b.eventType, 'consultation'),
        ne(b.status, 'cancelled'),
        gte(b.startsAt, earliest),
        lte(b.startsAt, latest),
      ),
    )
    .orderBy(b.startsAt, b.id);
  for (const booking of bookings) {
    const client = booking.customerId ?? booking.jobClient;
    const match = client ? byPerson.get(client) : matchContacts(booking.description);
    const source =
      booking.status === 'synced'
        ? 'OS consultation booking'
        : booking.status === 'held'
          ? 'OS consultation hold'
          : 'OS booking error';
    const link = appointments.get(booking.id);
    flag(match, booking.at, source, booking.propertyId ?? link?.site, booking.leadId ?? link?.lead);
  }
  if (allowed(p, 'autosms')) {
    const [settings] = await db
      .select({ calendars: smsSettings.calendarIds, synced: smsSettings.lastSyncAt })
      .from(smsSettings)
      .limit(1);
    if (settings?.synced) {
      const e = smsEvents;
      const rows = await db
        .select({
          id: e.id,
          at: e.eventStart,
          phone: sql<string | null>`coalesce(${e.phoneNormalized},${e.phone})`,
          description: e.rawDescription,
          person: inquiryVisitLinks.customerId,
          inquiry: inquiryVisitLinks.inquiryId,
        })
        .from(e)
        .leftJoin(
          inquiryVisitLinks,
          and(eq(inquiryVisitLinks.eventId, e.id), eq(inquiryVisitLinks.environment, environment())),
        )
        .where(
          and(
            sql`${e.calendarEventId} is not null`,
            settings.calendars?.length ? inArray(e.calendarId, settings.calendars) : undefined,
            sql`(${e.eventType}='consultation' or ${e.rawTitle} ~* '\\mconsult(ation)?\\M')`,
            notInArray(e.status, ['reschedule_requested', 'skipped', 'error']),
            gte(e.eventStart, earliest),
            lte(e.eventStart, latest),
          ),
        )
        .orderBy(e.eventStart, e.id);
      for (const r of rows) {
        if (r.person) flag(byPerson.get(r.person), r.at, 'calendar attendee');
        if (r.inquiry) flag(byInquiry.get(r.inquiry), r.at, 'calendar attendee');
        flag(byContact.get(normPhone(r.phone) ?? ''), r.at, 'synced consultation');
        flag(matchContacts(r.description ?? ''), r.at, 'synced consultation');
      }
    }
  }
  if (ids.length && allowed(p, 'proposals')) {
    const c = consultations;
    const records = await db
      .select({ customerId: c.customerId, at: c.recordedAt, opportunityId: c.opportunityId })
      .from(c)
      .where(and(inArray(c.customerId, ids), gte(c.recordedAt, earliest), lte(c.recordedAt, latest)))
      .orderBy(c.recordedAt, c.id);
    for (const record of records) {
      if (!record.customerId) continue;
      const linked = record.opportunityId ? offers.get(record.opportunityId) : undefined;
      const link = linked?.customer === record.customerId ? linked : undefined;
      flag(byPerson.get(record.customerId), record.at, 'consultation recording', link?.site, link?.lead);
    }
    for (const offer of offers.values()) {
      if (offer.active) flag(byPerson.get(offer.customer), null, 'open opportunity', offer.site, offer.lead);
    }
  }
  return result;
}

export async function inquiryAppointment(
  db: Db,
  p: Principal | null,
  row: InquiryRow,
  customerId?: string,
  propertyId?: string,
) {
  const checks = await appointmentChecks(db, p, [
    {
      id: row.id,
      inquiryId: row.id,
      customerId: customerId ?? row.customerId,
      propertyId: propertyId ?? null,
      createdAt: row.receivedAt.toISOString(),
      phone: row.facts.phone,
      email: row.facts.email,
    },
  ]);
  return checks.get(row.id) ?? null;
}
