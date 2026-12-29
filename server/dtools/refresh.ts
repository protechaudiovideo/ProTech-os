// A single resumable reader serves the button, agent and scheduled job. Never run the
// retired transfer, replay historical approvals or call a D-Tools write endpoint.
import { handoffNewAcceptances } from '../projects/accepted-equipment';
import { resolvePendingLabor } from '../projects/transfer-labor';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { DToolsCount, DToolsRun, DToolsSyncStatus } from '@shared/dtools-sync';
import type { Db } from '../db';
import { env } from '../env';
import { audit } from '../core/audit';
import { dtoolsConfigured } from '../integrations/dtools';
import { sha256 } from '../lib/crypto';
import { conflict } from '../lib/http';
import { seal, sealingConfigured, unseal } from '../lib/seal';
import { getJobHealth } from '../platform/jobs';
import { applySale } from './sales';
import { applyProject, applyService } from './projects';
import { applyProducts } from './products';
import { enrichProject, syncFiles } from './extras';
import { failure, readDirectory, readRecord, verifyAccount, SourceError, type Kind, type Seed } from './source';
import { recordSummarySeal } from './records';

type Outcome = 'created' | 'updated' | 'unchanged' | 'review';
type Result = Seed & { outcome: Outcome; digest: string };
type Task = Seed & { attempts: number };
type Tx = Pick<Db, 'execute'>;
export const jobName = 'dtools-refresh';
const empty = (): DToolsCount => ({
  total: 0,
  processed: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  review: 0,
  failed: 0,
  amountCents: null,
});
const count = (run: DToolsRun, kind: string) => (run.counts[kind] ??= empty());
const issue = (run: DToolsRun, kind: string, id: string, message: string) => {
  if (run.issues.length < 150) run.issues.push({ kind, id, message });
};
const configured = () => dtoolsConfigured() && sealingConfigured();
async function latest(db: Tx) {
  const [row] = (
    await db.execute<DToolsRun>(sql`select id,status,phase,counts,issues,message,
    started_at as "startedAt",finished_at as "finishedAt" from core.dt_sync_runs order by id desc limit 1`)
  ).rows;
  return row
    ? {
        ...row,
        startedAt: new Date(row.startedAt).toISOString(),
        finishedAt: row.finishedAt ? new Date(row.finishedAt).toISOString() : null,
      }
    : null;
}
export async function syncStatus(db: Db): Promise<DToolsSyncStatus> {
  const [run, flags, archive, jobs] = await Promise.all([
    latest(db),
    db.execute(sql`select automatic,equipment_since from core.dt_sync_control`),
    db.execute(sql`select kind,count(*)::int n from core.dtools_archive group by kind`),
    getJobHealth(db),
  ]);
  return {
    equipmentSince: flags.rows[0]?.equipment_since ? new Date(String(flags.rows[0].equipment_since)).toISOString() : null,
    configured: configured(),
    automatic: flags.rows[0]?.automatic === true,
    scheduler: jobs.some((j) => j.name === jobName && j.active),
    run,
    archive: Object.fromEntries(archive.rows.map((r) => [String(r.kind), Number(r.n)])),
  };
}
export async function setAutomatic(db: Db, on: boolean) {
  await db.execute(sql`insert into core.dt_sync_control(automatic,next_run) values (${on},now())
    on conflict(id) do update set automatic=excluded.automatic,
    next_run=case when excluded.automatic then coalesce(core.dt_sync_control.next_run,now()) else null end`);
}
export async function startSync(db: Db, actor: string, scheduled = false) {
  if (!configured()) throw conflict('D-Tools credentials or private storage encryption are missing.');
  return db.transaction(async (tx) => {
    const first = await tx.execute(
      sql`insert into core.dt_sync_control(automatic) values (true) on conflict do nothing returning id`,
    );
    const ctrl = (await tx.execute(sql`select automatic,next_run<=now() as due from core.dt_sync_control for update`))
      .rows[0]!;
    const current = await latest(tx);
    if (current?.status === 'running') return current.id;
    if (scheduled && (!ctrl.automatic || !ctrl.due || first.rows.length)) return null;
    const row = (
      await tx.execute<{ id: number }>(
        sql`insert into core.dt_sync_runs(actor,message) values(${actor},'Checking D-Tools directories') returning id`,
      )
    ).rows[0]!;
    await tx.execute(sql`update core.dt_sync_control set next_run=now()+interval '24 hours'`);
    await audit(tx, null, {
      module: 'proposals',
      action: 'dtools.refresh.started',
      entity: 'sync',
      entityId: String(row.id),
      after: { actor, scheduled },
    });
    return row.id;
  });
}
async function queue(tx: Tx, run: DToolsRun, seeds: Seed[]) {
  for (let i = 0; i < seeds.length; i += 100) {
    const chunk = seeds.slice(i, i + 100);
    const inserted = await tx.execute(sql`insert into core.dt_sync_queue(run_id,kind,source_id,parent_id,sealed)
      select ${run.id},kind,id,parent,sealed from jsonb_to_recordset(${JSON.stringify(
        chunk.map((x) => ({
          id: x.id,
          parent: x.parent,
          kind: x.kind,
          sealed: seal(x.raw),
        })),
      )}::jsonb)
        as batch(id text,parent text,kind text,sealed text)
        on conflict do nothing returning kind`);
    if (inserted.rows.length !== chunk.length) throw new SourceError('Repeated record or conflicting parent');
    for (const r of inserted.rows) count(run, String(r.kind)).total++;
  }
}
async function save(tx: Tx, r: DToolsRun, lease: string) {
  const guard = await tx.execute(
    sql`update core.dt_sync_control set lease_until=now()+interval '6 minutes' where lease_owner=${lease} returning id`,
  );
  if (!guard.rows.length) throw conflict('Sync lease expired.');
  await tx.execute(sql`update core.dt_sync_runs set status=${r.status},phase=${r.phase},message=${r.message},
    counts=${JSON.stringify(r.counts)}::jsonb,issues=${JSON.stringify(r.issues)}::jsonb,
    finished_at=case when ${r.status}='running' then null else now() end where id=${r.id}`);
}
async function prepare(db: Db, r: DToolsRun, lease: string) {
  const opps = await readDirectory('opportunity');
  await verifyAccount(db, opps);
  const read = async (kind: Parameters<typeof readDirectory>[0]) => {
    count(r, kind);
    try {
      const rows = await readDirectory(kind);
      if (!rows.length && ['project', 'client', 'product'].includes(kind))
        throw new SourceError('Unexpected empty directory');
      return rows;
    } catch (e) {
      count(r, kind).failed++;
      issue(r, kind, 'directory', failure(e));
      return [];
    }
  };
  const projects = await read('project');
  const services = await read('service');
  const clients = await read('client');
  const linked = new Set([...opps, ...projects, ...services].map((s) => s.raw.clientId));
  const order = await read('order');
  const time = await read('time');
  const products = await read('product');
  // Resolve referenced clients before the jobs. Fetch all orders and time lines
  // once, and join only exact project IDs. Do not assume a contract starts billing.
  const seeds = [
    ...clients.filter((s) => linked.has(s.id)),
    ...opps,
    ...time,
    ...order,
    ...projects,
    ...services,
    ...clients.filter((s) => !linked.has(s.id)),
    ...products,
  ];
  await db.transaction(async (tx) => {
    await queue(tx, r, seeds);
    r.phase = 'client';
    r.message = 'Reading source details';
    await save(tx, r, lease);
  });
}
async function next(db: Db, r: DToolsRun): Promise<Task[]> {
  const rows = (
    await db.execute<{ kind: Kind; source_id: string; parent_id: string | null; sealed: string; attempts: number }>(sql`
    with head as (select kind from core.dt_sync_queue where run_id=${r.id} order by case kind when 'changeOrder' then 1 when 'quote' then 2 else 3 end,item_no limit 1)
    select q.kind,source_id,parent_id,sealed,attempts from core.dt_sync_queue q join head on q.kind=head.kind
    where q.run_id=${r.id} order by item_no limit 100`)
  ).rows;
  return rows.map((row) => ({
    kind: row.kind,
    id: row.source_id,
    parent: row.parent_id,
    attempts: row.attempts,
    raw: unseal<Record<string, unknown>>(row.sealed, {}),
  }));
}
async function apply(db: Db, r: DToolsRun, batch: Task[]) {
  const kind = batch[0]!.kind;
  const items: Seed[] = [];
  const children: Seed[] = [];
  const files = { created: 0, unchanged: 0, failed: 0 };
  for (const item of batch) {
    const detail = await readRecord(item);
    children.push(...detail.children);
    if (kind === 'project')
      await enrichProject(db, r.id, detail.raw, { orders: !r.counts.order?.failed, time: !r.counts.time?.failed });
    items.push({ ...item, raw: detail.raw });
  }
  const products =
    kind === 'product'
      ? await applyProducts(
          db,
          items.map((i) => i.raw),
        )
      : null;
  const prior = new Map<string, string>();
  if (kind === 'time' || kind === 'order') {
    const rows = await db.execute<{
      source_id: string;
      digest: string;
    }>(sql`select distinct on (source_id) source_id,digest from core.dt_sync_records
      where kind=${kind} and source_id=any(${sql.param(items.map((s) => s.id))}::text[]) and run_id<${r.id}
      order by source_id,run_id desc`);
    for (const row of rows.rows) prior.set(row.source_id, row.digest);
  }
  const records: Result[] = [];
  for (const [index, item] of items.entries()) {
    const { id, raw, parent } = item;
    const digest = sha256(JSON.stringify(raw));
    let outcome: Outcome;
    const child = kind === 'quote' || kind === 'changeOrder';
    const unlinked =
      child &&
      !(
        await db.execute(sql`select 1 from core.dt_sync_records r
      join proposals.dt_history h on h.source_id=r.source_id and h.kind=r.kind and h.published
       and r.parent_id is not distinct from h.parent_id
      where r.run_id=${r.id} and r.source_id=${parent}
       and r.kind=${kind === 'quote' ? 'opportunity' : 'project'}`)
      ).rows.length;
    if (unlinked) outcome = 'review';
    else
      switch (kind) {
        case 'product':
          outcome = products![index]!;
          break;
        case 'order':
        case 'time':
          outcome = prior.get(id) === digest ? 'unchanged' : prior.has(id) ? 'updated' : 'created';
          break;
        case 'opportunity':
        case 'quote':
          outcome = await applySale(db, kind, raw, parent);
          break;
        case 'service':
          outcome = await applyService(db, raw);
          break;
        default:
          outcome = await applyProject(db, kind, raw, parent);
      }
    if (!unlinked && !['order', 'product', 'time'].includes(kind)) {
      const historyKind =
        kind === 'changeOrder' ? 'change' : (kind as 'opportunity' | 'quote' | 'project' | 'client' | 'service');
      if (
        outcome !== 'review' ||
        (
          await db.execute(sql`select 1 from proposals.dt_history where kind=${historyKind} and source_id=${id}
        and published and parent_id is not distinct from ${parent}::text`)
        ).rows.length
      ) {
        const result = await syncFiles(db, historyKind, raw);
        files.created += result.created;
        files.unchanged += result.unchanged;
        files.failed += result.failed;
      }
    }
    records.push({ ...item, outcome, digest });
  }
  return { records, children, files };
}
async function checkpoint(db: Db, r: DToolsRun, lease: string, result: Awaited<ReturnType<typeof apply>>) {
  const { records, children, files } = result;
  const kind = records[0]!.kind;
  const group = count(r, kind);
  const total = files.created + files.unchanged + files.failed;
  if (total) {
    const f = count(r, 'file');
    f.created += files.created;
    f.unchanged += files.unchanged;
    f.failed += files.failed;
    f.total += total;
    f.processed += total;
    if (files.failed) issue(r, kind, records[0]!.id, 'Some attachments could not be copied');
  }
  const stored = records.map(({ outcome, raw, parent, id, digest }) => {
    group.processed++;
    group[outcome]++;
    if (outcome === 'review') {
      const ref =
        typeof raw.number === 'string' && /^[a-zA-Z0-9#._ -]{1,35}$/.test(raw.number) ? raw.number + ' · ' : '';
      issue(r, kind, id, ref + 'Check source identity or protected local changes');
    }
    const price =
      kind === 'order'
        ? raw.total
        : kind === 'time'
          ? raw.totalCost
          : ['project', 'quote', 'changeOrder', 'opportunity'].includes(kind)
            ? raw.price
            : null;
    if (typeof price === 'number' && Number.isFinite(price))
      group.amountCents = (group.amountCents ?? 0) + Math.round(price * 100);
    return {
      id,
      parent,
      outcome,
      digest,
      sealed: seal(raw),
      summary: recordSummarySeal(kind, id, parent, outcome, raw),
    };
  });
  r.phase = kind;
  r.message = 'Refreshing linked records';
  await db.transaction(async (tx) => {
    await queue(tx, r, children);
    await tx.execute(sql`insert into core.dt_sync_records(run_id,kind,source_id,parent_id,outcome,digest,sealed,summary_sealed)
      select ${r.id},${kind},id,parent,outcome,digest,sealed,summary from jsonb_to_recordset(${JSON.stringify(stored)}::jsonb)
        as batch(id text,parent text,outcome text,digest text,sealed text,summary text)`);
    await tx.execute(sql`delete from core.dt_sync_queue where run_id=${r.id} and kind=${kind}
      and source_id=any(${sql.param(records.map((s) => s.id))}::text[])`);
    await save(tx, r, lease);
  });
}
async function finish(db: Db, r: DToolsRun, lease: string, failed?: string) {
  if (!failed) {
    // Visibility gaps are actionable. A withdrawn record may still be needed for historical work.
    const missing = await db.execute<{ kind: string; source_id: string }>(sql`
      with known as (
        select case when kind='change' then 'changeOrder' else kind end as kind,source_id
          from proposals.dt_history where published
        union select 'product',dtools_id from core.products where dtools_id is not null
        union select 'product',source_id from core.dtools_product_sources
        union select 'project',dtools_id from core.projects where dtools_id is not null
        union select 'client',dtools_id from core.customers where dtools_id is not null
      )
      select k.kind,k.source_id from known k
      where not exists(select 1 from core.dt_sync_records s where s.run_id=${r.id} and s.kind=k.kind and s.source_id=k.source_id)
      order by kind,source_id`);
    for (const { kind, source_id } of missing.rows) {
      if (r.counts[kind]?.failed) continue;
      count(r, kind).review++;
      issue(r, kind, source_id, 'Previously linked record absent from D-Tools. Kept in ProTech OS.');
    }
  }
  const partial = Object.values(r.counts).some((c) => c.failed || c.review || c.processed !== c.total);
  r.status = failed ? 'failed' : partial ? 'partial' : 'complete';
  r.phase = 'Finished';
  r.message =
    failed ??
    (partial ? 'Some records need review. Existing local work was kept.' : 'All available directories checked.');
  await db.transaction(async (tx) => {
    await save(tx, r, lease);
    await tx.execute(sql`delete from core.dt_sync_queue where run_id=${r.id}`);
    // Retain the last two snapshots per ID. A disappearing source never implies a local deletion.
    await tx.execute(sql`delete from core.dt_sync_records r using
      (select run_id,kind,source_id,row_number() over(partition by kind,source_id order by run_id desc) n
       from core.dt_sync_records) x where x.n>2 and r.run_id=x.run_id and r.kind=x.kind and r.source_id=x.source_id`);
    await audit(tx, null, {
      module: 'proposals',
      action: 'dtools.refresh.' + r.status,
      entity: 'sync',
      entityId: String(r.id),
      after: { counts: r.counts, message: r.message },
    });
  });
  if (!failed) {
    await handoffNewAcceptances(db, r.id);
    await resolvePendingLabor(db, r.id);
  }
}
export async function advance(db: Db, budgetMs = 15000) {
  const lease = randomUUID();
  const acquired = await db.execute(sql`update core.dt_sync_control set lease_owner=${lease},
    lease_until=now()+interval '6 minutes' where (lease_until is null or lease_until<now())
    and exists(select 1 from core.dt_sync_runs where status='running') returning id`);
  if (!acquired.rows.length) return;
  try {
    const run = await latest(db);
    if (!run || run.status !== 'running') return;
    const until = Date.now() + budgetMs;
    if (run.phase === 'Directories') {
      try {
        await prepare(db, run, lease);
      } catch (e) {
        await finish(db, run, lease, failure(e));
        return;
      }
    }
    while (Date.now() < until) {
      const rows = await next(db, run);
      if (!rows.length) {
        await finish(db, run, lease);
        return;
      }
      // No cursor is advanced until the corresponding sealed records are persisted.
      while (rows.length && Date.now() < until) {
        const head = rows[0]!;
        const batch = rows.splice(
          0,
          head.attempts === 0 && (head.kind === 'time' || head.kind === 'product') ? 100 : 1,
        );
        const updated = structuredClone(run);
        try {
          const result = await apply(db, run, batch);
          await checkpoint(db, updated, lease, result);
          Object.assign(run, updated);
        } catch (e) {
          const msg = failure(e);
          const attempts = head.attempts + 1;
          run.phase = head.kind;
          if (attempts < 3) {
            await db.execute(sql`update core.dt_sync_queue set attempts=${attempts} where run_id=${run.id}
              and kind=${head.kind} and source_id=${head.id}`);
            run.message = 'Retrying · ' + msg;
            await save(db, run, lease);
            return;
          }
          const c = count(run, head.kind);
          c.failed++;
          c.processed++;
          issue(run, head.kind, head.id, msg);
          await db.transaction(async (tx) => {
            await tx.execute(
              sql`delete from core.dt_sync_queue where run_id=${run.id} and kind=${head.kind} and source_id=${head.id}`,
            );
            await save(tx, run, lease);
          });
          if (msg === 'D-Tools API response 401' || msg === 'D-Tools API response 403') {
            await finish(db, run, lease, 'Check D-Tools access · ' + msg);
            return;
          }
        }
      }
    }
  } finally {
    await db.execute(sql`update core.dt_sync_control set lease_owner=null,lease_until=null where lease_owner=${lease}`);
  }
}
export async function scheduledRefresh(db: Db) {
  if (env().VERCEL_ENV !== 'production') return 'Production only';
  const [row] = (
    await db.execute(sql`select automatic and next_run<=now() as due,
    exists(select 1 from core.dt_sync_runs where status='running') as running from core.dt_sync_control`)
  ).rows;
  if (!row?.running && !row?.due) return 'No refresh due';
  if (!row.running) await startSync(db, 'schedule', true);
  await advance(db, 110000);
  const r = await latest(db);
  if (r?.status === 'failed') throw new Error(r.message);
  return r?.status;
}
