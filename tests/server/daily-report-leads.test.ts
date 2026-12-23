import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  apiTokens, auditLog, changeOrderItems, changeOrders, clientDocuments, customers, dailyReports, fieldEvidence, fieldVisits, files, photos, timelineEvents, jobLifecycle, lifecyclePurchaseRequests,
  projects, purchaseOrders, purchaseOrderLines, purchaseRequests, reportCrewNotes, reportDays, reportDictations, reportIssues, users,
} from '@shared/schema';
import { projects as lists } from '@shared/schema/projects';
import type { OpenReportItem, ReportSource } from '@shared/daily-reports';
import { addDays, localDate } from '../../server/lifecycle/store';
import * as kickoff from '../../server/lifecycle/kickoff';
import { visitSources } from '../../server/lifecycle/visit-sources';
import { sha256 } from '../../server/lib/crypto';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('FIELD_REPORT_OPENAI_ENABLED', '');
  vi.stubEnv('FIELD_REPORT_OPENAI_KEY', '');
  vi.stubEnv('FIELD_REPORT_MONTHLY_CENTS', '');
  vi.stubEnv('FIELD_REPORT_MONTHLY_ATTEMPTS', '');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function fixture() {
  const [manager, lead, helper] = await Promise.all([
    createUser({ email: 'manager@fixture.test', name: 'Pat Manager', role: 'project_manager' }),
    createUser({ email: 'lead@fixture.test', name: 'Alex Crew', role: 'technician' }),
    createUser({ email: 'helper@fixture.test', name: 'Kim Crew', role: 'technician' }),
  ]);
  const [a, b] = await db.insert(projects).values([{ name: 'Loft' }, { name: 'Studio' }]).returning();
  const date = localDate();
  await db.insert(jobLifecycle).values([a, b].map(j => ({ jobId: j.id, installStart: date, crewUserIds: [lead.id, helper.id] })));
  await db.insert(lists).values({ coreProjectId: a.id, name: 'Loft list' });
  const [pm, tech, second] = await Promise.all([loggedIn(manager.email), loggedIn(lead.email), loggedIn(helper.email)]);
  const url = (id: string) => '/api/lifecycle/jobs/' + id + '/daily-reports';
  const first = url(a.id);
  const other = url(b.id);
  const crew = { revision: 0, date, attendeeIds: [lead.id, helper.id], leadId: lead.id };
  const part = { item: 'TV mount', quantity: 1 };
  const scope = { description: 'Add a wall keypad' };
  const report = {
    date, revision: 1, confirmed: true, done: 'Wired the loft.',
    decisions: { toOrder: 'yes', scopeChanges: 'yes', changeOrders: 'none' }, toOrder: [part], scopeChanges: [scope],
  };
  return { pm, tech, second, manager, lead, helper, a, b, date, first, other, crew, report, part, scope };
}
async function token(userId: string, scopes: string[]) {
  const value = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({ userId, name: 'Fixture', tokenHash: sha256(value), tokenPrefix: value.slice(0, 12), scopes });
  return 'Bearer ' + value;
}
const call = (auth: string, name: string, args: object) => request(app).post('/api/agent/tools/' + name).set('Authorization', auth).send(args);
const rpc = async (auth: string, method: string, params = {}) => (await request(app).post('/mcp')
  .set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;

describe('daily report authority and evidence', () => {
  it('uses actual on-site attendance per job, keeps helper authorship and missing status, and permits only the lead to sign', async () => {
    const { pm, tech, second, manager, lead, helper, first, other, a, b, date, crew, report } = await fixture();
    await tech.put(first + '/lead').send(crew).expect(403);
    await tech.post(first).send(report).expect(403);
    await tech.post(first+'/notes').send({ date, requestId: randomUUID(), text:'Password: fixture' }).expect(400);
    await tech.post(first).send({ ...report, notes:'Supplier cost $100' }).expect(400);
    const pmPresent = { ...crew, attendeeIds: [...crew.attendeeIds, manager.id] };
    await pm.put(first + '/lead').send(pmPresent).expect(400);
    await pm.put(first + '/lead').send({ ...pmPresent, leadId: manager.id }).expect(200);
    await pm.put(other + '/lead').send(crew).expect(200);
    await tech.post(first).send(report).expect(403);
    await pm.post(other).send(report).expect(403);
    const note = { date, requestId: randomUUID(), text: 'Missing the TV mount.' };
    await tech.post(first + '/notes').send(note).expect(201);
    await tech.post(first + '/notes').send(note).expect(200);
    await tech.post(first + '/notes').send({ ...note, text: 'Something else' }).expect(409);
    await second.post(first + '/notes').send({ ...note, requestId: randomUUID() }).expect(201);
    const before = (await pm.get(first + '/day')).body;
    expect(before).toMatchObject({ lead: { id: manager.id }, noteCount: 2, filed: false, revision: 3 });
    expect(before.notes.map((n: { authorId: string }) => n.authorId)).toEqual([lead.id, helper.id]);
    expect((await pm.get('/api/lifecycle/daily-reports/missing')).body.missing).toMatchObject([
      { jobId: a.id, leadName: manager.name, noteCount: 2 }, { jobId: b.id, leadName: lead.name },
    ]);
    expect(await db.select().from(purchaseRequests)).toHaveLength(0);
    await pm.post(first).send(report).expect(409);
    const current = { ...report, revision: 3, toOrder: [...report.toOrder, ...report.toOrder] };
    await pm.post(first).send({ ...current, confirmed: false }).expect(400);
    await pm.post(first).send({ ...current, decisions: { ...current.decisions, toOrder: 'none' } }).expect(400);
    const [left, right] = await Promise.all([pm.post(first).send(current), pm.post(first).send(current)]);
    expect([left.status, right.status]).toEqual([201, 201]);
    expect([left.body.alreadyFiled, right.body.alreadyFiled].sort()).toEqual([false, true]);
    expect(await db.select().from(dailyReports)).toHaveLength(1);
    expect(await db.select().from(reportCrewNotes)).toHaveLength(2);
    expect(await db.select().from(purchaseRequests)).toMatchObject([{ itemName: 'TV mount', status: 'open' }]);
    expect(await db.select().from(changeOrderItems)).toHaveLength(1);
    expect((await second.get('/api/lifecycle/my-day')).body.jobs[0]).toMatchObject({ reportSubmitted: true });
    expect((await pm.get('/api/lifecycle/daily-reports/missing')).body.missing).toMatchObject([{ jobId: b.id }]);
    await pm.put(first + '/lead').send({ ...crew, revision: 4 }).expect(409);
    await second.post(first + '/notes').send({ ...note, requestId: randomUUID() }).expect(201);
    expect((await pm.get(first + '/day')).body).toMatchObject({ unreviewedCount: 1, noteCount: 3 });
  });

  it('uses the active room crew for an extra stop, blocks another worker and removes canceled visits', async () => {
    const { pm, tech, second, lead, date } = await fixture();
    const [stop] = await db.insert(projects).values({ name: 'Extra stop' }).returning();
    const [visit] = await db.insert(fieldVisits).values({
      jobId: stop.id, room: 'Loft', roomKey: 'Loft', phase: 'initial', visitDate: date, crewUserIds: [lead.id],
      fingerprint: 'walkthrough', plan: {
        goal: 'Review the room', leaveWhen: 'Confirm speaker locations', materials: [], noMaterialsReason: 'Walkthrough',
        skills: '', trade: '', contact: '', points: [], extraTests: [], network: false, openWalls: false, commission: false,
      },
    }).returning();
    const stopUrl = '/api/lifecycle/jobs/' + stop.id + '/daily-reports';
    const day = '/api/lifecycle/my-day';
    const missing = '/api/lifecycle/daily-reports/missing';
    expect((await tech.get(day).expect(200)).body.jobs).toContainEqual(expect.objectContaining({ id: stop.id, assignedToMe: true }));
    expect((await second.get(day).expect(200)).body.jobs).not.toContainEqual(expect.objectContaining({ id: stop.id }));
    expect((await pm.get(missing).expect(200)).body.missing).toContainEqual(expect.objectContaining({ jobId: stop.id, leadName: null }));
    await second.get(stopUrl + '/day').expect(403);
    await second.post(stopUrl + '/notes').send({ requestId: randomUUID(), date, text: 'Unrelated note' }).expect(403);
    await db.update(fieldVisits).set({ cancelledAt: new Date() }).where(eq(fieldVisits.id, visit.id));
    expect((await tech.get(day).expect(200)).body.jobs).not.toContainEqual(expect.objectContaining({ id: stop.id }));
    expect((await pm.get(missing).expect(200)).body.missing).not.toContainEqual(expect.objectContaining({ jobId: stop.id }));
  });

  it('updates one stable request and unpriced change, leaves separate identical purchases possible and rejects stale edits', async () => {
    const { pm, tech, first, crew, report, a } = await fixture();
    await pm.put(first + '/lead').send(crew).expect(200);
    const filed = (await tech.post(first).send(report).expect(201)).body;
    const saved = (await tech.get(first + '/day')).body.report;
    const [partId, scopeId] = filed.issueIds;
    expect(saved.toOrder[0].issueId).toBe(partId);
    expect(saved.scopeChanges[0].issueId).toBe(scopeId);
    const corrected = {
      ...report, revision: filed.revision, toOrder: [{ issueId: partId, item: 'Tilt mount', quantity: 2 }],
      scopeChanges: [{ issueId: scopeId, description: 'Add left wall keypad' }],
    };
    await tech.post(first).send({ ...corrected, toOrder: [] }).expect(400);
    await tech.post(first).send({ ...corrected, toOrder: [{ item: 'New text', quantity: 1 }] }).expect(409);
    const edit = (await tech.post(first).send(corrected).expect(201)).body;
    await tech.post(first).send({ ...corrected, done: 'Stale' }).expect(409);
    expect(edit.issueIds).toEqual(filed.issueIds);
    expect(await db.select().from(purchaseRequests)).toMatchObject([{ status: 'flagged', itemName: 'Tilt mount', quantity: 2 }]);
    expect(await db.select().from(lifecyclePurchaseRequests)).toMatchObject([{ sourceRef: partId, description: 'Tilt mount' }]);
    expect(await db.select().from(changeOrderItems)).toMatchObject([{ sourceRef: scopeId, description: 'Add left wall keypad' }]);
    const secondPart = { ...corrected, revision: edit.revision, toOrder: [...corrected.toOrder, { item: 'Tilt mount', quantity: 2, separate: true, reviewReason:'Also needed in the den.' }] };
    const again = (await tech.post(first).send(secondPart).expect(201)).body;
    expect(again.issueIds).toHaveLength(3);
    expect(await db.select().from(purchaseRequests)).toHaveLength(2);
    await db.update(changeOrders).set({ status: 'approved' }).where(eq(changeOrders.jobId, a.id));
    const hold = { ...corrected, revision: again.revision, withdrawIssueIds: [again.issueIds[1]],
      scopeChanges: [{ issueId: scopeId, description: 'Move keypad' }] };
    await tech.post(first).send(hold).expect(409);
    expect((await db.select().from(purchaseRequests)).every(r => r.status === 'flagged')).toBe(true);
    await tech.post(first).send({ ...hold, scopeChanges: corrected.scopeChanges }).expect(201);
    expect((await db.select().from(purchaseRequests)).map(r => r.status).sort()).toEqual(['cancelled','flagged']);
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  });

  it.each(['manual','technician'] as const)('keeps one already-open %s request and office draft when the lead confirms the match', async source => {
    const { pm, tech, second, manager, a, helper, date, first, crew, report, part, scope } = await fixture();
    const [list] = await db.select().from(lists).where(eq(lists.coreProjectId,a.id));
    const status = source === 'manual' ? 'open' : 'flagged';
    const [existing] = await db.insert(purchaseRequests).values({
      projectId:list.id, coreProjectId:a.id, itemName:'TV mount', quantity:1, source, status,
      requestedById:source === 'manual' ? manager.id : helper.id, requestedByName:'Original author',
      note:'Private office note', vendor:'Private vendor',
    }).returning();
    const [co] = await db.insert(changeOrders).values({ jobId:a.id, seq:1 }).returning();
    const [line] = await db.insert(changeOrderItems).values({
      changeOrderId:co.id, jobId:a.id, source:'office', kind:'scope', description:scope.description, note:'Private office note',
    }).returning();
    await pm.put(first+'/lead').send(crew).expect(200);
    for (const person of [tech,second])
      await person.post(first+'/notes').send({ date,requestId:randomUUID(),text:'Need the TV mount.' }).expect(201);
    const before = (await tech.get(first+'/day')).body;
    expect(before.notes).toHaveLength(2);
    expect(before.openItems).toHaveLength(2);
    expect(JSON.stringify(before)).not.toMatch(/Private office|Private vendor|Original author|unitCost|unitPrice/);
    expect((await second.get(first+'/day')).body.openItems).toEqual([]);
    const match = (id:string) => ({ id,version:before.openItems.find((m:OpenReportItem) => m.id === id).version });
    const common = { ...report, revision:before.revision };
    await tech.post(first).send(common).expect(409);
    const linked = {
      ...common, toOrder:[{ ...part,match:match(existing.id),note:'Loft',reviewReason:'Same loft screen.' }],
      scopeChanges:[{ ...scope,match:match(line.id),reviewReason:'Same wall keypad.' }],
    };
    await tech.post(first).send({ ...linked,toOrder:[{ ...part, match:match(existing.id) }] }).expect(400);
    await tech.post(first).send({ ...linked,scopeChanges:[{ ...scope, separate:true }] }).expect(400);
    await tech.post(first).send({ ...linked,toOrder:[{ ...linked.toOrder[0],reviewReason:'Password: test' }] }).expect(400);
    await tech.post(first).send({ ...linked,toOrder:[{ ...linked.toOrder[0],quantity:2 }] }).expect(409);
    expect(await db.select().from(dailyReports)).toHaveLength(0);
    const filed = (await tech.post(first).send(linked).expect(201)).body;
    expect((await tech.post(first).send(linked).expect(201)).body.alreadyFiled).toBe(true);
    const [partId,scopeId] = filed.issueIds;
    expect(filed.purchaseRequests).toMatchObject([{ id:existing.id,deduped:true }]);
    expect(filed.changeOrderLines).toMatchObject([{ id:line.id,deduped:true }]);
    expect(await db.select().from(purchaseRequests)).toMatchObject([{
      id:existing.id,source,status,quantity:1,issueRef:partId,requestedById:existing.requestedById,note:existing.note,vendor:existing.vendor,
    }]);
    expect(await db.select().from(lifecyclePurchaseRequests)).toMatchObject([{ sourceRef:partId,externalRef:existing.id }]);
    expect(await db.select().from(changeOrderItems)).toMatchObject([{ id:line.id,source:'office',note:line.note }]);
    const edit = {
      ...common,revision:filed.revision,done:'Updated work.',toOrder:[{ ...part,issueId:partId,note:'Loft' }],
      scopeChanges:[{ ...scope,issueId:scopeId }],
    };
    await tech.post(first).send({ ...edit,toOrder:[{ ...edit.toOrder[0],quantity:2 }] }).expect(409);
    await tech.post(first).send({ ...edit,scopeChanges:[{ description:'Renamed',issueId:scopeId }] }).expect(409);
    await tech.post(first).send({ ...edit,toOrder:[...edit.toOrder,{ ...part,separate:true,reviewReason:'Second screen in the den.' }] }).expect(201);
    expect(await db.select().from(purchaseRequests)).toHaveLength(2);
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
    const corrected = (await tech.get(first+'/day')).body;
    expect(corrected.report.review.noteIds).toHaveLength(2);
    expect(corrected.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({id:partId, choice:{action:'match', reason:'Same loft screen.',sources:[]}}),
      expect.objectContaining({id:scopeId, choice:{action:'match',reason:'Same wall keypad.',sources:[]}}),
      expect.objectContaining({choice:{action:'separate',reason:'Second screen in the den.',sources:[]}}),
    ]));
    expect(JSON.stringify([(await second.get(first+'/day')).body, corrected.report, await db.select().from(auditLog)]))
      .not.toMatch(/Same loft screen|Same wall keypad|Second screen in the den|itemChoices/);
  });

  it('keeps private reasons and live same-day evidence bound to the original visit, caller and source permissions', async () => {
    const { pm, tech, second, manager, lead, helper, a, first, date, crew, report, part, scope } = await fixture();
    const [customer] = await db.insert(customers).values({displayName:'Fixture customer'}).returning();
    await db.update(projects).set({customerId:customer.id}).where(eq(projects.id,a.id));
    const href = '/layout/plans/'+randomUUID();
    vi.spyOn(kickoff,'kickoffProof').mockResolvedValue({
      version:'reviewed', accepted:true, blockers:[], pmUserId:manager.id,
      rooms:[{
        room:'Loft',key:'loft',pmUserId:manager.id,fingerprint:'issued',accepted:true,blockers:[],
        lineIds:[],itemIds:[],tests:[],promises:[],instructions:[],drawings:[
          {name:'Loft placement',href}, {name:'Foreign link',href:'https://example.org/other'},
        ],
      }],
    });
    const [room] = (await visitSources(db,a.id)).rooms;
    const [visit] = await db.insert(fieldVisits).values({
      jobId:a.id,room:room.room,roomKey:room.key,phase:'prewire',visitDate:date,crewUserIds:[lead.id],
      managerId:manager.id,fingerprint:room.fingerprint,plan:{
        goal:'Check cables',leaveWhen:'Record tests',materials:[],noMaterialsReason:'Walkthrough',
        skills:'',trade:'',contact:'',points:[],extraTests:[],network:false,openWalls:false,commission:false,
      },
    }).returning();
    const [file] = await db.insert(files).values({
      filename:'fixture',size:1024,storageKey:randomUUID(),contentType:'image/jpeg',sha256:'synthetic',module:'photos',
    }).returning();
    const [photo] = await db.insert(photos).values({
      takenAt:new Date(),jobId:a.id,customerId:customer.id,source:'app',originalFileId:file.id,
    }).returning();
    const [proof] = await db.insert(fieldEvidence).values({
      visitId:visit.id,revision:visit.revision,basis:'pending',checkId:'test',label:'Cable test',outcome:'pending',
      ownerId:lead.id,dueDate:date,note:'Private test text',photos:[photo.id],authorId:lead.id,author:lead.name,
      via:'session',requestId:randomUUID(),requestDigest:'synthetic',
    }).returning();
    const args = {jobId:a.id,date};
    const read = ['crm:read','projects:read'];
    const narrow = await token(lead.id,read);
    const full = await token(lead.id,[...read,'photos:read','layout:read']);
    const worker = await token(helper.id,[...read,'photos:read','layout:read']);
    await pm.put(first+'/lead').send(crew).expect(200);
    await second.get(first+'/sources').query({date}).expect(403);
    await call(worker,'daily_report_sources',args).expect(403);
    await tech.get(first+'/sources').query({date:'2026-02-31'}).expect(400);
    const sources:ReportSource[] = (await call(full,'daily_report_sources',args).expect(200)).body.result;
    expect(sources).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:'drawing',href}),
      expect.objectContaining({kind:'test',evidenceId:proof.id,visitId:visit.id}),
      expect.objectContaining({kind:'photo',href:'/api/photos/'+photo.id+'/image/original'}),
    ]));
    expect(sources).toHaveLength(3);
    expect(JSON.stringify(sources)).not.toMatch(/Private test text|Foreign link|example.org/);
    const tests = sources.filter(s => s.kind === 'test');
    expect((await call(narrow,'daily_report_sources',args).expect(200)).body.result).toEqual(tests);
    const reviewReason = 'Separate projector mount.';
    const input = { ...report,toOrder:[{...part,separate:true,reviewReason,sourceIds:sources.map(s => s.id)}] };
    const preview = await call(full,'daily_report_preview',{jobId:a.id,report:input}).expect(200);
    expect(preview.body.result.followUps[0]).toMatchObject({choice:'separate',sources:3});
    expect(JSON.stringify(preview.body.result)).not.toContain(reviewReason);
    await call(narrow,'daily_report_preview',{jobId:a.id,report:input}).expect(409);
    await tech.post(first).send({...report,toOrder:[{...part,reviewReason}]}).expect(400);
    await tech.post(first).send({...input,toOrder:[{...input.toOrder[0],sourceIds:['a'.repeat(64)]}]}).expect(409);
    expect(await db.select().from(purchaseRequests)).toHaveLength(0);
    const saved = (await tech.post(first).send(input).expect(201)).body;
    const day = async (auth:string) => (await call(auth,'daily_report_day',args).expect(200)).body.result;
    const choice = (data: {issues:{id:string;choice?:unknown}[]}) => data.issues.find(i => i.id === saved.issueIds[0])?.choice;
    expect(choice(await day(full))).toEqual({action:'separate',reason:reviewReason,sources});
    expect(choice((await pm.get(first+'/day')).body)).toEqual({action:'separate',reason:reviewReason,sources});
    expect(choice(await day(narrow))).toEqual({action:'separate',reason:reviewReason,sources:tests});
    expect(choice(await day(worker))).toBeUndefined();
    const outside = JSON.stringify([
      (await tech.get(first)).body, (await call(full,'daily_report_list',{jobId:a.id})).body,
      await db.select().from(auditLog),await db.select().from(purchaseRequests),await db.select().from(changeOrderItems),
      await db.select().from(timelineEvents),
    ]);
    for (const secret of ['itemChoices',reviewReason,...sources.map(s => s.id)]) expect(outside).not.toContain(secret);
    await db.update(photos).set({deletedAt:new Date()}).where(eq(photos.id,photo.id));
    expect(choice(await day(full))).toMatchObject({sources:sources.filter(s=>s.kind!=='photo')});
    await db.update(fieldVisits).set({visitDate:addDays(date,1)}).where(eq(fieldVisits.id,visit.id));
    expect(choice(await day(full))).toEqual({action:'separate',reason:reviewReason,sources:[]});
    expect((await tech.post(first).send(input).expect(201)).body.alreadyFiled).toBe(true);
    await tech.post(first).send({
      ...report,revision:saved.revision,done:'Revised the test note.',
      toOrder:[{...part,issueId:saved.issueIds[0]}],scopeChanges:[{...scope,issueId:saved.issueIds[1]}],
    }).expect(201);
    expect(choice(await day(full))).toEqual({action:'separate',reason:reviewReason,sources:[]});
    expect(await db.select().from(purchaseRequests)).toHaveLength(1);
  });

  it('rechecks match evidence after a price, grouping, quoted line or job identity changes', async () => {
    const { pm, tech, a, b, first, crew, report, part } = await fixture();
    const [list] = await db.select().from(lists).where(eq(lists.coreProjectId,a.id));
    const [existing] = await db.insert(purchaseRequests).values({
      projectId:list.id,coreProjectId:a.id,itemName:part.item,quantity:1,source:'manual',status:'open',
    }).returning();
    await pm.put(first+'/lead').send(crew).expect(200);
    const {id,version} = (await tech.get(first+'/day')).body.openItems[0];
    const input = { ...report,toOrder:[{ ...part,match:{id,version},reviewReason:'Same screen.' }] };
    for (const change of [{ unitCostCents:1 },{ issueRef:'other-group' },{ projectItemId:'line' },{ coreProjectId:b.id }]) {
      await db.update(purchaseRequests).set({
        unitCostCents:null,issueRef:null,projectItemId:null,coreProjectId:a.id,...change,
      }).where(eq(purchaseRequests.id,existing.id));
      await tech.post(first).send(input).expect(409);
    }
    expect(await db.select().from(dailyReports)).toHaveLength(0);
    expect(await db.select().from(lifecyclePurchaseRequests)).toHaveLength(0);
    expect(await db.select().from(changeOrderItems)).toHaveLength(0);
    expect(await db.select().from(purchaseRequests)).toHaveLength(1);
  });

  it('keeps corrections and assistant previews consistent after grouping or a purchase decision', async () => {
    const { pm, tech, lead, a, first, crew, report, part, scope } = await fixture();
    await pm.put(first+'/lead').send(crew).expect(200);
    const filed = (await tech.post(first).send(report).expect(201)).body;
    const [partId,scopeId] = filed.issueIds;
    const edit = {
      ...report,revision:filed.revision,toOrder:[{ ...part,issueId:partId,quantity:2 }],
      scopeChanges:[{ ...scope,issueId:scopeId }],
    };
    const auth = await token(lead.id,['crm:read','projects:read']);
    const preview = () => call(auth,'daily_report_preview',{ jobId:a.id,report:edit });
    await preview().expect(200);
    expect(await db.select().from(purchaseRequests)).toMatchObject([{ issueRef:partId,quantity:1 }]);
    for (const change of [{ issueRef:'different-group' }, { unitCostCents:100 }, { orderId:randomUUID() }, { status:'on_order' as const }]) {
      await db.update(purchaseRequests).set({ issueRef:partId,unitCostCents:null,orderId:null,...change });
      await preview().expect(409);
      await tech.post(first).send(edit).expect(409);
    }
    expect(await db.select().from(purchaseRequests)).toMatchObject([{ quantity:1 }]);
    expect((await tech.get(first+'/day')).body.revision).toBe(filed.revision);
    expect(await db.select().from(dailyReports)).toHaveLength(1);
  });

  it('assigns next-day work, supports review holds without purchases and protects ownership, completion and cross-day reuse', async () => {
    const { pm, tech, second, lead, helper, first, crew, report, date } = await fixture();
    await pm.put(first + '/lead').send(crew).expect(200);
    const tomorrow = addDays(date, 1);
    const body = { ...report, left: 'Clean up the finish.', didntGoWell: 'Check display sync.',
      scopeChanges: [], decisions: { ...report.decisions, changeOrders: 'unsure', scopeChanges: 'unsure' },
      followUp: { work: { ownerId: helper.id, dueDate: tomorrow } } };
    await tech.post(first).send(body).expect(201);
    const tasks = (await second.get('/api/lifecycle/my-day?date=' + tomorrow)).body;
    expect(tasks.jobs).toHaveLength(0);
    expect(tasks.issues).toMatchObject([{ kind: 'work', dueDate: tomorrow, ownerId: helper.id }]);
    const task = tasks.issues[0];
    const changed = { issueId: task.id, revision: task.revision, resolved: true };
    await second.patch('/api/lifecycle/daily-reports/issue').send({ ...changed, ownerId: lead.id }).expect(403);
    await second.patch('/api/lifecycle/daily-reports/issue').send(changed).expect(200);
    await second.patch('/api/lifecycle/daily-reports/issue').send(changed).expect(409);
    expect((await second.get('/api/lifecycle/my-day?date=' + tomorrow)).body.issues).toEqual([]);
    expect(await db.select().from(changeOrderItems)).toHaveLength(0);
    expect((await db.select().from(reportIssues)).map(i => i.kind).sort()).toEqual(['change','part','scope_review','trouble','work']);
    const yesterday = addDays(date, -1);
    await pm.put(first + '/lead').send({ ...crew, date: yesterday }).expect(200);
    await tech.post(first).send({ ...report, date: yesterday, scopeChanges: [], decisions: { ...report.decisions, scopeChanges: 'none' } }).expect(201);
    expect(await db.select().from(purchaseRequests)).toHaveLength(1);
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  });

  it('reminds assigned users in Today until filing or completion, even after the last visit', async () => {
    const { pm, tech, second, helper, lead, first, other, crew, report, date, a, b } = await fixture();
    const yesterday = addDays(date, -1);
    await pm.put(first+'/lead').send({ ...crew, date:yesterday }).expect(200);
    const cards = async (person: typeof tech) => {
      const today = await person.get('/api/today').expect(200);
      const card = today.body.cards.find((c: {id:string}) => c.id === 'report-followups');
      expect(card).not.toHaveProperty('error');
      return card.items as { id:string; title:string; subtitle:string; href:string }[];
    };
    const href = '/projects/' + a.id + '?tab=reports&reportDate=' + yesterday;
    expect(await cards(tech)).toMatchObject([{ href, badge:'Overdue' }]);
    expect(await cards(second)).toHaveLength(0);
    const result = (await tech.post(first).send({
      ...report, date:yesterday, left:'Reconnect the display', followUp:{ work:{ ownerId:helper.id, dueDate:date } },
    }).expect(201)).body;
    expect(await cards(tech)).toHaveLength(2);
    const manager = await cards(pm);
    expect(manager).toHaveLength(3);
    expect(manager.map(i => i.href)).toEqual([href,href,href]);
    const own = await cards(second);
    expect(own).toMatchObject([{ title:'Loft', href:'/my-day', badge:'Today' }]);
    expect(own[0].subtitle).toContain('Reconnect the display');
    const args = { cards:['report-followups'] };
    await call(await token(lead.id,['core:read','crm:read']),'core_today',args).expect(403);
    const auth = await token(helper.id,['core:read','crm:read','projects:read']);
    expect((await call(auth,'core_today',args).expect(200)).body.result.cards[0].items).toEqual(own);
    await second.patch('/api/lifecycle/daily-reports/issue').send({ issueId:own[0].id, revision:1, resolved:true }).expect(200);
    expect(await cards(second)).toHaveLength(0);
    expect((await cards(pm)).map(i => i.id).sort()).toEqual(result.issueIds.slice(0,2).sort());
    await second.post(other+'/notes').send({ date:yesterday, requestId:randomUUID(), text:'Stopped by after the schedule moved.' }).expect(201);
    const pending = (await cards(pm)).find(i => i.title === 'Studio');
    expect(pending?.subtitle).toContain('Lead needed');
    expect(pending?.href).toBe('/projects/'+b.id+'?tab=reports&reportDate='+yesterday);
    expect(await cards(second)).toHaveLength(0);
    expect((await pm.get('/api/lifecycle/daily-reports/missing?date='+yesterday)).body.missing).toMatchObject([
      { jobId:b.id,leadName:null,noteCount:1 },
    ]);
  });

  it('respects deactivation and protects historical multi-author days without regenerating requests', async () => {
    const { pm, tech, lead, helper, first, other, crew, report, a, date } = await fixture();
    await db.insert(dailyReports).values([lead,helper].map(author => ({
      jobId: a.id, reportDate: date, authorId: author.id, authorName: author.name,
      sections: { done: 'Legacy', left: '', notes: '', changeOrders: '', wentWell: '', didntGoWell: '' },
    })));
    await pm.put(first + '/lead').send(crew).expect(409);
    await tech.post(first).send(report).expect(403);
    expect((await tech.get(first)).body.reports).toHaveLength(2);
    await db.update(users).set({ isActive: false }).where(eq(users.id, helper.id));
    await pm.put(other + '/lead').send(crew).expect(400);
    expect(await db.select().from(purchaseRequests)).toHaveLength(0);
  });

  it('enforces the same constraints through discovery, MCP and REST and keeps personal confirmation out of bots', async () => {
    const { manager, lead, helper, a, crew, date, first, report } = await fixture();
    const write = ['core:read','crm:read','projects:write'];
    const admin = await token(manager.id, write);
    const tech = await token(lead.id, write);
    const narrow = await token(helper.id, ['core:read','crm:read']);
    const names = (await rpc(tech, 'tools/list')).tools.map((t: {name:string}) => t.name);
    expect(names).toEqual(expect.arrayContaining(['daily_report_day','daily_report_sources','daily_report_note','daily_report_issue','daily_report_preview']));
    expect(names).not.toContain('daily_report_assign');
    expect(names).not.toContain('daily_report_submit');
    await call(admin,'daily_report_usage',{}).expect(403);
    const jobId = a.id;
    await call(tech,'daily_report_assign',{ jobId, ...crew }).expect(403);
    await call(admin,'daily_report_assign',{ jobId, ...crew }).expect(200);
    await call(tech,'core_today',{ cards: ['daily-reports'] }).expect(403);
    await call(await token(manager.id,['core:read','crm:read']),'core_today',{ cards: ['daily-reports'] }).expect(403);
    const data = { jobId, date, requestId: randomUUID(), text: 'This private note must stay out of audit details.' };
    await call(narrow,'daily_report_note',data).expect(403);
    await call(tech,'daily_report_note',{ ...data, userId: helper.id }).expect(400);
    const result = await rpc(tech, 'tools/call',{ name: 'daily_report_note', arguments: data });
    expect(JSON.parse(result.content[0].text)).toMatchObject({ alreadySaved: false });
    expect((await call(admin,'daily_report_day',{ jobId, date })).body.result).toMatchObject({ revision: 2, noteCount: 1 });
    const cards = (await call(admin,'core_today',{ cards: ['daily-reports'] }).expect(200)).body.result.cards;
    expect(cards[0].items[0]).toMatchObject({ id: jobId, href: '/projects/' + jobId + '?tab=reports', badge: 'Report due' });
    expect(cards[0].items[0].subtitle).toContain(lead.name);
    const agentDay = (await call(tech,'daily_report_day',{ jobId, date }).expect(200)).body.result;
    expect(agentDay).not.toHaveProperty('pendingKey');
    expect(agentDay).not.toHaveProperty('draft');
    const preview = await call(tech,'daily_report_preview',{ jobId, report: { ...report, revision: 2 } }).expect(200);
    expect(preview.body.result.followUps).toHaveLength(2);
    await request(app).post(first).set('Authorization', tech).send(report).expect(403);
    expect(await db.select().from(purchaseRequests)).toHaveLength(0);
    const logs = await db.select().from(auditLog).where(eq(auditLog.action, 'tool.daily_report_note'));
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain(data.text);
  });
});

