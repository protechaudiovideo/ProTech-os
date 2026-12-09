// Customer matching (plan §3): records from other sources are matched to ProTech OS customers
// by email, then phone, then name + address. One clear match links; none or several go to the
// review list for Ben. Used by the timeline import now and by the data move in Phase 6.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';

export interface MatchInput {
  email?: string | null;
  phone?: string | null;
  name?: string | null;
  address1?: string | null;
}

export type MatchResult =
  | { status: 'matched'; customerId: string; method: 'email' | 'phone' | 'name_address' }
  | { status: 'several'; candidateIds: string[]; method: 'email' | 'phone' | 'name_address' }
  | { status: 'none' };

export const normEmail = (e?: string | null) => (e ?? '').trim().toLowerCase() || null;

/** Last 10 digits, so "+1 (267) 555-0100" and "267.555.0100" compare equal. */
export function normPhone(p?: string | null): string | null {
  const digits = (p ?? '').replace(/\D/g, '');
  return digits.length >= 7 ? digits.slice(-10) : null;
}

export function normName(n?: string | null): string | null {
  const s = (n ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s || null;
}

const ABBREV: Record<string, string> = {
  street: 'st', avenue: 'ave', road: 'rd', drive: 'dr', lane: 'ln', court: 'ct', boulevard: 'blvd', place: 'pl',
  terrace: 'ter', circle: 'cir', parkway: 'pkwy', highway: 'hwy', north: 'n', south: 's', east: 'e', west: 'w',
};

export function normAddress(a?: string | null): string | null {
  const s = (a ?? '').toLowerCase().replace(/[.,#]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.split(' ').map((w) => ABBREV[w] ?? w).join(' ');
}

// The same normalization in SQL, so the database does the comparing.
const SQL_PHONE = (col: unknown) => sql`right(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g'), 10)`;

export async function matchCustomer(db: Db, input: MatchInput): Promise<MatchResult> {
  const email = normEmail(input.email);
  if (email) {
    const ids = await ids_(db, sql`
      select id from core.customers where lower(email) = ${email} or lower(secondary_email) = ${email}
      union select customer_id from core.contacts where lower(email) = ${email}`);
    const r = decide(ids, 'email');
    if (r) return r;
  }
  const phone = normPhone(input.phone);
  if (phone) {
    const ids = await ids_(db, sql`
      select id from core.customers where ${SQL_PHONE(sql.raw('phone'))} = ${phone} or ${SQL_PHONE(sql.raw('mobile'))} = ${phone}
      union select customer_id from core.contacts where ${SQL_PHONE(sql.raw('phone'))} = ${phone} or ${SQL_PHONE(sql.raw('mobile'))} = ${phone}`);
    const r = decide(ids, 'phone');
    if (r) return r;
  }
  const name = normName(input.name);
  const address = normAddress(input.address1);
  if (name && address) {
    const rows = await db.execute<{ id: string; display_name: string; address1: string }>(sql`
      select c.id, c.display_name, p.address1 from core.customers c join core.properties p on p.customer_id = c.id`);
    const ids = [...new Set(rows.rows.filter((r) => normName(r.display_name) === name && normAddress(r.address1) === address).map((r) => r.id))];
    const r = decide(ids, 'name_address');
    if (r) return r;
  }
  return { status: 'none' };
}

async function ids_(db: Db, query: ReturnType<typeof sql>): Promise<string[]> {
  const res = await db.execute<{ id: string }>(query);
  return [...new Set(res.rows.map((r) => r.id ?? (r as unknown as { customer_id: string }).customer_id))];
}

function decide(ids: string[], method: 'email' | 'phone' | 'name_address'): MatchResult | null {
  if (ids.length === 1) return { status: 'matched', customerId: ids[0]!, method };
  if (ids.length > 1) return { status: 'several', candidateIds: ids, method };
  return null;
}
