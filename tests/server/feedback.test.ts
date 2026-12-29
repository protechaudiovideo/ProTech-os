import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, staffFeedback } from '@shared/schema';
import { agent, app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeEach(resetDb);

const body = { app: 'Projects', message: 'Show room names in search results.' };
const inbox = '/api/admin/feedback';

it('attributes feedback to the signed-in staff member and keeps the inbox private', async () => {
  await agent().post('/api/feedback').send(body).expect(401);
  await agent().get(inbox).expect(401);
  const author = await createUser({ email: 'field@example.test', role: 'technician', name: 'Field staff' });
  const staff = await loggedIn(author.email);
  const admin = await loggedIn((await createUser({ email: 'review@example.test', role: 'admin' })).email);
  await staff.get(inbox).expect(403);
  expect((await admin.get(inbox).expect(200)).body).toEqual({ items: [], total: 0, unreviewed: 0 });
  for (const invalid of [
    { ...body, message: '  \n ' }, { ...body, message: 'x'.repeat(2001) },
    { ...body, app: 'x'.repeat(81) }, { ...body, app: '/projects?client=private' },
    { ...body, authorName: 'Admin' }, { ...body, reviewed: true },
  ]) await staff.post('/api/feedback').send(invalid).expect(400);

  const first = (await staff.post('/api/feedback').send({ ...body, message: '  ' + body.message + '\n' }).expect(201)).body;
  await staff.patch(inbox + '/' + first.id).send({ reviewed: true }).expect(403);
  const second = (await admin.post('/api/feedback').send({ app: 'ProTech OS', message: 'x'.repeat(2000) }).expect(201)).body;
  const recent = await admin.get(inbox + '?limit=1').expect(200);
  expect(recent.headers['cache-control']).toContain('no-store');
  expect(recent.body.items.map((item: { id: string }) => item.id)).toEqual([second.id]);
  expect((await admin.get(inbox + '?limit=1&offset=1').expect(200)).body).toEqual({
    items: [{ ...body, id: first.id, createdAt: first.createdAt, authorName: author.name, reviewed: false }],
    total: 2, unreviewed: 2,
  });
  for (const query of ['limit=0', 'limit=101', 'offset=-1', 'offset=1&offset=2']) {
    await admin.get(inbox + '?' + query).expect(400);
  }
  await admin.patch(inbox + '/bad-id').send({ reviewed: true }).expect(400);
  await admin.patch(inbox + '/' + randomUUID()).send({ reviewed: true }).expect(404);
  await admin.patch(inbox + '/' + first.id).send({ reviewed: 'false' }).expect(400);
  await admin.patch(inbox + '/' + first.id).send({ reviewed: true, message: 'changed' }).expect(400);
  expect((await admin.patch(inbox + '/' + first.id).send({ reviewed: true }).expect(200)).body)
    .toEqual({ id: first.id, reviewed: true });
  expect((await admin.get(inbox + '?offset=2').expect(200)).body).toEqual({ items: [], total: 2, unreviewed: 1 });
  await admin.patch(inbox + '/' + first.id).send({ reviewed: false }).expect(200);
  expect((await admin.get(inbox).expect(200)).body.unreviewed).toBe(2);

  const rows = await db.select().from(auditLog).where(eq(auditLog.entityId, first.id));
  expect(rows).toHaveLength(3);
  expect(rows).toContainEqual(expect.objectContaining({ actorUserId: author.id, action: 'feedback.submitted' }));
  expect(JSON.stringify(rows)).not.toContain(body.message);
});

it('requires explicit feedback scopes for tools and admin access to read or change review state', async () => {
  const admin = await botTokens('Reviewer', 'admin');
  const field = await botTokens('Contributor', 'technician');
  const ordinary = await admin.mint(['core:read']);
  const reader = await admin.mint(['feedback:read']);
  const editor = await admin.mint(['feedback:write']);
  const writer = await field.mint(['feedback:write']);
  const names = async (token: string) =>
    (await listTools(token)).map(t => t.name).filter(name => name.startsWith('feedback_')).sort();
  expect(await names(ordinary)).toEqual([]);
  expect(await names(reader)).toEqual(['feedback_list']);
  expect(await names(writer)).toEqual(['feedback_submit']);
  expect(await names(editor)).toEqual(['feedback_list', 'feedback_set_reviewed', 'feedback_submit']);

  const use = (token: string, name: string) => request(app).post('/api/agent/tools/feedback_' + name)
    .set('Authorization', 'Bearer ' + token);
  await request(app).post('/api/feedback').set('Authorization', 'Bearer ' + writer).send(body).expect(403);
  await use(ordinary, 'list').send({}).expect(403);
  await use(reader, 'submit').send(body).expect(403);
  await use(writer, 'submit').send({ ...body, authorId: admin.bot.id }).expect(400);
  const { id } = (await use(writer, 'submit').send(body).expect(200)).body.result;
  await use(writer, 'list').send({}).expect(403);
  await use(writer, 'set_reviewed').send({ id, reviewed: true }).expect(403);
  await use(reader, 'set_reviewed').send({ id, reviewed: true }).expect(403);
  expect((await use(reader, 'list').send({}).expect(200)).body.result.items)
    .toMatchObject([{ id, ...body, authorName: 'Contributor', reviewed: false }]);
  await use(editor, 'set_reviewed').send({ id, reviewed: true }).expect(200);
  expect(await db.select().from(staffFeedback)).toMatchObject([{ id, authorId: field.bot.id, reviewed: true }]);
  const entries = await db.select().from(auditLog);
  expect(entries).toContainEqual(expect.objectContaining({ actorKind: 'bot', action: 'tool.feedback_submit' }));
  expect(JSON.stringify(entries)).not.toContain(body.message);
});
