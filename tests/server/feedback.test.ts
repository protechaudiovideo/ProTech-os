import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, notifications, staffFeedback, users } from '@shared/schema';
import { agent, app, createUser, db, loggedIn, resetDb, roleId } from './helpers';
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
    items: [{ ...body, id: first.id, createdAt: first.createdAt, activityAt: first.createdAt, latestReplyByAuthor: false, authorName: author.name, reviewed: false, replyCount: 0 }],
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

it('filters the admin inbox before paging and counts both tabs within a literal search', async () => {
  const staff = await loggedIn((await createUser({ email: 'field@example.test', role: 'technician', name: 'Alex Fox' })).email);
  const admin = await loggedIn((await createUser({ email: 'review@example.test', role: 'admin' })).email);
  const first = (await staff.post('/api/feedback').send(body).expect(201)).body;
  const second = (await staff.post('/api/feedback').send({ app: 'Inventory', message: 'Add 12% to project _labels.' }).expect(201)).body;
  await admin.post('/api/feedback').send({ app: 'Photos', message: 'Upload' }).expect(201);
  await admin.patch(inbox + '/' + first.id).send({ reviewed: true }).expect(200);
  const list = async (query: object) => (await admin.get(inbox).query(query).expect(200)).body;
  expect(await list({ search: ' PROJECT ', reviewed: true, limit: 1 })).toMatchObject({
    total: 2, unreviewed: 1, items: [{ id: first.id, reviewed: true }],
  });
  expect(await list({ search: 'Alex Fox', reviewed: false })).toMatchObject({
    total: 2, unreviewed: 1, items: [{ id: second.id, reviewed: false }],
  });
  expect(await list({ search: 'project', reviewed: true, offset: 1 })).toEqual({ total: 2, unreviewed: 1, items: [] });
  for (const search of ['12', '%', '_', 'invENTory']) {
    expect(await list({ search })).toMatchObject({ total: 1, items: [{ id: second.id }] });
  }
  for (const query of [{ reviewed: 'yes' }, { reviewed: 1 }, { search: 'x'.repeat(201) }]) {
    await admin.get(inbox).query(query).expect(400);
  }
  await staff.get(inbox).query({ search: 'Photos' }).expect(403);
  await staff.get('/api/feedback').query({ reviewed: true }).expect(400);
  const response = (await admin.post('/api/feedback/' + first.id + '/replies').send({ message: 'Which phone?', clientId: randomUUID() }).expect(201)).body;
  expect(await list({ limit: 1 })).toMatchObject({ items: [{ id: first.id, activityAt: response.createdAt, latestReplyByAuthor: false }] });
  const answer = (await staff.post('/api/feedback/' + first.id + '/replies').send({ message: 'iPhone', clientId: randomUUID() }).expect(201)).body;
  expect(await list({ reviewed: false, limit: 1 })).toMatchObject({ items: [{ id: first.id, activityAt: answer.createdAt, latestReplyByAuthor: true }] });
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
  expect(await names(reader)).toEqual(['feedback_list', 'feedback_mine', 'feedback_thread']);
  expect(await names(writer)).toEqual(['feedback_mine', 'feedback_reply', 'feedback_submit', 'feedback_thread']);
  expect(await names(editor)).toEqual(['feedback_list', 'feedback_mine', 'feedback_reply', 'feedback_set_reviewed', 'feedback_submit', 'feedback_thread']);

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
  expect((await use(reader, 'list').send({ reviewed: false, search: 'Contri' }).expect(200)).body.result)
    .toEqual({ total: 1, unreviewed: 0, items: [] });
  expect((await use(reader, 'list').send({ reviewed: true, search: 'ROOM' }).expect(200)).body.result.items)
    .toMatchObject([{ id, reviewed: true, activityAt: expect.any(String), latestReplyByAuthor: false }]);
  await use(reader, 'list').send({ reviewed: 'true' }).expect(400);
  expect(await db.select().from(staffFeedback)).toMatchObject([{ id, authorId: field.bot.id, reviewed: true }]);
  const question = { id, clientId: randomUUID(), message: 'Which phone did you use?' };
  await request(app).post('/api/feedback/' + id + '/replies').set('Authorization', 'Bearer ' + editor)
    .send({ clientId: question.clientId, message: question.message }).expect(403);
  await use(ordinary, 'thread').send({ id }).expect(403);
  await use(reader, 'reply').send(question).expect(403);
  await use(editor, 'reply').send({ ...question, authorId: field.bot.id }).expect(400);
  await use(writer, 'reply').send(question).expect(403);
  await use(editor, 'reply').send(question).expect(200);
  expect((await use(writer, 'mine').send({}).expect(200)).body.result.items).toMatchObject([{ id, replyCount: 1 }]);
  expect((await use(writer, 'thread').send({ id }).expect(200)).body.result)
    .toMatchObject({ id, canReply: true, replies: [{ authorName: 'Reviewer', message: question.message }] });
  const answer = { id, clientId: randomUUID(), message: 'Test handset.' };
  await use(writer, 'reply').send(answer).expect(200);
  expect((await use(reader, 'thread').send({ id }).expect(200)).body.result)
    .toMatchObject({ reviewed: false, replies: [{ message: question.message }, { message: answer.message }] });
  const entries = await db.select().from(auditLog);
  expect(entries).toContainEqual(expect.objectContaining({ actorKind: 'bot', action: 'tool.feedback_reply' }));
  expect(JSON.stringify(entries)).not.toContain(question.message);
  expect(JSON.stringify(entries)).not.toContain(answer.message);
  expect(entries).toContainEqual(expect.objectContaining({ actorKind: 'bot', action: 'tool.feedback_submit' }));
  expect(JSON.stringify(entries)).not.toContain(body.message);
});

