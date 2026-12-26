import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { projects } from '@shared/schema';
import { projects as links, timeEntries, appSettings } from '@shared/schema/timeclock';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { jobCrewTime } from '../../server/money/crew-time';

const name = 'money_job_crew_time';
const url = '/api/agent/tools/' + name;
const jobId = randomUUID();
const day = '2026-02-10T';
const at = (time: string) => new Date((time.includes('T') ? time : day + time) + 'Z');
const shift = (person: string, start: string, end: string | null, extra: Partial<typeof timeEntries.$inferInsert> = {}) => ({
  userId: 'private-' + person, projectId: 'primary', locationType: 'on-site',
  clockInTime: at(start), clockOutTime: end ? at(end) : null, notes: 'private note', address: 'private address', ...extra,
});

beforeEach(async () => {
  await resetDb();
  await db.insert(projects).values({
    id: jobId, name: 'private job', createdAt: at('2026-12-12T00:00'),
    dtoolsCreatedAt: at('2026-01-01T00:00'), completedAt: at('2026-12-11T00:00'),
  });
  await db.insert(links).values([
    { id: 'primary', name: 'private clock', coreProjectId: jobId },
    { id: 'old', name: 'private alias', coreProjectId: jobId, status: 'archived' },
    { id: jobId, name: 'private job', coreProjectId: null },
  ]);
});

