import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  contacts,
  customers,
  leads,
  projects,
  properties,
  salesInquiries,
  serviceSites,
  type InquiryRow,
} from '@shared/schema';
import type { InquiryCandidate, InquiryFacts } from '@shared/inquiries';
import type { Db } from '../../db';
import {
  matchCustomer,
  normAddress,
  normName,
  normPhone,
  sameAddressCustomers,
  sameNameCustomers,
  type MatchResult,
} from '../matching';
import { directoryClient, visibleCustomer } from '../visible';
import { conflictingSites, conflictingWork, multipleSites, requestEvidence, writtenSites } from './evidence';

const ids = (m: MatchResult) =>
  m.status === 'matched' ? [m.customerId] : m.status === 'several' ? m.candidateIds : [];
const unique = (values: string[]) => [...new Set(values)].sort();
export const usPhone = (phone?: string) =>
  /^(1?\d{10})$/.test(phone?.replace(/\D/g, '') ?? '') ? normPhone(phone) : null;

// Never let an email hit short-circuit a conflicting phone hit. A shared street
// or name is a suggestion only. Contacts stay attached to the original client.
export async function identify(db: Db, f: InquiryFacts) {
  const email = await matchCustomer(db, { email: f.email });
  const phone = await matchCustomer(db, { phone: usPhone(f.phone) });
  const exact = unique([...ids(email), ...ids(phone)]);
  const hints = exact.length
    ? []
    : unique([...(await sameNameCustomers(db, f.name)), ...(await sameAddressCustomers(db, f.address1))]);
  return {
    exact,
    identifiers: [ids(email), ids(phone)].filter((matches) => matches.length),
    candidates: exact.length ? exact : hints,
    unknownPhone: !!f.phone && phone.status === 'none',
    unknownEmail: !!f.email && email.status === 'none',
  };
}

type Property = typeof properties.$inferSelect;
export function sameSite(p: Property, f: InquiryFacts) {
  return (
    normAddress(p.address1) === normAddress(f.address1) &&
    normAddress(p.address2) === normAddress(f.address2) &&
    (['city', 'state', 'postalCode'] as const).every(
      (key) => !p[key] || !f[key] || normAddress(p[key]) === normAddress(f[key]),
    )
  );
}

export async function candidates(db: Db, customerIds: string[]) {
  if (!customerIds.length) return [];
  const ids = unique(customerIds);
  const people = await db
    .select({
      id: customers.id,
      name: customers.displayName,
      phone: sql<string | null>`coalesce(${customers.mobile},${customers.phone})`,
      email: customers.email,
      client: directoryClient(),
      active: customers.isActive,
    })
    .from(customers)
    .where(and(inArray(customers.id, ids), visibleCustomer()))
    .orderBy(asc(customers.id));
  const sites = await db
    .select()
    .from(properties)
    .where(and(inArray(properties.customerId, ids), eq(properties.isBilling, false)))
    .orderBy(asc(properties.id));
  const open = await db
    .select({
      id: leads.id,
      title: leads.title,
      propertyId: leads.propertyId,
      stage: leads.stage,
      customerId: leads.customerId,
      createdAt: leads.createdAt,
      updatedAt: leads.updatedAt,
    })
    .from(leads)
    .where(and(inArray(leads.customerId, ids), eq(leads.status, 'open')))
    .orderBy(asc(leads.id));
  const jobs = await db
    .select({
      id: projects.id,
      title: projects.name,
      number: projects.number,
      propertyId: projects.propertyId,
      customerId: projects.customerId,
      leadId: projects.leadId,
    })
    .from(projects)
    .where(and(inArray(projects.customerId, ids), eq(projects.status, 'active')))
    .orderBy(asc(projects.id));
  const service = await db
    .select({ id: serviceSites.id, propertyId: serviceSites.propertyId, customerId: serviceSites.customerId })
    .from(serviceSites)
    .where(and(inArray(serviceSites.customerId, ids), isNull(serviceSites.archivedAt)))
    .orderBy(asc(serviceSites.id));
  return people.map((person) => ({
    ...person,
    sites: sites.filter((site) => site.customerId === person.id),
    leads: open.filter((lead) => lead.customerId === person.id),
    projects: jobs.filter((job) => job.customerId === person.id),
    service: service.filter((site) => site.customerId === person.id),
  }));
}
export type Candidate = Awaited<ReturnType<typeof candidates>>[number];
export const publicCandidate = (c: Candidate): InquiryCandidate => ({
  id: c.id,
  name: c.name,
  phone: c.phone,
  email: c.email,
  properties: c.sites.map((p) => ({
    id: p.id,
    address: [p.address1, p.address2, p.city, p.state, p.postalCode].filter(Boolean).join(', '),
  })),
  projects: c.projects.map(({ id, title, number, propertyId }) => ({ id, title, number, propertyId })),
  leads: c.leads.map(({ id, title, propertyId }) => ({ id, title, propertyId })),
});

type Plan =
  | { state: 'review'; reason: string }
  | { state: 'new'; customerId?: string; propertyId?: string }
  | { state: 'attach'; customerId: string; leadId: string; propertyId?: string }
  | { state: 'service'; customerId: string; propertyId?: string };
const review = (reason: string): Plan => ({ state: 'review', reason });
export const noMatch = 'Check who called and what they need.';
export const contactConflict = 'Check the contact. More than one person may match.';
const siteConflict = 'Confirm which property this is for.';
const workConflict = 'Confirm whether this is the same project.';