it('keeps replies private, notifies only the other participant and reopens on staff follow-up', async () => {
  const author = await createUser({ email: 'field@example.test', role: 'technician', name: 'Field staff' });
  const reviewer = await createUser({ email: 'admin@example.test', role: 'admin', name: 'Admin' });
  const staff = await loggedIn(author.email);
  const admin = await loggedIn(reviewer.email);
  const peer = await loggedIn((await createUser({ email: 'peer@example.test', role: 'technician' })).email);
  const { id } = (await staff.post('/api/feedback').send(body).expect(201)).body;
  const thread = '/api/feedback/' + id;
  const replies = thread + '/replies';
  const question = { clientId: randomUUID(), message: 'Which screen was open?' };
  const answer = { clientId: randomUUID(), message: 'The materials list.' };
  await agent().get(thread).expect(401);
  await agent().post(replies).send(question).expect(401);
  await staff.post(replies).send(answer).expect(403);
  expect((await staff.get(thread).expect(200)).body).toMatchObject({ id, canReply: false, replies: [] });
  await admin.get('/api/feedback/bad-id').expect(400);
  await admin.post('/api/feedback/' + randomUUID() + '/replies').send(question).expect(404);
  for (const invalid of [
    { message: question.message }, { ...question, clientId: 'not-a-uuid' }, { ...question, message: '  ' },
    { ...question, message: 'x'.repeat(2001) }, { ...question, authorName: 'Fake sender' },
    { ...question, userId: reviewer.id },
  ]) await admin.post(replies).send(invalid).expect(400);

  await admin.patch(inbox + '/' + id).send({ reviewed: true }).expect(200);
  const [first, retry] = await Promise.all([
    admin.post(replies).send(question).expect(201),
    admin.post(replies).send(question).expect(201),
  ]);
  expect(first.body).toEqual(retry.body);
  expect(first.body).toMatchObject({ authorName: reviewer.name, message: question.message });
  await admin.post(replies).send({ ...question, message: 'Changed text' }).expect(409);
  await peer.get(thread).expect(404);
  await peer.post(replies).send(answer).expect(404);
  expect((await peer.get('/api/feedback').expect(200)).body).toEqual({ items: [], total: 0, unreviewed: 0 });
  const view = await staff.get(thread).expect(200);
  expect(view.headers['cache-control']).toContain('no-store');
  expect(view.body).toMatchObject({ id, ...body, reviewed: true, canReply: true, replies: [first.body] });
  const alerts = async (person: typeof staff) => (await person.get('/api/notifications').expect(200)).body;
  const notification = { kind: 'feedback.reply', module: 'feedback', url: '/feedback/' + id, readAt: null };
  expect(await alerts(staff)).toMatchObject({
    unread: 1, items: [{ ...notification, userId: author.id, title: expect.stringContaining(reviewer.name) }],
  });
  expect((await alerts(admin)).unread).toBe(0);
  expect((await alerts(peer)).unread).toBe(0);

  const response = (await staff.post(replies).send(answer).expect(201)).body;
  expect(response).toMatchObject({ authorName: author.name, message: answer.message });
  expect((await admin.get(thread).expect(200)).body).toMatchObject({ reviewed: false, replies: [first.body, response] });
  expect((await admin.get(inbox).expect(200)).body).toMatchObject({ unreviewed: 1, items: [{ id, replyCount: 2 }] });
  expect(await alerts(admin)).toMatchObject({
    unread: 1, items: [{ ...notification, userId: reviewer.id, title: expect.stringContaining(author.name) }],
  });
  // Replaying an accepted follow-up must not undo a later review or send another alert.
  await admin.patch(inbox + '/' + id).send({ reviewed: true }).expect(200);
  expect((await staff.post(replies).send(answer).expect(201)).body).toEqual(response);
  expect((await staff.get('/api/feedback').expect(200)).body).toMatchObject({ total: 1, items: [{ id, reviewed: true, replyCount: 2 }] });
  const notices = await db.select().from(notifications);
  expect(notices).toHaveLength(2);
  const log = await db.select().from(auditLog).where(eq(auditLog.entityId, id));
  const actors = log.filter(e => e.action === 'feedback.replied').map(e => e.actorUserId);
  expect(actors.sort()).toEqual([author.id, reviewer.id].sort());
  for (const text of [body.message, question.message, answer.message]) {
    expect(JSON.stringify([log, notices])).not.toContain(text);
  }
});

