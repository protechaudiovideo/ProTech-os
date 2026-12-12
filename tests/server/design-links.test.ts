// The one "Speaker & amp calculator" (plan 5.11, DES-003/004): a saved Origin or KGEAR design is attached to a job by
// the person who saved it (calculator "edit", signed in), as well as by admins and Customers managers; others cannot.
// The saved-design lists carry the job so the calculator can show it.
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { customers, projects as coreProjects } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

async function setup() {
  await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  await createUser({ email: 'pat@example.com', role: 'project_manager', name: 'Pat Manager' });
  const tech = await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  const [c] = await db.insert(customers).values({ displayName: 'Emil Smith', email: 'emil@example.com' }).returning();
  const [job] = await db.insert(coreProjects).values({ customerId: c!.id, name: 'Theater', number: 'P-68', dtoolsId: 'dt-68' }).returning();
  return {
    job: job!, tech,
    ben: await loggedIn('ben@example.com'), mike: await loggedIn('mike@example.com'), pat: await loggedIn('pat@example.com'), jules: await loggedIn('jules@example.com'),
  };
}

beforeEach(async () => {
  await resetDb();
});

describe('DES-003/004 saved designs attach to a job', () => {
  it('the owner of an Origin design (edit) links it to a job; another person cannot; the list shows the job', async () => {
    const { job, mike, pat, ben } = await setup();
    const saved = await mike.post('/api/origin/configs').send({ name: 'Theater speakers', config: { zones: [] } });
    expect(saved.status).toBe(201);
    const id = saved.body.id as number;

    expect((await mike.get(`/api/jobs/links/origin/${id}`)).body).toMatchObject({ coreProjectId: null, canEdit: true });
    expect((await pat.get(`/api/jobs/links/origin/${id}`)).body).toMatchObject({ canEdit: false });
    expect((await pat.put(`/api/jobs/links/origin/${id}`).send({ coreProjectId: job.id })).status).toBe(403);

    const put = await mike.put(`/api/jobs/links/origin/${id}`).send({ coreProjectId: job.id });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.job).toMatchObject({ id: job.id, name: 'Theater', customerName: 'Emil Smith' });

    const list = await mike.get('/api/origin/configs');
    expect(list.body[0]).toMatchObject({ id, coreProjectId: job.id, job: { id: job.id, name: 'Theater', customerName: 'Emil Smith' } });
    // The job's summary lists the design (the job hub's "Attached to this job").
    expect((await ben.get(`/api/jobs/${job.id}/summary`)).body.links.origin).toEqual([{ id: String(id), name: 'Theater speakers' }]);
    // An admin may still change anyone's design link.
    expect((await ben.put(`/api/jobs/links/origin/${id}`).send({ coreProjectId: null })).status).toBe(200);
    expect((await mike.get('/api/origin/configs')).body[0]).toMatchObject({ coreProjectId: null, job: null });
  });

  it('KGEAR: a technician (KGEAR edit) links their own design; Origin view cannot link; bot tokens cannot', async () => {
    const { job, jules, tech, ben, mike } = await setup();
    const saved = await jules.post('/api/kgear/projects').send({ name: 'Patio', data: { zones: [] } });
    expect(saved.status).toBe(200);
    const id = saved.body.project.id as number;
    expect((await jules.put(`/api/jobs/links/kgear/${id}`).send({ coreProjectId: job.id })).status).toBe(200);
    const list = await jules.get('/api/kgear/projects');
    expect(list.body.projects[0]).toMatchObject({ id, core_project_id: job.id, job: { name: 'Theater', customerName: 'Emil Smith' } });
    // Someone else's KGEAR design: no.
    expect((await mike.put(`/api/jobs/links/kgear/${id}`).send({ coreProjectId: null })).status).toBe(403);

    // Technicians have Origin "view": they cannot link an Origin design.
    const origin = await mike.post('/api/origin/configs').send({ name: 'Mike design', config: { zones: [] } });
    expect((await jules.put(`/api/jobs/links/origin/${origin.body.id}`).send({ coreProjectId: job.id })).status).toBe(403);

    // A bot token never changes links, even for the token user's own design.
    const t = await ben.post('/api/admin/tokens').send({ name: 'GrokBot', userId: tech.id, scopes: ['crm:read', 'kgear:read'] });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    const res = await request(app).put(`/api/jobs/links/kgear/${id}`).set('Authorization', `Bearer ${t.body.token}`).send({ coreProjectId: null });
    expect(res.status).toBe(403);
  });
});
