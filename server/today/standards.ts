import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import { easternDate, weekOf } from '@shared/today';
import { qualityTopics, standardInput, type QualityTopic, type StandardExample } from '@shared/today-decisions';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { registerTodayProvider } from './registry';

const canRead = (p: Principal) => p.via !== 'device' && (p.isAdmin || p.roleKey === 'project_manager')
  && p.access.projects === 'manage' && hasScope(p,'projects','view');

export async function qualityExamples(db: Db, p: Principal, today = easternDate()) {
  if (!canRead(p)) throw forbidden();
  const entries = (await db.execute(sql`select topic,example,check_for "checkFor",rework,version,recorded_on::text "recordedOn"
    from core.field_standard_examples order by recorded_on desc,topic`)).rows as unknown as StandardExample[];
  const active = entries.some(e => e.recordedOn >= weekOf(today).start);
  const next = active ? null : (Object.keys(qualityTopics) as QualityTopic[]).find(topic => !entries.some(e => e.topic === topic)) ?? null;
  return { entries, next, published: false };
}

export async function addExample(db:Db, p:Principal, req:Request, input:unknown) {
  if (p.via !== 'session' || p.roleKey !== 'project_manager' || !canRead(p)) throw forbidden();
  const parsed = standardInput.safeParse(input);
  if (!parsed.success) throw badRequest('Choose a topic and fill in all three descriptions.');
  const a = parsed.data;
  return db.transaction(async tx => {
    const { rows } = await tx.execute(sql`
      insert into core.field_standard_examples (topic,example,check_for,rework,actor_id,recorded_on,version)
      select ${a.topic},${a.example},${a.checkFor},${a.rework},${p.userId},${easternDate()}::date,${a.version+1}
      where ${a.version}::int=0 or exists (select 1 from core.field_standard_examples where topic=${a.topic} and version=${a.version})
      on conflict (topic) do update set example=excluded.example,check_for=excluded.check_for,
        rework=excluded.rework,actor_id=excluded.actor_id,recorded_on=excluded.recorded_on,
        version=excluded.version,updated_at=now()
      where field_standard_examples.version=${a.version} returning version`);
    if (!rows.length) throw conflict('That example changed. Reopen it before saving.');
    await audit(tx,req,{module:'projects',action:'quality.example_saved',entity:'field_standard_example',
      entityId:a.topic,after:{version:a.version+1}});
    return { saved:true, published:false, version:a.version+1 };
  });
}

registerTodayProvider({
  id:'quality-examples',module:'projects',level:'manage',roles:['project_manager'],order:30,
  async load({db,principal,today}) {
    const {entries,next} = await qualityExamples(db,principal,today);
    return { title:'Installation standards', count:next?1:0,
      summary: next ? 'One example for the crew this week.' : 'Examples saved for handbook review.',
      items:next?[{id:next,title:qualityTopics[next],subtitle:'Describe a good install and what needs fixing.'}]:[],
      empty: entries.length ? 'Nothing else needed this week.' : 'No examples yet.' };
  },
});
registerTool({
  name:'projects_quality_examples',module:'projects',access:'read',strictInput:true,permitted:canRead,
  description:'Read internal installation examples and the next suggested topic. Project managers or administrators with Projects manage. These drafts never replace the approved handbook or authorize site work.',
  input:{},handler:(_, {db,principal})=>qualityExamples(db,principal),
});
