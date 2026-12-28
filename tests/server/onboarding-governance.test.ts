import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { onbAuditEvents, onbContentItems, onbContentVersions, onbProcedureDecisions } from '@shared/schema';
import { procedureTitles, topics, type ProcedureTopic } from '@shared/handbook';
import { currentProcedure } from '../../server/onboarding/handbook-source';
import { resetSeedMemo } from '../../server/onboarding/seed';
import { resetEnvCache } from '../../server/env';
import { saveRulesSource } from '../../server/proposals/consultations/settings';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  resetSeedMemo();
  for (const key of ['HANDBOOK_NOTION_TOKEN', 'ENGINEERING_NOTION_TOKEN', 'ENGINEERING_NOTION_PAGE_IDS',
    'PROPOSAL_RULES_NOTION_TOKEN', 'PROPOSAL_RULES_NOTION_PAGE_ID', 'PROTECH_OWNER_USER_ID']) vi.stubEnv(key, undefined);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected request'); }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function readers() {
  const owner = await createUser({ email: 'signer@fixture.invalid', role: 'admin', name: 'Owner Fixture' });
  const other = await createUser({ email: 'other@fixture.invalid', role: 'admin' });
  const pm = await createUser({ email: 'manager@fixture.invalid', role: 'project_manager', name: 'Reviewer Fixture' });
  const tech = await createUser({ email: 'technician@fixture.invalid', role: 'technician' });
  const [signer, admin, manager, trainee] = await Promise.all([owner, other, pm, tech].map(u => loggedIn(u.email)));
  const token = async (userId: string, scope: string) => (await signer!.post('/api/admin/tokens')
    .send({ name: 'Review fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  return {
    signer: signer!, admin: admin!, manager: manager!, trainee: trainee!, ownerId: owner.id,
    ownerBot: await token(owner.id, 'onboarding:write'), bot: await token(tech.id, 'onboarding:read'),
  };
}

async function tool(token: string, name: string, args: object) {
  const res = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token)
    .set('Accept', 'application/json, text/event-stream').send({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'onboarding_' + name, arguments: args },
    }).expect(200);
  const result = res.body.result;
  return result && !result.isError ? JSON.parse(result.content[0].text) : null;
}

