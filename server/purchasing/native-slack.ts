// Slack Events API. This receiver has no outbound token, buying capability or legacy bot handoff.
import { createHmac } from 'node:crypto';
import { raw, Router } from 'express';
import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { loadPrincipal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { safeEqual } from '../lib/crypto';
import { badRequest, forbidden, uuidParam } from '../lib/http';

export const returnsChannel = 'C0BGHTE1NNN';

function config() {
  const secret=process.env.SLACK_SIGNING_SECRET;
  const team=process.env.SLACK_RETURNS_TEAM_ID;
  if(!secret || !team) return null;
  try{
    const map=JSON.parse(process.env.SLACK_RETURNS_USERS ?? '{}');
    if(!map || typeof map!=='object' || Array.isArray(map)) return null;
    const users = new Map<string,string>();
    for (const [slack,id] of Object.entries(map)) {
      const parsed=uuidParam.safeParse(id);
      if (/^[UW][A-Z0-9]+$/.test(slack) && parsed.success) users.set(slack,parsed.data);
    }
    return users.size ? {secret,team,users} : null;
  } catch { return null; }
}
export const slackConfigured=()=>!!config();

const stamp=/^\d{10}\.\d{6}$/;
const ask=/\b(?:returns?|returning|send (?:it |these |this )?back|rma|refund|replacements?|repair|(?:ship(?:ping)? |return )?labels?|ship (?:this|these|back)|for paint(?:ing)?)\b/i;
const echo=/\b(?:tracking(?: number)?|here(?:'s| is| are) (?:the |your )?(?:ups |usps |fedex )?(?:shipping )?label|label (?:attached|ready|posted)|(?:ups|fedex|usps) (?:ground |ground saver )?label [A-Z0-9]{8,}|shipped|delivered|refund received)\b/i;
const purposeFor=(s:string)=>/\b(?:paint(?:ing)?|service)\b/i.test(s)?'service':/\brepair\b/i.test(s)?'repair':/\b(?:replacement|exchange)\b/i.test(s)?'replacement':'refund';

export function slackReturnRoutes(db:Db){
  const r=Router();
  r.post('/',raw({type:'application/json',limit:'256kb',inflate:false}),async(req,res)=>{
    const cfg=config();
    if(!cfg) return void res.sendStatus(404);
    const time=req.get('x-slack-request-timestamp')??'';
    if(!/^\d{10}$/.test(time) || Math.abs(Date.now()/1000-Number(time))>300 || !Buffer.isBuffer(req.body)) throw forbidden();
    const sig='v0='+createHmac('sha256',cfg.secret).update('v0:'+time+':').update(req.body).digest('hex');
    if(!safeEqual(sig,req.get('x-slack-signature')??'')) throw forbidden();
    let envelope;
    try {envelope=JSON.parse(req.body.toString('utf8'));} catch {throw badRequest('Invalid JSON.');}
    if(envelope?.type==='url_verification' && typeof envelope.challenge==='string') return void res.json({challenge:envelope.challenge});
    const ack=()=>{res.json({ok:true});};
    const event=envelope?.event;
    if(envelope?.team_id!==cfg.team || envelope.type!=='event_callback' || typeof envelope.event_id!=='string' ||
       !envelope.event_id || event?.type!=='message' || event.channel!==returnsChannel || event.bot_id ||
       (event.subtype && !['message_changed','file_share'].includes(event.subtype))) return ack();
    const msg=event.subtype==='message_changed'?event.message:event;
    if(!msg || msg.bot_id || msg.bot_profile || msg.app_id || (msg.subtype && msg.subtype!=='file_share') || typeof msg.text!=='string') return ack();
    const actor=cfg.users.get(msg.user);
    const ts=msg.ts, root=msg.thread_ts??ts, eventTs=msg.edited?.ts??event.event_ts??ts;
    const text=msg.text.trim().slice(0,1800);
    if(!actor || !text || ![ts,root,eventTs].every(v=>typeof v==='string' && stamp.test(v)) || echo.test(text)) return ack();
    const p=await loadPrincipal(db,actor);
    if(!p || !(atLeast(p.access.purchasing??'none','edit')||atLeast(p.access.protrack??'none','edit'))) return ack();
    const key=cfg.team+':'+returnsChannel+':'+root;
    await db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 72))`);
      const old=await tx.execute(sql`select 1 from purchasing.return_slack_events where event_id=${envelope.event_id}`);
      if(old.rows.length) return;
      const {rows:[draft]}=await tx.execute<{id:string;status:string}>(sql`
        select id,status from purchasing.native_returns where source_key=${key} for update`);
      if(!draft && !ask.test(text)) return;
      // Plain text is evidence only. Neither an edit nor a reply can authorize postage or modify an attached label.
      let id=draft?.id;
      if(!id){
        const details={item:text.slice(0,500),qty:1,purpose:purposeFor(text)};
        const inserted=await tx.execute<{id:string}>(sql`insert into purchasing.native_returns
          (requested_by,source,source_key,details) values (${actor},'slack',${key},${JSON.stringify(details)}::jsonb) returning id`);
        id=inserted.rows[0].id;
      }
      const latest=await tx.execute<{body:string;event_ts:string}>(sql`select body,event_ts from purchasing.return_slack_events
        where draft_id=${id} and message_ts=${ts} order by event_ts desc limit 1`);
      const prior=latest.rows[0];
      if(prior && (prior.event_ts>=eventTs || prior.body===text)) return;
      await tx.execute(sql`insert into purchasing.return_slack_events(event_id,draft_id,message_ts,event_ts,actor_id,body)
        values(${envelope.event_id},${id},${ts},${eventTs},${actor},${text})`);
      if(!draft || ['draft','approved'].includes(draft.status)){
        const messages=await tx.execute<{body:string}>(sql`select body from (
          select distinct on(message_ts) message_ts,body from purchasing.return_slack_events
          where draft_id=${id} order by message_ts desc,event_ts desc limit 8) m order by message_ts`);
        const context=messages.rows.map(m=>m.body).join('\n');
        await tx.execute(sql`update purchasing.native_returns
          set details=(details - 'approvedAt' - 'approvedBy' - 'approvedRate' - 'rates' - 'quotedAt' - 'pirateCents')
            || ${JSON.stringify({slackContext:context})}::jsonb,
            status='draft',updated_at=greatest(clock_timestamp(),updated_at + interval '1 millisecond')
          where id=${id}`);
      }
      await audit(tx,null,{module:'purchasing',entity:'native_return',entityId:id,
        action:draft?'native_return.slack_update':'native_return.slack_requested',after:{actor}});
    });
    ack();
  });
  return r;
}
