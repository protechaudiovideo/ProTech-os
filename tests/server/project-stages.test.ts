// Project stages as in D-Tools (Ben, Dec 13): the projects list sorts and filters by Deposit Paid … Completed, a job
// D-Tools has moved on shows the steps up to there as done, and a project manager moves a job's stage.
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { customers, projects, properties } from '@shared/schema';
import { projects as materials } from '@shared/schema/projects';
import { projectStageOrder } from '@shared/project-stages';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

beforeEach(async () => { await resetDb(); });

async function jobReader() {
  const token = await (await botTokens()).mint(['crm:read']);
  return async (args: object) => (await request(app).post('/api/agent/tools/crm_projects')
    .set('Authorization', 'Bearer ' + token).send(args).expect(200)).body.result;
}

async function setup() {
  await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  const [c] = await db.insert(customers).values({ displayName: 'Stage Customer', kind: 'residential' }).returning();
  const mk = (name: string, stage: string | null, status = 'active') => db.insert(projects).values({ customerId: c!.id, name, status, dtoolsStage: stage }).returning().then((r) => r[0]!);
  const jobs = {
    done: await mk('Done job', 'Completed', 'completed'), finishing: await mk('Finishing job', 'Finishing Touches'), prewire: await mk('Prewire job', 'Prewire'),
    deposit: await mk('Deposit job', 'Deposit Paid'), scheduled: await mk('Scheduled job', 'Project Scheduled'), none: await mk('No stage job', null),
  };
  return { jobs, ben: await loggedIn('ben@example.com'), mike: await loggedIn('mike@example.com'), jules: await loggedIn('jules@example.com') };
}

