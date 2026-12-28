// One owner-requested reconciliation. Fixed, reviewed original source files only.
// No general importer, settings, payroll writes, outbox replay or status transitions.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { registerTool } from '../platform/mcp';
import { audit } from '../core/audit';
import { getCopier } from './registry';
import { ident } from './source';
import { targetInfo, type Tx } from './target';
import { badRequest } from '../lib/http';

const pinned = {
  protrack:'f6006fc72c6bc1d6d571957fee8ef5a9c40d0d8d59e46229002153d7c9df4147',
  timeclock:'cf20b89b20be59caa6b4199f59dfa14b84ce989d2ceb5e261d90ed68a36bbe5b',
};
const stale = new Set([
  '74a5e3ec81cb294301668cbd25b1b32a6947087f05c6ffaa4d41862c19377724',
  '7c2f35c1ce9873104ee42157e950d0705f800f046676180f1d9bd84933c7602c',
  '34a8ebec11382d6e1c08cf30ed2949f78efd7648602007b2943eb77c591e9a10',
]);
type App = keyof typeof pinned;
type Snapshot = Record<string,Record<string,unknown>[]>;
const digest=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
export function decode(app:App,input:string):Snapshot {
  const bytes=Buffer.from(input,'base64');
  if(digest(bytes)!==pinned[app]) throw badRequest('Not the reviewed source');
  return JSON.parse(gunzipSync(bytes,{maxOutputLength:3500000}).toString());
}
const tables = {
  protrack:['labels','packages','package_labels','tracking_events'],
  timeclock:['projects','time_entries','clock_in_requests','clock_out_requests','paychecks'],
};
export async function reconcile(tx:Tx, app:App, data:Snapshot) {
  const report:Record<string,unknown>={};
  const failures:string[]=[];
  if(app==='timeclock'){
    const workers=await tx.execute(sql`select s.id, u.id is not null as found,
      lower(s.email)=lower(u.email) as same, u.core_user_id is not null as linked,
      c.id is not null as account, c.is_active as active, c.invite_accepted_at is not null as accepted
      from jsonb_to_recordset(${JSON.stringify(data.users)}::jsonb) s(id text,email text)
      left join timeclock.users u on u.id=s.id left join core.users c on lower(c.email)=lower(u.email)`);
    report.workers=workers.rows;
  }
  for(const table of tables[app]){
    const step=getCopier(app)!.steps.find(x=>x.key===table)!;
    const dest=sql.raw(targetInfo(step).name);
    const cols=step.source.columns;
    const names=sql.raw(cols.map(ident).join(','));
    const src=sql`select ${names} from jsonb_populate_recordset(null::${dest},${JSON.stringify(data[table])}::jsonb)`;
    const keys=sql.raw(cols.map(k=>'s.'+ident(k)).join(','));
    await tx.execute(sql`lock table ${dest} in share row exclusive mode`);
    const count=async(filter:ReturnType<typeof sql>)=>Number((await tx.execute(sql`with s as (${src}) select count(*)::int n from s left join ${dest} d using(id) where d.id is null and (${filter})`)).rows[0]!.n);
    let corrected=0;
    if(table==='time_entries'){
      const candidates=await tx.execute<{id:string;start:string;finish:string|null}>(sql`with s as (${src})
        select d.id,to_char(d.clock_in_time,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as start,
        to_char(d.clock_out_time,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as finish
        from s join timeclock.time_entries d using(id) where s.user_id=d.user_id
        and (s.clock_in_time,s.clock_out_time) is distinct from (d.clock_in_time,d.clock_out_time)`);
      for(const r of candidates.rows){
        if(!stale.has(digest(JSON.stringify([r.id,r.start,r.finish])))) continue;
        const changed=await tx.execute(sql`with s as (${src}) update timeclock.time_entries d
          set clock_in_time=s.clock_in_time,clock_out_time=s.clock_out_time from s where s.id=d.id and d.id=${r.id}
          and not exists(select 1 from timeclock.pay_runs p where p.user_id=d.user_id and p.approved_at is not null
          and (s.clock_in_time::date between p.start_day::date and p.end_day::date)) returning d.id`);
        corrected+=changed.rows.length;
      }
      if(await count(sql`not exists(select 1 from timeclock.users u where u.id=s.user_id)
        or (s.project_id is not null and not exists(select 1 from timeclock.projects p where p.id=s.project_id))
        or exists(select 1 from timeclock.time_entries e where e.user_id=s.user_id
          and e.clock_in_time<coalesce(s.clock_out_time,'infinity') and s.clock_in_time<coalesce(e.clock_out_time,'infinity'))
        or exists(select 1 from timeclock.pay_runs p where p.user_id=s.user_id and p.approved_at is not null
          and s.clock_in_time::date between p.start_day::date and p.end_day::date)`))failures.push('shift overlap, worker, job or paid period');
    }
    if(table==='clock_in_requests'||table==='clock_out_requests'){
      if(await count(sql`not exists(select 1 from timeclock.users u where u.id=s.user_id)
        or (s.time_entry_id is not null and not exists(select 1 from timeclock.time_entries e where e.id=s.time_entry_id and e.user_id=s.user_id))`)) failures.push(table+' reference');
    }
    if(table==='packages' && await count(sql`exists(select 1 from protrack.packages p where protrack.tracking_key(p.tracking_number)=protrack.tracking_key(s.tracking_number))
      or exists(select 1 from protrack.deleted_packages p where p.package_id=s.id or p.tracking_key=protrack.tracking_key(s.tracking_number))`))failures.push('duplicate or removed tracking');
    const missing=await count(sql`true`);
    if(missing && (table==='projects'||table==='paychecks')) failures.push(table+' snapshot changed');
    if(failures.length) break;
    const inserted=missing? (await tx.execute(sql`with s as (${src}) insert into ${dest} (${names}) select ${keys} from s
      where not exists(select 1 from ${dest} d where d.id=s.id) returning id`)).rows.length:0;
    if(inserted!==missing){failures.push(table+' skipped');break;}
    const differences=await tx.execute(sql`with s as (${src}), d as (select ${names} from ${dest})
      select s.id,array(select key from jsonb_each(to_jsonb(s)) v where v.value is distinct from to_jsonb(d)->v.key) fields
      from s left join d using(id) where to_jsonb(s) is distinct from to_jsonb(d) order by s.id`);
    report[table]={source:data[table]!.length,inserted,corrected,differences:differences.rows.slice(0,15),different: differences.rows.length};
  }
  return {report,failures};
}
export function registerReconciliation(){
  for(const app of ['timeclock','protrack'] as const) registerTool({
    name:app+'_dec28_reconciliation', module:app, access:'write',tokenOnly:true,strictInput:true,
    permitted:p=>p.isAdmin&&p.userId==='9a75db95-9caa-4a52-be1b-74874e13938a'&&p.access[app]==='manage'
      && process.env.VERCEL_ENV==='production'&&Date.now()<Date.parse('2026-12-30T00:00Z'),
    description:'Owner-only December 28 original source check. Accepts only the reviewed file. Omitting confirmation rolls back the entire rehearsal.',
    input:{snapshot:z.string().max(500000),confirm:z.string().length(64).optional()},
    async handler({snapshot,confirm},{db,req}){
      const rows=decode(app,snapshot);
      const rollback=new Error('Rehearsal');
      let preview:unknown;
      try{
        return await db.transaction(async tx=>{
          await tx.execute(sql`set local lock_timeout='2s'`);
          const outcome=await reconcile(tx,app,rows);
          const receipt=digest(JSON.stringify(outcome));
          preview={...outcome,receipt,committed:false};
          if(!confirm||confirm!==receipt||outcome.failures.length)throw rollback;
          await audit(tx as unknown as typeof db,req,{module:app,action:'owner.dec28_reconciliation',after:{receipt,source:pinned[app],...outcome}});
          return {...outcome,receipt,committed:true};
        });
      }catch(e){if(e===rollback)return preview;throw e;}
    }
  });
}
