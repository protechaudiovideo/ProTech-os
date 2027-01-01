import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, customers, projects, properties } from '@shared/schema';
import { projects as lists, items } from '@shared/schema/projects';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { seal } from '../../server/lib/seal';
import { reviewedMaterials } from '../../server/spine/reviewed-materials';
import { autoLinkJobs, setJobLink } from '../../server/spine/links';
import { app, db, resetDb, createUser } from './helpers';

let approval: string;
const call = (auth:string, body:object) => request(app).post('/api/agent/tools/crm_reconcile_materials')
  .set('Authorization',auth).send(body);
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY',randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
});
afterEach(() => { reviewedMaterials.delete(approval); vi.unstubAllEnvs(); resetEnvCache(); });

async function fixture(history = true) {
  const admin = await createUser({ email:'owner@example.test',role:'admin' });
  vi.stubEnv('PROTECH_OWNER_USER_ID',admin.id);
  const token = async (scopes:string[]) => {
    const t='ptos_'+randomBytes(32).toString('hex');
    await db.insert(apiTokens).values({ name:'review',userId:admin.id,scopes,tokenHash:sha256(t),tokenPrefix:t.slice(0,12) });
    return 'Bearer '+t;
  };
  const auth=await token(['projects:write','crm:write','proposals:read']);
  const [customer] = await db.insert(customers).values({ displayName:'Example',dtoolsId:'source-client' }).returning();
  const [property] = await db.insert(properties).values({ customerId:customer.id,address1:'10 First St' }).returning();
  const sourceId=randomUUID(), quote='Q-8';
  const [job]=await db.insert(projects).values({ name:'Living room',number:'P-1',customerId:customer.id,propertyId:property.id,dtoolsId:sourceId }).returning();
  for (const kind of ['project','opportunity','quote']) {
    const id = kind==='quote' ? quote : sourceId;
    const parent = kind==='quote' ? sourceId : 'source-client';
    const payload = seal({id,version:1,state:'Accepted',opportunityId:sourceId});
    await db.execute(sql`insert into proposals.dt_history(kind,source_id,parent_id,number,title,payload,published)
      values(${kind},${id},${parent},${id},'Room',${payload},true)`);
  }
  const [list] = await db.insert(lists).values({ name:'Field',status:'Complete',siteAddress:'10 First St (verify)' }).returning();
  const canonicalId=history ? randomUUID() : null;
  if (canonicalId) {
    await db.insert(lists).values({id:canonicalId,name:'Main',coreProjectId:job.id,dtoolsProjectId:sourceId});
    await db.insert(items).values({ projectId:canonicalId,itemName:'Speaker',qtyRequired:2 });
  }
  await db.insert(items).values({ projectId:list.id,itemName:'Speaker',qtyRequired:2,installed:'Yes' });
  const args={ listId:list.id,jobId:job.id,customerId:customer.id,sourceId,propertyId:property.id,canonicalId,quote,mode:'preview' };
  approval=sha256(JSON.stringify([list.id,job.id,customer.id,sourceId,canonicalId,property.id,job.number,quote,
    null,list.siteAddress,list.status,'10 First St',null,null]));
  reviewedMaterials.add(approval);
  return { auth, args, admin, token };
}

it('enforces approved evidence, scopes, owner, preview and current source even after approval', async () => {
  const {auth,args,token}=await fixture();
  await call(await token(['projects:read','crm:write','proposals:read']),args).expect(403);
  await call(auth,{...args,quote:'Q-2'}).expect(409);
  await call(auth,{...args,mode:'apply'}).expect(403);
  await call(auth,{...args,mode:'apply',confirm:approval,override:true}).expect(400);
  await db.execute(sql`update projects.projects set site_address='99 Other Street' where id=${args.listId}`);
  await call(auth,{...args,mode:'apply',confirm:approval}).expect(409);
  vi.stubEnv('PROTECH_OWNER_USER_ID',randomUUID());
  await call(auth,args).expect(403);
});

it.each([true,false])('links exactly once and preserves each original inventory line (history %s)',async history => {
  const {auth,args,admin}=await fixture(history);
  const rows = () => db.select().from(items).orderBy(items.id);
  const before=await rows();
  const preview=await call(auth,args).expect(200);
  expect(preview.body.result).toMatchObject({preview:true,confirm:approval});
  expect((await db.select().from(lists)).some(l=>l.historyOfId)).toBe(false);
  await call(auth,{...args,mode:'apply',confirm:approval}).expect(200);
  await call(auth,{...args,mode:'apply',confirm:approval}).expect(409);
  await autoLinkJobs(db,['projects']);
  const read = async (name:string, body:object) => (await request(app).post('/api/agent/tools/'+name)
    .set('Authorization',auth).send(body).expect(200)).body.result;
  expect(await read('crm_job_link',{module:'projects',recordId:args.listId})).toMatchObject({coreProjectId:args.jobId});
  const job = await read('crm_get_job_summary',{jobId:args.jobId});
  expect(job.links.projects).toHaveLength(1);
  expect(job.counts.equipmentLines).toBe(1);
  expect(job.fieldHistory).toEqual(history ? [{id:args.listId,name:'Field'}] : []);
  if (history) {
    await expect(db.transaction(tx=>setJobLink(tx,'projects',args.listId,args.jobId,admin.id))).rejects.toThrow(/field history/);
    await expect(db.transaction(tx=>setJobLink(tx,'projects',args.canonicalId!,null,admin.id,args.jobId))).rejects.toThrow(/field history/);
    await expect(db.execute(sql`update projects.items set qty_required=100 where project_id=${args.listId}`)).rejects.toThrow();
    expect((await read('projects_get_project',{id:args.listId})).historyJobId).toBe(args.jobId);
  }
  expect(await rows()).toEqual(before);
});

it('retains no history while a stage deduction or physical room hold is open', async () => {
  const { auth, args } = await fixture(true);
  const { listId } = args;
  const [item] = (await db.execute<{id:string}>(sql`select id from projects.items where project_id=${listId}`)).rows;
  await db.execute(sql`insert into inventory.project_inventory_deductions
    (project_id,project_item_id,from_status,to_status,requested_qty,result)
    values (${listId},${item!.id},'Reserved','Staged',1,'applied')`);
  await call(auth,args).expect(409);
  await db.execute(sql`update inventory.project_inventory_deductions set restored_at=now() where project_id=${listId}`);
  await call(auth,args).expect(200);
  await db.execute(sql`with req as (insert into purchasing.room_requirements
    (project_id,item_id,room,phase,quantity,basis) values (${listId},${item!.id},'Office','Install',1,'test') returning id)
    insert into purchasing.custody (requirement_id,inventory_id,quantity,state)
      select id,'test-stock',1,'reserved' from req`);
  await call(auth,args).expect(409);
  expect((await db.select().from(lists)).some(l => l.historyOfId)).toBe(false);
});