describe('one paid formatting attempt, tested with a fake provider only', () => {
  function allowTest() {
    vi.stubEnv('FIELD_REPORT_OPENAI_ENABLED', '1');
    vi.stubEnv('FIELD_REPORT_OPENAI_KEY', 'sk-fixture-only');
    vi.stubEnv('FIELD_REPORT_MONTHLY_CENTS', '100');
    vi.stubEnv('FIELD_REPORT_MONTHLY_ATTEMPTS', '1');
  }
  it('checks consent and limits, reuses one metered result and requires a separate lead confirmation for each job', async () => {
    const { pm, tech, second, a, b, first, other, date, report, crew } = await fixture();
    const url = '/api/lifecycle/daily-reports/organize';
    const input = { date, jobIds: [a.id,b.id], transcript: 'Job one. Wall mount needed. Job two. Finish cable run.', consent: true };
    const model = vi.fn(async (_url: string, _options: RequestInit) => Response.json({
      status:'completed', usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 10 } },
      output:[{ type:'message', content:[{ type:'output_text', text:JSON.stringify({ items:[{id:0, section:'toOrder'}, {id:1,section:'left'}] }) }] }],
    }));
    vi.stubGlobal('fetch', model);
    await pm.put(first + '/lead').send(crew).expect(200);
    await pm.put(other + '/lead').send(crew).expect(200);
    await tech.post(url).send(input).expect(409);
    allowTest();
    await second.post(url).send(input).expect(403);
    await tech.post(url).send({ ...input, consent:false }).expect(400);
    await tech.post(url).send({ ...input, transcript:'Password is abc.' }).expect(400);
    await tech.post(url).send({ ...input, transcript:'Job one. Missing the second site.' }).expect(400);
    vi.stubEnv('FIELD_REPORT_MONTHLY_CENTS', '1');
    await tech.post(url).send(input).expect(409);
    expect(model).not.toHaveBeenCalled();
    allowTest();
    const saved = (await tech.post(url).send(input).expect(200)).body;
    expect(saved.drafts).toMatchObject([{ jobId:a.id,toOrder:[{item:'Wall mount needed.'}] }, { jobId:b.id,sections:{left:'Finish cable run.'} }]);
    expect((await tech.post(url).send(input)).body.reused).toBe(true);
    await tech.post(url).send({ ...input, transcript:input.transcript+' New work.' }).expect(409);
    expect(model).toHaveBeenCalledOnce();
    const payload = JSON.parse(String(model.mock.calls[0]![1].body));
    expect(payload.store).toBe(false);
    expect(payload.input).not.toContain(a.id);
    expect(await db.select().from(reportDictations)).toMatchObject([{ status:'complete',costMicros:1524 }]);
    const owner = await createUser({ role: 'admin', email: 'sample-owner@fixture.test' });
    const ownerAuth = await token(owner.id, ['crm:read','projects:read']);
    const usage = (await call(ownerAuth, 'daily_report_usage', {}).expect(200)).body.result;
    expect(usage).toMatchObject({ enabled:true, attempts:1, meteredMicros:1524, heldMicros:0 });
    expect(JSON.stringify(usage)).not.toMatch(/sk-fixture|Wall mount|drafts|transcript/i);
    expect(await db.select().from(dailyReports)).toHaveLength(0);
    expect(await db.select().from(changeOrders)).toHaveLength(0);
    expect(await db.select().from(purchaseRequests)).toHaveLength(0);
    expect((await tech.get(other+'/day')).body.draft).toMatchObject({ id:saved.id,jobId:b.id });
    await tech.post(first).send({ ...report,draftId:saved.id }).expect(201);
    expect((await tech.get(other+'/day')).body.filed).toBe(false);
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
    expect(await db.select().from(changeOrders)).toMatchObject([{status:'draft'}]);
  });
  it('holds an unknown result against the budget, does not resend and preserves manual entry', async () => {
    const { pm, tech, a, first, date, report, crew } = await fixture();
    const url = '/api/lifecycle/daily-reports/organize';
    const input = { date, jobIds:[a.id], transcript:'Finish wiring.', consent:true };
    const model = vi.fn(async () => { throw new Error('timeout'); });
    vi.stubGlobal('fetch', model);
    await pm.put(first+'/lead').send(crew).expect(200);
    allowTest();
    await tech.post(url).send(input).expect(502);
    await tech.post(url).send(input).expect(409);
    expect(model).toHaveBeenCalledOnce();
    expect(await db.select().from(reportDictations)).toMatchObject([{ status:'unverified',costMicros:null }]);
    await tech.post(first).send(report).expect(201);
  });
});

