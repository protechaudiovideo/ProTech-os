import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { customers, projects, changeOrders, changeOrderItems, clientDocuments, dailyReports } from '@shared/schema';
import { projects as clockJobs, timeEntries } from '@shared/schema/timeclock';
import { fieldReconciliation } from '../../server/money/field-reconciliation';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const jobId = randomUUID(), customerId = randomUUID();
const at = (time: string) => new Date('2026-12-10T' + time + 'Z');
const shift = (userId: string, start: string, end: string, notes: string, locationType = 'on-site') => ({
  userId, projectId: 'main', clockInTime: at(start), clockOutTime: at(end), locationType, notes,
});
const read = async () => (await fieldReconciliation(db)).items[0]!;
beforeEach(async () => {
  await resetDb();
  await db.insert(customers).values({ id: customerId, displayName: 'Test' });
  await db.insert(projects).values({
    id: jobId, status: 'completed', name: 'Test home', customerId,
    createdAt: at('09:00'), completedAt: new Date('2026-12-11T02:00Z'),
  });
  await db.execute(sql`insert into timeclock.users (id, username, first_name, last_name)
    select id, id, 'Test', 'Worker' from unnest(array['A','B','C','D','secret-worker']) id`);
  await db.execute(sql`insert into timeclock.paid_lunches (worker_id, work_date, minutes)
    select id, date '2026-12-10', 0 from timeclock.users`);
  await db.insert(clockJobs).values([
    { id: 'main', coreProjectId: jobId, name: 'Main' },
    { id: 'alias', coreProjectId: jobId, name: 'Prior name', status: 'archived' },
  ]);
});

async function attach() {
  const sample = {
    title: 'Test', paymentSchedule: [{ id: 'base', label: 'Base', basisPoints: 10000, due: 'On signing' }],
    laborRateCents: 29500,
    lines: [
      { id: 'a', name: 'Controller', kind: 'equipment', quantity: 1, priceCents: 100000, laborHours: 3,
        deviceLabor: { installMinutes: 120, programmingMinutes: 60 } },
      { id: 'b', name: 'Programming', kind: 'labor', laborType: 'Programming', quantity: 1, priceCents: 15000 },
      { id: 'c', name: 'Maybe', kind: 'labor', quantity: 50, priceCents: 15000, optional: true, selected: false },
    ],
  };
  await db.execute(sql`insert into proposals.tenants (id,name,company,created_at,updated_at) values ('protech','Test','{}','now','now')`);
  await db.execute(sql`insert into proposals.clients (id,tenant_id,name,customer_id,rev,created_at,updated_at)
    values ('client','protech','Test',${customerId},1,'now','now')`);
  await db.execute(sql`insert into proposals.opportunities (id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
    values ('opp','protech','client','Test','won',1,'now','now')`);
  await db.execute(sql`insert into proposals.quotes (id,tenant_id,opportunity_id,number,version,status,expires_on,content,total_cents,rev,created_at,updated_at)
    values ('quote','protech','opp','Test',1,'accepted','',${JSON.stringify(sample)},189000,1,'now','now')`);
  await db.execute(sql`insert into proposals.projects (id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,accepted,bom,
    contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,core_project_id,created_at,updated_at) values
    ('project','protech','P-1','Test','client','opp','quote','complete','{}','[]',200000,189000,'[]','{}',1,${jobId},'now','now')`);
}

it('compares original crew and programming time once, separate from extra work, returns and remote breaks', async () => {
  await attach();
  await db.insert(timeEntries).values([
    shift('A', '10:00', '12:00', '[prewire] private'),
    { ...shift('B', '11:00', '13:00', '[installation]'), projectId: 'alias' },
    shift('C', '11:00', '12:00', '[programming]'),
    { ...shift('C', '13:00', '14:30', '[programming]', 'remote'), breakMinutes: 30 },
    shift('B', '13:00', '14:00', '[troubleshooting]'),
    shift('A', '14:00', '14:30', '[warranty]'),
    shift('A', '14:30', '15:30', '', 'drive'),
  ]);
  const row = await read();
  expect(row).toMatchObject({
    completedOn: '2026-12-10', quotedHours: 4, quotedProgrammingHours: 2, approvedChangeHours: 0,
    linkedPersonHours: 8.5, drivePersonHours: 1, excludedEntries: 0,
    proposalUnit: 'crew_plus_programming_person_hours', quotedCrewHours: 2,
    installationCrewHours: 3, installationPersonHours: 4, pmPersonHours: null,
    originalHours: 5, varianceHours: 1, issues: [], personHours: 7.5, onSiteHours: 4.5, remoteHours: 1,
    programmingHours: 2, unclassifiedHours: 0,
    byWorkType: { warranty: 0.5, prewire: 2, installation: 2, programming: 2, troubleshooting: 1 },
  });
  expect(JSON.stringify(row)).not.toMatch(/private|salary|notes|wage|price|email|address/);
  await db.execute(sql`update proposals.clients set customer_id=null`);
  expect(await read()).toMatchObject({ quotedHours: null, varianceHours: null });
});

