import { parseDelimited } from '@shared/proposals/csv';
import { sha256 } from '../lib/crypto';
import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { badRequest, conflict, parseBody } from '../lib/http';
import { itemLabel, kinds, parseOrderLedger, type LedgerEvidence, type LedgerKind } from './ledger-import';
import { BUSINESS_MAILBOX, ledgerFeedStatus } from './ledger-mail';

export type LedgerItem = Omit<LedgerEvidence,'source'|'shipTo'|'emailLink'> & {
  id: string;
  source: 'purchasing' | 'ledger' | 'gmail';
  orderLineId: string | null;
  productId: string | null;
  missingItemName?: boolean;
  sourceLine?: string;
};

// The original CSV sometimes used a row number to distinguish otherwise identical
// placeholders. Keep that reference in the source evidence, never as a product.
const placeholder = /^order item(?: \(line ([0-9]+)\))?$/i;
function displayLine<T extends Pick<LedgerItem, 'source'|'item'|'kind'|'vendor'|'sku'|'needsReview'>>(row: T) {
  const match = row.source === 'ledger' && placeholder.exec(row.item);
  if (!match) return row;
  const kind = row.kind === 'review' ? 'record' : row.kind === 'cancelled' ? 'cancellation' : row.kind;
  const item = row.sku ?? (row.vendor === 'Other vendor' ? 'Imported' : row.vendor) + ' ' + kind;
  return { ...row, item, sourceLine: match[1], needsReview: true, missingItemName: true };
}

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
    select h.id,h.p->>'date',h.vendor,h.num,coalesce(h.p->>'displayName',h.p->>'item'),h.sku,(h.p->>'qty')::numeric,h.p->>'status',
      h.kind,h.source,null,(h.p->>'unitPrice')::float8,(h.p->>'total')::float8,h.p->>'currency',
      h.p->>'tracking',h.p->>'returnBy',
      (h.p->>'needsReview')::boolean or exists(select 1 from matches m where m.id=h.id)
        or (h.source='ledger' and h.p->>'displayName' is null and h.p->>'item' ~* ${placeholder.source})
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
        and ${opts.kind === 'review' ? sql`review` : opts.kind ? sql`kind=${opts.kind}` : sql`true`}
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
  return {items:items.map(row=>displayLine(visible(row,!!opts.money))),total};
}

// Agent lookups always take the restricted projection, even for an admin-owned token.
export function ledgerPage(db: Db, {q, id, kind, limit, offset}: {
  q?: string; id?: string; kind?: LedgerKind; limit: number; offset: number;
}) {
  return read(db, {q, id, kind, limit, offset, money: false});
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
    select e.identity,(e.payload-'displayName')=d.payload as matches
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
    return displayLine({...item,id,orderLineId:null,productId:null});
  });
  const review=Array.from(entries.values()).filter(v=>displayLine(v.row).needsReview).length;
  return {summary:{count,insert:entries.size,duplicates,review,invalid:issues.length,issues:issues.slice(0,40),items,digest},data:data.filter(d=>entries.has(d.identity))};
}

// A name-only CSV carries no prices, addresses or source notes. Require both
// the import identity and the original payload digest, including review flags.
async function namePreview(db: Db, csv: string) {
  let rows;
  try { rows = parseDelimited(csv).slice(1); }
  catch { throw badRequest('Check the item name CSV.'); }
  const hash = z.string().regex(/^[a-f0-9]{64}$/);
  const schema = z.array(z.tuple([hash,hash,z.string().trim().min(2).max(180)])).min(1).max(500);
  const parsed = schema.safeParse(rows.map(row => row.cells));
  if (!parsed.success) throw badRequest('Use 1–500 rows with identity, payload_hash and item.');
  const data = parsed.data.map(([identity,digest,item])=>({identity,digest,item}));
  if (new Set(data.map(r=>r.identity)).size !== data.length ||
      data.some(r=>placeholder.test(r.item) || itemLabel(r.item,null)!==r.item)) {
    throw badRequest('Use unique records and verified names without notes or links.');
  }
  const records = sql`jsonb_to_recordset(${JSON.stringify(data)}::jsonb) r(identity text,digest text,item text)`;
  const match = sql`e.source='ledger' and e.identity=r.identity and e.payload->>'displayName' is null
    and e.payload->>'item' ~* ${placeholder.source}
    and encode(sha256(convert_to(e.payload::text,'UTF8')),'hex')=r.digest`;
  const {rows:items}=await db.execute<{id:string;item:string;vendor:string;kind:string}>(sql`
    select e.id,r.item,e.payload->>'vendor' vendor,e.payload->>'kind' kind
    from purchasing.ledger_entries e join ${records} on ${match} order by e.id`);
  const digest=sha256(JSON.stringify([csv,items.map(i=>i.id)]));
  return {records,match,summary:{names:true,count:data.length,insert:items.length,duplicates:data.length-items.length,
    review:0,invalid:0,issues:[],items:items.slice(0,20),digest}};
}

export const ledgerNameInput = { id: z.string().uuid(), name: z.string().trim().min(2).max(180) };

export function validateLedgerName(name: string) {
  if (itemLabel(name, null) !== name || placeholder.test(name)) {
    throw badRequest('Enter only the product name, without notes or links.');
  }
}

const namesHeader = /^\uFEFF?identity,payload_hash,item\r?\n/;
const file = z.object({csv:z.string().min(1).max(1_500_000)});
export function orderLedgerRoutes(db: Db) {
  const r=Router();
  r.use(requireModule('purchasing','view'));
  // @mcp purchasing_ledger_list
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
  // @mcp skip Only a signed-in admin can save a name. purchasing_ledger_preview_name validates a proposal without writing.
  r.post('/item-name',async(req,res)=>{
    const {id,name}=parseBody(z.object(ledgerNameInput),req);
    validateLedgerName(name);
    // Preserve the imported identity, original label and review flag. A name
    // correction must not confirm an order, a SKU or a quantity.
    await db.transaction(async tx=>{
      const updated=await tx.execute(sql`
        update purchasing.ledger_entries set payload=jsonb_set(payload,'{displayName}',to_jsonb(${name}::text))
        where id=${id}::uuid and source='ledger' and payload->>'item' ~* ${placeholder.source}
          and payload->>'displayName' is null returning id`);
      if(!updated.rows.length) throw conflict('This record no longer needs an item name. Refresh the ledger.');
      await audit(tx,req,{module:'purchasing',action:'ledger.item_named',entity:'ledger_entry',entityId:id,after:{name}});
    });
    res.json({ok:true});
  });
  r.post('/preview',async(req,res)=>{
    const {csv}=parseBody(file,req);
    res.json((await (namesHeader.test(csv) ? namePreview(db,csv) : preview(db,csv))).summary);
  });
  r.post('/import',async(req,res)=>{
    const body=parseBody(file.extend({digest:z.string().length(64)}),req);
    if (namesHeader.test(body.csv)) {
      const {records,match,summary}=await namePreview(db,body.csv);
      if (body.digest!==summary.digest) throw conflict('The ledger changed. Preview the names again.');
      const imported=await db.transaction(async tx=>{
        const result=await tx.execute(sql`
          update purchasing.ledger_entries e set payload=jsonb_set(e.payload,'{displayName}',to_jsonb(r.item))
          from ${records} where ${match} returning e.id`);
        if (result.rows.length!==summary.insert) throw conflict('The ledger changed. Preview the names again.');
        await audit(tx,req,{module:'purchasing',action:'ledger.names_restored',after:{count:result.rows.length,digest:summary.digest}});
        return result.rows.length;
      });
      res.json({...summary,imported});
      return;
    }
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
