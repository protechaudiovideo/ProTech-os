// Inventory feature tests (docs/features/inventory.md, "Feature → test map"): one or more tests per INV
// feature that the module tests (inventory-module.test.ts) and the ported app scripts (inventory/*.test.ts) do
// not already prove. OpenAI is replaced by a stub (never called), and every fetch to a host other than
// 127.0.0.1 is recorded and refused, so nothing reaches OpenAI, Slack, ClickSend or any outside service.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { notifications, users as coreUsers } from '@shared/schema';
import { auditLogs, folderGroups, folders, items, locations, smsLogs } from '@shared/schema/inventory';
import { resetInventoryApp } from '../../server/inventory';
import { internalProjectsKey } from '../../server/inventory/projects-key';
import { normalizeInventoryTranscript } from '../../server/inventory/transcript-normalizer';
import { app, createUser, db, loggedIn } from './helpers';
import { botUser, inventoryApi, pool, receiver, resetInventory, tool, toolNames } from './inventory/support';

// ---------- OpenAI stub: the app's GPT parse and Whisper calls land here ----------
const ai = vi.hoisted(() => ({
  reply: '{}',
  transcript: '',
  transcribeError: null as Error | null,
  chatCalls: [] as Array<{ model: string; messages: Array<{ role: string; content: string }>; response_format?: unknown }>,
  audioCalls: [] as Array<{ model: string; prompt?: string; file: File }>,
}));
vi.mock('openai', () => ({
  default: class FakeOpenAI {
    chat = { completions: { create: async (args: any) => { ai.chatCalls.push(args); return { choices: [{ message: { content: ai.reply } }] }; } } };
    audio = { transcriptions: { create: async (args: any) => {
      ai.audioCalls.push(args);
      if (ai.transcribeError) throw ai.transcribeError;
      return { text: ai.transcript };
    } } };
  },
}));
/** What the (stubbed) GPT answers next, filled out like the app's prompt asks. */
function gpt(fields: Record<string, unknown>) {
  ai.reply = JSON.stringify({
    action: 'add', quantity: 1, rawItemText: null, statusChange: null, location: 'unknown', folder: null,
    category: null, confidence: 'high', needsClarification: false, ...fields,
  });
}

// ---------- No outside hosts: fetch only reaches the in-process 127.0.0.1 servers ----------
const realFetch = globalThis.fetch;
const outside: Array<{ url: string; init?: RequestInit }> = [];
let outsideAnswer: ((url: string, init?: RequestInit) => Promise<Response>) | null = null;
const ENV_KEYS = ['OPENAI_API_KEY', 'AI_INTEGRATIONS_OPENAI_API_KEY', 'AI_INTEGRATIONS_OPENAI_BASE_URL', 'OUTBOUND_ENABLED', 'PROJECTS_API_KEY'] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const host = new URL(url).hostname;
    if (host === '127.0.0.1' || host === 'localhost') return realFetch(input as never, init);
    outside.push({ url, init });
    if (outsideAnswer) return outsideAnswer(url, init);
    throw new Error(`Test refused an outside call to ${host}`);
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  resetInventoryApp();
});

beforeEach(async () => {
  ai.reply = '{}';
  ai.transcript = '';
  ai.transcribeError = null;
  ai.chatCalls.length = 0;
  ai.audioCalls.length = 0;
  await resetInventory(); // empty database, default locations re-seeded
});

// ---------- Helpers ----------
type Agent = Awaited<ReturnType<typeof loggedIn>>;
function inv(a: Agent) {
  const at = (p: string) => `/api/inventory${p}`;
  return {
    raw: a,
    get: (p: string) => a.get(at(p)),
    post: (p: string, body: object = {}) => a.post(at(p)).send(body),
    patch: (p: string, body: object = {}) => a.patch(at(p)).send(body),
    del: (p: string, body?: object) => (body ? a.delete(at(p)).send(body) : a.delete(at(p))),
    upload: (p: string) => a.post(at(p)),
  };
}
type Inv = ReturnType<typeof inv>;

/** An Inventory manager (the app's admin), a technician and a virtual assistant (the app's viewer). */
async function people() {
  const adminUser = await createUser({ email: 'admin@inv.test', name: 'Ada Admin', role: 'admin' });
  const techUser = await createUser({ email: 'tech@inv.test', name: 'Terry Tech', role: 'technician' });
  const viewerUser = await createUser({ email: 'va@inv.test', name: 'Val Viewer', role: 'virtual_assistant' });
  return {
    adminUser, techUser, viewerUser,
    admin: inv(await loggedIn('admin@inv.test')),
    tech: inv(await loggedIn('tech@inv.test')),
    viewer: inv(await loggedIn('va@inv.test')),
  };
}

type Row = Record<string, any>;
async function place(a: Inv, locationName = 'Van Stock', folderName?: string) {
  const loc = ((await a.get('/locations')).body as Row[]).find((l) => l.name === locationName)!;
  const list = (await a.get(`/folders?locationId=${loc.id}`)).body as Row[];
  const folder = folderName ? list.find((f) => f.name === folderName)! : list[0]!;
  return { loc, folder };
}
async function addItem(a: Inv, folderId: string, data: Row) {
  const r = await a.post('/items', { folderId, category: 'equipment', quantity: 0, ...data });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as Row;
}
const itemRow = async (id: string) => (await db.select().from(items).where(eq(items.id, id)))[0];
const audits = async (entityId: string) => db.select().from(auditLogs).where(eq(auditLogs.entityId, entityId)).orderBy(auditLogs.createdAt);
const inventoryAlerts = async () => db.select({ userId: notifications.userId, title: notifications.title }).from(notifications).where(eq(notifications.module, 'inventory'));
async function waitFor(check: () => boolean | Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
}
async function projectsLocation() {
  const [loc] = await db.insert(locations).values({ name: 'Projects', type: 'warehouse', slug: 'projects', sortOrder: 999 }).returning();
  const [folder] = await db.insert(folders).values({ name: 'Smith Theater', slug: 'smith-theater', locationId: loc!.id }).returning();
  return { loc: loc!, folder: folder! };
}
async function mcpCall(token: string, name: string, args: object = {}) {
  const res = await request(app).post('/mcp').set('Authorization', `Bearer ${token}`).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: `inventory_${name}`, arguments: args } });
  expect(res.status, res.text).toBe(200);
  return { isError: res.body.result?.isError === true, text: String(res.body.result?.content?.[0]?.text ?? res.body.error?.message ?? '') };
}

// =========================================================================================================
describe('Accounts and access (INV-001 to INV-007, changed: ProTech OS sign-in)', () => {
  it('ProTech OS sign-in replaces the app’s: signed-out calls get 401, the app’s sign-in, sign-up, reset and user-admin routes are gone, /auth/me has no password hash', async () => {
    const { admin, techUser } = await people();
    expect((await request(app).get('/api/inventory/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/inventory/locations')).status).toBe(401);

    const me = await admin.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ email: 'admin@inv.test', name: 'Ada Admin', role: 'admin' });
    expect(me.body.user).not.toHaveProperty('passwordHash');

    for (const path of ['/auth/login', '/auth/signup', '/auth/logout', '/auth/forgot-password', '/auth/reset-password', '/users']) {
      const r = await admin.post(path, { email: 'x@inv.test', password: 'abcdefghij1', name: 'X', confirmPassword: 'abcdefghij1' });
      expect(r.status, `POST ${path}`).toBe(404);
    }
    expect((await admin.patch(`/users/${techUser.id}`, { role: 'viewer' })).status).toBe(404);
    expect((await admin.del(`/users/${techUser.id}`)).status).toBe(404);
    // The app's own MCP token routes are gone too (ProTech OS bot tokens replace them).
    expect((await admin.get('/mcp/tokens')).status).toBe(404);

    // A deactivated ProTech OS person cannot sign in, so cannot reach Inventory.
    await createUser({ email: 'gone@inv.test', role: 'technician', active: false });
    await expect(loggedIn('gone@inv.test')).rejects.toThrow(/login failed/);
  });

  it('role levels per route: technicians edit stock but not locations, settings, users, SMS or aliases; viewers only read (and may normalize or parse voice)', async () => {
    const { admin, tech, viewer } = await people();
    const { folder } = await place(tech);
    const item = await addItem(tech, folder.id, { name: 'Role Test Plate', quantity: 2 });

    // Technician (Inventory edit): stock yes, admin areas no.
    expect((await tech.patch(`/items/${item.id}`, { quantity: 3 })).status).toBe(200);
    for (const [method, path] of [['post', '/locations'], ['get', '/settings'], ['patch', '/settings'], ['get', '/users'], ['get', '/sms/approved-numbers'],
      ['post', '/sms/test'], ['get', '/sms/logs'], ['get', '/voice-aliases'], ['post', '/voice-aliases']] as const) {
      const r = method === 'get' ? await tech.get(path) : method === 'post' ? await tech.post(path, { name: 'x', type: 'van', message: 'x' }) : await tech.patch(path, {});
      expect(r.status, `technician ${method} ${path}`).toBe(403);
    }

    // Viewer (Inventory view): reads only.
    expect((await viewer.get(`/items/${item.id}`)).status).toBe(200);
    expect((await viewer.get('/audit-logs')).status).toBe(200);
    for (const [path, body] of [['/folders', { locationId: folder.locationId, name: 'Nope' }], ['/items/move', { itemIds: [item.id], targetFolderId: folder.id }],
      ['/items/batch', { itemIds: [item.id], updates: { quantity: 0 } }], ['/voice/confirm', {}], ['/alerts/flush', { alerts: [] }], ['/sms/inbound', {}]] as const) {
      expect((await viewer.post(path, body)).status, `viewer POST ${path}`).toBe(403);
    }
    expect((await viewer.patch(`/items/${item.id}`, { quantity: 0 })).status).toBe(403);
    expect((await viewer.del(`/items/${item.id}`)).status).toBe(403);
    expect((await itemRow(item.id))!.quantity).toBe(3);
    const normalized = await viewer.post('/voice/normalize', { transcript: 'two cat six' });
    expect(normalized.status).toBe(200);
    expect(normalized.body.normalizedTranscript).toBe('2 cat6');
    gpt({ action: 'add', quantity: 1, rawItemText: 'Role Test Plate' });
    expect((await viewer.post('/voice/parse', { transcript: 'add one role test plate' })).status).toBe(200);

    expect((await admin.get('/settings')).status).toBe(200);
  });
});

// =========================================================================================================
describe('Edit lock: saved timeout, deferred audit entries and alerts (INV-009 to INV-011)', () => {
  it('the lock timeout is saved in the app settings by an admin and audited', async () => {
    const { admin, tech } = await people();
    expect((await admin.get('/settings')).body.lockTimeoutSeconds).toBe(90);
    const saved = await admin.patch('/settings', { lockTimeoutSeconds: 30 });
    expect(saved.status).toBe(200);
    expect(saved.body.lockTimeoutSeconds).toBe(30);
    expect((await admin.get('/settings')).body.lockTimeoutSeconds).toBe(30);
    expect((await tech.patch('/settings', { lockTimeoutSeconds: 300 })).status).toBe(403);
    const [row] = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, 'settings'), eq(auditLogs.action, 'updated')));
    expect(row?.afterValues).toEqual({ lockTimeoutSeconds: 30 });
  });

  it('edits sent while unlocked skip the audit log; the flush on lock writes one entry per item with only the changed fields', async () => {
    const { tech } = await people();
    const { folder } = await place(tech, 'Van Stock', 'Networking');
    const { folder: cameras } = await place(tech, 'Van Stock', 'Cameras');
    const item = await addItem(tech, folder.id, { name: 'Deferred Keystone', quantity: 5 });
    const before = (await tech.get(`/items/${item.id}`)).body;

    for (const q of [6, 7, 8]) expect((await tech.patch(`/items/${item.id}`, { quantity: q, skipAuditLog: true })).status).toBe(200);
    expect((await audits(item.id)).map((a) => a.action)).toEqual(['created']);

    const flushed = await tech.post('/audit-logs/flush', { logs: [
      { itemId: item.id, itemName: item.name, folderId: folder.id, beforeState: before, afterState: { quantity: 8, name: before.name } },
      { itemId: item.id, itemName: item.name, folderId: folder.id, beforeState: { quantity: 8 }, afterState: { quantity: 8 } }, // no change
    ] });
    expect(flushed.body).toEqual({ created: 1 });
    const updated = (await audits(item.id)).filter((a) => a.action === 'updated');
    expect(updated).toHaveLength(1);
    expect(updated[0]!.afterValues).toEqual({ quantity: 8 });
    expect(updated[0]!.locationPath).toBe('Van Stock > Networking');

    // A folder move is audited at once even while unlocked.
    expect((await tech.patch(`/items/${item.id}`, { folderId: cameras.id, skipAuditLog: true })).status).toBe(200);
    expect((await audits(item.id)).filter((a) => a.action === 'updated').at(-1)!.afterValues).toMatchObject({ folderId: cameras.id });
  });

  it('alerts deferred while unlocked come back as pendingAlerts; the flush re-checks each item and only sends those still true', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const tape = await addItem(tech, folder.id, { name: 'Deferred Tape', category: 'consumable', consumableStatus: 'good' });

    const low = await tech.patch(`/items/${tape.id}`, { consumableStatus: 'low', deferAlerts: true, skipAuditLog: true });
    expect(low.body.pendingAlerts).toEqual([{ alertType: 'low_stock', status: 'low', locationPath: 'Van Stock > Networking' }]);
    expect(await inventoryAlerts()).toEqual([]);

    const alert = { itemId: tape.id, itemName: tape.name, alertType: 'low_stock', locationPath: 'Van Stock > Networking' };
    expect((await tech.post('/alerts/flush', { alerts: [alert] })).body).toEqual({ sent: 1 });
    expect((await inventoryAlerts()).map((n) => n.title)).toEqual(['Low stock alert: Deferred Tape is now LOW at Van Stock > Networking']);

    // Refilled before the lock came back: the queued alert is dropped.
    await tech.patch(`/items/${tape.id}`, { consumableStatus: 'good', deferAlerts: true });
    expect((await tech.post('/alerts/flush', { alerts: [alert, { ...alert, alertType: 'ordered' }, { ...alert, itemId: randomUUID() }] })).body).toEqual({ sent: 0 });
    expect(await inventoryAlerts()).toHaveLength(1);
  });
});

