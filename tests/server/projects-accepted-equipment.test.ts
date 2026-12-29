import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { items, projects } from '@shared/schema/projects';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { recordSummarySeal } from '../../server/dtools/records';
import { advance, syncStatus } from '../../server/dtools/refresh';
import { handoffNewAcceptances } from '../../server/projects/accepted-equipment';
import { loadJob } from '../../server/purchasing/context';
import { createUser, db, loggedIn, resetDb } from './helpers';

const sourceId = randomUUID(), clientId = randomUUID(), quoteId = randomUUID(), jobId = randomUUID();
const propertyId = randomUUID(), owner = randomUUID();
const endpoint = '/api/agent/tools/projects_accepted_equipment';
const release = '/api/agent/tools/projects_confirm_order_review';
let admin: Awaited<ReturnType<typeof loggedIn>>;
const gear = { type: 'Product', brand: 'Demo', model: 'A', partNumber: 'A-BL', quantity: 2, catalogId: randomUUID() };
const lines = [
  { ...gear, id: 1, locationId: 5, systemId: 2, unitCost: 123.45, laborItems: [{ laborTypeId: 1, time: 1800 }] },
  { ...gear, id: 2, locationId: 6, systemId: 2, laborItems: [{ laborTypeId: 2, time: 900 }] },
  { ...gear, id: 3, quantity: 1, isClientSupplied: true },
  { ...gear, id: 4, quantity: 12, brand: 'Extra', model: 'Parts & Materials', laborItems: [{ laborTypeId: 1, time: 900 }] },
  { ...gear, id: 5, isOptional: true },
];
const planned = { installHours: 4, programmingHours: 0.5, totalHours: 4.5, missingItems: 1 };
const confirm = 'accepted_equipment:' + jobId + ':' + quoteId;
const name = 'Example theater';

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
  const email = 'accepted@example.test';
  await createUser({ email, role: 'admin' });
  admin = await loggedIn(email);
  await db.execute(sql`insert into core.customers(id,display_name,dtools_id,phone) values(${owner},'A. Test',${clientId},'2155550100')`);
  await db.execute(sql`insert into core.properties(id,customer_id,address1) values(${propertyId},${owner},'101 Example Ln')`);
  await db.execute(sql`insert into core.projects(id,customer_id,name,number,dtools_id,dtools_stage)
    values(${jobId},${owner},${name},'P-20',${sourceId},'Deposit Paid')`);
  await db.execute(sql`insert into core.dt_sync_control(equipment_since) values (now()-interval '1 day')`);
});
afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

async function archive(changes: Record<string,unknown> = {}, quoteChanges: Record<string,unknown> = {}) {
  const [run] = (await db.execute<{id:number}>(sql`insert into core.dt_sync_runs(actor,status)
    values('fixture','partial') returning id`)).rows;
  const project = { id: sourceId, name, number: 'P-20', price: 1240, clientId, changeOrderIds: [], items: lines,
    locations: [{ id: 5, name: 'Theater' }, { id: 6, name: 'Bar' }], systems: [{id:2,name:'Audio'}],
    laborTypes: [{id:1,name:'Installation',totalTimeInSeconds:14400},{id:2,name:'Programming',totalTimeInSeconds:1800}],
    ...changes };
  const quote = { id: quoteId, opportunityId: sourceId, number: 'Q-501', version: 4, price: 1240,
    state: 'Accepted', systemState: 'Accepted', acceptedDate: new Date(Date.now()-60000).toISOString(),
    items: lines.map(i => ({ ...i, id: i.id+10 })), ...quoteChanges };
  const opp = {id: sourceId, clientId, quoteIds: [quoteId]};
  for (const [kind, raw, parent] of [['opportunity',opp,clientId],['quote',quote,sourceId],['project',project,clientId]] as const) {
    const summary = recordSummarySeal(kind,raw.id,parent,'unchanged',raw);
    await db.execute(sql`insert into core.dt_sync_records(run_id,kind,source_id,parent_id,sealed,summary_sealed)
      values (${run.id},${kind},${raw.id},${parent},${seal(raw)},${summary})`);
  }
  return { sourceId, jobId, quoteId, runId: run.id };
}