it('keeps manager evidence and historical flags, rejects forged or stale decisions, and signs only one version', async () => {
  const { signer, manager, admin, trainee, ownerId, bot, ownerBot } = await readers();
  const list = await manager.get('/api/onboarding/content').expect(200);
  const item = list.body.find((i: { key: string }) => i.key === 'daily-summary-handoff');
  const url = '/api/onboarding/content/' + item.id;
  const versionId = item.publishedVersionId;
  const draft = { versionId, title: 'Training revision', summary: null, whyItMatters: null, estimatedMinutes: 5,
    changeNote: 'Update wording', blocks: [{ type: 'text', md: 'Check the day.' }] };
  await manager.post(url + '/revision').send({ ...draft, ownerApproved: true }).expect(400);
  await manager.post(url + '/review').send({}).expect(400);
  await request(app).post(url + '/review').set('Authorization', 'Bearer ' + ownerBot).send({ versionId }).expect(403);
  await manager.post(url + '/review').send({ versionId, ownerApproved: true }).expect(400);
  await manager.post(url + '/review').send({ versionId: randomUUID() }).expect(409);
  await trainee.post(url + '/review').send({ versionId }).expect(403);
  await signer.post(url + '/approve').send({ versionId }).expect(403); // two unpinned administrators
  vi.stubEnv('PROTECH_OWNER_USER_ID', ownerId);
  await signer.post(url + '/approve').send({ versionId }).expect(409);
  await manager.post(url + '/review').send({ versionId }).expect(200);
  const review = (await manager.get(url).expect(200)).body;
  expect(review.canApprove).toBe(false);
  expect(review.version).toMatchObject({ reviewedAt: expect.any(String), reviewedByName: 'Reviewer Fixture', ownerApproved: false });
  await signer.post(url + '/review').send({ versionId }).expect(200);
  await manager.post(url + '/approve').send({ versionId }).expect(403);
  await admin.post(url + '/approve').send({ versionId }).expect(403);
  expect((await admin.get(url).expect(200)).body.canApprove).toBe(false);
  await request(app).post(url + '/approve').set('Authorization', 'Bearer ' + ownerBot).send({ versionId }).expect(403);

  // A pre-migration manager flag alone must never upgrade a version to owner approval.
  await db.update(onbContentVersions).set({ ownerApproved: true }).where(eq(onbContentVersions.id, versionId));
  const legacy = await tool(bot, 'library_get', { itemId: item.id });
  expect(legacy).toMatchObject({ purpose: 'training', legacyUnverified: true, ownerApproved: false, reviewedAt: review.version.reviewedAt });
  expect(JSON.stringify(legacy)).not.toContain('Reviewer Fixture');
  await expect(db.update(onbContentVersions).set({ ownerApprovedAt: new Date() }).where(eq(onbContentVersions.id, versionId))).rejects.toThrow();
  await Promise.all([1, 2].map(() => signer.post(url + '/approve').send({ versionId }).expect(200)));
  const signed = (await manager.get(url).expect(200)).body.version;
  expect(signed).toMatchObject({ ownerApproved: true, legacyUnverified: false, reviewedAt: review.version.reviewedAt,
    reviewedByName: 'Reviewer Fixture', ownerApprovedByName: 'Owner Fixture', ownerApprovedAt: expect.any(String) });
  expect((await tool(ownerBot, 'publication_audit', { versionId })).map((e: { action: string }) => e.action).sort())
    .toEqual(['content.owner_approved', 'content.reviewed']);
  expect(await tool(bot, 'library_get', { itemId: item.id })).toMatchObject({ purpose: 'training', ownerApproved: true });
  const noFallback = await tool(bot, 'procedure_get', { topic: 'daily_report' });
  expect(noFallback.status).toBe('missing');
  expect(noFallback).not.toHaveProperty('steps');
  expect(noFallback).not.toHaveProperty('blocks');
  const next = await manager.post(url + '/revision').send(draft).expect(201);
  await signer.post(url + '/approve').send({ versionId }).expect(409);
  await manager.post(url + '/review').send({ versionId }).expect(409);
  const updated = await tool(ownerBot, 'content_status', { itemId: item.id });
  expect(updated).toMatchObject({ ownerApproved: false, reviewedAt: null, versions: [
    { id: next.body.versionId, status: 'published', ownerApproved: false, reviewedAt: null },
    { id: versionId, status: 'retired', ownerApproved: true, ownerApprovedAt: signed.ownerApprovedAt, reviewedAt: signed.reviewedAt },
  ] });
  expect(JSON.stringify(updated)).not.toMatch(/Fixture|Check the day/);
  expect((await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, versionId)))[0])
    .toMatchObject({ ownerApproved: true, ownerApprovedById: ownerId });
});

const pages = {
  kickoff: '443ef63881a681e2a6d4c5ff4c9677d1',
  equipment: '443ef63881a68159b69ad666ab4ce487',
  daily_report: '443ef63881a6816dbd88d0f53a1acd7f',
};
const date = '2026-12-01T12:00:00.000Z';
const live = { archived: false, in_trash: false, last_edited_time: date };
const privateText = 'Private surrounding text';
const instruction = 'Check the accepted drawing with the lead.';
function block(topic: ProcedureTopic, type: string, value: string) {
  return { ...live, object: 'block', id: randomUUID(), type, has_children: false,
    parent: { type: 'page_id', page_id: pages[topic] },
    [type]: { rich_text: [{ type: 'text', plain_text: value, text: { content: value, link: null }, href: null, annotations: { strikethrough: false } }] } };
}

function fixture(topic: ProcedureTopic = 'kickoff') {
  const page = { ...live, object: 'page', id: pages[topic] };
  const heading = block(topic, 'heading_2', 'ProTech OS · ' + procedureTitles[topic]);
  const line = block(topic, 'paragraph', instruction);
  const rows = [block(topic, 'paragraph', privateText), heading, line, block(topic, 'heading_2', 'Other'), block(topic, 'paragraph', privateText)];
  const state = { page, rows, heading, line, denied: false, split: false, changed: false, calls: 0 };
  const mock = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (state.denied) return new Response(privateText, { status: 403 });
    if (url.pathname === '/v1/pages/' + page.id) {
      state.calls++;
      return Response.json(state.changed && state.calls % 2 === 0 ? { ...page, last_edited_time: '2026-12-01T12:01:00.000Z' } : page);
    }
    if (url.pathname !== '/v1/blocks/' + page.id + '/children' || init.method !== 'GET' || init.redirect !== 'error') {
      throw new Error('Wrong page or method');
    }
    const first = state.split && !url.searchParams.has('start_cursor');
    return Response.json({ object: 'list', has_more: first, next_cursor: first ? 'cursor' : null,
      results: first ? state.rows.slice(0, 2) : state.split ? state.rows.slice(2) : state.rows });
  });
  vi.stubGlobal('fetch', mock);
  return { state, mock };
}

