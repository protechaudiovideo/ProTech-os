import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { dailyChecklists, projects, projectDocuments, productManuals } from '@shared/schema/projects';
import { resetProjectsApp } from '../../server/projects';
import { getStorage } from '../../server/platform/files';
import { db, resetDb } from './helpers';
import { botTokens, callTool, listTools } from './projects/bot-tools';

it('checks project scopes, guards task revisions and restores only matching missing PDFs', async () => {
  await resetDb();
  resetProjectsApp();
  const { mint } = await botTokens();
  const reader = await mint(['projects:read']);
  const writer = await mint(['projects:read', 'projects:write']);
  const visible = (await listTools(reader)).map(t => t.name);
  expect(visible).toContain('projects_list_daily_checklists');
  expect(visible).not.toContain('projects_set_daily_task');
  expect((await callTool(reader, 'list_item_locations')).isError).toBe(false);
  const [{ id }] = await db.insert(projects).values({ name: 'Showroom' }).returning();
  expect((await callTool(reader, 'list_comment_counts', { projectId: id })).json.data).toEqual([]);
  const date = '2026-12-20';
  const comments = [{ id: 'c', text: 'hidden detail', author: 'Author', at: '2026-12-20T12:00:00.000Z' }];
  const tasks = [{ id: 't', text: 'Install', done: false, warning: '', steps: [], comments }];
  await db.insert(dailyChecklists).values({ projectId: id, date, revision: 1, critical: '', intent: 'Start',
    crew: [{ id: 'u', name: 'Fixture', summary: '', tasks }] });
  const day = await callTool(reader, 'list_daily_checklists', { id, date });
  expect(day.text).not.toContain('hidden detail');
  expect(day.json.data[0].crew[0].tasks[0].commentCount).toBe(1);
  const update = { id, body: { date, revision: 1, rowId: 't', done: true } };
  expect((await callTool(reader, 'set_daily_task', update)).isError).toBe(true);
  expect((await callTool(writer, 'set_daily_task', update)).json).toMatchObject({ revision: 2, changed: true });
  expect((await callTool(writer, 'set_daily_task', update)).isError).toBe(true);
  const [saved] = await db.select().from(dailyChecklists);
  expect(saved.crew[0].tasks[0]).toMatchObject({ done: true, comments });
  const sop = { body: {}, confirm: 'add_sop_statuses:all' };
  expect((await callTool(writer, 'add_sop_statuses', sop)).isError).toBe(false);
  expect((await callTool(writer, 'add_sop_statuses', sop)).json.added).toEqual([]);
  expect((await callTool(writer, 'link_catalog_manuals', { body: {} })).isError).toBe(true);

  const fileName = 'Guide.pdf';
  const bytes = Buffer.from('%PDF-1.4 fixture');
  const fileSize = bytes.length;
  const storageKey = 'project-documents/' + id + '/' + randomUUID() + '-Guide.pdf';
  const fileUrl = '/os-manuals/manuals/' + randomUUID() + '.pdf';
  const [{ id: manualId }] = await db.insert(productManuals).values({ name: 'Guide', fileName, fileSize, fileUrl }).returning();
  const [{ id: documentId }] = await db.insert(projectDocuments).values({
    projectId: id, fileName, fileSize, storageKey, category: 'Other', mimeType: 'application/pdf',
  }).returning();
  const files = getStorage();
  await files.put('projects/' + storageKey, bytes, 'application/pdf');
  try {
    const missing = await callTool(reader, 'list_manuals', { query: 'guide', fileStatus: 'missing' });
    expect(missing.text).not.toContain(fileUrl);
    expect(missing.json.data).toContainEqual(expect.objectContaining({ id: manualId, fileStatus: 'missing' }));
    const restore = { id: manualId, confirm: 'restore_manual:' + manualId, body: { documentId, projectId: id, expectedFileName: fileName } };
    expect((await callTool(writer, 'restore_manual', { ...restore, body: { ...restore.body, projectId: randomUUID() } })).isError).toBe(true);
    expect((await callTool(writer, 'restore_manual', restore)).json).toMatchObject({ restored: true, size: fileSize });
    expect((await callTool(writer, 'restore_manual', restore)).isError).toBe(true);
    const stored = await callTool(reader, 'list_manuals', { fileStatus: 'stored' });
    expect(stored.json.data).toContainEqual(expect.objectContaining({ id: manualId, fileStatus: 'stored' }));
  } finally {
    await files.delete('projects/' + storageKey);
    await files.delete(fileUrl.replace('/os-manuals/', 'projects/'));
  }
});
