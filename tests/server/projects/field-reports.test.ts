import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { auditLog, customers, dailyReports, projects as jobs } from '@shared/schema';
import { featureSettings, projects } from '@shared/schema/projects';
import { resetEnvCache } from '../../../server/env';
import { agent, db, loggedIn, resetDb } from '../helpers';
import { botTokens, callTool, listTools } from './bot-tools';

const url = '/api/projects/field-reports';
const day = '2026-02-11';
const input = { title: 'Family room', date: day, sections: { done: ['Mounted 2 speakers'], left: ['Return to calibrate'] } };
const channel = 'C0A2PNG7RMX';
const source = {
  channel, ts: '1770835000.012345', author: 'Test Installer', authorSlackId: 'U123ABC456',
  link: `https://protechaudiovideo.slack.com/archives/${channel}/p1770835000012345`,
  original: '  stop one\\n gate code 1234, stop two.\\n ',
};
const confirm = 'IMPORT FIELD REPORTS';

describe('Project field journal and authorized daily history', () => {
  let tech: ReturnType<typeof agent>, office: ReturnType<typeof agent>;
  let admin = '', restrictedAdmin = '', read = '', scoped = '', writer = '', viewer = '';
  const customerId = randomUUID(), other = randomUUID(), jobId = randomUUID(), job2 = randomUUID();
  const projectId = 'materials-first';
  const first = { ...input, customerId, jobId, projectId };
  let filedId = '', entry = '';
  beforeAll(async () => {
    vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 31).toString('base64'));
    resetEnvCache();
    await resetDb();
    const author = await botTokens('Avery', 'technician');
    const root = await botTokens('Manager', 'admin');
    const coworker = await botTokens('Drew', 'technician');
    const assistant = await botTokens('Alex', 'virtual_assistant');
    tech = await loggedIn(author.bot.email);
    office = await loggedIn(root.bot.email);
    read = await author.mint(['projects:read']);
    scoped = await author.mint(['projects:read', 'crm:read']);
    writer = await coworker.mint(['projects:write', 'crm:read']);
    admin = await root.mint(['projects:write', 'crm:read']);
    restrictedAdmin = await root.mint(['projects:write']);
    viewer = await assistant.mint(['projects:read', 'crm:read']);
    await db.insert(customers).values([
      { id: customerId, displayName: 'Green Household' }, { id: other, displayName: 'Gray Household' },
      { displayName: 'Removed', removedAt: new Date() },
    ]);
    await db.insert(jobs).values([
      { id: jobId, name: 'West Wing', customerId }, { id: job2, name: 'Annex', customerId },
    ]);
    await db.insert(projects).values([
      { id: projectId, name: 'Front', coreProjectId: jobId }, { id: 'standalone', name: 'Independent' },
    ]);
    const [filed] = await db.insert(dailyReports).values({
      jobId, authorId: author.bot.id, authorName: author.bot.name, reportDate: day,
      sections: {
        done: 'Ran cable\\nPatched wall', left: 'Pair receiver', wentWell: '', didntGoWell: 'Receiver dead',
        notes: 'password do-not-match', changeOrders: 'Extra run',
      },
      toOrder: [{ quantity: 2, item: 'HDMI', note: 'included' }], scopeChanges: [{ description: 'Move outlet' }],
      submissionKey: 'private-submission-reference',
    }).returning();
    filedId = filed!.id;
  }, 30000);
  afterAll(() => { vi.unstubAllEnvs(); resetEnvCache(); });

  it('limits destination search to accessible names and IDs, including clients and jobs without materials', async () => {
    await agent().get(url).expect(401);
    const result = await tech.get(url + '/destinations?q=Green').expect(200);
    expect(result.body.total).toBe(3);
    expect(result.body.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ customerId, projectId: null, jobId: null }),
      expect.objectContaining({ customerId, projectId: null, jobId: job2 }),
      expect.objectContaining({ customerId, projectId, jobId }),
    ]));
    const page = await tech.get(url + '/destinations?limit=1&offset=1').expect(200);
    expect(page.body).toMatchObject({ limit: 1, offset: 1, total: 5, nextOffset: 2 });
    expect((await tech.get(url + '/destinations?q=Removed')).body.total).toBe(0);
    const basic = await callTool(read, 'field_report_destinations');
    expect(basic.json.total).toBe(2);
    expect(basic.text).not.toContain('Green');
    expect((await callTool(read, 'field_report_destinations', { customerId })).isError).toBe(true);
    expect((await tech.get(url + '?limit=101')).status).toBe(400);
  });

  it('rejects invalid destinations, private fields, transcripts, empty reports and mismatched ancestry', async () => {
    for (const v of [
      input, { ...first, customerId: other }, { ...first, jobId: job2 }, { ...first, projectId: 'standalone' },
      { ...first, projectId: 'missing' }, { ...first, transcript: 'private' }, { ...first, sections: {} },
      { ...first, date: '2100-04-01' }, { ...first, author: 'Staff' }, { ...first, title: 'Gate code 1234' },
      { ...first, sections: { notes: ['The client paid $900.'] } }, { ...first, sections: { notes: ['Private comments'] } },
    ]) await tech.post(url).send(v).expect(400);
    expect((await callTool(read, 'create_field_report', first)).isError).toBe(true);
    expect((await callTool(writer, 'create_field_report', { ...input, customerId: randomUUID() })).isError).toBe(true);
  });

  it('derives parents, deduplicates concurrent saves, and never files a lead report', async () => {
    const save = { ...input, projectId, requestId: randomUUID() };
    const [a, b] = await Promise.all([tech.post(url).send(save).expect(201), tech.post(url).send(save).expect(201)]);
    expect(a.body.id).toBe(b.body.id);
    expect(a.body).toMatchObject({
      customerId, jobId, projectId, customerName: 'Green Household', author: 'Avery',
      source: 'field', canEdit: true, revision: 1, needsReview: false,
    });
    entry = a.body.id;
    await tech.post(url).send({ ...save, title: 'Not a retry' }).expect(409);
    await tech.post(url).send({ ...input, customerId }).expect(201);
    await tech.post(url).send({ ...input, jobId: job2 }).expect(201);
    await tech.post(url).send({ ...input, projectId: 'standalone' }).expect(201);
    expect((await db.select().from(dailyReports))).toHaveLength(1);
    const all = await tech.get(url).query({ customerId }).expect(200);
    expect(all.body.total).toBe(4);
    expect((await tech.get(url).query({ jobId: job2 })).body.total).toBe(1);
    const project = await tech.get(url).query({ projectId, limit: 1 }).expect(200);
    expect(project.body).toMatchObject({ total: 2, nextOffset: 1 });
    expect((await tech.get(url).query({ projectId, limit: 1, offset: 2 })).body).toMatchObject({ total: 2, nextOffset: null, data: [] });
    const restricted = await callTool(read, 'list_field_reports');
    expect(restricted.json.total).toBe(2);
    expect(restricted.text).not.toContain('Green');
    expect(restricted.text).not.toContain('West Wing');
    expect((await callTool(viewer, 'get_field_report', { id: entry })).json.canEdit).toBe(false);
    expect((await callTool(read, 'get_field_report', { id: entry })).json.canEdit).toBe(false);
  });

  it('uses existing filed-report permissions and redaction before matching search terms', async () => {
    expect((await callTool(read, 'get_field_report', { id: filedId })).isError).toBe(true);
    expect((await callTool(viewer, 'get_field_report', { id: filedId })).isError).toBe(true);
    const result = await callTool(scoped, 'get_field_report', { id: filedId });
    expect(result.json).toMatchObject({
      source: 'daily', canEdit: false, projectId, jobId, customerId,
      sections: { parts: ['2 × HDMI (included)'], changes: ['Extra run', 'Move outlet'] },
    });
    expect(result.text).not.toContain('do-not-match');
    expect(result.text).not.toContain('private-submission-reference');
    const matches = await tech.get(url).query({ author: 'ave', from: day, to: day, section: 'parts', q: 'hDmi' }).expect(200);
    expect(matches.body.data.map((r: { id: string }) => r.id)).toEqual([filedId]);
    expect((await tech.get(url).query({ q: 'do-not-match' })).body.total).toBe(0);
    expect((await tech.get(url).query({ q: 'speaker', section: 'left', jobId })).body.total).toBe(1);
    expect((await tech.get(url).query({ q: 'speaker', from: '2026-02-12' })).body.total).toBe(0);
    await office.put(url + '/' + filedId).send({ ...first, expectedRevision: 1 }).expect(403);
  });

  it('keeps job-wide reports out of specific lists when two materials projects share a job', async () => {
    await db.insert(projects).values({ id: 'second-list', name: 'Rear', coreProjectId: jobId });
    try {
      const onFirst = await tech.get(url).query({ projectId }).expect(200);
      expect(onFirst.body.data.map((r:{id:string}) => r.id)).toEqual([entry]);
      expect((await tech.get(url).query({ projectId: 'second-list' })).body.total).toBe(0);
      const byJob = await tech.get(url).query({ jobId }).expect(200);
      expect(byJob.body.total).toBe(2);
      expect(byJob.body.data.find((r:{id:string}) => r.id === filedId).projectId).toBeNull();
    } finally {
      await db.delete(projects).where(eq(projects.id, 'second-list'));
    }
  });

  it('supports owner corrections, rejects coworker edits and stale revisions', async () => {
    const edit = { ...input, title: 'Guest suite', customerId, expectedRevision: 1 };
    const otherStaff = await callTool(writer, 'update_field_report', { ...edit, id: entry });
    expect(otherStaff.isError).toBe(true);
    const saved = await tech.put(url + '/' + entry).send(edit).expect(200);
    expect(saved.body).toMatchObject({ title: 'Guest suite', revision: 2, jobId: null, projectId: null, customerId });
    await tech.put(url + '/' + entry).send(edit).expect(409);
    expect((await tech.get(url).query({ projectId })).body.total).toBe(1);
  });

  it('protects Slack history, splits stops, previews without writes and preserves an admin correction on replay', async () => {
    const rows = [
      { ...source, ...first, part: 1 },
      { ...source, ...input, title: 'Unknown basement', sections: { notes: ['Check serial label'] }, part: 2 },
    ];
    const commit = { rows, dryRun: false, confirm };
    expect((await listTools(writer)).map(t => t.name)).not.toContain('projects_import_field_reports');
    expect((await callTool(writer, 'import_field_reports', commit)).isError).toBe(true);
    expect((await callTool(admin, 'import_field_reports', { rows, dryRun: false })).isError).toBe(true);
    for (const patch of [{ channel: 'C111111111' }, { link: 'https://example.org' }, { ts: '1770835000.012346' }]) {
      const rejected = await callTool(admin, 'import_field_reports', { ...commit, rows: [{ ...rows[0], ...patch }] });
      expect(rejected.isError).toBe(true);
      expect(rejected.text).not.toContain('gate code');
    }
    const preview = await callTool(admin, 'import_field_reports', { rows });
    expect(preview.json, preview.text).toMatchObject({ dryRun: true, wouldCreate: 2, created: 0, needsReview: 1 });
    expect((await db.execute(sql`select * from projects.field_report_sources`)).rows).toHaveLength(0);
    const imported = await callTool(admin, 'import_field_reports', commit);
    expect(imported.json, imported.text).toMatchObject({ dryRun: false, created: 2, existing: 0, needsReview: 1 });
    const [linked, pending] = imported.json.rows;
    expect(linked.sourceId).not.toBe(pending.sourceId);
    const restrictedTools = (await listTools(restrictedAdmin)).map(t => t.name);
    expect(restrictedTools).not.toContain('projects_import_field_reports');
    expect(restrictedTools).not.toContain('projects_field_report_source');
    expect((await callTool(restrictedAdmin, 'list_field_reports', { needsReview: true })).isError).toBe(true);
    expect((await callTool(restrictedAdmin, 'get_field_report', { id: pending.id })).isError).toBe(true);
    expect((await callTool(restrictedAdmin, 'list_field_reports', { author: 'Installer' })).json.total).toBe(1);
    const stored = (await db.execute(sql`select * from projects.field_report_sources`)).rows;
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain('gate code');
    expect((await tech.get(url).query({ author: 'Installer' })).body.total).toBe(1);
    await tech.get(url + '?needsReview=true').expect(403);
    await tech.get(url + '/' + pending.id).expect(404);
    await tech.get(url + '/' + linked.id + '/source').expect(403);
    expect((await callTool(writer, 'field_report_source', { id: linked.id })).isError).toBe(true);
    const queue = await office.get(url + '?needsReview=true').expect(200);
    expect(queue.body).toMatchObject({ total: 1, data: [{ id: pending.id, canEdit: true }] });
    const reassigned = await callTool(admin, 'update_field_report', {
      ...input, title: 'Known basement', date: '2026-02-10', id: pending.id, expectedRevision: 1, customerId: other,
    });
    expect(reassigned.json, reassigned.text).toMatchObject({
      source: 'slack', author: source.author, customerId: other, needsReview: false, revision: 2,
    });
    const replay = await callTool(admin, 'import_field_reports', commit);
    expect(replay.json).toMatchObject({ created: 0, existing: 2, needsReview: 0 });
    const saved = await tech.get(url + '/' + pending.id).expect(200);
    expect(saved.body).toMatchObject({ title: 'Known basement', canEdit: false, customerId: other });
    const original = await callTool(admin, 'field_report_source', { id: pending.id });
    expect(original.json).toMatchObject({ ...source, date: day, part: 2 });
    expect((await office.get(url + '/' + pending.id + '/source')).body).toEqual(original.json);
    const logs = await db.select().from(auditLog).where(eq(auditLog.module, 'projects'));
    expect(logs.some(row => row.action === 'field_report.import' && row.entityId === pending.id)).toBe(true);
    for (const value of [logs, queue.body, preview.json, imported.json, replay.json, saved.body]) {
      expect(JSON.stringify(value)).not.toMatch(/gate code|slack\.com|U123ABC456|C0A2PNG7RMX/);
    }
    const next = { ...rows[0], part: 3, original: 'different from original' };
    expect((await callTool(admin, 'import_field_reports', { ...commit, rows: [next] })).isError).toBe(true);
    expect((await office.get(url + '?needsReview=true')).body.total).toBe(0);
  });

  it('keeps a deleted destination private and disables both the REST and MCP paths', async () => {
    const before = await callTool(scoped, 'list_field_reports', { projectId: 'standalone' });
    const [{ id }] = before.json.data;
    await db.delete(projects).where(eq(projects.id, 'standalone'));
    await tech.get(url + '/' + id).expect(404);
    expect((await office.get(url + '?needsReview=1')).body.data[0].id).toBe(id);
    await db.insert(featureSettings).values({ id: 'reports', enabled: false })
      .onConflictDoUpdate({ target: featureSettings.id, set: { enabled: false } });
    try {
      await tech.get(url).expect(403);
      expect((await callTool(admin, 'list_field_reports')).isError).toBe(true);
    } finally {
      await db.update(featureSettings).set({ enabled: true }).where(eq(featureSettings.id, 'reports'));
    }
  });
});