it('reads only each crew guide and excludes references from both owner preview and approved MCP steps', async () => {
  const { ownerId, signer, bot } = await readers();
  vi.stubEnv('PROTECH_OWNER_USER_ID', ownerId);
  const discovery = await request(app).post('/mcp').set('Authorization', 'Bearer ' + bot)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).expect(200);
  const reader = discovery.body.result.tools.find((t: { name: string }) => t.name === 'onboarding_procedure_get');
  expect(reader.description).toContain('Field Procedures');
  expect(reader.inputSchema.properties.topic.enum).toEqual(topics);
  for (const topic of topics) expect(reader.inputSchema.properties.topic.description).toContain(procedureTitles[topic]);

  // Access to the previous office and manual sources cannot supply a crew guide.
  vi.stubEnv('ENGINEERING_NOTION_TOKEN', 'test-engineering');
  vi.stubEnv('ENGINEERING_NOTION_PAGE_IDS', '3f7ef63881a681d98a49e9ba2304c37a,419ef63881a6812ab3a1db6e5102ba94,43cef63881a681f1a1d9cab82643ebc7');
  for (const topic of topics) {
    expect(await tool(bot, 'procedure_get', { topic })).toMatchObject({ status: 'missing' });
  }
  expect(fetch).not.toHaveBeenCalled();

  vi.stubEnv('HANDBOOK_NOTION_TOKEN', 'test-handbook');
  for (const topic of topics) {
    const { state, mock } = fixture(topic);
    const note = 'Check with the lead if the plan changes.';
    const reference = { ...block(topic, 'paragraph', ''), paragraph: {
      rich_text: [{ type: 'mention', plain_text: 'On the job', href: 'https://example.invalid' }],
    } };
    state.rows = [state.heading, state.line, block(topic, 'numbered_list_item', note),
      block(topic, 'heading_2', 'References'), reference];
    state.split = true;
    const url = '/api/onboarding/procedures/' + topic;
    const { candidate } = (await signer.get(url + '/preview').expect(200)).body.review;
    expect(candidate.steps).toEqual([instruction, note]);
    expect(await tool(bot, 'procedure_get', { topic })).toMatchObject({ status: 'unapproved' });
    await signer.post(url + '/decision').send({ action: 'approve', revision: candidate.revision, decisionId: null }).expect(200);
    const result = await tool(bot, 'procedure_get', { topic });
    expect(result).toMatchObject({ status: 'approved', topic, steps: [instruction, note] });
    expect(JSON.stringify(result)).not.toMatch(/On the job|example\.invalid/);
    const paths = new Set(mock.mock.calls.map(([input]) => new URL(input).pathname));
    expect(paths).toEqual(new Set(['/v1/pages/' + pages[topic], '/v1/blocks/' + pages[topic] + '/children']));
  }
});