it('keeps one missed report per worked visit date until filing, without creating attendance or inferring work from the schedule', async () => {
  const { pm, tech, manager, lead, first, date, crew, a, b } = await fixture();
  const yesterday = addDays(date, -1);
  async function visit(jobId: string, check: string, stale = false, cancelled = false) {
    const [v] = await db.insert(fieldVisits).values({
      jobId, room: 'Test room', roomKey: randomUUID(), phase: 'install', visitDate: yesterday,
      crewUserIds: [lead.id], managerId: manager.id, fingerprint: 'proof', cancelledAt: cancelled ? new Date() : null,
      plan: { goal: 'Install', leaveWhen: 'Complete', materials: [], noMaterialsReason: 'On site',
        skills: '', trade: '', contact: '', points: [], extraTests: [], network: false, openWalls: false, commission: false },
    }).returning();
    await db.execute(sql`insert into core.field_evidence(visit_id,revision,basis,check_id,label,outcome,note,author_id,author,via,request_id,request_digest)
      values (${v.id},${stale ? randomUUID() : v.revision},'proof',${check},'Check','passed','Private field details',
        ${lead.id},'Test','session',gen_random_uuid(),'proof')`);
  }
  await visit(a.id, 'work');
  await visit(a.id, 'feature-0');
  await visit(b.id, 'dispatch');
  await visit(b.id, 'rack-bench');
  await visit(b.id, 'work', true);
  await visit(b.id, 'work', false, true);
  const view = async (person: typeof pm) => (await person.get('/api/today').expect(200)).body.cards
    .find((x:{id:string}) => x.id === 'report-followups').items;
  const items = await view(pm);
  expect(items).toMatchObject([{ title: 'Loft', badge: 'Overdue', href: '/projects/' + a.id + '?tab=reports&reportDate=' + yesterday }]);
  expect(items[0].subtitle).toContain('Lead needed');
  expect(JSON.stringify(items)).not.toContain('Private field details');
  expect(await view(tech)).toEqual([]);
  const auth = await token(manager.id, ['core:read','projects:read','crm:read']);
  expect((await call(auth,'core_today',{cards:['report-followups']}).expect(200)).body.result.cards[0].items).toEqual(items);
  expect(await db.select().from(reportDays)).toEqual([]);
  await pm.put(first+'/lead').send({ ...crew, date:yesterday }).expect(200);
  expect(await view(pm)).toHaveLength(1);
  expect(await view(tech)).toHaveLength(1);
  await tech.post(first).send({ date:yesterday, confirmed:true, revision:1, done:'Finished the install.',
    decisions:{ toOrder:'none',scopeChanges:'none',changeOrders:'none' } }).expect(201);
  expect(await view(pm)).toEqual([]);
  expect(await view(tech)).toEqual([]);
});

