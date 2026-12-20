import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, customers, projects, intakeLinks, intakes, notifications, timelineEvents, userPermissionOverrides } from '@shared/schema';
import { app, db, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeEach(async () => { await resetDb(); });
const call = (token: string, name: string, args: object) =>
  request(app).post('/api/agent/tools/intake_' + name).set('Authorization', 'Bearer ' + token).send(args);

it('limits discovery and writes to the current Intake role and token scopes', async () => {
  const { bot, mint } = await botTokens();
  const writer = await mint(['intake:write']);
  const reader = await mint(['intake:read']);
  const names = async (token: string) => (await listTools(token)).map(t => t.name).filter(n => n.startsWith('intake_')).sort();
  expect(await names(writer)).toEqual(['intake_create', 'intake_get', 'intake_list', 'intake_update']);
  expect(await names(reader)).toEqual(['intake_get', 'intake_list']);
  const args = { requestId: randomUUID(), name: 'Fixture' };
  await call(reader, 'create', args).expect(403);
  await call(writer, 'create', { ...args, send: true }).expect(400);
  await call(writer, 'create', { ...args, customerId: randomUUID() }).expect(404);
  await db.insert(userPermissionOverrides).values({ userId: bot.id, module: 'intake', level: 'none' });
  expect(await names(writer)).toEqual([]);
  await call(writer, 'create', args).expect(403);
  await call(reader, 'list', {}).expect(403);
  expect(await db.select().from(intakes)).toHaveLength(0);
});

it('starts a private form once, finds and edits choices without returning or overwriting private answers', async () => {
  const { bot, mint } = await botTokens();
  const token = await mint(['intake:read', 'intake:write']);
  const [customer] = await db.insert(customers).values({ displayName: 'Fixture' }).returning();
  const id = randomUUID();
  const create = { requestId: id, name: 'Fixture 102', customerId: customer.id };
  for (let i = 0; i < 2; i++) expect((await call(token, 'create', create).expect(200)).body.result).toMatchObject({ id, version: 1 });
  await call(token, 'create', { ...create, name: 'Mismatch' }).expect(409);
  expect(await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, customer.id))).toHaveLength(1);
  expect(await db.select().from(intakeLinks)).toEqual([]);
  const answers = {
    project_type: { notes: 'private-note', clientNotes: 'private-client' }, scope_breadth: { values: ['Whole home'] },
    site_address: { value: 'private-address' }, hard_deadline: { value: 'Other', other: 'private-custom' },
    budget_range: { value: 'private-budget' }, cred_handling: { value: 'private-handling' },
  };
  await db.update(intakes).set({ answers, sealed: 'private-sealed' }).where(eq(intakes.id, id));
  const list = await call(token, 'list', { query: '102', customerId: customer.id }).expect(200);
  expect(list.body.result.items).toMatchObject([{ id }]);
  expect(list.text).not.toContain('private-');
  const get = async () => (await call(token, 'get', { id }).expect(200)).body.result;
  const detail = await get();
  expect(JSON.stringify(detail)).not.toMatch(/private-|gate_code|budget_range|sealed|clientNotes/);
  expect(detail.items).toContainEqual(expect.objectContaining({ questionId: 'scope_breadth', choices: ['Whole home'] }));
  await call(token, 'get', { id, section: 'credentials' }).expect(400);
  const edit = { id, expectedVersion: 1, edits: [{ questionId: 'project_type', choices: ['Service / upgrade'] }] };
  for (const questionId of ['entry_code', 'wifi_password', 'project_name', 'budget_range', 'bogus']) {
    await call(token, 'update', { ...edit, edits: [{ questionId, choices: ['invalid'] }] }).expect(400);
  }
  await call(token, 'update', { ...edit, edits: [{ questionId: 'hard_deadline', choices: ['Move-in date'] }] }).expect(409);
  await call(token, 'update', { ...edit, edits: [{ questionId: 'project_type', choices: ['wrong'] }] }).expect(400);
  await call(token, 'update', { ...edit, name: 'Renamed' }).expect(200);
  await call(token, 'update', edit).expect(409);
  const after = await get();
  expect(after).toMatchObject({ name: 'Renamed', version: 2 });
  expect(after.items).toContainEqual(expect.objectContaining({ questionId: 'project_type', choices: ['Service / upgrade'] }));
  const [saved] = await db.select().from(intakes).where(eq(intakes.id, id));
  expect(saved.sealed).toBe('private-sealed');
  expect(saved.answers).toEqual({ ...answers, project_type: { ...answers.project_type, value: 'Service / upgrade' } });
  const rows = await db.select().from(auditLog).where(eq(auditLog.actorUserId, bot.id));
  expect(rows.filter(r => r.action === 'intake.updated')).toMatchObject([{ entityId: id, actorKind: 'bot' }]);
  expect(rows.some(r => r.action === 'tool.intake_update')).toBe(true);
  expect(JSON.stringify(rows)).not.toContain('private-');
  await db.insert(intakeLinks).values({ intakeId: id, tokenHash: 'fixture-only' });
  await call(token, 'update', { id, expectedVersion: 2, name: 'Do not share' }).expect(409);
  expect(await get()).toMatchObject({ shared: true, version: 2, name: 'Renamed' });
  expect(await db.select().from(notifications)).toEqual([]);
});

it('requires CRM on job intake, infers the customer, and never relinks an existing request', async () => {
  const { mint } = await botTokens();
  const writer = await mint(['intake:write', 'crm:read']);
  const narrow = await mint(['intake:write']);
  const [client] = await db.insert(customers).values({ displayName: 'Job fixture' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Job fixture', customerId: client!.id }).returning();
  const input = { name: 'Site', requestId: randomUUID(), jobId: job!.id };
  await call(narrow, 'create', input).expect(403);
  await call(narrow, 'list', { jobId: job!.id }).expect(403);
  await call(writer, 'create', { ...input, customerId: randomUUID() }).expect(409);
  for (let n = 0; n < 2; n++) await call(writer, 'create', input).expect(200);
  await call(writer, 'create', { name: 'Site', requestId: input.requestId, customerId: client!.id }).expect(409);
  const result = await call(writer, 'list', { jobId: job!.id }).expect(200);
  expect(result.body.result.items).toMatchObject([{ id: input.requestId, customerId: client!.id }]);
  expect(await db.select().from(timelineEvents).where(eq(timelineEvents.projectId, job!.id))).toHaveLength(1);
});
