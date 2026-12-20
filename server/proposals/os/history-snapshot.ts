// A single, resumable source snapshot for the ProTech Proposals reconciliation.
// The retired importer, sync jobs, acceptance flows and live job data stay untouched.
import { sql } from 'drizzle-orm';
import type { Db } from '../../db';
import { dtools, DToolsError, PAGE_SIZE } from '../../integrations/dtools';
import { seal, unseal } from '../../lib/seal';
import { conflict } from '../../lib/http';
import { captureFile } from './history-files';

export type Kind = 'project' | 'opportunity' | 'quote' | 'client' | 'change' | 'service';
export type Row = { kind: Kind; source_id: string; parent_id: string | null; title: string; number: string; payload: string; local_id: string | null };
export type Detail = Record<string, unknown>;
export const object = (v: unknown): Detail => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw conflict('Invalid D-Tools record.');
  return v as Detail;
};
const list = (v: unknown) => {
  if (v == null) return [];
  if (!Array.isArray(v)) throw conflict('Unexpected D-Tools collection.');
  return v as unknown[];
};
const sourceId = (v: unknown) => {
  if (typeof v !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(v)) throw conflict('Invalid D-Tools identifier.');
  return v;
};
export const decode = (row: Pick<Row, 'payload'>) => object(unseal<Detail | null>(row.payload, null));
export const label = (x: unknown) => typeof x === 'string' || typeof x === 'number' ? String(x).trim().slice(0, 300) : '';

async function pages(read: (page: number) => Promise<{items: unknown[]; total: number | null}>) {
  const result: Detail[] = [];
  for (let page = 1; page <= 100; page++) {
    const { items, total } = await read(page);
    result.push(...items.map(object));
    if (total != null && result.length === total) return result;
    if (items.length < PAGE_SIZE) {
      if (total != null) throw conflict('D-Tools returned a partial list. Check the source before continuing.');
      return result;
    }
  }
  throw conflict('D-Tools did not finish listing records.');
}

type Seed = { kind: Kind; id: string; parent: string | null };
const seed = (kind: Kind, id: unknown, parent?: unknown): Seed =>
  ({ kind, id: sourceId(id), parent: parent ? sourceId(parent) : null });

async function enqueue(db: Db, entries: Seed[]) {
  if (!entries.length) return;
  const conflicts = await db.execute(sql`
    with input as (select distinct * from jsonb_to_recordset(${JSON.stringify(entries)}::jsonb)
        as t(kind text,id text,parent text)), added as (
      insert into proposals.dt_history(kind,source_id,parent_id)
      select kind,id,parent from input on conflict (kind,source_id) do nothing returning 1
    )
    select 1 from input i join proposals.dt_history h on h.kind=i.kind and h.source_id=i.id
    where h.parent_id is distinct from i.parent
    union all select 1 from input group by kind,id having count(*)>1`);
  if (conflicts.rows.length) throw conflict('A D-Tools identifier appears under different owners.');
}

export async function beginSnapshot(db: Db, actor: string) {
  const projects = await pages(page => dtools.projects(page));
  const opps = await pages(page => dtools.opportunities(page));
  if (!projects.length || !opps.length) throw conflict('Both D-Tools directories must be available.');
  const entries: Seed[] = [];
  for (const [kind, rows] of [['project', projects], ['opportunity', opps]] as const) {
    if (new Set(rows.map(r => sourceId(r.id))).size !== rows.length) throw conflict('D-Tools repeated a page.');
    for (const row of rows) {
      entries.push(seed(kind, row.id, row.clientId));
      if (row.clientId) entries.push(seed('client', row.clientId));
    }
  }
  const services = await extra('service contracts', () => pages(page => dtools.historyPage('service', page)));
  for (const row of services) {
    if (row.projectId && projects.some(p => p.id === row.projectId)) entries.push(seed('service', row.id, row.projectId));
    else if (row.clientId && entries.some(e => e.kind === 'client' && e.id === row.clientId)) entries.push(seed('service', row.id, row.clientId));
  }
  await db.transaction(async tx => {
    const t = tx as unknown as Db;
    // Bind the source to this company's existing imported opportunity IDs.
    const match = await tx.execute(sql`select count(*)::int as n from proposals.opportunities
      where tenant_id='protech' and source='dtools' and dtools_id=any(${sql.param(opps.map(o => o.id))}::text[])`);
    if (Number(match.rows[0]?.n) < Math.ceil(opps.length / 2)) throw conflict('Cannot verify the source company.');
    await tx.execute(sql`insert into proposals.dt_history_run(id,started_by) values(1,${actor})`);
    await enqueue(t, entries);
  });
}

async function extra<T>(what: string, read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (e) {
    if (e instanceof DToolsError) throw conflict(`D-Tools could not return ${what} (${e.status}).`);
    throw e;
  }
}

async function loadDetail(kind: Kind, id: string) {
  switch (kind) {
    case 'opportunity': return dtools.opportunity(id);
    case 'project': return dtools.project(id);
    case 'quote': return dtools.quote(id);
    case 'change': return dtools.changeOrder(id);
    case 'service': return dtools.service(id);
    case 'client': return dtools.client(id);
  }
}

