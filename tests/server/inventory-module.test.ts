// Inventory (the Replit app) inside ProTech OS: sign-in and roles, the seeded locations, items in a folder,
// alerts as ProTech OS notifications instead of Slack, and its tools on the one MCP endpoint as inventory_*.
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { resetInventoryApp } from '../../server/inventory';
import { resetProjectsApp } from '../../server/projects';
import { runProjectsInventorySync } from '../../server/inventory/projects-link';
import { app, createUser, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  resetInventoryApp(); // re-seed the app's default locations and settings
  resetProjectsApp();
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

  it('takes stock out of Inventory once on Staged before a Projects item goes to the van, inside ProTech OS', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    const locations = (await pm.get('/api/inventory/locations')).body as Array<{ id: string; name: string }>;
    const warehouse = locations.find((l) => l.name === 'Warehouse')!;
    const shelf = ((await pm.get(`/api/inventory/folders?locationId=${warehouse.id}`)).body as Array<{ id: string }>)[0]!;
    const stock = await pm.post('/api/inventory/items').send({ name: 'Sonos Amp', category: 'device', folderId: shelf.id, quantity: 5 });
    expect(stock.status, JSON.stringify(stock.body)).toBe(200);

    const job = (await pm.post('/api/projects/projects').send({ name: 'Theater job' })).body.id as string;
    const line = await pm.post(`/api/projects/projects/${job}/items`).send({ itemName: 'Sonos Amp', qtyRequired: 2, lastUpdatedStatus1: 'Inventory' });
    expect(line.status, JSON.stringify(line.body)).toBe(201);
    expect((await pm.get(`/api/inventory/items/${stock.body.id}`)).body)
      .toMatchObject({quantity: 5, promisedQuantity: 2, availableQuantity: 3});
    const stage = await pm.patch(`/api/projects/items/${line.body.id}`).send({inBinReady: 'Yes'});
    expect(stage.status, JSON.stringify(stage.body)).toBe(200);
    expect((await pm.get(`/api/inventory/items/${stock.body.id}`)).body)
      .toMatchObject({quantity: 3, promisedQuantity: 0, availableQuantity: 3});
    const moved = await pm.patch(`/api/projects/items/${line.body.id}`).send({ lastUpdatedStatus1: 'Van' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);

    // The old delivery queue must have nothing to deduct on handoff.
    expect(await runProjectsInventorySync()).toMatch(/^0 stock event/);
    const after = await pm.get(`/api/inventory/items/${stock.body.id}`);
    expect(after.body.quantity).toBe(3);
    const ledger = await pm.get('/api/inventory/integrations/projects/deductions');
    expect(ledger.status).toBe(200);
    expect(JSON.stringify(ledger.body)).toContain('applied');

    // Delivered exactly once: running again changes nothing.
    expect(await runProjectsInventorySync()).toMatch(/^0 stock event/);
    expect((await pm.get(`/api/inventory/items/${stock.body.id}`)).body.quantity).toBe(3);
  });

  it('keeps Gavin alerts queued while outbound is off (plan §1)', async () => {
    const { sendTestGavinAlert, deliverDueGavinAlerts } = await import('../../server/inventory/integrations/gavin-alert-outbox');
    const saved = { url: process.env.GAVIN_ALERT_WEBHOOK_URL, secret: process.env.GAVIN_ALERT_WEBHOOK_SECRET, fetch: globalThis.fetch };
    const calls: string[] = [];
    process.env.GAVIN_ALERT_WEBHOOK_URL = 'https://gavin.example.com/hook';
    process.env.GAVIN_ALERT_WEBHOOK_SECRET = 'test-only';
    globalThis.fetch = (async (url: string | URL) => { calls.push(String(url)); return new Response('{}'); }) as typeof fetch;
    try {
      expect(await sendTestGavinAlert()).toMatchObject({ status: 'skipped' });
      await deliverDueGavinAlerts();
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = saved.fetch;
      if (saved.url === undefined) delete process.env.GAVIN_ALERT_WEBHOOK_URL; else process.env.GAVIN_ALERT_WEBHOOK_URL = saved.url;
      if (saved.secret === undefined) delete process.env.GAVIN_ALERT_WEBHOOK_SECRET; else process.env.GAVIN_ALERT_WEBHOOK_SECRET = saved.secret;
    }
  });
});

