// Projects (the Replit materials checklist) inside ProTech OS: sign-in and roles, the main project/item
// flow through the app's own routes, and its tools on the one MCP endpoint as projects_*.
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { resetProjectsApp } from '../../server/projects';
import { app, createUser, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  resetProjectsApp(); // re-seed the app's dropdown options and feature switches
});

describe('Projects module', () => {
  it('follows the ProTech OS role levels', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' }); // projects: manage → app admin
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' }); // projects: view
    await createUser({ email: 'tech@example.com', role: 'technician' }); // projects: edit (Ben, Dec 9)

    expect((await request(app).get('/api/projects/projects')).status).toBe(401);
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get('/api/projects/projects')).status).toBe(200);
    expect((await tech.get('/api/projects/auth/user')).body.role).toBe('manager'); // edit → the app's Manager

    const pm = await loggedIn('pm@example.com');
    const created = await pm.post('/api/projects/projects').send({ name: 'Smith Residence', clientName: 'Jordan Smith', siteAddress: '12 Oak Lane' });
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    const va = await loggedIn('va@example.com');
    const list = await va.get('/api/projects/projects');
    expect(list.status).toBe(200);
    expect(list.body.map((p: { name: string }) => p.name)).toEqual(['Smith Residence']);
    expect((await va.post('/api/projects/projects').send({ name: 'Nope' })).status).toBe(403);
    expect((await va.patch(`/api/projects/projects/${id}`).send({ name: 'Renamed' })).status).toBe(403);

    // The app's own user admin is replaced by ProTech OS.
    expect((await pm.get('/api/projects/admin/users')).status).toBe(404);
  });

  it('adds and stages equipment items with the app’s own rules', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    const id = (await pm.post('/api/projects/projects').send({ name: 'Theater job' })).body.id as string;
    const options = await pm.get('/api/projects/dropdown-options');
    expect(options.status).toBe(200);
    expect(options.body.length).toBeGreaterThan(0); // seeded on start-up, as on Replit

    const item = await pm.post(`/api/projects/projects/${id}/items`).send({ itemName: 'Sonos Amp', qtyRequired: 2, system: 'Audio', location: 'Den' });
    expect(item.status).toBe(201);
    const items = await pm.get(`/api/projects/projects/${id}/items`);
    expect(items.body.map((i: { itemName: string }) => i.itemName)).toEqual(['Sonos Amp']);
    const project = await pm.get(`/api/projects/projects/${id}`);
    expect(project.body).toMatchObject({ name: 'Theater job', totalItems: 1 });

    const cross = await pm.raw.post(`/api/projects/projects/${id}/items`).set('Origin', 'https://evil.example').send({ itemName: 'X' });
    expect(cross.status).toBe(403);
  });

  it('offers the app’s tools as projects_* to bot tokens with the projects scope', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const bot = await createUser({ email: 'gavin@example.com', role: 'project_manager', name: 'Gavin' });
    const admin = await loggedIn('admin@example.com');
    const mint = async (scopes: string[]) => (await admin.post('/api/admin/tokens').send({ name: 'Gavin', userId: bot.id, scopes })).body.token as string;

    const reader = await mint(['projects:read']);
    const tools = (await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${reader}`)).body as Array<{ name: string }>;
    const names = tools.map((t) => t.name);
    expect(names).toContain('projects_list_projects');
    expect(names).toContain('projects_get_app_overview');
    expect(names).not.toContain('projects_create_project');
    expect(names.some((n) => /admin_users|user_role|user_status|delete_user/.test(n))).toBe(false);

    const writer = await mint(['projects:read', 'projects:write']);
    const made = await request(app).post('/api/agent/tools/projects_create_project').set('Authorization', `Bearer ${writer}`).send({ body: { name: 'Bot project' } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const listed = await request(app).post('/api/agent/tools/projects_list_projects').set('Authorization', `Bearer ${reader}`).send({});
    expect(listed.status).toBe(200);
    expect(listed.body.result.data.map((p: { name: string }) => p.name)).toEqual(['Bot project']);
  });
});