describe('project stages (D-Tools order)', () => {
  it('orders stages like D-Tools', () => {
    expect(['Completed', 'Prewire', 'Deposit Paid', 'Something else', 'Project Scheduled'].sort((a, b) => projectStageOrder(a) - projectStageOrder(b)))
      .toEqual(['Deposit Paid', 'Project Scheduled', 'Prewire', 'Completed', 'Something else']);
  });

  it('lists projects in stage order with counts, and filters by stage', async () => {
    const { ben } = await setup();
    const all = await ben.get('/api/crm/projects?status=all');
    expect(all.status).toBe(200);
    expect(all.body.items.map((p: { name: string }) => p.name)).toEqual(['Deposit job', 'Scheduled job', 'Prewire job', 'Finishing job', 'Done job', 'No stage job']);
    const counts = Object.fromEntries(all.body.stageCounts.map((c: { stage: string | null; n: number }) => [c.stage ?? '', c.n]));
    expect(counts).toMatchObject({ 'Deposit Paid': 1, Completed: 1, Prewire: 1, '': 1 });
    const prewire = await ben.get('/api/crm/projects?status=all&stage=prewire');
    expect(prewire.body.items.map((p: { name: string }) => p.name)).toEqual(['Prewire job']);
    expect((await ben.get('/api/crm/projects?status=all&stage=none')).body.items.map((p: { name: string }) => p.name)).toEqual(['No stage job']);
  });

  it('searches and displays only the property assigned to that client job across CRM, materials and tools', async () => {
    const { jobs, ben } = await setup();
    const read = await jobReader();
    const customerId = jobs.deposit.customerId!;
    const [other] = await db.insert(customers).values({ displayName: 'Other customer' }).returning();
    const [site, foreign] = await db.insert(properties).values([
      { customerId, address1: '15 Oak St', address2: 'Unit 5', city: 'Wayne', state: 'PA', postalCode: '19087' },
      { customerId: other!.id, address1: '99 Other St' },
      { customerId, address1: '31 Billing St', isBilling: true },
    ]).returning();
    await db.update(projects).set({ propertyId: site!.id }).where(eq(projects.id, jobs.deposit.id));
    await db.update(projects).set({ propertyId: foreign!.id }).where(eq(projects.id, jobs.prewire.id));
    await db.insert(materials).values({ name: 'AV work', coreProjectId: jobs.deposit.id, clientName: 'Old billing name', siteAddress: 'Old list text' });

    const linked = { id: jobs.deposit.id, customerName: 'Stage Customer', siteAddress: '15 Oak St, Unit 5, Wayne, PA 19087' };
    const list = (await ben.get('/api/crm/projects').query({ q: 'unit 5' }).expect(200)).body;
    expect(list).toMatchObject({ total: 1, items: [linked], stageCounts: [{ stage: 'Deposit Paid', n: 1 }] });
    expect((await ben.get('/api/crm/projects/' + linked.id).expect(200)).body).toMatchObject(linked);
    expect((await read({ query: '15 oak' })).items).toMatchObject([linked]);
    expect((await read({ query: 'Other St' })).items).toEqual([]);
    expect((await read({ query: 'Billing St' })).items).toEqual([]);
    expect((await read({ id: jobs.prewire.id })).items[0].siteAddress).toBeNull();
    expect((await read({ id: jobs.finishing.id })).items[0].siteAddress).toBeNull();
    const dashboard = (await ben.get('/api/projects/projects').expect(200)).body;
    expect(dashboard).toMatchObject([{
      displayClientName: linked.customerName, displaySiteAddress: linked.siteAddress,
      clientName: 'Old billing name', siteAddress: 'Old list text',
    }]);
  });

  it('ranks exact job numbers, names and customers before pagination, preserving filters and price permissions', async () => {
    const { jobs, ben, jules } = await setup();
    const read = await jobReader();
    const [customer] = await db.insert(customers).values({ displayName: 'Theater' }).returning();
    const old = { customerId: jobs.done.customerId, dtoolsStage: 'Completed', priceCents: 450000, createdAt: new Date('2024-01-01') };
    const exact = await db.insert(projects).values([
      { ...old, number: 'THEATER', name: 'Media room' },
      { ...old, number: 'P-2001', name: 'Theater' },
      { ...old, customerId: customer!.id, name: 'Lighting' },
    ]).returning({ id: projects.id });
    // More partial matches than a complete page, all tied within a higher stage.
    const newer = await db.insert(projects).values(Array.from({ length: 55 }, (_, index) => ({
      customerId: old.customerId, name: 'Theater installation ' + index, dtoolsStage: 'Deposit Paid', createdAt: new Date('2025-01-01'),
    }))).returning({ id: projects.id });
    const ids = (rows: { id: string }[]) => rows.map(row => row.id);
    const expected = [...ids(exact), ...ids(newer).sort()];
    const q = '  theATER  ';
    const first = (await ben.get('/api/crm/projects').query({ q, status: 'all' }).expect(200)).body;
    const second = (await ben.get('/api/crm/projects').query({ q, status: 'all', page: 2 }).expect(200)).body;
    expect(first.total).toBe(58);
    expect(first.items).toHaveLength(50);
    expect([...ids(first.items), ...ids(second.items)]).toEqual(expected);
    expect(first.items[0].priceCents).toBe(old.priceCents);
    const filtered = (await jules.get('/api/crm/projects').query({ q, stage: 'completed' }).expect(200)).body;
    expect(ids(filtered.items)).toEqual(ids(exact));
    expect(filtered.stageCounts).toContainEqual({ stage: 'Deposit Paid', n: 55 });
    expect(filtered.items.every((row: { priceCents: number | null }) => row.priceCents === null)).toBe(true);

    const head = await read({ query: q, limit: 2 });
    expect(head.nextOffset).toBe(2);
    expect(head.items[0]).not.toHaveProperty('priceCents');
    const rest = await read({ query: q, offset: head.nextOffset, limit: 100 });
    expect([...ids(head.items), ...ids(rest.items)]).toEqual(expected);
    expect(rest.nextOffset).toBeNull();
  });

  it('keeps wildcard characters literal and archived jobs subject to the requested status', async () => {
    const { jobs, mike } = await setup();
    const read = await jobReader();
    const customerId = jobs.done.customerId;
    const query = 'P%_\\21';
    const [active, archived] = await db.insert(projects).values([
      { customerId, name: 'Patio', number: query },
      { customerId, name: query, status: 'archived' },
      { customerId, name: 'Pother_\\21' },
      { customerId, name: 'P%x\\21' },
      { customerId, name: 'P%_21' },
    ]).returning({ id: projects.id });
    const current = await mike.get('/api/crm/projects').query({ q: query }).expect(200);
    expect(current.body.items).toMatchObject([active]);
    const all = await mike.get('/api/crm/projects').query({ q: query, status: 'all' }).expect(200);
    expect(all.body.items).toMatchObject([active, archived]);
    expect((await read({ query })).items).toMatchObject([active, archived]);
    expect((await read({ query, status: 'archived' })).items).toMatchObject([archived]);
  });

  it('shows the steps up to the project stage as done', async () => {
    const { jobs, ben } = await setup();
    const done = (await ben.get(`/api/lifecycle/jobs/${jobs.done.id}`)).body;
    expect(done.projectStage).toBe('Completed');
    expect(done.current?.key).toBe('service');
    const finishing = (await ben.get(`/api/lifecycle/jobs/${jobs.finishing.id}`)).body;
    expect(finishing.current?.key).toBe('punch_list');
    expect(finishing.stages.find((s: { key: string }) => s.key === 'installing')).toMatchObject({ done: true, detail: 'Project stage: Finishing Touches' });
  });

  it('a project manager moves the stage; a technician cannot', async () => {
    const { jobs, mike, jules } = await setup();
    expect((await jules.put(`/api/lifecycle/jobs/${jobs.deposit.id}/project-stage`).send({ stage: 'Prewire' })).status).toBe(403);
    expect((await mike.put(`/api/lifecycle/jobs/${jobs.deposit.id}/project-stage`).send({ stage: 'Nonsense' })).status).toBe(400);
    const res = await mike.put(`/api/lifecycle/jobs/${jobs.deposit.id}/project-stage`).send({ stage: 'Prewire' });
    expect(res.status).toBe(200);
    expect(res.body.projectStage).toBe('Prewire');
    const [row] = await db.select().from(projects).where(eq(projects.id, jobs.deposit.id));
    expect(row!.dtoolsStage).toBe('Prewire');
  });
});
