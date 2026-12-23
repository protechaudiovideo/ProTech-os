import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { onbContentItems, onbContentVersions, onbHelpRequests, onbTemplates } from '@shared/schema';
import { assignPath } from '../../server/onboarding/people';
import { ensureOnboardingSeed, resetSeedMemo } from '../../server/onboarding/seed';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); resetSeedMemo(); });

async function rpc(token: string, method: string, params: object = {}) {
  const res = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200);
  return res.body.result;
}

async function read(token: string, name: string, args: object = {}) {
  const result = await rpc(token, 'tools/call', { name: 'onboarding_' + name, arguments: args });
  return result && !result.isError ? JSON.parse(result.content[0].text) : null;
}

async function users() {
  const owner = await createUser({ email: 'owner@training.test', role: 'admin' });
  const tech = await createUser({ email: 'tech@training.test', role: 'technician' });
  const va = await createUser({ email: 'va@training.test', role: 'virtual_assistant' });
  const admin = await loggedIn(owner.email);
  async function token(userId: string, scope = 'onboarding:read') {
    const r = await admin.post('/api/admin/tokens').send({ name: 'Training test', userId, scopes: [scope] }).expect(201);
    return r.body.token as string;
  }
  return { owner, tech, va, token };
}

it('requires both scope and role, with self-only training status and no paperwork, notes or assessment actions', async () => {
  const { owner, tech, va, token } = await users();
  const rw = await token(owner.id, 'onboarding:write');
  const ro = await token(tech.id);
  const discover = async (t: string) => (await rpc(t, 'tools/list')).tools.map((x: { name: string }) => x.name).filter((n: string) => n.startsWith('onboarding_'));
  expect(await discover(await token(va.id))).toEqual([]);
  expect(await discover(await token(tech.id, 'core:read'))).toEqual([]);
  expect(await discover(await token(tech.id, 'operations:read'))).toEqual([]);
  expect((await discover(ro)).sort()).toEqual(['onboarding_library_get', 'onboarding_library_search', 'onboarding_my_help', 'onboarding_my_tools', 'onboarding_my_training', 'onboarding_procedure_get']);
  expect(await read(ro, 'my_training', { userId: owner.id })).toBeNull();
  expect(await read(ro, 'my_training')).toMatchObject({ steps: [] });
  expect(await db.select().from(onbTemplates)).toHaveLength(0);
  await ensureOnboardingSeed(db);
  const [path] = await db.select().from(onbTemplates).where(eq(onbTemplates.key, 'junior-technician'));
  await assignPath(db, { userId: owner.id, name: owner.name, isAdmin: true, level: 'manage' }, {
    userId: tech.id, templateId: path!.id, employmentType: 'employee', learningTrack: 'junior', jobRole: 'Technician',
    startDate: '2027-01-05', managerId: owner.id, mentorId: null,
  });
  const training = await read(ro, 'my_training');
  expect(training.steps.length).toBeGreaterThan(0);
  expect(JSON.stringify(training)).not.toMatch(/external_doc|checkin|acknowledgment|notApplicableReason|progressData|answerKey/);
  const taskId = training.steps[0].id;
  expect(await read(ro, 'my_training', { taskId })).toEqual({ step: training.steps[0] });
  expect(await read(rw, 'my_training', { taskId })).toBeNull();
  const apps = await read(ro, 'my_tools');
  expect(apps.length).toBeGreaterThan(0);
  expect(JSON.stringify(apps)).not.toMatch(/blockedReason|Url|mfaNotes|setupInstructions/);
});

it('isolates help status and published lesson text from private requests, queues, assessments and drafts', async () => {
  const { owner, tech, token } = await users();
  const t = await token(owner.id);
  const [mine, other, hidden] = await db.insert(onbHelpRequests).values([
    { userId: owner.id, category: 'Field question', description: 'Hidden text', idempotencyKey: randomUUID() },
    { userId: tech.id, category: 'App access', description: 'Hidden text', ownerId: owner.id, idempotencyKey: randomUUID() },
    { userId: owner.id, category: 'Private / accommodation', isPrivate: true, description: 'Hidden text', idempotencyKey: randomUUID() },
  ]).returning();
  const help = await read(t, 'my_help');
  expect(help.requests).toMatchObject([{ id: mine!.id, status: 'open' }]);
  expect(help.requests[0]).not.toHaveProperty('description');
  expect(await read(t, 'my_help', { requestId: mine!.id })).toEqual(help);
  for (const row of [other!, hidden!]) expect(await read(t, 'my_help', { requestId: row.id })).toBeNull();
  expect(await read(t, 'my_help', { scope: 'queue' })).toBeNull();
  const [lesson] = await db.insert(onbContentItems).values({ key: 'test-mcp', kind: 'lesson', inLibrary: true }).returning();
  const itemId = lesson!.id;
  const [version] = await db.insert(onbContentVersions).values({ contentItemId: itemId, version: 1, status: 'draft',
    title: 'Fixture', blocks: [{ type: 'text', md: 'Label each cable.' }], rubric: [{ id: '1', text: 'Hidden grading material', critical: true }] }).returning();
  expect(await read(t, 'library_get', { itemId })).toBeNull();
  await db.update(onbContentVersions).set({ status: 'published', publishedAt: new Date() }).where(eq(onbContentVersions.id, version!.id));
  expect((await read(t, 'library_search', { q: 'Fixture' })).items).toMatchObject([{ itemId }]);
  const item = await read(t, 'library_get', { itemId });
  expect(item.blocks).toEqual(['Label each cable.']);
  expect(item).not.toHaveProperty('rubric');
  expect(item).not.toHaveProperty('steps');
});
