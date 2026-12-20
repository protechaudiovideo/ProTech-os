// Native Proposals rows index the original documents. Existing local content,
// approval state and version numbers remain authoritative and are never replaced.
import { sql } from 'drizzle-orm';
import type { Db } from '../../db';
import { normName, normEmail, normPhone } from '../../crm/matching';
import { opportunityStage } from '../../datamove/dtools/move';
import { buildImportedQuote } from '../../datamove/dtools/quote-content';
import { opportunityLite, quoteDetail } from '../../datamove/dtools/shapes';
import { conflict } from '../../lib/http';
import { newId } from '../ids';
import { decode, label, type Row } from './history-snapshot';

type Client = { id:string; name:string; customer_id:string|null; email:string; phone:string };
type Opportunity = { id:string; client_id:string; name:string; dtools_id:string|null; source:string };
type Quote = { id:string; opportunity_id:string; number:string; version:number; dtools_id:string|null; source:string; title:string; lines:number };
type Link = { kind:string; source_id:string; local_id:string|null; note:string|null };
const day = (v?: string|null) => v?.match(/^\d{4}-\d\d-\d\d/)?.[0] ?? '';
const compact = (s:string) => s.toLowerCase().replace(/\s+/g,' ').trim();

export async function matchHistory(db: Db) {
  const records = (await db.execute<Row>(sql`select * from proposals.dt_history
    where kind in ('client','opportunity','quote') order by kind,number,source_id`)).rows;
  const clients = (await db.execute<Client>(sql`select id, name, email, phone, customer_id from proposals.clients where tenant_id='protech'`)).rows;
  const opportunities = (await db.execute<Opportunity>(sql`select id, client_id, name, dtools_id, source
    from proposals.opportunities where tenant_id='protech'`)).rows;
  const quotes = (await db.execute<Quote>(sql`select id, opportunity_id, number, version::int, dtools_id, source,
    content::jsonb->>'title' as title,jsonb_array_length(content::jsonb->'lines') as lines
    from proposals.quotes where tenant_id='protech'`)).rows;
  const customerMap = new Map((await db.execute<{source:string;id:string}>(sql`
    select c.dtools_id as source, coalesce(c.merged_into_id,c.id) as id from core.customers c
    join core.customers live on live.id=coalesce(c.merged_into_id,c.id)
    where c.dtools_id is not null and live.removed_at is null and live.merged_into_id is null`)).rows.map(c=>[c.source,c.id]));
  const links: Link[] = [];
  const clientIds = new Map<string,string>();
  const oppIds = new Map<string,string>();
  const newClients: Client[] = [];
  const newOpps: (Opportunity & {stage:string;budget:number;target:string;created:string})[] = [];
  const newQuotes: (Quote & {status:string;expires:string;total:number;content:string;created:string})[] = [];
  const reviews: string[] = [], empty: string[] = [], differences: string[] = [];
  function link(r: Row, id: string|null, note: string|null = null) {
    links.push({kind:r.kind, source_id:r.source_id, local_id:id, note});
    if (note) reviews.push((r.number || r.kind) + ' — ' + note);
  }
  // Previously linked opportunities are also strong evidence of client identity.
  const clientLinks = new Map<string,Set<string>>();
  for (const r of records.filter(x=>x.kind==='opportunity')) {
    const current = opportunities.find(o=>o.dtools_id===r.source_id);
    if (current && r.parent_id) {
      const ids = clientLinks.get(r.parent_id) ?? new Set<string>();
      ids.add(current.client_id);
      clientLinks.set(r.parent_id,ids);
    }
  }
  for (const r of records.filter(x=>x.kind==='client')) {
    const d = decode(r);
    const customer = customerMap.get(r.source_id) ?? null;
    const ids = clientLinks.get(r.source_id) ?? new Set<string>();
    if (customer) for (const c of clients) if (c.customer_id===customer) ids.add(c.id);
    let id = [...ids][0];
    if (ids.size>1 || (id && customer && clients.some(c=>c.id===id && c.customer_id && c.customer_id!==customer))) {
      link(r,null,'Client links disagree'); continue;
    }
    if (!id) {
      const email = label(d.email), phone = label(d.phone)||label(d.mobile);
      const possible = clients.filter(c=>normName(c.name)===normName(r.title) ||
        (!!normEmail(email) && normEmail(email)===normEmail(c.email)) ||
        (!!normPhone(phone) && normPhone(phone)===normPhone(c.phone)));
      if (possible.length) { link(r,null,'Possible existing client'); continue; }
      id = newId('cl');
      const client = {id, name:r.title.slice(0,120), customer_id:customer, email:email.slice(0,254), phone:phone.slice(0,50)};
      clients.push(client);
      newClients.push(client);
    }
    clientIds.set(r.source_id,id);
    link(r,id);
  }
  for (const r of records.filter(x=>x.kind==='opportunity')) {
    const old = opportunities.find(o=>o.dtools_id===r.source_id);
    const client = clientIds.get(r.parent_id ?? '');
    if (old) {
      if (old.source!=='dtools' || (client && old.client_id!==client)) { link(r,null,'Existing owner differs'); continue; }
      oppIds.set(r.source_id,old.id); link(r,old.id); continue;
    }
    if (!client || opportunities.some(o=>!o.dtools_id && o.client_id===client && compact(o.name)===compact(r.title))) {
      link(r,null,'Check client or existing opportunity'); continue;
    }
    const o=opportunityLite.parse(decode(r));
    const added = {id:newId('op'),client_id:client,name:r.title.slice(0,120),source:'dtools',dtools_id:r.source_id,
      stage:opportunityStage(o),budget:Math.max(0,Math.round(100*(o.budget ?? o.price ?? 0))),
      target:day(o.actualCloseDate)||day(o.estimatedCloseDate),created:o.createdDate || ''};
    newOpps.push(added);
    oppIds.set(r.source_id,added.id); link(r,added.id);
  }
  const versions = records.filter(x=>x.kind==='quote').map(r=>({r,d:decode(r)}))
    .sort((a,b)=>Number(a.d.version??1)-Number(b.d.version??1) || label(a.d.createdDate).localeCompare(label(b.d.createdDate)));
  for (const {r,d} of versions) {
    const opp=oppIds.get(r.parent_id ?? '');
    const old=quotes.find(q=>q.dtools_id===r.source_id);
    const n = 'DT-'+(r.number||r.source_id);
    if (!Array.isArray(d.items) || !d.items.length) empty.push(n);
    if (old) {
      if (old.source!=='dtools'||old.opportunity_id!==opp) { link(r,null,'Existing proposal link differs'); continue; }
      if (Array.isArray(d.items) && old.lines!==d.items.length) differences.push(n);
      link(r,old.id); continue;
    }
    if (!opp || quotes.some(q=>q.number===n || (!q.dtools_id && q.opportunity_id===opp && compact(q.title)===compact(r.title)))) {
      link(r,null,'Check existing proposal or opportunity'); continue;
    }
    const parsed=quoteDetail.safeParse(d);
    if (!parsed.success || (Array.isArray(d.items) && parsed.data.items.length!==d.items.length)) {
      link(r,null,'Source lines need review'); continue;
    }
    const q=parsed.data;
    const built=buildImportedQuote(q,{opportunityName:r.title});
    const version=1+Math.max(0,...quotes.filter(other=>other.opportunity_id===opp).map(other=>other.version));
    const added={id:newId('qt'),opportunity_id:opp,number:n,version,dtools_id:r.source_id,source:'dtools',
      title:built.content.title,lines:built.content.lines.length,status:built.status,expires:day(q.validUntilDate),
      total:built.totals.totalCents,content:JSON.stringify(built.content),created:q.createdDate||''};
    newQuotes.push(added); quotes.push(added);
    link(r,added.id);
    if (built.skippedLines.length || built.notes.length) differences.push(n);
  }
  const summary={newClients:newClients.length,newOpportunities:newOpps.length,newQuotes:newQuotes.map(q=>q.number),
    linkedQuotes:links.filter(l=>l.kind==='quote'&&l.local_id).length, reviews, empty, differences};
  return {summary,links,newClients,newOpps,newQuotes};
}

