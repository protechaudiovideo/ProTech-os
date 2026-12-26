// Federated search for the shell (TOD-040..TOD-043): customers, jobs, proposals, packages (tracking number or PO),
// inventory items, racks, Sign documents and intakes. Each group is searched only when the person (or bot token) may
// view that module, on the server; results carry names and places only, never prices or costs.
import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { hasScope } from '../access/middleware';
import { forbidden, HttpError } from '../lib/http';

export interface SearchItem { id: string; title: string; subtitle: string | null; url: string }
export interface SearchGroup { type: string; label: string; items: SearchItem[] }
export interface SearchResult { query: string; groups: SearchGroup[]; results: Array<SearchItem & { type: string }> }

const PER_GROUP = 6;
type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
const join = (...parts: unknown[]) => parts.map(s).filter(Boolean).join(' · ') || null;

const canView = (p: Principal, module: string) => atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');

interface Source {
  type: string;
  label: string;
  module: string;
  run: (db: Db, like: string) => Promise<SearchItem[]>;
}

const rows = async (db: Db, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as Row[];

const SOURCES: Source[] = [
  {
    type: 'customer', label: 'Clients', module: 'crm',
    run: async (db, like) => (await rows(db, sql`select id, display_name, email, phone from core.customers
      where merged_into_id is null and removed_at is null
        and (display_name ilike ${like} or email ilike ${like} or phone ilike ${like} or mobile ilike ${like} or company_name ilike ${like})
      order by is_active desc, display_name limit ${PER_GROUP}`))
      .map((r) => ({ id: String(r.id), title: String(r.display_name), subtitle: join(r.email, r.phone), url: `/customers/${r.id}` })),
  },
  {
    type: 'job', label: 'Jobs', module: 'crm',
    run: async (db, like) => (await rows(db, sql`select p.id, p.name, p.status, c.display_name from core.projects p left join core.customers c on c.id = p.customer_id
      where p.name ilike ${like} or coalesce(p.number, '') ilike ${like} or coalesce(c.display_name, '') ilike ${like}
      order by (p.status = 'active') desc, p.updated_at desc limit ${PER_GROUP}`))
      .map((r) => ({ id: String(r.id), title: String(r.name), subtitle: join(r.display_name, r.status === 'active' ? null : r.status), url: `/projects/${r.id}` })),
  },
  {
    type: 'proposal', label: 'Proposals', module: 'proposals',
    run: async (db, like) => (await rows(db, sql`select distinct on (o.id) q.id, o.name, c.name as client, q.status from proposals.quotes q
      join proposals.opportunities o on o.id = q.opportunity_id and o.deleted_at is null join proposals.clients c on c.id = o.client_id
      where o.name ilike ${like} or c.name ilike ${like} or q.number ilike ${like}
      order by o.id, q.version desc limit ${PER_GROUP}`))
      .map((r) => ({ id: String(r.id), title: String(r.name), subtitle: join(r.client, r.status === 'open' ? 'Draft' : String(r.status).replace(/^./, (c) => c.toUpperCase())), url: `/proposals/quotes/${r.id}` })),
  },
  {
    type: 'package', label: 'Packages', module: 'protrack',
    run: async (db, like) => (await rows(db, sql`select id, coalesce(nullif(name, ''), description, 'Package') as name, tracking_number, po_number, status, carrier, is_return
      from protrack.packages where tracking_number ilike ${like} or coalesce(po_number, '') ilike ${like} or coalesce(name, '') ilike ${like}
      order by coalesce(is_archived, false), created_at desc limit ${PER_GROUP}`))
      .map((r) => ({ id: String(r.id), title: String(r.name), subtitle: join(r.is_return ? 'Return' : null, r.po_number, `${String(r.carrier ?? '').toUpperCase()} ${r.tracking_number}`.trim()),
        // Returns going back to a vendor live on ProTrack → Returns, not in the receiving list (TRK-119).
        url: r.is_return ? '/protrack/returns' : `/protrack?q=${encodeURIComponent(String(r.tracking_number || r.po_number || ''))}` })),
  },
  {
    type: 'inventory', label: 'Inventory', module: 'inventory',
    run: async (db, like) => (await rows(db, sql`select i.id, i.name, i.quantity, i.folder_id, f.location_id, l.name || ' / ' || f.name as place
      from inventory.items i join inventory.folders f on f.id = i.folder_id join inventory.locations l on l.id = f.location_id
      where i.name ilike ${like} or coalesce(i.barcode, '') ilike ${like}
      order by i.name limit ${PER_GROUP}`))
      .map((r) => ({ id: String(r.id), title: String(r.name), subtitle: join(r.place, r.quantity === null ? null : `${r.quantity} on hand`), url: `/inventory/location/${r.location_id}/${r.folder_id}?highlight=${r.id}` })),
  },
  {
    type: 'rack', label: 'Racks', module: 'rackbuilder',
    run: async (db, like) => (await rows(db, sql`select r.id, coalesce(v.doc->'rack'->>'name', 'Rack') as name, p.name as project, p.client_name
      from rackbuilder.project_racks r join rackbuilder.projects p on p.id = r.project_id
      left join rackbuilder.rack_versions v on v.rack_id = r.id and v.version = r.current_version
      where p.archived = false and (coalesce(v.doc->'rack'->>'name', '') ilike ${like} or p.name ilike ${like} or p.client_name ilike ${like})
      order by p.updated_at desc limit ${PER_GROUP}`))
      .map((r) => ({ id: String(r.id), title: String(r.name), subtitle: join(r.client_name, r.project), url: `/rack-builder/racks/${r.id}` })),
  },
  {
    type: 'document', label: 'Sign documents', module: 'sign',
    run: async (db, like) => (await rows(db, sql`select d.id, d.title, d.status, c.display_name from sign.documents d left join core.customers c on c.id = d.customer_id
      where d.deleted_at is null and (d.title ilike ${like} or coalesce(c.display_name, '') ilike ${like})
      order by d.updated_at desc limit ${PER_GROUP}`))
      .map((r) => ({ id: String(r.id), title: String(r.title), subtitle: join(r.display_name, r.status), url: `/sign/documents/${r.id}` })),
  },
  {
    type: 'intake', label: 'Intakes', module: 'intake',
    run: async (db, like) => (await rows(db, sql`select i.id, i.name, c.display_name from intake.intakes i left join core.customers c on c.id = i.customer_id
      where i.name ilike ${like} or coalesce(c.display_name, '') ilike ${like}
      order by i.updated_at desc limit ${PER_GROUP}`))
      .map((r) => ({ id: String(r.id), title: String(r.name), subtitle: s(r.display_name), url: `/intake?id=${r.id}` })),
  },
];

export const SEARCH_GROUPS = SOURCES.map((x) => ({ type: x.type, label: x.label, module: x.module }));

// Only reviewed groups are exposed to tokens. Sign and Intake search across CRM
// customer names too. Proposals require tenant-aware lookup via proposals_workspace.
export const agentSearchTypes = ['customer', 'job', 'package', 'inventory', 'rack', 'document', 'intake'] as const;
type AgentSearchType = typeof agentSearchTypes[number];

export async function federatedSearch(db: Db, p: Principal, raw: string, types?: readonly AgentSearchType[]): Promise<SearchResult> {
  const query = raw.trim().slice(0, 100);
  if (query.length < 2) return { query, groups: [], results: [] };
  const like = `%${query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const selected = SOURCES.filter(src => {
    if (!canView(p, src.module)) return false;
    if (!types && p.via !== 'token') return true;
    if (!(types ?? agentSearchTypes).some(type => type === src.type)) return false;
    return (src.type !== 'document' && src.type !== 'intake') || canView(p, 'crm');
  });
  // Do not run even the allowed sources when part of an explicit request is denied.
  if (types?.some(type => !selected.some(src => src.type === type))) throw forbidden();
  const groups = await Promise.all(selected.map(async (src): Promise<SearchGroup> => {
    try {
      return { type: src.type, label: src.label, items: await src.run(db, like) };
    } catch (err) {
      // A partial response must never look like evidence of absence to an agent.
      if (types) throw new HttpError(503, 'Search unavailable. Retry before relying on the result.');
      // One module's table missing or failing never breaks the whole search.
      console.error(`Search: ${src.type} failed`, err instanceof Error ? err.message.slice(0, 200) : err);
      return { type: src.type, label: src.label, items: [] };
    }
  }));
  const found = groups.filter((g) => g.items.length);
  return { query, groups: found, results: found.flatMap((g) => g.items.map((i) => ({ ...i, type: g.type }))) };
}
