import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { dtools, DToolsError, PAGE_SIZE, syncList } from '../integrations/dtools';
import { object, type Detail } from '../proposals/os/history-snapshot';

export type Kind =
  | 'client'
  | 'product'
  | 'project'
  | 'opportunity'
  | 'quote'
  | 'changeOrder'
  | 'time'
  | 'order'
  | 'service';
export type Seed = { kind: Kind; id: string; parent: string | null; raw: Detail };
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export class SourceError extends Error {}
export function failure(e: unknown) {
  if (e instanceof DToolsError) return 'D-Tools API response ' + e.status;
  if (e instanceof SourceError) return e.message;
  if (e instanceof z.ZodError) return 'Unexpected field or identifier in source';
  if (e instanceof Error && 'code' in e && typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code))
    return 'Database rejected this update (' + e.code + ')';
  return 'Could not validate or save this record';
}

const sources = {
  client: ['/Clients/GetClients', 'clients', 'totalClients'],
  product: ['/Products/GetProducts', 'products', 'totalProducts'],
  project: ['/Projects/GetProjects', 'projects', 'totalProjects'],
  opportunity: ['/Opportunities/GetOpportunities', 'opportunities', 'totalOpportunities'],
} as const;

async function directory(kind: keyof typeof sources | 'time' | 'order' | 'service', page: number) {
  if (kind === 'service' || kind === 'time' || kind === 'order') return dtools.historyPage(kind, page);
  const [path, field, count] = sources[kind];
  const flags = kind === 'product' || kind === 'client' ? { includeInactive: true } : { includeArchived: true };
  const r = object(
    await syncList(path, {
      page,
      pageSize: PAGE_SIZE,
      includeTotalCount: true,
      ...flags,
      sort: kind === 'opportunity' ? 'createdDate' : kind === 'client' ? 'modifiedDate' : undefined,
    }),
  );
  const total = z.number().int().nonnegative().parse(r[count]);
  if (r[field] == null && total === 0) return { items: [], total };
  if (!Array.isArray(r[field])) throw new SourceError('Missing list');
  return { items: r[field] as unknown[], total };
}

export async function readDirectory(kind: Parameters<typeof directory>[0]) {
  const rows: Seed[] = [];
  const seen = new Set<string>();
  const repeats = new Map<string, number>();
  let expected: number | null = null;
  for (let page = 1; page <= 200; page++) {
    const { items, total } = await directory(kind, page);
    if (page === 1) expected = total;
    if (expected !== total || items.length > PAGE_SIZE) break;
    for (const value of items) {
      const raw = object(value);
      // TimeEntryDetail has no source ID. Preserve even identical separate shifts.
      let source = raw.id;
      if (kind === 'time' && !source) {
        const hash = sha256(JSON.stringify(raw, Object.keys(raw).sort()));
        const n = (repeats.get(hash) ?? 0) + 1;
        repeats.set(hash, n);
        source = hash + '-' + n;
      }
      const id = key.parse(source);
      if (seen.has(id)) throw new SourceError('Duplicate ID in directory');
      seen.add(id);
      const owner =
        kind === 'service' || kind === 'time'
          ? raw.projectId || raw.clientId
          : kind === 'project' || kind === 'opportunity'
            ? raw.clientId
            : null;
      rows.push({ kind, id, parent: owner ? key.parse(owner) : null, raw });
    }
    if (rows.length === total || (total === null && items.length < PAGE_SIZE)) return rows;
    if (items.length < PAGE_SIZE) break;
  }
  throw new SourceError('Incomplete or changing directory');
}

export async function verifyAccount(db: Db, rows: Seed[]) {
  if (!rows.length) throw new SourceError('Empty opportunity directory');
  // Bind both interactive and automatic runs to this company's existing source IDs.
  const {
    rows: [match],
  } = await db.execute(sql`select count(distinct source_id)::int as n
    from proposals.dt_history where kind='opportunity' and published
    and source_id=any(${sql.param(rows.map((o) => o.id))}::text[])`);
  if (Number(match?.n) < Math.ceil(rows.length / 2))
    throw new SourceError('Cannot verify D-Tools company against existing opportunities');
}

export async function readRecord(item: Seed): Promise<{ raw: Detail; children: Seed[] }> {
  const { kind, id, parent } = item;
  const readers = {
    client: dtools.client,
    project: dtools.project,
    opportunity: dtools.opportunity,
    quote: dtools.quote,
    changeOrder: dtools.changeOrder,
    service: dtools.service,
    order: dtools.order,
  };
  if (kind === 'product' || kind === 'time') return { raw: item.raw, children: [] };
  const detail = object(await readers[kind](id));
  if (detail.id !== id) throw new SourceError('Source returned a different ID');
  const raw = { ...item.raw, ...detail };
  const owner =
    kind === 'opportunity' || kind === 'project'
      ? raw.clientId
      : kind === 'quote'
        ? raw.opportunityId
        : kind === 'changeOrder'
          ? raw.projectId
          : kind === 'service'
            ? raw.projectId || raw.clientId
            : null;
  if (owner && parent && owner !== parent) throw new SourceError('Source owner changed');
  if (kind !== 'project' && kind !== 'opportunity') return { raw, children: [] };
  const opp = kind === 'opportunity';
  const field = opp ? 'quoteIds' : 'changeOrderIds';
  const list = opp
    ? await syncList('/Quotes/GetQuotes', { opportunityId: id })
    : await syncList('/ChangeOrders/GetChangeOrders', { projectId: id });
  if (!Array.isArray(list)) throw new SourceError('Missing child directory');
  const found = new Map<string, Detail>();
  for (const v of list) {
    const row = object(v);
    const cid = key.parse(row.id);
    if (found.has(cid)) throw new SourceError('Duplicate child ID');
    found.set(cid, row);
  }
  for (const cid of z.array(key).nullish().parse(raw[field]) ?? []) if (!found.has(cid)) found.set(cid, { id: cid });
  raw[field] = [...found.keys()];
  const children = Array.from(
    found,
    ([childId, row]): Seed => ({ kind: opp ? 'quote' : 'changeOrder', id: childId, parent: id, raw: row }),
  );
  if (opp)
    children.sort(
      (a, b) =>
        Number(a.raw.version ?? 0) - Number(b.raw.version ?? 0) ||
        String(a.raw.createdDate ?? '').localeCompare(String(b.raw.createdDate ?? '')) ||
        a.id.localeCompare(b.id),
    );
  return { raw, children };
}
