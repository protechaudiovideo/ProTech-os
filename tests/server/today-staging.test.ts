import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { apiTokens, customers, projects, properties } from '@shared/schema/core';
import { jobLifecycle } from '@shared/schema/lifecycle';
import { items, projects as lists } from '@shared/schema/projects';
import { DEFAULT_SUNDRIES } from '@shared/lifecycle';
import { easternDate, type TodayView } from '@shared/today';
import { sha256 } from '../../server/lib/crypto';
import { loadMaterials, materialBasis } from '../../server/purchasing/fulfillment-data';
import { addDays } from '../../server/lifecycle/store';
import { visitStaging } from '../../server/today/sources';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const date = easternDate();
let pm: Awaited<ReturnType<typeof loggedIn>>;
let managerId: string;

beforeEach(async () => {
  await resetDb();
  const manager = await createUser({ email: 'manager@today.test', role: 'project_manager' });
  managerId = manager.id;
  pm = await loggedIn(manager.email);
});

async function schedule(name: string, list = true) {
  const [job] = await db.insert(projects).values({ name }).returning();
  const jobId = job!.id;
  await db.insert(jobLifecycle).values({ jobId, installStart: addDays(date, -2), installEnd: date });
  const [materials] = list ? await db.insert(lists).values({ name, coreProjectId: jobId }).returning() : [];
  return { jobId, projectId: materials?.id };
}

async function agentToday(userId: string, cards: string[], status = 200, scopes = ['core:read', 'projects:read', 'crm:read']) {
  const token = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({
    userId, name: 'Today', tokenHash: sha256(token), tokenPrefix: token.slice(0, 12), scopes,
  });
  return request(app).post('/api/agent/tools/core_today').set('Authorization', 'Bearer ' + token).send({ cards }).expect(status);
}

async function today() {
  const view: TodayView = (await pm.get('/api/today').expect(200)).body;
  const get = (id: string) => view.cards.find(c => c.id === id)!;
  const daily = get('jobs-today'), week = get('jobs-week'), risks = get('readiness');
  for (const card of [daily, week, risks]) expect(card.error).toBeFalsy();
  return {
    equipment: (id: string) => daily.items.find(i => i.id === 'equipment-' + id),
    weekly: (name: string) => week.items.find(i => i.title === name),
    risk: (id: string) => risks.items.find(i => i.id === id),
    week, risks,
  };
}

it('holds missing, empty and sundries-only lists without counting dropped, placeholder, returned or allowance rows', async () => {
  const missing = await schedule('No list', false);
  const empty = await schedule('Empty');
  const { jobId, projectId } = await schedule('Supplies');
  await db.insert(items).values([
    { projectId: projectId!, itemName: 'Fasteners', itemType: 'Sundries', qtyRequired: 1 },
    { projectId: projectId!, itemName: 'Extra Parts & Materials', qtyRequired: 1 },
    { projectId: projectId!, itemName: '[Add equipment]', qtyRequired: 1 },
    { projectId: projectId!, itemName: 'Unused', qtyRequired: 0 },
    { projectId: projectId!, itemName: 'Other', qtyRequired: 1, lastUpdatedStatus1: 'Returned' },
  ]);
  const t = await today();
  expect(t.equipment(missing.jobId)).toMatchObject({ subtitle: expect.stringContaining('No materials list'), tone: 'attention' });
  expect(t.weekly('No list')).toMatchObject({ badge: 'No list', tone: 'attention' });
  for (const id of [jobId, empty.jobId]) {
    expect(t.equipment(id)).toMatchObject({ tone: 'attention', subtitle: expect.stringContaining('quantities') });
    expect(t.risk(id)?.badge).toBe('Check list');
  }
  expect(t.risks.count).toBe(3);
  expect(t.week.summary).toBe('3 jobs to check');
});

