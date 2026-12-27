// Read-only reference copies. Importing these never issues invoices or changes books.
import { createHash } from 'node:crypto';
import type { Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { seesFinances } from '@shared/money';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { normName, normAddress, normEmail } from './matching';
import { invoiceCopySchema, renderInvoiceCopy } from './invoice-copy';

import { profileHistory, profileImport, profileKey, profileRevision, revisionInput, saveProfiles,
  sourceKeyInput, type ProfileUpload } from './client-profile-history';

const invoice = z.object({
  kind: z.literal('invoice'), realm: z.string().regex(/^\d{1,32}$/), owner: z.string().min(1).max(150),
  email: z.string().max(512), address: z.string().max(1200),
  copy: invoiceCopySchema.extend({id: z.string().regex(/^\d{1,32}$/)}),
});
const batch = z.object({apply: z.boolean(), archive: z.object({
  version: z.literal(1), records: z.array(z.discriminatedUnion('kind',[profileImport,invoice])).min(1).max(2500),
})});
type Entry = z.infer<typeof batch>['archive']['records'][number];
const hash = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function keys(e: Entry) {
  if (e.kind === 'profile') {
    const id = profileKey(e.url);
    return { source: id, group: id, date: e.updated };
  }
  return { source: hash('quickbooks', e.realm, e.copy.id), group: hash('customer', e.realm, e.owner), date: e.copy.asOf };
}
type Person = { id:string; name:string; company:string|null; email:string|null; secondary:string|null;
  contacts:{name:string;email:string|null}[]; sites:{address:string;zip:string|null}[]; notes:string|null; refs:string[] };
async function directory(db: Db) {
  return (await db.execute<Person>(sql`
    select c.id, c.display_name as name, c.company_name as company, c.email, c.secondary_email as secondary, c.notes,
      coalesce((select json_agg(json_build_object('name', t.name,'email',t.email))
        from core.contacts t where t.customer_id=c.id),'[]') as contacts,
      coalesce((select json_agg(json_build_object('address',concat_ws(' ', p.address1, p.address2),'zip',p.postal_code))
        from core.properties p where p.customer_id=c.id),'[]') as sites,
      array(select source_ref from core.timeline_events t where t.customer_id=c.id and t.module in ('import:notion','import:notion-kb')
        and t.source_ref like '%:profile') as refs
    from core.customers c where c.removed_at is null and c.merged_into_id is null order by c.display_name
  `)).rows;
}
function identity(c: Person) {
  const names = [c.name,c.company,...c.contacts.map(v=>v.name)].map(normName).filter(Boolean);
  const emails = [c.email,c.secondary,...c.contacts.map(v=>v.email)].map(normEmail).filter(Boolean);
  const pages = [...(c.notes??'').matchAll(/https:\/\/(?:app\.)?notion\.com\/p\/([a-f0-9]{32})\b/gi)].map(m=>m[1]);
  const imported: string[] = [];
  for (const ref of c.refs) {
    const match = ref.match(/^notion:([a-f\d-]+):profile$/i);
    if (match) imported.push(match[1]!.replaceAll('-',''));
  }
  return {id:c.id,names,emails,pages,imported,sites:c.sites.map(s=>({line:normAddress(s.address),zip:s.zip?.slice(0,5)}))};
}

// Never assign an invoice to a name alone. Conflicting strong keys need review.
function findOwner(entry: Entry, people: ReturnType<typeof identity>[]) {
  if (entry.kind==='profile') {
    const page = entry.url.slice(-32);
    const fromImport = people.filter(p=>p.imported.includes(page));
    if (fromImport.length) return fromImport.length===1 ? fromImport[0]!.id : null;
    const matches = people.filter(p=>p.pages.includes(page));
    const name = normName(entry.name);
    return matches.length===1 && name && matches[0]!.names.includes(name) ? matches[0]!.id : null;
  }
  const name = normName(entry.copy.clientName), email = normEmail(entry.email);
  // QuickBooks sometimes prefixes the street with one or more addressee lines.
  const street = entry.address.split(/[,\n]/).find(part=>/^\s*\d+[a-z-]*\s+\S/i.test(part));
  const line = normAddress(street);
  const zip = entry.address.match(/\b(\d{5})(?:-\d{4})?\s*(?:USA|US|United States)?\s*$/i)?.[1];
  const bySite = people.filter(p=>line && zip && p.sites.some(s=>s.zip===zip && s.line===line));
  const byMail = people.filter(p=>email && p.emails.includes(email));
  const matches = people.filter(p=>{
    const named = name && p.names.includes(name);
    const address = bySite.includes(p), mailed = byMail.includes(p);
    if ((bySite.length && !address) || (byMail.length && !mailed)) return false;
    return (named && (mailed || address)) || (mailed && address);
  });
  if (matches.length===1) return matches[0]!.id;
  if (matches.length>1 || (byMail.length && bySite.length)) return 'conflict';
  return null;
}
type Stored = {source_key:string;group_key:string;customer_id:string|null;sealed_data:string;kind:Entry['kind']};
function decode(row: Stored) {
  const entry = unseal<Entry|null>(row.sealed_data,null);
  if (!entry || entry.kind!==row.kind || keys(entry).source!==row.source_key) throw badRequest('Cannot read this copy.');
  return entry;
}

// Return only client IDs. Saved QuickBooks copies can establish past work even
// without a live connection. Never assign documents or return financial data.
export async function archivedInvoiceClients(db: Db, clients: string[]) {
  const billed = new Set<string>();
  const unreadable = new Set<string>();
  if (clients.length) {
    const { rows } = await db.execute<Stored & { customer_id: string }>(sql`
      select source_key, group_key, customer_id, kind, sealed_data from core.client_archive
      where kind = 'invoice' and customer_id = any(${sql.param(clients)}::uuid[])
      order by as_of desc`);
    for (const row of rows) {
      if (billed.has(row.customer_id)) continue;
      try {
        const entry = decode(row);
        if (entry.kind === 'invoice' && entry.copy.totalCents > 0) billed.add(row.customer_id);
      } catch {
        // A damaged copy is not evidence of a consultation.
        unreadable.add(row.customer_id);
      }
    }
  }
  // A recovered Photos client can be created after the archive import. Recheck
  // unassigned invoices against today's full directory, using the same strong
  // identity checks as import. Reject conflicting or already assigned groups.
  const pending = new Set(clients.filter(id => !billed.has(id)));
  if (pending.size) {
    const { rows } = await db.execute<Stored>(sql`
      select source_key, group_key, customer_id, kind, sealed_data from core.client_archive a
      where kind = 'invoice' and customer_id is null and not exists (
        select 1 from core.client_archive b where b.group_key = a.group_key and b.customer_id is not null
      )`);
    if (rows.length) {
      const people = (await directory(db)).map(identity);
      const matches = new Map<string, string>();
      const positive = new Set<string>();
      const rejected = new Set<string>();
      for (const row of rows) {
        try {
          const entry = decode(row);
          if (entry.kind !== 'invoice' || keys(entry).group !== row.group_key) {
            rejected.add(row.group_key);
            continue;
          }
          const owner = findOwner(entry, people);
          const previous = matches.get(row.group_key);
          if (owner === 'conflict' || (owner && previous && previous !== owner)) rejected.add(row.group_key);
          if (owner) matches.set(row.group_key, owner);
          if (owner && entry.copy.totalCents > 0) positive.add(row.group_key);
        } catch {
          rejected.add(row.group_key);
        }
      }
      for (const [group, id] of matches) {
        if (pending.has(id) && positive.has(group) && !rejected.has(group)) billed.add(id);
      }
    }
  }
  return { billed, unreadable };
}

const keySchema = sourceKeyInput;
export function registerClientProfiles(r:Router, db:Db) {
  const view = requireModule('crm','view');
  r.post('/client-archive', requireAdmin, async (req,res)=>{
    const {archive,apply}=parseBody(batch,req);
    const people=(await directory(db)).map(identity);
    const prev=(await db.execute<Pick<Stored,'source_key'|'group_key'|'customer_id'>>(sql`
      select source_key, group_key, customer_id from core.client_archive`)).rows;
    const owners = new Map<string,Set<string>>();
    function suggest(group:string, id:string|null) {
      if (!id) return;
      if (!owners.has(group)) owners.set(group,new Set());
      owners.get(group)!.add(id);
    }
    for (const row of prev) suggest(row.group_key,row.customer_id);
    const existing = new Map(prev.map(row=>[row.source_key,row]));
    const seen = new Set<string>();
    const entries = archive.records.map(entry=>{
      const k=keys(entry);
      if (seen.has(k.source)) throw badRequest('The file contains duplicate records.');
      seen.add(k.source);
      if (existing.has(k.source) && existing.get(k.source)!.group_key!==k.group)
        throw badRequest('A record has changed owners. Check the source before importing.');
      const suggested = findOwner(entry,people);
      suggest(k.group,suggested);
      return {...k,entry,suggested};
    });
    const clients = new Set<string>();
    const counts = {profiles:0,invoices:0,unmatchedProfiles:0,unmatchedInvoices:0,clients:0};
    const profiles: ProfileUpload[] = [];
    const rows=entries.flatMap(({source,group,date,entry,suggested})=>{
      const ids=owners.get(group);
      const owner=existing.get(source)?.customer_id ?? (ids?.size===1 && suggested!=='conflict' ? suggested : null);
      if (owner) clients.add(owner);
      if (entry.kind==='profile') {
        if (owner && suggested && owner!==suggested) throw conflict('The profile now matches a different client. Check the source.');
        owner ? counts.profiles++ : counts.unmatchedProfiles++;
        profiles.push({entry,owner});
        return [];
      }
      owner ? counts.invoices++ : counts.unmatchedInvoices++;
      return [{source,group_id:group,as_of:date,kind:entry.kind,owner,data:apply ? seal(entry):null}];
    });
    counts.clients=clients.size;
    const actor = currentPrincipal(req).userId;
    if (!apply) await saveProfiles(db, profiles, actor, false);
    else {
      await db.transaction(async tx=>{
        await saveProfiles(tx, profiles, actor, true);
        const result=await tx.execute(sql`
          insert into core.client_archive as a (source_key,group_key,kind,customer_id,as_of,sealed_data)
          select source,group_id,kind,owner,as_of,data from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          as x(source text,group_id text,kind text,owner uuid,as_of date,data text)
          on conflict (source_key) do update set sealed_data=excluded.sealed_data,
            as_of=excluded.as_of, updated_at=now(),customer_id=coalesce(a.customer_id,excluded.customer_id)
          where a.kind='invoice' and a.group_key=excluded.group_key and a.as_of<=excluded.as_of
            and (a.customer_id is null or a.customer_id=excluded.customer_id)
          returning source_key`);
        if(result.rows.length!==rows.length) throw badRequest('A newer or reassigned record exists. Refresh the export.');
        await audit(tx,req,{module:'crm',action:'client_archive.import',after:counts});
      });
    }
    res.set('Cache-Control','private, no-store').json(counts);
  });

  r.get('/client-archive/review',requireAdmin,async(_req,res)=>{
    const waiting=(await db.execute<Stored>(sql`
      select * from core.client_archive where customer_id is null order by as_of desc,source_key`)).rows;
    const groups=new Map<string,{key:string;name:string;hint:string;kind:Entry['kind'];count:number}>();
    for(const row of waiting) {
      const entry=decode(row);
      const group=groups.get(row.group_key);
      if(group) {group.count++;continue;}
      groups.set(row.group_key,{key:row.group_key,kind:row.kind,count:1,
        name:entry.kind==='invoice'?entry.copy.clientName:entry.name,
        hint:entry.kind==='invoice'?[entry.email,entry.address].filter(Boolean).join(' · '):entry.url});
    }
    const clients=waiting.length?(await directory(db)).map(c=>({id:c.id,name:c.name,hint:[c.company,c.email,c.sites[0]?.address].filter(Boolean).join(' · ')})):[];
    res.set('Cache-Control','private, no-store').json({groups:[...groups.values()],clients});
  });
  r.post('/client-archive/link', requireAdmin, async(req,res)=>{
    const {key,customerId}=parseBody(z.object({key:keySchema,customerId:z.uuid()}),req);
    const linked=await db.transaction(async tx=>{
      const rows=await tx.execute(sql`update core.client_archive a set customer_id=${customerId},updated_at=now()
        where group_key=${key} and customer_id is null and exists
          (select 1 from core.customers where id=${customerId} and removed_at is null and merged_into_id is null)
        and not exists (select 1 from core.client_archive where group_key=${key} and customer_id<>${customerId})
        returning source_key`);
      if(!rows.rows.length) throw badRequest('This match has changed. Refresh the review list.');
      await audit(tx,req,{module:'crm',action:'client_archive.link',entity:'customer',entityId:customerId,after:{key,count:rows.rows.length}});
      return rows.rows.length;
    });
    res.json({linked});
  });

  async function forClient(id:string,kind:Entry['kind'],key?:string){
    const rows=await db.execute<Stored>(sql`
      select a.* from core.client_archive a join core.customers c on c.id=a.customer_id
      where a.kind=${kind} and c.id=${id} and c.merged_into_id is null and c.removed_at is null
        ${key ? sql`and a.source_key=${key}`:sql``}
      order by a.as_of desc, a.source_key`);
    return rows.rows;
  }
  r.get('/customers/:id/profile',view,async(req,res)=>{
    if (currentPrincipal(req).via!=='session') throw forbidden('Staff sign-in required.');
    const rows=await forClient(uuidParam.parse(req.params.id),'profile');
    res.set('Cache-Control','private, no-store').json({profile:rows[0]?decode(rows[0]):null});
  });
  // @mcp crm_profile_history
  r.get('/customers/:id/profile/history', requireAdmin, view, async (req,res) => {
    const page = z.strictObject({ sourceKey: sourceKeyInput.optional(),
      limit: z.coerce.number().int().min(1).max(20).default(10),
      offset: z.coerce.number().int().min(0).max(100000).default(0) }).parse(req.query);
    const result = await profileHistory(db, { customerId: uuidParam.parse(req.params.id), ...page });
    res.set('Cache-Control','private, no-store').json(result);
  });
  // @mcp crm_profile_revision
  r.get('/customers/:id/profile/history/:sourceKey/:revision', requireAdmin, view, async (req,res) => {
    const result = await profileRevision(db, { customerId: uuidParam.parse(req.params.id),
      sourceKey: sourceKeyInput.parse(req.params.sourceKey), revision: revisionInput.parse(Number(req.params.revision)) });
    res.set('Cache-Control','private, no-store').json(result);
  });
  const copies='/customers/:id/invoice-copies';
  r.get(copies,view,async(req,res)=>{
    const p=currentPrincipal(req);
    if(p.via!=='session'||!seesFinances(p)) throw forbidden('Invoices are office only.');
    const id=uuidParam.parse(req.params.id);
    const invoices=(await forClient(id,'invoice')).map(row=>{
      const e=decode(row);
      if(e.kind!=='invoice') throw notFound();
      const {id:invoiceId,number,date,dueDate,currency,totalCents,balanceCents,asOf}=e.copy;
      return {id:invoiceId,number,date,dueDate,currency,totalCents,balanceCents,asOf,
        pdfUrl:`/api/crm/customers/${id}/invoice-copies/${row.source_key}/pdf`,
        originalUrl:`https://qbo.intuit.com/app/login?pagereq=invoice%3FtxnId%3D${invoiceId}&deeplinkcompanyid=${e.realm}`};
    }).sort((a,b)=>b.date.localeCompare(a.date));
    res.set('Cache-Control','private, no-store').json({invoices});
  });
  r.get(copies+'/:key/pdf',view,async(req,res)=>{
    const p=currentPrincipal(req);
    if(p.via!=='session'||!seesFinances(p)) throw forbidden('Invoices are office only.');
    const [row]=await forClient(uuidParam.parse(req.params.id),'invoice',keySchema.parse(req.params.key));
    if(!row) throw notFound();
    const e=decode(row);
    if(e.kind!=='invoice') throw notFound();
    const pdf=await renderInvoiceCopy(e.copy);
    res.set({'Content-Type':'application/pdf','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
      'Content-Disposition':`inline; filename="Invoice-${e.copy.number.replace(/[^a-zA-Z0-9_-]/g,'_')}.pdf"`}).send(pdf);
  });
}
