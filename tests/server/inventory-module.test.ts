// Inventory (the Replit app) inside ProTech OS: sign-in and roles, the seeded locations, items in a folder,
// alerts as ProTech OS notifications instead of Slack, and its tools on the one MCP endpoint as inventory_*.
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { resetInventoryApp } from '../../server/inventory';
import { app, createUser, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  resetInventoryApp(); // re-seed the app's default locations and settings
});

async function firstFolder(a: Awaited<ReturnType<typeof loggedIn>>) {
  const locations = await a.get('/api/inventory/locations');
  expect(locations.status).toBe(200);
  const van = (locations.body as Array<{ id: string; name: string }>).find((l) => l.name === 'Van Stock')!;
  const folders = await a.get(`/api/inventory/folders?locationId=${van.id}`);
  return { van, folder: (folders.body as Array<{ id: string; name: string }>)[0]! };
}

describe('Inventory module', () => {
  it('follows the ProTech OS role levels', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' }); // inventory: edit → technician
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' }); // inventory: view → viewer
    await createUser({ email: 'admin@example.com', role: 'admin' }); // manage → admin

    expect((await request(app).get('/api/inventory/locations')).status).toBe(401);
    const pm = await loggedIn('pm@example.com');
    const me = await pm.get('/api/inventory/auth/me');
    expect(me.body.user).toMatchObject({ email: 'pm@example.com', role: 'technician' });

    const { folder } = await firstFolder(pm);
    const made = await pm.post('/api/inventory/items').send({ name: 'Cat6 keystone', category: 'consumable', folderId: folder.id, quantity: 12 });
    expect(made.status, JSON.stringify(made.body)).toBe(200); // the app answers 200 on create
    const items = await pm.get(`/api/inventory/items?folderId=${folder.id}`);
    expect(items.body.map((i: { name: string }) => i.name)).toContain('Cat6 keystone');

    const va = await loggedIn('va@example.com');
    expect((await va.get(`/api/inventory/items?folderId=${folder.id}`)).status).toBe(200);
    expect((await va.post('/api/inventory/items').send({ name: 'Nope', category: 'device', folderId: folder.id })).status).toBe(403);

    // Locations are admin-only in the app.
    expect((await pm.post('/api/inventory/locations').send({ type: 'van', name: 'Second van' })).status).toBe(403);
    const admin = await loggedIn('admin@example.com');
    expect((await admin.get('/api/inventory/auth/me')).body.user.role).toBe('admin');
    const users = await admin.get('/api/inventory/users');
    expect(users.status).toBe(200);
    expect(users.body.map((u: { email: string }) => u.email).sort()).toEqual(['admin@example.com', 'pm@example.com', 'va@example.com']);
    expect((await admin.post('/api/inventory/users').send({ name: 'X', email: 'x@example.com', password: 'abc12345', role: 'viewer' })).status).toBe(404);

    const cross = await pm.raw.post('/api/inventory/items').set('Origin', 'https://evil.example').send({ name: 'X', category: 'device', folderId: folder.id });
    expect(cross.status).toBe(403);
  });

  it('offers the app’s tools as inventory_* to bot tokens with the inventory scope', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const bot = await createUser({ email: 'grok@example.com', role: 'project_manager', name: 'GrokBot' });
    const admin = await loggedIn('admin@example.com');
    const mint = async (scopes: string[]) => (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes })).body.token as string;
    // Seed the default locations through a signed-in request.
    await firstFolder(admin);

    const reader = await mint(['inventory:read']);
    const tools = ((await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${reader}`)).body as Array<{ name: string }>).map((t) => t.name);
    expect(tools).toContain('inventory_get_current_user');
    expect(tools.some((n) => /^inventory_(list_users|create_user|update_user|delete_user)$/.test(n))).toBe(false);

    const who = await request(app).post('/api/agent/tools/inventory_get_current_user').set('Authorization', `Bearer ${reader}`).send({});
    expect(who.status, JSON.stringify(who.body)).toBe(200);
    expect(who.body.result.user).toMatchObject({ email: 'grok@example.com', role: 'technician' });
  });
});
