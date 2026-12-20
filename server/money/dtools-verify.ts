// Admin-only readback. No file URLs, names, customer data or provider messages in the result.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { dtools, PAGE_SIZE } from '../integrations/dtools';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict } from '../lib/http';
import { getStorage } from '../platform/files';

export const verifyInput = z.strictObject({
  kind: z.enum(['files', 'projects', 'opportunities', 'products', 'clients', 'services', 'quotes', 'changes']),
  offset: z.number().int().min(0).max(100000).optional(),
  limit: z.number().int().min(1).max(10).optional(),
});
type Input = z.infer<typeof verifyInput>;
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const entry = z.object({ id });
const parent = entry.extend({ quoteIds: z.array(id).nullish(), changeOrderIds: z.array(id).nullish() });
type Exception = { id: string; issue: string; parentId?: string };

function compare(source: Set<string>, local: Set<string>, exceptions: Exception[], parentId?: string) {
  let matched = 0;
  for (const key of source) {
    if (local.has(key)) matched++;
    else exceptions.push({ id: key, issue: 'missingInOS', parentId });
  }
  for (const key of local) if (!source.has(key)) exceptions.push({ id: key, issue: 'onlyInOS', parentId });
  return matched;
}

// Read a bounded directory, refusing partial pages, duplicate IDs and changing totals.
async function directory(read: (page: number) => Promise<{ items: unknown[]; total: number | null }>) {
  const keys = new Set<string>();
  let total: number | null = null;
  for (let page = 1; page <= 50; page++) {
    const r = await read(page);
    if (page === 1) total = r.total;
    if (total !== r.total || r.items.length > PAGE_SIZE) break;
    for (const row of r.items) {
      const key = entry.parse(row).id;
      if (keys.has(key)) throw new Error('Duplicate source ID');
      keys.add(key);
    }
    if (total !== null && keys.size === total) return keys;
    if (r.items.length < PAGE_SIZE) {
      if (total === null) return keys;
      break;
    }
  }
  throw new Error('Incomplete directory');
}

export async function verifyCoverage(db: Db, input: Input) {
  const { kind, offset = 0, limit = 5 } = verifyInput.parse(input);
  const exceptions: Exception[] = [];
  let bytes = 0,
    matched = 0,
    localCount = 0,
    sourceCount = 0;
  if (kind === 'files') {
    const rows = (
      await db.execute<{ id: string; key: string | null; size: string; digest: string; published: boolean }>(sql`
      select h.source_id as id, f.storage_key as key, f.size, f.sha256 as digest,
       exists(select 1 from proposals.dt_history_links l join proposals.dt_history p
          on p.kind=l.kind and p.source_id=l.source_id where l.attachment_id=h.source_id and p.published) as published
      from proposals.dt_history_files h left join core.files f on h.file_id=f.id
       and f.module='proposals-history' and f.entity='dtools-file' and f.entity_id=lower(h.source_id)
      order by h.source_id`)
    ).rows;
    const slice = rows.slice(offset, offset + limit);
    for (const row of slice) {
      if (
        !row.published ||
        !z.guid().safeParse(row.id).success ||
        row.key !== 'proposals-history/' + row.id.toLowerCase()
      ) {
        exceptions.push({ id: row.id, issue: 'invalidFileLink' });
        continue;
      }
      try {
        const data = await getStorage().get(row.key);
        if (!data?.length || data.length !== Number(row.size) || sha256(data) !== row.digest) {
          exceptions.push({ id: row.id, issue: data ? 'invalidBytes' : 'missingObject' });
          continue;
        }
        bytes += data.length;
        matched++;
      } catch {
        exceptions.push({ id: row.id, issue: 'storageReadFailed' });
      }
    }
    const end = offset + slice.length;
    return {
      kind,
      offset,
      total: rows.length,
      checked: slice.length,
      matched,
      bytes,
      exceptions,
      nextOffset: end < rows.length ? end : null,
    };
  }
  if (kind === 'quotes' || kind === 'changes') {
    const quotes = kind === 'quotes';
    const ids = (
      await db.execute<{ id: string }>(sql`select source_id as id from proposals.dt_history
       where published and kind=${quotes ? 'opportunity' : 'project'} order by source_id`)
    ).rows;
    const slice = ids.slice(offset, offset + limit);
    const children = (
      await db.execute<{ id: string; parent: string; linked: boolean }>(sql`
      select h.source_id as id,h.parent_id as parent,
        exists(select 1 from proposals.quotes q where q.tenant_id='protech' and q.id=h.local_id
          and q.dtools_id=h.source_id and q.source='dtools') as linked
      from proposals.dt_history h where h.published and h.kind=${quotes ? 'quote' : 'change'}
      and h.parent_id=any(${sql.param(slice.map((x) => x.id))}::text[])`)
    ).rows;
    localCount = children.length;
    for (const { id: parentId } of slice) {
      const before = exceptions.length;
      try {
        id.parse(parentId);
        const detail = parent.parse(await (quotes ? dtools.opportunity(parentId) : dtools.project(parentId)));
        if (detail.id !== parentId) throw new Error('Parent ID mismatch');
        const list = await (quotes ? dtools.quotes(parentId) : dtools.changeOrders(parentId));
        const source = new Set(quotes ? detail.quoteIds : detail.changeOrderIds);
        for (const item of list) source.add(entry.parse(item).id);
        sourceCount += source.size;
        const local = new Set<string>();
        for (const child of children)
          if (child.parent === parentId) {
            local.add(child.id);
            if (quotes && !child.linked) exceptions.push({ id: child.id, issue: 'missingWorkspaceLink', parentId });
          }
        compare(source, local, exceptions, parentId);
        if (before === exceptions.length) matched++;
      } catch {
        exceptions.push({ id: parentId, issue: 'sourceReadFailed' });
      }
    }
    const end = offset + slice.length;
    return {
      kind,
      offset,
      total: ids.length,
      checked: slice.length,
      sourceCount,
      localCount,
      matched,
      bytes,
      exceptions,
      nextOffset: end < ids.length ? end : null,
    };
  }
  if (offset) throw badRequest('Directories use a single pass.');
  const sources = {
    clients: dtools.clients,
    projects: dtools.projects,
    products: dtools.products,
    services: (page: number) => dtools.historyPage('service', page),
    opportunities: dtools.opportunities,
  };
  const query = {
    clients: sql`select dtools_id as id from core.customers where dtools_id is not null`,
    projects: sql`select dtools_id as id from core.projects where dtools_id is not null`,
    products: sql`select dtools_id as id from core.products where dtools_id is not null union select source_id from core.dtools_product_sources`,
    services: sql`select source_id as id from proposals.dt_history where published and kind='service'`,
    opportunities: sql`select source_id as id from proposals.dt_history where published and kind='opportunity'`,
  };
  const local = new Set((await db.execute<{ id: string }>(query[kind])).rows.map((x) => x.id));
  let source: Set<string>;
  try {
    source = await directory(sources[kind]);
  } catch {
    throw conflict('The D-Tools directory could not be verified.');
  }
  if (!source.size && local.size) throw conflict('The D-Tools directory returned no records.');
  matched = compare(source, local, exceptions);
  return {
    kind,
    offset,
    total: source.size,
    checked: source.size,
    matched,
    bytes,
    exceptions,
    sourceCount: source.size,
    localCount: local.size,
    nextOffset: null,
  };
}