async function knownName(db: Db, c: Candidate, name?: string) {
  const value = normName(name);
  if (!name) return true;
  if (!value) return false;
  if (value === normName(c.name)) return true;
  const others = await db.select({ name: contacts.name }).from(contacts).where(eq(contacts.customerId, c.id));
  return others.some((o) => normName(o.name) === value);
}

export async function propose(db: Db, row: InquiryRow, canService: boolean): Promise<Plan> {
  const f = row.facts;
  const { service, newWork, separate, unclear } = requestEvidence(f);
  const sales = newWork || row.channel === 'website' || row.channel === 'email';
  if (unclear) return review('Confirm whether this is new work or service.');
  if (f.phone && !usPhone(f.phone)) return review('Check the full telephone number.');
  if (!f.email && !f.phone) return review('Find a phone number or email in the original request.');
  const mentioned = writtenSites(f);
  if (multipleSites(f, mentioned))
    return review('This request may cover more than one property. Confirm the contact and site.');
  const match = await identify(db, f);
  if (match.exact.length > 1 || (!match.exact.length && match.candidates.length)) return review(contactConflict);
  if (!match.exact.length) {
    if (service) return review('Confirm the client for this service request.');
    return sales
      ? { state: 'new' }
      : review(row.channel === 'missed_call' ? noMatch : 'Check whether this is new work or service.');
  }
  const [c] = await candidates(db, match.exact);
  if (!c?.active) return review('Check the client record before filing.');
  if ((match.unknownPhone && c.phone) || (match.unknownEmail && c.email)) {
    return review('Confirm the new contact details before linking this request.');
  }
  if (separate && !f.projectRef) return review('Confirm the property and the separate project.');
  if (service && f.intent !== 'service' && newWork) {
    return review('Check whether this request includes both new work and service.');
  }
  const matchingSites = f.address1 ? c.sites.filter((s) => sameSite(s, f)) : c.sites;
  if (matchingSites.length > 1 || (c.sites.length && !matchingSites.length)) return review(siteConflict);
  const site = matchingSites[0];
  if (site && conflictingSites(mentioned, { address1: site.address1, address2: site.address2 ?? undefined }))
    return review(siteConflict);
  if (f.postalCode && site?.postalCode && normAddress(f.postalCode) !== normAddress(site.postalCode))
    return review(siteConflict);
  if (f.address1 && !site && (c.client || c.leads.length)) return review(siteConflict);
  const propertyId = site?.id;
  if (service) {
    if (!canService || !c.client) return review('Confirm the client and route to Service.');
    if (match.unknownPhone || match.unknownEmail || !(await knownName(db, c, f.name))) return review(contactConflict);
    if (c.service.length > 1 && c.service.filter((s) => s.propertyId === propertyId).length !== 1)
      return review(siteConflict);
    return { state: 'service', customerId: c.id, propertyId };
  }
  const open = c.leads.filter((l) => !l.propertyId || !propertyId || l.propertyId === propertyId);
  const active = c.projects.filter((job) => !job.propertyId || !propertyId || job.propertyId === propertyId);
  if (active.length) {
    if (
      active.some(
        (job) =>
          (f.projectRef && [job.number, job.id].includes(f.projectRef)) ||
          (f.work && normName(job.title) === normName(f.work)),
      )
    ) {
      return review('This may belong to an active project. Check the job before starting a lead.');
    }
    if (!f.projectRef && !newWork) {
      return review('Check whether this is about an active project or new work.');
    }
  }
  if (!open.length) {
    if (!sales || (c.client && row.channel !== 'website' && !newWork)) {
      return review('Check whether this client needs service or new work.');
    }
    return { state: 'new', customerId: c.id, propertyId };
  }
  const history = await db
    .select({
      leadId: salesInquiries.leadId,
      channel: salesInquiries.channel,
      facts: salesInquiries.facts,
      at: salesInquiries.receivedAt,
    })
    .from(salesInquiries)
    .where(
      inArray(
        salesInquiries.leadId,
        open.map((l) => l.id),
      ),
    );
  const work = open.filter((lead) => {
    const evidence = history.filter((h) => h.leadId === lead.id);
    const refs = evidence.flatMap((h) => (h.facts.projectRef ? [h.facts.projectRef] : []));
    if (f.postalCode && evidence.some((h) => h.facts.postalCode && h.facts.postalCode !== f.postalCode)) return false;
    if (evidence.some((h) => conflictingSites(mentioned, h.facts))) return false;
    if (f.projectRef) return refs.includes(f.projectRef);
    if (conflictingWork(row, lead.title, evidence)) return false;
    if (f.work && normName(f.work) !== normName(lead.title)) return false;
    if (f.work && normName(f.work) === normName(lead.title)) return true;
    // An unqualified contact can corroborate one recent initial inquiry. A
    // booked opportunity, old lead or competing job needs a person to decide.
    return (
      open.length === 1 &&
      lead.stage === 'lead' &&
      Math.abs(+row.receivedAt - Math.max(+lead.createdAt, ...evidence.map((h) => +h.at))) <= 14 * 86_400_000
    );
  });
  if (
    !work.length &&
    sales &&
    f.projectRef &&
    open.every((l) =>
      history.some((h) => h.leadId === l.id && h.facts.projectRef && h.facts.projectRef !== f.projectRef),
    )
  ) {
    return { state: 'new', customerId: c.id, propertyId };
  }
  if (work.length !== 1) return review(workConflict);
  return { state: 'attach', customerId: c.id, leadId: work[0].id, propertyId };
}