// =========================================================================================================
describe('Locations, folders, groups and sections (INV-012 to INV-020)', () => {
  it('an empty database gets Van Stock (10 folders), Packout (3) and Warehouse (3)', async () => {
    const { tech } = await people();
    const locs = (await tech.get('/locations')).body as Row[];
    expect(locs.map((l) => [l.name, l.type, l.slug])).toEqual([['Van Stock', 'van', 'van-stock'], ['Packout', 'packout', 'packout'], ['Warehouse', 'warehouse', 'warehouse']]);
    const names = async (id: string) => ((await tech.get(`/folders?locationId=${id}`)).body as Row[]).map((f) => f.name);
    expect(await names(locs[0]!.id)).toEqual(['Networking', 'Cameras', 'Audio', 'Video', 'Control', 'Lighting', 'Power', 'Cables', 'Tools', 'Misc']);
    expect(await names(locs[1]!.id)).toEqual(['Active Jobs', 'Returns', 'Staging']);
    expect(await names(locs[2]!.id)).toEqual(['Bulk Storage', 'New Equipment', 'Repair Queue']);
    // Seeding runs only on an empty database: rebuilding the app adds nothing.
    resetInventoryApp();
    expect(((await tech.get('/locations')).body as Row[])).toHaveLength(3);
  });

  it('admins create, rename, recolor, reorder and delete locations; one with folders cannot be deleted; each change is audited', async () => {
    const { admin } = await people();
    const made = await admin.post('/locations', { type: 'van', name: 'Second Van', iconColor: 'blue', sortOrder: 3 });
    expect(made.status).toBe(200);
    expect(made.body.slug).toBe('second-van');
    const renamed = await admin.patch(`/locations/${made.body.id}`, { name: 'Service Van', iconColor: 'red', sortOrder: -1 });
    expect(renamed.body).toMatchObject({ name: 'Service Van', slug: 'service-van', iconColor: 'red', sortOrder: -1 });
    expect(((await admin.get('/locations')).body as Row[])[0]!.name).toBe('Service Van');

    const van = (await place(admin)).loc;
    const refused = await admin.del(`/locations/${van.id}`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/Delete all folders first/);
    expect((await admin.del(`/locations/${made.body.id}`)).status).toBe(200);
    expect((await admin.get(`/locations/${made.body.id}`)).status).toBe(404);
    expect((await audits(made.body.id)).map((a) => a.action)).toEqual(['created', 'updated', 'deleted']);
  });

  it('slugs are unique, follow renames, are back-filled at start-up, and pages resolve by slug or UUID', async () => {
    const { admin, tech } = await people();
    expect((await admin.post('/locations', { type: 'packout', name: 'Packout' })).body.slug).toBe('packout-2');
    const { loc: van } = await place(tech);
    const cables2 = await tech.post('/folders', { locationId: van.id, name: 'Cables' });
    expect(cables2.body.slug).toBe('cables-2');
    expect((await tech.patch(`/folders/${cables2.body.id}`, { name: 'Spare Cables' })).body.slug).toBe('spare-cables');

    expect((await tech.get('/locations/van-stock')).body.id).toBe(van.id);
    expect((await tech.get(`/locations/${van.id}`)).body.slug).toBe('van-stock');
    expect((await tech.get('/folders/networking?locationId=van-stock')).body.name).toBe('Networking');
    const page = await tech.get('/locations/van-stock/page-data?folderId=spare-cables');
    expect(page.body.currentFolder.id).toBe(cables2.body.id);

    // A location saved without a slug gets one when the app starts.
    await db.update(locations).set({ slug: null }).where(eq(locations.name, 'Warehouse'));
    resetInventoryApp();
    expect((await tech.get('/locations/warehouse')).status).toBe(200);
  });

  it('nested folders: create with icon and color, rename, recolor, reorder, delete; folders with subfolders or items cannot be deleted; audited with the path', async () => {
    const { tech } = await people();
    const { loc: wh } = await place(tech, 'Warehouse');
    const shelf = (await tech.post('/folders', { locationId: wh.id, name: 'Shelf A', icon: 'box', iconColor: 'blue' })).body;
    const bin = (await tech.post('/folders', { locationId: wh.id, parentFolderId: shelf.id, name: 'Bin 1' })).body;
    expect(((await tech.get(`/folders?parentFolderId=${shelf.id}`)).body as Row[]).map((f) => f.name)).toEqual(['Bin 1']);
    expect(((await tech.get(`/folders?locationId=${wh.id}`)).body as Row[]).map((f) => f.name)).not.toContain('Bin 1');

    expect((await tech.patch(`/folders/${shelf.id}`, { icon: 'archive', iconColor: 'red' })).body).toMatchObject({ icon: 'archive', iconColor: 'red', name: 'Shelf A' });
    expect((await tech.patch(`/folders/${shelf.id}`, { name: '' })).status).toBe(400);

    const roots = ((await tech.get(`/folders?locationId=${wh.id}`)).body as Row[]).map((f) => f.id).reverse();
    expect((await tech.post('/folders/reorder', { folderIds: roots })).status).toBe(200);
    expect(((await tech.get(`/folders?locationId=${wh.id}`)).body as Row[]).map((f) => f.id)).toEqual(roots);

    expect((await tech.del(`/folders/${shelf.id}`)).body.message).toMatch(/subfolders/);
    const item = await addItem(tech, bin.id, { name: 'Bin Screw' });
    expect((await tech.del(`/folders/${bin.id}`)).body.message).toMatch(/items/);
    await tech.del(`/items/${item.id}`);
    expect((await tech.del(`/folders/${bin.id}`)).status).toBe(200);
    expect((await tech.del(`/folders/${shelf.id}`)).status).toBe(200);

    const binAudit = await audits(bin.id);
    expect(binAudit.map((a) => [a.action, a.locationPath])).toEqual([['created', 'Warehouse > Shelf A > Bin 1'], ['deleted', 'Warehouse > Shelf A > Bin 1']]);
    expect((await audits(shelf.id)).map((a) => a.action)).toEqual(['created', 'updated', 'deleted']);
  });

  it('breadcrumbs run Location › Folder › Subfolder, and audit entries store the same path as text', async () => {
    const { tech } = await people();
    const { loc: wh } = await place(tech, 'Warehouse');
    const shelf = (await tech.post('/folders', { locationId: wh.id, name: 'Shelf A' })).body;
    const bin = (await tech.post('/folders', { locationId: wh.id, parentFolderId: shelf.id, name: 'Bin 1' })).body;
    const crumbs = (await tech.get(`/folders/${bin.id}/breadcrumbs`)).body as Row[];
    expect(crumbs.map((c) => [c.type, c.name, c.slug])).toEqual([['location', 'Warehouse', 'warehouse'], ['folder', 'Shelf A', 'shelf-a'], ['folder', 'Bin 1', 'bin-1']]);
    expect(((await tech.get(`/locations/${wh.id}/page-data?folderId=${bin.id}`)).body.breadcrumbs as Row[]).map((c) => c.name)).toEqual(['Warehouse', 'Shelf A', 'Bin 1']);
    const item = await addItem(tech, bin.id, { name: 'Path Screw' });
    expect((await audits(item.id))[0]!.locationPath).toBe('Warehouse > Shelf A > Bin 1');
  });

  it('page-data returns the location, folder, child folders, items, groups, sections, breadcrumbs and reserved data in one call', async () => {
    const { tech } = await people();
    const { loc, folder } = await place(tech);
    const top = (await tech.get(`/locations/${loc.id}/page-data`)).body;
    expect(Object.keys(top).sort()).toEqual(['breadcrumbs', 'currentFolder', 'folderAvailability', 'folderGroups', 'folderSections', 'folders', 'items', 'location', 'reservedItems']);
    expect(top.currentFolder).toBeNull();
    expect(top.folders).toHaveLength(10);
    expect(top.breadcrumbs).toEqual([{ id: loc.id, name: 'Van Stock', slug: 'van-stock', type: 'location' }]);

    await tech.post('/folder-groups', { folderId: folder.id, name: 'Kits' });
    await tech.post('/folder-sections', { folderId: folder.id, name: 'Top shelf' });
    await tech.post('/folders', { locationId: loc.id, parentFolderId: folder.id, name: 'Sub' });
    await addItem(tech, folder.id, { name: 'Page Plate' });
    const inside = (await tech.get(`/locations/${loc.id}/page-data?folderId=${folder.id}`)).body;
    expect(inside.currentFolder.id).toBe(folder.id);
    expect([inside.folders.length, inside.items.length, inside.folderGroups.length, inside.folderSections.length]).toEqual([1, 1, 1, 1]);
    expect(inside.folderAvailability).toBeTypeOf('object');
    expect((await tech.get(`/locations/${loc.id}/page-data?folderId=no-such-folder`)).status).toBe(404);
    expect((await tech.get('/locations/no-such-place/page-data')).status).toBe(404);
  });

  it('groups: a same-name create returns the existing group, an item’s group name creates the group, reading a folder adds missing groups, and rename, reorder and delete work', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const kits = (await tech.post('/folder-groups', { folderId: folder.id, name: 'Kits' })).body;
    expect((await tech.post('/folder-groups', { folderId: folder.id, name: 'Kits' })).body.id).toBe(kits.id);

    const patch = await addItem(tech, folder.id, { name: 'Patch 1ft', groupName: 'Patch cables' });
    const groups = (await tech.get(`/folder-groups?folderId=${folder.id}`)).body as Row[];
    expect(groups.find((g) => g.name === 'Patch cables')!.id).toBe(patch.groupId);
    expect((await addItem(tech, folder.id, { name: 'Patch 3ft', groupName: 'Patch cables' })).groupId).toBe(patch.groupId);

    // An item that names a group the folder does not have yet (e.g. from an import).
    await db.insert(items).values({ folderId: folder.id, name: 'Orphan', category: 'equipment', groupName: 'Orphans' });
    await tech.get(`/items?folderId=${folder.id}`);
    expect(((await tech.get(`/folder-groups?folderId=${folder.id}`)).body as Row[]).map((g) => g.name)).toContain('Orphans');

    expect((await tech.patch(`/folder-groups/${kits.id}`, { name: 'Kits 2' })).body.name).toBe('Kits 2');
    const ids = ((await tech.get(`/folder-groups?folderId=${folder.id}`)).body as Row[]).map((g) => g.id).reverse();
    await tech.post('/folder-groups/reorder', { groupIds: ids });
    expect(((await tech.get(`/folder-groups?folderId=${folder.id}`)).body as Row[]).map((g) => g.id)).toEqual(ids);
    expect((await tech.del(`/folder-groups/${patch.groupId}`)).status).toBe(200);
    expect((await itemRow(patch.id))!.groupId).toBeNull();
  });

  it('duplicate groups (same folder and name) are merged when the app starts', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const kits = (await tech.post('/folder-groups', { folderId: folder.id, name: 'Kits' })).body;
    // Old data could hold duplicates from before the unique index; make one.
    await pool.query('DROP INDEX inventory.idx_folder_groups_folder_name');
    const [dupe] = await db.insert(folderGroups).values({ folderId: folder.id, name: 'Kits', sortOrder: 5 }).returning();
    const [item] = await db.insert(items).values({ folderId: folder.id, name: 'In dupe', category: 'equipment', groupId: dupe!.id }).returning();
    resetInventoryApp();
    await tech.get('/locations'); // the app rebuilds and runs its start-up clean-up
    const left = await db.select().from(folderGroups).where(eq(folderGroups.folderId, folder.id));
    expect(left.map((g) => g.id)).toEqual([kits.id]);
    expect((await itemRow(item!.id))!.groupId).toBe(kits.id);
    const index = await pool.query("SELECT 1 FROM pg_indexes WHERE schemaname='inventory' AND indexname='idx_folder_groups_folder_name'");
    expect(index.rowCount).toBe(1);
  });

  it('sections: create, read, rename and delete header dividers inside a folder', async () => {
    const { tech, viewer } = await people();
    const { folder } = await place(tech);
    const section = (await tech.post('/folder-sections', { folderId: folder.id, name: 'Top shelf', sortOrder: 2 })).body;
    expect((await viewer.get(`/folder-sections?folderId=${folder.id}`)).body.map((s: Row) => s.name)).toEqual(['Top shelf']);
    expect((await tech.patch(`/folder-sections/${section.id}`, { name: 'Upper shelf' })).body.name).toBe('Upper shelf');
    expect((await tech.get(`/folder-sections/${section.id}`)).body.name).toBe('Upper shelf');
    expect((await tech.post('/folder-sections', { folderId: folder.id })).status).toBe(400);
    expect((await tech.del(`/folder-sections/${section.id}`)).status).toBe(200);
    expect((await tech.get(`/folder-sections/${section.id}`)).status).toBe(404);
  });

  it('manual order is saved for items and for mixed section, group and item lists; bad entries are refused', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const a = await addItem(tech, folder.id, { name: 'Order A' });
    const b = await addItem(tech, folder.id, { name: 'Order B' });
    const section = (await tech.post('/folder-sections', { folderId: folder.id, name: 'Shelf' })).body;
    const group = (await tech.post('/folder-groups', { folderId: folder.id, name: 'Kits' })).body;
    const ordered = [{ type: 'item', id: b.id }, { type: 'section', id: section.id }, { type: 'group', id: group.id }, { type: 'item', id: a.id }];
    expect((await tech.post(`/folders/${folder.id}/reorder-contents`, { orderedList: ordered })).status).toBe(200);
    expect([(await itemRow(b.id))!.sortOrder, (await tech.get(`/folder-sections/${section.id}`)).body.sortOrder,
      (await tech.get(`/folder-groups/${group.id}`)).body.sortOrder, (await itemRow(a.id))!.sortOrder]).toEqual([0, 1, 2, 3]);
    expect(((await tech.get(`/items/by-sort-order?folderId=${folder.id}`)).body as Row[]).map((i) => i.name)).toEqual(['Order B', 'Order A']);
    expect((await tech.post(`/folders/${folder.id}/reorder-contents`, { orderedList: [{ type: 'shelf', id: a.id }] })).status).toBe(400);

    await tech.post('/items/reorder', { itemIds: [a.id, b.id] });
    expect(((await tech.get(`/items/by-sort-order?folderId=${folder.id}`)).body as Row[]).map((i) => i.name)).toEqual(['Order A', 'Order B']);
    expect((await tech.post('/items/reorder', { itemIds: 'nope' })).status).toBe(400);
  });
});

