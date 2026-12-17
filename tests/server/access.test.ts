import { beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { MODULES } from '@shared/modules';
import { computeAccess } from '../../server/access/permissions';
import { authenticate } from '../../server/auth/authenticate';
import { requireModule } from '../../server/access/middleware';
import { errorHandler } from '../../server/lib/http';
import { agent, completeMfa, createUser, db, loggedIn, resetDb, roleId, TEST_PASSWORD } from './helpers';

beforeEach(resetDb);

describe('computeAccess', () => {
  it('gives admins manage on every module', () => {
    const a = computeAccess(true, [], [{ module: 'balances', level: 'none' }]);
    expect(MODULES.every((m) => a[m.key] === 'manage')).toBe(true);
  });

  it('uses the role level, and a per-user override wins over it', () => {
    const a = computeAccess(false, [{ module: 'projects', level: 'view' }, { module: 'inventory', level: 'edit' }], [{ module: 'projects', level: 'none' }]);
    expect(a.projects).toBe('none');
    expect(a.inventory).toBe('edit');
    expect(a.balances).toBe('none');
  });
});

describe('module list per role (Phase 1 exit check, server side)', () => {
  it('each built-in role sees exactly its modules', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    await createUser({ email: 'tech@example.com', role: 'technician' });
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
    const keys = async (email: string) => ((await (await loggedIn(email)).get('/api/modules')).body as Array<{ key: string }>).map((m) => m.key).sort();

    expect(await keys('admin@example.com')).toEqual(MODULES.map((m) => m.key).sort());
    const tech = await keys('tech@example.com');
    expect(tech).toContain('projects'); // Ben (Dec 9): technicians edit Projects, as they did in the Replit app
    expect(tech).not.toContain('sign');
    expect(tech).not.toContain('balances');
    expect(tech).toContain('timeclock');
    const va = await keys('va@example.com');
    expect(va).toContain('crm');
    expect(va).not.toContain('balances');
    expect(await keys('pm@example.com')).toContain('projects');
  });
});

describe('server-side checks', () => {
  // A stand-in module route protected the same way every module route will be.
  const probe = express();
  probe.use(authenticate(db));
  probe.get('/projects', requireModule('projects', 'view'), (_req, res) => void res.json({ ok: true }));
  probe.get('/sign', requireModule('sign', 'view'), (_req, res) => void res.json({ ok: true }));
  probe.post('/projects', requireModule('projects', 'edit'), (_req, res) => void res.json({ ok: true }));
  probe.use(errorHandler);

  async function cookieFor(email: string) {
    const a = agent();
    await a.post('/api/auth/login').send({ email, password: TEST_PASSWORD }).expect(200);
    return (await completeMfa(a)).split(';')[0]!;
  }

  it('refuses a module the role cannot open, even when the URL is typed directly', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const cookie = await cookieFor('tech@example.com');
    expect((await request(probe).get('/sign').set('Cookie', cookie)).status).toBe(403); // technicians have no Sign
  });

  it('separates view from edit', async () => {
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' }); // projects: view
    const cookie = await cookieFor('va@example.com');
    expect((await request(probe).get('/projects').set('Cookie', cookie)).status).toBe(200);
    expect((await request(probe).post('/projects').set('Cookie', cookie)).status).toBe(403);
  });

  it('requires a login', async () => {
    expect((await request(probe).get('/projects')).status).toBe(401);
  });

  it('non-admins cannot use admin routes', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    expect((await pm.get('/api/admin/users')).status).toBe(403);
    expect((await pm.post('/api/admin/roles').send({ name: 'Sneaky' })).status).toBe(403);
  });
});

describe('admin: roles and overrides', () => {
  let admin: Awaited<ReturnType<typeof loggedIn>>;
  beforeEach(async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    admin = await loggedIn('admin@example.com');
  });

  it('a per-user override changes what that user can open right away', async () => {
    const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
    const techAgent = await loggedIn('tech@example.com');
    expect((await admin.put(`/api/admin/users/${tech.id}/overrides`).send({ projects: 'view', inventory: 'none' })).status).toBe(200);
    const keys = ((await techAgent.get('/api/modules')).body as Array<{ key: string }>).map((m) => m.key);
    expect(keys).toContain('projects');
    expect(keys).not.toContain('inventory');
    // Clearing the override falls back to the role.
    await admin.put(`/api/admin/users/${tech.id}/overrides`).send({ inventory: null });
    expect(((await techAgent.get('/api/modules')).body as Array<{ key: string }>).map((m) => m.key)).toContain('inventory');
  });

  it('admins create a role, set its modules and assign it', async () => {
    const created = await admin.post('/api/admin/roles').send({ name: 'Warehouse' });
    expect(created.status).toBe(201);
    await admin.put(`/api/admin/roles/${created.body.id}/permissions`).send({ inventory: 'manage', protrack: 'edit' });
    const u = await createUser({ email: 'wh@example.com', role: 'technician' });
    await admin.patch(`/api/admin/users/${u.id}`).send({ roleId: created.body.id });
    const keys = ((await (await loggedIn('wh@example.com')).get('/api/modules')).body as Array<{ key: string }>).map((m) => m.key).sort();
    expect(keys).toEqual(['inventory', 'protrack']);
  });

  it('built-in roles cannot be deleted, and roles in use cannot either', async () => {
    const roles = (await admin.get('/api/admin/roles')).body as Array<{ id: string; key: string }>;
    const tech = roles.find((r) => r.key === 'technician')!;
    expect((await admin.delete(`/api/admin/roles/${tech.id}`)).status).toBe(400);
    const custom = await admin.post('/api/admin/roles').send({ name: 'Temp' });
    const u = await createUser({ email: 't@example.com', role: 'technician' });
    await admin.patch(`/api/admin/users/${u.id}`).send({ roleId: custom.body.id });
    expect((await admin.delete(`/api/admin/roles/${custom.body.id}`)).status).toBe(409);
  });

  it('the Admin role grid cannot be narrowed', async () => {
    const res = await admin.put(`/api/admin/roles/${await roleId('admin')}/permissions`).send({ balances: 'none' });
    expect(res.status).toBe(400);
  });

  it('keeps at least one active admin, and admins cannot demote themselves', async () => {
    const users = (await admin.get('/api/admin/users')).body as Array<{ id: string; email: string }>;
    const me = users.find((u) => u.email === 'admin@example.com')!;
    expect((await admin.patch(`/api/admin/users/${me.id}`).send({ isActive: false })).status).toBe(400);
    const other = await createUser({ email: 'admin2@example.com', role: 'admin' });
    const second = await loggedIn('admin2@example.com');
    // With two admins, one can deactivate the other; the last one cannot be removed.
    expect((await second.patch(`/api/admin/users/${me.id}`).send({ isActive: false })).status).toBe(200);
    expect((await admin.get('/api/auth/me')).status).toBe(401); // signed out when deactivated
    const res = await second.patch(`/api/admin/users/${other.id}`).send({ roleId: await roleId('technician') });
    expect(res.status).toBe(400);
  });
});
