import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog, notifications, userPermissionOverrides } from '@shared/schema';
import { folders, items, locations } from '@shared/schema/inventory';
import { featureSettings, projects, items as projectItems } from '@shared/schema/projects';
import { app, db, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeEach(async () => { await resetDb(); });
const call = (token: string, name: string, args: object = {}) =>
  request(app).post('/api/agent/tools/inventory_' + name).set('Authorization', 'Bearer ' + token).send(args);
const names = async (token: string) => (await listTools(token)).map(t => t.name);

it('restricts the audit name picker to Inventory managers and blocks sync before entering the service-key bridge', async () => {
  const { mint, bot } = await botTokens('Audit picker fixture', 'admin');
  const token = await mint(['inventory:read']);
  expect(await names(token)).toContain('inventory_audit_user_choices');
  const { body } = await call(token, 'audit_user_choices', { query: 'picker' }).expect(200);
  expect(body.result.items).toEqual([{ id: bot.id, name: 'Audit picker fixture' }]);
  const tech = await botTokens('Fixture tech', 'technician');
  const writer = await tech.mint(['inventory:write']);
  const available = await names(writer);
  for (const name of ['audit_user_choices', 'sync_project_item', 'get_settings']) {
    expect(available).not.toContain('inventory_' + name);
    await call(writer, name).expect(403);
  }
});

it('reports physical stock separately from project demand, guards both permissions, and never syncs notes', async () => {
  const { mint, bot } = await botTokens();
  const only = await mint(['inventory:read']);
  const both = await mint(['inventory:read', 'projects:read']);
  const ids = { projectId: 'job', projectItemIds: ['held-line', 'unknown', 'held-line'] };
  await db.insert(projects).values({ id: 'job', name: 'Project A' });
  await db.insert(projectItems).values([
    { id: 'held-line', projectId: 'job', itemName: 'Receiver', inventoryReservedNote: 'old note' },
    { id: 'pending-line', projectId: 'job', itemName: 'Mount', lastUpdatedStatus1: 'Inventory', qtyRequired: 2 },
  ]);
  await db.insert(locations).values({ id: 'projects', name: 'Projects' });
  await db.insert(folders).values({ id: 'shelf', locationId: 'projects', name: 'Shelf A' });
  await db.insert(items).values({ name: 'Receiver', folderId: 'shelf', sourceItemId: 'held-line', category: 'equipment', quantity: 3, cost: '120.99' });
  const enable = async (enabled: boolean) => db.insert(featureSettings).values({ id: 'inventory_app', enabled })
    .onConflictDoUpdate({ target: featureSettings.id, set: { enabled } });
  await enable(false);
  expect((await call(both, 'project_reserved_notes', ids).expect(200)).body.result).toEqual({ connected: false, items: [] });
  await enable(true);
  expect(await listTools(both)).toContainEqual(expect.objectContaining({
    name: 'inventory_project_reserved_notes',
    description: expect.stringMatching(/Missing or withheld.*mismatched refresh.*physical stock/),
  }));
  expect(await names(only)).not.toContain('inventory_project_reserved_notes');
  await call(only, 'project_reserved_notes', ids).expect(403);
  await call(only, 'reservation_overview', { projectId: 'job' }).expect(403);
  await call(both, 'reservation_overview', { conflict: randomUUID() }).expect(400);
  expect((await call(only, 'reservation_overview').expect(200)).body.result).toMatchObject({ connected: false, pending: null, folders: [{ unitCount: 3, links: [] }] });
  const overview = await call(both, 'reservation_overview', { projectId: 'job' }).expect(200);
  expect(overview.body.result).toMatchObject({ connected: true, pending: [{ projectItemId: 'pending-line', quantity: 2 }], folders: [{ unitCount: 3, links: [{ projectId: 'job' }] }] });
  const result = await call(both, 'project_reserved_notes', ids).expect(200);
  expect(result.body.result.items).toEqual([{ projectItemId: 'held-line', note: expect.stringContaining('Reserved for Shelf A') }, { projectItemId: 'unknown', note: null }]);
  expect(result.text + overview.text).not.toContain('120.99');
  expect((await call(both, 'project_reserved_notes', { ...ids, projectId: 'wrong' })).body.result.items[0].note).toBeNull();
  expect(await db.select().from(projectItems).where(eq(projectItems.id, 'held-line'))).toMatchObject([{ inventoryReservedNote: 'old note' }]);
  await db.insert(userPermissionOverrides).values({ userId: bot.id, module: 'projects', level: 'none' });
  await call(both, 'project_reserved_notes', ids).expect(403);
});

it('deduplicates a private test for the token owner and excludes webhook, recipient and message inputs', async () => {
  const { mint, bot } = await botTokens();
  const writer = await mint(['inventory:write']);
  const reader = await mint(['inventory:read']);
  const name = 'send_private_reservation_test';
  const args = { requestId: randomUUID() };
  await call(reader, name, args).expect(403);
  for (const extra of [{ userId: randomUUID() }, { url: 'https://example.test' }, { title: 'arbitrary' }]) {
    await call(writer, name, { ...args, ...extra }).expect(400);
  }
  expect((await call(writer, name, args).expect(200)).body.result.created).toBe(true);
  expect((await call(writer, name, args).expect(200)).body.result.created).toBe(false);
  expect(await db.select().from(notifications)).toMatchObject([{ userId: bot.id, module: 'inventory', kind: 'test', title: '[TEST] Reserved stock conflict' }]);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'tool.inventory_' + name))).toContainEqual(expect.objectContaining({ actorUserId: bot.id, actorKind: 'bot' }));
});