function attachments(data: Detail) {
  const refs = new Map<string, {name:string;url?:string}>();
  function visit(value: unknown) {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'files' && key !== 'planViews') { visit(child); continue; }
      for (const entry of list(child).map(object)) {
        const name = label(entry.name).split(/[?#]/)[0]!.replace(/[\\/\x00-\x1f]/g, '_');
        refs.set(sourceId(entry.id), {name:name || 'Attachment', url: typeof entry.url === 'string' ? entry.url : undefined});
      }
    }
  }
  visit(data);
  return [...refs].map(([id, info]) => ({ id, ...info }));
}

async function collect(db: Db, row: Row) {
  const { kind, source_id: id } = row;
  const raw = object(await loadDetail(kind, id));
  if (sourceId(raw.id) !== id) throw conflict('Unexpected D-Tools response ID.');
  const parent = kind === 'quote' ? raw.opportunityId : kind === 'change' ? raw.projectId :
    kind === 'project' || kind === 'opportunity' ? raw.clientId : null;
  if (parent && row.parent_id && parent !== row.parent_id) throw conflict('D-Tools owner changed during review.');
  const children: Seed[] = [];
  if (kind === 'opportunity' || kind === 'project') {
    if (raw.clientId) children.push(seed('client', raw.clientId));
    const quotes = kind === 'opportunity';
    const lines = quotes ? await dtools.quotes(id) : await dtools.changeOrders(id);
    const ids = new Set([...list(quotes ? raw.quoteIds : raw.changeOrderIds), ...lines.map(l => object(l).id)]);
    for (const child of ids) children.push(seed(quotes ? 'quote' : 'change', child, id));
    if (quotes) raw.quoteIds = [...ids];
    else {
      raw.changeOrderIds = [...ids];
      raw.timeEntries = (await extra('time entries', () => pages(page => dtools.historyPage('time', page, id)))).filter(e => e.projectId === id);
      const orders = await extra('purchase orders', () => pages(page => dtools.historyPage('order', page, id)));
      const linked: Detail[] = [];
      for (const order of orders) {
        const po = object(await dtools.order(sourceId(order.id)));
        const products = list(po.products).map(object).filter(item => item.projectId === id);
        if (products.length) linked.push({ id: po.id, number: po.number, status: po.status, supplier: po.supplier,
          orderedDate: po.orderedDate, receivedDate: po.receivedDate, files: po.files, products });
      }
      raw.purchaseOrders = linked;
    }
  }
  const files = attachments(raw);
  await db.transaction(async tx => {
    await enqueue(tx as unknown as Db, children);
    if (files.length) {
      await tx.execute(sql`insert into proposals.dt_history_files(source_id,name)
        select id,name from jsonb_to_recordset(${JSON.stringify(files.map(({id,name})=>({id,name})))}::jsonb) as t(id text,name text)
        on conflict do nothing`);
      await tx.execute(sql`insert into proposals.dt_history_links(kind,source_id,attachment_id)
        select ${kind},${id},unnest(${sql.param(files.map(f => f.id))}::text[]) on conflict do nothing`);
    }
    await tx.execute(sql`update proposals.dt_history set payload=${seal(raw)}, number=${label(raw.number)},
      parent_id=coalesce(parent_id,${parent ?? null}), title=${label(raw.name) || label(raw.clientName) || label(raw.number) || kind}
      where kind=${kind} and source_id=${id} and payload is null and not published`);
  });
}

// Work is checkpointed after every record. A retry never repeats a completed parent.
export async function nextBatch(db: Db, budgetMs = 32_000) {
  const lease = await db.execute(sql`update proposals.dt_history_run set lease_until=now()+interval '5 minutes'
    where id=1 and published_at is null and (lease_until is null or lease_until<now()) returning id`);
  if (!lease.rows.length) throw conflict('The transfer is already running or complete.');
  try {
    const stop = Date.now() + budgetMs;
    const work = await db.execute<Row>(sql`select * from proposals.dt_history
      where payload is null order by kind, source_id limit 100`);
    for (const row of work.rows) {
      try { await collect(db, row); }
      catch (e) {
        if (e instanceof DToolsError) throw conflict(`D-Tools ${row.kind} lookup failed (${e.status}).`);
        throw e;
      }
      if (Date.now() >= stop) return;
    }
    if (work.rows.length) return;
    const files = await db.execute<{source_id:string;name:string}>(sql`select source_id,name from proposals.dt_history_files
      where not attempted order by source_id limit 100`);
    for (const f of files.rows) {
      const parent = (await db.execute<Row>(sql`select h.payload from proposals.dt_history h join proposals.dt_history_links l
        on h.kind=l.kind and h.source_id=l.source_id where l.attachment_id=${f.source_id} limit 1`)).rows[0];
      const url = parent && attachments(decode(parent)).find(a=>a.id===f.source_id)?.url;
      const copy = await captureFile(db, f.source_id, { id:f.source_id, name:f.name, url });
      await db.execute(sql`update proposals.dt_history_files set file_id=${copy.fileId},note=${copy.reason ?? null},
        attempted=true where source_id=${f.source_id}`);
      if (Date.now() >= stop) return;
    }
  } finally {
    await db.execute(sql`update proposals.dt_history_run set lease_until=null where id=1`);
  }
}
