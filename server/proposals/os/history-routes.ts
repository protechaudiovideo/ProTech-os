import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { seesFinances } from '@shared/money';
import { currentPrincipal, requireAdmin, requireModule } from '../../access/middleware';
import { canRead } from '../../crm/hub';
import type { Db } from '../../db';
import { audit } from '../../core/audit';
import { badRequest, conflict, forbidden, notFound, parseBody } from '../../lib/http';
import { DToolsError } from '../../integrations/dtools';
import { beginSnapshot, nextBatch, decode, type Row } from './history-snapshot';
import { matchHistory, publishHistory } from './history-match';
import { sendHistoryFile } from './history-files';

async function review(db: Db) {
  const run = (await db.execute(sql`select published_at,summary,lease_until from proposals.dt_history_run where id=1`)).rows[0];
  if (!run) return {state:'new'};
  const groups = (await db.execute<{kind:string;total:number;ready:number}>(sql`
    select kind,count(*)::int total,count(payload)::int ready from proposals.dt_history group by kind
    union all select 'attachments',count(*)::int,count(*) filter(where attempted)::int from proposals.dt_history_files
    order by kind`)).rows;
  const failed=(await db.execute(sql`select note, count(*)::int as n from proposals.dt_history_files
    where attempted and file_id is null group by note order by note`)).rows;
  if (run.published_at) return {state:'published',groups,failed,summary:run.summary};
  if (run.lease_until || groups.some(g=>g.ready<g.total)) return {state:'reading',groups,failed};
  const tenant=(await db.execute(sql`select revision from proposals.tenants where id='protech'`)).rows[0];
  return {state:'review',groups,failed,revision:String(tenant?.revision),summary:(await matchHistory(db)).summary};
}

const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('prepare')}), z.object({action:z.literal('continue')}),
  z.object({action:z.literal('retry')}),
  z.object({action:z.literal('publish'),revision:z.string().regex(/^\d+$/)}),
]);
const href=(r:Row)=>'/proposals/history/'+r.kind+'/'+encodeURIComponent(r.source_id);
const item=(r:Row)=>({kind:r.kind,id:r.source_id,number:r.number,title:r.title,href:href(r)});