it('rechecks placement, actual quantity and uncertainty before a part can be marked done from the app or MCP', async () => {
  const { pm, tech, second, lead, first, a, crew, report, date } = await fixture();
  await pm.put(first+'/lead').send(crew).expect(200);
  await tech.post(first).send({ ...report, toOrder:[{item:'Mount',quantity:2}] }).expect(201);
  const [part] = await db.select().from(purchaseRequests);
  const auth = await token(lead.id,['projects:write','crm:read']);
  const read = async () => (await call(auth,'daily_report_day',{jobId:a.id,date}).expect(200)).body.result.issues
    .find((i:{kind:string}) => i.kind === 'part');
  const issue = await read();
  expect(issue.canResolve).toBe(false);
  expect(issue.resolutionHold).toContain('Purchasing');
  const update = { issueId:issue.id, revision:issue.revision, resolved:true };
  const route = '/api/lifecycle/daily-reports/issue';
  await second.patch(route).send(update).expect(403);
  await pm.patch(route).send(update).expect(409);
  const [order] = await db.insert(purchaseOrders).values({
    projectId:part.projectId, coreProjectId:a.id, vendor:'Private vendor', poName:'Private order', shipToLabel:'Office',
  }).returning();
  await db.insert(purchaseOrderLines).values({orderId:order.id, requestId:part.id, itemName:part.itemName, quantity:2});
  await db.update(purchaseRequests).set({ orderId:order.id,status:'on_order' }).where(eq(purchaseRequests.id,part.id));
  await call(auth,'daily_report_issue',update).expect(409);
  await db.update(purchaseOrders).set({status:'placed',placedAt:new Date()});
  await db.update(purchaseOrderLines).set({placedQuantity:1});
  await call(auth,'daily_report_issue',update).expect(409);
  await db.update(purchaseOrderLines).set({placedQuantity:2});
  expect((await read()).canResolve).toBe(true);
  await db.update(purchaseOrders).set({uncertainAt:new Date()});
  await tech.patch(route).send(update).expect(409);
  await db.update(purchaseOrders).set({uncertainAt:null,mismatchStatus:'open'});
  await call(auth,'daily_report_issue',update).expect(409);
  await db.update(purchaseOrders).set({mismatchStatus:'accepted'});
  const released = await read();
  expect(released).toMatchObject({canResolve:true,resolutionHold:null,revision:issue.revision});
  expect(JSON.stringify(released)).not.toContain('Private');
  await call(auth,'daily_report_issue',update).expect(200);
  expect((await read()).resolvedAt).toBeTruthy();
  expect((await db.select().from(purchaseOrders))[0]).toMatchObject({status:'placed',mismatchStatus:'accepted'});
});

