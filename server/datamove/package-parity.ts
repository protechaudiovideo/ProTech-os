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

export async function packageParity(db: Db): Promise<PackageParity> {
  const url = process.env.SRC_PROTRACK_DATABASE_URL?.trim();
  if (!url) return { status: 'not-configured', ...empty };
  const salt = randomBytes(32).toString('hex');
  const end = new Date();
  const start = new Date(end.getTime() - 14 * 86_400_000);
  const statement = (legacy: boolean) => comparisonQuery(legacy, salt, start.toISOString(), end.toISOString());
  try {
    const source = await withSource(url, connection => connection.read(async query => {
      await query('set local statement_timeout = 3000');
      const q = new PgDialect().sqlToQuery(statement(true));
      return query<Parcel>(q.sql, q.params);
    }));
    if (source.length > limit) return { status: 'over-limit', ...empty };
    const os = await db.transaction(async tx => {
      await tx.execute(sql`set local statement_timeout = 3000`);
      return (await tx.execute<Parcel>(statement(false))).rows;
    }, { accessMode: 'read only' });
    if (os.length > limit) return { status: 'over-limit', ...empty };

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
  } catch {
    // No partial counts, driver diagnostics, or connection details.
    return { status: 'unavailable', ...empty };
  }
}