it('pins one converted job, preserves split labor, excludes options, holds prior orders and cannot repeat the handoff', async () => {
  const target = { ...await archive(), propertyId };
  const arguments_ = { ...target, mode: 'apply', confirm };
  const manager = 'manager@example.test';
  await createUser({email: manager,role:'project_manager'});
  const pm = await loggedIn(manager);
  await pm.post(endpoint).send(arguments_).expect(403);
  await admin.post(endpoint).send({...arguments_,confirm:'wrong'}).expect(403);
  await admin.post(endpoint).send({...arguments_,propertyId:randomUUID()}).expect(409);
  await admin.post(endpoint).send({...arguments_,runId:target.runId+1}).expect(409);
  const preview = (await admin.post(endpoint).send({...target,mode:'preview'}).expect(200)).body.result;
  expect(preview).toMatchObject({status:'preview',rows:3,units:5,clientUnits:1,planned,rooms:['Theater','Bar','Unassigned']});
  expect(await db.select().from(projects)).toHaveLength(0);
  const results = await Promise.all([1,2].map(() => admin.post(endpoint).send(arguments_).expect(200)));
  expect(results.map(r=>r.body.result.status).sort()).toEqual(['alreadyImported','imported']);
  const projectId = results[0].body.result.projectId;
  expect(await db.select().from(projects)).toMatchObject([{id:projectId,coreProjectId:jobId,
    siteAddress:'101 Example Ln',clientName:'A. Test',notes:'Contact: A. Test, (215) 555-0100'}]);
  const saved = await db.select().from(items).orderBy(items.dtoolsItemId);
  expect(saved).toMatchObject([{location:'Theater',system:'Audio',installHoursPerUnit:0.5,costPerUnit:'123.45'},
    {location:'Bar',programmingHoursPerUnit:0.25},{whoSuppliesItem:'Client',installHoursPerUnit:null}]);
  const page = (await admin.post('/api/agent/tools/projects_list_project_items').send({projectId}).expect(200)).body.result;
  expect(page.projectLabor.planned).toEqual(planned);
  expect((await loadJob(db,projectId))?.purchaseHold).toContain('prior orders');
  const review = {jobId,quoteId,projectId,evidence:'Example evidence',confirm:'reviewed_orders:'+projectId+':'+quoteId};
  await pm.post(release).send(review).expect(403);
  await admin.post(release).send({...review,jobId:randomUUID()}).expect(403);
  await admin.post(release).send(review).expect(200);
  expect((await loadJob(db,projectId))?.purchaseHold).toBeNull();
});

it('daily handoff skips historical acceptance, creates only once for new work and preserves deletion', async () => {
  const old = await archive({}, {acceptedDate:'2020-01-01T10:00:00'});
  await handoffNewAcceptances(db,old.runId);
  expect(await db.select().from(projects)).toHaveLength(0);
  const current = await archive();
  await db.execute(sql`update core.dt_sync_runs set status='running',phase='quote' where id=${current.runId}`);
  await advance(db);
  expect((await syncStatus(db)).equipmentSince).toBeTruthy();
  expect(await db.select().from(projects)).toHaveLength(1);
  await handoffNewAcceptances(db,current.runId);
  const lists = await db.select().from(projects);
  expect(lists).toHaveLength(1);
  expect(await db.select().from(items)).toHaveLength(3);
  expect((await loadJob(db,lists[0]!.id))?.purchaseHold).toBeNull();
  await db.delete(projects);
  await handoffNewAcceptances(db,(await archive()).runId);
  expect(await db.select().from(projects)).toHaveLength(0);
});

it('holds conflicting and incomplete sources and a competing same-name list without changing equipment', async () => {
  for (const [p,q] of [[{changeOrderIds:['one']},{}],[{isArchived:true},{}],[{}, {items:lines.slice(0,2)}],
    [{},{state:'Reopened'}],[{}, {price:100}], [{clientId:randomUUID()},{}]] as const) {
    const target = await archive(p,q);
    await admin.post(endpoint).send({...target,mode:'apply',confirm}).expect(409);
  }
  expect(await db.select().from(projects)).toHaveLength(0);
  await db.insert(projects).values({name});
  const target = await archive();
  await handoffNewAcceptances(db,target.runId);
  expect(await db.select().from(projects)).toHaveLength(1);
  expect(await db.select().from(items)).toHaveLength(0);
  const [run] = (await db.execute(sql`select issues from core.dt_sync_runs where id=${target.runId}`)).rows;
  expect(run?.issues).toMatchObject([{kind:'quote',id:quoteId}]);
});