// =========================================================================================================
describe('Items (INV-022 to INV-036)', () => {
  it('each category keeps its own fields: device condition and prices, sundry status or quantity mode, wire length and notes, tags, barcode and variant', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const device = await addItem(tech, folder.id, { name: 'Sonos Port', category: 'device', quantity: 2, condition: 'used', cost: '399.00', salePrice: '549.00', tags: ['audio', 'sonos'], barcode: 'SON-PORT-1', variantLabel: 'Black' });
    expect(device).toMatchObject({ category: 'device', quantity: 2, condition: 'used', cost: '399.00', salePrice: '549.00', tags: ['audio', 'sonos'], barcode: 'SON-PORT-1', variantLabel: 'Black' });
    const statusSundry = await addItem(tech, folder.id, { name: 'Zip Ties', category: 'consumable', consumableStatus: 'mid' });
    expect(statusSundry).toMatchObject({ consumableStatus: 'mid', sundryTrackingMode: 'status' }); // status is the default mode
    const qtySundry = await addItem(tech, folder.id, { name: 'Wall Anchors', category: 'consumable', sundryTrackingMode: 'quantity', quantity: 4, lowStockThreshold: 2 });
    expect(qtySundry).toMatchObject({ sundryTrackingMode: 'quantity', quantity: 4, lowStockThreshold: 2 });
    const wire = await addItem(tech, folder.id, { name: '16/2 Speaker Wire', category: 'wire', wireLengthFt: '250', lowStockLengthFt: '50', wireNotes: 'Blue jacket' });
    expect(wire).toMatchObject({ wireLengthFt: '250.00', lowStockLengthFt: '50.00', wireNotes: 'Blue jacket' });
    expect((await tech.post('/items', { folderId: folder.id, name: 'Bad', category: 'gadget' })).status).toBe(400);
    expect((await tech.post('/items', { folderId: folder.id, name: 'Bad', category: 'device', condition: 'broken' })).status).toBe(400);
    expect((await tech.get(`/items/${device.id}`)).body).toMatchObject({ name: 'Sonos Port', condition: 'used' });
  });

  it('adding an item uses or creates its named group, ignores a client-supplied origin folder, and is audited', async () => {
    const { tech, techUser } = await people();
    const { folder } = await place(tech);
    const { folder: other } = await place(tech, 'Warehouse');
    const first = await addItem(tech, folder.id, { name: 'Rack Shelf', groupName: 'Racks', originFolderId: other.id });
    const second = await addItem(tech, folder.id, { name: 'Rack Ears', groupName: 'Racks' });
    expect(first.groupId).toBeTruthy();
    expect(second.groupId).toBe(first.groupId);
    expect(first.originFolderId).toBeNull();
    const [created] = await audits(first.id);
    expect(created).toMatchObject({ action: 'created', entityType: 'item', entityName: 'Rack Shelf', userId: techUser.id, locationPath: 'Van Stock > Networking' });
    expect(created!.afterValues).toMatchObject({ name: 'Rack Shelf', groupName: 'Racks' });
  });

  it('editing writes only the changed fields to the audit log', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const item = await addItem(tech, folder.id, { name: 'Keystone', quantity: 5, tags: ['net'] });
    const r = await tech.patch(`/items/${item.id}`, { name: 'Keystone', quantity: 7, tags: ['net'], wireNotes: '' });
    expect(r.body.quantity).toBe(7);
    const updated = (await audits(item.id)).filter((a) => a.action === 'updated');
    expect(updated).toHaveLength(1);
    expect(updated[0]!.afterValues).toEqual({ quantity: 7 });
    expect(updated[0]!.beforeValues).toMatchObject({ name: 'Keystone', quantity: 5 });
    // Saving with nothing changed writes nothing.
    await tech.patch(`/items/${item.id}`, { quantity: 7 });
    expect((await audits(item.id)).filter((a) => a.action === 'updated')).toHaveLength(1);
  });

  it('duplicate (inventory_duplicate_item) copies an item without its Projects identity, origin or group id', async () => {
    const { tech } = await people();
    const { token } = await botUser('technician', 'Dup Bot');
    const { folder } = await place(tech);
    const { folder: target } = await place(tech, 'Warehouse');
    const source = await addItem(tech, folder.id, { name: 'Sanus Mount', category: 'equipment', quantity: 3, groupName: 'Mounts', barcode: 'SAN-1' });
    await db.update(items).set({ sourceItemId: 'projects-line-1', projectStatus: 'locker', originFolderId: target.id }).where(eq(items.id, source.id));
    const copy = await tool(token, 'duplicate_item', { id: source.id, targetFolderId: target.id, name: 'Sanus Mount (copy)' });
    expect(copy).toMatchObject({ name: 'Sanus Mount (copy)', folderId: target.id, category: 'equipment', quantity: 3, barcode: 'SAN-1', sourceItemId: null, projectStatus: null, originFolderId: null });
    expect(copy.id).not.toBe(source.id);
    expect(copy.groupId).not.toBe(source.groupId);
    expect((await itemRow(source.id))!.sourceItemId).toBe('projects-line-1');
  });

  it('delete one item (confirm) or many; each deletion is audited with the whole item as “before”', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const one = await addItem(tech, folder.id, { name: 'Del One', quantity: 1 });
    const two = await addItem(tech, folder.id, { name: 'Del Two', quantity: 2 });
    const three = await addItem(tech, folder.id, { name: 'Del Three', quantity: 3 });
    expect((await tech.del(`/items/${one.id}`)).status).toBe(200);
    const batch = await tech.del('/items/batch', { itemIds: [two.id, three.id, 'missing-id'] });
    expect(batch.body).toMatchObject({ success: true, deletedCount: 2, errorCount: 1 });
    expect((await tech.del('/items/batch', { itemIds: [] })).status).toBe(400);
    for (const it of [one, two, three]) {
      expect(await itemRow(it.id)).toBeUndefined();
      const deleted = (await audits(it.id)).find((a) => a.action === 'deleted')!;
      expect(deleted.beforeValues).toMatchObject({ id: it.id, name: it.name, quantity: it.quantity });
    }
  });

  it('batch edit sets a quantity, adds or subtracts a delta floored at 0, sets a status or changes folder; each item gets a batch_updated entry', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const { folder: cameras } = await place(tech, 'Van Stock', 'Cameras');
    const a = await addItem(tech, folder.id, { name: 'Batch A', quantity: 5 });
    const b = await addItem(tech, folder.id, { name: 'Batch B', quantity: 2 });
    const c = await addItem(tech, folder.id, { name: 'Batch C', category: 'consumable', consumableStatus: 'good' });
    await tech.post('/items/batch', { itemIds: [a.id, b.id], updates: { quantityDelta: -3 } });
    expect([(await itemRow(a.id))!.quantity, (await itemRow(b.id))!.quantity]).toEqual([2, 0]);
    await tech.post('/items/batch', { itemIds: [a.id, b.id], updates: { quantity: 10 } });
    expect([(await itemRow(a.id))!.quantity, (await itemRow(b.id))!.quantity]).toEqual([10, 10]);
    await tech.post('/items/batch', { itemIds: [c.id], updates: { consumableStatus: 'low' } });
    expect((await itemRow(c.id))!.consumableStatus).toBe('low');
    const moved = await tech.post('/items/batch', { itemIds: [a.id, 'missing'], updates: { folderId: cameras.id } });
    expect(moved.body).toMatchObject({ updatedCount: 1, errorCount: 1 });
    expect((await itemRow(a.id))!.folderId).toBe(cameras.id);
    expect((await tech.post('/items/batch', { itemIds: [], updates: {} })).status).toBe(400);
    expect((await audits(a.id)).filter((x) => x.action === 'batch_updated')).toHaveLength(3);
  });

  it('moving splits a smaller quantity (3 of 10 leaves 7 plus a new 3), moves whole items, and moves between groups inside a folder', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const { folder: cameras } = await place(tech, 'Van Stock', 'Cameras');
    const bulk = await addItem(tech, folder.id, { name: 'Cat6 Patch', quantity: 10, tags: ['net'] });
    const split = await tech.post('/items/move', { itemIds: [bulk.id], targetFolderId: cameras.id, quantity: 3 });
    expect(split.body).toMatchObject({ splitCreated: true });
    const newId = split.body.movedItems[0];
    expect((await itemRow(bulk.id))!).toMatchObject({ quantity: 7, folderId: folder.id });
    expect((await itemRow(newId))!).toMatchObject({ quantity: 3, folderId: cameras.id, name: 'Cat6 Patch', tags: ['net'] });
    const splitAudit = (await audits(bulk.id)).find((a) => a.action === 'split')!;
    expect(splitAudit.locationPath).toBe('Split 3 of 10 to Van Stock > Cameras');
    expect(splitAudit.afterValues).toMatchObject({ quantity: 7, newItemId: newId, movedQuantity: 3, source: 'ui', actorName: 'Terry Tech' });

    const whole = await addItem(tech, folder.id, { name: 'Whole Move', quantity: 2 });
    await tech.post('/items/move', { itemIds: [whole.id], targetFolderId: cameras.id });
    expect((await itemRow(whole.id))!.folderId).toBe(cameras.id);
    expect((await audits(whole.id)).find((a) => a.action === 'moved')!.afterValues).toMatchObject({ fromFolderId: folder.id, toFolderId: cameras.id, source: 'ui' });

    const kits = (await tech.post('/folder-groups', { folderId: folder.id, name: 'Kits' })).body;
    const loose = await addItem(tech, folder.id, { name: 'Loose Part' });
    await tech.post('/items/move', { itemIds: [loose.id], targetFolderId: folder.id, targetGroupId: kits.id });
    expect((await itemRow(loose.id))!).toMatchObject({ groupId: kits.id, groupName: 'Kits' });
    expect((await audits(loose.id)).find((a) => a.action === 'moved')!.locationPath).toBe('Van Stock > Networking (group: none → Kits)');
    expect((await tech.post('/items/move', { itemIds: [loose.id], targetFolderId: cameras.id, targetGroupId: kits.id })).status).toBe(404);
    expect((await tech.post('/items/move', { itemIds: [], targetFolderId: cameras.id })).status).toBe(400);
  });

  it('item photos (changed: ProTech OS storage): upload, served from private storage, replaced and removed with the old file deleted, audited; other file types refused', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const item = await addItem(tech, folder.id, { name: 'Photo Amp' });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
    const up = await tech.upload(`/items/${item.id}/image`).attach('image', png, { filename: 'amp.png', contentType: 'image/png' });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const first = up.body.imageUrl as string;
    expect(first).toMatch(/^\/uploads\/item-\d+-\d+\.png$/);
    const served = await tech.get(`/_root${first}`);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toMatch(/image\/png/);
    expect(Buffer.compare(served.body as Buffer, png)).toBe(0);
    expect((await request(app).get(`/api/inventory/_root${first}`)).status).toBe(401);

    const jpg = Buffer.alloc(300, 9);
    const second = (await tech.upload(`/items/${item.id}/image`).attach('image', jpg, { filename: 'amp.jpg', contentType: 'image/jpeg' })).body.imageUrl as string;
    expect(second).toMatch(/\.jpg$/);
    expect((await tech.get(`/_root${first}`)).status).toBe(404); // the old photo is gone
    const removed = await tech.del(`/items/${item.id}/image`);
    expect(removed.body.imageUrl).toBeNull();
    expect((await tech.get(`/_root${second}`)).status).toBe(404);

    const text = await tech.upload(`/items/${item.id}/image`).attach('image', Buffer.from('hello'), { filename: 'notes.txt', contentType: 'text/plain' });
    expect(text.status).toBeGreaterThanOrEqual(400);
    expect(text.body.message).toMatch(/Invalid file type/);
    expect((await itemRow(item.id))!.imageUrl).toBeNull();
    expect((await audits(item.id)).map((a) => a.action)).toEqual(['created', 'uploaded_image', 'uploaded_image', 'deleted_image']);
  });

  // BUG (INV-033 / MCP read_item_image): server/inventory/mcp/bridge.ts:107 fetches the photo from the private
  // 127.0.0.1 server without the caller's Authorization header, and that server (server/inventory/index.ts:93)
  // answers 401 to any request it cannot map to a principal, so the tool always fails with "Item photo could not
  // be read." Fix: send `Authorization: bearer` on that fetch (headers: { Authorization: bearer }).
  it('inventory_read_item_image returns the item photo to a bot', async () => {
    const { tech } = await people();
    const { token } = await botUser('technician', 'Photo Bot');
    const { folder } = await place(tech);
    const item = await addItem(tech, folder.id, { name: 'Photo Bot Amp' });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(100, 1)]);
    await tech.upload(`/items/${item.id}/image`).attach('image', png, { filename: 'a.png', contentType: 'image/png' });
    const r = await request(app).post('/api/agent/tools/inventory_read_item_image').set('Authorization', `Bearer ${token}`).send({ id: item.id });
    expect(r.status).toBe(200);
    expect(r.body.result).toEqual({ data: png.toString('base64'), mimeType: 'image/png' });
  });

  it('tags: a folder can be filtered by one or more tags', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    await addItem(tech, folder.id, { name: 'Outdoor AP', tags: ['poe', 'outdoor'] });
    await addItem(tech, folder.id, { name: 'Switch', tags: ['poe'] });
    await addItem(tech, folder.id, { name: 'Indoor AP', tags: ['indoor'] });
    const names = async (tags: string) => ((await tech.get(`/items/filter-by-tags?folderId=${folder.id}&tags=${tags}`)).body as Row[]).map((i) => i.name).sort();
    expect(await names('poe')).toEqual(['Outdoor AP', 'Switch']);
    expect(await names('outdoor,indoor')).toEqual(['Indoor AP', 'Outdoor AP']);
    expect((await tech.get(`/items/filter-by-tags?folderId=${folder.id}`)).status).toBe(400);
  });

  it('barcode lookup returns the item with its folder and location; an unknown barcode is 404', async () => {
    const { tech, viewer } = await people();
    const { folder, loc } = await place(tech);
    const item = await addItem(tech, folder.id, { name: 'Barcoded Switch', barcode: '0123456789012' });
    const found = await viewer.get('/items/barcode/0123456789012');
    expect(found.body.item.id).toBe(item.id);
    expect(found.body.folder.id).toBe(folder.id);
    expect(found.body.location.id).toBe(loc.id);
    expect((await viewer.get('/items/barcode/nope')).status).toBe(404);
  });
});

