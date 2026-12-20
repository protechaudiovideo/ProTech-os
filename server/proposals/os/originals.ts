import type { Quote } from '@shared/proposals/schemas';
import { quoteLite } from '../../datamove/dtools/shapes';
import { unseal } from '../../lib/seal';
import type { DB } from '../db';
import { PROTECH_TENANT } from '../services/tenants';

type Summary = { totalCents: number; version?: number; status?: Quote['status'] };
type ArchiveRow = { local_id: string; source_id: string; stamp: string; payload: string | null };

// Cache only the three public-to-Proposals fields, never decrypted documents.
// Check publication, both IDs, tenant and row version in Postgres on EVERY read.
const summaries = new WeakMap<DB, Map<string, { stamp: string; summary: Summary }>>();

function extract(row: ArchiveRow): Summary | undefined {
  let raw: unknown;
  try { raw = unseal(row.payload, null); } catch { return; }
  const parsed = quoteLite.safeParse(raw);
  if (!parsed.success || parsed.data.id !== row.source_id) return;
  const { price, version, state, systemState } = parsed.data;
  if (price == null || !Number.isSafeInteger(Math.round(price * 100))) return;
  const status = (state || systemState || '').trim().toLowerCase();
  return {
    totalCents: Math.round(price * 100),
    version: version && Number.isSafeInteger(version) && version > 0 ? version : undefined,
    status: status === 'accepted' || status === 'declined' ? status : undefined,
  };
}

// Read model only. Never use history for a write, a signature, a payment or a new version.
export async function withOriginals(db: DB, tenantId: string, quotes: Quote[], permitted = false): Promise<Quote[]> {
  if (!permitted || tenantId !== PROTECH_TENANT) return quotes;
  const ids = quotes.filter(q => q.importedFrom === 'dtools').map(q => q.id);
  if (!ids.length) return quotes;
  const cache = summaries.get(db) ?? new Map<string, { stamp: string; summary: Summary }>();
  summaries.set(db, cache);
  // A warm workspace refresh should transfer no sealed documents. Use the
  // request's snapshot even if another concurrent request changes the cache.
  const known = new Map(cache);
  const stamps = Object.fromEntries(Array.from(known, ([id, entry]) => [id, entry.stamp]));
  const rows = await db.prepare(`
    SELECT h.local_id, h.source_id, h.xmin::text AS stamp,
      CASE WHEN (?::jsonb ->> h.source_id) = h.xmin::text THEN NULL ELSE h.payload END AS payload
    FROM proposals.dt_history h JOIN proposals.quotes q ON q.id = h.local_id AND q.dtools_id = h.source_id
    WHERE q.tenant_id = ? AND q.source = 'dtools' AND h.kind = 'quote' AND h.published
      AND q.id = ANY(?::text[])
  `).all<ArchiveRow>(JSON.stringify(stamps), tenantId, ids);
  const byId = new Map(rows.map(row => [row.local_id, row]));
  return quotes.map(q => {
    const row = byId.get(q.id);
    if (!row || q.importedFrom !== 'dtools') return q;
    const summary = row.payload === null ? known.get(row.source_id)?.summary : extract(row);
    if (!summary) return q;
    if (row.payload !== null) cache.set(row.source_id, { stamp: row.stamp, summary });
    return {
      ...q, status: summary.status ?? q.status, version: summary.version ?? q.version,
      original: { sourceId: row.source_id, totalCents: summary.totalCents, localVersion: q.version, localStatus: q.status },
    };
  });
}
