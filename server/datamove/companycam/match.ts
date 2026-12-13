// Which ProTech OS customer (and job) a CompanyCam project's photos belong to (CCM-020..CCM-026). By the site
// address first, then the project's name (a job's or a customer's), then the project's contact (email, phone) with
// the CRM matcher (server/crm/matching.ts: the same address, name and phone normalisation as every other import).
// One clear answer links; none or several go to Ben's review list. Read-only: nothing is written here.
import { sql } from 'drizzle-orm';
import type { Db } from '../../db';
import { addressKey, matchCustomer, normName } from '../../crm/matching';
import type { CcAddress } from './client';

export interface ProjectFacts {
  name: string;
  address: CcAddress | null;
  contact: { name?: string | null; email?: string | null; phone?: string | null } | null;
}

export type ProjectMatch =
  | { status: 'matched'; customerId: string; jobId: string | null; method: 'address' | 'job_name' | 'name' | 'contact' }
  | { status: 'several' | 'none'; candidates: Array<{ customerId: string; jobId?: string | null }>; method: string | null };

interface PropRow { customerId: string; propertyId: string; key: string; zip: string; city: string }
interface JobRow { id: string; customerId: string; propertyId: string | null; name: string; number: string | null }

/** Words a CompanyCam project name often adds to a customer's name ("Smith Residence", "Acme Dental - Install"). */
const NOISE = new Set(['residence', 'res', 'house', 'home', 'project', 'job', 'install', 'installation', 'remodel', 'renovation', 'reno', 'the', 'new', 'construction', 'build', 'phase', 'av', 'audio', 'video', 'office', 'condo']);

export function strippedName(n: string | null | undefined): string | null {
  const base = normName((n ?? '').split(/\s[-–—|:]\s/)[0]);
  if (!base) return null;
  const words = base.split(' ').filter((w) => !NOISE.has(w) && !/^\d+$/.test(w));
  return words.length ? words.join(' ') : null;
}

const zip5 = (z?: string | null) => (z ?? '').replace(/\D/g, '').slice(0, 5);
const low = (s?: string | null) => (s ?? '').trim().toLowerCase();

/** Everything matching needs, read once per call (a few thousand rows at most). */
export class MatchIndex {
  private constructor(
    private props: Map<string, PropRow[]>,
    private customerNames: Map<string, string[]>,
    private lastNames: Map<string, string[]>,
    private jobsByName: Map<string, JobRow[]>,
    private jobsByCustomer: Map<string, JobRow[]>,
  ) {}

  static async load(db: Db): Promise<MatchIndex> {
    const [propRows, custRows, jobRows] = await Promise.all([
      db.execute<{ customer_id: string; id: string; address1: string; postal_code: string | null; city: string | null }>(sql`
        select p.customer_id, p.id, p.address1, p.postal_code, p.city from core.properties p join core.customers c on c.id = p.customer_id
        where c.merged_into_id is null and c.removed_at is null`),
      db.execute<{ id: string; display_name: string; company_name: string | null; last_name: string | null }>(sql`
        select id, display_name, company_name, last_name from core.customers where merged_into_id is null and removed_at is null`),
      db.execute<{ id: string; customer_id: string; property_id: string | null; name: string; number: string | null }>(sql`
        select j.id, j.customer_id, j.property_id, j.name, j.number from core.projects j join core.customers c on c.id = j.customer_id
        where c.merged_into_id is null and c.removed_at is null`),
    ]);
    const push = <K, V>(m: Map<K, V[]>, k: K | null, v: V) => {
      if (k === null || k === '') return;
      const list = m.get(k) ?? [];
      list.push(v);
      m.set(k, list);
    };
    const props = new Map<string, PropRow[]>();
    for (const r of propRows.rows) {
      push(props, addressKey(r.address1), { customerId: r.customer_id, propertyId: r.id, key: addressKey(r.address1)!, zip: zip5(r.postal_code), city: low(r.city) });
    }
    const customerNames = new Map<string, string[]>();
    const lastNames = new Map<string, string[]>();
    for (const r of custRows.rows) {
      for (const n of new Set([normName(r.display_name), normName(r.company_name)])) push(customerNames, n, r.id);
      push(lastNames, normName(r.last_name), r.id);
    }
    const jobsByName = new Map<string, JobRow[]>();
    const jobsByCustomer = new Map<string, JobRow[]>();
    for (const r of jobRows.rows) {
      const job = { id: r.id, customerId: r.customer_id, propertyId: r.property_id, name: r.name, number: r.number };
      push(jobsByName, normName(r.name), job);
      push(jobsByCustomer, r.customer_id, job);
    }
    return new MatchIndex(props, customerNames, lastNames, jobsByName, jobsByCustomer);
  }