// =========================================================================================================
describe('Search, stats and low stock (INV-037 to INV-045)', () => {
  it('search ranks name over barcode, folder and tag matches; 1–2 letter queries keep only real matches; ties sort by name; at most 50', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const { loc: wh } = await place(tech, 'Warehouse');
    const bin = (await tech.post('/folders', { locationId: wh.id, name: 'HDMI Bin' })).body;
    await addItem(tech, folder.id, { name: 'Tagged Thing', tags: ['hdmi'] });
    await addItem(tech, bin.id, { name: 'Gizmo' });
    await addItem(tech, folder.id, { name: 'Widget', barcode: 'HDMI-123' });
    await addItem(tech, folder.id, { name: 'HDMI Cable' });
    const q = async (text: string) => ((await tech.get(`/items/search?q=${encodeURIComponent(text)}`)).body as Row[]).map((i) => i.name);
    expect(await q('hdmi')).toEqual(['HDMI Cable', 'Widget', 'Gizmo', 'Tagged Thing']);

    await addItem(tech, folder.id, { name: 'Lazquick' });
    await addItem(tech, folder.id, { name: 'ZQ Mount' });
    expect(await q('zq')).toEqual(['ZQ Mount']);

    await addItem(tech, folder.id, { name: 'Alpha Strap' });
    await addItem(tech, folder.id, { name: 'Able Strap' });
    expect(await q('strap')).toEqual(['Able Strap', 'Alpha Strap']);

    await db.insert(items).values(Array.from({ length: 55 }, (_, n) => ({ folderId: folder.id, name: `Bulk part ${n}`, category: 'equipment' as const })));
    expect(await q('bulk')).toHaveLength(50);
  });

  it('search filters by category, location and folder, and finds items by folder or group name', async () => {
    const { tech } = await people();
    const { folder, loc: van } = await place(tech);
    const { folder: shelf, loc: wh } = await place(tech, 'Warehouse');
    await addItem(tech, folder.id, { name: 'Van Wire', category: 'wire', wireLengthFt: '100' });
    await addItem(tech, folder.id, { name: 'Van Cam', category: 'device', groupName: 'Rack Kits' });
    await addItem(tech, shelf.id, { name: 'Shelf Cam', category: 'device' });
    const names = async (qs: string) => ((await tech.get(`/items/search?${qs}`)).body as Row[]).map((i) => i.name).sort();
    expect(await names('category=wire')).toEqual(['Van Wire']);
    expect(await names(`locationId=${wh.id}`)).toEqual(['Shelf Cam']);
    expect(await names(`q=cam&locationId=${van.id}`)).toEqual(['Van Cam']);
    expect(await names(`folderId=${shelf.id}`)).toEqual(['Shelf Cam']);
    expect(await names('q=rack%20kits')).toEqual(['Van Cam']);
    expect(await names('q=bulk%20storage')).toEqual(['Shelf Cam']);
    const row = ((await tech.get('/items/search?q=shelf%20cam')).body as Row[])[0]!;
    expect(row).toMatchObject({ folderName: 'Bulk Storage', locationName: 'Warehouse', locationSlug: 'warehouse', isReserved: false });
  });

  it('stats give per-location folder, item and low-stock counts, the 10 most recent items and the low-stock list, leaving Projects out', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const projects = await projectsLocation();
    await db.insert(items).values({ folderId: projects.folder.id, name: 'Reserved Amp', category: 'device', quantity: 0 });
    await addItem(tech, folder.id, { name: 'Empty Device', category: 'device', quantity: 0 });
    await addItem(tech, folder.id, { name: 'Low Tape', category: 'consumable', consumableStatus: 'low' });
    for (let n = 0; n < 10; n++) await addItem(tech, folder.id, { name: `Stock ${n}`, quantity: 5 });
    const stats = (await tech.get('/stats')).body;
    const byName = Object.fromEntries((stats.locations as Row[]).map((l) => [l.name, l]));
    expect(byName['Van Stock']).toMatchObject({ folderCount: 10, itemCount: 12, lowStockCount: 2 });
    expect(byName['Projects']).toMatchObject({ folderCount: 1, itemCount: 0, lowStockCount: 0 });
    expect(stats.recentItems).toHaveLength(10);
    expect((stats.recentItems as Row[]).map((i) => i.name)).not.toContain('Reserved Amp');
    expect((stats.recentItems as Row[])[0]).toMatchObject({ name: 'Stock 9', locationSlug: 'van-stock', folderSlug: 'networking' });
    expect((stats.lowStockItems as Row[]).map((i) => i.name).sort()).toEqual(['Empty Device', 'Low Tape']);
  });

  it('low-stock rules: low or empty sundries, devices and equipment at 0, wire at or under its low length; Projects and dismissed items left out; Dismiss removes an item', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const projects = await projectsLocation();
    await db.insert(items).values({ folderId: projects.folder.id, name: 'Projects Zero', category: 'device', quantity: 0 });
    const add = (name: string, data: Row) => addItem(tech, folder.id, { name, ...data });
    await add('Sundry Low', { category: 'consumable', consumableStatus: 'low' });
    await add('Sundry Empty', { category: 'consumable', consumableStatus: 'empty' });
    await add('Sundry Mid', { category: 'consumable', consumableStatus: 'mid' });
    const zero = await add('Device Zero', { category: 'device', quantity: 0 });
    await add('Equipment Zero', { category: 'equipment', quantity: 0 });
    await add('Device Under Threshold', { category: 'device', quantity: 3, lowStockThreshold: 5 }); // page counts only 0 (open question 8)
    await add('Wire Under', { category: 'wire', wireLengthFt: '40', lowStockLengthFt: '50' });
    await add('Wire At', { category: 'wire', wireLengthFt: '50', lowStockLengthFt: '50' });
    await add('Wire Over', { category: 'wire', wireLengthFt: '60', lowStockLengthFt: '50' });
    await add('Dismissed Zero', { category: 'device', quantity: 0, lowStockDismissed: true });
    const low = async () => ((await tech.get('/items/low-stock')).body as Row[]).map((i) => i.name).sort();
    expect(await low()).toEqual(['Device Zero', 'Equipment Zero', 'Sundry Empty', 'Sundry Low', 'Wire At', 'Wire Under']);
    expect((await tech.patch(`/items/${zero.id}`, { lowStockDismissed: true })).status).toBe(200);
    expect(await low()).not.toContain('Device Zero');
  });

  it('public settings give only the app icon color, to every Inventory level', async () => {
    const { admin, viewer } = await people();
    await admin.patch('/settings', { iconColor: '#336699', clicksendApiKey: 'not-shown' });
    expect((await viewer.get('/settings/public')).body).toEqual({ iconColor: '#336699' });
  });
});

