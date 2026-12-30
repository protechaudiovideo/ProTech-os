import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { auditLog } from '@shared/schema';
import { featureSettings, projectDocuments, projects } from '@shared/schema/projects';
import { sha256 } from '../../server/lib/crypto';
import { getStorage } from '../../server/platform/files';
import { db, resetDb } from './helpers';
import { botTokens, callTool, listTools } from './projects/bot-tools';

const pins = vi.hoisted(() => [] as { id: string; key: string; content: string }[]);
vi.mock('../../server/projects/document-originals', () => ({ documentOriginals: pins }));
const tool = 'restore_project_document';

async function fixture(pdf: boolean) {
  await resetDb();
  const { mint } = await botTokens('Recovery fixture', 'admin');
  const writer = await mint(['projects:write']);
  const projectId = randomUUID(), id = randomUUID();
  const fileName = pdf ? 'Sample file.pdf' : 'Note.txt';
  const sourceName = randomUUID() + '-' + fileName.replace(' ', '_');
  const storageKey = 'project-documents/' + projectId + '/' + sourceName;
  const bytes = Buffer.from(pdf ? '%PDF-1.4\nsample\n%%EOF' : 'sample');
  const args = { id, projectId, sourceName, data: bytes.toString('base64'), confirm: tool + ':' + id };
  const row = { id, projectId, fileName, storageKey, fileSize: bytes.length, category: 'Other',
    mimeType: pdf ? 'application/pdf' : 'text/plain' };
  await db.insert(projects).values({ id: projectId, name: 'Example' });
  await db.insert(projectDocuments).values(row);
  await db.insert(featureSettings).values({ id: 'project_documents', enabled: true })
    .onConflictDoUpdate({ target: featureSettings.id, set: { enabled: true } });
  pins.splice(0, pins.length, { id: sha256(id), key: sha256(storageKey), content: sha256(bytes) });
  return { writer, mint, row, args, path: 'projects/' + storageKey, bytes };
}

it('exposes original recovery only to an admin write token and verifies a single exclusive restoration', async () => {
  const { writer, mint, args, row, path, bytes } = await fixture(true);
  const reader = await mint(['projects:read']);
  const manager = await (await botTokens()).mint(['projects:write']);
  for (const token of [reader, manager]) {
    expect((await listTools(token)).map(t => t.name)).not.toContain('projects_' + tool);
    expect((await callTool(token, tool, args)).isError).toBe(true);
  }
  expect((await listTools(writer)).map(t => t.name)).toContain('projects_' + tool);
  const files = getStorage();
  try {
    for (const change of [{ projectId: randomUUID() }, { confirm: tool + ':all' }, { sourceName: '../' + args.sourceName },
      { sourceName: randomUUID() + args.sourceName.slice(36) }, { extra: true }, { data: args.data + ' ' },
      { data: Buffer.alloc(bytes.length).toString('base64') }]) {
      expect((await callTool(writer, tool, { ...args, ...change })).isError).toBe(true);
    }
    expect(await files.get(path)).toBeNull();
    const results = await Promise.all([callTool(writer, tool, args), callTool(writer, tool, args)]);
    expect(results.filter(r => !r.isError).map(r => r.json)).toEqual([
      { id: row.id, projectId: row.projectId, size: bytes.length, restored: true },
    ]);
    expect(await files.get(path)).toEqual(bytes);
    expect(await db.select().from(projectDocuments)).toMatchObject([row]);
    const logs = await db.select().from(auditLog).where(eq(auditLog.module, 'projects'));
    expect(logs.map(x => x.action)).toContain('projects.restore_project_document');
    expect(logs.map(x => x.action)).toContain('tool.projects_restore_project_document');
    for (const value of [args.sourceName, args.data, row.fileName, path]) expect(JSON.stringify([logs, results])).not.toContain(value);
  } finally {
    await files.delete(path);
  }
});

it('rejects a disabled feature, metadata mismatch, missing row and unverifiable storage without replacing bytes', async () => {
  const { writer, args, row, path, bytes } = await fixture(false);
  const run = () => callTool(writer, tool, args);
  const files = getStorage();
  await db.update(featureSettings).set({ enabled: false }).where(eq(featureSettings.id, 'project_documents'));
  expect((await run()).isError).toBe(true);
  await db.update(featureSettings).set({ enabled: true }).where(eq(featureSettings.id, 'project_documents'));
  for (const change of [{ fileSize: 1 }, { mimeType: 'application/pdf' }, { storageKey: 'wrong' }, { fileName: 'wrong.txt' }]) {
    await db.update(projectDocuments).set({ ...row, ...change }).where(eq(projectDocuments.id, row.id));
    expect((await run()).isError).toBe(true);
  }
  await db.delete(projectDocuments).where(eq(projectDocuments.id, row.id));
  expect((await run()).isError).toBe(true);
  expect(await files.get(path)).toBeNull();
  await db.insert(projectDocuments).values(row);
  const get = vi.spyOn(files, 'get').mockResolvedValueOnce(Buffer.from('wrong'));
  try {
    expect((await run()).isError).toBe(true);
    expect(get).toHaveBeenCalledWith(path);
    expect(await files.get(path)).toEqual(bytes);
    expect((await run()).isError).toBe(true);
    expect(await files.get(path)).toEqual(bytes);
  } finally {
    get.mockRestore();
    await files.delete(path);
  }
});
