import { inArray, sql } from 'drizzle-orm';
import type { Db } from '../db';

export const evidenceEnvironment = () => process.env.VERCEL_ENV || process.env.NODE_ENV || 'local';

// Keep the original timestamp on cache hits. A frequently specified product
// still needs new manufacturer research when the underlying evidence expires.
export async function readEvidence(db: Db, tenant: string, fingerprints: string[]) {
  if (!fingerprints.length) return [];
  const { rows } = await db.execute<{ fingerprint: string; evidence: unknown; checked: string }>(sql`
    select fingerprint, evidence, checked_at as checked from core.engineering_evidence_cache
    where environment=${evidenceEnvironment()} and tenant_id=${tenant}
      and ${inArray(sql`fingerprint`, fingerprints)}
      and checked_at between now() - interval '30 days' and now()`);
  return rows;
}

export async function saveEvidence(db: Db, tenant: string, entries: Map<string, unknown>) {
  const env = evidenceEnvironment();
  await db.transaction(async (tx) => {
    // Remove expired or superseded records, including when a fresh check
    // returns no valid passage. A miss must never become proof of suitability.
    await tx.execute(sql`delete from core.engineering_evidence_cache
      where environment=${env} and tenant_id=${tenant}
        and (checked_at < now() - interval '30 days' or ${inArray(sql`fingerprint`, [...entries.keys()])})`);
    const rows = [...entries].flatMap(([fingerprint, evidence]) =>
      evidence ? [sql`(${env}, ${tenant}, ${fingerprint}, ${JSON.stringify(evidence)}::jsonb, now())`] : [],
    );
    if (rows.length) {
      await tx.execute(sql`insert into core.engineering_evidence_cache
        (environment, tenant_id, fingerprint, evidence, checked_at) values ${sql.join(rows, sql`,`)}
        on conflict (environment, tenant_id, fingerprint) do update
        set evidence=excluded.evidence, checked_at=excluded.checked_at
        where engineering_evidence_cache.checked_at < excluded.checked_at`);
    }
  });
}
