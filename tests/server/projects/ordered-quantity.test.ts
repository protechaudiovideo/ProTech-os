import { expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { itemActivityLog, items, projects } from '@shared/schema/projects';
import { resetProjectsApp } from '../../../server/projects';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { botTokens, callTool, listTools } from './bot-tools';

it('describes partial orders to Projects writers and rejects changes from read-only callers', async () => {
  await resetDb();
  resetProjectsApp();
  const { mint } = await botTokens();
  const reader = await mint(['projects:read']);
  const writer = await mint(['projects:read', 'projects:write']);
  const [project] = await db.insert(projects).values({ name: 'Theater' }).returning();
  const [{ id }] = await db.insert(items).values({ projectId: project.id, qtyOrdered: 0, qtyRequired: 3 }).returning();
  const args = { id, body: { lastUpdatedStatus1: 'Ordered', qtyOrdered: 1 } };
  expect((await listTools(reader)).some(t => t.name === 'projects_update_item')).toBe(false);
  expect((await callTool(reader, 'update_item', args)).isError).toBe(true);
  expect((await callTool(reader, 'get_item', { id })).json.qtyOrdered).toBe(0);
  expect((await listTools(writer)).find(t => t.name === 'projects_update_item')).toMatchObject({
    description: expect.stringContaining('qtyOrdered'),
    inputSchema: { properties: { body: { properties: { qtyOrdered: { description: expect.stringContaining('zero') } } } } },
  });
});

it.each(['staff', 'MCP'])('PRJ-054 keeps explicit orders and only fills omitted quantities through %s', async (caller) => {
  await resetDb();
  resetProjectsApp();
  await createUser({ email: 'pm@example.test', role: 'project_manager' });
  const pm = await loggedIn('pm@example.test');
  const { mint } = await botTokens();
  const writer = await mint(['projects:read', 'projects:write']);
  const [project] = await db.insert(projects).values({ name: 'Den audio' }).returning();
  const patch = async (id: string, body: Record<string, unknown>) => {
    if (caller === 'MCP') {
      const result = await callTool(writer, 'update_item', { id, body });
      expect(result.isError, result.text).toBe(false);
      return result.json;
    }
    const result = await pm.patch('/api/projects/items/' + id).send(body);
    expect(result.status).toBe(200);
    return result.body;
  };
  for (const [change, expected] of [
    [{ qtyOrdered: 2 }, 2],
    [{ qtyOrdered: 0 }, 0],
    [{}, 5],
    [{ qtyRequired: 7 }, 7],
    [{ qtyRequired: 0 }, 0],
    [{ qtyRequired: 8, qtyOrdered: 3 }, 3],
  ] as const) {
    const [{ id }] = await db.insert(items).values({
      projectId: project.id, itemName: 'Speaker', qtyRequired: 5, qtyOrdered: 1, lastUpdatedStatus1: 'Not Ordered',
    }).returning();
    const saved = await patch(id, { lastUpdatedStatus1: 'Ordered', ...change });
    expect(saved).toMatchObject({ ...change, lastUpdatedStatus1: 'Ordered', qtyOrdered: expected });
    const changes = await db.select().from(itemActivityLog).where(eq(itemActivityLog.itemId, id));
    expect(changes.filter(c => c.fieldName === 'qtyOrdered')).toMatchObject([{ oldValue: '1', newValue: String(expected) }]);
    // Saving the same status again with a new requirement must not inflate the count.
    await patch(id, { lastUpdatedStatus1: 'Ordered', qtyRequired: 9 });
    expect((await pm.get('/api/projects/items/' + id)).body).toMatchObject({ qtyRequired: 9, qtyOrdered: expected });
    expect((await callTool(writer, 'get_item', { id })).json).toMatchObject({ qtyRequired: 9, qtyOrdered: expected });
  }
});
