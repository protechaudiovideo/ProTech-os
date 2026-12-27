import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { customers, projects, changeOrders, changeOrderItems, clientDocuments, dailyReports } from '@shared/schema';
import { projects as clockJobs, timeEntries } from '@shared/schema/timeclock';
import { workType, withWorkType } from '@shared/timeclock/work-type';
import { fieldReconciliation } from '../../server/money/field-reconciliation';
import { workReview } from '../../server/timeclock/work-review';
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
  expect(await read()).toMatchObject({ approvedChangeHours: 1, additionHours: 1, originalHours: 4, varianceHours: 0 });
  const office = randomUUID();
  await db.insert(changeOrders).values({ id: office, jobId, seq: 2, status: 'sent' });
  await db.insert(changeOrderItems).values({ changeOrderId: office, jobId, kind: 'labor', description: 'Extra', technicians: 2, hours: 3, dedupeKey: 'extra', source: 'office' });
  await db.insert(clientDocuments).values({
    jobId, customerId, kind: 'change_order', changeOrderId: office, refId: office, title: 'Addition',
    acceptedTotalCents: 80000, signedAt: at('10:00'), acceptedAt: at('10:00'),
  });
  expect(await read()).toMatchObject({ signedFieldHours: 1, signedTechnicianHours: 6, approvedChangeHours: null });
});

it('withholds incomplete and conflicting shifts, missing time, ambiguous work and unlinked remote time', async () => {
  await attach();
  expect(await read()).toMatchObject({ varianceHours: null, onSiteHours: null, personHours: null });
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

it('tags only explicit work, retaining notes and keeping same-day suggestions separate', () => {
  expect(withWorkType('[programming] rack', 'training')).toBe('[training] rack');
  expect(withWorkType('[programming] rack', null)).toBe('rack');
  expect(workType('[installation] [programming]')).toBeNull();
  const entries = [
    shift('A', '10:00', '11:00', '[installation]'),
    { ...shift('A', '11:00', '12:00', 'Programming scenes', 'remote'), projectId: null },
    { ...shift('B', '11:00', '12:00', 'No programming', 'remote'), projectId: null },
  ];
  expect(workReview(entries)[1]).toMatchObject({ possibleProjectId: 'main', suggestedWorkType: 'programming', workType: null });
  expect(workReview(entries)[2]).toMatchObject({ possibleProjectId: null, suggestedWorkType: null });
  expect(workReview([...entries, { ...entries[0]!, projectId: 'other' }])[1]?.possibleProjectId).toBeNull();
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
  expect(JSON.stringify(result)).not.toContain('secret');
  expect((await fieldReconciliation(db, 1, 1)).items[0]?.jobName).toBe('Second');
  expect(await db.select().from(timeEntries)).toEqual(before);
});