it('does not notify an administrator replying to their own feedback', async () => {
  const admin = await loggedIn((await createUser({ email: 'self@example.test', role: 'admin' })).email);
  const { id } = (await admin.post('/api/feedback').send(body).expect(201)).body;
  await admin.post('/api/feedback/' + id + '/replies').send({ clientId: randomUUID(), message: 'Reproduced.' }).expect(201);
  expect(await db.select().from(notifications)).toHaveLength(0);
});

it('honors a muted inbox and routes follow-ups only to a reviewer who still has access', async () => {
  const author = await createUser({ email: 'author@example.test', role: 'technician' });
  const first = await createUser({ email: 'one@example.test', role: 'admin' });
  const last = await createUser({ email: 'two@example.test', role: 'admin' });
  const staff = await loggedIn(author.email);
  await staff.put('/api/notifications/preferences').send({ category: 'other', inApp: false }).expect(200);
  const { id } = (await staff.post('/api/feedback').send(body).expect(201)).body;
  const thread = '/api/feedback/' + id;
  const replies = thread + '/replies';
  for (const admin of [first, last]) {
    const session = await loggedIn(admin.email);
    await session.post(replies).send({ clientId: randomUUID(), message: 'Question from ' + admin.name }).expect(201);
  }
  expect((await staff.get(thread).expect(200)).body.replies).toHaveLength(2);
  expect(await db.select().from(notifications)).toHaveLength(0);
  await staff.post(replies).send({ clientId: randomUUID(), message: 'First answer' }).expect(201);
  expect(await db.select().from(notifications)).toMatchObject([{ userId: last.id }]);
  await db.update(users).set({ roleId: await roleId('technician') }).where(eq(users.id, last.id));
  await staff.post(replies).send({ clientId: randomUUID(), message: 'Second answer' }).expect(201);
  const recipients = await db.select().from(notifications);
  expect(recipients.map(n => n.userId).sort()).toEqual([first.id, last.id].sort());
});
