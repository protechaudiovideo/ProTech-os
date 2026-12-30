import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, customers, files, photos, projectNotes, projects as jobs } from '@shared/schema';
import { projects } from '@shared/schema/projects';
import { agent, db, loggedIn, resetDb } from '../helpers';
import { botTokens, callTool, listTools } from './bot-tools';

const url = '/api/project-notes';
const projectId = 'materials-one';
const job = randomUUID(), otherJob = randomUUID(), customerId = randomUUID(), file = randomUUID();
const image = randomUUID(), marked = randomUUID(), other = randomUUID(), trash = randomUUID();
const clip = randomUUID(), unassigned = randomUUID();
const input = (body = '', photoIds: string[] = []) => ({ requestId: randomUUID(), projectId, body, photoIds });

describe('Internal project notes', () => {
  let tech: ReturnType<typeof agent>, viewer: ReturnType<typeof agent>;
  let read: string, noCrm: string, noPhoto: string, writer: string;
  beforeAll(async () => {
    await resetDb();
    const installer = await botTokens('Casey', 'technician');
    const office = await botTokens('Jordan', 'virtual_assistant');
    tech = await loggedIn(installer.bot.email);
    viewer = await loggedIn(office.bot.email);
    read = await installer.mint(['projects:read']);
    noCrm = await installer.mint(['projects:write', 'photos:read']);
    noPhoto = await installer.mint(['projects:write', 'crm:read']);
    writer = await installer.mint(['projects:write', 'crm:read', 'photos:read']);

    await db.insert(customers).values({ id: customerId, displayName: 'Test Home' });
    await db.insert(jobs).values([{ id: job, name: 'South', customerId }, { id: otherJob, name: 'North', customerId }]);
    await db.insert(projects).values([
      { id: projectId, name: 'First list', coreProjectId: job },
      { id: 'second', name: 'Second list', coreProjectId: otherJob },
      { id: 'standalone', name: 'Unlinked list' },
    ]);
    await db.insert(files).values({
      id: file, storageKey: 'test-jpeg', filename: 'test.jpg', size: 100,
      contentType: 'image/jpeg', sha256: 'test', module: 'photos',
    });
    const photo = { originalFileId: file, jobId: job, customerId, source: 'app', takenAt: new Date() };
    await db.insert(photos).values([
      { ...photo, id: image, caption: 'Rear entrance' },
      { ...photo, id: marked, annotatedFileId: file },
      { ...photo, id: other, jobId: otherJob },
      { ...photo, id: unassigned, jobId: null },
      { ...photo, id: trash, deletedAt: new Date() },
      { ...photo, id: clip, extra: { videoType: 'video/mp4' } },
    ]);
  });

  beforeEach(async () => {
    await db.delete(projectNotes);
    await db.update(projects).set({ coreProjectId: job, name: 'First list' }).where(eq(projects.id, projectId));
    await db.update(photos).set({ jobId: job, annotatedFileId: null }).where(eq(photos.id, image));
    await db.update(photos).set({ deletedAt: null }).where(eq(photos.id, marked));
  });

  it('enforces staff and editor boundaries, destination IDs and a valid page', async () => {
    await agent().get(url).query({ projectId }).expect(401);
    await viewer.post(url).send(input('Should not publish')).expect(403);
    await viewer.get(url).query({ projectId }).expect(200, { data: [], total: 0 });
    await tech.get(url).query({ projectId: 'missing' }).expect(404);
    await tech.get(url).query({ projectId, limit: 101 }).expect(400);
    await tech.get(url).query({ projectId, offset: -1 }).expect(400);
    await tech.get(url).expect(400);
    await tech.post(url).send({ ...input('Unlinked project update'), projectId: 'standalone' }).expect(201);
    await tech.post(url).send({ ...input('Some text'), projectId: 'missing' }).expect(404);
  });

  it('never accepts forged authors or times, secret details, invalid drafts, duplicate or out-of-job links', async () => {
    for (const value of [
      input('   '), input('Gate code 1234'), input('WiFi password'), input('New speaker was $500'),
      input('a'.repeat(16001)), input('x', [image, image.toUpperCase()]), input('', Array.from({ length: 13 }, () => randomUUID())),
      { ...input('Test'), requestId: 'oops' }, { ...input('Test'), author: 'Fake' }, { ...input('Test'), createdAt: new Date() },
      { ...input('Test'), voiceId: randomUUID() }, { ...input('', [image]), projectId: 'standalone' },
      ...[other, trash, unassigned, clip, randomUUID()].map(id => input('Mixed', [image, id])),
    ]) await tech.post(url).send(value).expect(400);
    await tech.get(url).query({ projectId }).expect(200, { data: [], total: 0 });
  });

  it('offers only exact photo destinations, even with multiple jobs for one household', async () => {
    const destinations = url + '/destinations';
    await tech.get(destinations).query({ photoId: image }).expect(200, { data: [{ projectId, projectName: 'First list' }] });
    for (const photoId of [unassigned, trash, clip, randomUUID()]) {
      await tech.get(destinations).query({ photoId }).expect(200, { data: [] });
    }
    await tech.get(destinations).query({ photoId: 'wrong' }).expect(400);
    await db.insert(projects).values({ id: 'new', name: 'Also here', coreProjectId: job });
    const result = await tech.get(destinations).query({ photoId: image }).expect(200);
    expect(result.body.data.map((d: { projectId: string }) => d.projectId)).toEqual(['new', projectId]);
    await db.delete(projects).where(eq(projects.id, 'new'));
  });

  it('saves once on simultaneous retries, keeps author, time and photo order, and audits without copying content', async () => {
    const content = '  Installed Yamaha RX-A1080. Left 10 ft of HDMI for the 85" display.  ';
    const payload = input(content, [marked, image]);
    const submit = () => tech.post(url).send(payload).expect(201);
    const [a, b] = await Promise.all([submit(), submit()]);
    expect(a.body).toEqual(b.body);
    expect(a.body).toMatchObject({
      author: 'Casey', projectId, body: content.trim(), voiceId: null,
      photos: [{ id: marked, hasMarkup: true, urls: { annotated: expect.stringContaining('/annotated') } },
        { id: image, caption: 'Rear entrance' }],
    });
    expect(new Date(a.body.createdAt).toISOString()).toBe(a.body.createdAt);
    expect(a.body).not.toHaveProperty('requestHash');
    await tech.post(url).send({ ...payload, body: 'Another note' }).expect(409);
    await tech.post(url).send({ ...payload, projectId: 'second' }).expect(409);
    const rows = await db.select().from(auditLog).where(eq(auditLog.entityId, a.body.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'project_note.create', after: { projectId, photoCount: 2, voice: false } });
    expect(JSON.stringify(rows)).not.toContain('Yamaha');
    const update = await tech.post(url).send(input('')).expect(400);
    expect(update.body.error).toContain('Write a note');
    const posted = await tech.post(url).send(input('', [image])).expect(201);
    const latest = await viewer.get(url).query({ projectId, limit: 1 }).expect(200);
    expect(latest.headers['cache-control']).toContain('no-store');
    expect(latest.body).toMatchObject({ total: 2, data: [{ id: posted.body.id, body: '', photos: [{ id: image }] }] });
    const before = await viewer.get(url).query({ projectId, limit: 1, offset: 1 }).expect(200);
    expect(before.body.data[0].id).toBe(a.body.id);
    await viewer.get(url).query({ projectId: 'second' }).expect(200, { data: [], total: 0 });
  });

  it('filters MCP discovery, attachment metadata and writes by role and each token scope', async () => {
    await tech.post(url).send(input('Update', [image])).expect(201);
    const names = (await listTools(read)).map(t => t.name);
    expect(names).toContain('projects_list_project_notes');
    expect(names).not.toContain('projects_create_project_note');
    expect(names).not.toContain('projects_project_note_destinations');
    const allowed = (await listTools(writer)).map(t => t.name);
    expect(allowed).toContain('projects_create_project_note');
    expect(allowed).toContain('projects_project_note_destinations');
    for (const token of [read, noCrm, noPhoto]) {
      const result = await callTool(token, 'list_project_notes', { projectId });
      expect(result.json).toMatchObject({ total: 1, data: [{ body: 'Update', photos: [] }] });
      expect(result.text).not.toContain('Rear entrance');
      expect(result.text).not.toContain(image);
      expect((await callTool(token, 'project_note_destinations', { photoId: image })).isError).toBe(true);
      expect((await callTool(token, 'create_project_note', input('Test', [image]))).isError).toBe(true);
    }
    expect((await callTool(read, 'create_project_note', input('Test'))).isError).toBe(true);
    expect((await callTool(writer, 'project_note_destinations', { photoId: marked })).json.data).toHaveLength(1);
    for (const bad of [input(), input('', [other]), { ...input('Voice'), voiceId: randomUUID() }]) {
      expect((await callTool(writer, 'create_project_note', bad)).isError).toBe(true);
    }
    const payload = input('Fitted the rack', [marked]);
    const posted = await callTool(writer, 'create_project_note', payload);
    expect(posted.json.photos[0].id).toBe(marked);
    const retry = await callTool(writer, 'create_project_note', payload);
    expect(posted.json.id).toBe(retry.json.id);
    const page = await tech.post('/api/agent/tools/projects_list_project_notes').send({ projectId }).expect(200);
    expect(page.body.result).toMatchObject({ total: 2, data: [posted.json, expect.anything()] });
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain('Fitted the rack');
  });

  it('updates markup live and suppresses trashed, reassigned or detached photos without losing text', async () => {
    await tech.post(url).send(input('', [image])).expect(201);
    await tech.post(url).send(input('Fitted the rack', [marked])).expect(201);
    const page = async () => (await tech.get(url).query({ projectId }).expect(200)).body;
    await db.update(photos).set({ annotatedFileId: file }).where(eq(photos.id, image));
    expect((await page()).data[1].photos[0].hasMarkup).toBe(true);
    await db.update(photos).set({ deletedAt: new Date() }).where(eq(photos.id, marked));
    expect((await page()).data[0]).toMatchObject({ body: 'Fitted the rack', photos: [] });
    await db.update(photos).set({ jobId: otherJob }).where(eq(photos.id, image));
    expect(JSON.stringify(await page())).not.toContain(image);
    await db.update(photos).set({ deletedAt: null }).where(eq(photos.id, marked));
    await db.update(projects).set({ coreProjectId: otherJob }).where(eq(projects.id, projectId));
    const result = JSON.stringify(await page());
    expect(result).not.toContain(image);
    expect(result).not.toContain(marked);
  });

  it('keeps deleted project history inaccessible even after reuse of its old ID', async () => {
    await tech.post(url).send(input('Fitted the rack', [marked])).expect(201);
    await db.delete(projects).where(eq(projects.id, projectId));
    await tech.get(url).query({ projectId }).expect(404);
    await db.insert(projects).values({ id: projectId, name: 'Replacement', coreProjectId: job });
    await tech.get(url).query({ projectId }).expect(200, { total: 0, data: [] });
    const saved = await db.select().from(projectNotes).where(eq(projectNotes.body, 'Fitted the rack'));
    expect(saved[0]?.projectId).toBeNull();
  });
});
