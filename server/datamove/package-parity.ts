// Read-only overlap check. Neither database receives tracking numbers from the other.
// Matching proves record coverage only, not independent discovery or push delivery.
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { Db } from '../db';
import { withSource } from './freshness';

type Parcel = { fingerprint: string; delivered: boolean };
export type PackageParity = {
  status: 'checked' | 'unavailable' | 'not-configured' | 'over-limit';
  source: number;
  matched: number;
  missing: number;
  deliveryGaps: number;
  osOnly: number;
};

const limit = 25_000;
const empty = { source: 0, matched: 0, missing: 0, deliveryGaps: 0, osOnly: 0 };

// Both schemas store UTC in timestamp columns. Legacy has no is_return column.
// Ignore Amazon order placeholders and derived order · hash keys. One order may
// contain many packages. Only a real carrier number (including TBA) is comparable.
const projection = sql.raw(`
  select upper(regexp_replace(tracking_number, '[[:space:]]+', '', 'g')) as number,
    (actual_delivery is not null or status in ('delivered','processed','picked_up')) as delivered
`);
const group = sql.raw(`
  where number <> ''
    and number !~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}($|·)'
    and number !~ '^(TEST|FAKE|SIMULATED)[-_0-9]'
  group by number
`);

// Use precisely the same SQL fragments for pg and Drizzle, with bound parameters
// for the per-run salt and timestamps. Only a salted digest and a boolean leave each DB.
function comparisonQuery(legacy: boolean, salt: string, start: string, end: string) {
  return sql`
    select encode(sha256(convert_to(${salt}::text || number, 'UTF8')), 'hex') as fingerprint,
      bool_or(delivered) as delivered
    from (
      ${projection}
      ${legacy ? sql`from public.packages where true` : sql`from protrack.packages where is_return is not true`}
        and status not in ('canceled', 'cancelled')
        and created_at >= ${start}::timestamp and created_at < ${end}::timestamp
    ) recent
    ${group}
    limit ${limit + 1}
  `;
}

type Reference = { salt: string; end: string };
class OverLimit extends Error {}

/** The legacy reader chooses both values. The OS reader uses only those values
 * and its own database. Never copy the source connection or accept a custom window. */
export async function parcelSnapshot(db: Db, legacy: boolean, reference?: Reference): Promise<Reference & { rows: Parcel[] }> {
  const ref = legacy ? { salt: randomBytes(32).toString('hex'), end: new Date().toISOString() } : reference;
  const until = typeof ref?.end === 'string' ? Date.parse(ref.end) : NaN;
  const age = Date.now() - until;
  if (!ref || typeof ref.salt !== 'string' || !/^[a-f0-9]{64}$/i.test(ref.salt)
    || !Number.isFinite(until) || new Date(until).toISOString() !== ref.end
    || age < -60_000 || age > 3_600_000) {
    throw new Error('Invalid or expired snapshot reference');
  }
  const { salt, end } = ref;
  const start = new Date(until - 14 * 86_400_000).toISOString();
  const statement = comparisonQuery(legacy, salt, start, end);
  const url = legacy ? process.env.SRC_PROTRACK_DATABASE_URL?.trim() : undefined;
  if (legacy && !url) throw new Error('Source not configured');
  let rows: Parcel[];
  try {
    rows = url ? await withSource(url, connection => connection.read(async query => {
      await query('set local statement_timeout = 3000');
      const q = new PgDialect().sqlToQuery(statement);
      return query<Parcel>(q.sql, q.params);
    })) : await db.transaction(async tx => {
      await tx.execute(sql`set local statement_timeout = 3000`);
      return (await tx.execute<Parcel>(statement)).rows;
    }, { accessMode: 'read only' });
  } catch {
    throw new Error('Parcel snapshot unavailable');
  }
  if (rows.length > limit) throw new OverLimit('Parcel snapshot over limit');
  return { salt, end, rows };
}

export async function packageParity(db: Db): Promise<PackageParity> {
  if (!process.env.SRC_PROTRACK_DATABASE_URL?.trim()) return { status: 'not-configured', ...empty };
  try {
    const { rows: source, salt, end } = await parcelSnapshot(db, true);
    const { rows: os } = await parcelSnapshot(db, false, { salt, end });
    const known = new Map(os.map(p => [p.fingerprint, p.delivered]));
    let matched = 0;
    let deliveryGaps = 0;
    for (const row of source) {
      if (!known.has(row.fingerprint)) continue;
      matched++;
      if (row.delivered && !known.get(row.fingerprint)) deliveryGaps++;
    }
    return { status: 'checked', source: source.length, matched, missing: source.length - matched,
      deliveryGaps, osOnly: os.length - matched };
  } catch (err) {
    // No partial counts, driver diagnostics, or connection details.
    return { status: err instanceof OverLimit ? 'over-limit' : 'unavailable', ...empty };
  }
}