it('keeps a converted scope issue open through an unresolved revision and rejects inconsistent signatures', async () => {
  const { pm, tech, manager, a, first, crew, report } = await fixture();
  const [customer] = await db.insert(customers).values({displayName:'Fixture customer'}).returning();
  await db.update(projects).set({customerId:customer.id}).where(eq(projects.id,a.id));
  await pm.put(first+'/lead').send(crew).expect(200);
  await tech.post(first).send(report).expect(201);
  const [issue] = await db.select().from(reportIssues).where(eq(reportIssues.kind,'scope'));
  const update = { issueId:issue.id, revision:issue.revision, resolved:true };
  const save = () => tech.patch('/api/lifecycle/daily-reports/issue').send(update);
  const read = async () => (await tech.get(first+'/day').expect(200)).body.issues.find((i:{kind:string}) => i.kind === 'scope');
  expect((await read()).resolutionHold).toContain('decision');
  await save().expect(409);
  await db.update(changeOrderItems).set({removedAt:new Date(),removedById:manager.id}).where(eq(changeOrderItems.id,issue.changeItemId!));
  const firstOrder = randomUUID(), next = randomUUID();
  const field = JSON.stringify({sourceItemId:issue.changeItemId,kind:'standard',private:'Private review'});
  const revised = JSON.stringify({sourceItemId:issue.changeItemId,kind:'standard',revisionOf:firstOrder});
  await db.execute(sql`insert into core.change_orders(id,job_id,seq,status,field,decided_by_id,decided_at)
    values (${firstOrder},${a.id},2,'declined',${field}::jsonb,${manager.id},now()),
      (${next},${a.id},3,'approved',${revised}::jsonb,${manager.id},now())`);
  await save().expect(409);
  await db.update(changeOrders).set({status:'sent'}).where(eq(changeOrders.id,next));
  await save().expect(409);
  await db.insert(clientDocuments).values({kind:'change_order',jobId:a.id,customerId:customer.id,
    changeOrderId:next,refId:next,title:'Private title',signedAt:new Date(),acceptedAt:new Date(),
    declinedAt:new Date(),acceptedTotalCents:12000});
  await save().expect(409);
  expect(JSON.stringify(await read())).not.toContain('Private');
  await db.update(clientDocuments).set({declinedAt:null});
  expect(await read()).toMatchObject({canResolve:true,resolutionHold:null});
  await save().expect(200);
  expect((await db.select().from(changeOrders).where(eq(changeOrders.id,next)))[0].status).toBe('sent');
});
