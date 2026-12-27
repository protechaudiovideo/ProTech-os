// Read a single original version after a blind run. Neither this lookup nor
// its catalog references participate in generating a proposal.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { conflict, notFound } from '../lib/http';
import { unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { canSync } from './access';
import { linkRef } from './labor-records';

type Detail = Record<string, unknown>;
const object = (x: unknown): x is Detail => !!x && typeof x === 'object' && !Array.isArray(x);
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const normalized = (x: unknown) => typeof x === 'string' ? x.trim().toLowerCase() : '';

function detail(sealed: string, id: string) {
  try {
    const value = unseal<unknown>(sealed, null);
    if (object(value) && value.id === id) return value;
  } catch {
    // The error must never include the original payload.
  }
  return null;
}

// Product fields only. A quote can carry a custom name, edited model or
// customer details. Never expose them as a fallback for an unlinked item.
function verified(value: unknown, product: unknown) {
  if (typeof value !== 'string' || !normalized(value) || normalized(value) !== normalized(product)) return null;
  const s = value.trim();
  if (s.length > 120 || !/^[\p{L}\d][\p{L}\d &+_.,'’"/#®™()\-]*$/u.test(s) ||
      /\/\/|www\.|\b(?:iban|routing|password|token|acct|secret)\b|(?:\d[ \-().]*){10}/i.test(s)) return null;
  return s;
}

registerTool({
  name: 'dtools_quote_equipment', prefix: 'dtools', module: 'proposals', access: 'read', permitted: canSync,
  strictInput: true,
  description: 'Admin with all D-Tools sync scopes. Compare one archived quote version after blind estimating. ' +
    'Products and accessories only. Identity fields must match the same refresh catalog. Null means unverified. ' +
    'Keep optional items, alternatives and client-supplied devices apart. Do not sum multiple versions. ' +
    'Pin runId over pages. No customer, room, free text, prices, refresh or import.',
  input: {
    sourceId: key.describe('Exact archived quote key from dtools_sync_records.'),
    runId: z.number().int().positive().optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  },
  async handler({ sourceId, runId, offset = 0, limit = 100 }, { db }) {
    const [row] = (await db.execute<{ id: number; status: string; parent_id: string | null; sealed: string | null }>(sql`
      with latest as (select id,status from core.dt_sync_runs where status in ('complete','partial') order by id desc limit 1)
      select l.id,l.status,r.parent_id,r.sealed from latest l left join core.dt_sync_records r
        on r.run_id=l.id and r.kind='quote' and r.source_id=${sourceId}`)).rows;
    if (runId !== undefined && row?.id !== runId) throw conflict('The D-Tools refresh changed. Restart with the latest run.');
    if (!row?.sealed) throw notFound('Quote not found in the latest refresh.');
    const q = detail(row.sealed, sourceId);
    if (!q || !Array.isArray(q.items) || (q.opportunityId != null && q.opportunityId !== row.parent_id))
      throw conflict('Cannot verify the archived quote.');
    const items = q.items.filter(object);
    const lines = items.filter(i => ['product', 'accessory'].includes(normalized(i.type)) &&
      (!normalized(i.allowanceType) || normalized(i.allowanceType) === 'none'));
    const page = lines.slice(offset, offset + limit);
    const ids = [...new Set(page.map(i => i.catalogId).filter((id): id is string => key.safeParse(id).success))];
    const products = new Map<string, Detail>();
    if (ids.length) {
      const catalog = await db.execute<{ source_id: string; sealed: string }>(sql`
        select source_id,sealed from core.dt_sync_records where run_id=${row.id} and kind='product'
          and source_id in (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`);
      for (const p of catalog.rows) {
        const product = detail(p.sealed, p.source_id);
        if (product) products.set(p.source_id, product);
      }
    }
    const option = (i: Detail) => i.isOptional === true || i.alternateSetId != null;
    const optionalParents = new Set(items.filter(option).map(i => i.id));
    const locations = Array.isArray(q.locations) ? q.locations.filter(object) : [];
    const optionalLocations = new Set(locations.filter(option).map(i => i.id));
    return {
      runId: row.id, runStatus: row.status, total: lines.length,
      nextOffset: offset + limit < lines.length ? offset + limit : null,
      rows: page.map(i => {
        const p = typeof i.catalogId === 'string' ? products.get(i.catalogId) : undefined;
        const model = verified(i.model, p?.model);
        const sku = normalized(i.partNumber) ? verified(i.partNumber, p?.partNumber) : model;
        return {
          lineRef: linkRef('line', i.id), catalogRef: linkRef('catalog', i.catalogId),
          brand: model || sku ? verified(i.brand, p?.brand) : null, model, sku,
          quantity: typeof i.quantity === 'number' && Number.isFinite(i.quantity) && i.quantity > 0 ? i.quantity : null,
          optional: option(i) || (i.packageId != null && optionalParents.has(i.packageId)) ||
            (i.parentId != null && optionalParents.has(i.parentId)) ||
            (i.locationId != null && optionalLocations.has(i.locationId)),
          clientSupplied: i.isClientSupplied === true,
        };
      }),
    };
  },
});