// Do not serve raw integration responses or signed storage URLs to the browser.
function clean(value:unknown, finance:boolean, admin:boolean):unknown {
  if (Array.isArray(value)) return value.map(x=>clean(x,finance,admin));
  if (typeof value==='string') return value.replace(/https?:\/\/[^\s<>"']+\?[^\s<>"']+/gi,'[private link]');
  if (!value || typeof value!=='object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k])=>
    !/files|url|token|password|credential|accountNumber|cardNumber|routingNumber/i.test(k) &&
    (finance || !/payment|invoice|billingAmount|balanceDue/i.test(k)) &&
    (admin || !/purchaseOrders|timeEntries|costPerHour/i.test(k))
  ).map(([k,v])=>[k,clean(v,finance,admin)]));
}

// Keep the immutable source accessible without linking to deleted workspace rows.
const visibleLocalId = sql`case
  when h.kind='opportunity' and not exists (
    select 1 from proposals.opportunities o where o.id=h.local_id and o.deleted_at is null
  ) then null
  when h.kind='quote' and not exists (
    select 1 from proposals.quotes q join proposals.opportunities o on o.id=q.opportunity_id
    where q.id=h.local_id and o.deleted_at is null
  ) then null
  else h.local_id end as local_id`;

export function historyRoutes(db:Db) {
  const r=Router();
  r.use(requireModule('proposals','view'),(req,res,next)=>{
    const p=currentPrincipal(req);
    if (p.via!=='session' || !canRead(p,'crm')) throw forbidden();
    res.set('Cache-Control','private, no-store');
    next();
  });
  r.get('/review',requireAdmin,async (_req,res)=>{ res.json(await review(db)); });
  r.post('/review',requireAdmin,requireModule('proposals','manage'),async(req,res)=>{
    const p=currentPrincipal(req);
    const action=parseBody(command,req);
    try {
      if (action.action==='prepare') {
        const existing=await db.execute(sql`select 1 from proposals.dt_history_run`);
        if (existing.rows.length) throw conflict('This snapshot has already been started.');
        await beginSnapshot(db,p.userId);
        await audit(db,req,{module:'proposals',action:'history.prepared'});
      } else if (action.action==='continue') await nextBatch(db);
      else if (action.action==='retry') {
        await db.execute(sql`update proposals.dt_history_files set attempted=false,note=null where file_id is null
          and exists(select 1 from proposals.dt_history_run where published_at is null and lease_until is null)`);
      } else await publishHistory(db,p.userId,action.revision);
      res.json(await review(db));
    } catch(e) {
      if (e instanceof DToolsError) throw badRequest('D-Tools could not provide the source list ('+e.status+').');
      throw e;
    }
  });

  r.get('/',async(_req,res)=>{
    const {rows}=await db.execute<Row>(sql`select kind,source_id,title,number,${visibleLocalId} from proposals.dt_history h
      where published order by kind,number,title`);
    res.json(rows.map(x=>({...item(x),localId:x.local_id})));
  });
  r.get('/attachment/:id',async(req,res)=>{
    if (!seesFinances(currentPrincipal(req))) throw forbidden();
    const file=(await db.execute<{file_id:string}>(sql`select f.file_id from proposals.dt_history_files f
      join proposals.dt_history_links l on f.source_id=l.attachment_id
      join proposals.dt_history h on h.kind=l.kind and h.source_id=l.source_id
      where f.source_id=${req.params.id} and h.published and f.file_id is not null limit 1`)).rows[0];
    if (!file) throw notFound();
    await sendHistoryFile(db,file.file_id,res);
  });
  r.get('/:kind/:id',async(req,res)=>{
    const p=currentPrincipal(req);
    const row=(await db.execute<Row>(sql`select kind,source_id,parent_id,title,number,payload,${visibleLocalId} from proposals.dt_history h where published
      and kind=${req.params.kind} and source_id=${req.params.id}`)).rows[0];
    if (!row) throw notFound();
    const finance=seesFinances(p);
    if (!finance && row.kind==='service') throw forbidden();
    // A D-Tools project and opportunity may share their ID. Otherwise use a
    // number only within the same verified source client.
    const related=(await db.execute<Row>(sql`
      with siblings as (
        select kind, source_id from proposals.dt_history where published and (
          (kind in ('project','opportunity') and ${row.kind} in ('project','opportunity')
            and parent_id=${row.parent_id} and (source_id=${row.source_id} or (number<>'' and number=${row.number})))
          or (kind='opportunity' and ${row.kind}='quote' and source_id=${row.parent_id})
          or (kind='project' and ${row.kind}='change' and source_id=${row.parent_id})
        )
      )
      select kind,source_id,number,title from proposals.dt_history h
      where published and not (kind=${row.kind} and source_id=${row.source_id}) and (
        (source_id=${row.parent_id} and kind=case when ${row.kind}='quote' then 'opportunity'
          when ${row.kind}='change' then 'project' else 'client' end)
        or (kind,source_id) in (select kind,source_id from siblings)
        or (parent_id=${row.source_id} and ${row.kind}='client' and kind in ('project','opportunity','service'))
        or (kind='quote' and parent_id in (select source_id from siblings where kind='opportunity'))
        or (kind in ('change','service') and parent_id in (select source_id from siblings where kind='project'))
      ) order by kind,number,title`)).rows;
    const files=finance?(await db.execute<{source_id:string;file_id:string|null;name:string}>(sql`
      select f.source_id,f.file_id,f.name from proposals.dt_history_links l join proposals.dt_history_files f
      on f.source_id=l.attachment_id where l.kind=${row.kind} and l.source_id=${row.source_id} order by f.name`)).rows:[];
    res.json({...item(row),data:clean(decode(row),finance,p.isAdmin),related:related.map(item),
      localHref:row.kind==='quote' && row.local_id?'/proposals/quotes/'+encodeURIComponent(row.local_id):null,
      files:files.map(f=>({name:f.name,href:f.file_id?'/api/proposals/os/history/attachment/'+encodeURIComponent(f.source_id):null}))});
  });
  return r;
}
