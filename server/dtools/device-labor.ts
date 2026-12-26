// Read only the catalog's per-device defaults. Quotes can identify a labor
// type, never supply a device time, crew count or rate for a different job.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { canSync } from './access';
import { partRole } from './labor-records';

const input = z.object({
  runId: z.number().int().positive().optional().describe('Pin every page to the latest finished refresh.'),
  productId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional().describe('Exact local proposal product ID or core product UUID.'),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
type Detail = Record<string, unknown>;
type Row = {
  run_id: number; status: 'complete' | 'partial'; total: number;
  source_id: string; sealed: string; outcome: string; alias: string | null; ambiguous: boolean;
  core_id: string | null; product_id: string | null; name: string | null; sku: string | null;
  brand: string | null; model: string | null;
};
type Role = ReturnType<typeof partRole>;
const object = (value: unknown): value is Detail => !!value && typeof value === 'object' && !Array.isArray(value);
const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const typeId = (id: unknown) => valid(id) ? id :
  typeof id === 'string' && /^(?:0|[1-9]\d*)$/.test(id) && valid(Number(id)) ? Number(id) : null;

function source(sealed: string, id: string) {
  try {
    const raw = unseal<unknown>(sealed, null);
    return object(raw) && raw.id === id ? raw : null;
  } catch {
    return null;
  }
}

// Keep all conflicting uses of an ID unresolved, including two declarations
// in one header. Unrelated quote text and individual job times stay private.
async function quoteRoles(db: Pick<Db, 'execute'>, runId: number) {
  const roles = new Map<number, Role>();
  const rows = await db.execute<{ source_id: string; parent_id: string | null; sealed: string }>(sql`
    select source_id,parent_id,sealed from core.dt_sync_records
    where run_id=${runId} and kind='quote' and outcome in ('created','updated','unchanged')`);
  for (const row of rows.rows) {
    const raw = source(row.sealed, row.source_id);
    if (!raw || (raw.opportunityId != null && raw.opportunityId !== row.parent_id) || !Array.isArray(raw.laborTypes)) continue;
    const seen = new Set<number>();
    for (const type of raw.laborTypes) {
      if (!object(type)) continue;
      const id = typeId(type.id);
      if (id === null) continue;
      const role = partRole(type.name);
      roles.set(id, seen.has(id) || roles.has(id) && roles.get(id) !== role ? null : role);
      seen.add(id);
    }
  }
  return roles;
}

const unresolved = (status: 'unlinked' | 'conflict' | 'unrated' | 'unknownRole' | 'invalid' | 'byLength') => ({
  status, installationSeconds: null, programmingSeconds: null, otherSeconds: null, totalSeconds: null,
});
const missing = { productId: null, coreProductId: null, sku: null, brand: null, model: null, name: null };

function deviceTimes(raw: Detail, roles: Map<number, Role>) {
  const parts = raw.laborItems;
  if (parts == null || Array.isArray(parts) && !parts.length) return unresolved('unrated');
  if (!Array.isArray(parts)) return unresolved('invalid');
  if (raw.isLengthBased) return unresolved('byLength');
  const seconds = { installation: 0, programming: 0, other: 0 };
  const seen = new Set<string>();
  let total = 0;
  for (const part of parts) {
    if (!object(part)) return unresolved('invalid');
    if (part.timePerLength || part.isLengthBased) return unresolved('byLength');
    if (!valid(part.time) || !valid(total + part.time)) return unresolved('invalid');
    if (part.id != null) {
      if (!valid(part.id) && !(typeof part.id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(part.id)))
        return unresolved('invalid');
      if (seen.has(String(part.id))) return unresolved('conflict');
      seen.add(String(part.id));
    }
    const attached = object(part.laborType) ? part.laborType : null;
    const ids = [part.laborTypeId, attached?.id].filter(v => v != null).map(typeId);
    if (ids.includes(null)) return unresolved('invalid');
    if (new Set(ids).size > 1) return unresolved('conflict');
    const labels = [attached ? attached.name : part.laborType, part.laborTypeName].filter(v => v != null && v !== '');
    const candidates = labels.map(partRole);
    if (candidates.includes(null)) return unresolved('unknownRole');
    const id = ids[0];
    if (id != null && roles.has(id)) {
      const role = roles.get(id);
      if (!role) return unresolved('conflict');
      candidates.push(role);
    }
    if (new Set(candidates).size > 1) return unresolved('conflict');
    const role = candidates[0];
    if (!role) return unresolved('unknownRole');
    seconds[role] += part.time;
    total += part.time;
  }
  if (raw.unitLaborTime != null && raw.unitLaborTime !== total) return unresolved('conflict');
  return {
    status: 'verified' as const, installationSeconds: seconds.installation,
    programmingSeconds: seconds.programming, otherSeconds: seconds.other, totalSeconds: total,
  };
}

/** For authorized diagnostics only. Never write over editable local defaults. */
export async function readDeviceLabor(db: Pick<Db, 'execute'>, {
  runId, productId, offset = 0, limit = 100,
}: z.infer<typeof input> = {}) {
  // Resolve the inventory identity and the proposal identity via their
  // recorded links. Never match by name, similar SKUs or another tenant.
  const result = await db.execute<Row>(sql`
    with latest as (
      select id,status from core.dt_sync_runs where status in ('complete','partial') order by id desc limit 1
    ), linked as (
      select r.source_id,r.outcome,coalesce(d.id,a.product_id) core_id,
        (d.id is not null and a.product_id is not null) or
        count(*) over (partition by coalesce(d.id,a.product_id)) > 1 ambiguous
      from latest l join core.dt_sync_records r on r.run_id=l.id and r.kind='product'
      left join core.products d on d.dtools_id=r.source_id
      left join core.dtools_product_sources a on a.source_id=r.source_id
    ), matches as (
      select x.*,p.id product_id,coalesce(nullif(p.sku,''),c.part_number) sku,
        coalesce(nullif(p.manufacturer,''),c.brand) brand,coalesce(nullif(p.model,''),c.model) model,
        coalesce(nullif(p.name,''),c.name) name from linked x
      left join core.products c on c.id=x.core_id
      left join proposals.products p on p.tenant_id=${PROTECH_TENANT} and p.core_product_id=c.id
      ${productId ? sql`where c.id::text=${productId} or p.id=${productId}` : sql``}
    ), page as (select * from matches order by source_id limit ${limit} offset ${offset})
    select l.id run_id,l.status,(select count(*)::int from matches) total,
      page.*,r.sealed,a.sealed alias from latest l left join page on true
      left join core.dt_sync_records r on r.run_id=l.id and r.kind='product' and r.source_id=page.source_id
      left join core.dtools_product_sources a on a.source_id=page.source_id
    order by page.source_id`);
  const latest = result.rows[0];
  if (runId !== undefined && runId !== latest?.run_id)
    throw conflict('The D-Tools refresh changed. Restart with the latest run.');
  const total = latest?.total ?? 0;
  const rows = [];
  let roles: Map<number, Role> | undefined;
  for (const row of result.rows) {
    if (row.source_id == null) continue;
    const raw = source(row.sealed, row.source_id);
    if (!raw || !row.core_id || row.ambiguous || !['created','updated','unchanged'].includes(row.outcome) ||
        (row.alias !== null && !source(row.alias, row.source_id))) {
      rows.push({ ...missing, ...unresolved(!raw ? 'invalid' : !row.core_id ? 'unlinked' : 'conflict') });
      continue;
    }
    // The product feed normally supplies labels directly. Only read the
    // same refresh's quote headers when a component includes a type ID.
    if (!roles && Array.isArray(raw.laborItems) && raw.laborItems.some(p =>
      object(p) && (p.laborTypeId != null || object(p.laborType) && p.laborType.id != null)))
      roles = await quoteRoles(db, row.run_id);
    rows.push({
      productId: row.product_id, coreProductId: row.core_id,
      sku: row.sku, brand: row.brand, model: row.model, name: row.name,
      ...deviceTimes(raw, roles ?? new Map()),
    });
  }
  return {
    runId: latest?.run_id ?? null, runStatus: latest?.status ?? null, total,
    nextOffset: offset + limit < total ? offset + limit : null, rows,
  };
}

registerTool({
  name: 'dtools_device_labor', prefix: 'dtools', module: 'proposals', access: 'read', permitted: canSync,
  strictInput: true, input: input.shape,
  description: 'Admin with all sync scopes. Read device labor defaults from the latest finished D-Tools catalog refresh. ' +
    'Use runId across pages. productId identifies a linked Proposals product, coreProductId its inventory record. ' +
    'Verified installationSeconds, programmingSeconds and otherSeconds split totalSeconds per unit. Do not add twice. ' +
    'Null means unresolved. These are planned catalog times, never time worked or a pricing instruction. No refresh or writes.',
  handler: (args, { db }) => readDeviceLabor(db, args),
});