it('separates signed additions from original work and holds unsigned and per-technician changes', async () => {
  await attach();
  await db.insert(timeEntries).values([
    shift('A', '10:00', '12:00', '[installation]'),
    shift('B', '10:00', '12:00', '[programming]', 'remote'),
    shift('A', '12:00', '13:00', '[addition]'),
  ]);
  const id = randomUUID();
  await db.execute(sql`insert into core.change_orders(id, job_id, seq, status, field)
    values(${id},${jobId},1,'sent','{"kind":"addition","minutes":60}'::jsonb)`);
  expect(await read()).toMatchObject({ approvedChangeHours: null, varianceHours: null });
  await db.insert(clientDocuments).values({
    jobId, customerId, kind: 'change_order', changeOrderId: id, refId: id, title: 'Addition',
    acceptedTotalCents: 20000, signedAt: at('10:00'), acceptedAt: at('10:00'),
  });
  const unmatched = await read();
  expect(unmatched).toMatchObject({
    approvedChangeHours: 1, additionHours: 1, unmatchedAdditionHours: 1, originalHours: 4, varianceHours: null,
  });
  expect(unmatched.issues.join(' ')).toMatch(/specific signed change/);
  const crew = randomUUID();
  await db.insert(changeOrders).values({ id: crew, jobId, seq: 3, status: 'sent', laborUnit: 'capped_technician_hour', laborRateCents: 12500 });
  await db.insert(changeOrderItems).values({ changeOrderId: crew, jobId, kind: 'labor', description: 'New crew work', technicians: 3, hours: 2, source: 'office' });
  await db.insert(clientDocuments).values({
    jobId, customerId, kind: 'change_order', changeOrderId: crew, refId: crew, title: 'Crew work',
    acceptedTotalCents: 50000, signedAt: at('10:00'), acceptedAt: at('10:00'),
  });
  expect(await read()).toMatchObject({ signedFieldHours: 3, signedTechnicianHours: null, approvedChangeHours: 3 });
  const office = randomUUID();
  await db.insert(changeOrders).values({ id: office, jobId, seq: 2, status: 'sent' });
  await db.insert(changeOrderItems).values({ changeOrderId: office, jobId, kind: 'labor', description: 'Extra', technicians: 2, hours: 3, dedupeKey: 'extra', source: 'office' });
  await db.insert(clientDocuments).values({
    jobId, customerId, kind: 'change_order', changeOrderId: office, refId: office, title: 'Addition',
    acceptedTotalCents: 80000, signedAt: at('10:00'), acceptedAt: at('10:00'),
  });
  expect(await read()).toMatchObject({ signedFieldHours: 3, signedTechnicianHours: 6, approvedChangeHours: null });
});

it('withholds incomplete and conflicting shifts, missing time, ambiguous work and unlinked remote time', async () => {
  await attach();
  expect(await read()).toMatchObject({
    varianceHours: null, onSiteHours: null, personHours: null, linkedPersonHours: null, installationCrewHours: null,
  });
  await db.insert(timeEntries).values([
    shift('B', '11:00', '13:00', 'Programming router'),
    { ...shift('B', '14:00', '15:00', '[programming]', 'remote'), projectId: null },
    { ...shift('A', '10:00', '10:30', '[prewire]'), clockOutTime: null },
    shift('C', '10:00', '13:00', '[programming]'),
    { ...shift('C', '11:00', '12:00', '[installation]'), projectId: 'alias' },
    shift('D', '10:00', '09:00', '[prewire]'),
  ]);
  const result = await read();
  expect(result).toMatchObject({ varianceHours: null, personHours: 2, programmingHours: null, unclassifiedHours: 2, remoteHours: null });
  expect(result).toMatchObject({ linkedPersonHours: 2, excludedEntries: 4 });
  expect(result.issues.join(' ')).toMatch(/unlinked remote/);
  expect(result.issues.join(' ')).toMatch(/Overlapping/);
  expect(result.issues.join(' ')).toMatch(/Open time/);
});

