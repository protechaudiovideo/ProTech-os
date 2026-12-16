import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { badRequest, conflict, parseBody } from '../lib/http';
import { kinds, parseOrderLedger, type LedgerEvidence, type LedgerKind } from './ledger-import';
import { BUSINESS_MAILBOX, ledgerFeedStatus } from './ledger-mail';

export type LedgerItem = Omit<LedgerEvidence,'source'|'shipTo'|'emailLink'> & {
  id: string;
  source: 'purchasing' | 'ledger' | 'gmail';
  orderLineId: string | null;
  productId: string | null;
};

// Keep native orders live. Join an imported purchase to an OS order only on an
// unambiguous vendor + order number + part number match. Never merge by title.
const orders = sql`
  with native as (
    select l.id, o.vendor, o.vendor_order_number as num, l.item_name as item, l.part_number as sku,
      coalesce(l.placed_quantity,l.quantity) as qty, o.status, o.courier,
      (o.placed_at at time zone 'America/New_York')::date::text as day,
      coalesce(l.placed_unit_cost_cents,l.unit_cost_cents)::float8/100 as price
    from purchasing.order_lines l join purchasing.orders o on l.order_id=o.id
    where o.status in ('placed','shipped','partial','received')
  ), history as (
    select id,source,payload as p,payload->>'vendor' vendor,payload->>'orderNumber' num,
      payload->>'sku' sku,payload->>'kind' kind
    from purchasing.ledger_entries
  ), matches as (
    select h.id,n.id as line_id, count(*) over (partition by h.id) as candidates,
      count(*) over (partition by n.id) as records
    from history h join native n on lower(n.vendor)=lower(h.vendor)
      and lower(n.num)=lower(h.num) and lower(h.sku)=lower(n.sku)
    where h.source='ledger' and h.kind in ('purchase','pickup')
  ), combined as (
    select n.id,n.day,n.vendor,n.num,n.item,n.sku,n.qty,n.status,
      case when n.courier then 'pickup' else 'purchase' end kind,'purchasing' as source,
      n.id as line_id,n.price,n.price*n.qty as amount,'USD' as currency,
      h.p->>'tracking' as tracking,h.p->>'returnBy' as return_by,
      n.qty <= 0 or coalesce(n.qty <> (h.p->>'qty')::numeric, false)
        or coalesce((h.p->>'needsReview')::boolean, false) as review
    from native n left join matches m on m.line_id=n.id and m.records=1 and m.candidates=1
      left join history h on h.id=m.id
    union all
    select h.id,h.p->>'date',h.vendor,h.num,h.p->>'item',h.sku,(h.p->>'qty')::numeric,h.p->>'status',
      h.kind,h.source,null,(h.p->>'unitPrice')::float8,(h.p->>'total')::float8,h.p->>'currency',
      h.p->>'tracking',h.p->>'returnBy',
      (h.p->>'needsReview')::boolean or exists(select 1 from matches m where m.id=h.id)
    from history h
    where not exists(select 1 from matches m where m.id=h.id and m.records=1 and m.candidates=1)
  ), products as (
    select lower(trim(sku)) as sku, case when count(distinct id)=1 then min(id::text) end as product_id
    from core.products cross join lateral unnest(array[part_number, model]) as refs(sku)
    where is_active and trim(sku) <> '' group by lower(trim(sku))
  )
`;

function visible(row: LedgerItem, money: boolean): LedgerItem {
  if (money) return row;
  // Historical notes can contain amounts, private label URLs or shipping addresses.
  const item = row.source === 'purchasing' ? row.item : row.kind === 'postage' ? 'Shipping label'
    : row.item.split(/https?:|\$|\bUSD\b|\bserial\b|\bship to\b/i)[0].trim().slice(0,180) || 'Order item';
  return {...row,item,unitPrice:null,total:null,currency:null};
}

async function read(db: Db, opts: {q?:string;id?:string;kind?:LedgerKind;limit:number;offset:number;money?:boolean}) {
  const s=opts.q?.trim().slice(0,160) ?? '';
  const result=await db.execute<{items:LedgerItem[]; total:number}>(sql`${orders},
    filtered as (
      select c.* from combined c
      where ${opts.id ? sql`id=${opts.id}::uuid` : sql`true`}
        and ${opts.kind ? sql`kind=${opts.kind}` : sql`true`}
        and ${s ? sql`strpos(lower(concat_ws(' ',vendor,num,item,sku,tracking)),lower(${s}))>0` : sql`true`}
    ), page as (
      select f.id,day as date,vendor,num as "orderNumber",item,f.sku,qty,status,kind,source,
        line_id as "orderLineId",price as "unitPrice",amount as total,currency,tracking,
        return_by as "returnBy",review as "needsReview",product_id as "productId"
      from filtered f left join products p on p.sku=lower(trim(f.sku))
      order by day desc nulls last,f.id limit ${opts.limit} offset ${opts.offset}
    )
    select (select count(*)::int from filtered) as total,
      coalesce((select jsonb_agg(page order by date desc nulls last,id) from page),'[]'::jsonb) as items
  `);
  const {items,total} = result.rows[0]!;
  return {items:items.map(row=>visible(row,!!opts.money)),total};
}