// Publish once under both locks. All child records, file visibility and new
// directory entries commit together or roll back together.
export async function publishHistory(db:Db,actor:string, expected:string) {
  return db.transaction(async tx=>{
    const run=(await tx.execute(sql`select * from proposals.dt_history_run where id=1 for update`)).rows[0];
    if (!run || run.published_at || run.lease_until) throw conflict('Transfer unavailable or already complete.');
    const pending=await tx.execute(sql`select 1 from proposals.dt_history where payload is null
      union all select 1 from proposals.dt_history_files where not attempted limit 1`);
    if (pending.rows.length) throw conflict('The source check is incomplete.');
    const tenant=(await tx.execute(sql`select revision from proposals.tenants where id='protech' for update`)).rows[0];
    if (!tenant || String(tenant.revision)!==expected) throw conflict('Workspace changed. Refresh and review the results again.');
    const {summary,links,newClients,newOpps,newQuotes}=await matchHistory(tx as unknown as Db);
    const now=new Date().toISOString();
    const revision=Number(tenant.revision)+1;
    await tx.execute(sql`insert into proposals.clients (id,tenant_id,name,customer_id,email,phone,rev,created_at,updated_at)
      select id,'protech',name,customer_id,email,phone,${revision},${now},${now}
      from jsonb_to_recordset(${JSON.stringify(newClients)}::jsonb) as c(id text,name text,customer_id uuid,email text,phone text)`);
    await tx.execute(sql`insert into proposals.opportunities (id,tenant_id,client_id,name,source,dtools_id,stage,budget_cents,target_date,rev,created_at,updated_at)
      select id,'protech',client_id,name,'dtools',dtools_id,stage,budget,target,${revision},coalesce(nullif(created,''),${now}),${now}
      from jsonb_to_recordset(${JSON.stringify(newOpps)}::jsonb) as o(id text,client_id text,name text,dtools_id text,stage text,budget bigint,target text,created text)`);
    await tx.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,total_cents,rev,created_at,updated_at,source,dtools_id)
      select id,'protech',opportunity_id,number,version,status,expires,content,total,${revision},coalesce(nullif(created,''),${now}),${now},'dtools',dtools_id
      from jsonb_to_recordset(${JSON.stringify(newQuotes)}::jsonb) as q(id text,opportunity_id text,number text,version int,status text,expires text,content text,total bigint,created text,dtools_id text)`);
    await tx.execute(sql`update proposals.dt_history h set local_id=l.local_id,note=l.note
      from jsonb_to_recordset(${JSON.stringify(links)}::jsonb) as l(kind text,source_id text,local_id text,note text)
      where h.kind=l.kind and h.source_id=l.source_id`);
    await tx.execute(sql`update proposals.dt_history set published=true`);
    await tx.execute(sql`update proposals.tenants set revision=${revision},updated_at=${now} where id='protech'`);
    await tx.execute(sql`update proposals.dt_history_run set published_at=now(),published_by=${actor},summary=${JSON.stringify(summary)}::jsonb where id=1`);
    await tx.execute(sql`insert into core.audit_log(actor_user_id,actor_kind,module,action,after)
      values(${actor},'user','proposals','history.published',${JSON.stringify(summary)}::jsonb)`);
    return summary;
  });
}