  /** The job for a customer when one is clear: the only job at the address, else the one named like the project. */
  private jobFor(customerId: string, propertyIds: string[], projectName: string): string | null {
    const jobs = this.jobsByCustomer.get(customerId) ?? [];
    const name = normName(projectName);
    const named = jobs.filter((j) => name && (normName(j.name) === name || (j.number && normName(j.number) === name)));
    const atAddress = jobs.filter((j) => j.propertyId && propertyIds.includes(j.propertyId));
    if (atAddress.length === 1) return atAddress[0]!.id;
    const both = atAddress.filter((j) => named.includes(j));
    if (both.length === 1) return both[0]!.id;
    if (named.length === 1) return named[0]!.id;
    return null; // several jobs, or one elsewhere: the photos go on the customer

  }

  async match(db: Db, p: ProjectFacts): Promise<ProjectMatch> {
    // 1. Address: house number + street, narrowed by ZIP (or town) when that leaves someone.
    const key = addressKey(p.address?.street_address_1);
    if (key) {
      let hits = this.props.get(key) ?? [];
      const zip = zip5(p.address?.postal_code);
      const city = low(p.address?.city);
      const byZip = zip ? hits.filter((h) => h.zip === zip) : [];
      const byCity = city ? hits.filter((h) => h.city === city) : [];
      if (byZip.length) hits = byZip;
      else if (byCity.length) hits = byCity;
      const customersAt = [...new Set(hits.map((h) => h.customerId))];
      if (customersAt.length === 1) {
        const c = customersAt[0]!;
        return { status: 'matched', customerId: c, jobId: this.jobFor(c, hits.map((h) => h.propertyId), p.name), method: 'address' };
      }
      if (customersAt.length > 1) {
        // The project's name can settle which of the customers at the address it is.
        const named = customersAt.filter((c) => this.namedCustomers(p.name).includes(c));
        if (named.length === 1) {
          const c = named[0]!;
          return { status: 'matched', customerId: c, jobId: this.jobFor(c, hits.filter((h) => h.customerId === c).map((h) => h.propertyId), p.name), method: 'address' };
        }
        return { status: 'several', candidates: customersAt.map((customerId) => ({ customerId })), method: 'address' };
      }
    }
    // 2. Name: a job with exactly this name, else a customer with this name (with or without "Residence" etc.).
    const n = normName(p.name);
    const jobs = n ? this.jobsByName.get(n) ?? [] : [];
    if (jobs.length === 1) return { status: 'matched', customerId: jobs[0]!.customerId, jobId: jobs[0]!.id, method: 'job_name' };
    const named = this.namedCustomers(p.name);
    if (named.length === 1) return { status: 'matched', customerId: named[0]!, jobId: this.jobFor(named[0]!, [], p.name), method: 'name' };
    if (jobs.length > 1) return { status: 'several', candidates: jobs.map((j) => ({ customerId: j.customerId, jobId: j.id })), method: 'job_name' };
    if (named.length > 1) return { status: 'several', candidates: named.map((customerId) => ({ customerId })), method: 'name' };
    // 3. The project's contact: email, then phone, then name + address (the CRM matcher).
    const c = p.contact;
    if (c && (c.email || c.phone)) {
      const m = await matchCustomer(db, { email: c.email, phone: c.phone, name: c.name, address1: p.address?.street_address_1 });
      if (m.status === 'matched') return { status: 'matched', customerId: m.customerId, jobId: this.jobFor(m.customerId, [], p.name), method: 'contact' };
      if (m.status === 'several') return { status: 'several', candidates: m.candidateIds.map((customerId) => ({ customerId })), method: 'contact' };
    }
    // Suggestions only: a customer whose last name is the project's one remaining word ("Smith Residence").
    const s = strippedName(p.name);
    const suggestions = s && !s.includes(' ') ? this.lastNames.get(s) ?? [] : [];
    return { status: 'none', candidates: suggestions.slice(0, 10).map((customerId) => ({ customerId })), method: null };
  }

  private namedCustomers(name: string): string[] {
    const ids = new Set<string>();
    for (const n of [normName(name), strippedName(name)]) for (const id of (n ? this.customerNames.get(n) ?? [] : [])) ids.add(id);
    return [...ids];
  }
}