it('subtracts solo breaks and withholds comparisons for unclocked field reports', async () => {
  await attach();
  await db.insert(timeEntries).values([
    { ...shift('A', '10:00', '12:30', '[installation]'), breakMinutes: 30 },
    shift('A', '13:00', '15:00', '[programming]', 'remote'),
  ]);
  expect(await read()).toMatchObject({ originalHours: 4, varianceHours: 0, onSiteHours: 2.5 });
  const author = await createUser({ email: 'report@example.test', role:'admin' });
  await db.insert(dailyReports).values({
    authorId: author.id, authorName: 'Test', jobId, reportDate: '2026-12-09',
    sections: { done:'Installed', left:'', wentWell:'', didntGoWell:'', notes:'', changeOrders:'' },
    scopeChanges: [{ description: 'New room' }],
  });
  const result = await read();
  expect(result.varianceHours).toBeNull();
  expect(result.issues.join(' ')).toMatch(/daily report/);
  expect(result.issues.join(' ')).toMatch(/scope change/);
});

it('requires admin and source access, pages complete jobs only, returns no private notes and changes no time', async () => {
  const url = '/api/agent/tools/money_field_reconciliation';
  const admin = await createUser({ email: 'owner@example.test', role: 'admin' });
  const owner = await loggedIn(admin.email);
  await createUser({ email: 'field@example.test', role: 'technician' });
  await (await loggedIn('field@example.test')).post(url).send({}).expect(403);
  const token = (await owner.post('/api/admin/tokens').send({
    userId: admin.id, name: 'Scoped', scopes: ['crm:read', 'projects:read', 'proposals:read'],
  }).expect(201)).body.token;
  await request(app).post(url).set('Authorization', 'Bearer ' + token).send({}).expect(403);
  await owner.post(url).send({ limit: 1000 }).expect(400);
  await db.insert(projects).values([{ name: 'Incomplete' }, { name: 'Second', status: 'completed' }, { name: 'Archived', status:'archived' }]);
  await db.insert(timeEntries).values([shift('secret-worker', '10:00', '11:00', '[training] secret note')]);
  const before = await db.select().from(timeEntries);
  const result = (await owner.post(url).send({ limit: 1 }).expect(200)).body.result;
  expect(result).toMatchObject({ total: 2, nextOffset: 1, items: [{ jobId, byWorkType: { training: 1 } }] });
  expect(result.items[0]).toMatchObject({ installationCrewHours: 1, linkedPersonHours: 1, proposalUnit: 'unknown' });
  expect(JSON.stringify(result)).not.toContain('secret');
  const authorized = (await owner.post('/api/admin/tokens').send({
    userId: admin.id, name: 'Field evidence', scopes: ['crm:read', 'projects:read', 'proposals:read', 'timeclock:read'],
  }).expect(201)).body.token;
  const restricted = () => request(app).post(url).set('Authorization', 'Bearer ' + authorized);
  const single = (await restricted().send({ jobId }).expect(200)).body.result;
  expect(single).toEqual({ ...result, total: 1, nextOffset: null });
  await restricted().send({ jobId, includeSourceRefs: true }).expect(403);
  await owner.post(url).send({ includeSourceRefs: true }).expect(400);
  await owner.post(url).send({ jobId, offset: 1 }).expect(400);
  await owner.post(url).send({ jobId, includeSourceRefs: true, sourceId: 'override' }).expect(400);
  const empty = (await owner.post(url).send({ jobId: randomUUID() }).expect(200)).body.result;
  expect(empty).toEqual({ total: 0, nextOffset: null, items: [] });
  const response = await request(app).post('/mcp').set('Authorization', 'Bearer ' + authorized)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'money_field_reconciliation', arguments: { limit: 1 } } }).expect(200);
  expect(JSON.parse(response.body.result.content[0].text)).toEqual(result);
  expect((await fieldReconciliation(db, 1, 1)).items[0]?.jobName).toBe('Second');
  expect(await db.select().from(timeEntries)).toEqual(before);
});