it('matches staff and bot reads against the live owner-approved revision, stops on edits and permits a safe withdrawal during an outage', async () => {
  const { ownerId, signer, manager, admin, trainee, bot, ownerBot } = await readers();
  vi.stubEnv('PROTECH_OWNER_USER_ID', ownerId);
  const url = '/api/onboarding/procedures/kickoff';
  const lookup = () => tool(bot, 'procedure_get', { topic: 'kickoff' });
  const { state, mock } = fixture();
  await trainee.get('/api/onboarding/procedures/unlisted').expect(404);
  await trainee.get(url + '/preview').expect(403);
  expect(await tool(bot, 'procedure_get', { topic: 'training' })).toBeNull();
  expect(await tool(ownerBot, 'procedure_get', { topic: 'kickoff', pageId: pages.kickoff })).toBeNull();
  expect(await lookup()).toMatchObject({ status: 'missing' });
  expect(mock).not.toHaveBeenCalled();
  expect(await db.select().from(onbContentItems)).toHaveLength(0);
  vi.stubEnv('HANDBOOK_NOTION_TOKEN', 'test-reader');
  state.split = true;
  const blocked = await lookup();
  expect(blocked).toMatchObject({ status: 'unapproved', source: 'Notion' });
  expect(blocked).not.toHaveProperty('steps');
  expect((await manager.get(url + '/preview').expect(200)).body).not.toHaveProperty('review');
  expect((await admin.get(url + '/preview').expect(200)).body).not.toHaveProperty('review');
  expect(await tool(ownerBot, 'procedure_get', { topic: 'kickoff' })).not.toHaveProperty('review');
  const review = (await signer.get(url + '/preview').expect(200)).body.review;
  expect(review.candidate.steps).toEqual([instruction]);
  expect(JSON.stringify(review)).not.toContain(privateText);
  const approval = { action: 'approve', revision: review.candidate.revision, decisionId: null };
  for (const user of [manager, admin, trainee]) await user.post(url + '/decision').send(approval).expect(403);
  await request(app).post(url + '/decision').set('Authorization', 'Bearer ' + ownerBot).send(approval).expect(403);
  await signer.post(url + '/decision').send({ ...approval, steps: [instruction] }).expect(400);
  await signer.post(url + '/decision').send({ ...approval, revision: '0'.repeat(64) }).expect(409);
  const decision = (await signer.post(url + '/decision').send(approval).expect(200)).body;
  await signer.post(url + '/decision').send(approval).expect(409);
  const botRead = await lookup();
  expect(botRead).toMatchObject({ status: 'approved', topic: 'kickoff', steps: [instruction], revision: approval.revision, editedAt: date });
  const staffRead = await trainee.get(url).expect(200);
  expect(staffRead.headers['cache-control']).toContain('no-store');
  expect(staffRead.body).toMatchObject({ status: 'approved', steps: botRead.steps, revision: botRead.revision });
  for (const text of [privateText, 'test-reader', ownerId, pages.kickoff]) expect(JSON.stringify(botRead)).not.toContain(text);
  expect(await db.select().from(onbContentItems)).toHaveLength(0);
  vi.stubEnv('PROTECH_OWNER_USER_ID', randomUUID());
  expect(await lookup()).toMatchObject({ status: 'stale' });
  vi.stubEnv('PROTECH_OWNER_USER_ID', ownerId);
  // Same page timestamp, same block ID, different words.
  state.rows[2] = { ...block('kickoff', 'paragraph', 'Changed directions'), id: state.line.id };
  const stale = await lookup();
  expect(stale.status).toBe('stale');
  expect(stale).not.toHaveProperty('steps');
  await signer.post(url + '/decision').send({ ...approval, decisionId: decision.decisionId }).expect(409);
  state.denied = true;
  const missing = await lookup();
  expect(missing.status).toBe('missing');
  expect(JSON.stringify(missing)).not.toContain(privateText);
  await signer.post(url + '/decision').send({ action: 'withdraw', decisionId: decision.decisionId }).expect(200);
  await signer.post(url + '/decision').send({ action: 'withdraw', decisionId: decision.decisionId }).expect(409);
  state.denied = false;
  state.rows[2] = state.line;
  expect(await lookup()).toMatchObject({ status: 'unapproved' });
  const decisions = await db.select().from(onbProcedureDecisions);
  const audit = await db.select().from(onbAuditEvents).where(eq(onbAuditEvents.entityType, 'handbook_procedure'));
  expect(audit.map(r => r.action).sort()).toEqual(['procedure.approved', 'procedure.withdrawn']);
  expect(audit.every(r => r.actorId === ownerId && r.data.revision === approval.revision)).toBe(true);
  expect(JSON.stringify([audit, decisions])).not.toContain(instruction);
  expect(mock.mock.calls.every(([path, init]) => path.startsWith('https://api.notion.com/v1/') &&
    init.method === 'GET' && init.redirect === 'error' && init.cache === 'no-store' && !init.body)).toBe(true);
});