it('shows a partial physical quantity despite a legacy full checkmark, including through read-only MCP', async () => {
  const { jobId, projectId } = await schedule('Speakers');
  const [part] = await db.insert(items).values({
    projectId: projectId!, itemName: 'Speaker', location: 'Hall', qtyRequired: 2, qtyStaged: 1,
    inBinReady: 'Yes', lastUpdatedStatus1: 'Van', costPerUnit: '591.27',
  }).returning();
  const read = async () => {
    const t = await today();
    expect(t.equipment(jobId)).toMatchObject({ subtitle: '1 item not staged yet', tone: 'attention' });
    expect(t.weekly('Speakers')).toMatchObject({ badge: '1 to stage', tone: 'attention' });
    expect(t.risk(jobId)?.badge).toBe('Not staged');
  };
  await read();
  await db.update(items).set({ qtyStaged: 2 }).where(eq(items.id, part!.id));
  const [m] = await loadMaterials(db, { projectId: projectId! });
  const [room] = (await db.execute<{ id: string }>(sql`
    insert into purchasing.room_requirements(project_id,item_id,room,phase,quantity,basis)
    values(${projectId},${part!.id},'Hall','install',2,${materialBasis(m!, null).fingerprint}) returning id`)).rows;
  await db.execute(sql`insert into purchasing.custody(requirement_id,quantity,state)
    values(${room!.id},1,'loaded'),(${room!.id},1,'usable')`);
  await read();
  const result = (await agentToday(managerId, ['jobs-today', 'jobs-week'])).body.result;
  expect(JSON.stringify(result)).toContain('1 item not staged yet');
  expect(JSON.stringify(result)).not.toMatch(/591\.27|unitCost|supplier|custody/i);

  await db.execute(sql`update purchasing.custody set state='staged' where requirement_id=${room!.id} and state='usable'`);
  const supplies = await today();
  expect(supplies.equipment(jobId)?.subtitle).toContain('van sundries');
  expect(supplies.risk(jobId)?.badge).toBe('Check sundries');
  const mark = { byId: managerId, byName: 'Manager', at: new Date().toISOString() };
  await db.update(jobLifecycle).set({ sundries: Object.fromEntries(DEFAULT_SUNDRIES.map(s => [s, mark])) })
    .where(eq(jobLifecycle.jobId, jobId));
  const ready = await today();
  expect(ready.equipment(jobId)).toMatchObject({ tone: 'good', subtitle: 'Equipment staged' });
  expect(ready.week.summary).toBe('Equipment staged for 1 job');
  expect(ready.risks.count).toBe(0);
  await db.execute(sql`update purchasing.room_requirements set bench_required=true where id=${room!.id}`);
  await read();
});

it('filters to the technician’s crew and unassigned work before taking the 50-job preview', async () => {
  const tech = await createUser({ email: 'tech@today.test', role: 'technician' });
  const worker = await loggedIn(tech.email);
  const earlier = await db.insert(projects).values(Array.from({ length: 50 }, (_, index) => ({
    name: 'Annex ' + index,
  }))).returning();
  const [stop, open] = await db.insert(projects).values([{ name: 'Theater' }, { name: 'Unassigned' }]).returning();
  await db.insert(jobLifecycle).values([
    ...earlier.map(p => ({ jobId: p.id, installStart: date, crewUserIds: [managerId] })),
    { jobId: stop!.id, installStart: date, crewUserIds: [managerId] },
    { jobId: open!.id, installStart: date, crewUserIds: [] },
  ]);
  // Today's room assignment supersedes the original installation crew.
  const visits = '/api/lifecycle/jobs/' + stop!.id + '/visits';
  const [room] = (await pm.get(visits).expect(200)).body.rooms;
  await pm.post(visits + '/plan').send({
    requestId: randomUUID(), roomKey: room.key, fingerprint: room.fingerprint,
    phase: 'initial', visitDate: date, crewUserIds: [tech.id], materials: [],
    noMaterialsReason: 'Walkthrough only', goal: 'Review the room', leaveWhen: 'Confirm the screen location',
  }).expect(200);

  const daily = (view: TodayView) => view.cards.find(c => c.id === 'jobs-today')!;
  const titles = (view: TodayView) => daily(view).items.filter(i => i.id.startsWith('job-')).map(i => i.title);
  const mine: TodayView = (await worker.get('/api/today').expect(200)).body;
  expect(titles(mine)).toEqual(['Theater', 'Unassigned']);
  expect(daily(mine).items).toContainEqual(expect.objectContaining({ href: '/projects/' + stop!.id + '?tab=readiness' }));
  const manager: TodayView = (await pm.get('/api/today').expect(200)).body;
  expect(titles(manager).sort()).toEqual(earlier.map(j => j.name).sort());
  expect(manager.cards.find(c => c.id === 'jobs-week')?.count).toBe(50);

  const agent = (await agentToday(tech.id, ['jobs-today'])).body.result;
  expect(daily(agent)).toEqual(daily(mine));
  await agentToday(tech.id, ['jobs-week'], 403);
  await agentToday(tech.id, ['jobs-today'], 403, ['core:read', 'projects:read']);

  // Confirmed attendance wins over a scheduled visit after a crew handoff.
  await pm.put('/api/lifecycle/jobs/' + stop!.id + '/daily-reports/lead').send({
    date, revision: 0, leadId: managerId, attendeeIds: [managerId],
  }).expect(200);
  expect(titles((await worker.get('/api/today').expect(200)).body)).toEqual(['Unassigned']);
});

