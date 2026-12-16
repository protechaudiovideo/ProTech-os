// Reuse the existing Package Track mailbox, token, fetch and per-mailbox lease.
// A mail parser is evidence, never authority to place, receive or return an item.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { htmlToText, parseVendorEmail } from './email-parse';
import { classify, identity, itemLabel, type LedgerEvidence } from './ledger-import';
import { vendorForEmail } from './vendors';

export const BUSINESS_MAILBOX='contact@protechaudiovideo.com';
export async function ledgerFeedStatus(db:Db) {
  const result=await db.execute<{gmailEnabled:boolean;gmailAvailable:boolean}>(sql`
    select exists(select 1 from purchasing.ledger_feed where mailbox=${BUSINESS_MAILBOX} and enabled) as "gmailEnabled",
      exists(select 1 from protrack.users where lower(gmail_email)=${BUSINESS_MAILBOX} and gmail_access_token is not null) as "gmailAvailable"`);
  return result.rows[0]!;
}

export type OrderMessage = {id:string; from:string; subject:string; body:string; date:Date};
export function mailEvidence(m: OrderMessage): LedgerEvidence[] {
  if (!m.id || !Number.isFinite(m.date.getTime())) return [];
  const address=(m.from.match(/<([^<>]+)>\s*$/)?.[1] ?? m.from).trim().toLowerCase();
  const vendor=vendorForEmail(address,'');
  if(!vendor || !/^[^<>\s@]+@[^<>\s@]+$/.test(address)) return [];
  const text=htmlToText(m.body.slice(0,90_000));
  const parsed=parseVendorEmail({from:address,subject:m.subject,text});
  if(parsed.kind==='other' || parsed.orderNumbers.length!==1) return [];
  const tracking=parsed.tracking.length===1 ? parsed.tracking[0].number : null;
  const status=parsed.kind;
  const rows:LedgerEvidence[]=[];
  const base={
    source:'gmail' as const, date:m.date.toISOString().slice(0,10), vendor:vendor.name,orderNumber:parsed.orderNumbers[0],
    unitPrice:null,currency:null,shipTo:null,tracking,emailLink:'gmail:'+m.id,returnBy:null,status,needsReview:true,
  };
  // Capture explicitly labelled SKU/quantity lines only. A whole-order total is
  // never treated as the price of a single line or multiplied across SKUs.
  for(const line of text.split(/\r?\n/)) {
    const sku=/\b(?:sku|part (?:number|no\.?|#)|model)\s*[:#]?\s+([A-Z\d][A-Z\d./_-]{1,60})\b/i.exec(line)?.[1];
    const qty=/\b(?:qty|quantity)\s*[:#]?\s*(\d{1,6})\b/i.exec(line)?.[1];
    if(!sku || !qty || +qty<1) continue;
    const item=/\b(?:item|description)\s*:\s*(.{1,150}?)(?=\s+(?:sku|part |model|qty|quantity|price|\$)|$)/i.exec(line)?.[1]?.trim() || sku;
    const event = classify(item,vendor.name,m.subject,line,null);
    const kind = event === 'review' ? classify(item,vendor.name,'ordered',line,null) : event;
    rows.push({...base,sku,qty:+qty,item:itemLabel(item,sku),total:null,kind});
    if(rows.length>=100) break;
  }
  return rows.length ? rows : [{...base,item:vendor.name+' '+status,sku:null,qty:null,total:parsed.totalCents===null ? null : parsed.totalCents/100,
    kind:parsed.kind==='shipping'?'shipment':'review'}];
}

export async function recordMailEvidence(db:Db,mailbox:string|null,rows:LedgerEvidence[]) {
  if(mailbox?.toLowerCase()!==BUSINESS_MAILBOX || rows.length===0) return 0;
  const data=rows.filter(r=>r.source==='gmail').map(row=>({identity:identity(row),payload:row}));
  const result=await db.execute(sql`
    insert into purchasing.ledger_entries(source,identity,payload)
    select 'gmail',identity,payload from jsonb_to_recordset(${JSON.stringify(data)}::jsonb) d(identity text,payload jsonb)
    where exists (select 1 from purchasing.ledger_feed where mailbox=${BUSINESS_MAILBOX} and enabled)
    on conflict(identity) do nothing returning id`);
  return result.rows.length;
}