it.each(topics)('reuses an existing connection only for the exact configured %s page and never retries with another credential', async topic => {
  const { mock, state } = fixture(topic);
  const other = randomUUID().replaceAll('-', '');
  vi.stubEnv('ENGINEERING_NOTION_PAGE_IDS', other);
  vi.stubEnv('ENGINEERING_NOTION_TOKEN', 'test-engineering');
  vi.stubEnv('PROPOSAL_RULES_NOTION_PAGE_ID', other);
  vi.stubEnv('PROPOSAL_RULES_NOTION_TOKEN', 'test-sales');
  expect(await currentProcedure(db, topic)).toMatchObject({ status: 'missing' });
  expect(mock).not.toHaveBeenCalled();
  vi.stubEnv('PROPOSAL_RULES_NOTION_PAGE_ID', pages[topic]);
  expect(await currentProcedure(db, topic)).toHaveProperty('candidate');
  expect(mock.mock.calls[0]![1].headers).toMatchObject({ Authorization: 'Bearer test-sales' });
  vi.stubEnv('ENGINEERING_NOTION_PAGE_IDS', other + ',' + pages[topic]);
  mock.mockClear();
  expect(await currentProcedure(db, topic)).toHaveProperty('candidate');
  expect(mock.mock.calls[0]![1].headers).toMatchObject({ Authorization: 'Bearer test-engineering' });
  state.denied = true;
  mock.mockClear();
  expect(await currentProcedure(db, topic)).toMatchObject({ status: 'missing' });
  expect(mock).toHaveBeenCalledTimes(1);
  vi.stubEnv('HANDBOOK_NOTION_TOKEN', 'test-handbook');
  mock.mockClear();
  expect(await currentProcedure(db, topic)).toMatchObject({ status: 'missing' });
  expect(mock).toHaveBeenCalledTimes(1);
  expect(mock.mock.calls[0]![1].headers).toMatchObject({ Authorization: 'Bearer test-handbook' });
});

it('withholds partial, ambiguous, unsafe, archived and changed sections', async () => {
  vi.stubEnv('HANDBOOK_NOTION_TOKEN', 'test-handbook');
  const { state } = fixture();
  const read = () => currentProcedure(db, 'kickoff');
  const { heading, line } = state;
  for (const invalid of [
    [heading, { ...line, has_children: true }],
    [heading, line, { ...heading, id: randomUUID() }],
    [heading, block('kickoff', 'paragraph', 'A private password is sensitive')],
    [heading, block('kickoff', 'paragraph', 'Send to https://example.invalid')],
    [heading, block('kickoff', 'paragraph', 'A'.repeat(6001))],
    [heading, block('equipment', 'paragraph', instruction)],
    [heading, block('kickoff', 'child_page', instruction)],
    [heading, line, block('kickoff', 'heading_3', 'Another condition')],
  ]) {
    state.rows = invalid;
    expect(await read()).toMatchObject({ status: 'unapproved' });
  }
  state.rows = [line];
  expect(await read()).toMatchObject({ status: 'missing' });
  state.rows = [heading, line];
  state.page.archived = true;
  expect(await read()).toMatchObject({ status: 'missing' });
  state.page.archived = false;
  state.calls = 0;
  state.changed = true;
  expect(await read()).toMatchObject({ status: 'stale' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...state.page, id: pages.equipment })));
  expect(await read()).toMatchObject({ status: 'missing' });
});

it('uses the stored Sales page only when it matches, and never includes product preferences in the handbook', async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
  resetEnvCache();
  const { mock, state } = fixture();
  state.rows.unshift(
    block('kickoff', 'heading_2', 'ProTech OS approved proposal rules'),
    block('kickoff', 'paragraph', 'Preferred product: ceiling speaker = Origin Acoustics | D65'),
    block('kickoff', 'heading_2', 'Other'),
  );
  await saveRulesSource(db, { pageId: pages.kickoff, token: 'ntn_only_for_testing' }, null);
  mock.mockClear();
  expect(await currentProcedure(db, 'equipment')).toMatchObject({ status: 'missing' });
  expect(mock).not.toHaveBeenCalled();
  const result = await currentProcedure(db, 'kickoff');
  expect(result).toMatchObject({ candidate: { steps: [instruction] } });
  expect(JSON.stringify(result)).not.toMatch(/D65|ntn_only_for_testing/);
  await saveRulesSource(db, null, null);
  mock.mockClear();
  expect(await currentProcedure(db, 'kickoff')).toMatchObject({ status: 'missing' });
  expect(mock).not.toHaveBeenCalled();
});