// =========================================================================================================
describe('Alerts as ProTech OS notifications (INV-046 to INV-050, changed: D-16 replaces Slack)', () => {
  async function managers() {
    const p = await people();
    const second = await createUser({ email: 'admin2@inv.test', name: 'Second Admin', role: 'admin' });
    await createUser({ email: 'old-admin@inv.test', name: 'Old Admin', role: 'admin', active: false });
    return { ...p, managerIds: [p.adminUser.id, second.id].sort() };
  }
  const recipients = (rows: Array<{ userId: string; title: string }>, title: string) => rows.filter((r) => r.title === title).map((r) => r.userId).sort();

  it('a sundry turning low or empty notifies every active Inventory manager once; not again while it stays low', async () => {
    const { tech, managerIds } = await managers();
    const { folder } = await place(tech);
    const tape = await addItem(tech, folder.id, { name: 'Gaffer Tape', category: 'consumable', consumableStatus: 'good' });
    await tech.patch(`/items/${tape.id}`, { consumableStatus: 'low' });
    await tech.patch(`/items/${tape.id}`, { consumableStatus: 'empty' }); // already low: no new alert
    const rows = await inventoryAlerts();
    expect(rows).toHaveLength(2);
    expect(recipients(rows, 'Low stock alert: Gaffer Tape is now LOW at Van Stock > Networking')).toEqual(managerIds);
    await tech.patch(`/items/${tape.id}`, { consumableStatus: 'good' });
    await tech.patch(`/items/${tape.id}`, { consumableStatus: 'empty' });
    expect(recipients(await inventoryAlerts(), 'Low stock alert: Gaffer Tape is now EMPTY at Van Stock > Networking')).toEqual(managerIds);
  });

  it('a device or equipment quantity crossing its threshold notifies; staying below does not', async () => {
    const { tech, managerIds } = await managers();
    const { folder } = await place(tech);
    const cam = await addItem(tech, folder.id, { name: 'Dome Camera', category: 'device', quantity: 5, lowStockThreshold: 2 });
    await tech.patch(`/items/${cam.id}`, { quantity: 3 });
    expect(await inventoryAlerts()).toEqual([]);
    await tech.patch(`/items/${cam.id}`, { quantity: 2 });
    await tech.patch(`/items/${cam.id}`, { quantity: 1 });
    const rows = await inventoryAlerts();
    expect(rows).toHaveLength(2);
    expect(recipients(rows, 'Low stock alert: Dome Camera quantity is now 2 (threshold: 2) at Van Stock > Networking')).toEqual(managerIds);
  });

  it('wire crossing its low length notifies; staying below does not', async () => {
    const { tech, managerIds } = await managers();
    const { folder } = await place(tech);
    const wire = await addItem(tech, folder.id, { name: '14/2 Wire', category: 'wire', wireLengthFt: '100', lowStockLengthFt: '50' });
    await tech.patch(`/items/${wire.id}`, { wireLengthFt: '45' });
    await tech.patch(`/items/${wire.id}`, { wireLengthFt: '40' });
    const rows = await inventoryAlerts();
    expect(rows).toHaveLength(2);
    expect(recipients(rows, 'Low wire alert: 14/2 Wire is now 45ft (threshold: 50ft) at Van Stock > Networking')).toEqual(managerIds);
  });

  it('marking an item ordered (status or flag) sends one “Order placed” notification naming who did it', async () => {
    const { tech, managerIds } = await managers();
    const { folder } = await place(tech);
    const tape = await addItem(tech, folder.id, { name: 'Order Tape', category: 'consumable', consumableStatus: 'low' });
    const amp = await addItem(tech, folder.id, { name: 'Order Amp', category: 'device', quantity: 1 });
    await tech.patch(`/items/${tape.id}`, { consumableStatus: 'ordered' });
    await tech.patch(`/items/${amp.id}`, { isOrdered: true });
    await tech.patch(`/items/${amp.id}`, { isOrdered: true }); // already ordered
    const rows = await inventoryAlerts();
    expect(rows).toHaveLength(4);
    expect(recipients(rows, 'Order placed: Order Tape has been marked as ORDERED at Van Stock > Networking by Terry Tech')).toEqual(managerIds);
    expect(recipients(rows, 'Order placed: Order Amp has been marked as ORDERED at Van Stock > Networking by Terry Tech')).toEqual(managerIds);
    expect((await itemRow(amp.id))!.isOrdered).toBe(true);
  });

  it('the Slack settings are still saved, but alerts go to ProTech OS notifications and nothing is posted to Slack', async () => {
    const { admin, tech } = await people();
    const saved = await admin.patch('/settings', { slackEnabled: true, slackWebhookUrl: 'https://hooks.slack.com/services/T000/B000/XXXX', slackChannelName: '#inventory' });
    expect(saved.body).toMatchObject({ slackEnabled: true, slackChannelName: '#inventory' });
    const { folder } = await place(tech);
    const tape = await addItem(tech, folder.id, { name: 'Slack Tape', category: 'consumable', consumableStatus: 'good' });
    await tech.patch(`/items/${tape.id}`, { consumableStatus: 'low' });
    expect(await inventoryAlerts()).toHaveLength(1);
    expect(outside.filter((c) => c.url.includes('slack'))).toEqual([]);
  });
});

// =========================================================================================================
describe('Audit log and CSV import/export (INV-051 to INV-056)', () => {
  it('every kind of change lands in the audit log with who, what, where and before/after', async () => {
    const { admin, tech, techUser } = await people();
    const { folder } = await place(tech);
    const { folder: cameras } = await place(tech, 'Van Stock', 'Cameras');
    const item = await addItem(tech, folder.id, { name: 'Audit Amp', quantity: 4 });
    await tech.patch(`/items/${item.id}`, { quantity: 6 });
    await tech.post('/items/move', { itemIds: [item.id], targetFolderId: cameras.id, quantity: 1 });
    await tech.post('/items/move', { itemIds: [item.id], targetFolderId: cameras.id });
    await tech.post('/items/batch', { itemIds: [item.id], updates: { quantityDelta: 1 } });
    await tech.post('/voice/confirm', { command: { action: 'add', quantity: 1, rawItemText: 'Audit Amp', location: 'unknown', confidence: 'high', needsClarification: false }, chosenItemId: item.id, transcript: 'add one audit amp' });
    await tech.upload(`/items/${item.id}/image`).attach('image', Buffer.alloc(64, 1), { filename: 'a.png', contentType: 'image/png' });
    await tech.del(`/items/${item.id}/image`);
    await tech.del(`/items/${item.id}`);
    await admin.patch('/settings', { lockTimeoutSeconds: 60 });
    const rows = await audits(item.id);
    expect(rows.map((r) => r.action)).toEqual(['created', 'updated', 'split', 'moved', 'batch_updated', 'voice_add', 'uploaded_image', 'deleted_image', 'deleted']);
    for (const r of rows) expect(r).toMatchObject({ userId: techUser.id, entityType: 'item', entityName: 'Audit Amp' });
    expect(rows[1]).toMatchObject({ beforeValues: expect.objectContaining({ quantity: 4 }), afterValues: { quantity: 6 }, locationPath: 'Van Stock > Networking' });
    expect(rows[5]).toMatchObject({ beforeValues: { quantity: 6 }, afterValues: { quantity: 7 } });
    expect(await db.select().from(auditLogs).where(eq(auditLogs.entityType, 'settings'))).toHaveLength(1);
  });

  it('the audit log lists the newest 500, filters by person, entity and date, and shows “Deleted User” for people no longer there', async () => {
    const { tech, techUser, viewer } = await people();
    const { folder } = await place(tech);
    await addItem(tech, folder.id, { name: 'Log Item' });
    await db.insert(auditLogs).values({ userId: randomUUID(), action: 'created', entityType: 'folder', entityName: 'Old Folder' });
    await db.insert(auditLogs).values({ userId: null, action: 'create', entityType: 'location', entityName: 'Projects' });
    const all = (await viewer.get('/audit-logs')).body as Row[];
    expect(all[0]!.createdAt >= all[all.length - 1]!.createdAt).toBe(true);
    expect(all.find((l) => l.entityName === 'Log Item')!.userName).toBe('Terry Tech');
    expect(all.find((l) => l.entityName === 'Old Folder')!.userName).toBe('Deleted User');
    expect(all.find((l) => l.entityName === 'Projects')!.userName).toBe('Deleted User');
    expect(((await viewer.get(`/audit-logs?userId=${techUser.id}`)).body as Row[]).map((l) => l.entityName)).toEqual(['Log Item']);
    expect(((await viewer.get('/audit-logs?entityType=location')).body as Row[]).map((l) => l.entityName)).toEqual(['Projects']);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect((await viewer.get(`/audit-logs?startDate=${future}`)).body).toEqual([]);
    expect(((await viewer.get(`/audit-logs?endDate=${future}`)).body as Row[]).length).toBe(3);
    await db.insert(auditLogs).values(Array.from({ length: 510 }, (_, n) => ({ action: 'updated', entityType: 'item', entityName: `Bulk ${n}` })));
    expect(((await viewer.get('/audit-logs')).body as Row[]).length).toBe(500);
  });

  it('the audit CSV export has the header and one quoted row per entry', async () => {
    const { tech, viewer } = await people();
    const { folder } = await place(tech);
    await addItem(tech, folder.id, { name: 'CSV Amp' });
    const r = await viewer.get('/audit-logs/export');
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toMatch(/audit-logs\.csv/);
    const lines = r.text.split('\n');
    expect(lines[0]).toBe('Timestamp,User,Action,Entity Type,Entity Name,Location Path');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^"\d{4}-\d\d-\d\dT[^"]+","Terry Tech","created","item","CSV Amp","Van Stock > Networking"$/);
  });

  it('the inventory CSV export lists every non-reserved item with its folder and location', async () => {
    const { tech, viewer } = await people();
    const { folder } = await place(tech);
    const projects = await projectsLocation();
    await db.insert(items).values({ folderId: projects.folder.id, name: 'Reserved Amp', category: 'device', quantity: 2 });
    await addItem(tech, folder.id, { name: 'Amp "Pro"', category: 'device', quantity: 3, barcode: 'AMP-1', tags: ['audio', 'rack'] });
    await addItem(tech, folder.id, { name: 'Speaker Wire', category: 'wire', wireLengthFt: '120' });
    await addItem(tech, folder.id, { name: 'Tape', category: 'consumable', consumableStatus: 'low' });
    const r = await viewer.get('/items/export');
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toMatch(/inventory-export-\d{4}-\d\d-\d\d\.csv/);
    const lines = r.text.split('\n');
    expect(lines[0]).toBe('Name,Category,Quantity,Wire Length (ft),Consumable Status,Barcode,Tags,Folder,Location');
    expect(lines.slice(1).sort()).toEqual([
      '"Amp ""Pro""",device,3,,,AMP-1,"audio, rack","Networking","Van Stock"',
      '"Speaker Wire",wire,0,120.00,,,"","Networking","Van Stock"',
      '"Tape",consumable,0,,low,,"","Networking","Van Stock"',
    ]);
  });

  it('CSV import into a folder: needs a Name column; bad categories become equipment, bad status or condition are dropped; reports row errors; each row audited', async () => {
    const { tech, viewer } = await people();
    const { folder } = await place(tech, 'Warehouse');
    const csv = [
      'Name,Category,Quantity,Consumable Status,Barcode,Tags,Cost,Sale Price,Condition,Wire Length',
      'Router,device,3,,RT-1,"net, wifi",$120.00,"$1,299.50",Brand New,',
      'Mystery,gadget,2,,,,,,,',
      'Tape,consumable,0,low,,,,,,',
      'Odd Tape,consumable,0,sparkly,,,,,broken,',
      ',device,1,,,,,,,',
      'Cable,wire,0,,,,,,,250',
    ].join('\r\n');
    const send = (body: string, who = tech) => who.upload(`/folders/${folder.id}/import-csv`).attach('file', Buffer.from(body), { filename: 'items.csv', contentType: 'text/csv' });
    const r = await send(csv);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ imported: 5, errors: 1, errorDetails: [{ row: 6, error: 'Name is required' }] });
    const byName = Object.fromEntries((r.body.items as Row[]).map((i) => [i.name, i]));
    expect(byName.Router).toMatchObject({ category: 'device', quantity: 3, barcode: 'RT-1', tags: ['net', 'wifi'], cost: '120.00', salePrice: '1299.50', condition: 'brand_new' });
    expect(byName.Mystery).toMatchObject({ category: 'equipment', quantity: 2 });
    expect(byName.Tape).toMatchObject({ consumableStatus: 'low' });
    expect(byName['Odd Tape']).toMatchObject({ consumableStatus: null, condition: null });
    expect(byName.Cable).toMatchObject({ category: 'wire', wireLengthFt: '250.00' });
    for (const i of r.body.items as Row[]) expect((await audits(i.id)).map((a) => [a.action, a.locationPath])).toEqual([['created', 'Warehouse > Bulk Storage']]);

    expect((await send('Item,Qty\nA,1')).body.message).toMatch(/Name/);
    expect((await send('Name\n')).body.message).toMatch(/empty/);
    expect((await send('Name\nX', viewer)).status).toBe(403);
  });
});

