import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { items, projects, dtoolsDiffReports, inventoryDeductionOutbox } from '@shared/schema/projects';
import { isClientSupplied } from '@shared/projects/equipment-status';
import { resetProjectsApp } from '../../server/projects';
import { db, resetDb } from './helpers';
import { botTokens, callTool, listTools } from './projects/bot-tools';

const name = 'import_initial_equipment';
const lines = Array.from({ length: 53 }, (_, i) => ({
  sourceRow: i + 2, itemName: 'Sample device', location: 'Room ' + i, system: 'Audio',
  model: 'Sample', modelPartSku: '123', phase: 'Install', laborHours: 0.5, clientSupplied: i === 1,
  costPerUnit: '14.55', qtyRequired: i === 0 ? 3 : 1,
}));
const body = { expectedProjectName: 'House theater', dtoolsProjectNumber: 'P-999', sourceVersion: 'Q-88 v2',
  expectedRows: 53, expectedUnits: 55, lines };
const args = (projectId: string) => ({ projectId, body, confirm: `${name}:${projectId}` });

it('imports one complete approved batch with separate row/unit counts, scoped audit and exact retries', async () => {
  await resetDb();
  resetProjectsApp();
  const { bot, mint } = await botTokens('Import tester', 'admin');
  const writer = await mint(['projects:write']);
  const reader = await mint(['projects:read']);
  expect((await listTools(reader)).map(t => t.name)).not.toContain('projects_' + name);
  expect((await listTools(writer)).map(t => t.name)).toContain('projects_' + name);
  const [p, other] = await db.insert(projects).values([{ name: body.expectedProjectName }, { name: body.expectedProjectName }]).returning();
  const request = args(p!.id);
  expect((await callTool(reader, name, request)).isError).toBe(true);
  expect((await callTool(writer, name, { ...request, confirm: name + ':all' })).isError).toBe(true);
  for (const change of [{ expectedProjectName: 'Other' }, { expectedRows: 52 }, { expectedUnits: 53 },
      { dtoolsProjectId: '6115' }, { lines: [lines[0], lines[2], ...lines.slice(2)] },
      { lines: [{ ...lines[0], qtyOrdered: 3 }, ...lines.slice(1)] }]) {
    expect((await callTool(writer, name, { ...request, body: { ...body, ...change } })).isError).toBe(true);
  }
  expect(await db.select().from(items)).toHaveLength(0);
  const results = await Promise.all([callTool(writer, name, request), callTool(writer, name, request)]);
  for (const r of results) expect(r.json, r.text).toMatchObject({ projectId: p!.id, rows: 53, units: 55 });
  expect(results.map(r => r.json.alreadyImported).sort()).toEqual([false, true]);
  const saved = await db.select().from(items);
  expect(saved).toHaveLength(53);
  expect(saved.find(i => i.location === 'Room 0')).toMatchObject({ qtyRequired: 3, extendedCost: '43.65', qtyOrdered: 0,
    updatedByUserId: bot.id, dtoolsItemId: null, modelPartSku: '123', system: 'Audio', installHoursPerUnit: null });
  const client = saved.find(i => i.location === 'Room 1')!;
  expect(isClientSupplied(client.lastUpdatedStatus1, client.whoSuppliesItem)).toBe(true);
  expect(await db.select().from(inventoryDeductionOutbox)).toHaveLength(0);
  const receipts = await db.select().from(dtoolsDiffReports);
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toMatchObject({ createdById: bot.id, dtoolsProjectId: null, reconciledAt: null,
    summary: { sourceVersion: 'Q-88 v2', localRows: 53, localUnits: 55 } });
  expect((receipts[0]!.lines as unknown[])[0]).toMatchObject({ key: '2', phase: 'Install', laborHours: 0.5, model: 'Sample' });
  expect((await callTool(writer, name, args(other!.id))).isError).toBe(true);
  expect((await callTool(writer, name, { ...request, body: { ...body, sourceVersion: 'Q-88 v3' } })).isError).toBe(true);
  await db.update(items).set({ qtyRequired: 7 }).where(eq(items.id, client.id));
  expect((await callTool(writer, name, request)).isError).toBe(true);
  expect(await db.select().from(items).where(eq(items.id, client.id))).toMatchObject([{ qtyRequired: 7 }]);
});

it('rolls back metadata and all lines on insert failure and never overwrites an existing item', async () => {
  await resetDb();
  resetProjectsApp();
  const { mint } = await botTokens('Import tester', 'admin');
  const writer = await mint(['projects:write']);
  const [p] = await db.insert(projects).values({ name: body.expectedProjectName }).returning();
  const request = { ...args(p!.id), body: { ...body, dtoolsProjectId: randomUUID() } };
  await db.execute(sql`alter table projects.items add constraint test_failure check (location <> 'Room 52')`);
  try {
    const failed = await callTool(writer, name, request);
    expect(failed.isError).toBe(true);
    expect(failed.text).not.toContain("Sample device");
  } finally {
    await db.execute(sql`alter table projects.items drop constraint test_failure`);
  }
  expect((await db.select().from(projects))[0]).toMatchObject({ dtoolsProjectNumber: null, dtoolsProjectId: null });
  expect(await db.select().from(items)).toHaveLength(0);
  await db.insert(items).values({ projectId: p!.id, itemName: 'Existing line' });
  expect((await callTool(writer, name, request)).isError).toBe(true);
  expect(await db.select().from(items)).toMatchObject([{ itemName: 'Existing line' }]);
});
