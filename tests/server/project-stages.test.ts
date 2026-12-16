// Project stages as in D-Tools (Ben, Dec 13): the projects list sorts and filters by Deposit Paid … Completed, a job
// D-Tools has moved on shows the steps up to there as done, and a project manager moves a job's stage.
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { customers, projects } from '@shared/schema';
import { projectStageOrder } from '@shared/project-stages';
import { createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); });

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
