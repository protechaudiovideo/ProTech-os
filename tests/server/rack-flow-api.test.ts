import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { customers, projects as jobs } from '@shared/schema';
import { items, projects as lists } from '@shared/schema/projects';
import { devices, projectRacks, projects, rackVersions } from '@shared/schema/rackbuilder';
import type { WiringPlan } from '@shared/project-flow/model';
import { createRack, getRack, lockRack, saveRack, type RackView } from '../../server/rackbuilder/lib/racks';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function fixture() {
  const actor = await createUser({email:'flow@example.com',role:'admin'});
  const [customer] = await db.insert(customers).values({displayName:'Private account',source:'dtools'}).returning();
  const [job, unrelated] = await db.insert(jobs).values(['P1','P2'].map(number => ({
    number, name:'Identical project name', customerId:customer!.id, status:'active', dtoolsId:number,
  }))).returning();
  const [list] = await db.insert(lists).values({name:'Materials',coreProjectId:job!.id}).returning();
  await db.insert(items).values({projectId:list!.id, itemName:'LG TV', brand:'LG', modelPartSku:'OLED65C4PUA',
    location:'Den', qtyRequired:1, itemType:'Equipment', costPerUnit:'85.17'});
  const [player, matrix] = await db.insert(devices).values([
    {manufacturer:'Apple', model:'A1842', category:'source', ru:1, dealerCost:152, notes:'Private product notes'},
    {manufacturer:'AVPro Edge', model:'AC-MX-42', category:'source', ru:1, msrp:2450},
  ]).returning();
  const make = (name:string, device = player!, jobId = job!.id) =>
    createRack(jobId,{name,heightU:24,depthIn:24,type:'floor'},actor,
      {devices:[{id:'player', modelId:device.id, name:device.model, uBottom:8}]});
  return {actor, make, matrix:matrix!, job:job!, unrelated:unrelated!};
}

const path = (id:string) => '/api/rackbuilder/racks/'+id+'/flow';
const local = (v:RackView) => v.wiring.signals!.units.find(u=>u.placementId)!;
const out = (v:RackView) => ({unit:local(v).id,port:'hdmi-out-1'});

