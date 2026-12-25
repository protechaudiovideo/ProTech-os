// The sync runner fetches the complete order and time directories before projects.
// Keep unassigned work and whole mixed orders in the sealed sync records. Only the
// time and order lines explicitly assigned to a job belong in its history.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { captureFile } from '../proposals/os/history-files';
import { decode, object, type Detail, type Kind } from '../proposals/os/history-snapshot';

type Index = Map<string, { timeEntries: Detail[]; purchaseOrders: Detail[] }>;
type Coverage = { orders: boolean; time: boolean };
type ExtraRow = { kind: 'time' | 'order'; source_id: string; sealed: string };

// One bounded cache per database. A new run can never see the previous run's rows.
const cache = new WeakMap<Db, { run: number; key: string; expires: number; data: Promise<Index> }>();

async function loadIndex(db: Db, runId: number, coverage: Coverage): Promise<Index> {
  const index: Index = new Map();
  function project(id: string) {
    if (!index.has(id)) index.set(id, { timeEntries: [], purchaseOrders: [] });
    return index.get(id)!;
  }
  const kinds = [coverage.time && 'time', coverage.orders && 'order'].filter(Boolean);
  if (!kinds.length) return index;
  const { rows } = await db.execute<ExtraRow>(sql`
    select kind,source_id,sealed from core.dt_sync_records
    where run_id=${runId} and kind=any(${sql.param(kinds)}::text[])
    order by kind,source_id`);
  for (const row of rows) {
    const entry = decode({ payload: row.sealed });
    if (row.kind === 'time') {
      if (typeof entry.projectId === 'string' && entry.projectId) project(entry.projectId).timeEntries.push(entry);
      continue;
    }
    if (entry.id !== row.source_id || (entry.products != null && !Array.isArray(entry.products))) {
      throw conflict('Invalid D-Tools order detail.');
    }
    const grouped = new Map<string, Detail[]>();
    for (const product of entry.products ?? []) {
      const line = object(product);
      if (typeof line.projectId !== 'string' || !line.projectId) continue;
      if (!grouped.has(line.projectId)) grouped.set(line.projectId, []);
      grouped.get(line.projectId)!.push(line);
    }
    // Keep the same shape across a JSON round trip so retries don't rewrite a
    // project just because one of the optional header fields was absent.
    const header = Object.fromEntries(['id', 'number', 'status', 'supplier', 'orderedDate', 'receivedDate', 'files']
      .filter(key => Object.hasOwn(entry, key)).map(key => [key, entry[key]]));
    for (const [projectId, products] of grouped) {
      project(projectId).purchaseOrders.push({ ...header, products });
    }
  }
  return index;
}

export async function enrichProject(db: Db, runId: number, raw: Detail, coverage: Coverage = { orders: true, time: true }): Promise<void> {
  if (!raw.id || typeof raw.id !== 'string') throw conflict('Missing D-Tools project ID.');
  const key = String(coverage.time) + String(coverage.orders);
  let cached = cache.get(db);
  if (!cached || cached.run !== runId || cached.key !== key || cached.expires < Date.now()) {
    cached = { run: runId, key, expires: Date.now() + 240_000, data: loadIndex(db, runId, coverage) };
    cache.set(db, cached);
  }
  try {
    const data = (await cached.data).get(raw.id);
    // Do not clear history for a failed or incomplete source directory.
    if (coverage.time) raw.timeEntries = structuredClone(data?.timeEntries ?? []);
    if (coverage.orders) raw.purchaseOrders = structuredClone(data?.purchaseOrders ?? []);
  } catch (error) {
    if (cache.get(db) === cached) cache.delete(db);
    throw error;
  }
}

type Reference = { id: string; name: string; url?: string };

function references(raw: Detail) {
  const refs = new Map<string, Reference>();
  let failed = 0;
  function visit(value: unknown): void {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'files' && key !== 'planViews') {
        visit(child);
        continue;
      }
      if (child == null) continue;
      if (!Array.isArray(child)) { failed++; continue; }
      for (const file of child) {
        if (!z.guid().safeParse(file?.id).success) { failed++; continue; }
        const id: string = file.id;
        const previous = refs.get(id);
        const name = typeof file.name === 'string' && !file.name.includes('://')
          ? file.name.split(/[?#]/)[0].replace(/[\\/\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, '_').trim().slice(0, 200) : '';
        refs.set(id, { id, name: name || previous?.name || 'Attachment',
          url: typeof file.url === 'string' && file.url ? file.url : previous?.url });
      }
    }
  }
  visit(raw);
  return { refs, failed };
}

export async function syncFiles(db: Db, kind: Kind, raw: Detail) {
  const { refs, failed } = references(raw);
  const result = { created: 0, unchanged: 0, failed };
  if (!refs.size) return result;

  // A held or conflicting owner must never gain access to another record's files.
  const [owner] = (await db.execute<{payload: string}>(sql`
    select payload from proposals.dt_history where kind=${kind} and source_id=${raw.id} and published`)).rows;
  const published = owner && decode(owner);
  const known = published && published.id === raw.id ? references(published).refs : new Map<string, Reference>();
  const files = [...refs.keys()].flatMap(id => known.has(id) ? [known.get(id)!] : []);
  result.failed += refs.size - files.length;
  if (!files.length) return result;

  // Bind all references in one transaction, without exposing source URLs in
  // labels, logs or SQL. File transfer happens afterwards, outside any lock.
  const pending = await db.transaction(async tx => {
    const names = files.map(({id, name}) => ({id, name}));
    await tx.execute(sql`
      insert into proposals.dt_history_files(source_id,name)
      select id,name from jsonb_to_recordset(${JSON.stringify(names)}::jsonb) as t(id text,name text)
      on conflict (source_id) do update set name=excluded.name
      where dt_history_files.name is distinct from excluded.name and excluded.name<>'Attachment'`);
    const ids = sql.param(files.map(file => file.id));
    await tx.execute(sql`
      insert into proposals.dt_history_links(kind,source_id,attachment_id)
      select ${kind},${raw.id},unnest(${ids}::text[]) on conflict do nothing`);
    const { rows } = await tx.execute<{source_id: string}>(sql`
      select f.source_id from proposals.dt_history_files f
      left join core.files c on f.file_id=c.id and f.attempted and c.module='proposals-history'
        and c.entity='dtools-file' and c.entity_id=lower(f.source_id)
        and c.storage_key='proposals-history/'||lower(f.source_id) and c.size>0 and c.sha256<>''
      where f.source_id=any(${ids}::text[]) and c.id is null order by f.source_id`);
    return rows;
  });
  result.unchanged = files.length - pending.length;
  for (const { source_id: id } of pending) {
    const saved = await captureFile(db, id, known.get(id)!).catch(() => ({ fileId: null }));
    await db.execute(sql`
      update proposals.dt_history_files set file_id=coalesce(${saved.fileId},file_id),
        note=${saved.fileId ? null : 'Private attachment unavailable. Retry sync.'},attempted=true
      where source_id=${id}`);
    if (saved.fileId) result.created++;
    else result.failed++;
  }
  return result;
}