// =========================================================================================================
describe('Voice inventory with OpenAI stubbed (INV-057 to INV-066)', () => {
  const audio = Buffer.alloc(4000, 3);

  it('transcribe: too-small and missing recordings are refused; without an OpenAI key it answers TRANSCRIPTION_FAILED; with (stubbed) Whisper it returns the transcript and its normalized form', async () => {
    const { viewer } = await people();
    const send = (bytes: Buffer, type = 'audio/webm') => viewer.upload('/voice/transcribe').attach('audio', bytes, { filename: 'rec.webm', contentType: type });
    expect((await send(Buffer.alloc(500, 1))).body).toMatchObject({ error: 'FILE_TOO_SMALL' });
    expect((await viewer.post('/voice/transcribe', {})).body).toMatchObject({ error: 'NO_FILE_RECEIVED' });
    const noKey = await send(audio);
    expect(noKey.status).toBe(200);
    expect(noKey.body).toMatchObject({ transcript: '', errorCode: 'TRANSCRIPTION_FAILED' });
    expect(ai.audioCalls).toHaveLength(0);

    process.env.OPENAI_API_KEY = 'sk-test-not-a-real-key';
    try {
      resetInventoryApp(); // the Whisper client is made when the app starts
      ai.transcript = 'remove two lv ones from the van';
      const heard = await send(audio);
      expect(heard.body).toMatchObject({ transcript: 'remove two lv ones from the van', normalizedTranscript: 'remove 2 LV1 from the van' });
      expect(heard.body.errorCode).toBeUndefined();
      expect(heard.body.debug).toMatchObject({ receivedMime: 'audio/webm', receivedSize: 4000, conversionAttempted: true });
      expect(ai.audioCalls[0]).toMatchObject({ model: 'whisper-1', language: 'en' });
      expect(ai.audioCalls[0]!.prompt).toMatch(/LV1.*cat6/);

      ai.transcript = '';
      expect((await send(audio)).body).toMatchObject({ errorCode: 'EMPTY_TRANSCRIPT' });
      ai.transcribeError = new Error('Unsupported audio format');
      const bad = await send(audio);
      expect([bad.status, bad.body.error]).toEqual([400, 'FORMAT_ERROR']);
      ai.transcribeError = new Error('socket hang up');
      const failed = await send(audio);
      expect([failed.status, failed.body.error]).toEqual([500, 'TRANSCRIPTION_FAILED']);
    } finally {
      delete process.env.OPENAI_API_KEY;
      resetInventoryApp();
    }
  });

  it('the transcript normalizer turns spoken AV terms into inventory spellings', async () => {
    const { tech } = await people();
    const table: Array<[string, string]> = [
      ['LV one', 'LV1'], ['lv ones', 'LV1'], ['ap two', 'AP2'], ['cat six', 'cat6'], ['cat five e', 'cat5e'], ['cat six a', 'cat6a'],
      ['sixteen two wire', '16/2 wire'], ['18 2 speaker wire', '18/2 speaker wire'], ['two RJ45s', '2 RJ45'], ['h d m i cable', 'HDMI cable'],
      ['usb c', 'USB-C'], ['p o e injector', 'PoE injector'], ['unified access point', 'UniFi access point'], ['arachne switch', 'Araknis switch'],
      ['three quarter inch', '3/4 inch'], ['  ten   staples ', '10 staples'],
    ];
    for (const [spoken, written] of table) expect(normalizeInventoryTranscript(spoken), spoken).toBe(written);
    expect((await tech.post('/voice/normalize', { transcript: 'add three cat six' })).body).toEqual({ transcript: 'add three cat six', normalizedTranscript: 'add 3 cat6' });
    expect((await tech.post('/voice/normalize', {})).status).toBe(400);
  });

  it('parse sends the normalized transcript to GPT (stubbed) with the location names (not Projects) and the relevant catalog names, and falls back to “needs clarification” on bad output', async () => {
    const { admin, tech } = await people();
    await projectsLocation();
    const { folder } = await place(tech);
    const keystone = await addItem(tech, folder.id, { name: 'Cat6 Keystone', category: 'consumable', consumableStatus: 'good' });
    await admin.post('/voice-aliases', { spokenName: 'arc', canonicalName: 'Sonos Arc' });
    gpt({ action: 'remove', quantity: 2, rawItemText: 'Cat6 Keystone' });
    const parsed = (await tech.post('/voice/parse', { transcript: 'remove two cat six keystones' })).body;
    expect(parsed).toMatchObject({ transcript: 'remove two cat six keystones', normalizedTranscript: 'remove 2 cat6 keystones' });
    expect(parsed.command).toMatchObject({ action: 'remove', quantity: 2, rawItemText: 'Cat6 Keystone', confidence: 'high', needsClarification: false });
    expect(parsed.matchCandidates).toHaveLength(1);
    expect(parsed.matchCandidates[0]).toMatchObject({ id: keystone.id, label: 'Cat6 Keystone', folderName: 'Networking', locationName: 'Van Stock', locationSlug: 'van-stock', consumableStatus: 'good' });
    const call = ai.chatCalls[0]!;
    expect(call).toMatchObject({ model: 'gpt-5.1', response_format: { type: 'json_object' } });
    expect(call.messages[1]).toEqual({ role: 'user', content: 'remove 2 cat6 keystones' });
    expect(call.messages[0]!.content).toContain('Available locations are: "Van Stock", "Packout", "Warehouse".');
    expect(call.messages[0]!.content).not.toContain('"Projects"');
    expect(call.messages[0]!.content).toContain('Sonos Arc');

    // Over 50 catalog names: only those sharing a word with the transcript go in the prompt.
    await admin.post('/voice-aliases/upload-csv', { csvContent: ['spoken,item', ...Array.from({ length: 60 }, (_, n) => `w${n},Acme Widget ${n}`)].join('\n') });
    await tech.post('/voice/parse', { transcript: 'add one sonos arc' });
    const prompt = ai.chatCalls[1]!.messages[0]!.content;
    expect(prompt).toContain('PRODUCT CATALOG (1 matching products of 61 total)');
    expect(prompt).not.toContain('Acme Widget 7');

    ai.reply = 'this is not json';
    expect((await tech.post('/voice/parse', { transcript: 'mumble' })).body.command).toMatchObject({ needsClarification: true, clarificationReason: 'Could not parse command', confidence: 'low' });
    gpt({ action: 'item_create', quantity: null, rawItemText: null });
    expect((await tech.post('/voice/parse', { transcript: 'add something new' })).body.command).toMatchObject({ needsClarification: true, clarificationReason: 'item_name_missing' });
    gpt({ action: 'item_create', quantity: null, rawItemText: 'Fiber Patch', category: 'wire' });
    const create = (await tech.post('/voice/parse', { transcript: 'create a new item called fiber patch' })).body;
    expect([create.command.needsClarification, create.matchCandidates]).toEqual([false, []]);
    expect((await tech.post('/voice/parse', { transcript: '' })).status).toBe(500); // the app's answer to an empty transcript
  });

  it('matching filters by spoken location and folder, picks one candidate only at a score of 0.9 or more, otherwise item_ambiguous or item_not_found', async () => {
    const { tech } = await people();
    const { folder: net } = await place(tech, 'Van Stock', 'Networking');
    const { folder: bulk } = await place(tech, 'Warehouse', 'Bulk Storage');
    const vanBlue = await addItem(tech, net.id, { name: 'Keystone Jack Blue', quantity: 4 });
    await addItem(tech, net.id, { name: 'Keystone Jack White', quantity: 4 });
    const whBlue = await addItem(tech, bulk.id, { name: 'Keystone Jack Blue', quantity: 9 });
    const parse = async (fields: Row) => { gpt(fields); return (await tech.post('/voice/parse', { transcript: 'x' })).body; };

    const inWarehouse = await parse({ action: 'remove', quantity: 1, rawItemText: 'keystone jack blue', location: 'Warehouse' });
    expect([inWarehouse.command.needsClarification, inWarehouse.matchCandidates.map((c: Row) => c.id)]).toEqual([false, [whBlue.id]]);
    const byFolder = await parse({ action: 'remove', quantity: 1, rawItemText: 'keystone jack blue', folder: 'networking' });
    expect(byFolder.matchCandidates.map((c: Row) => c.id)).toEqual([vanBlue.id]);

    const ambiguous = await parse({ action: 'remove', quantity: 1, rawItemText: 'keystone jack', location: 'van' });
    expect(ambiguous.command).toMatchObject({ needsClarification: true, clarificationReason: 'item_ambiguous', confidence: 'medium' });
    expect(ambiguous.matchCandidates).toHaveLength(2);

    const missing = await parse({ action: 'remove', quantity: 1, rawItemText: 'flux capacitor' });
    expect(missing.command).toMatchObject({ needsClarification: true, clarificationReason: 'item_not_found', confidence: 'low' });
    expect(missing.matchCandidates).toEqual([]);
  });

  it('confirm applies add, remove, set or status (the change may be edited), refuses removing more than on hand, and audits voice_<action>', async () => {
    const { tech, techUser } = await people();
    const { folder } = await place(tech);
    const item = await addItem(tech, folder.id, { name: 'Voice Plate', quantity: 5 });
    const tape = await addItem(tech, folder.id, { name: 'Voice Tape', category: 'consumable', consumableStatus: 'good' });
    const cmd = (action: string, extra: Row = {}) => ({ action, quantity: 3, rawItemText: 'voice plate', location: 'unknown', confidence: 'high', needsClarification: false, ...extra });
    const confirm = (command: Row, chosenItemId = item.id) => tech.post('/voice/confirm', { command, chosenItemId, transcript: 'spoken words' });

    expect((await confirm(cmd('add'))).body.item).toMatchObject({ beforeQuantity: 5, afterQuantity: 8 });
    const over = await confirm(cmd('remove', { quantity: 10 }));
    expect([over.status, over.body.message]).toEqual([400, 'Cannot remove 10 items. Only 8 available.']);
    expect((await confirm(cmd('remove', { quantity: 2 }))).body.item.afterQuantity).toBe(6);
    expect((await confirm(cmd('set', { quantity: 2 }))).body.item.afterQuantity).toBe(2);
    expect((await confirm(cmd('add', { quantity: null }))).status).toBe(400);
    const status = await confirm(cmd('status', { quantity: null, statusChange: 'low' }), tape.id);
    expect(status.body.item).toMatchObject({ beforeStatus: 'good', afterStatus: 'low' });
    expect((await confirm(cmd('status', { quantity: null }), tape.id)).status).toBe(400);
    expect((await confirm(cmd('add'), 'missing')).status).toBe(404);

    expect((await itemRow(item.id))!.quantity).toBe(2);
    const rows = (await audits(item.id)).filter((a) => a.action.startsWith('voice_'));
    expect(rows.map((r) => [r.action, r.beforeValues, r.afterValues])).toEqual([
      ['voice_add', { quantity: 5 }, { quantity: 8 }], ['voice_remove', { quantity: 8 }, { quantity: 6 }], ['voice_set', { quantity: 6 }, { quantity: 2 }],
    ]);
    expect(rows[0]!.userId).toBe(techUser.id);
    expect((await audits(tape.id)).find((a) => a.action === 'voice_status')!.afterValues).toEqual({ status: 'low' });
  });

  it('voice create makes the item in the chosen folder (sundries start “good”) and voice delete removes one; both audited with the transcript', async () => {
    const { tech } = await people();
    const { folder } = await place(tech);
    const made = await tech.post('/voice/create', { itemName: 'Gaffer Tape', category: 'consumable', quantity: 0, folderId: folder.id, transcript: 'add a new item called gaffer tape' });
    expect(made.body.item).toMatchObject({ name: 'Gaffer Tape', folderId: folder.id, folderName: 'Networking', folderSlug: 'networking', locationSlug: 'van-stock', quantity: 0 });
    expect((await itemRow(made.body.item.id))!.consumableStatus).toBe('good');
    const device = (await tech.post('/voice/create', { itemName: 'Spare Router', category: 'device', quantity: 2, folderId: folder.id, transcript: 't' })).body.item;
    expect((await itemRow(device.id))!).toMatchObject({ quantity: 2, consumableStatus: null });
    const [createAudit] = await audits(made.body.item.id);
    expect(createAudit).toMatchObject({ action: 'voice_create', locationPath: 'Van Stock > Networking', afterValues: { name: 'Gaffer Tape', category: 'consumable', quantity: 0, folder: 'Networking', transcript: 'add a new item called gaffer tape' } });
    expect((await tech.post('/voice/create', { itemName: 'X', category: 'device', folderId: 'missing', transcript: 't' })).status).toBe(404);

    const gone = await tech.post('/voice/delete', { itemId: device.id, transcript: 'delete the spare router' });
    expect(gone.body).toMatchObject({ success: true, deletedItem: { id: device.id, name: 'Spare Router', quantity: 2 } });
    expect(await itemRow(device.id)).toBeUndefined();
    expect((await audits(device.id)).find((a) => a.action === 'voice_delete')).toMatchObject({
      beforeValues: { name: 'Spare Router', category: 'device', quantity: 2, folder: 'Networking' }, afterValues: { deleted: true, transcript: 'delete the spare router' },
    });
    expect((await tech.post('/voice/delete', { itemId: device.id, transcript: 't' })).status).toBe(404);
  });

  it('product catalog: a D-Tools CSV (Brand + Model) becomes Model → “Brand Model”, de-duplicated; a two-column CSV with or without a header; add, replace all, list and delete', async () => {
    const { admin } = await people();
    const dtools = '﻿Brand,Model,Part Number,Short Description\nAraknis,AN-310-SW-8-POE,AN-310,Switch\nAraknis,AN-310-SW-8-POE,AN-310,Switch again\nSonos,Arc,ARCG1,Soundbar\n,NoBrand,,\n';
    const r = await admin.post('/voice-aliases/upload-csv', { csvContent: dtools });
    expect(r.body).toMatchObject({ success: true, count: 2, format: 'd-tools' });
    const list = async () => ((await admin.get('/voice-aliases')).body as Row[]).map((a) => [a.spokenName, a.canonicalName]);
    expect(await list()).toEqual([['AN-310-SW-8-POE', 'Araknis AN-310-SW-8-POE'], ['Arc', 'Sonos Arc']]);

    expect((await admin.post('/voice-aliases/upload-csv', { csvContent: 'Spoken Name,Item Name\nlv one,LV1 Bracket\n' })).body).toMatchObject({ count: 1, format: 'simple' });
    expect((await admin.post('/voice-aliases/upload-csv', { csvContent: 'cat six,Cat6 Cable\n' })).body).toMatchObject({ count: 1, format: 'simple' });
    expect(await list()).toHaveLength(4);
    expect((await admin.post('/voice-aliases/upload-csv', { csvContent: 'big amp,Sonos Amp\n', replaceExisting: true })).body.count).toBe(1);
    expect(await list()).toEqual([['big amp', 'Sonos Amp']]);
    expect((await admin.post('/voice-aliases/upload-csv', { csvContent: 'one column only\n' })).status).toBe(400);
    expect((await admin.post('/voice-aliases/upload-csv', {})).status).toBe(400);

    const added = (await admin.post('/voice-aliases', { spokenName: '  door hub ', canonicalName: ' UniFi Access Hub ' })).body;
    expect([added.spokenName, added.canonicalName]).toEqual(['door hub', 'UniFi Access Hub']);
    expect((await admin.post('/voice-aliases', { spokenName: 'x' })).status).toBe(400);
    await admin.del(`/voice-aliases/${added.id}`);
    expect(await list()).toEqual([['big amp', 'Sonos Amp']]);
  });
});

