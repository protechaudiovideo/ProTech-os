// Refresh the sealed D-Tools originals and their directory entries atomically.
// Never call quote acceptance, native version creation, or the retired importer.
import { isDeepStrictEqual } from 'node:util';
import { sql } from 'drizzle-orm';
import { LIMITS } from '@shared/proposals/constants';
import type { Db } from '../db';
import { opportunityStage } from '../datamove/dtools/move';
import { buildImportedQuote } from '../datamove/dtools/quote-content';
import { opportunityLite, quoteDetail, type DtOpportunity, type DtQuote } from '../datamove/dtools/shapes';
import { seal } from '../lib/seal';
import { newId } from '../proposals/ids';
import { decode, label, type Detail, type Row } from '../proposals/os/history-snapshot';

type Result = 'created' | 'updated' | 'unchanged' | 'review';
type Mirror = { id: string | null; change: Result; note?: string };
type Context = {
  tx: Pick<Db, 'execute'>;
  raw: Detail;
  parent: string;
  previous?: Detail;
  linked: string | null;
  rev: number;
  now: string;
};
const review = (note: string, id: string | null = null): Mirror => ({ id, change: 'review', note });
const day = (v?: string | null) => v?.match(/^\d{4}-\d\d-\d\d/)?.[0] ?? '';
const validId = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
const cents = (o: DtOpportunity) => Math.max(0, Math.round(100 * (o.budget && o.budget > 0 ? o.budget : o.price ?? 0)));
const name = (o: DtOpportunity) => (label(o.name) || label(o.number) || 'Opportunity from D-Tools').slice(0, LIMITS.name);
const stageOf = (o: DtOpportunity) => /^(accepted|approved)$/i.test(o.stage ?? '') ? 'won' : opportunityStage(o);
const target = (o: DtOpportunity) => (closed(stageOf(o)) && day(o.actualCloseDate)) || day(o.estimatedCloseDate);
const closed = (stage: string) => stage === 'won' || stage === 'lost';

async function opportunity(ctx: Context): Promise<Mirror> {
  const { tx, raw, parent, rev, now, linked } = ctx;
  const o = opportunityLite.parse(raw);
  if (!Number.isSafeInteger(cents(o)) || !(o.stage || o.systemState || o.stageGroup)) return review('Incomplete opportunity.');
  const stage = stageOf(o);
  const old = (await tx.execute<{
    id: string; source: string; client_id: string; name: string; stage: string; budget: number; target_date: string;
    native_work: boolean; project: boolean; deleted: boolean;
  }>(sql`select o.id,o.source,o.client_id,o.name,o.stage,o.budget_cents::float8 budget,o.target_date,
      o.deleted_at is not null as deleted,
      exists(select 1 from proposals.quotes q where q.opportunity_id=o.id and q.source<>'dtools' and q.status<>'declined') native_work,
      exists(select 1 from proposals.projects p where p.opportunity_id=o.id) project
    from proposals.opportunities o where o.tenant_id='protech' and o.dtools_id=${o.id}`)).rows[0];
  if ((old && old.source !== 'dtools') || (linked && linked !== old?.id)) return review('Local opportunity link differs.');
  // Keep the exact source link and refresh history only. Filtering deleted rows
  // out of the lookup above would make a later sync try to insert them again.
  if (old?.deleted) {
    return stage === 'won' || [o.stageGroup, o.systemState].some(s => /^(accepted|approved)$/i.test(s ?? ''))
      ? review('A deleted opportunity is now marked won in D-Tools.', old.id)
      : { id: old.id, change: 'unchanged' };
  }

  // Require a prior source link or the exact CRM identity, including a folded duplicate.
  // Names can flag possible duplicates, but cannot establish identity.
  const client = (await tx.execute<{
    customer: string | null; display_name: string; email: string; phone: string;
    client: string | null; clients: string[]; published: boolean | null; removed: boolean;
  }>(sql`select live.id customer,live.display_name,coalesce(live.email,'') email,coalesce(live.mobile,live.phone,'') phone,
      h.local_id client,h.published,(c.id is not null and live.id is null) removed,
      array(select id from proposals.clients where tenant_id='protech' and customer_id=live.id) clients
    from (select ${parent}::text src) p
    left join proposals.dt_history h on h.kind='client' and h.source_id=p.src
    left join core.customers c on c.dtools_id=p.src
    left join core.customers live on live.id=coalesce(c.merged_into_id,c.id)
      and live.removed_at is null and live.merged_into_id is null`)).rows[0]!;
  const ids = new Set([client.client, ...client.clients, old?.client_id].filter(Boolean) as string[]);
  if (client.removed || client.published === false || ids.size > 1) return review('Client links disagree.');
  let clientId = [...ids][0];
  if (clientId) {
    const exact = await tx.execute(sql`select 1 from proposals.clients where tenant_id='protech' and id=${clientId}
      and (customer_id is null or customer_id=${client.customer} or ${client.customer}::uuid is null)`);
    if (!exact.rows.length || (!client.client && !client.clients.length && !linked)) return review('Check client identity.');
    if (!old && (await tx.execute(sql`select 1 from proposals.opportunities where tenant_id='protech' and client_id=${clientId}
      and deleted_at is null and dtools_id is null and lower(trim(name))=lower(${name(o)}) limit 1`)).rows.length) return review('Possible existing opportunity.');
  } else {
    if (!client.customer || !client.display_name) return review('No exact client link.');
    if ((await tx.execute(sql`select 1 from proposals.clients where tenant_id='protech' and
      (lower(trim(name))=lower(trim(${client.display_name})) or (email<>'' and lower(email)=lower(${client.email}))) limit 1`)).rows.length) {
      return review('Possible existing client.');
    }
    clientId = newId('cl');
    await tx.execute(sql`insert into proposals.clients(id,tenant_id,name,customer_id,email,phone,rev,created_at,updated_at)
      values(${clientId},'protech',${client.display_name.slice(0,LIMITS.name)},${client.customer},
        ${client.email.slice(0,254)},${client.phone.slice(0,50)},${rev},${now},${now})`);
  }
  if (client.published && !client.client) {
    await tx.execute(sql`update proposals.dt_history set local_id=${clientId}
      where kind='client' and source_id=${parent} and local_id is null and published`);
  }

  if (!old) {
    const id = newId('op');
    await tx.execute(sql`insert into proposals.opportunities
      (id,tenant_id,client_id,name,stage,budget_cents,target_date,source,dtools_id,rev,created_at,updated_at)
      values(${id},'protech',${clientId},${name(o)},${stage},${cents(o)},${target(o)},'dtools',${o.id},${rev},${o.createdDate || now},${now})`);
    return { id, change: 'created' };
  }
  // A stage transition can lock a native draft or reopen a contracted job.
  // Leave such changes in the source view for an explicit decision.
  const before = ctx.previous ? opportunityLite.parse(ctx.previous) : null;
  const guarded = old.stage !== stage && (old.project || (old.native_work && (closed(stage) || closed(old.stage))) ||
    (before && old.stage !== stageOf(before)));
  const next = {
    stage: guarded ? old.stage : stage,
    name: o.name && before && old.name === name(before) ? name(o) : old.name,
    budget: (o.budget != null || o.price != null) && (old.budget === 0 || (before && old.budget === cents(before)))
      ? cents(o) : old.budget,
    target: ('actualCloseDate' in raw || 'estimatedCloseDate' in raw) && before && old.target_date === target(before)
      ? target(o) : old.target_date,
  };
  const changed = next.stage !== old.stage || next.name !== old.name || next.budget !== old.budget || next.target !== old.target_date;
  if (changed) {
    await tx.execute(sql`update proposals.opportunities set name=${next.name},stage=${next.stage},budget_cents=${next.budget},
      target_date=${next.target},rev=${rev},updated_at=${now} where id=${old.id} and source='dtools' and tenant_id='protech'`);
  }
  if (guarded) return review('Stage differs from protected local work.', old.id);
  return { id: old.id, change: changed ? 'updated' : 'unchanged' };
}

