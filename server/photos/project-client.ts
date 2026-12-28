import { and, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { contacts, customers, properties } from '@shared/schema';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { createCustomer, customerInput } from '../crm/customer-actions';
import { propertyInput } from '../crm/customer-records';
import { addressKey, matchCustomer, normAddress, normEmail, normName, normPhone } from '../crm/matching';
import { visibleCustomer } from '../crm/visible';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, uuidParam } from '../lib/http';
import { photoAddress } from './address';
import { canTakePhotos } from './service';

export const projectSearch = z.strictObject({
  displayName: z.string().trim().max(200).optional(),
  address1: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(40).optional(),
  postalCode: z.string().trim().max(20).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().max(254).optional(),
});
const maxMatches = 12;
export const projectClient = projectSearch.extend({
  displayName: customerInput.shape.displayName, address1: propertyInput.shape.address1,
  requestId: uuidParam, reviewedIds: z.array(uuidParam).max(maxMatches).optional(),
});

export const canSearchClients = (p: Principal) => canTakePhotos(p) && hasScope(p, 'crm', 'view');
export const canCreateClient = (p: Principal) => canSearchClients(p) && atLeast(p.access.crm ?? 'none', 'edit') && hasScope(p, 'crm', 'edit');

type Search = z.infer<typeof projectSearch>;
type Site = Pick<typeof properties.$inferSelect, 'address1' | 'address2' | 'city' | 'state' | 'postalCode'>;
type Reason = 'phone' | 'email' | 'name' | 'address' | 'similar';
type Match = { id: string; displayName: string; address: string | null; reason: Reason; blocking: boolean };

const words = (value?: string | null) => {
  const plain = (value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’]/g, '');
  return normName(plain) ?? plain.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
};
const compact = (value: string) => value.replaceAll(' ', '');

// Same house, different apartment or conflicting locality is a review hint, not a reason to link people.
function sameSite(input: Search, site: Site) {
  const street = normAddress(input.address1);
  if (!street || !addressKey(street)) return false;
  if (street !== normAddress(site.address1) && street !== normAddress([site.address1, site.address2].filter(Boolean).join(' '))) return false;
  if (input.state?.length === 2 && site.state?.length === 2 && words(input.state) !== words(site.state)) return false;
  if (input.postalCode && site.postalCode) return input.postalCode.slice(0, 5) === site.postalCode.slice(0, 5);
  return !input.city || !site.city || words(input.city) === words(site.city);
}

function similarName(name: string, candidate: string) {
  const tokens = name.split(' ');
  const surname = tokens.at(-1)!;
  return compact(candidate).includes(compact(name)) ||
    (tokens.length > 1 && surname.length >= 3 && candidate.startsWith(name[0]!) && candidate.endsWith(' ' + surname));
}