// =========================================================================================================
describe('SMS bridge with GPT and ClickSend stubbed (INV-067 to INV-072)', () => {
  const PHONE = '+12675550101';
  async function bridge() {
    const p = await people();
    await p.admin.patch('/settings', { smsEnabled: true });
    expect((await p.admin.post('/sms/approved-numbers', { phone: PHONE, label: 'Terry' })).status).toBe(201);
    const { folder } = await place(p.tech, 'Van Stock', 'Networking');
    const keystone = await addItem(p.tech, folder.id, { name: 'Cat6 Keystone', quantity: 4 });
    return { ...p, folder, keystone };
  }
  const sms = (a: Inv, body: Row) => a.post('/sms/inbound', body);
  const logs = async () => db.select().from(smsLogs).orderBy(smsLogs.createdAt);

  it('inbound texts (changed: behind ProTech OS sign-in): off does nothing; unknown senders and empty texts are rejected and logged; an approved sender’s text is applied and logged; always 200', async () => {
    const { admin, tech } = await people();
    const keystone = await addItem(tech, (await place(tech)).folder.id, { name: 'Cat6 Keystone', quantity: 4 });
    expect((await request(app).post('/api/inventory/sms/inbound').send({ from: PHONE, body: 'x' })).status).toBe(401);
    const off = await sms(tech, { from: PHONE, body: 'add 5 cat6 keystones', message_id: 'm0' });
    expect([off.status, off.body]).toEqual([200, { success: false, message: 'SMS bridge is disabled' }]);
    expect(await logs()).toEqual([]);

    await admin.patch('/settings', { smsEnabled: true });
    expect((await sms(tech, { from: '+19995550000', body: 'add 5 cat6 keystones', message_id: 'm1' })).status).toBe(200);
    await admin.post('/sms/approved-numbers', { phone: PHONE });
    expect((await sms(tech, { from: PHONE, body: '   ', message_id: 'm2' })).status).toBe(200);

    gpt({ action: 'add', quantity: 5, rawItemText: 'Cat6 Keystone', location: 'Van Stock' });
    expect((await sms(tech, { from: '00 1267 555 0101', body: 'add 5 cat6 keystones to the van', message_id: 'm3' })).body).toEqual({ success: true });
    expect((await itemRow(keystone.id))!.quantity).toBe(9);
    expect(ai.chatCalls[0]!.messages[1]!.content).toBe('add 5 cat6 keystones to the van');

    const rows = await logs();
    expect(rows.map((r) => [r.messageId, r.senderPhone, r.status, r.rejectionReason])).toEqual([
      ['m1', '+19995550000', 'rejected', 'not_in_approved_list'], ['m2', PHONE, 'rejected', 'empty_message'], ['m3', PHONE, 'accepted', null],
    ]);
    expect(rows[0]!.messageBody).toBeNull();
    expect(rows[2]!.result).toMatchObject({ itemId: keystone.id, action: 'add', beforeQuantity: 4, afterQuantity: 9, locationPath: 'Van Stock > Networking' });
    const applied = (await audits(keystone.id)).find((a) => a.action === 'sms_add')!;
    expect(applied).toMatchObject({ id: rows[2]!.auditLogId, userId: null, beforeValues: { quantity: 4 }, afterValues: { quantity: 9 } });

    // A text that GPT cannot read is logged as failed, still answered 200.
    ai.reply = 'garbage';
    expect((await sms(tech, { from: PHONE, body: 'blah', message_id: 'm4' })).status).toBe(200);
    expect((await logs()).at(-1)).toMatchObject({ status: 'failed', rejectionReason: 'Could not parse command from message text' });
  });

  // BUG (INV-067/072): storage.getSmsApprovedNumber (server/inventory/storage.ts:617-623) falls back to a suffix
  // match on digits, and `storedDigits.endsWith(digits)` is true for an empty sender ("" has no digits) and for
  // any short tail of an approved number ("0101"), so those senders are treated as approved and their text
  // changes stock. Fix: require a non-empty sender with at least 10 digits and compare whole numbers (e.g. the
  // last 10 digits of both, or the E.164 form only), never a suffix of the sender.
  it('a sender with no number, or only the last digits of an approved number, is not treated as approved', async () => {
    const { tech, keystone } = await bridge();
    gpt({ action: 'add', quantity: 1, rawItemText: 'Cat6 Keystone', location: 'Van Stock' });
    await sms(tech, { from: '', body: 'add 1 cat6 keystone', message_id: 'anon-1' });
    await sms(tech, { from: '0101', body: 'add 1 cat6 keystone', message_id: 'anon-2' });
    expect((await itemRow(keystone.id))!.quantity).toBe(4);
    expect((await logs()).map((r) => r.status)).toEqual(['rejected', 'rejected']);
  });

  it('SMS safety: unclear or low-confidence commands, item create and item delete are refused; one match needs 0.6, several need 0.9; removing more than on hand is refused', async () => {
    const { admin, tech, keystone } = await bridge();
    const place2 = async (folder: string) => (await place(tech, 'Van Stock', folder)).folder.id;
    const bracket = await addItem(tech, await place2('Misc'), { name: 'Ortho Bracket Large Black', quantity: 2 });
    const plate = await addItem(tech, await place2('Power'), { name: 'Wall Plate', quantity: 3 });
    const blue = await addItem(tech, await place2('Control'), { name: 'Keystone Jack Blue', quantity: 5 });
    const white = await addItem(tech, await place2('Control'), { name: 'Keystone Jack White', quantity: 5 });
    const fish = await addItem(tech, await place2('Tools'), { name: 'Fish Tape', quantity: 3 });
    const run = async (fields: Row) => { gpt(fields); return (await admin.post('/sms/test', { message: 'text' })).body; };

    expect((await run({ needsClarification: true, clarificationReason: 'item_name_missing', rawItemText: null })).error).toBe('item_name_missing');
    expect((await run({ confidence: 'low', rawItemText: 'Cat6 Keystone' })).error).toBe('Command was unclear');
    expect((await run({ action: 'item_create', rawItemText: 'New Thing' })).error).toMatch(/Item creation is not supported via SMS/);
    expect((await run({ action: 'item_delete', rawItemText: 'Cat6 Keystone' })).error).toMatch(/Item deletion is not supported via SMS/);
    expect((await run({ action: 'add', quantity: 1, rawItemText: null })).error).toBe('No item name found in message');
    // One weak match (0.4) is not used.
    expect((await run({ action: 'remove', quantity: 1, rawItemText: 'bracket', folder: 'Misc' })).error).toMatch(/No close match found for "bracket"/);
    // One match at 0.8 is used.
    expect((await run({ action: 'remove', quantity: 1, rawItemText: 'wall plate white', folder: 'Power' })).success).toBe(true);
    // Two matches at 0.8: refused; an exact name (1.0) wins over a 0.67 match.
    expect((await run({ action: 'remove', quantity: 1, rawItemText: 'keystone jack', folder: 'Control' })).error).toMatch(/Multiple items matched/);
    expect((await run({ action: 'remove', quantity: 1, rawItemText: 'keystone jack blue', folder: 'Control' })).result).toMatchObject({ itemId: blue.id, afterQuantity: 4 });
    expect((await run({ action: 'remove', quantity: 50, rawItemText: 'fish tape', folder: 'Tools' })).error).toBe('Cannot remove 50 items. Only 3 available.');
    expect((await run({ action: 'status', quantity: null, rawItemText: 'fish tape', folder: 'Tools' })).error).toBe('Status change not specified');

    expect([bracket, plate, blue, white, fish, keystone].map((i) => i.id)).toHaveLength(6);
    expect(await Promise.all([bracket, plate, blue, white, fish, keystone].map(async (i) => (await itemRow(i.id))!.quantity))).toEqual([2, 2, 4, 5, 3, 4]);
  });

  it('SMS auto-create: add or set with a named location and no good match makes the item in that location’s first top-level folder, or a new General folder; audited sms_item_create', async () => {
    const { admin, tech } = await bridge();
    const run = async (fields: Row) => { gpt(fields); return (await admin.post('/sms/test', { message: 'text' })).body; };
    const made = await run({ action: 'add', quantity: 2, rawItemText: 'Flux Capacitor', location: 'Warehouse' });
    expect(made.result).toMatchObject({ action: 'item_create', itemName: 'Flux Capacitor', beforeQuantity: 0, afterQuantity: 2, locationPath: 'Warehouse > Bulk Storage' });
    const created = await itemRow(made.result.itemId);
    expect(created).toMatchObject({ category: 'equipment', quantity: 2 });
    expect((await audits(made.result.itemId))[0]).toMatchObject({ action: 'sms_item_create', userId: null, afterValues: { quantity: 2, category: 'equipment', createdVia: 'sms_auto' } });

    await admin.post('/locations', { type: 'van', name: 'Empty Truck' });
    const general = await run({ action: 'set', quantity: 4, rawItemText: 'Ladder Hooks', location: 'Empty Truck', category: 'device' });
    expect(general.result.locationPath).toBe('Empty Truck > General');
    expect((await itemRow(general.result.itemId))).toMatchObject({ category: 'device', quantity: 4 });

    // A weak match (below 0.6) in that location also makes a new item instead of guessing.
    const { folder: bulk } = await place(tech, 'Warehouse', 'Bulk Storage');
    const bracket = await addItem(tech, bulk.id, { name: 'Ortho Bracket Large Black', quantity: 2 });
    const weak = await run({ action: 'add', quantity: 1, rawItemText: 'bracket', location: 'Warehouse' });
    expect(weak.result).toMatchObject({ action: 'item_create', itemName: 'bracket' });
    expect((await itemRow(bracket.id))!.quantity).toBe(2);
    expect((await audits(weak.result.itemId))[0]!.action).toBe('sms_item_create');

    expect((await run({ action: 'remove', quantity: 1, rawItemText: 'Unobtainium', location: 'Warehouse' })).error).toBe('No item found matching "Unobtainium" in "Warehouse"');
  });

  it('a repeated ClickSend message ID is processed once', async () => {
    const { tech, keystone } = await bridge();
    gpt({ action: 'add', quantity: 1, rawItemText: 'Cat6 Keystone', location: 'Van Stock' });
    const first = await sms(tech, { from: PHONE, body: 'add 1 cat6 keystone', message_id: 'cs-42' });
    const again = await sms(tech, { from: PHONE, body: 'add 1 cat6 keystone', message_id: 'cs-42' });
    expect(first.body).toEqual({ success: true });
    expect(again.body.message).toMatch(/^Already process(ing|ed)$/);
    expect((await itemRow(keystone.id))!.quantity).toBe(5);
    expect(ai.chatCalls).toHaveLength(1);
    expect((await logs()).filter((r) => r.messageId === 'cs-42')).toHaveLength(1);
  });

  it('replies (changed: held until OUTBOUND_ENABLED): nothing is sent while outbound is off; then each text gets a ClickSend (stubbed) reply with the summary and a +1 from-number', async () => {
    const { admin, tech } = await bridge();
    await admin.patch('/settings', { clicksendUsername: 'protech', clicksendApiKey: 'test-key', clicksendNumber: '(267) 555-0199' });
    gpt({ action: 'add', quantity: 5, rawItemText: 'Cat6 Keystone', location: 'Van Stock' });
    await sms(tech, { from: PHONE, body: 'add 5 cat6 keystones', message_id: 'r1' });
    await new Promise((r) => setTimeout(r, 200));
    expect(outside).toEqual([]);

    process.env.OUTBOUND_ENABLED = 'true';
    outsideAnswer = async () => new Response(JSON.stringify({ response_code: 'SUCCESS', data: { messages: [{ status: 'SUCCESS' }] } }), { headers: { 'Content-Type': 'application/json' } });
    try {
      await sms(tech, { from: PHONE, body: 'add 5 cat6 keystones', message_id: 'r2' });
      expect(await waitFor(() => outside.length === 1)).toBe(true);
      gpt({ action: 'remove', quantity: 2, rawItemText: 'Cat6 Keystone', location: 'Van Stock' });
      await sms(tech, { from: PHONE, body: 'used 2 cat6 keystones', message_id: 'r3' });
      gpt({ action: 'set', quantity: 3, rawItemText: 'Cat6 Keystone', location: 'Van Stock' });
      await sms(tech, { from: PHONE, body: 'there are 3 cat6 keystones', message_id: 'r4' });
      gpt({ confidence: 'low', rawItemText: 'Cat6 Keystone' });
      await sms(tech, { from: PHONE, body: 'hmm', message_id: 'r5' });
      expect(await waitFor(() => outside.length === 4)).toBe(true);

      const sent = outside.map((c) => ({ url: c.url, auth: (c.init?.headers as Record<string, string>).Authorization, msg: JSON.parse(String(c.init?.body)).messages[0] }));
      for (const s of sent) {
        expect(s.url).toBe('https://rest.clicksend.com/v3/sms/send');
        expect(s.auth).toBe(`Basic ${Buffer.from('protech:test-key').toString('base64')}`);
        expect(s.msg).toMatchObject({ to: PHONE, from: '+12675550199', source: 'inventory-app' });
      }
      expect(sent.map((s) => s.msg.body)).toEqual([
        'Added 5 Cat6 Keystone: 9 → 14 (Van Stock > Networking)',
        'Removed 2 Cat6 Keystone: 14 → 12 (Van Stock > Networking)',
        'Cat6 Keystone: qty set to 3 (Van Stock > Networking)',
        'Could not process: Command was unclear',
      ]);
    } finally {
      delete process.env.OUTBOUND_ENABLED;
      outsideAnswer = null;
      outside.length = 0;
    }
  });

  it('SMS settings: approved numbers (E.164 check, no duplicates), a test command through the pipeline logged as test-…, and SMS logs filtered by status', async () => {
    const { admin, keystone } = await bridge();
    expect((await admin.post('/sms/approved-numbers', { phone: 'not a phone' })).status).toBe(400);
    expect((await admin.post('/sms/approved-numbers', {})).status).toBe(400);
    expect((await admin.post('/sms/approved-numbers', { phone: '+1 267 555 0101' })).status).toBe(409);
    const uk = await admin.post('/sms/approved-numbers', { phone: '0044 20 7946 0958', label: 'UK' });
    expect([uk.status, uk.body.phone, uk.body.label]).toEqual([201, '+442079460958', 'UK']);
    expect(((await admin.get('/sms/approved-numbers')).body as Row[]).map((n) => n.phone)).toEqual([PHONE, '+442079460958']);
    await admin.del(`/sms/approved-numbers/${uk.body.id}`);
    expect((await admin.get('/sms/approved-numbers')).body).toHaveLength(1);

    const saved = await admin.patch('/settings', { clicksendUsername: 'protech', clicksendApiKey: 'k', clicksendNumber: '2675550199' });
    expect(saved.body).toMatchObject({ smsEnabled: true, clicksendUsername: 'protech', clicksendNumber: '2675550199' });

    gpt({ action: 'remove', quantity: 1, rawItemText: 'Cat6 Keystone', location: 'Van Stock' });
    const test = await admin.post('/sms/test', { message: 'used one cat6 keystone' });
    expect(test.body).toMatchObject({ success: true, result: { itemId: keystone.id, beforeQuantity: 4, afterQuantity: 3 } });
    gpt({ confidence: 'low', rawItemText: 'x' });
    await admin.post('/sms/test', { message: 'eh', senderPhone: '+15550001111' });
    expect((await admin.post('/sms/test', {})).status).toBe(400);
    const rows = await logs();
    expect(rows.map((r) => [r.messageId?.startsWith('test-'), r.senderPhone, r.status])).toEqual([[true, '+10000000000', 'accepted'], [true, '+15550001111', 'failed']]);
    expect(((await admin.get('/sms/logs?status=failed')).body as Row[]).map((r) => r.messageBody)).toEqual(['eh']);
    expect((await admin.get('/sms/logs?limit=1')).body).toHaveLength(1);
  });
});