describe('exact archived labor references', () => {
  const name = 'money_field_reconciliation';
  const url = '/api/agent/tools/' + name;
  const args = { jobId, includeSourceRefs: true };
  let owner: Awaited<ReturnType<typeof loggedIn>>;
  let adminId: string;
  const source = async () => (await owner.post(url).send(args).expect(200)).body.result.sourceRefs;
  const held = { state: 'held', runStatus: 'partial', runId: 2 };

  beforeEach(async () => {
    vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    resetEnvCache();
    adminId = (await createUser({ email: 'owner@example.test', role: 'admin' })).id;
    owner = await loggedIn('owner@example.test');
    await attach();
    await db.execute(sql`insert into core.dt_sync_runs(actor,status) values ('fixture','complete'),('fixture','partial')`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  async function archive() {
    await db.execute(sql`delete from proposals.projects`);
    await db.execute(sql`update core.customers set dtools_id='sourceClient'`);
    await db.execute(sql`update core.projects set dtools_id='sourceJob'`);
    await db.execute(sql`update proposals.opportunities set source='dtools',dtools_id='sourceJob',core_project_id=${jobId}`);
    await db.execute(sql`update proposals.quotes set source='dtools',dtools_id='sourceQuote'`);
    const save = async (kind: string, id: string, parent: string | null, local: string | null, data: object) => {
      const sealed = seal({ id, ...data, private: 'secret source details' });
      await db.execute(sql`insert into proposals.dt_history(kind,source_id,parent_id,local_id,payload,published)
        values (${kind},${id},${parent},${local},${sealed},true)`);
      await db.execute(sql`insert into core.dt_sync_records(run_id,kind,source_id,parent_id,sealed)
        values (2,${kind},${id},${parent},${sealed})`);
    };
    await save('client', 'sourceClient', null, 'client', {});
    await save('project', 'sourceJob', 'sourceClient', null, { clientId: 'sourceClient', state: 'Completed' });
    await save('opportunity', 'sourceJob', 'sourceClient', 'opp',
      { clientId: 'sourceClient', quoteIds: ['prior', 'sourceQuote'] });
    await save('quote', 'prior', 'sourceJob', null, { opportunityId: 'sourceJob', version: 9, state: 'Presented' });
    await save('quote', 'sourceQuote', 'sourceJob', 'quote',
      { opportunityId: 'sourceJob', clientId: 'sourceClient', version: 10, state: 'Accepted', systemState: 'Accepted' });
  }

  it('pins the one accepted version to the partial run and gives usable filters without touching labor', async () => {
    await archive();
    await db.insert(timeEntries).values([shift('A', '10:00', '11:00', '[installation]')]);
    for (const changeType of ['Added', 'Removed']) {
      const sealed = seal({ id: changeType, projectId: 'sourceJob', state: 'Accepted',
        items: [{ id: 7, changeType, quantity: 1, unitLaborTime: 3600 }] });
      await db.execute(sql`insert into core.dt_sync_records(run_id,kind,source_id,parent_id,sealed)
        values (2,'changeOrder',${changeType},'sourceJob',${sealed})`);
    }
    const ordinary = (await owner.post(url).send({ jobId }).expect(200)).body.result;
    expect(JSON.stringify(ordinary)).not.toMatch(/sourceJob|sourceQuote|sourceRefs|secret/);
    expect(ordinary.items[0]).toMatchObject({ quotedHours: 4, linkedPersonHours: 1, proposalUnit: 'unknown',
      varianceHours: null, approvedChangeHours: null });
    const scopes = ['crm','proposals','projects','inventory','purchasing','balances','service','timeclock'].map(m => m + ':write');
    const token = (await owner.post('/api/admin/tokens').send({ userId: adminId, name: 'Full', scopes }).expect(201)).body.token;
    const response = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).expect(200);
    const { sourceRefs, ...report } = JSON.parse(response.body.result.content[0].text);
    expect(report).toEqual(ordinary);
    expect(sourceRefs).toEqual({
      runId: 2, runStatus: 'partial', state: 'matched',
      project: { kind: 'project', sourceId: 'sourceJob', runId: 2 },
      quote: { kind: 'quote', sourceId: 'sourceQuote', parentId: 'sourceJob', runId: 2 },
      changes: { kind: 'changeOrder', parentId: 'sourceJob', runId: 2 },
    });
    const lookup = async (input: object) => (await owner.post('/api/agent/tools/dtools_labor_records').send(input).expect(200)).body.result;
    expect(await lookup(sourceRefs.quote)).toMatchObject({ total: 1, rows: [{ version: 10, accepted: true }] });
    expect(await lookup(sourceRefs.project)).toMatchObject({ total: 1, rows: [{ key: 'sourceJob' }] });
    expect(await lookup(sourceRefs.changes)).toMatchObject({ total: 2, runId: 2, runStatus: 'partial' });
    await db.execute(sql`insert into core.dt_sync_runs(actor,status) values ('newer','complete')`);
    expect(await source()).toEqual({ ...held, runId: 3, runStatus: 'complete' });
    await owner.post('/api/agent/tools/dtools_labor_records').send(sourceRefs.quote).expect(409);
  });

  it('holds native, missing, damaged and conflicting records even if the local quote looks accepted', async () => {
    expect(await source()).toEqual(held);
    await archive();
    expect(await source()).toMatchObject({ state: 'matched' });
    const replace = async (kind: string, key: string, data: object) =>
      db.execute(sql`update core.dt_sync_records set sealed=${seal({ id: key, ...data })} where kind=${kind} and source_id=${key}`);
    await replace('quote', 'prior', { state: 'Approved' });
    expect(await source()).toEqual(held);
    await replace('quote', 'prior', { state: 'Declined' });
    for (const data of [{ id: 'wrong' }, { opportunityId: 'wrong' }, { projectId: 'wrong' }, { clientId: 'wrong' }, { systemState: 'Open' }]) {
      await replace('quote', 'sourceQuote', { state: 'Accepted', ...data });
      expect(await source()).toEqual(held);
    }
    await replace('quote', 'sourceQuote', { state: 'Accepted' });
    expect(await source()).toMatchObject({ state: 'matched' });
    await db.execute(sql`update core.dt_sync_records set outcome='review' where kind='project'`);
    expect(await source()).toEqual(held);
    await db.execute(sql`update core.dt_sync_records set outcome='updated',parent_id='other' where kind='project'`);
    expect(await source()).toEqual(held);
    await db.execute(sql`update core.dt_sync_records set parent_id='sourceClient', sealed='broken' where kind='project'`);
    expect(await source()).toEqual(held);
  });

  it('refuses ambiguous local acceptance, stale client links, wrong project keys and incomplete directories', async () => {
    await archive();
    await db.execute(sql`insert into proposals.quotes (id,tenant_id,opportunity_id,number,version,status,expires_on,content,total_cents,rev,created_at,updated_at,source,dtools_id)
      values ('second','protech','opp','Second',2,'accepted','','{}',0,1,'now','now','dtools','prior')`);
    expect(await source()).toEqual(held);
    await db.execute(sql`update proposals.quotes set status='open' where id='second'`);
    await db.execute(sql`update proposals.clients set customer_id=null`);
    expect(await source()).toEqual(held);
    await db.execute(sql`update proposals.clients set customer_id=${customerId}`);
    await db.execute(sql`update core.projects set dtools_id='sameNameElsewhere'`);
    expect(await source()).toEqual(held);
    await db.execute(sql`update core.projects set dtools_id='sourceJob'`);
    await db.execute(sql`update proposals.dt_history set published=false where kind='opportunity'`);
    expect(await source()).toEqual(held);
    await db.execute(sql`update proposals.dt_history set published=true`);
    expect(await source()).toMatchObject({ state: 'matched' });
    await db.execute(sql`delete from core.dt_sync_records where source_id='prior'`);
    expect(await source()).toEqual(held);
  });

  it('never crosses a tenant boundary or substitutes an unverified client or incomplete job', async () => {
    await archive();
    await db.execute(sql`update core.dt_sync_records set outcome='review' where kind='client'`);
    expect(await source()).toEqual(held);
    await db.execute(sql`update core.dt_sync_records set outcome='updated' where kind='client'`);
    await db.execute(sql`update core.projects set status='active', completed_at=null`);
    expect((await owner.post(url).send(args).expect(200)).body.result)
      .toEqual({ total: 0, nextOffset: null, items: [], sourceRefs: held });
    await db.execute(sql`update core.projects set status='completed', completed_at='2026-12-11T02:00Z'`);
    expect(await source()).toMatchObject({ state: 'matched' });
    await db.execute(sql`insert into proposals.tenants (id,name,company,created_at,updated_at) values ('other','Other','{}','now','now')`);
    await db.execute(sql`insert into proposals.clients (id,tenant_id,name,customer_id,rev,created_at,updated_at)
      values ('c2','other','Test',${customerId},1,'now','now')`);
    await db.execute(sql`insert into proposals.opportunities (id,tenant_id,client_id,name,stage,rev,created_at,updated_at,core_project_id,source,dtools_id)
      values ('o2','other','c2','Test','won',1,'now','now',${jobId},'dtools','sourceJob')`);
    await db.execute(sql`insert into proposals.quotes (id,tenant_id,opportunity_id,number,version,status,expires_on,content,total_cents,rev,created_at,updated_at,source,dtools_id)
      values ('q2','other','o2','Test',1,'accepted','','{}',0,1,'now','now','dtools','sourceQuote')`);
    expect(await source()).toEqual(held);
  });
});

it('retains PM visits, drive and other linked time without treating them as crew coverage', async () => {
  await attach();
  await db.insert(timeEntries).values([
    shift('A', '10:00', '11:00', '[PM] first stop'),
    shift('A', '11:00', '11:30', '[installation]', 'drive'),
    { ...shift('A', '11:30', '12:00', '', 'drive'), projectId: null },
    shift('A', '12:00', '13:00', '[project management] second stop'),
    shift('A', '13:00', '13:30', '[installation]', 'service-call'),
    shift('B', '14:00', '16:00', '[programming]', 'remote'),
  ]);
  const partial = await read();
  expect(partial).toMatchObject({
    linkedPersonHours: 5, personHours: 4, pmPersonHours: 2, byWorkType: { pm: 2 },
    drivePersonHours: 0.5, otherPersonHours: 0.5, onSiteHours: 2, remoteHours: 2,
    installationCrewHours: null, installationPersonHours: null, originalHours: null, varianceHours: null,
  });
  expect(partial.issues.join(' ')).toMatch(/No tagged on-site/);
  await db.insert(timeEntries).values([shift('A', '14:00', '16:00', '[installation]')]);
  expect(await read()).toMatchObject({
    installationCrewHours: 2, installationPersonHours: 2, originalHours: 4, varianceHours: 0, issues: [],
  });
});

it('keeps usable time visible when a later note contradicts a label or a shared break has no timestamps', async () => {
  await attach();
  await db.insert(timeEntries).values([
    shift('A', '10:00', '11:00', '[installation] ' + 'private'.repeat(12) + '\n[pm]'),
    { ...shift('A', '11:00', '13:30', '[installation]'), breakMinutes: 30 },
    shift('B', '11:00', '13:00', '[prewire]'),
    shift('C', '14:00', '16:00', '[programming]', 'remote'),
  ]);
  const row = await read();
  expect(row).toMatchObject({
    personHours: 7, linkedPersonHours: 7, unclassifiedHours: 1, pmPersonHours: null,
    installationPersonHours: 4, installationCrewHours: null, originalHours: null, varianceHours: null,
  });
  expect(row.issues.join(' ')).toMatch(/ambiguous/);
  expect(row.issues.join(' ')).toMatch(/Break timing/);
  expect(JSON.stringify(row)).not.toContain('private');
});

it('shows the accepted total but holds unit comparisons for legacy or unknown labor', async () => {
  await attach();
  await db.insert(timeEntries).values([
    shift('A', '10:00', '12:00', '[installation]'),
    shift('B', '10:00', '12:00', '[programming]'),
  ]);
  await db.execute(sql`update proposals.quotes set source='dtools'`);
  const unknown = { quotedHours: 4, proposalUnit: 'unknown', quotedCrewHours: null, quotedProgrammingHours: null, varianceHours: null };
  expect(await read()).toMatchObject(unknown);
  await db.execute(sql`update proposals.quotes set source='native',
    content=jsonb_set(content::jsonb, '{lines,1,laborType}', '"Per technician"')::text`);
  const row = await read();
  expect(row).toMatchObject(unknown);
  expect(row.issues.join(' ')).toMatch(/unit/);
});

it('splits one paid lunch over a job switch and merges only the remaining active crew intervals', async () => {
  await attach();
  const other = randomUUID();
  await db.insert(projects).values({
    id: other, name: 'Other stop', status: 'completed', customerId,
    createdAt: at('09:00'), completedAt: at('23:00'),
  });
  await db.insert(clockJobs).values({ id: 'second', coreProjectId: other, name: 'Next stop' });
  await db.insert(timeEntries).values([
    shift('A', '16:00', '18:00', '[installation]'),
    { ...shift('A', '18:00', '19:00', '[installation]'), projectId: 'second' },
    shift('B', '17:00', '18:00', '[installation]'),
    shift('C', '16:00', '18:30', '[programming]', 'remote'),
  ]);
  // Eastern times. B keeps the first job active during A's last ten minutes.
  await db.execute(sql`update timeclock.paid_lunches set start_time='12:50', minutes=20 where worker_id='A'`);
  await db.execute(sql`update timeclock.paid_lunches set start_time='12:00', minutes=30 where worker_id='C'`);
  const rows = (await fieldReconciliation(db)).items;
  expect(rows.find(row => row.jobId === jobId)).toMatchObject({
    linkedPersonHours: 5.5, personHours: 5.5, paidLunchHours: 0.67, missingLunchEntries: 0,
    installationPersonHours: 3, handsOnPersonHours: 2.83, installationCrewHours: 2,
    byWorkType: { programming: 2.5 }, programmingHours: 2, originalHours: 4, varianceHours: 0,
  });
  expect(rows.find(row => row.jobId === other)).toMatchObject({
    linkedPersonHours: 1, paidLunchHours: 0.17, installationPersonHours: 1,
    handsOnPersonHours: 0.83, installationCrewHours: 0.83, onSiteHours: 1,
  });
});

it('rechecks corrected lunch coverage across the whole day without changing paid or archived hours', async () => {
  await attach();
  const stop = randomUUID();
  await db.insert(projects).values({ id: stop, status: 'active', name: 'Other property', customerId });
  await db.insert(clockJobs).values({ id: 'other', coreProjectId: stop, name: 'Other stop' });
  await db.insert(timeEntries).values([
    shift('A', '15:00', '17:00', '[installation]'),
    { ...shift('A', '17:00', '18:00', '[programming]'), projectId: 'other' },
    shift('B', '15:00', '17:00', '[programming]'),
  ]);
  await db.execute(sql`update timeclock.paid_lunches set start_time='11:50', minutes=20 where worker_id='A'`);
  const exact = async () => (await fieldReconciliation(db, 1, 0, jobId)).items[0]!;
  const baseline = await exact();
  expect(baseline).toMatchObject({ linkedPersonHours: 4, employeePersonHours: 4, paidLunchHours: 0.17,
    disputedLunchEntries: 0, handsOnPersonHours: 1.83, programmingHours: 2, varianceHours: -0.17 });
  // Only a punch on a different project changes. All time on this job stays put.
  for (const corrected of ['17:05', '16:55']) {
    await db.execute(sql`update timeclock.time_entries set clock_in_time=${at(corrected)} where project_id='other'`);
    const before = (await db.execute(sql`select * from timeclock.time_entries order by id`)).rows;
    const report = await exact();
    if (corrected === '17:05') {
      expect(report).toMatchObject({ linkedPersonHours: 4, employeePersonHours: 4, installationPersonHours: 2,
        paidLunchHours: null, disputedLunchEntries: 1, missingLunchEntries: 0, ambiguousLunchEntries: 0,
        handsOnPersonHours: null, installationCrewHours: null, programmingHours: 2, originalHours: null, varianceHours: null });
      expect(report.issues.join(' ')).toMatch(/saved paid lunch/);
      expect(await read()).toEqual(report);
    } else expect(report.issues.join(' ')).toMatch(/Overlapping/);
    expect(JSON.stringify(report)).not.toMatch(/lunchSpans|Other property|Other stop/);
    expect((await db.execute(sql`select * from timeclock.time_entries order by id`)).rows).toEqual(before);
  }
  // A legitimate switch to an unlinked drive still covers the rest of lunch.
  await db.execute(sql`update timeclock.time_entries set clock_in_time=${at('17:00')}, project_id=null,
    location_type='drive' where project_id='other'`);
  expect(await exact()).toEqual(baseline);
});

it('does not count a saved lunch that now falls entirely in a gap, even when another employee covers it', async () => {
  await attach();
  await db.insert(timeEntries).values([
    shift('A', '16:00', '17:00', '[programming]'),
    shift('A', '17:30', '18:30', '[programming]'),
    shift('B', '16:00', '18:00', '[installation]'),
  ]);
  await db.execute(sql`update timeclock.paid_lunches set start_time='12:00', minutes=20 where worker_id='A'`);
  expect(await read()).toMatchObject({ linkedPersonHours: 4, disputedLunchEntries: 2, programmingHours: null,
    paidLunchHours: null, handsOnPersonHours: 2, originalHours: null, varianceHours: null });
  await db.execute(sql`update timeclock.paid_lunches set start_time=null, minutes=0 where worker_id='A'`);
  expect(await read()).toMatchObject({ paidLunchHours: 0, disputedLunchEntries: 0, varianceHours: 0 });
});

it('distinguishes unanswered lunch from no lunch and withholds ambiguous unpaid break deductions', async () => {
  await attach();
  await db.insert(timeEntries).values([
    { ...shift('A', '16:00', '18:15', '[installation]'), breakMinutes: 15 },
    shift('B', '16:00', '18:00', '[programming]'),
  ]);
  expect(await read()).toMatchObject({ paidLunchHours: 0, handsOnPersonHours: 2, varianceHours: 0 });
  await db.execute(sql`delete from timeclock.paid_lunches where worker_id='A'`);
  expect(await read()).toMatchObject({
    linkedPersonHours: 4, installationPersonHours: 2, paidLunchHours: null, missingLunchEntries: 1,
    handsOnPersonHours: null, installationCrewHours: null, originalHours: null, varianceHours: null,
  });
  await db.execute(sql`insert into timeclock.paid_lunches (worker_id,work_date,start_time,minutes)
    values ('A','2026-12-10','12:00',30)`);
  expect(await read()).toMatchObject({
    linkedPersonHours: 4, installationPersonHours: 2, paidLunchHours: 0.5, ambiguousLunchEntries: 1,
    handsOnPersonHours: null, installationCrewHours: null, originalHours: null, varianceHours: null,
  });
});

async function subcontractor() {
  await db.execute(sql`insert into timeclock.users (id, username, first_name, last_name, role, employment_type, login_enabled)
    values ('sub', 'sub', 'Private', 'Vendor', null, 'subcontractor', false)`);
}

function invoiced(start: string, end: string, label: string, minutes = 60) {
  const note = `[Invoice · ${label}] Private invoice · ${minutes} invoiced minutes`;
  return { ...shift('sub', start, end, note), isManual: true };
}

it('separates invoiced and estimated-boundary minutes from employee lunch, crew and site presence', async () => {
  await attach();
  await subcontractor();
  await db.insert(timeEntries).values([
    shift('A', '10:00', '12:00', '[installation]'),
    shift('B', '10:00', '12:00', '[programming]', 'remote'),
    invoiced('13:00', '14:00', 'Times on invoice'),
    invoiced('14:00', '15:00', 'Estimated from crew'),
    invoiced('15:00', '15:30', 'Estimated by admin', 30),
    invoiced('16:00', '17:00', 'Times on invoice', 75),
    shift('sub', '17:00', '17:30', '[installation]'),
  ]);
  const row = await read();
  expect(row).toMatchObject({
    linkedPersonHours: 6.5, employeePersonHours: 4, personHours: 4, installationPersonHours: 2,
    onSiteHours: 2, installationCrewHours: 2, handsOnPersonHours: 2, missingLunchEntries: 0,
    excludedEntries: 2, originalHours: null, varianceHours: null,
    subcontractor: {
      invoicedEntries: 3, invoicedPersonHours: 2.5, estimatedBoundaryEntries: 2, estimatedBoundaryPersonHours: 1.5,
      unsupportedEntries: 2, unsupportedTimedEntries: 2, unsupportedPersonHours: 1.5,
    },
  });
  expect(JSON.stringify(row)).not.toMatch(/Private|Vendor|13:00|subcontractor-invoice/);
});

it('never fills a missing employee visit from an invoice or double-counts conflicting imports', async () => {
  await subcontractor();
  const author = await createUser({ email: 'report@example.test', role: 'admin' });
  await db.insert(dailyReports).values({
    authorId: author.id, authorName: 'Test', jobId, reportDate: '2026-12-10',
    sections: { done: 'Visit', left: '', wentWell: '', didntGoWell: '', notes: '', changeOrders: '' },
  });
  await db.insert(timeEntries).values([
    invoiced('10:00', '11:00', 'Estimated from crew'),
    invoiced('11:00', '12:00', 'Times on invoice'),
    invoiced('11:30', '12:30', 'Estimated by admin'),
    { ...invoiced('13:00', '14:00', 'Times on invoice'), userId: 'A' },
    shift('missing-worker', '15:00', '16:00', '[installation]'),
  ]);
  const row = await read();
  expect(row).toMatchObject({
    linkedPersonHours: 1, employeePersonHours: null, personHours: null, installationPersonHours: null,
    paidLunchHours: null, missingLunchEntries: 0, unknownWorkerEntries: 2,
    installationCrewHours: null, onSiteHours: null, excludedEntries: 4, varianceHours: null,
    subcontractor: { invoicedEntries: 1, invoicedPersonHours: 1, unsupportedEntries: 2, unsupportedTimedEntries: 0, unsupportedPersonHours: null },
  });
  expect(row.issues.join(' ')).toMatch(/daily report/);
  expect(row.issues.join(' ')).toMatch(/Overlapping/);
  expect(row.issues.join(' ')).not.toMatch(/lunch/i);
});

it('checks Eastern project dates, completion status and the effective date of a signed change', async () => {
  await attach();
  await db.insert(timeEntries).values([
    shift('A', '10:00', '12:00', '[installation]'),
    shift('B', '10:00', '12:00', '[programming]', 'remote'),
    // 23:00 on the preceding Eastern day despite the matching UTC date.
    shift('C', '04:00', '04:45', '[installation]'),
  ]);
  const id = randomUUID();
  await db.execute(sql`insert into core.change_orders(id, job_id, seq, status, field)
    values(${id},${jobId},1,'sent','{"kind":"addition","minutes":60}'::jsonb)`);
  await db.insert(clientDocuments).values({
    jobId, customerId, kind: 'change_order', changeOrderId: id, refId: id, title: 'Addition',
    acceptedTotalCents: 20000, signedAt: at('04:00'), acceptedAt: at('04:00'),
  });
  const row = await read();
  expect(row).toMatchObject({ onSiteHours: 2, excludedEntries: 1, signedFieldHours: null, approvedChangeHours: null });
  expect(row.issues.join(' ')).toMatch(/outside project dates/);
  await db.execute(sql`update core.projects set status='active' where id=${jobId}`);
  expect((await read()).issues.join(' ')).toMatch(/completion status/);
});
