import { sql } from 'drizzle-orm';
import { sha256 } from '../lib/crypto';
import type { User } from '@shared/schema/protrack';
import { db } from './db';

type Reason = 'portal'|'missing'|'validation'|'error'|'split';
export interface MailResult {
  id: string;
  receivedAt: Date;
  source: string;
  title?: string;
  isReturn?: boolean;
  order?: string;
  shipment?: string;
  box?: string;
  tracking?: string;
  state: Reason|'done';
}

const mailbox = (u:User) => sha256((u.gmailEmail || u.id).trim().toLowerCase());
const scope = (u:User) => sql`user_id=${u.id} and mailbox=${mailbox(u)}`;

// List calls are cheap. Keep IDs before fetching bodies, so a short run can resume
// without losing older messages or downloading a month of mail every 15 minutes.
export async function queueMail(user:User, ids:string[]) {
  if (!ids.length) return;
  await db.execute(sql`
    insert into protrack.mail_intake(user_id,mailbox,message_id)
    select ${user.id},${mailbox(user)},value from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)
    on conflict do nothing`);
}

export async function mailBatch(user:User) {
  const tasks = await db.execute<{id:string}>(sql`
    select message_id as id from protrack.mail_intake where ${scope(user)}
      and (state='queued' or (state='error' and attempts<3))
    order by attempts, message_id desc limit 80`);
  return { messages: tasks.rows };
}

// Commit only after package reconciliation. A failed run replays safely by tracking number.
export async function saveIntake(user:User, results:MailResult[]) {
  if (!results.length) return;
  await db.execute(sql`
    update protrack.mail_intake m set state=r.state,received_at=r."receivedAt",source=r.source,
      item_title=left(r.title,250), is_return=coalesce(r."isReturn",false),
      order_ref=r."order", shipment_hash=r.shipment, attempts=m.attempts+1,
      tracking_key=protrack.tracking_key(r.tracking), box_key=protrack.box_key(r.box)
    from jsonb_to_recordset(${JSON.stringify(results)}::jsonb)
      as r(id text,state text,"receivedAt" timestamptz,source text,title text,"isReturn" boolean,"order" text,shipment text,tracking text,box text)
    where m.user_id=${user.id} and m.mailbox=${mailbox(user)} and m.message_id=r.id
      and m.state in ('queued','error')`);
}

const open = sql`state in ('portal','missing','validation','split','error')`;
export async function reviewMail(user:User) {
  // Group repeated notices from the same store order. A new shipment notice
  // after a manual resolution can still create a fresh review.
  const result=await db.execute(sql`
    select id,source,item_title as title,is_return as "isReturn",order_ref as "order",state as reason,received_at as "receivedAt",message_id as "messageId"
    from (
      select distinct on (source,is_return,coalesce(order_ref,message_id),shipment_hash) *
      from protrack.mail_intake m where ${scope(user)} and ${open}
        and not protrack.was_deleted(m.tracking_key,case when m.source='Amazon' then protrack.tracking_key(m.order_ref) end,
          m.shipment_hash,m.box_key,m.is_return)
        and not (m.state='portal' and m.tracking_key is null and exists (
          select 1 from protrack.mail_intake x join protrack.deleted_packages d on d.tracking_key=x.tracking_key
          where x.user_id=m.user_id and x.mailbox=m.mailbox and x.is_return=m.is_return
            and x.source=m.source and x.order_ref=m.order_ref and x.state in ('linked','done')
            and x.shipment_hash is not distinct from m.shipment_hash))
        and not exists (
          select 1 from protrack.packages p where p.status='canceled' and p.is_return=m.is_return
            and (m.tracking_key=protrack.tracking_key(p.tracking_number)
              or (m.source='Amazon' and m.order_ref=coalesce(p.amazon_order_ref,p.tracking_number)
                and (m.shipment_hash is null or p.amazon_shipment_hash is null or p.amazon_shipment_hash=m.shipment_hash)
                and (m.box_key is null or p.amazon_package_ref is null or m.box_key=protrack.box_key(p.amazon_package_ref)))))
        and not (state='portal' and order_ref is not null and exists (
          select 1 from protrack.mail_intake x where x.user_id=m.user_id and x.mailbox=m.mailbox
          and x.is_return=m.is_return and x.source=m.source and x.order_ref=m.order_ref and x.state='done' and x.received_at>=m.received_at))
      order by source,is_return,coalesce(order_ref,message_id),shipment_hash,received_at desc,id
    ) a order by received_at desc`);
  return result.rows;
}

export async function resolveMail(user:User,id:string,packageId:string|null) {
  const result=await db.execute(sql`
    with target as (select * from protrack.mail_intake where ${scope(user)} and ${open} and id=${id}::uuid
      and (${packageId}::text is null or exists (
        select 1 from protrack.packages p where p.id=${packageId} and p.is_return=mail_intake.is_return
        and p.status <> 'canceled')))
    update protrack.mail_intake m set state=${packageId?'linked':'dismissed'}, package_id=${packageId}
    from target t where m.mailbox=t.mailbox and m.user_id=t.user_id and m.is_return=t.is_return
      and m.state in ('portal','missing','validation','split','error')
      and (m.id=t.id or (m.source=t.source and m.order_ref=t.order_ref
        and m.shipment_hash is not distinct from t.shipment_hash and m.received_at<=t.received_at)) returning m.id`);
  return result.rows.length>0;
}