export async function getLedgerItem(db: Db, id: string): Promise<LedgerItem|null> {
  if (!z.string().uuid().safeParse(id).success) return null;
  return (await read(db,{id,limit:1,offset:0})).items[0] ?? null;
}
export async function searchLedger(db: Db, q: string, limit=30): Promise<LedgerItem[]> {
  return q.trim().length<2 ? [] : (await read(db,{q,limit:Math.min(100,Math.max(1,limit)),offset:0})).items;
}

async function preview(db: Db,csv: string) {
  const parsed=parseOrderLedger(csv);
  const {entries,issues,count,digest}=parsed;
  const data=Array.from(entries,([identity,v])=>({identity,payload:v.row}));
  const prior=await db.execute<{identity:string;matches:boolean}>(sql`
    select e.identity,e.payload=d.payload as matches
    from jsonb_to_recordset(${JSON.stringify(data)}::jsonb) d(identity text,payload jsonb)
    join purchasing.ledger_entries e using(identity)`);
  let duplicates=parsed.duplicates;
  for(const {identity,matches} of prior.rows) {
    if(matches) duplicates++;
    else issues.push({line:entries.get(identity)!.line,reason:'A saved line has different details. Reconcile the existing record before importing.'});
    entries.delete(identity);
  }
  const items = Array.from(entries).slice(0,20).map(([id,{row}])=>{
    const {shipTo: _shipTo,emailLink: _email,...item}=row;
    return {...item,id,orderLineId:null,productId:null};
  });
  const review=Array.from(entries.values()).filter(v=>v.row.needsReview).length;
  return {summary:{count,insert:entries.size,duplicates,review,invalid:issues.length,issues:issues.slice(0,40),items,digest},data:data.filter(d=>entries.has(d.identity))};
}

const file = z.object({csv:z.string().min(1).max(1_500_000)});
export function orderLedgerRoutes(db: Db) {
  const r=Router();
  r.use(requireModule('purchasing','view'));
  r.get('/',async(req,res)=>{
    const args=z.object({q:z.string().max(160).optional(),kind:z.enum(kinds).optional(),limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).max(1_000_000).default(0)})
      .safeParse({...req.query,kind:req.query.kind || undefined});
    if(!args.success) throw badRequest('Check the ledger search or page.');
    const principal=currentPrincipal(req);
    const canImport=principal.via==='session' && principal.isAdmin;
    const page=await read(db,{...args.data,money:canImport});
    res.json({...page,canImport,...(canImport ? await ledgerFeedStatus(db) : {})});
  });
  r.use(requireAdmin,requireModule('purchasing','edit'));
  r.post('/preview',async(req,res)=>{
    const {csv}=parseBody(file,req);
    res.json((await preview(db,csv)).summary);
  });
  r.post('/import',async(req,res)=>{
    const body=parseBody(file.extend({digest:z.string().length(64)}),req);
    const {summary,data}=await preview(db,body.csv);
    if(body.digest!==summary.digest) throw conflict('The file changed. Preview it again.');
    if(summary.invalid) throw badRequest('Correct the invalid or conflicting rows before importing.');
    const imported=await db.transaction(async tx=>{
      const inserted=await tx.execute(sql`
        insert into purchasing.ledger_entries (source,identity,payload)
        select 'ledger',identity,payload from jsonb_to_recordset(${JSON.stringify(data)}::jsonb) d(identity text,payload jsonb)
        on conflict (identity) do nothing returning id`);
      if(inserted.rows.length!==data.length) throw conflict('The ledger changed during import. Preview again.');
      await audit(tx,req,{module:'purchasing',action:'ledger.imported',after:{count:data.length,duplicates:summary.duplicates,review:summary.review}});
      return inserted.rows.length;
    });
    res.json({...summary,imported});
  });
  r.post('/gmail',async(req,res)=>{
    const {enabled}=parseBody(z.object({enabled:z.boolean()}),req);
    if(enabled && !(await ledgerFeedStatus(db)).gmailAvailable) throw badRequest('Connect the company mailbox in Package Track first.');
    await db.transaction(async tx=>{
      await tx.execute(sql`insert into purchasing.ledger_feed (mailbox,enabled) values (${BUSINESS_MAILBOX},${enabled})
        on conflict(mailbox) do update set enabled=excluded.enabled,updated_at=now()`);
      await audit(tx,req,{module:'purchasing',action:'ledger.email_feed',after:{enabled}});
    });
    res.json({gmailEnabled:enabled});
  });
  return r;
}
