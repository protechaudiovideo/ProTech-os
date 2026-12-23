import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { auditLog, clientComms, contacts, customers, jobAccessRequests, jobLifecycle, jobLogins, projects, serviceTickets } from '@shared/schema';
import * as P from '@shared/schema/projects';
import { resetEnvCache } from '../../server/env';
import { dispatchComms, prepareComms, reconcileComms } from '../../server/lifecycle/comms';
import { messageVersion } from '../../server/lifecycle/message-context';
import { addDays, localDate, prettyDate } from '../../server/lifecycle/store';
import { listLogins } from '../../server/lifecycle/logins';
import { purgeTemporaryLogins } from '../../server/lifecycle/job-access';
import { setEmailSender } from '../../server/platform/email';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeAll(() => { process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64'); resetEnvCache(); });
afterAll(() => { delete process.env.DATA_ENCRYPTION_KEY; resetEnvCache(); });
beforeEach(async () => { await resetDb(); });
afterEach(() => { setEmailSender(undefined); });

async function example(enabled: string[] = []) {
  await createUser({ email:'owner@example.test', role:'admin' });
  const pm = await createUser({ email:'manager@example.test', role:'project_manager' });
  const technician = await createUser({ email:'installer@example.test', role:'technician' });
  await createUser({ email:'other@example.test', role:'technician' });
  const owner = await loggedIn('owner@example.test');
  const manager = await loggedIn('manager@example.test');
  const field = await loggedIn('installer@example.test');
  const [client, stranger] = await db.insert(customers).values([
    { displayName:'Taylor Test', email:'taylor@example.test', mobile:'2155550103' },
    { displayName:'Unrelated', email:'unrelated@example.test' },
  ]).returning();
  const [job] = await db.insert(projects).values({ customerId:client.id,name:'Patio speakers' }).returning();
  const start = addDays(localDate(),6);
  await db.insert(jobLifecycle).values({ jobId:job.id,installStart:start,crewUserIds:[technician.id] });
  const base = '/api/lifecycle/jobs/' + job.id, path = base + '/comms';
  const settings = (await owner.get('/api/lifecycle/settings').expect(200)).body.comms;
  settings.fromEmail = 'office@example.test';
  for (const kind of enabled) settings.kinds[kind].enabled = true;
  await owner.put('/api/lifecycle/settings/comms').send(settings).expect(200);
  const apiToken = async (scopes: string[]) => (await owner.post('/api/admin/tokens').send({name:'test',userId:pm.id,scopes}).expect(201)).body.token as string;
  const drafts = async () => (await manager.get(path).expect(200)).body.comms as Array<{id:string; kind:string; version:string; reviewed:boolean; stale:boolean; status:string; dueAt:string; reason:string|null}>;
  const review = async ({id,version}:{id:string;version:string}) => owner.post(path+'/'+id+'/review').send({version});
  return { manager, owner, field, base, path, client, stranger, job, start, drafts, review, apiToken, settings };
}

async function call(token:string,name:string,args:object) {
  const reply = await request(app).post('/mcp').set('Authorization','Bearer '+token).set('Accept','application/json, text/event-stream')
    .send({ jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args} });
  const result = reply.body.result;
  const text = String(result?.content?.[0]?.text ?? '');
  return { error:!!reply.body.error || !!result?.isError,text,json:() => JSON.parse(text) };
}

async function reminders() {
  const job = await example(['reminder']);
  const templates = (await job.manager.get(job.path).expect(200)).body.templates;
  const { kind, subject, body, contactId, contextVersion } = templates.find((t:{kind:string}) => t.kind === 'reminder');
  const due = new Date(Date.now()+600_000);
  const input = { kind, subject, body, contactId, contextVersion, dueAt:due.toISOString() };
  const draft = (patch:object = {}) => job.manager.post(job.path+'/draft').send({...input,requestId:randomUUID(),...patch});
  return { ...job, due, input, draft };
}

describe('reviewed project communication', () => {
  it.each([
    {label:'blank acceptance ID',reply:{ok:true,status:202,id:'   '}},
    {label:'conflict',reply:{ok:false,status:409}},
    {label:'refusal with an acceptance ID',reply:{ok:false,status:400,id:'earlier-submission'}},
  ])('holds a project email and blocks a new request after $label', async ({reply}) => {
    const {draft,drafts,review,due} = await reminders();
    let submitted = 0;
    const checked:string[] = [];
    setEmailSender({
      async send() { submitted++; return reply; },
      async status(id) { checked.push(id); return {ok:false}; },
    });
    await draft().expect(201);
    expect((await review((await drafts())[0])).status).toBe(200);
    await dispatchComms(db,due);
    await reconcileComms(db,due);
    await dispatchComms(db,due);
    expect(await drafts()).toMatchObject([{status:'unknown'}]);
    expect(checked).toEqual(reply.id?.trim() ? [reply.id] : []);
    await draft().expect(409);
    expect(submitted).toBe(1);
  });

  it('collapses fresh IDs for one reminder and holds retries after a timeout without provider evidence', async () => {
    const {draft,drafts,review,due,input,apiToken,job,manager,path,client} = await reminders();
    const sent:string[] = [];
    setEmailSender({
      async send(message) { sent.push(message.text); throw new Error('Timed out after submission'); },
      async status() { throw new Error('No provider ID'); },
    });
    const attempts = await Promise.all([draft(),draft()]);
    expect(attempts.map(r => r.status).sort()).toEqual([200,201]);
    expect(attempts[0].body.id).toBe(attempts[1].body.id);
    const [original] = await drafts();
    const token = await apiToken(['crm:read','crm:write','projects:read']);
    const agentDraft = () => call(token,'job_communication_draft',{jobId:job.id,...input,requestId:randomUUID()});
    expect((await agentDraft()).json()).toMatchObject({id:original.id,repeated:true});
    await draft({dueAt:new Date(due.getTime()+60000).toISOString()}).expect(409);
    expect((await review(original)).status).toBe(200);
    await Promise.all([dispatchComms(db,due),dispatchComms(db,due)]);
    await reconcileComms(db,due);
    expect(await drafts()).toMatchObject([{status:'unknown'}]);
    await draft().expect(409);
    await draft({subject:'A new subject',body:'Updated wording about our visit.'}).expect(409);
    expect((await agentDraft()).error).toBe(true);
    const state = await call(token,'job_communications',{jobId:job.id});
    expect(state.json()).toMatchObject([{status:'unknown',heldForReview:true}]);
    expect(state.text).not.toMatch(/@example|our visit/i);

    // A different, verified recipient on this job may still get a separate draft.
    const [builder] = await db.insert(contacts).values({customerId:client.id,name:'Pat Builder',role:'Builder',email:'pat@example.test'}).returning();
    const {templates} = (await manager.get(path).expect(200)).body;
    const template = templates.find((t:{kind:string;contactId:string}) => t.kind === input.kind && t.contactId === builder.id);
    await draft({contactId:builder.id,contextVersion:template.contextVersion}).expect(201);
    expect(await drafts()).toContainEqual(expect.objectContaining({status:'prepared',reviewed:false,audience:'builder'}));
    await dispatchComms(db,due);
    expect(sent).toHaveLength(1);
  });

  it('holds legacy independently approved copies at claim time, including two workers racing a timeout', async () => {
    const {draft,due,drafts,review} = await reminders();
    let submitted = 0;
    setEmailSender({
      async send() { submitted++; throw new Error('Disconnected'); },
      async status() { return {ok:false}; },
    });
    await draft().expect(201);
    expect((await review((await drafts())[0])).status).toBe(200);
    const [original] = await db.select().from(clientComms);
    const copy = {...original,id:randomUUID(),dedupeKey:randomUUID(),createdAt:new Date(original.createdAt.getTime()+1)};
    await db.insert(clientComms).values({...copy,reviewedVersion: messageVersion(copy)});
    expect((await drafts()).find(c => c.id === copy.id)).toMatchObject({reviewed:false,reason:expect.stringMatching(/already waiting/)});
    await Promise.all([dispatchComms(db,due),dispatchComms(db,due)]);
    await dispatchComms(db,due);
    expect(submitted).toBe(1);
    expect((await drafts()).map(c => c.status).sort()).toEqual(['superseded','unknown']);
    const later = {...copy,id:randomUUID(),dedupeKey:randomUUID(),reviewedById:null,reviewedVersion:null,reviewedAt:null};
    await db.insert(clientComms).values(later);
    const blocked = (await drafts()).find(row => row.id === later.id)!;
    expect(blocked.reason).toMatch(/provider record/);
    expect((await review(blocked)).status).toBe(409);
  });

  it.each(['delivered','failed'])('requires verified provider evidence (%s) and a separate admin approval for one intentional repeat', async event => {
    const {draft,drafts,due,input,manager,owner,path,job,apiToken,review} = await reminders();
    const submissions:string[] = [];
    let verified = false;
    setEmailSender({
      async send(_, key) {
        submissions.push(key);
        return submissions.length === 1 ? {ok:false,status:504,id:'mail-1'} : {ok:true,status:200,id:'mail-2'};
      },
      async status(id) { return {ok:verified && id === 'mail-1',lastEvent:event}; },
    });
    await draft().expect(201);
    const [original] = await drafts();
    expect((await review(original)).status).toBe(200);
    await dispatchComms(db,due);
    await reconcileComms(db,due);
    expect((await drafts())[0].status).toBe('unknown');
    const later = new Date(due.getTime()+60_000);
    const patch = {dueAt:later.toISOString(),subject:'Checking again',body:input.body.replace(/\s+/g,'  ')};
    await draft(patch).expect(409);
    verified = true;
    await reconcileComms(db,due);
    expect((await drafts())[0].status).toBe(event);
    await draft(patch).expect(201);
    const [,copy] = await drafts();
    expect(copy).toMatchObject({reviewed:false,repeat:{id:original.id,status:event}});
    const token = await apiToken(['crm:read','crm:write','projects:read']);
    const state = await call(token,'job_communications',{jobId:job.id});
    expect(state.json()[1]).toMatchObject({heldForReview:true,repeatApprovalRequired:true});
    expect(state.text).not.toMatch(/@example|mail-1|Checking again/);
    expect((await call(token,'job_communication_draft',{...input,jobId:job.id,requestId:randomUUID(),resendOf:original.id})).error).toBe(true);
    const endpoint = path+'/'+copy.id+'/review';
    const approval = {version:copy.version,resendOf:original.id};
    await owner.post(endpoint).send({version:copy.version}).expect(409);
    await owner.post(endpoint).send({...approval,resendOf:randomUUID()}).expect(409);
    await manager.post(endpoint).send(approval).expect(403);
    await dispatchComms(db,later);
    expect(submissions).toHaveLength(1);
    await owner.post(endpoint).send(approval).expect(200);
    expect(await db.select({after:auditLog.after}).from(auditLog).where(eq(auditLog.entityId,copy.id)))
      .toContainEqual({after:expect.objectContaining({resendOf:original.id})});
    await Promise.all([dispatchComms(db,later),dispatchComms(db,later)]);
    expect(submissions).toEqual(['lifecycle-comm-'+original.id,'lifecycle-comm-'+copy.id]);
    expect((await drafts())[1]).toMatchObject({status:'sent',reviewed:true});
  });

  it('rechecks evidence before releasing an approved repeat and never sends on a stale review', async () => {
    const {draft,drafts,due,owner,path,review} = await reminders();
    let submissions = 0;
    setEmailSender({
      async send() { submissions++; return {ok:true,status:200,id:'mail-1'}; },
      async status() { return {ok:true,lastEvent:'delivered'}; },
    });
    await draft().expect(201);
    const [original] = await drafts();
    await review(original);
    await dispatchComms(db,due);
    expect((await draft().expect(200)).body).toMatchObject({id:original.id,repeated:true});
    const later = new Date(due.getTime()+60_000);
    await draft({dueAt:later.toISOString()}).expect(201);
    const [,copy] = await drafts();
    expect(copy).toMatchObject({repeat:{id:original.id,status:'sent'}});
    await owner.post(path+'/'+copy.id+'/review').send({version:copy.version,resendOf:original.id}).expect(200);
    await reconcileComms(db,due);
    expect((await drafts())[1]).toMatchObject({reviewed:false,repeat:{id:original.id,status:'delivered'}});
    await dispatchComms(db,later);
    expect(submissions).toBe(1);
    expect((await drafts())[1]).toMatchObject({status:'superseded',reviewed:false});
  });

  it('requires review of the exact draft, dispatches concurrent workers once and separates submission from delivery', async () => {
    const { manager, path, drafts, review } = await example(['accounts_wifi_email']);
    const sent:string[] = [];
    setEmailSender({
      async send(message,key) { sent.push(key); expect(message.to).toBe('taylor@example.test'); return {ok:true,status:200,id:'mail-1'}; },
      async status(id) { return {ok:id === 'mail-1',lastEvent:'delivered'}; },
    });
    await prepareComms(db);
    const [draft] = await drafts();
    const due = new Date(draft.dueAt);
    await dispatchComms(db,due);
    expect(sent).toEqual([]);
    await manager.post(path+'/'+draft.id+'/review').send({version:draft.version}).expect(403);
    expect((await review({...draft,version:'0'.repeat(64)})).status).toBe(409);
    expect((await review(draft)).status).toBe(200);
    await Promise.all([dispatchComms(db,due),dispatchComms(db,due)]);
    expect(sent).toEqual(['lifecycle-comm-'+draft.id]);
    expect((await drafts())[0]).toMatchObject({status:'sent',deliveredAt:null});
    await reconcileComms(db,due);
    expect((await drafts())[0]).toMatchObject({status:'delivered',deliveredAt:due.toISOString()});
    await dispatchComms(db,due);
    expect(sent).toHaveLength(1);
  });

  it('supersedes a reviewed scheduling draft when the date moves and requires fresh review before one rescheduled submission', async () => {
    const { manager, path, base, start, drafts, review } = await example(['accounts_wifi_email','scheduling']);
    const sent: string[] = [];
    setEmailSender({
      async send(message) { sent.push(message.text); return {ok:true,status:200,id:'rescheduled'}; },
      async status() { return {ok:false}; },
    });
    await prepareComms(db);
    const original = (await drafts()).find(row => row.kind === 'accounts_wifi_email')!;
    const { templates } = (await manager.get(path).expect(200)).body;
    const { kind, contactId, subject, body, contextVersion } = templates.find((row: {kind:string; contactId:string|null}) => row.kind === 'scheduling' && row.contactId === null);
    const input = { requestId:randomUUID(), kind, contactId, subject, body, contextVersion, dueAt:original.dueAt };
    expect(body).toContain(prettyDate(start));
    const { id } = (await manager.post(path+'/draft').send(input).expect(201)).body;
    const manual = (await drafts()).find(row => row.id === id)!;
    expect((await review(manual)).status).toBe(200);
    expect((await review(original)).status).toBe(200);

    const moved = addDays(start,3);
    await manager.put(base+'/schedule').send({installStart:moved}).expect(200);
    await manager.post(path+'/draft').send({...input,requestId:randomUUID()}).expect(409);
    const beforeRefresh = (await drafts()).filter(row => row.id === id || row.id === original.id);
    expect(beforeRefresh).toHaveLength(2);
    for (const row of beforeRefresh) expect(row).toMatchObject({stale:true,reviewed:false,recipient:null});
    // The dispatch worker can run before the next preparation pass.
    await dispatchComms(db,new Date(original.dueAt));
    for (const row of (await drafts()).filter(r => r.id === id || r.id === original.id))
      expect(row).toMatchObject({status:'superseded',reviewed:false});
    await Promise.all([prepareComms(db),prepareComms(db)]);
    const refreshed = await drafts();
    expect(refreshed.filter(row => row.id === id)).toMatchObject([{status:'superseded',reviewed:false}]);
    const pending = refreshed.filter(row => row.kind === 'accounts_wifi_email');
    expect(pending).toMatchObject([{id:original.id,status:'prepared',reviewed:false,stale:false}]);
    const [next] = pending;
    expect(next.version).not.toBe(original.version);
    expect(Date.parse(next.dueAt)).toBeGreaterThan(Date.parse(original.dueAt));
    for (const row of [manual,original]) expect((await review(row)).status).toBe(409);
    const due = new Date(next.dueAt);
    await dispatchComms(db,due);
    expect(sent).toEqual([]);
    expect((await review(next)).status).toBe(200);
    await Promise.all([dispatchComms(db,due),dispatchComms(db,due)]);
    await prepareComms(db);
    await dispatchComms(db,due);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(prettyDate(moved));
    expect(sent[0]).not.toContain(prettyDate(start));
  });

  it('blocks changed equipment, moved dates, a removed customer and a duplicate attempt after a timeout', async () => {
    const { drafts, review, job, start, client } = await example(['accounts_wifi_email']);
    let submissions = 0;
    setEmailSender({ async send() { submissions++; throw new Error('no provider response'); }, async status() {return {ok:false};} });
    const [list] = await db.insert(P.projects).values({ name:'Speaker list',coreProjectId:job.id }).returning();
    await prepareComms(db);
    const [original] = await drafts();
    expect((await review(original)).status).toBe(200);
    await db.insert(P.items).values({ projectId:list.id,itemName:'Outdoor speaker',qtyRequired:2 });
    await dispatchComms(db,new Date(original.dueAt));
    expect((await drafts())[0].status).toBe('superseded');
    await prepareComms(db);
    const [next] = await drafts();
    expect(next.reviewed).toBe(false);
    expect((await review(original)).status).toBe(409);
    expect((await review(next)).status).toBe(200);
    await db.update(jobLifecycle).set({installStart:addDays(start,1)});
    await prepareComms(db);
    const [moved] = await drafts();
    expect(moved.reviewed).toBe(false);
    expect((await review(moved)).status).toBe(200);
    await db.update(customers).set({isActive:false}).where(eq(customers.id,client.id));
    await dispatchComms(db,new Date(moved.dueAt));
    expect(submissions).toBe(0);
    await db.update(customers).set({isActive:true,email:'new@example.test'}).where(eq(customers.id,client.id));
    await prepareComms(db);
    expect((await review((await drafts())[0])).status).toBe(200);
    await dispatchComms(db,new Date(moved.dueAt));
    await prepareComms(db);
    await dispatchComms(db,new Date(moved.dueAt));
    expect((await drafts())[0].status).toBe('unknown');
    expect(submissions).toBe(1);
  });

  it('scopes the builder, blocks dangerous content and restricts MCP to preparing and reading safe status', async () => {
    const { client, stranger, manager, field, job, owner, settings, path, drafts, review, apiToken } = await example(['construction']);
    const [builder,other] = await db.insert(contacts).values([
      {customerId:client.id,name:'Pat Builder',role:'Builder',email:'builder@example.test'},
      {customerId:stranger.id,name:'Another Builder',role:'General Contractor',email:'other@example.test'},
      {customerId:client.id,name:'Service contact',role:'Supplier',email:'supplier@example.test'},
    ]).returning();
    const jobId = job.id;
    await field.get(path).expect(403);
    const managerKey = await apiToken(['crm:read','crm:write','projects:read']);
    const readOnly = await apiToken(['crm:read','projects:read']);
    const narrow = await apiToken(['crm:write']);
    const options = await call(managerKey,'job_communication_options',{jobId});
    expect(options.error).toBe(false);
    expect(options.text).not.toMatch(/@example|Pat Builder|Supplier/i);
    expect(options.text).not.toContain(other.id);
    const option = options.json().options.find((p:{kind:string; contactId:string}) => p.kind==='construction' && p.contactId === builder.id);
    const input = {requestId:randomUUID(),kind:'construction',contactId:builder.id,contextVersion:option.contextVersion,
      dueAt:new Date(Date.now()+600_000).toISOString(),subject:'Walls',body:'Will both rooms be open on Friday?'};
    await manager.post(path+'/draft').send({...input,contactId:other.id}).expect(409);
    await manager.post(path+'/draft').send({...input,body:'Text the wi-fi password to me'}).expect(400);
    await manager.post(path+'/draft').send({...input,body:'Please use /job-access#dummy'}).expect(400);
    settings.kinds.accounts_wifi_email.body = 'Please share your password.';
    await owner.put('/api/lifecycle/settings/comms').send(settings).expect(400);
    for (const key of [narrow,readOnly]) expect((await call(key,'job_communication_draft',{jobId,...input})).error).toBe(true);
    expect((await call(managerKey,'job_communication_draft',{jobId,...input,approved:true})).error).toBe(true);
    const created = await call(managerKey,'job_communication_draft',{jobId,...input});
    expect(created.error).toBe(false);
    const retry = await call(managerKey,'job_communication_draft',{jobId,...input});
    expect(retry.json()).toMatchObject({id:created.json().id,repeated:true});
    const result = await call(readOnly,'job_communications',{jobId});
    expect(result.text).not.toMatch(/@example|Will both rooms|Walls/);
    expect(result.json()).toMatchObject([{audience:'builder',reviewed:false,heldForReview:true}]);
    const [draft] = await drafts();
    await request(app).post(path+'/'+draft.id+'/review').set('Authorization','Bearer '+managerKey).send({version:draft.version}).expect(403);
    expect((await review(draft)).status).toBe(200);
    await db.update(contacts).set({email:'changed@example.test'}).where(eq(contacts.id,builder.id));
    expect((await drafts())[0]).toMatchObject({stale:true,reviewed:false,recipient:null});
    expect((await call(managerKey,'job_communication_prepare',{jobId})).json().dropped).toBe(1);
    expect((await drafts())[0].status).toBe('superseded');
    expect((await call(managerKey,'job_communication_draft',{jobId,...input,requestId:randomUUID()})).error).toBe(true);
  });

  it('holds review requests for an unresolved service issue, even after staff review', async () => {
    const { job, client, drafts, review } = await example(['review_request']);
    await db.update(jobLifecycle).set({stageConfirmations:{final_invoice:{at:new Date().toISOString(),byName:'staff',byId:null}}});
    await prepareComms(db);
    const draft = (await drafts()).find(c=>c.kind==='review_request')!;
    expect((await review(draft)).status).toBe(200);
    await db.insert(serviceTickets).values({jobId:job.id,customerId:client.id,title:'Open support issue'});
    expect((await drafts()).find(c=>c.id===draft.id)?.reason).toMatch(/open client issue/i);
    await dispatchComms(db,new Date(draft.dueAt));
    expect((await drafts()).find(c=>c.id===draft.id)?.status).toBe('superseded');
  });
});

describe('temporary access', () => {
  it('is write-only, single use, excluded from manuals and agent reads, audited and revocable', async () => {
    const { job,base,manager,field,apiToken } = await example();
    const path = base+'/access-requests';
    const input = {kind:'wifi',hours:4};
    await field.post(path).send(input).expect(403);
    const key = await apiToken(['crm:read','crm:write','projects:read']);
    await request(app).post(path).set('Authorization','Bearer '+key).send(input).expect(403);
    const created = (await manager.post(path).send(input).expect(201)).body;
    await manager.post(path).send(input).expect(409);
    const token = created.path.split('#')[1];
    const secret = {token,username:'temporary.network',password:'synthetic-secret'};
    const check = () => request(app).post('/api/public/job-access/check').send({token});
    const submit = () => request(app).post('/api/public/job-access/submit').send(secret);
    expect((await check()).body).toEqual({kind:'wifi',expiresAt:created.expiresAt});
    const results = await Promise.all([submit(),submit()]);
    expect(results.map(r=>r.status).sort()).toEqual([200,404]);
    expect((await check()).status).toBe(404);
    const labels = (await field.get(base+'/logins').expect(200)).body.logins;
    expect(labels).toMatchObject([{label:'Temporary Wi-Fi',expiresAt:created.expiresAt}]);
    expect(await listLogins(db,job.id)).toEqual([]);
    const login = base+'/logins/'+labels[0].id;
    const unassigned = await loggedIn('other@example.test');
    expect((await unassigned.get(base+'/logins')).body.logins).toEqual([]);
    await unassigned.post(login+'/reveal').send({}).expect(403);
    await manager.post(path).send(input).expect(409);
    await request(app).post(login+'/reveal').set('Authorization','Bearer '+key).send({}).expect(403);
    expect((await field.post(login+'/reveal').send({}).expect(200)).body).toMatchObject({password:secret.password});
    const status = await call(key,'job_access_status',{jobId:job.id});
    expect(status.json()).toMatchObject({forms:[{status:'received'}]});
    const data = JSON.stringify([labels,status.text,await db.select().from(auditLog),await db.select().from(jobLogins),await db.select().from(jobAccessRequests)]);
    for (const value of Object.values(secret)) expect(data.includes(value)).toBe(false);
    await manager.delete(path+'/'+created.id).expect(200);
    await field.post(login+'/reveal').send({}).expect(404);
    expect((await db.select().from(jobLogins))[0].sealed).toBe('');
  });

  it('rejects expired, reassigned or deactivated jobs and erases expired details', async () => {
    const {base,client,stranger,manager} = await example();
    const issue = async (kind:string) => (await manager.post(base+'/access-requests').send({kind,hours:4}).expect(201)).body.path.split('#')[1];
    const wifi = await issue('wifi');
    const appToken = await issue('app');
    const submit = (token:string) => request(app).post('/api/public/job-access/submit').send({token,username:'user',password:'temporary'});
    await submit(wifi).expect(200);
    await db.update(customers).set({removedAt:new Date()}).where(eq(customers.id,client.id));
    await submit(appToken).expect(404);
    expect((await manager.get(base+'/logins')).body.logins).toHaveLength(0);
    await db.update(projects).set({customerId:stranger.id});
    await submit(appToken).expect(404);
    await db.update(jobAccessRequests).set({expiresAt:new Date(0)});
    await db.update(jobLogins).set({expiresAt:new Date(0)});
    await purgeTemporaryLogins(db);
    expect((await db.select().from(jobLogins))[0].sealed).toBe('');
    await submit(appToken).expect(404);
  });
});