async function quote(ctx: Context, q: DtQuote): Promise<Mirror> {
  const { tx, parent, linked, rev, now } = ctx;
  const opp = (await tx.execute<{id: string; name: string; parent_id: string; deleted: boolean}>(sql`
    select o.id,o.name,h.parent_id,o.deleted_at is not null as deleted from proposals.opportunities o
    join proposals.dt_history h on h.kind='opportunity' and h.source_id=o.dtools_id and h.local_id=o.id and h.published
    where o.tenant_id='protech' and o.source='dtools' and o.dtools_id=${parent}`)).rows[0];
  if (!opp || (q.clientId && opp.parent_id !== q.clientId)) return review('No exact opportunity link.');
  const old = (await tx.execute<{
    id: string; source: string; opportunity_id: string; protected: boolean;
  }>(sql`select q.id,q.source,q.opportunity_id,
      (accepted_publication_id is not null or acceptance_snapshot is not null
      or exists(select 1 from proposals.projects p where p.quote_id=q.id)
      or exists(select 1 from proposals.publications p where p.quote_id=q.id)) protected
    from proposals.quotes q where q.tenant_id='protech' and q.dtools_id=${q.id}`)).rows[0];
  if ((old && (old.source !== 'dtools' || old.opportunity_id !== opp.id || old.protected)) || (linked && linked !== old?.id)) {
    return review('Protected quote or conflicting opportunity link.');
  }
  const built = buildImportedQuote(q, { opportunityName: opp.name });
  const total = built.dtoolsTotalCents;
  if (total === null || !Number.isSafeInteger(total)) return review('Missing source price.');
  const content = JSON.stringify(built.content);
  // A reopened quote can retain a historical accepted date.
  const state = q.state || q.systemState || '';
  const status = /^(draft|open|in progress|reopened)$/i.test(state) ? 'open'
    : /^(sent|presented)$/i.test(state) ? 'presented' : built.status;
  if (opp.deleted) {
    // Existing versions remain untouched. New versions have source history only.
    const id = old?.id ?? null;
    return status === 'accepted' ? review('A quote for a deleted opportunity is now marked accepted in D-Tools.', id)
      : { id, change: 'unchanged' };
  }
  const expires = day(q.validUntilDate);
  if (old) {
    // Only immutable imported rows can be refreshed. Native revisions have their
    // own IDs and never share this update, even when copied from an import.
    const updated = await tx.execute(sql`update proposals.quotes set status=${status},expires_on=${expires},
      content=${content},total_cents=${total},rev=${rev},updated_at=${now}
      where tenant_id='protech' and source='dtools' and id=${old.id}
        and (status<>${status} or expires_on<>${expires} or content<>${content} or total_cents<>${total}) returning id`);
    return { id: old.id, change: updated.rows.length ? 'updated' : 'unchanged' };
  }
  const base = 'DT-' + (label(q.number) || q.id);
  const candidates = [base, base + '-v' + (q.version ?? 1), base + '-' + q.id];
  const taken = (await tx.execute<{number: string; source: string}>(sql`select number,source from proposals.quotes
    where tenant_id='protech' and (number=any(${sql.param(candidates)}::text[])
      or (opportunity_id=${opp.id} and source<>'dtools' and lower(content::jsonb->>'title')=lower(${built.content.title})))`)).rows;
  const number = candidates.find(n => !taken.some(t => t.number === n));
  if (!number || taken.some(t => t.source !== 'dtools')) return review('Possible existing proposal.');
  const id = newId('qt');
  await tx.execute(sql`insert into proposals.quotes
    (id,tenant_id,opportunity_id,number,version,status,expires_on,content,total_cents,rev,created_at,updated_at,source,dtools_id)
    select ${id},'protech',${opp.id},${number},coalesce(max(version),0)+1,${status},${expires},${content},${total},
      ${rev},${q.createdDate || now},${now},'dtools',${q.id} from proposals.quotes
    where tenant_id='protech' and opportunity_id=${opp.id}`);
  return { id, change: 'created' };
}