// =========================================================================================================
describe('Projects legacy status webhook (INV-073)', () => {
  it('Locker creates the Projects location, project folder and item and combines same-name items; Inventory moves stock in; Van removes it and the empty folder; all audited; a wrong key is refused', async () => {
    const { tech } = await people();
    process.env.PROJECTS_API_KEY = internalProjectsKey();
    try {
      const hook = async (body: Row) => { const r = await receiver('/api/integrations/projects/webhook', body); return { status: r.status, body: await r.json() }; };
      expect((await receiver('/api/integrations/projects/webhook', { projectName: 'x', itemName: 'y', status: 'Locker' }, { key: 'wrong' })).status).toBe(401);
      expect(await db.select().from(locations).where(eq(locations.name, 'Projects'))).toEqual([]);

      const locker = await hook({ projectName: 'Smith Theater', itemName: 'Sonos Amp', quantity: 2, status: 'Locker', itemId: 'line-1', category: 'device' });
      expect(locker.body).toMatchObject({ success: true, action: 'item_created', details: { projectName: 'Smith Theater', itemName: 'Sonos Amp' } });
      const projects = (await db.select().from(locations).where(eq(locations.name, 'Projects')))[0]!;
      expect(projects).toMatchObject({ slug: 'projects', type: 'warehouse', sortOrder: 999 });
      const amp = (await itemRow(locker.body.details.itemId))!;
      expect(amp).toMatchObject({ quantity: 2, category: 'device', projectStatus: 'locker', sourceItemId: 'line-1', folderId: locker.body.details.folderId });

      expect((await hook({ projectName: 'Smith Theater', itemName: 'Sonos Amp', quantity: 3, status: 'Locker', itemId: 'line-1' })).body.action).toBe('item_updated');
      expect((await itemRow(amp.id))!.quantity).toBe(3);
      expect((await hook({ projectName: 'Smith Theater', itemName: 'sonos amp', quantity: 5, status: 'Locker' })).body.details.itemId).toBe(amp.id);
      expect((await itemRow(amp.id))!.quantity).toBe(8);

      const { folder: bulk } = await place(tech, 'Warehouse', 'Bulk Storage');
      const mount = await addItem(tech, bulk.id, { name: 'Wall Mount', quantity: 1 });
      const moved = await hook({ projectName: 'Jones Kitchen', itemName: 'Wall Mount', quantity: 1, status: 'Inventory', itemId: 'line-2' });
      expect(moved.body).toMatchObject({ action: 'item_moved', details: { itemId: mount.id, movedFrom: 'Warehouse > Bulk Storage' } });
      expect((await itemRow(mount.id))!).toMatchObject({ folderId: moved.body.details.folderId, originFolderId: bulk.id, sourceItemId: 'line-2', projectStatus: 'inventory' });

      const ghost = await hook({ projectName: 'Smith Theater', itemName: 'Ghost Item', quantity: 1, status: 'Inventory' });
      expect(ghost.body.action).toBe('item_created');
      expect((await audits(ghost.body.details.itemId))[0]!.afterValues).toMatchObject({ note: 'Item not found in existing inventory, created new' });

      const van = await hook({ projectName: 'Jones Kitchen', itemName: 'Wall Mount', quantity: 1, status: 'Van', itemId: 'line-2' });
      expect(van.body).toMatchObject({ action: 'item_removed', details: { itemId: mount.id, folderDeleted: true } });
      expect(await itemRow(mount.id)).toBeUndefined();
      expect((await db.select().from(folders).where(eq(folders.name, 'Jones Kitchen')))).toEqual([]);
      expect((await hook({ projectName: 'No Such Job', itemName: 'Wall Mount', status: 'On-Site' })).body).toMatchObject({ action: 'no_action', details: { folderDeleted: false } });
      expect((await hook({ projectName: 'Smith Theater', itemName: 'Sonos Amp', status: 'Shipped' })).status).toBe(400);

      const all = await db.select().from(auditLogs);
      const summary = all.map((a) => `${a.action} ${a.entityType} ${a.entityName}`);
      expect(summary).toEqual(expect.arrayContaining(['create location Projects', 'create folder Smith Theater', 'create item Sonos Amp', 'update item Sonos Amp',
        'create folder Jones Kitchen', 'move item Wall Mount', 'delete item Wall Mount', 'delete folder Jones Kitchen']));
      expect(all.filter((a) => ['create', 'update', 'move', 'delete'].includes(a.action)).every((a) => a.userId === null)).toBe(true);
    } finally {
      delete process.env.PROJECTS_API_KEY;
    }
    // Inside ProTech OS a signed-in person still needs the key.
    expect((await tech.post('/integrations/projects/webhook', { projectName: 'x', itemName: 'y', status: 'Locker' })).status).toBe(401);
  });
});

// =========================================================================================================
describe('MCP bot access (INV-086, INV-087, INV-090, changed: one ProTech OS MCP endpoint)', () => {
  // 77 since SPN-062 added inventory_check_availability (platform review 5.1).
  it('the app’s tools are on the ProTech OS MCP endpoint as inventory_*: 76 of the 80 (the four user tools are dropped), plus check_availability', async () => {
    const { token } = await botUser('admin', 'GrokBot');
    const names = (await toolNames(token)).filter((n) => n.startsWith('inventory_'));
    expect(names).toHaveLength(77);
    for (const n of ['inventory_check_availability', 'inventory_search_items', 'inventory_create_item', 'inventory_sync_project_item', 'inventory_send_test_reserved_conflict_alert', 'inventory_run_sms_command']) expect(names).toContain(n);
    const listed = await request(app).post('/mcp').set('Authorization', `Bearer ${token}`).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect((listed.body.result.tools as Row[]).filter((t) => t.name.startsWith('inventory_'))).toHaveLength(77);
    // A tool call goes through the app's own route: same validation and audit as the UI.
    const locs = await tool(token, 'list_locations', {});
    const made = await tool(token, 'create_item', { data: { folderId: (await tool(token, 'list_folders', { query: { locationId: locs[0].id } }))[0].id, name: 'Bot Item', category: 'device', quantity: 1 } });
    expect((await audits(made.id))[0]).toMatchObject({ action: 'created', entityName: 'Bot Item' });
  });

  it('role filtering and live re-check: a view-level token sees only read tools (plus transcribe, normalize, parse); technicians are refused admin tools; a role change applies to the next call', async () => {
    const viewer = await botUser('viewer', 'Viewer Bot');
    const names = (await toolNames(viewer.token)).filter((n) => n.startsWith('inventory_'));
    for (const n of ['inventory_get_item', 'inventory_transcribe_audio', 'inventory_normalize_transcript', 'inventory_parse_voice_command']) expect(names).toContain(n);
    for (const n of ['inventory_create_item', 'inventory_update_item', 'inventory_confirm_voice_command', 'inventory_delete_item']) expect(names).not.toContain(n);
    expect((await request(app).post('/api/agent/tools/inventory_create_item').set('Authorization', `Bearer ${viewer.token}`).send({ data: {} })).status).toBe(403);

    const tech = await botUser('technician', 'Tech Bot');
    const settings = await mcpCall(tech.token, 'get_settings');
    expect(settings).toMatchObject({ isError: true });
    expect(settings.text).toMatch(/Admin access required/);
    expect((await mcpCall(tech.token, 'list_locations')).isError).toBe(false);

    const [vaRole] = await db.select().from(coreUsers).where(eq(coreUsers.id, viewer.user.id));
    await db.update(coreUsers).set({ roleId: vaRole!.roleId }).where(eq(coreUsers.id, tech.user.id)); // now view only
    expect((await request(app).post('/api/agent/tools/inventory_create_item').set('Authorization', `Bearer ${tech.token}`).send({ data: {} })).status).toBe(403);
    await db.update(coreUsers).set({ isActive: false }).where(eq(coreUsers.id, tech.user.id));
    expect((await request(app).post('/api/agent/tools/inventory_list_locations').set('Authorization', `Bearer ${tech.token}`).send({})).status).toBe(401);
  });

  it('safety: bots cannot skip the audit log or defer alerts, and get_settings redacts saved secrets', async () => {
    const { admin } = await people();
    const bot = await botUser('technician', 'Safety Bot');
    const api = inventoryApi(bot.token);
    const { folder } = await place(admin);
    const tape = await addItem(admin, folder.id, { name: 'Bot Tape', category: 'consumable', consumableStatus: 'good' });
    const r = await api.patch(`/api/items/${tape.id}`, { consumableStatus: 'low', skipAuditLog: true, deferAlerts: true });
    expect(r.status).toBe(200);
    expect(r.body.pendingAlerts).toBeUndefined();
    expect((await audits(tape.id)).filter((a) => a.action === 'updated')).toHaveLength(1);
    expect((await inventoryAlerts()).length).toBeGreaterThan(0);
    // The same through the MCP tool.
    await tool(bot.token, 'update_item', { id: tape.id, data: { consumableStatus: 'good', skipAuditLog: true } });
    expect((await audits(tape.id)).filter((a) => a.action === 'updated')).toHaveLength(2);

    await admin.patch('/settings', { clicksendApiKey: 'secret-key-1', slackWebhookUrl: 'https://hooks.slack.com/services/secret', clicksendUsername: 'protech' });
    const adminBot = await botUser('admin', 'Admin Bot');
    const settings = await tool(adminBot.token, 'get_settings', {});
    expect(settings).toMatchObject({ clicksendApiKey: '[redacted]', slackWebhookUrl: '[redacted]', clicksendUsername: 'protech' });
  });
});

// =========================================================================================================
describe('Platform (INV-091)', () => {
  it('health answers at once (changed: behind ProTech OS sign-in, like every Inventory route)', async () => {
    const { viewer } = await people();
    expect((await viewer.get('/health')).body).toEqual({ status: 'ok' });
    expect((await request(app).get('/api/inventory/health')).status).toBe(401);
  });

  it('nothing in this file reached an outside host', () => {
    expect(outside).toEqual([]);
  });
});