async function findMatches(db: Db, input: Search): Promise<Match[]> {
  const name = words(input.displayName);
  const house = addressKey(input.address1);
  const exact = new Map<string, Reason>();
  // Check both independently: the phone and email can point to different people.
  for (const key of ['phone', 'email'] as const) {
    if (!input[key]) continue;
    const match = await matchCustomer(db, { [key]: input[key] });
    if (match.status === 'matched') exact.set(match.customerId, key);
    if (match.status === 'several') for (const id of match.candidateIds) exact.set(id, key);
  }

  // Narrow the database read before applying the CRM normalizers. Don't limit until
  // all strong matches have been checked, even when many people have the same surname.
  const filters: SQL[] = [];
  if (exact.size) filters.push(inArray(customers.id, [...exact.keys()]));
  if (house) filters.push(inArray(customers.id, db.select({ id: properties.customerId }).from(properties)
    .where(ilike(properties.address1, '%' + house.split(' ')[0]!.replace(/[%_\\]/g, '\\$&') + '%'))));
  if (name) {
    const fragment = name.split(' ').at(-1)!.replace(/[^a-z0-9]/g, '').slice(0, 4);
    // Fold accents and punctuation (e.g. O'Neil / Oneil) before shortlisting.
    const includes = (field: SQL) => sql`regexp_replace(lower(normalize(${field}, NFKD)), '[^a-z0-9]', '', 'g') like ${'%' + fragment + '%'}`;
    filters.push(includes(sql`concat_ws(' ', ${customers.displayName}, ${customers.companyName}, ${customers.firstName}, ${customers.lastName})`),
      inArray(customers.id, db.select({ id: contacts.customerId }).from(contacts).where(includes(sql`${contacts.name}`))));
  }
  if (!filters.length) return [];
  const rows = await db.select({
    id: customers.id, displayName: customers.displayName, company: customers.companyName,
    first: customers.firstName, last: customers.lastName,
    people: sql<string[]>`array(select name from core.contacts where customer_id = "customers"."id")`,
    sites: sql<Site[]>`coalesce((select json_agg(json_build_object('address1', address1, 'address2', address2, 'city', city,
        'state', state, 'postalCode', postal_code) order by is_billing, created_at, id) from core.properties
        where customer_id = "customers"."id"), '[]')`,
  }).from(customers).where(and(visibleCustomer(), or(...filters)));
  const matches: Match[] = [];
  for (const row of rows) {
    const names = [row.displayName, row.company, [row.first, row.last].filter(Boolean).join(' '), ...row.people].map(words).filter(Boolean);
    const same = row.sites.find(site => sameSite(input, site));
    const nearby = house && row.sites.find(site => addressKey(site.address1) === house);
    const reason = exact.get(row.id) ?? (same ? 'address' :
      name && names.some(other => compact(name) === compact(other)) ? 'name' :
      nearby || (name && names.some(other => similarName(name, other))) ? 'similar' : null);
    if (!reason) continue;
    const address = photoAddress(same || nearby || row.sites[0])?.replace('\n', ', ') ?? null;
    matches.push({ id: row.id, displayName: row.displayName, address, reason, blocking: reason !== 'similar' });
  }
  return matches.sort((a, b) => Number(b.blocking) - Number(a.blocking) ||
    a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id)).slice(0, maxMatches);
}

export async function projectMatches(db: Db, p: Principal, input: Search) {
  if (!canSearchClients(p)) throw forbidden();
  return { matches: await findMatches(db, input), canCreate: canCreateClient(p) };
}

export async function createProjectClient(db: Db, req: Request, input: z.infer<typeof projectClient>) {
  if (!canCreateClient(currentPrincipal(req))) throw forbidden('Creating a new client requires Clients edit access.');
  const { displayName, phone, email, address1, city, state, postalCode, reviewedIds, requestId } = input;
  const customer = customerInput.safeParse({ displayName, phone, email });
  if (!customer.success || !words(displayName) || (phone && !normPhone(phone))) throw badRequest('Check the client name, email and phone.');
  const property = propertyInput.parse({ address1, city, state, postalCode });
  if (!photoAddress(property)) throw badRequest('Enter the street address for the project.');
  return db.transaction(async tx => {
    // Share the contact locks used by CRM leads and inbound inquiries. Serialize
    // photo signups through the final read and insert, including those without contact details.
    for (const key of [normPhone(phone), normEmail(email)].filter(Boolean).sort()) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'crm.contact:' + key}, 0))`);
    }
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('photos:project-client'))`);
    const matches = await findMatches(tx, input);
    if (matches.some(m => m.blocking)) throw conflict('A client matches those details. Choose an existing client or correct the details.', 'duplicate_client');
    if (matches.some(m => !reviewedIds?.includes(m.id))) throw conflict('Review the possible matches before creating a client.', 'review_matches');
    const { id, displayName: name } = await createCustomer(tx, req, { ...customer.data, property }, requestId);
    return { id, displayName: name };
  });
}