/** Called only by the company-verified sync. The caller audits the batch. */
export async function applySale(db: Db, kind: 'opportunity' | 'quote', raw: Detail, parentId: string | null): Promise<Result> {
  const id = raw.id;
  const owner = kind === 'quote' ? raw.opportunityId : raw.clientId;
  const parent = parentId || owner;
  if (!validId(id) || !validId(parent) || (owner && owner !== parent)) return 'review';
  // Never replace a complete document with a list header or partial line list.
  const detail = kind === 'quote' ? quoteDetail.parse(raw) : null;
  if (detail && (!Array.isArray(raw.items) || detail.items.length !== raw.items.length ||
      (!detail.state && !detail.systemState && !detail.acceptedDate) ||
      new Set(detail.items.map(i => String(i.id))).size !== detail.items.length)) return 'review';
  return db.transaction(async tx => {
    // Same single-writer lock as server/proposals/db. No network calls while held.
    await tx.execute(sql`select pg_advisory_xact_lock(724001)`);
    const workspace = (await tx.execute(sql`select revision from proposals.tenants where id='protech' for update`)).rows[0];
    if (!workspace) return 'review';
    const old = (await tx.execute<Row & {published: boolean; note: string | null}>(sql`
      select * from proposals.dt_history where kind=${kind} and source_id=${id} for update`)).rows[0];
    if (old && (!old.published || (old.parent_id && old.parent_id !== parent))) return 'review';
    const previous = old && decode(old);
    if (previous && (previous.id !== id || Date.parse(label(previous.modifiedDate)) > Date.parse(label(raw.modifiedDate)))) return 'review';
    const now = new Date().toISOString();
    const rev = Number(workspace.revision) + 1;
    const ctx = { tx, raw, parent, previous, linked: old?.local_id ?? null, rev, now };
    const result = await (detail ? quote(ctx, detail) : opportunity(ctx));
    // If the current owner cannot be verified, the separate sync report keeps
    // the remote evidence. Do not silently detach or substitute a linked original.
    if (old?.local_id && !result.id) return 'review';
    const note = result.note ?? null;
    const changed = !old || old.parent_id !== parent || old.local_id !== result.id || old.note !== note || !isDeepStrictEqual(raw, previous);
    if (changed) {
      await tx.execute(sql`insert into proposals.dt_history(kind,source_id,parent_id,number,title,payload,local_id,note,published)
        values(${kind},${id},${parent},${label(raw.number)},${label(raw.name) || label(raw.number) || kind},${seal(raw)},${result.id},${note},true)
        on conflict(kind,source_id) do update set parent_id=excluded.parent_id,number=excluded.number,title=excluded.title,
          payload=excluded.payload,local_id=excluded.local_id,note=excluded.note`);
    }
    if (changed || result.change === 'created' || result.change === 'updated') {
      await tx.execute(sql`update proposals.tenants set revision=${rev},updated_at=${now} where id='protech'`);
    }
    return changed && result.change === 'unchanged' ? 'updated' : result.change;
  });
}