it('uses only the current installation site in Today, My Day and scoped agent results', async () => {
  const tech = await createUser({ email: 'field@today.test', role: 'technician' });
  const worker = await loggedIn(tech.email);
  const [client, other] = await db.insert(customers).values([{ displayName: 'Fixture' }, { displayName: 'Other' }]).returning();
  const [chosen, foreign] = await db.insert(properties).values([
    { customerId: client!.id, address1: '24 Birch Lane', address2: 'Unit 2', city: 'Wayne', state: 'PA', postalCode: '19087' },
    { customerId: other!.id, address1: 'Wrong customer' },
    { customerId: client!.id, address1: 'Billing only', isBilling: true },
  ]).returning();
  const [job] = await db.insert(projects).values({ customerId: client!.id, name: 'Theater' }).returning();
  const jobId = job!.id;
  await db.insert(jobLifecycle).values({ jobId, installStart: date, crewUserIds: [tech.id] });
  await db.insert(lists).values({ name: 'Materials', coreProjectId: jobId, siteAddress: 'Legacy list address' });
  const target = '/projects/' + jobId;
  const day = async () => (await worker.get('/api/lifecycle/my-day').expect(200)).body.jobs[0];
  const held = async () => {
    const mine = await day();
    expect(mine).toMatchObject({ address: null, mapsUrl: null, siteReview: { href: target + '?tab=readiness' } });
    const manager: TodayView = (await pm.get('/api/today').expect(200)).body;
    const jobs = manager.cards.find(c => c.id === 'jobs-today')!;
    expect(jobs.items.find(i => i.id === 'site-' + jobId)?.href).toBe(target + '?tab=documents');
    expect(manager.cards.find(c => c.id === 'jobs-week')?.items[0]?.href).toBe(target + '?tab=documents');
    const scoped = (await agentToday(managerId, ['jobs-today'])).body.result.cards[0].items;
    expect(scoped).toContainEqual(expect.objectContaining({ id: 'site-' + jobId, href: target + '?tab=readiness' }));
    const agent = (await agentToday(tech.id, ['jobs-today'])).body.result;
    expect(agent.cards[0].items).toContainEqual(expect.objectContaining({ id: 'site-' + jobId, href: mine.siteReview.href }));
    expect(JSON.stringify([mine, jobs, scoped, agent])).not.toMatch(/Billing only|Wrong customer|Legacy list address|Birch Lane|google.com/);
  };
  await held();
  await db.update(projects).set({ propertyId: foreign!.id }).where(eq(projects.id, jobId));
  await held();
  await db.update(projects).set({ propertyId: chosen!.id }).where(eq(projects.id, jobId));
  const mine = await day();
  expect(mine).toMatchObject({ address: '24 Birch Lane, Unit 2, Wayne, PA 19087', siteReview: null });
  expect(new URL(mine.mapsUrl).searchParams.get('query')).toBe(mine.address);
  const agent = (await agentToday(tech.id, ['jobs-today'])).body.result;
  expect(agent.cards[0].items).toContainEqual(expect.objectContaining({ id: 'map-' + jobId, href: mine.mapsUrl }));
  expect((await today()).weekly('Theater')?.href).toBe(target);
});

it('requires a released visit with a reason before treating an empty plan as intentional', () => {
  const visit = { plan: { noMaterialsReason: 'Site survey only' }, dispatched: false, materials: [] };
  expect(visitStaging([]).issue).toBeTruthy();
  expect(visitStaging([visit]).exempt).toBeFalsy();
  expect(visitStaging([{ ...visit, dispatched: true }]).exempt).toBe(true);
  expect(visitStaging([{ ...visit, dispatched: true, plan: { noMaterialsReason: '' } }]).issue).toBeTruthy();
  const short = { needed: 2, staged: 1, installed: 0, hold: 'Finish staging for this room.' };
  expect(visitStaging([{ ...visit, dispatched: true }, { ...visit, materials: [short] }])).toMatchObject({ pending: 1 });
});
