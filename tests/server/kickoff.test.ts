import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import type { KickoffAction, KickoffView } from '@shared/kickoff';
import { emptyDoc } from '@shared/layout/types';
import { jobKickoffEvents } from '@shared/schema/kickoff';
import { layoutPlanFiles, layoutPlans } from '@shared/schema/layout';
import { changeOrders, changeOrderItems, clientDocuments, dailyReports, intakes, properties, projects, signDocuments } from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { kickoffOwnedQueue, kickoffProof, kickoffQueue } from '../../server/lifecycle/kickoff';
import { networkView } from '../../server/engineering/network';
import { addDays, localDate } from '../../server/lifecycle/store';
import { workRelease } from '../../server/projects/accepted-plan';
import { setProposalsContext } from '../../server/proposals';
import { changeOrderProposal } from '../../server/proposals/os/actions';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

afterEach(() => vi.unstubAllEnvs());

const review = (v: KickoffView): KickoffAction => ({
  action: 'review', rooms: v.changedRooms, checkedPlans: true,
  ...(!v.racks.length && { noRackReason: 'Wall mounted equipment only.' }),
});
const accept = (v: KickoffView): KickoffAction => ({ action: 'accept', reviewId: v.review!.id });

async function fixture(calculators = false) {
  await resetDb();
  setProposalsContext(undefined);
  const owner = await createUser({ email: 'lead@example.test', name: 'Avery Owner', role: 'admin' });
  const manager = await createUser({ email: 'planner@example.test', name: 'Pat Manager', role: 'project_manager' });
  const technician = await createUser({ email: 'tech@example.test', name: 'Terry Tech', role: 'technician' });
  const admin = await loggedIn(owner.email);
  const pm = await loggedIn(manager.email);
  const tech = await loggedIn(technician.email);
  const customer = (await admin.post('/api/crm/customers').send({
    displayName: 'Sample property', email: 'customer@example.test',
    property: { address1: '5 Pine Road', city: 'Media', state: 'PA', postalCode: '19063' },
  }).expect(201)).body;
  const { quoteId } = (await admin.post('/api/proposals/os/proposals')
    .send({ customerId: customer.id, name: 'Audio and display' }).expect(201)).body;
  const command = async (command: object) => {
    const { revision } = (await admin.get('/api/proposals/workspace').expect(200)).body;
    return (await admin.post('/api/proposals/workspace').send({ command, revision }).expect(200)).body.selectedId;
  };
  const lines = [
    { id: 'tv', name: 'Wall display', location: 'Theater', quantity: 1, sku: 'T7', model: 'T7', manufacturer: 'Fixture', priceCents: 233333, laborHours: 2 },
    { id: 'sp', name: 'Speakers', location: 'Patio', quantity: 2, sku: 'S4', model: 'S4', manufacturer: 'Fixture', priceCents: 24500, laborHours: 1 },
    ...(calculators ? [
      {id:'sw',name:'Network switch',manufacturer:'Ubiquiti',model:'USW-Pro-24-PoE',sku:'USW-Pro-24-PoE',location:'Theater',quantity:1,priceCents:25000,laborHours:1},
      {id:'nv',name:'Network recorder',manufacturer:'Ubiquiti',model:'UNVR',sku:'UNVR',location:'Theater',quantity:1,priceCents:15000,laborHours:1},
      {id:'hd',name:'Hard drive',manufacturer:'Ubiquiti',model:'UACC-HDD-E-8TB',sku:'UACC-HDD-E-8TB',location:'Theater',quantity:1,priceCents:15000,laborHours:1},
      {id:'cam',name:'IP camera',manufacturer:'Ubiquiti',model:'UVC-G6-BULLET',sku:'UVC-G6-BULLET',location:'Patio',quantity:4,priceCents:18000,laborHours:1},
      {id:'ap',name:'Access point',manufacturer:'Ubiquiti',model:'U6-PRO',sku:'U6-PRO',location:'Patio',quantity:2,priceCents:18000,laborHours:1},
      {id:'ga',name:'Amplifier',manufacturer:'KGEAR',model:'GA41',sku:'GA41',location:'Patio',quantity:1,priceCents:15000,laborHours:1},
      {id:'gh',name:'Speaker',manufacturer:'KGEAR',model:'GH8',sku:'GH8',location:'Patio',quantity:2,priceCents:16000,laborHours:1},
    ] : []),
    { id: 'x', name: 'Optional extra', location: 'Loft', quantity: 1, priceCents: 2000, optional: true, selected: false },
  ];
  await command({ type: 'quote.save', quoteId, patch: {
    lines, scope: 'Theater: mount the display.\nPatio: provide independent volume.\nPassword is secret.\nPrice $250.',
    exclusions: 'Painting by others.',
  } });
  const expectedFingerprint = (await admin.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body.current.fingerprint;
  const response = await admin.post('/api/proposals/proposals').send({quoteId, expectedFingerprint, action:'present'});
  expect(response.status,response.text.slice(0,500)).toBe(201);
  const { publication } = response.body;
  const sell = () => admin.post('/api/proposals/proposals/' + publication.id + '/accept').send({
    expectedFingerprint, acknowledgeOffline: true, approverName: 'Sam Sample', note: 'Approved by phone',
  }).expect(200);
  await sell();
  const [{jobId, list, projectId}] = (await db.execute<{ jobId: string; list: string; projectId: string }>(sql`
    select core_project_id "jobId", materials_project_id list, project_id "projectId" from proposals.job_handoffs where quote_id=${quoteId}
  `)).rows;
  const job = '/api/lifecycle/jobs/' + jobId;
  const path = job + '/pm-package';
  const read = async (): Promise<KickoffView> => {
    const response = await pm.get(path);
    expect(response.status, response.text.slice(0,500)).toBe(200);
    return response.body;
  };
  const submit = async (v: KickoffView, change: KickoffAction, status = 200): Promise<KickoffView> => {
    const response = await pm.post(path).send({operationId: randomUUID(), version: v.version, change});
    expect(response.status, response.text.slice(0,500)).toBe(status);
    return response.body;
  };
  const assign = async () => submit(await read(), {action: 'assign', pmUserId: manager.id});
  const meet: KickoffAction = {action: 'meeting', heldOn: localDate(), attendeeId: owner.id, summary: 'Reviewed the mounting locations together.'};
  const take = async () => {
    let v = await assign();
    v = await submit(v, review(v));
    v = await submit(v, meet);
    return submit(v, accept(v));
  };
  return { owner, manager, technician, admin, pm, tech, job, jobId, list, quoteId, projectId, path,
    customerId: customer.id, lines, sell, command, read, submit, assign, meet, take };
}

it('binds the meeting and acceptance to the exact assigned person and package while retaining independent work holds', async () => {
  const f = await fixture();
  await f.sell();
  const first = await f.read();
  expect(first.method).toBe('offline_acceptance');
  expect(first.engineering.status).toBe('unreviewed');
  expect(first.rooms.map(r => r.room)).toEqual(['Patio', 'Theater']);
  expect(first.rooms[0].promises).toEqual(['Patio: provide independent volume.']);
  expect(first.rooms[0].tests.join(' ')).toContain('independent volume');
  expect(first.site).toContain('5 Pine');
  expect(first.exclusions).toContain('Painting');
  expect(JSON.stringify(first)).not.toMatch(/password|secret|233333|\$250|optional extra|Cents/i);
  expect(await db.select().from(jobKickoffEvents)).toHaveLength(0);
  await f.tech.get(f.path).expect(403);
  await f.pm.post(f.job + '/kickoff/pm_ack').send({done:true}).expect(409);
  await f.submit(first, {action:'assign', pmUserId: f.technician.id}, 400);
  await f.submit(first, review(first), 403);
  let v = await f.assign();
  expect((await kickoffProof(db, f.jobId))?.accepted).toBe(false);
  const [bound] = await db.select().from(projects).where(eq(projects.id,f.jobId));
  expect(bound.propertyId).toBeTruthy();
  expect((await kickoffProof(db,f.jobId))?.rooms.every(r => r.blockers.includes('Engineering review · unreviewed'))).toBe(true);
  await f.submit(v, f.meet, 409);
  await f.submit(v, {...review(v), rooms: []} as KickoffAction, 409);
  await f.submit(v, {action:'review', checkedPlans:true, rooms: v.changedRooms}, 400);
  v = await f.submit(v, review(v));
  await f.submit(v, accept(v), 409);
  await f.submit(v, { ...f.meet, heldOn: addDays(localDate(),1) } as KickoffAction, 400);
  v = await f.submit(v, f.meet);
  expect(v.accepted).toBe(false);
  const input = { version: v.version, operationId: randomUUID(), change: accept(v) };
  await f.admin.post(f.path).send(input).expect(403);
  const [a,b] = await Promise.all([f.pm.post(f.path).send(input), f.pm.post(f.path).send(input)]);
  expect([a.status,b.status]).toEqual([200,200]);
  expect((await db.select().from(jobKickoffEvents)).filter(e => e.data.action === 'accept')).toHaveLength(1);
  expect((await f.read()).accepted).toBe(true);
  const life = (await f.pm.get(f.job).expect(200)).body;
  expect(life.kickoffDone).toBe(true);
  expect(life.readyBlockers.join(' ')).toContain('unreviewed');
  expect(await workRelease(db,f.list)).toBe('pending_deposit');
  expect(await kickoffQueue(db, f.manager.id,false)).toEqual([]);
});

it('requires the active owner by ID for initial handoff, including a fresh check before acceptance', async () => {
  const f = await fixture();
  const assigned = await f.assign();
  const reviewed = await f.submit(assigned, review(assigned));
  const other = await createUser({ email: 'second@example.test', role: 'admin', name: f.owner.name });
  const meeting = { version: reviewed.version, operationId: randomUUID(), change: f.meet };
  vi.stubEnv('PROTECH_OWNER_USER_ID', undefined);
  const ambiguous = await f.read();
  expect(ambiguous.meetingRequirement?.attendeeIds).toEqual([]);
  expect(ambiguous.meetingRequirement?.issue).toMatch(/active company owner/);
  expect((await kickoffQueue(db, f.manager.id, false))[0].action).toBe(ambiguous.meetingRequirement?.issue);
  await f.pm.post(f.path).send(meeting).expect(409);
  vi.stubEnv('PROTECH_OWNER_USER_ID', f.owner.id);
  const token = (await f.admin.post('/api/admin/tokens').send({
    name: 'Planner', userId: f.manager.id, scopes: ['crm:write', 'projects:write'],
  }).expect(201)).body.token;
  const viaTool = () => request(app).post('/api/agent/tools/job_kickoff_get').set('Authorization', 'Bearer ' + token)
    .send({ jobId: f.jobId }).expect(200);
  expect((await viaTool()).body.result.meetingRequirement).toEqual({
    role: 'owner', attendeeIds: [f.owner.id], issue: null,
  });
  await request(app).post(f.path).set('Authorization', 'Bearer ' + token).send(meeting).expect(403);
  for (const attendeeId of [f.technician.id, f.manager.id, other.id])
    await f.pm.post(f.path).send({ ...meeting, change: { ...f.meet, attendeeId } }).expect(400);
  await f.pm.post(f.path).send(meeting).expect(200);
  await f.pm.post(f.path).send(meeting).expect(200);
  const confirmed = (await viaTool()).body.result;
  expect(confirmed.meeting).toMatchObject({ ownerId: f.owner.id, attendeeId: f.owner.id, by: f.manager.name });
  expect(confirmed.history.filter((h: { action: string }) => h.action === 'meeting')).toHaveLength(1);
  vi.stubEnv('PROTECH_OWNER_USER_ID', other.id);
  expect((await f.read()).meeting).toBeNull();
  await f.submit(reviewed, accept(reviewed), 409);
  await f.pm.post(f.path).send({ ...meeting, operationId: randomUUID(), change: { ...f.meet, attendeeId: other.id } }).expect(200);
  const accepted = await f.submit(reviewed, accept(reviewed));
  expect(accepted.meeting?.ownerId).toBe(other.id);
  vi.stubEnv('PROTECH_OWNER_USER_ID', undefined);
  expect(await f.read()).toMatchObject({ accepted: true, meeting: { ownerId: other.id } });
  // A completed handoff from before owner IDs were recorded keeps its receipt.
  await db.execute(sql`update core.job_kickoff_events set data=data-'meetingOwnerId' where id=${accepted.meeting!.id}`);
  expect(await f.read()).toMatchObject({ accepted: true, meeting: { id: accepted.meeting!.id, ownerId: null } });
});

it('requires a distinct eligible project manager when the owner takes the job', async () => {
  const f = await fixture();
  const other = await createUser({ role: 'admin', email: 'other@example.test' });
  vi.stubEnv('PROTECH_OWNER_USER_ID', f.owner.id);
  const save = async (v: KickoffView, change: KickoffAction, status = 200): Promise<KickoffView> =>
    (await f.admin.post(f.path).send({ version: v.version, operationId: randomUUID(), change }).expect(status)).body;
  const assigned = await save(await f.read(), { action: 'assign', pmUserId: f.owner.id });
  const reviewed = await save(assigned, review(assigned));
  expect(reviewed.meetingRequirement).toEqual({ role: 'project_manager', attendeeIds: [f.manager.id], issue: null });
  const withPerson = (attendeeId: string) => ({ ...f.meet, attendeeId } as KickoffAction);
  for (const id of [f.owner.id, other.id, f.technician.id]) await save(reviewed, withPerson(id), 400);
  await save(reviewed, withPerson(f.manager.id));
  await db.execute(sql`update core.users set is_active=false where id=${f.manager.id}`);
  await save(reviewed, accept(reviewed), 409);
  expect((await f.admin.get(f.path).expect(200)).body.meetingRequirement?.issue).toMatch(/separate active project manager/);
  const next = await createUser({ role: 'project_manager', email: 'next@example.test' });
  await save(reviewed, withPerson(next.id));
  const accepted = await save(reviewed, accept(reviewed));
  expect(accepted).toMatchObject({ accepted: true, meeting: { by: f.owner.name, attendeeId: next.id, ownerId: f.owner.id } });
});

it('keeps unrelated rooms accepted when a drawing changes and rejects stale signoff', async () => {
  const f = await fixture();
  const fileId = randomUUID();
  const doc: ReturnType<typeof emptyDoc> = { ...emptyDoc(),
    floors: [{id:'level', name:'First floor', fileId, pageIndex:0, widthPt:800,heightPt:400,rotation:0,
      legend: {visible:false, x:1,y:1,scale:1}}],
    rooms: [{id:'theater',name:'Theater',floorId:'level',points:[[0,0],[400,0],[400,400],[0,400]]},
      {id:'patio',name:'Patio',floorId:'level',points:[[400,0],[800,0],[800,400],[400,400]]}],
    devices: [{id:'display',floorId:'level', type:'tv', x:42,y:110,rot:0,size:1,label:'Fireplace wall'}],
  };
  const [plan] = await db.insert(layoutPlans).values({coreProjectId: f.jobId, name:'Locations',doc}).returning();
  await db.insert(layoutPlanFiles).values({ id:fileId, planId:plan.id,name:'Drawing',size:100,storageKey:'fixture',status:'ready' });
  const approved = await f.take();
  await db.insert(layoutPlans).values({coreProjectId: f.jobId, seriesId: plan.id, name:'Alternate', status:'draft',doc});
  expect((await f.read()).accepted).toBe(true);
  const patio = approved.rooms.find(r => r.room === 'Patio')!;
  const theater = approved.rooms.find(r => r.room === 'Theater')!;
  doc.devices[0].x += 80;
  doc.devices[0].label = 'South wall';
  await db.update(layoutPlans).set({doc,version:2}).where(eq(layoutPlans.id,plan.id));
  const changed = await f.read();
  expect(changed.accepted).toBe(false);
  expect(changed.changedRooms).toEqual([theater.key]);
  expect(JSON.stringify(changed.differences)).toMatch(/Fireplace wall.*South wall/);
  const proof = await kickoffProof(db,f.jobId);
  expect(proof?.rooms.find(r => r.key === patio.key)).toMatchObject({accepted:true,fingerprint:patio.fingerprint});
  expect(proof?.rooms.find(r => r.key === theater.key)?.accepted).toBe(false);
  await f.submit(approved,accept(approved),409);
  expect((await kickoffQueue(db,f.manager.id,false))[0]).toMatchObject({action:'Review the changed package'});
  const checked = await f.submit(changed, review(changed));
  expect(checked.meeting?.id).toEqual(approved.meeting?.id);
  const rereviewed = await f.submit(checked,accept(checked));
  expect(rereviewed.accepted).toBe(true);
  expect(rereviewed.rooms.find(r => r.key === patio.key)?.fingerprint).toBe(patio.fingerprint);
  // A new drawing revision without a reliable placement-level difference
  // cannot silently reuse the previous room checks.
  await db.update(layoutPlans).set({version:3}).where(eq(layoutPlans.id,plan.id));
  const replaced = await f.read();
  expect(replaced.changedRooms.sort()).toEqual([patio.key, theater.key].sort());
  expect((await kickoffProof(db,f.jobId))?.rooms.every(r => !r.accepted)).toBe(true);
  const reviewAll = await f.submit(replaced,review(replaced));
  expect((await f.submit(reviewAll,accept(reviewAll))).accepted).toBe(true);
  doc.devices[0].flagged = true;
  await db.update(layoutPlans).set({doc, version:4}).where(eq(layoutPlans.id,plan.id));
  const flagged = await f.read();
  expect(flagged.changedRooms).toEqual([theater.key]);
  await f.submit(flagged,review(flagged),409);
  const holds = (await kickoffProof(db,f.jobId))!.rooms;
  expect(holds.find(r => r.key === patio.key)?.blockers.join(' ')).not.toContain('placements');
  expect(holds.find(r => r.key === theater.key)?.blockers.join(' ')).toContain('placements');
});

it('keeps a signed field change visible and blocks only the affected room until the exact contract change is applied', async () => {
  const f = await fixture();
  const path = '/api/proposals/os/engineering/quotes/' + f.quoteId;
  const { revision } = (await f.admin.get(path).expect(200)).body;
  await f.admin.post(path).send({ revision, notes:'Check the bracket location.', answers:{}, research:false }).expect(200);
  const original = await f.take();
  const { coId, totalCents } = (await f.pm.post(f.job + '/field-change').send({
    requestId: randomUUID(), review: { requestedBy: 'Client', ourMistake:false, exception:'standard' },
    kind: 'addition', description: 'Patio volume control calibration', items: [], technicians:1, minutes:60, separateTrip:false,
    schedule:'During this visit', discountCents:0, reason:'',
  }).expect(201)).body;
  expect((await f.read()).version).toBe(original.version);
  // Reproduce the boundary between the signed receipt and contract application.
  await db.update(changeOrders).set({ status:'sent' }).where(eq(changeOrders.id, coId));
  const [signed] = await db.insert(signDocuments).values({
    title:'Patio', customerId:f.customerId, status:'Completed', completedAt:new Date(),
    originalKey:'original', originalHash:'h', preparedKey:'prepared', preparedHash:'h', pageCount:1,
  }).returning();
  const [document] = await db.insert(clientDocuments).values({
    jobId:f.jobId, customerId:f.customerId, changeOrderId:coId, refId:coId, title:'Patio', kind:'change_order',
    signedAt:new Date(), acceptedAt:new Date(), signDocumentId:signed.id, signingTotalCents:totalCents,
    acceptedTotalCents:totalCents, sentById:f.manager.id,
  }).returning();
  const pending = await f.read();
  const hold = /Review signed change 1 in Change orders/;
  expect(pending.accepted).toBe(false);
  expect(pending.changes.join(' ')).toContain('Patio volume control calibration');
  expect(pending.blockers.join(' ')).toMatch(hold);
  const tool = await f.pm.post('/api/agent/tools/job_kickoff_get').send({ jobId:f.jobId }).expect(200);
  expect(tool.body.result).toMatchObject({ blockers:pending.blockers, changes:pending.changes });
  expect(JSON.stringify(tool.body.result)).not.toMatch(/Cents|applicationId|signDocumentId/);
  const proof = await kickoffProof(db, f.jobId);
  expect(proof?.rooms.find(r => r.room === 'Theater')).toMatchObject({ accepted:true, blockers:[] });
  expect(proof?.rooms.find(r => r.room === 'Patio')?.blockers.join(' ')).toMatch(hold);
  await f.submit(pending, review(pending), 409);
  const owner = await loadPrincipal(db, f.owner.id);
  const { refId: changeOrderId } = await changeOrderProposal(db, owner!, coId, document);
  for (const to of ['presented','accepted']) await f.command({ type:'changeOrder.transition', changeOrderId, to });
  expect((await f.read()).blockers.join(' ')).toMatch(hold);
  await f.command({ type:'changeOrder.apply', changeOrderId });
  const applied = await f.read();
  expect(applied.blockers.join(' ')).not.toMatch(hold);
  expect(applied.changedRooms).toEqual([original.rooms.find(r => r.room === 'Patio')!.key]);
  const checked = await f.submit(applied, review(applied));
  expect(checked.meeting?.id).toBe(original.meeting?.id);
  // An amount mismatch after review cannot inherit approval.
  await db.update(clientDocuments).set({ signingTotalCents:totalCents + 1 }).where(eq(clientDocuments.id, document.id));
  await f.submit(checked, accept(checked), 409);
  expect((await f.read()).blockers.join(' ')).toMatch(hold);
  await db.update(clientDocuments).set({ signingTotalCents:totalCents }).where(eq(clientDocuments.id, document.id));
  expect((await f.submit(checked, accept(checked))).accepted).toBe(true);
  await db.execute(sql`delete from proposals.change_order_links where lifecycle_change_order_id=${coId}`);
  const lost = await f.read();
  expect(lost.accepted).toBe(false);
  expect(lost.blockers.join(' ')).toMatch(hold);
  expect(lost.changes).toEqual(applied.changes);
  // When scope cannot be placed in a room, nobody should infer clearance.
  const [shared] = await db.insert(changeOrders).values({ jobId:f.jobId, seq:2, status:'sent' }).returning();
  await db.insert(changeOrderItems).values({
    jobId:f.jobId, changeOrderId:shared.id, description:'Reroute the main feed', quantity:1, kind:'scope', source:'field',
  });
  await db.insert(clientDocuments).values({
    jobId:f.jobId, customerId:f.customerId, changeOrderId:shared.id, refId:shared.id, kind:'change_order',
    title:'Main feed', acceptedAt:new Date(), signedAt:new Date(), acceptedTotalCents:10000,
  });
  const all = await kickoffProof(db, f.jobId);
  expect(all?.rooms).toHaveLength(2);
  expect(all?.rooms.every(r => !r.accepted && r.blockers.join(' ').includes('Review signed change 2'))).toBe(true);
});

it('preserves a stale materials list and distinguishes approved revisions from unsigned work', async () => {
  const f = await fixture();
  const approved = await f.take();
  const theater = approved.rooms.find(r => r.room === 'Theater')!;
  const changeOrderId = await f.command({type:'changeOrder.create',projectId:f.projectId,title:'Second display'});
  await f.command({type:'changeOrder.save',changeOrderId,patch:{ lines:f.lines.map(l => l.id === 'tv' ? {...l,quantity:2} : l) }});
  expect((await f.read()).accepted).toBe(true);
  for (const to of ['presented','accepted']) await f.command({type:'changeOrder.transition',changeOrderId,to});
  await f.command({type:'changeOrder.apply',changeOrderId});
  const revised = await f.read();
  expect(revised.revision).toBe(1);
  expect(revised.changedRooms).toEqual([theater.key]);
  expect(revised.rooms.find(r => r.key === theater.key)?.materials.join(' ')).toMatch(/2 accepted, 1 listed/);
  expect((await kickoffProof(db,f.jobId))?.rooms.find(r => r.key === theater.key)?.blockers.join(' ')).toMatch(/2 accepted, 1 listed/);
  const [order] = await db.insert(changeOrders).values({ jobId:f.jobId,seq:1,status:'approved' }).returning();
  await db.insert(changeOrderItems).values({ jobId:f.jobId,changeOrderId:order.id,description:'Patio volume control',quantity:1,kind:'scope',source:'field' });
  expect((await f.read()).version).toBe(revised.version);
  await db.insert(clientDocuments).values({ jobId:f.jobId,customerId:f.customerId,changeOrderId:order.id,refId:order.id,title:'Patio',kind:'change_order',signedAt:new Date(),acceptedAt:new Date() });
  const signed = await f.read();
  expect(signed.changedRooms).toHaveLength(2);
  expect(signed.rooms.find(r => r.room === 'Patio')?.changes.join(' ')).toContain('Patio volume control');
  await db.execute(sql`update projects.projects set core_project_id=null where id=${f.list}`);
  const broken = await f.read();
  expect(broken.blockers).toContain('Relink the accepted materials list to this job.');
  await f.submit(broken, review(broken),409);
  await db.execute(sql`update proposals.projects set core_project_id=null where id=${f.projectId}`);
  await f.pm.get(f.path).expect(409);
  expect(await kickoffProof(db,f.jobId)).toMatchObject({accepted:false,rooms:[]});
});

it('requires each current rack version, including locks made after a prior review', async () => {
  const f = await fixture();
  const id = randomUUID();
  await db.execute(sql`insert into rackbuilder.projects(id,name,client_name,job_address,core_project_id) values(${id},'Equipment','Example','Site',${f.jobId})`);
  for (const [name,locked] of [['Front',true],['Rear',false]] as const) {
    const rack = randomUUID();
    await db.execute(sql`insert into rackbuilder.project_racks(id,project_id,current_version,approved_version) values(${rack},${id},1,${locked ? 1 : null})`);
    const doc = {version:1,rack:{id:rack,name,heightU:20,location:'Theater'},devices:[]};
    await db.execute(sql`insert into rackbuilder.rack_versions(rack_id,version,doc,device_snapshots,totals,findings,unverified_draft,source,actor_id,actor_email,approved_at,approved_by_id)
      values (${rack},1,${JSON.stringify(doc)}::jsonb,'[]','{}','[]',false,'person',${f.manager.id},'staff@example.test',now(),${f.manager.id})`);
  }
  const v = await f.assign();
  expect(v.racks.filter(r => r.locked)).toHaveLength(1);
  const life = (await f.pm.get(f.job).expect(200)).body;
  expect(life.kickoff.find((k:{key:string})=>k.key==='rack_design').done).toBe(false);
  await f.submit(v,review(v),409);
  await db.execute(sql`update rackbuilder.project_racks set approved_version=1 where project_id=${id}`);
  const ready = await f.read();
  const checked = await f.submit(ready,review(ready));
  await db.execute(sql`update rackbuilder.project_racks set current_version=2 where project_id=${id}`);
  await f.submit(checked,f.meet,409);
  expect((await f.read()).review).toBeNull();
});

it('restricts discovery, returns a dated room issue once and reserves acceptance and closure for people', async () => {
  const f = await fixture();
  const v = await f.take();
  const token = async (scopes:string[], userId=f.manager.id) =>
    (await f.admin.post('/api/admin/tokens').send({name:'Planner',userId,scopes}).expect(201)).body.token as string;
  const readOnly = await token(['crm:read','projects:read']);
  const write = await token(['crm:write','projects:write']);
  const narrow = await token(['crm:read']);
  const field = await token(['crm:read','projects:read'],f.technician.id);
  const list = async (t:string) => (await request(app).get('/api/agent/tools').set('Authorization','Bearer '+t).expect(200))
    .body.map((tool:{name:string})=>tool.name).filter((name:string)=>name.startsWith('job_kickoff_'));
  expect((await list(readOnly)).sort()).toEqual(['job_kickoff_assigned','job_kickoff_get','job_kickoff_list']);
  expect(await list(write)).toContain('job_kickoff_return');
  expect(await list(narrow)).toEqual([]);
  expect(await list(field)).toEqual(['job_kickoff_assigned']);
  const call = (t:string, tool:string, data:object) => request(app).post('/api/agent/tools/'+tool).set('Authorization','Bearer '+t).send(data);
  const area = v.rooms[0];
  const payload = { jobId:f.jobId, version:v.version, operationId:randomUUID(), issue:'Confirm the outside mounting height.',
    roomKey:area.key, ownerId:f.owner.id,dueDate:localDate() };
  await call(readOnly,'job_kickoff_return',payload).expect(403);
  await call(write,'job_kickoff_return',{...payload,accepted:true}).expect(400);
  await call(write,'job_kickoff_return',{...payload,dueDate:'2026-02-31'}).expect(400);
  await call(write,'job_kickoff_return',payload).expect(200);
  await call(write,'job_kickoff_return',payload).expect(200);
  const returned:KickoffView = (await call(readOnly,'job_kickoff_get',{jobId:f.jobId}).expect(200)).body.result;
  expect(returned.decisions).toHaveLength(1);
  expect(returned.rooms.every(r => !r.drawings.length && !r.tests.length && !r.instructions.length)).toBe(true);
  expect(returned.quoteId).toBe('');
  expect(returned.approver).toBe('');
  expect(returned.checks).toHaveLength(0);
  expect((await call(field,'job_kickoff_assigned',{jobId:f.jobId}).expect(200)).body.result.questions).toEqual([]);
  expect((await call(field,'job_kickoff_assigned',{}).expect(200)).body.result).toEqual([]);
  const assignedOwner = await token(['crm:read','projects:read'], f.owner.id);
  expect((await call(assignedOwner,'job_kickoff_assigned',{}).expect(200)).body.result)
    .toMatchObject([{jobId:f.jobId,action:payload.issue}]);
  expect(returned.accepted).toBe(false);
  expect(returned.changedRooms).toEqual([area.key]);
  expect((await kickoffQueue(db,f.owner.id,true))[0]).toMatchObject({owner:f.owner.name,dueDate:payload.dueDate});
  await f.submit(returned,review(returned),409);
  const resolution = { operationId:randomUUID(), version:returned.version, change:{action:'resolve',issueId:returned.decisions[0].id,evidence:'Measured the bracket at 36 inches.'} };
  await request(app).post(f.path).set('Authorization','Bearer '+write).send(resolution).expect(403);
  await f.admin.post(f.path).send(resolution).expect(200);
  expect((await f.read()).decisions[0].answer?.by).toBe(f.owner.name);
  expect((await db.execute(sql`select 1 from core.audit_log where action='job.kickoff_return'`)).rows).toHaveLength(1);
});

it('keeps one assigned question quiet until its due date or an exact reply, with the hold open until a decision', async () => {
  const f = await fixture();
  const accepted = await f.take();
  const token = async (userId:string) => (await f.admin.post('/api/admin/tokens').send({
    name:'Follow-up', userId, scopes:['crm:write','projects:write','core:read'],
  }).expect(201)).body.token;
  const pm = await token(f.manager.id);
  const tech = await token(f.technician.id);
  const call = (key:string, tool:string, data:object = {}) => request(app).post('/api/agent/tools/' + tool)
    .set('Authorization', 'Bearer ' + key).send(data);
  const today = async (key:string) => (await call(key,'core_today',{ cards:['kickoff-decisions'] }).expect(200)).body.result.cards[0];
  const issue = 'Confirm the wall closing date.';
  const dueDate = addDays(localDate(), 4);
  const appointment = addDays(dueDate, 1);
  await db.execute(sql`insert into core.job_lifecycle(job_id, install_start, install_end)
    values (${f.jobId}, ${appointment}, ${appointment})
    on conflict (job_id) do update set install_start=excluded.install_start, install_end=excluded.install_end`);
  expect((await f.read()).visit.start).toBe(appointment);
  expect(await kickoffQueue(db,f.manager.id,false)).toEqual([]);
  const area = accepted.rooms[0];
  const fields = { jobId:f.jobId, version:accepted.version, operationId:randomUUID(), issue, dueDate,
    waitingOn:'Builder', ownerId:f.technician.id, roomKey:area.key };
  await call(pm,'job_kickoff_return',{...fields,waitingOn:'builder@example.test'}).expect(400);
  await call(pm,'job_kickoff_return',fields).expect(200);
  await call(pm,'job_kickoff_return',fields).expect(200);
  const before = await f.read();
  expect(before.decisions).toHaveLength(1);
  const issueId = before.decisions[0].id;
  const expected = { issueId, action:issue, owner:f.technician.name, waitingOn:fields.waitingOn, dueDate };
  expect((await call(pm,'job_kickoff_list').expect(200)).body.result).toEqual([]);
  expect((await call(tech,'job_kickoff_assigned').expect(200)).body.result).toEqual([]);
  expect((await today(pm)).count).toBe(0);
  expect((await today(tech)).count).toBe(0);
  expect(await kickoffQueue(db,f.manager.id,false,dueDate)).toMatchObject([{...expected,reviewReply:false}]);
  expect(await kickoffOwnedQueue(db,f.technician.id,undefined,addDays(dueDate,1))).toMatchObject([{...expected,reviewReply:false}]);
  const summary = 'The builder suggested Friday but still needs a measurement.';
  const requestBody = { operationId:randomUUID(), version:before.version, change:{action:'reply',issueId,summary} };
  await request(app).post(f.path).set('Authorization','Bearer ' + pm).send(requestBody).expect(403);
  await f.tech.post(f.path).send(requestBody).expect(403);
  await f.submit(before,{action:'reply',issueId:randomUUID(),summary},409);
  await f.submit(before,{action:'reply',issueId,summary:'Gate code 1234'},400);
  await f.pm.post(f.path).send(requestBody).expect(200);
  await f.pm.post(f.path).send(requestBody).expect(200);
  await f.pm.post(f.path).send({...requestBody, change:{...requestBody.change, summary:'Another reply.'}}).expect(409);
  const after: KickoffView = (await call(pm,'job_kickoff_get',{jobId:f.jobId}).expect(200)).body.result;
  expect(after).toMatchObject({ accepted:false, canRecordReply:false, decisions:[{
    id:issueId, ownerId:f.technician.id, dueDate, answer:null, replies:[{summary, by:f.manager.name}],
  }] });
  expect(after.version).not.toBe(before.version);
  expect((await call(pm,'job_kickoff_list').expect(200)).body.result).toMatchObject([{...expected,reviewReply:true}]);
  expect((await call(tech,'job_kickoff_assigned').expect(200)).body.result).toMatchObject([{...expected,reviewReply:true}]);
  expect((await call(tech,'job_kickoff_assigned',{jobId:f.jobId}).expect(200)).body.result.questions)
    .toMatchObject([{issueId,waitingOn:'Builder',replies:[{summary}]}]);
  for (const key of [pm,tech]) {
    const card = await today(key);
    expect(card).toMatchObject({count:1,items:[{id:issueId,badge:'Reply',subtitle:'Review reply · ' + issue + ' · ' + f.technician.name}]});
    expect(JSON.stringify(card)).not.toContain(summary);
  }
  expect((await kickoffProof(db,f.jobId))?.rooms.find(r => r.key === area.key)?.blockers.join(' ')).toContain(issue);
  await f.submit(after,review(after),409);
  const resolution = { action:'resolve' as const, issueId, evidence:'Confirmed Friday after measuring the cable.' };
  await f.submit(before,resolution,409);
  const closed = await f.submit(after,resolution);
  expect(closed.accepted).toBe(false);
  expect(closed.visit).toEqual(before.visit);
  expect(closed.decisions[0].replies).toHaveLength(1);
  await f.submit(closed,{action:'reply',issueId,summary},409);
  expect((await today(tech)).count).toBe(0);
  expect((await today(pm)).items[0].subtitle).toContain('Review the changed package');
  expect((await db.execute(sql`select 1 from core.audit_log where action='job.kickoff_reply' and "after"->>'issueId'=${issueId}`)).rows).toHaveLength(1);
});

it('allows the company owner to record a reply on an open question without matching another one by name', async () => {
  const f = await fixture();
  const other = await createUser({ role:'admin', email:'another@example.test', name:f.owner.name });
  const session = await loggedIn(other.email);
  vi.stubEnv('PROTECH_OWNER_USER_ID',f.owner.id);
  const fields = {action:'return' as const, ownerId:f.manager.id, roomKey:null, waitingOn:'Builder', dueDate:addDays(localDate(), 4)};
  const first = await f.submit(await f.assign(),{...fields,issue:'Check the door.'});
  const second = await f.submit(first,{...fields,issue:'Verify the ceiling height.'});
  const issueId = second.decisions[1].id;
  const record = { version:second.version, operationId:randomUUID(), change:{ action:'reply',issueId,summary:'Builder proposed nine feet.' } };
  expect((await session.get(f.path).expect(200)).body.canRecordReply).toBe(false);
  await session.post(f.path).send(record).expect(403);
  await f.admin.post(f.path).send(record).expect(200);
  const pending = await f.read();
  expect(pending.decisions[0].replies).toBeUndefined();
  expect(pending.decisions[1].replies?.[0].by).toBe(f.owner.name);
  expect(await kickoffQueue(db,f.manager.id,false)).toMatchObject([{issueId,reviewReply:true}]);
});

it('keeps a second property separate and records a human site match against the unchanged proposal', async () => {
  const f = await fixture();
  const [other] = await db.insert(properties).values({customerId:f.customerId,label:'Second home',address1:'14 Lake Road',city:'Media'}).returning();
  await db.insert(intakes).values({ name:'Pine Road',customerId:f.customerId });
  let v = await f.assign();
  expect(v.needsSite).toBe(true);
  expect(v.sites).toHaveLength(2);
  expect(v.site).toBe('');
  expect(v.signedSite).toContain('Pine');
  await f.pm.put(f.job + '/schedule').send({ installStart: localDate(), crewUserIds: [f.technician.id] }).expect(200);
  const directions = async () => {
    const mine = (await f.tech.get('/api/lifecycle/my-day').expect(200)).body.jobs[0];
    expect((await f.tech.get(f.job + '/visits').expect(200)).body.address).toBe(mine.address);
    const tasks = (await f.pm.get('/api/today').expect(200)).body.cards.find((c: {id: string}) => c.id === 'jobs-today');
    return { mine, site: tasks.items.find((i: {id:string}) => i.id === 'site-' + f.jobId),
      map: tasks.items.find((i: {id:string}) => i.id === 'map-' + f.jobId) };
  };
  const awaitingSite = async () => {
    const { mine, site, map } = await directions();
    expect(site.href).toBe('/projects/' + f.jobId + '?tab=kickoff');
    expect(map).toBeUndefined();
    expect(mine).toMatchObject({ address:null, mapsUrl:null, siteReview:{ href:'/projects/' + f.jobId + '?tab=readiness' } });
  };
  await awaitingSite();
  await f.submit(v,review(v),409);
  await f.submit(v,{action:'site',propertyId:randomUUID(),evidence:'Called owner to confirm.'},400);
  expect((await kickoffQueue(db,f.manager.id,false))[0]).toMatchObject({action:'Match the installation property'});
  v = await f.submit(v,{action:'site',propertyId:other.id,evidence:'Owner confirmed the second home for installation.'});
  expect(v.site).toContain('Lake');
  expect(v.signedSite).toContain('Pine');
  expect(v.siteDecision?.by).toBe(f.manager.name);
  expect(v.needsSite).toBe(false);
  const [job] = await db.select().from(projects).where(eq(projects.id,f.jobId));
  expect(job.propertyId).toBe(other.id);
  const chosen = await directions();
  expect(chosen.site).toBeUndefined();
  expect(chosen.mine.address).toBe('14 Lake Road, Media');
  expect(new URL(chosen.map.href).searchParams.get('query')).toBe(chosen.mine.address);
  expect(chosen.mine.mapsUrl).toBe(chosen.map.href);
  const life = (await f.pm.get(f.job).expect(200)).body;
  expect(life.stages.find((s:{key:string})=>s.key==='intake').done).toBe(false);
  await f.submit(v,{action:'site',propertyId:other.id,evidence:'Repeat choice.'},409);
  const reviewed = await f.submit(v,review(v));
  await db.update(properties).set({ address1:'26 Lake Road' }).where(eq(properties.id,other.id));
  await f.submit(reviewed,f.meet,409);
  expect((await f.read()).needsSite).toBe(true);
  await awaitingSite();
  await db.execute(sql`update proposals.job_handoffs set core_project_id=null where project_id=${f.projectId}`);
  expect(await kickoffProof(db,f.jobId)).toMatchObject({accepted:false,rooms:[]});
});

it('brings forward crew work and decisions on a return while preserving independent approvals and blocking a transfer', async () => {
  const f = await fixture();
  const v = await f.take();
  await db.insert(dailyReports).values({
    jobId:f.jobId, reportDate:localDate(),authorId:f.technician.id,authorName:f.technician.name,
    sections:{done:'Mounted the display.',left:'Test the outdoor controls.',changeOrders:'Check patio height.',notes:'Password: secret',wentWell:'',didntGoWell:''},
  });
  const next = await f.read();
  expect(next.version).toBe(v.version);
  expect(next.visit.previous).toMatchObject({done:'Mounted the display.',changes:'Check patio height.',left:'Test the outdoor controls.'});
  expect(JSON.stringify(next)).not.toMatch(/secret|password/i);
  const room = next.rooms[0];
  await f.submit(next,{action:'instruction',roomKey:room.key,instruction:'Password: secret',test:'Check all speakers.'},400);
  const edited = await f.submit(next,{action:'instruction',roomKey:room.key,instruction:'Place the volume control by the door.',test:'Adjust only the outdoor volume.'});
  expect(edited.changedRooms).toEqual([room.key]);
  const proof = await kickoffProof(db,f.jobId);
  expect(proof?.rooms[0]).toMatchObject({accepted:false});
  expect(proof?.rooms[0].tests).toContain('Adjust only the outdoor volume.');
  expect(proof?.rooms[1]).toMatchObject({accepted:true});
  const assigned = await f.submit(edited,{action:'assign',pmUserId:f.owner.id});
  expect(assigned.meeting).toBeNull();
  expect(assigned.lastAccepted).toBeNull();
  expect(assigned.history.some(h => h.action === 'accept')).toBe(true);
  await f.submit(assigned,review(assigned),403);
  expect(await kickoffQueue(db,f.manager.id,false)).toHaveLength(0);
});

it('uses the current calculator inputs and carries assigned physical checks into the correct room only', async () => {
  const f = await fixture(true);
  const equipment = JSON.stringify([{id:'cam',location:'Patio',model:'UVC-G6-BULLET',quantity:4}]);
  const steps = JSON.stringify([{action:'Inspect the live view',expected:'Each camera produces a clear image'}]);
  await db.execute(sql`insert into core.engineering_tests(quote_id,quote_rev,test_key,basis,critical,title,steps,equipment,assignee)
    values (${f.quoteId},1,'check-camera',core.bench_basis(${f.quoteId},${equipment}::jsonb),false,'Verify all four cameras',
      ${steps}::jsonb,${equipment}::jsonb,${f.technician.id})`);
  const v = await f.read();
  const network = v.checks.find(c => c.label === 'Network and power');
  expect(network?.details.join(' ')).toMatch(/devices/);
  expect(network?.issues.join(' ')).toMatch(/map|port|power/i);
  expect(v.checks.find(c => c.label === 'Recording capacity')?.details.join(' ')).toMatch(/4 × 4K.*TB/i);
  expect(v.checks.find(c => c.label === 'Speaker and amplifier loads')?.details.join(' ')).toMatch(/KGEAR.*GA41.*GH8/i);
  expect(v.engineering.bench).toHaveLength(1);
  expect(v.engineering.bench[0]).toMatchObject({owner:f.technician.name,pending:true,rooms:['Patio']});
  const proof = await kickoffProof(db,f.jobId);
  expect(proof?.blockers.join(' ')).toContain('Verify all four cameras');
  expect(proof?.rooms.find(r => r.room === 'Patio')?.tests.join(' ')).toContain('Each camera produces a clear image');
  expect(proof?.rooms.find(r => r.room === 'Theater')?.tests.join(' ')).not.toContain('camera');
  const map = () => networkView(db,undefined,f.jobId);
  expect((await map()).plan.nodes.filter(n => n.lineId === 'cam')).toHaveLength(4);
  const changeOrderId = await f.command({type:'changeOrder.create',projectId:f.projectId,title:'Additional camera'});
  await f.command({type:'changeOrder.save',changeOrderId,patch:{ lines:f.lines.map(l => l.id === 'cam' ? {...l,quantity:5} : l) }});
  for (const to of ['presented','accepted']) await f.command({type:'changeOrder.transition',changeOrderId,to});
  expect((await map()).plan.nodes.filter(n => n.lineId === 'cam')).toHaveLength(4);
  await f.command({type:'changeOrder.apply',changeOrderId});
  const revised = await map();
  expect(revised.plan.nodes.filter(n => n.lineId === 'cam')).toHaveLength(5);
  expect(revised).toMatchObject({stale:true,prices:{},canApply:false});
  expect((await f.read()).checks.find(c => c.label === 'Recording capacity')?.details.join(' ')).toMatch(/5 × 4K.*TB/i);
  await db.execute(sql`update proposals.projects set core_project_id=null where id=${f.projectId}`);
  await expect(map()).rejects.toThrow(/Verify the approved/);
  await expect(networkView(db,f.quoteId)).rejects.toThrow(/Verify the approved/);
});

it('records confirmed room addresses once, rejects invalid assignments and withholds them outside technical access', async () => {
  const f = await fixture();
  const v = await f.take();
  const input = { action:'instruction', roomKey:v.rooms[0].key,
    instruction:'Program the outdoor controller.', test:'Adjust only the outdoor volume.' } as const;
  const assignment = {device:'Controller', address:'192.168.1.20'};
  await f.submit(v,{...input,ipAssignments:[{...assignment,address:'203.0.113.4'}]},400);
  await f.submit(v,{...input,ipAssignments:[{...assignment,device:'Password is secret'}]},400);
  const updated = await f.submit(v,{...input,ipAssignments:[assignment]});
  expect(updated.changedRooms).toEqual([input.roomKey]);
  expect((await kickoffProof(db,f.jobId))?.rooms[0].instructions.join(' ')).toContain(assignment.address);
  await f.submit(updated,{...input,roomKey:v.rooms[1].key,ipAssignments:[assignment]},409);
  const token = (await f.admin.post('/api/admin/tokens')
    .send({name:'Planning',userId:f.manager.id,scopes:['crm:read','projects:read']}).expect(201)).body.token;
  const response = await request(app).post('/api/agent/tools/job_kickoff_get')
    .set('Authorization','Bearer '+token).send({jobId:f.jobId}).expect(200);
  expect(response.text).not.toContain(assignment.address);
});

it('keeps receiving and passing an unchanged physical test independent of PM acceptance', async () => {
  const f = await fixture();
  const equipment = JSON.stringify([{id:'tv',location:'Theater',model:'T7',quantity:1}]);
  const steps = JSON.stringify([{action:'Check the input',expected:'The display shows a picture'}]);
  await db.execute(sql`insert into core.engineering_tests(quote_id,quote_rev,test_key,basis,critical,title,steps,equipment,assignee)
    values (${f.quoteId},1,'check-signal',core.bench_basis(${f.quoteId},${equipment}::jsonb),false,'Verify the display',
      ${steps}::jsonb,${equipment}::jsonb,${f.technician.id})`);
  const accepted = await f.take();
  expect((await kickoffProof(db,f.jobId))?.blockers).toContain('Engineering · Verify the display');
  await db.execute(sql`update core.engineering_tests set active_at=now(), revision=gen_random_uuid() where quote_id=${f.quoteId}`);
  expect((await f.read()).version).toBe(accepted.version);
  await db.execute(sql`update core.engineering_tests set outcome='passed',resolution_basis=basis,revision=gen_random_uuid() where quote_id=${f.quoteId}`);
  const passed = await f.read();
  expect(passed.engineering.bench[0].pending).toBe(false);
  expect(passed.version).toBe(accepted.version);
  expect(passed.accepted).toBe(true);
  expect((await kickoffProof(db,f.jobId))?.blockers).not.toContain('Engineering · Verify the display');
});

it('shows a technician only their assigned questions and never lets their answer accept the job', async () => {
  const f = await fixture();
  const assigned = await f.assign();
  const issue = { action:'return', roomKey:assigned.rooms[0].key, ownerId:f.technician.id, issue:'Measure the speaker cable route.', dueDate:localDate() } as const;
  const first = await f.submit(assigned,issue);
  const next = await f.submit(first,{...issue,ownerId:f.owner.id,issue:'Check the mount clearance.'});
  const url = f.job + '/pm-decisions';
  const view = (await f.tech.get(url).expect(200)).body;
  expect(view.questions).toHaveLength(1);
  expect(view.questions[0]).toMatchObject({room:'Patio',issue:issue.issue,by:f.manager.name});
  expect(JSON.stringify(view)).not.toMatch(/clearance|approved|painting|contract|review|Theater/i);
  expect((await f.tech.get(f.job).expect(200)).body.permissions.assignedKickoff).toBe(true);
  expect((await kickoffOwnedQueue(db,f.technician.id))[0]).toMatchObject({action:issue.issue,jobId:f.jobId,dueDate:issue.dueDate});
  const answer = {issueId:view.questions[0].issueId, evidence:'Measured a 60 foot path including the service loop.', version:view.version,operationId:randomUUID()};
  await f.tech.post(url).send({...answer,issueId:next.decisions[1].id}).expect(403);
  await f.tech.post(url).send({...answer,accepted:true}).expect(400);
  await f.tech.post(url).send({...answer,version:first.version}).expect(409);
  await f.tech.post(url).send(answer).expect(200);
  await f.tech.post(url).send(answer).expect(200);
  expect((await f.tech.get(url).expect(200)).body.questions).toHaveLength(0);
  expect(await kickoffOwnedQueue(db,f.technician.id)).toHaveLength(0);
  const current = await f.read();
  expect(current.decisions[0].answer?.by).toBe(f.technician.name);
  expect(current.decisions[1].answer).toBeNull();
  expect(current.accepted).toBe(false);
});

it('rechecks the approved design and bench basis by affected room without reusing stale evidence', async () => {
  const f = await fixture();
  const path = '/api/proposals/os/engineering/quotes/' + f.quoteId;
  const check = async () => {
    const {revision} = (await f.admin.get(path).expect(200)).body;
    return (await f.admin.post(path).send({revision,notes:'Check the bracket location.',answers:{},research:false}).expect(200)).body;
  };
  const basis = async () => (await db.execute(sql`select core.bench_basis(${f.quoteId},'[{"id":"tv"}]'::jsonb) display,
    core.bench_basis(${f.quoteId},'[{"id":"sp"}]'::jsonb) speakers`)).rows[0];
  await check();
  const prior = await f.take();
  expect(prior.engineering.status).toBe('local');
  const initial = await basis();
  const changeOrderId = await f.command({type:'changeOrder.create',projectId:f.projectId,title:'Add a display'});
  await f.command({type:'changeOrder.save',changeOrderId,patch:{ lines:f.lines.map(l => l.id === 'tv' ? {...l,quantity:2} : l) }});
  for (const to of ['presented','accepted']) await f.command({type:'changeOrder.transition',changeOrderId,to});
  expect((await f.read()).accepted).toBe(true);
  expect(await basis()).toEqual(initial);
  await f.command({type:'changeOrder.apply',changeOrderId});
  const current = await f.read();
  expect(current.engineering).toMatchObject({status:'stale',staleRooms:['Theater']});
  expect((await basis()).display).not.toEqual(initial.display);
  expect((await basis()).speakers).toEqual(initial.speakers);
  const proof = await kickoffProof(db,f.jobId);
  expect(proof?.rooms.find(r => r.room === 'Patio')).toMatchObject({accepted:true,blockers:[]});
  expect(proof?.rooms.find(r => r.room === 'Theater')?.blockers).toContain('Engineering review · stale');
  const updated = await check();
  expect(updated.context.lines.find((r:{id:string})=>r.id==='tv').quantity).toBe(2);
  expect(updated.automatic).toBe(false);
  const changed = await f.read();
  expect(changed.engineering.status).toBe('local');
  expect(changed.accepted).toBe(false);
  expect(changed.changedRooms).toEqual([prior.rooms.find(r=>r.room==='Theater')?.key]);
  expect((await kickoffProof(db,f.jobId))?.rooms.find(r => r.room === 'Theater')?.blockers.join(' ')).toMatch(/2 accepted, 1 listed/);
});

it('does not let an intake collected before a property match travel to a different installation site', async () => {
  const f = await fixture();
  const [other] = await db.insert(properties).values({ customerId: f.customerId, address1: '14 Lake Road', city: 'Media' }).returning();
  const pending = await f.assign();
  expect(pending.needsSite).toBe(true);
  const intake = (await f.pm.post(f.job + '/intake').send({}).expect(201)).body.id;
  const path = '/api/intake/intakes/' + intake;
  await f.pm.patch(path).send({ answers: { site_address: { value: '5 Pine Road, Media, PA 19063' } } }).expect(200);
  const stage = async () => (await f.pm.get(f.job).expect(200)).body.stages.find((s: { key: string }) => s.key === 'intake');
  const before = await stage();
  const site = (await f.pm.get(path).expect(200)).body.site;
  expect(site).toMatchObject({ state: 'unresolved', canConfirm: false, hasContract: true });
  expect(site.choices).toBeUndefined();
  await f.pm.post(path + '/link').expect(409);
  await f.submit(pending, { action: 'site', propertyId: other.id, evidence: 'Owner confirmed the other property.' });
  const after = await stage();
  expect([before.done, after.done]).toEqual([false, false]);
  const previous = (await f.pm.get(path).expect(200)).body;
  expect(previous.answers.site_address.value).toContain('5 Pine Road');
  expect(previous.site).toMatchObject({ state: 'previous', canConfirm: false, currentId: other.id });
  await f.pm.post(path + '/link').expect(409);
  await f.pm.post(f.job + '/intake').send({}).expect(201);
  expect((await stage()).done).toBe(true);
});