it('serves the same current project to technicians and read-scoped tools and traces a cross-rack route',async()=>{
  const {actor,make,matrix,unrelated} = await fixture();
  const source = await make('Sources');
  const media = await make('Theater',matrix);
  await make('Other job',undefined,unrelated.id);
  const input = {unit:local(media).id,port:'hdmi-in-3'};
  const target = {unit:media.wiring.signals!.units.find(u=>u.label.startsWith('LG TV'))!.id,port:'hdmi-in-1'};
  const edit = (view:RackView,change:Parameters<typeof saveRack>[5]) =>
    saveRack(view.id,view.version,view.doc,actor,'ai',change,view.wiringRevision);
  const feed = await edit(media,{terminal:input,connect:out(source)});
  const connected = await edit(feed,{terminal:out(feed),connect:target});
  const routed = await edit(connected,{route:out(connected),input});

  const tech = await createUser({email:'tech@example.com',role:'technician'});
  const viewer = await loggedIn(tech.email);
  const denied = await loggedIn((await createUser({email:'other@example.com',role:'virtual_assistant'})).email);
  await request(app).get(path(source.id)).expect(401);
  await denied.get(path(source.id)).expect(403);
  await viewer.get(path(source.id)+'?version=1').expect(400);
  await viewer.get(path('invalid')).expect(400);
  const read = async (id:string) => (await viewer.get(path(id)).expect(200)).body as WiringPlan;
  const flow = await read(source.id);
  expect(flow.racks.map(r=>r.id).sort()).toEqual([source.id,media.id].sort());
  expect(flow.racks.find(r=>r.id===media.id)?.version).toBe(routed.version);
  expect(flow).toEqual(await read(media.id));
  expect(JSON.stringify(flow)).not.toMatch(/Private account|Private product notes|msrp|dealerCost|costPerUnit|Other job|actorEmail|@example/);
  const video = flow.cables.filter(c=>c.layer==='video');
  expect(video).toHaveLength(2);
  const sink = flow.devices.find(d=>d.room==='Den' && d.role==='display')!;
  const last = video.find(c=>c.to.device===sink.id)!;
  const first = video.find(c=>c.to.device===last.from.device)!;
  expect(first.from.port).toMatch(/HDMI/i);

  const admin = await loggedIn(actor.email);
  const mint = async (scope:string) => (await admin.post('/api/admin/tokens')
    .send({name:'Flow viewer',userId:tech.id,scopes:[scope]}).expect(201)).body.token;
  const key = await mint('rackbuilder:read');
  const call = (input:object, token = key) => request(app).post('/api/agent/tools/rackbuilder_project_flow')
    .set('Authorization','Bearer '+token).send({rackId:source.id,...input});
  await call({},await mint('core:read')).expect(403);
  await call({version:1}).expect(400);
  const result = (await call({}).expect(200)).body.result;
  expect(result).toMatchObject({...flow,webUrl:'/rack-builder/racks/'+source.id+'?wiring=flow'});
  const expectedRevision = result.revision;
  await call({selected:last.id}).expect(400);
  await call({expectedRevision,selected:'unknown'}).expect(404);
  for (const selected of [last.id,sink.id]) {
    const traced = (await call({selected,expectedRevision}).expect(200)).body.result.trace;
    expect(traced.cables).toEqual([first.id,last.id]);
    expect(traced.devices).toEqual([first.from.device,first.to.device,sink.id]);
  }
  // A sibling can change in place without its version number changing.
  await db.update(rackVersions).set({doc:{...routed.doc,rack:{...routed.doc.rack,name:'Renamed'}}})
    .where(and(eq(rackVersions.rackId,media.id),eq(rackVersions.version,routed.version)));
  await call({selected:last.id,expectedRevision}).expect(409);
  expect((await getRack(source.id)).version).toBe(source.version);
});

it('keeps locked snapshots, unlinked racks, samples and archived projects isolated',async()=>{
  const {actor,make,job} = await fixture();
  const first = await make('First');
  const second = await make('Second');
  const viewer = await loggedIn(actor.email);
  const read = async (id:string) => (await viewer.get(path(id)).expect(200)).body as WiringPlan;
  await db.update(rackVersions).set({doc:{...second.doc,isSample:true}}).where(eq(rackVersions.rackId,second.id));
  expect((await read(first.id)).racks.map(r=>r.id)).toEqual([first.id]);
  const sample = await read(second.id);
  expect(sample.racks.map(r=>r.id)).toEqual([second.id]);
  expect(sample.devices.some(d=>d.room==='Den')).toBe(false);
  const locked = await lockRack(first.id,first.version,actor);
  const frozen = await read(first.id);
  expect(frozen.racks).toMatchObject([{id:locked.id,locked:true}]);
  const [list] = await db.select().from(lists).where(eq(lists.coreProjectId,job.id));
  await db.update(items).set({location:'New room'}).where(eq(items.projectId,list!.id));
  expect(await read(first.id)).toEqual(frozen);
  // Move the second head into a separate archived rack project of the same core job.
  const [old] = await db.insert(projects).values({name:'Old',clientName:'Test',jobAddress:'',coreProjectId:job.id,archived:true}).returning();
  await db.update(projectRacks).set({projectId:old!.id}).where(eq(projectRacks.id,second.id));
  await db.update(rackVersions).set({doc:second.doc}).where(eq(rackVersions.rackId,second.id));
  await viewer.get(path(second.id)).expect(404);
  expect(await read(first.id)).toEqual(frozen);
  await db.update(projects).set({coreProjectId:null,archived:false});
  expect((await read(second.id)).racks.map(r=>r.id)).toEqual([second.id]);
  expect((await read(first.id)).racks.map(r=>r.id)).toEqual([first.id]);
});
