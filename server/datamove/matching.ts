// People and customers: source rows point at the old app's own users and clients. People are matched
// to ProTech OS users by lowercased email; customers through the CRM matching (server/crm/matching.ts,
// the same as the Phase 2 imports). Every miss is collected for the unmatched lists on the Data move page.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { datamoveUnmatched, users } from '@shared/schema';
import type { Db } from '../db';
import { matchCustomer, normEmail, type MatchInput } from '../crm/matching';
import type { CustomerInfo, PersonInfo } from './types';
import { ident, qualified, type SourceDb } from './source';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** ProTech OS users by lowercased email (inactive users too: they own past records). */
export async function loadPeople(db: Db): Promise<Map<string, string>> {
  const rows = await db.select({ id: users.id, email: users.email }).from(users);
  return new Map(rows.map((r) => [normEmail(r.email)!, r.id]));
}

export interface SourceUser {
  email: string | null;
  name: string;
}

/**
 * Reads an app's own users table (id → email and name) for people matching. The columns must exist;
 * a missing one fails clearly instead of matching nobody.
 */
export async function loadSourceUsers(
  source: SourceDb,
  opts: { table: string; schema?: string; id: string; email: string; name: string[] },
): Promise<Map<string, SourceUser>> {
  const have = await source.columns(opts.table, opts.schema);
  if (!have.length) throw new Error(`The source has no ${opts.table} table, which the copy reads to match people.`);
  const missing = [opts.id, opts.email, ...opts.name].filter((c) => !have.includes(c));
  if (missing.length) throw new Error(`The source ${opts.table} table is missing column(s) ${missing.join(', ')} that the copy reads to match people.`);
  const cols = [opts.id, opts.email, ...opts.name].map(ident).join(', ');
  const rows = await source.query(`select ${cols} from ${qualified(opts.schema ?? 'public', opts.table)}`);
  return new Map(
    rows.map((r) => [
      String(r[opts.id]),
      { email: (r[opts.email] as string | null) ?? null, name: opts.name.map((c) => String(r[c] ?? '').trim()).filter(Boolean).join(' ') },
    ]),
  );
}

interface Pending {
  label: string;
  rows: number;
  what: Record<string, number>;
  examples: string[];
  extra?: Record<string, unknown>;
}

/** Collects misses during one batch; flush() writes them in the batch's transaction. */
export class Matcher {
  private pending = { person: new Map<string, Pending>(), customer: new Map<string, Pending>() };
  private customerCache = new Map<string, Awaited<ReturnType<typeof matchCustomer>>>();

  constructor(private db: Db, private people: Map<string, string>) {}

  person(email: string | null | undefined, info: PersonInfo): string | null {
    const key = normEmail(email);
    const id = key ? this.people.get(key) : undefined;
    if (id) return id;
    this.note('person', key ?? `(no email) ${info.name || info.ref || 'unknown'}`.toLowerCase(), info.name || key || 'No email', info.what, info.ref);
    return null;
  }

  lookup(email: string | null | undefined): string | null {
    const key = normEmail(email);
    return (key && this.people.get(key)) || null;
  }

  async customer(input: MatchInput, info: CustomerInfo): Promise<string | null> {
    const cacheKey = JSON.stringify(input);
    let m = this.customerCache.get(cacheKey);
    if (!m) {
      m = await matchCustomer(this.db, input);
      this.customerCache.set(cacheKey, m);
    }
    if (m.status === 'matched') return m.customerId;
    this.note('customer', info.key, info.label, info.what, info.ref, {
      reason: m.status === 'several' ? `several customers match by ${m.method}` : 'no customer matches',
      ...(m.status === 'several' ? { candidates: m.candidateIds } : {}),
      input,
    });
    return null;
  }

  private note(kind: 'person' | 'customer', key: string, label: string, what: string, ref?: string, extra?: Record<string, unknown>) {
    const p = this.pending[kind].get(key) ?? { label, rows: 0, what: {}, examples: [], extra };
    p.rows++;
    p.what[what] = (p.what[what] ?? 0) + 1;
    if (ref && p.examples.length < 5) p.examples.push(ref);
    this.pending[kind].set(key, p);
  }

  async flush(tx: Tx, runId: number) {
    for (const kind of ['person', 'customer'] as const) {
      const entries = [...this.pending[kind]];
      if (!entries.length) continue;
      const existing = await tx
        .select()
        .from(datamoveUnmatched)
        .where(and(eq(datamoveUnmatched.runId, runId), eq(datamoveUnmatched.kind, kind), inArray(datamoveUnmatched.key, entries.map(([k]) => k))));
      const byKey = new Map(existing.map((e) => [e.key, e]));
      for (const [key, p] of entries) {
        const before = byKey.get(key);
        const d = (before?.details ?? {}) as { what?: Record<string, number>; examples?: string[] };
        const what = { ...(d.what ?? {}) };
        for (const [w, n] of Object.entries(p.what)) what[w] = (what[w] ?? 0) + n;
        const examples = [...(d.examples ?? []), ...p.examples].slice(0, 5);
        const details = { ...(before?.details ?? {}), ...(p.extra ?? {}), what, examples };
        await tx
          .insert(datamoveUnmatched)
          .values({ runId, kind, key, label: p.label, rows: p.rows, details })
          .onConflictDoUpdate({
            target: [datamoveUnmatched.runId, datamoveUnmatched.kind, datamoveUnmatched.key],
            set: { rows: sql`${datamoveUnmatched.rows} + ${p.rows}`, details },
          });
      }
      this.pending[kind].clear();
    }
  }

  /** Drops what a failed batch collected (its transaction rolled back). */
  reset() {
    this.pending.person.clear();
    this.pending.customer.clear();
  }
}