it('merges aliases, gaps, adjacent and overlapping intervals with distinct concurrent workers', async () => {
  await db.insert(timeEntries).values([
    shift('a', '08:00', '11:00', { breakMinutes: 30 }),
    shift('a', '09:00', '10:00', { projectId: 'old' }),
    shift('b', '09:00', '12:00', { projectId: 'old' }),
    shift('c', '10:00', '11:00', { isManual: true }),
    shift('d', '10:30', '11:00', { id: 'edited' }),
    shift('a', '13:00', '14:00', { isManual: true }),
    shift('b', '14:00', '15:00'),
  ]);
  await db.insert(appSettings).values([
    { key: 'time-change-audit:corrupt', value: 'missing JSON' },
    { key: 'time-change-audit:1', value: JSON.stringify({ event: {
      timeEntryId: 'edited', action: 'updated', occurredAt: '2026-02-10T12:00:00Z', actor: { role: 'admin' },
    } }) },
    { key: 'time-change-audit:2', value: JSON.stringify({ event: {
      timeEntryId: 'edited', action: 'updated', occurredAt: '2026-02-10T10:00:00Z', actor: { role: 'technician' },
    } }) },
  ]);
  const result = await jobCrewTime(db, jobId);
  expect(result).toMatchObject({
    linkedProjects: 2, archivedLinks: 1, sameWorkerOverlapHours: 1,
    conflicts: { entries: 0, personHours: 0 },
    onSite: { valid: 7, auditEditedEntries: 1, outsideDates: 0, completedBreakMinutes: 30, sources: { clock: 4, manual: 2, admin_edit: 1 } },
    coverage: { hours: 6, one: 4, two: 1, threePlus: 1, personHours: 9.5 },
    clockOnly: { hours: 5, one: 3, two: 2, threePlus: 0, personHours: 7 },
    daily: [{ date: '2026-02-10', hours: 6, clockOnlyHours: 5 }],
  });
  expect(JSON.stringify(result)).not.toMatch(/private|address|salary|hourly|wage|cost|price|edited"/);
});

it('counts the union of overlapping outside activities per person without changing this job', async () => {
  await db.insert(timeEntries).values([
    shift('a', '08:00', '11:00'),
    shift('a', '09:00', '10:00', { projectId: 'old' }),
    shift('b', '08:00', '11:00'),
    // The second and third conflicts for a overlap each other and the alias.
    // The union for a is 08:00–08:15 and 08:30–10:00. Another hour belongs to b.
    shift('a', '07:00', '08:15', { projectId: null, locationType: 'drive' }),
    shift('a', '08:30', '09:30', { projectId: jobId }),
    shift('a', '09:15', '10:00', { projectId: 'unlinked', locationType: 'consultation' }),
    shift('b', '09:00', '10:00', { locationType: 'drive' }),
    shift('c', '08:00', '11:00', { projectId: jobId }),
  ]);
  const result = await jobCrewTime(db, jobId);
  expect(result).toMatchObject({
    onSite: { valid: 3 },
    coverage: { hours: 3, two: 3, personHours: 6 }, sameWorkerOverlapHours: 1,
    conflicts: { entries: 3, personHours: 2.75 },
  });
  expect(result.daily).toHaveLength(1);
  expect(JSON.stringify(result)).not.toMatch(/unlinked|private|09:15|09:30|user_id/);
  expect(JSON.stringify(result)).not.toContain(jobId);
});

it('ignores adjacent, open, invalid and unrelated shifts and skips invalid site sources', async () => {
  const elsewhere = { projectId: 'unlinked' };
  await db.insert(timeEntries).values([
    shift('a', '09:00', '13:00'),
    shift('a', '08:00', '09:00', elsewhere), shift('a', '13:00', '14:00', elsewhere),
    shift('a', '09:15', null, elsewhere), shift('a', '10:00', '09:30', elsewhere),
    shift('a', '09:15', '10:15', { ...elsewhere, breakStartTime: at('09:30') }),
    shift('a', '09:15', '10:15', { ...elsewhere, breakMinutes: 60 }),
    shift('a', '10:15', '11:15', { ...elsewhere, breakMinutes: -5 }),
    shift('a', '11:00', '11:00:08', elsewhere),
    shift('a', '11:00', '2026-02-11T12:00', elsewhere),
    shift('b', '10:00', '11:00', elsewhere),
    shift('b', '10:00', '10:01', { breakMinutes: 2 }),
  ]);
  expect(await jobCrewTime(db, jobId)).toMatchObject({
    coverage: { hours: 4 }, onSite: { valid: 1, invalid: 1 }, conflicts: { entries: 0, personHours: 0 },
  });
});

it('retains a conflict when the overlap rounds to zero hours', async () => {
  await db.insert(timeEntries).values([
    shift('a', '08:00', '09:00:01'),
    shift('a', '09:00', '09:10', { projectId: null, locationType: 'drive' }),
  ]);
  expect((await jobCrewTime(db, jobId)).conflicts).toEqual({ entries: 1, personHours: 0 });
});

it('counts audited edits independently of the latest source and never reports each edit as a separate entry', async () => {
  await db.insert(timeEntries).values([
    shift('a','08:00','09:00', { id:'reviewed' }),
    shift('b','08:00','09:00', { id:'manual', isManual:true }),
    shift('c','08:00','09:00', { id:'ordinary' }),
  ]);
  const audit = (timeEntryId:string, hour:number, role:string, action='updated') => ({
    key: 'time-change-audit:' + hour, value: JSON.stringify({ event:{
      timeEntryId, action, occurredAt:'2026-02-10T' + hour + ':00:00Z', actor:{ role },
    } }),
  });
  await db.insert(appSettings).values([
    audit('reviewed',11,'admin'), audit('reviewed',12,'technician'),
    audit('manual',13,'technician'), audit('ordinary',14,'technician','created'),
  ]);
  const result = await jobCrewTime(db, jobId);
  expect(result.onSite).toMatchObject({ auditEditedEntries:2, sources:{clock:2, manual:1, admin_edit:0} });
  expect(result.clockOnly?.personHours).toBe(2);
});

it('counts gaps in evidence without charging breaks, open clocks, service calls or invalid records as installation', async () => {
  await db.insert(timeEntries).values([
    shift('a', '10:00', '10:00'), shift('b', '10:00', '09:00'), shift('c', '10:00', null),
    shift('d', '10:00', '11:00', { breakStartTime: at('10:15') }),
    shift('e', '10:00', '11:00', { breakMinutes: 65 }),
    shift('f', '10:00', '11:00', { breakMinutes: -1 }),
    shift('g', '10:00', '11:00', { breakMinutes: 60 }),
    shift('h', '10:00', '2026-02-11T11:00'),
    shift('i', '10:00', '10:00:08'),
    shift('j', '10:00', '11:00', { locationType: 'drive' }),
    shift('j', '11:00', '12:00', { locationType: 'warehouse' }),
    shift('j', '12:00', '13:00', { locationType: 'remote' }),
    shift('j', '13:00', '14:00', { locationType: 'service-call' }),
    shift('j', '14:00', '15:00', { locationType: 'consultation' }),
    shift('k', '15:00', '16:00', { isManual: true, breakMinutes: 20 }),
    shift('m', '16:00', '17:00', { isManual: null, breakMinutes: null }),
  ]);
  expect(await jobCrewTime(db, jobId)).toMatchObject({
    onSite: { valid: 2, invalid: 8, open: 1, completedBreakMinutes: 20, missingBreakMinutes: 1,
      sources: { unknown: 1, manual: 1, clock: 0 } },
    excludedLocations: { other: 3, consultations: 1, serviceCalls: 1 },
    coverage: { hours: 2 }, clockOnly: null, daily: [{ date: '2026-02-10', hours: 2, clockOnlyHours: null }],
  });
});

it('splits at Eastern midnight across both clock changes without inventing or dropping an hour', async () => {
  await db.insert(timeEntries).values([
    shift('a', '2026-03-08T04:30', '2026-03-08T07:30'),
    shift('b', '2026-11-01T04:30', '2026-11-01T07:30'),
    shift('c', '2026-11-02T04:30', '2026-11-02T05:00'),
  ]);
  const result = await jobCrewTime(db, jobId);
  expect(result.coverage?.hours).toBe(6.5);
  expect(result.daily.map(d => [d.date, d.hours])).toEqual([
    ['2026-03-07', 0.5], ['2026-03-08', 2.5], ['2026-11-01', 3.5],
  ]);
});

it('flags shifts outside the source dates and never infers an unverified job from a matching name or ID', async () => {
  await db.insert(timeEntries).values([
    shift('a', '2025-12-22T09:00', '2025-12-22T10:00'),
    shift('b', '2026-12-21T10:00', '2026-12-21T11:00'),
    shift('c', '11:00', '12:00', { projectId: jobId }),
    shift('c', '12:00', '13:00', { projectId: null }),
    shift('d', '13:00', '14:00', { projectId: 'invalid-link' }),
  ]);
  expect(await jobCrewTime(db, jobId)).toMatchObject({
    onSite: { outsideDates: 2, valid: 2 }, coverage: { hours: 2 },
    daily: [{ date: '2025-12-22', outsideDates: true }, { date: '2026-12-21', outsideDates: true }],
  });
  await db.execute(sql`update timeclock.projects set core_project_id=null`);
  expect(await jobCrewTime(db, jobId)).toMatchObject({ linkedProjects: 0, coverage: null, clockOnly: null, daily: [] });
});

it('rounds only after merging real timestamps and counting duplicates once', async () => {
  const one = shift('a', '08:00:00.150', '08:20:00.150');
  await db.insert(timeEntries).values([
    one, { ...one, projectId: 'old' },
    shift('b', '2026-02-11T08:00:00.250', '2026-02-11T08:20:00.250'),
    shift('c', '2026-02-12T08:00:00.350', '2026-02-12T08:20:00.350'),
  ]);
  const result = await jobCrewTime(db, jobId);
  expect(result.coverage).toEqual({ hours: 1, one: 1, two: 0, threePlus: 0, personHours: 1 });
  expect(result.sameWorkerOverlapHours).toBe(0.33);
  expect(result.daily.map(d => d.hours)).toEqual([0.33, 0.33, 0.33]);
});

it('requires the existing labor scopes and role in discovery, MCP and API without changing payroll or budgets', async () => {
  const email = 'labor@example.test';
  const { id: userId } = await createUser({ email, role: 'admin' });
  const office = await loggedIn(email);
  await createUser({ email: 'tech@example.test', role: 'technician' });
  const tech = await loggedIn('tech@example.test');
  await tech.post(url).send({ jobId }).expect(403);
  await office.post(url).send({ jobId, includeRates: true }).expect(400);
  await office.post(url).send({ jobId: randomUUID() }).expect(404);
  const token = async (scopes: string[]) => 'Bearer ' +
    (await office.post('/api/admin/tokens').send({ name: 'Crew evidence test', userId, scopes }).expect(201)).body.token;
  const rpc = async (auth: string, method: string, params = {}) => (await request(app).post('/mcp')
    .set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
  const scopes = ['crm:read', 'projects:read', 'proposals:read', 'timeclock:read'];
  const granted = await token(scopes), limited = await token(scopes.slice(0, -1));
  const visible = async (auth: string) => (await rpc(auth, 'tools/list')).tools.map((tool: { name: string }) => tool.name);
  expect(await visible(limited)).not.toContain(name);
  expect(await visible(granted)).toContain(name);
  await request(app).post(url).set('Authorization', limited).send({ jobId }).expect(403);
  await db.insert(timeEntries).values([
    shift('a', '08:00', '11:00', { breakMinutes: 30 }), shift('b', '08:00', '11:00'),
    shift('c', '11:00', '12:00', { locationType: 'service-call' }),
    shift('a', '09:00', '10:12', { projectId: 'unlinked' }),
  ]);
  const previous = async () => (await office.post('/api/agent/tools/money_job_labor').send({ jobId }).expect(200)).body.result;
  const before = await previous();
  expect(before.actualHours).toBe(6.5);
  const read = await rpc(granted, 'tools/call', { name, arguments: { jobId } });
  const result = JSON.parse(read.content[0].text);
  expect(result).toMatchObject({ jobId, coverage: { hours: 3, two: 3, personHours: 6 }, onSite: { completedBreakMinutes: 30 } });
  expect(result.conflicts).toEqual({ entries:1, personHours:1.2 });
  expect(JSON.stringify(result)).not.toMatch(/unlinked|10:12|private|wage|rate|budget|notes|bill|price|expense|cost|salary|address/i);
  expect((await office.post(url).send({ jobId }).expect(200)).body.result).toEqual(result);
  expect(await previous()).toEqual(before);
  expect((await db.execute(sql`select 1 from core.job_budgets`)).rows).toEqual([]);
});
