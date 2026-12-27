// Mission Control on the server (docs/features/mission-control.md). The app's own 82 tests
// (artifacts/api-server/src/mission-control.test.ts, A-MC-14) are ported here group by group, with the ProTech OS
// changes: GrokBot pushes with a bot token (D-30c), Ben signs in with ProTech OS (D-30a), a TV is a device link
// (D-30b), and nothing goes to Grok unless OUTBOUND_ENABLED=true. Answers are captured by a local test server on
// 127.0.0.1; no outside host is ever called.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { eq, sql } from 'drizzle-orm';
import { apiTokens, auditLog, inboxItems, notifications, mcAnswerAttempts, mcAnswered, mcDeviceLinks, mcQuestions, mcState, mcTasks, userPermissionOverrides } from '@shared/schema';
import { ASK_MORE } from '@shared/missioncontrol/api';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { runJob } from '../../server/platform/jobs';
import { slug } from '../../server/missioncontrol/store';
import { agent, app, createUser, db, loggedIn, resetDb } from './helpers';

let webhook: Server;
let webhookUrl: string;
let replyStatus = 200;
let holdMs = 0;
let captures: { authorization?: string; body: Record<string, unknown> }[] = [];

type Agent = ReturnType<typeof agent>;
let ben: Agent;
let adminId: string;
let botToken: string;
let readToken: string;

const pushBody = {
  open: [{ client: 'Acme Audio', qs: [{ name: 'Install date', q: 'Can we install on Friday?', opts: ['Yes', 'Monday instead'] }] }],
  older: [{ question_id: 'older-1', client: 'Old client', name: 'Invoice', q: 'Ready to send?', opts: ['Send it'] }],
};
const bot = (method: 'get' | 'post', url: string, token = botToken) => request(app)[method](`/api/missioncontrol${url}`).set('Authorization', `Bearer ${token}`);
const push = (body: object = pushBody) => bot('post', '/questions').send(body);
const markAnswered = (body: object) => bot('post', '/questions/answered').send(body);
const taskPush = (body: object) => bot('post', '/tasks').send(body);
const answer = (id = 'acme-audio-install-date', text = 'Yes', who: Agent = ben) => who.post('/api/missioncontrol/answer').send({ question_id: id, answer: text });
const sync = (who: Agent = ben) => who.post('/api/missioncontrol/sync-request').send({});
const questions = (who: Agent = ben) => who.get('/api/missioncontrol/questions');
const count = async (table: typeof mcAnswerAttempts | typeof mcAnswered | typeof mcTasks | typeof mcQuestions) =>
  ((await db.select({ n: sql<number>`count(*)::int` }).from(table)) as [{ n: number }])[0].n;

function setEnv(values: Record<string, string>) {
  for (const [k, v] of Object.entries(values)) vi.stubEnv(k, v);
  resetEnvCache();
}

async function makeToken(scopes: string[], userId = adminId) {
  const token = `ptos_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
  await db.insert(apiTokens).values({ name: 'GrokBot', tokenHash: sha256(token), tokenPrefix: token.slice(0, 12), userId, scopes });
  return token;
}

/** Fails the next insert into a Mission Control table (the app's tests broke the pool connection instead). */
async function failInsertsInto(table: string, fn: () => Promise<unknown>) {
  await db.execute(sql.raw(`create or replace function missioncontrol.test_fail() returns trigger language plpgsql as $$ begin raise exception 'test-only failure with private answer text'; end $$`));
  await db.execute(sql.raw(`create trigger test_fail before insert on missioncontrol.${table} for each row execute function missioncontrol.test_fail()`));
  try {
    return await fn();
  } finally {
    await db.execute(sql.raw(`drop trigger if exists test_fail on missioncontrol.${table}`));
  }
}

/** A Mission Control screen: an admin makes a device link, then a fresh browser opens it. */
async function makeDevice(name = 'Office TV') {
  const created = await ben.post('/api/missioncontrol/devices').send({ name }).expect(201);
  const token = (created.body.url as string).split('#')[1]!;
  const screen = agent();
  await screen.post('/api/public/missioncontrol/device-link/redeem').send({ token }).expect(200);
  return { screen, token, id: created.body.id as string, url: created.body.url as string };
}

beforeAll(async () => {
  webhook = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    captures.push({ authorization: req.headers.authorization, body: JSON.parse(body) });
    if (holdMs) await new Promise((resolve) => setTimeout(resolve, holdMs));
    res.writeHead(replyStatus).end();
  }).listen(0, '127.0.0.1');
  await once(webhook, 'listening');
  const address = webhook.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed');
  webhookUrl = `http://127.0.0.1:${address.port}/capture`;
});

beforeEach(async () => {
  vi.unstubAllEnvs();
  setEnv({ GROK_WEBHOOK_URL: webhookUrl, GROK_WEBHOOK_KEY: 'test-webhook-only', OUTBOUND_ENABLED: 'true' });
  await resetDb();
  const admin = await createUser({ email: 'ben@protech.test', name: 'Ben Owner', role: 'admin' });
  adminId = admin.id;
  ben = await loggedIn('ben@protech.test');
  botToken = await makeToken(['missioncontrol:write']);
  readToken = await makeToken(['missioncontrol:read']);
  captures = [];
  replyStatus = 200;
  holdMs = 0;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  resetEnvCache();
  await new Promise<void>((resolve, reject) => webhook.close((err) => (err ? reject(err) : resolve())));
});

describe('tasks feed (MC-019, MC-020)', () => {
  const task = { id: 'task-one', title: 'Review the speaker order', priority: 1 };

  it('takes GrokBot’s token, not a login; refuses no token, a wrong token, a token without the scope, and a person', async () => {
    await request(app).post('/api/missioncontrol/tasks').send({ tasks: [] }).expect(401);
    await request(app).post('/api/missioncontrol/tasks').set('Authorization', 'Bearer wrong').send({ tasks: [] }).expect(401);
    await request(app).post('/api/missioncontrol/tasks').set('Authorization', 'Bearer ptos_not-a-real-token').send({ tasks: [] }).expect(401);
    await taskPush({ tasks: [task] }).expect(200);
    await bot('post', '/tasks', readToken).send({ tasks: [task] }).expect(403);
    const other = await makeToken(['crm:write']);
    await bot('post', '/tasks', other).send({ tasks: [task] }).expect(403);
    expect((await ben.post('/api/missioncontrol/tasks').send({ tasks: [task] }).expect(403)).body.error).toMatch(/bot token/);
  });

  it('rejects malformed, blank, oversized, duplicate, invalid-date and unknown-field pushes without replacing tasks', async () => {
    await taskPush({ tasks: [task] }).expect(200);
    const bad = [
      {}, { tasks: [], extra: true }, { tasks: [task, task] },
      { tasks: [{ ...task, id: '' }] }, { tasks: [{ ...task, title: '  ' }] },
      { tasks: [{ ...task, id: 'x'.repeat(301) }] }, { tasks: [{ ...task, title: 'x'.repeat(1001) }] },
      { tasks: [{ ...task, client: 'x'.repeat(201) }] }, { tasks: [{ ...task, note: 'x'.repeat(5001) }] },
      { tasks: [{ ...task, extra: true }] }, { tasks: [{ ...task, priority: 0 }] },
      { tasks: [{ ...task, priority: 100 }] }, { tasks: [{ ...task, priority: 1.5 }] },
      { tasks: [{ ...task, priority: '1' }] }, { tasks: [{ ...task, due: 'Friday' }] },
      { tasks: [{ ...task, due: '2026-02-30' }] },
      { tasks: Array.from({ length: 501 }, (_, i) => ({ ...task, id: `too-many-${i}` })) },
    ];
    for (const body of bad) {
      const res = await taskPush(body).expect(400);
      expect(res.body.error).toMatch(/^Invalid tasks: /);
    }
    expect((await ben.get('/api/missioncontrol/tasks').expect(200)).body.tasks.map((t: { id: string }) => t.id)).toEqual(['task-one']);
  });

  it('merges partial and empty feeds without removing tasks and accepts ISO dates and datetimes', async () => {
    expect((await taskPush({ tasks: [task] }).expect(200)).body).toEqual({ ok: true, tasks: 1 });
    await taskPush({ tasks: [
      { id: 'new', title: 'New task', priority: 2, client: 'Example client', note: 'A note', due: '2026-12-11' },
      { id: 'next', title: 'Next task', priority: 3, due: '2026-12-12T15:00:00-05:00' },
    ] }).expect(200);
    const data = (await ben.get('/api/missioncontrol/tasks').expect(200)).body;
    expect(data.tasks.map((t: { id: string }) => t.id)).toEqual(['task-one', 'new', 'next']);
    expect(data.tasks[1]).toMatchObject({ client: 'Example client', note: 'A note', due: '2026-12-11T00:00:00.000Z', sort_order: 1 });
    expect(data.tasks[2].due).toBe('2026-12-12T20:00:00.000Z');
    expect(new Date(data.last_tasks_push_at).toISOString()).toBe(data.last_tasks_push_at);
    await taskPush({ tasks: [] }).expect(200);
    const empty = (await ben.get('/api/missioncontrol/tasks')).body;
    expect(empty.tasks).toEqual(data.tasks);
    expect(empty.last_tasks_push_at).toEqual(expect.any(String));
  });

  it('serializes two partial feeds and lets just one conflicting edit or completion win', async () => {
    const other = { ...task, id: 'other' };
    await Promise.all([taskPush({ tasks: [task] }).expect(200), taskPush({ tasks: [other] }).expect(200)]);
    const read = async () => (await request(app).post('/api/agent/tools/missioncontrol_list_tasks')
      .set('Authorization', 'Bearer ' + botToken).send({}).expect(200)).body.result.tasks as { id: string; version: string; title: string }[];
    const before = await read();
    expect(before).toHaveLength(2);
    const expectedVersion = before.find(t => t.id === task.id)!.version;
    const edit = { ...task, title: 'Updated task', expectedVersion };
    const [edited, closed] = await Promise.all([
      taskPush({ tasks: [edit] }),
      taskPush({ tasks: [], completed: [{ id: task.id, expectedVersion }] }),
    ]);
    const current = await read();
    expect(current.find(t => t.id === other.id)).toEqual(before.find(t => t.id === other.id));
    if (closed.status === 200) {
      expect(current).toHaveLength(1);
      expect(edited.body.hidden_completed).toBe(1);
    } else {
      expect(closed.status).toBe(409);
      expect(edited.status).toBe(200);
      expect(current.find(t => t.id === task.id)?.title).toBe(edit.title);
    }
  });

  it('orders by priority, then due with null last, then original push order', async () => {
    await taskPush({ tasks: [
      { id: 'low', title: 'Low', priority: 2, due: '2026-01-01' },
      { id: 'no-date', title: 'No date', priority: 1 },
      { id: 'later', title: 'Later', priority: 1, due: '2026-12-12' },
      { id: 'tie-a', title: 'First tie', priority: 1, due: '2026-12-11' },
      { id: 'tie-b', title: 'Second tie', priority: 1, due: '2026-12-11' },
    ] }).expect(200);
    expect((await ben.get('/api/missioncontrol/tasks')).body.tasks.map((t: { id: string }) => t.id)).toEqual(['tie-a', 'tie-b', 'later', 'no-date', 'low']);
  });

  it('rolls back a replacement when a database insert fails, and does not log the details', async () => {
    await taskPush({ tasks: [task] }).expect(200);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = (await failInsertsInto('tasks', () => taskPush({ tasks: [{ ...task, id: 'replacement' }] }))) as request.Response;
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Request failed' });
      expect(JSON.stringify(log.mock.calls)).not.toContain('private answer text');
    } finally {
      log.mockRestore();
    }
    expect((await ben.get('/api/missioncontrol/tasks')).body.tasks.map((t: { id: string }) => t.id)).toEqual(['task-one']);
  });

  it('GET tasks: 401 without a login, 403 without Mission Control access, 200 for Ben, a screen, and a read token', async () => {
    await taskPush({ tasks: [task] }).expect(200);
    await request(app).get('/api/missioncontrol/tasks').expect(401);
    await createUser({ email: 'pm@protech.test', role: 'project_manager' });
    await (await loggedIn('pm@protech.test')).get('/api/missioncontrol/tasks').expect(403);
    const signedIn = await ben.get('/api/missioncontrol/tasks').expect(200);
    expect(signedIn.body.tasks.map((t: { id: string }) => t.id)).toEqual(['task-one']);
    const withToken = await bot('get', '/tasks', readToken).expect(200);
    expect(withToken.body).toEqual(signedIn.body);
    await bot('get', '/tasks', 'ptos_wrong').expect(401);
    const { screen } = await makeDevice();
    expect((await screen.get('/api/missioncontrol/tasks').expect(200)).body).toEqual(signedIn.body);
  });
});

describe('machine push (MC-012 – MC-016)', () => {
  it('groups open questions and preserves both sections on an empty push', async () => {
    expect((await push()).body).toEqual({ ok: true, open: 1, older: 1, hidden_answered: 0 });
    const list = await questions().expect(200);
    expect(list.body.open[0].client).toBe('Acme Audio');
    expect(list.body.open[0].qs[0]).toEqual({ question_id: 'acme-audio-install-date', client: 'Acme Audio', name: 'Install date', q: 'Can we install on Friday?', opts: ['Yes', 'Monday instead'], last_attempt: null, questionVersion: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(list.body.older[0]).toMatchObject({ question_id: 'older-1', client: 'Old client' });
    expect((await push({ open: [], older: [] })).body.open).toBe(0);
    expect((await questions()).body).toMatchObject({ open: list.body.open, older: list.body.older, last_push_at: expect.any(String) });
  });

  it('keeps push order inside and across client groups (MC-034)', async () => {
    await push({
      open: [
        { client: 'B client', qs: [{ name: 'Second', q: 'Q?', opts: ['Y'] }, { name: 'First', q: 'Q?', opts: ['Y'] }] },
        { client: 'A client', qs: [{ name: 'Only', q: 'Q?', opts: ['Y'] }] },
      ],
      older: [{ client: 'Z', name: 'Old 2', q: 'Q?', opts: ['Y'] }, { client: 'A', name: 'Old 1', q: 'Q?', opts: ['Y'] }],
    }).expect(200);
    const list = (await questions()).body;
    expect(list.open.map((g: { client: string }) => g.client)).toEqual(['B client', 'A client']);
    expect(list.open[0].qs.map((q: { name: string }) => q.name)).toEqual(['Second', 'First']);
    expect(list.older.map((q: { name: string }) => q.name)).toEqual(['Old 2', 'Old 1']);
  });

  it('does not need a person’s login, but does need GrokBot’s write scope', async () => {
    await push().expect(200);
    await bot('post', '/questions', readToken).send(pushBody).expect(403);
  });

  it('requires a valid bearer token, and refuses the old push-key style and a person’s session', async () => {
    await request(app).post('/api/missioncontrol/questions').send(pushBody).expect(401);
    await request(app).post('/api/missioncontrol/questions').set('Authorization', 'Bearer wrong').send(pushBody).expect(401);
    await request(app).post('/api/missioncontrol/questions').set('Authorization', botToken).send(pushBody).expect(401);
    await ben.post('/api/missioncontrol/questions').send(pushBody).expect(403);
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.tokenHash, sha256(botToken)));
    await push().expect(401);
  });

  it('rejects invalid/unknown/blank/oversized content without replacing existing questions (MC-014)', async () => {
    await push();
    for (const body of [
      {}, { open: [], older: [], extra: true },
      { open: [{ client: ' ', qs: [] }], older: [] },
      { open: [{ client: 'A', qs: [{ name: 'N', q: '', opts: ['Y'] }] }], older: [] },
      { open: [], older: [{ client: 'A', name: 'N', q: 'Q', opts: [4] }] },
      { open: [], older: [{ client: 'A', name: 'N', q: 'Q', opts: [] }] },
      { open: [], older: [{ client: 'A', name: 'N', q: 'Q', opts: Array(13).fill('Y') }] },
      { open: [], older: [{ client: 'A', name: 'N', q: 'Q', opts: ['Y'], surprise: 1 }] },
      { open: [], older: [{ client: 'A', name: 'N', q: 'x'.repeat(5001), opts: ['Y'] }] },
      { open: [], older: [{ client: 'x'.repeat(201), name: 'N', q: 'Q', opts: ['Y'] }] },
      { open: [], older: [{ client: 'A', name: 'x'.repeat(201), q: 'Q', opts: ['Y'] }] },
      { open: [], older: [{ client: 'A', name: 'N', q: 'Q', opts: ['x'.repeat(301)] }] },
      { open: [], older: [{ client: 'A', question_id: 'x'.repeat(301), name: 'N', q: 'Q', opts: ['Y'] }] },
      { open: [{ client: 'A', qs: Array.from({ length: 101 }, (_, i) => ({ name: `N${i}`, q: 'Q', opts: ['Y'] })) }], older: [] },
      { open: Array.from({ length: 51 }, (_, i) => ({ client: `C${i}`, qs: [] })), older: [] },
      { open: [], older: Array.from({ length: 501 }, (_, i) => ({ client: 'A', name: `N${i}`, q: 'Q', opts: ['Y'] })) },
    ]) await push(body).expect(400);
    expect((await questions()).body.open).toHaveLength(1);
  });

  it('refuses more than 1,000 questions in total', async () => {
    const open = Array.from({ length: 10 }, (_, g) => ({ client: `C${g}`, qs: Array.from({ length: 100 }, (_, i) => ({ name: `N${i}`, q: 'Q', opts: ['Y'] })) }));
    expect((await push({ open, older: [] }).expect(200)).body.open).toBe(1000);
    expect((await push({ open, older: [{ client: 'X', name: 'One more', q: 'Q', opts: ['Y'] }] }).expect(400)).body.error).toMatch(/At most 1000 questions/);
    expect(await count(mcQuestions)).toBe(1000);
  });

  it('rejects collisions, including collisions between derived and explicit ids (MC-015)', async () => {
    const body = structuredClone(pushBody);
    body.older[0]!.question_id = 'acme-audio-install-date';
    await push(body).expect(400);
    expect(await count(mcQuestions)).toBe(0);
  });

  it('derives stable slugs', () => {
    expect(slug('  ACME & Sons  ', ' -- PO Approval?! ')).toBe('acme-sons-po-approval');
    expect(slug('A', 'B___C')).toBe('a-b-c');
  });
});

describe('question merge and explicit closure', () => {
  const t1 = '2025-04-01T09:00:00-04:00';
  const t2 = '2025-04-01T09:01:00-04:00';
  const t3 = '2025-04-01T09:02:00-04:00';
  const feed = (ids: string[], issued_at?: string, q = 'Original?', client = 'Example') => ({
    open: [{ client, qs: ids.map(question_id => ({ question_id, name: 'Site decision', q, opts: ['Yes', 'No'] })) }],
    older: [], issued_at,
  });
  const rows = async () => ({
    questions: await db.select().from(mcQuestions).orderBy(mcQuestions.id),
    mirrors: await db.select().from(inboxItems).orderBy(inboxItems.dedupeKey),
  });

  it('A+B, B alone, an empty feed and retries preserve both cards and never repeat notifications', async () => {
    await push(feed(['A', 'B'])).expect(200);
    const first = await rows();
    await push(feed(['B'])).expect(200);
    await push({ open: [], older: [] }).expect(200);
    await push(feed(['A', 'B'])).expect(200);
    expect(await rows()).toEqual(first);
    expect((await questions()).body.open[0].qs.map((q: { question_id: string }) => q.question_id)).toEqual(['A', 'B']);
    expect(await db.select().from(notifications)).toHaveLength(1);
    await markAnswered({ question_id: 'A' }).expect(200);
    await push(feed(['A', 'B'])).expect(200);
    expect((await rows()).mirrors.map(i => [i.data.questionId, i.status])).toEqual([['A', 'answered'], ['B', 'open']]);
    expect((await questions()).body.open[0].qs).toHaveLength(1);
    expect(captures).toHaveLength(0);
  });

  it('updates both copies in place, checks per-question source time and rejects a stale batch in full', async () => {
    await push(feed(['A', 'B'], t1)).expect(200);
    const first = await rows();
    await push(feed(['A'], t3, 'Latest?')).expect(200);
    await push(feed(['B'], t2, 'Separate change?')).expect(200);
    const latest = await rows();
    expect(latest.questions.map(q => [q.id, q.q])).toEqual([[first.questions[0]!.id, 'Latest?'], [first.questions[1]!.id, 'Separate change?']]);
    expect(latest.mirrors.map(i => [i.id, i.body])).toEqual([[first.mirrors[0]!.id, 'Latest?'], [first.mirrors[1]!.id, 'Separate change?']]);
    await push(feed(['A'], t3, 'Latest?')).expect(200);
    for (const version of [t1, t2, t3, undefined]) {
      const rejected = await push(feed(['C', 'A'], version, 'Stale?')).expect(409);
      expect(rejected.body.code).toBe('stale_question');
      expect(JSON.stringify(rejected.body)).not.toContain('Latest?');
    }
    await markAnswered({ question_ids: ['B', 'A'], issued_at: t2 }).expect(409);
    await markAnswered({ question_id: 'A' }).expect(409);
    await markAnswered({ question_id: 'A', issued_at: 'now' }).expect(400);
    expect(await rows()).toEqual(latest);
    expect(await count(mcAnswered)).toBe(0);
    await markAnswered({ question_id: 'A', issued_at: t3 }).expect(200);
    await push(feed(['A'], t1, 'Older?')).expect(200);
    expect((await rows()).mirrors[0]).toMatchObject({ body: 'Latest?', answer: 'Answered in Grok chat', status: 'answered' });
    expect(await db.select().from(notifications)).toHaveLength(1);
  });

  it('requires the actual reviewed wording across TV, Inbox and MCP, even after a change is undone', async () => {
    const tool = (name: string) => request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + botToken);
    const { screen } = await makeDevice();
    await push(feed(['A'], t1)).expect(200);
    const original = (await questions(screen)).body.open[0].qs[0].questionVersion;
    expect(original).toMatch(/^[a-f0-9]{64}$/);
    const item = (await ben.get('/api/inbox').expect(200)).body.items[0];
    expect(item.questionVersion).toBe(original);
    const id = item.id;
    expect((await tool('inbox_get').send({ id }).expect(200)).body.result.questionVersion).toBe(original);
    await push(feed(['A'], t2, 'Replacement?')).expect(200);
    const replacement = (await questions()).body.open[0].qs[0].questionVersion;
    expect(replacement).not.toBe(original);
    expect((await ben.get('/api/inbox/' + id).expect(200)).body.questionVersion).toBe(replacement);
    const stale = { answer: 'Yes', questionVersion: original };
    for (const submit of [
      () => screen.post('/api/missioncontrol/answer').send({ question_id: 'A', ...stale }),
      () => ben.post('/api/missioncontrol/answer').send({ question_id: 'inbox:' + id, ...stale }),
      () => ben.post('/api/inbox/' + id + '/answer').send(stale),
      () => answer('A'),
      () => ben.post('/api/inbox/' + id + '/answer').send({ answer: 'Yes' }),
      () => tool('inbox_answer').send({ id, ...stale }),
      () => tool('inbox_answer').send({ id, answer: 'Yes' }),
    ]) {
      const result = await submit().expect(409);
      expect(result.body.code).toBe('stale_question');
      expect(JSON.stringify(result.body)).not.toContain('Replacement?');
    }
    await push(feed(['A'], t3)).expect(200);
    const current = (await tool('inbox_get').send({ id }).expect(200)).body.result.questionVersion;
    expect([original, replacement]).not.toContain(current);
    await ben.post('/api/inbox/' + id + '/answer').send(stale).expect(409);
    expect((await rows()).mirrors[0]).toMatchObject({ status: 'open', answer: null });
    expect(await count(mcAnswered)).toBe(0);
    expect(await count(mcAnswerAttempts)).toBe(0);
    expect(captures).toHaveLength(0);
    const reviewed = { id, answer: 'No', questionVersion: current };
    const saved = await tool('inbox_answer').send(reviewed).expect(200);
    expect(saved.body.result).toMatchObject({ already: false, item: { answer: 'No', delivery: 'acknowledged' } });
    expect(saved.body.result.item).not.toHaveProperty('questionVersion');
    expect((await tool('inbox_answer').send(reviewed).expect(200)).body.result.already).toBe(true);
    expect(captures).toHaveLength(1);
    expect(captures[0]!.body).toMatchObject({ question_id: 'A', question: 'Original?', answer: 'No' });
  });

  it('invalidates a changed title or options and allows a fresh direct answer from a paired screen', async () => {
    const { screen } = await makeDevice();
    await push(feed(['A'], t1)).expect(200);
    const read = async () => (await questions(screen)).body.open[0].qs[0].questionVersion;
    const submit = (questionVersion: string) => screen.post('/api/missioncontrol/answer').send({ question_id: 'A', questionVersion, answer: 'Later' });
    const original = await read();
    const edited = feed(['A'], t2);
    edited.open[0]!.qs[0]!.opts = ['Now', 'Later'];
    await push(edited).expect(200);
    const options = await read();
    expect(options).not.toBe(original);
    await submit(original).expect(409);
    edited.open[0]!.qs[0]!.name = 'Other decision';
    await push({ ...edited, issued_at: t3 }).expect(200);
    const fresh = await read();
    expect(fresh).not.toBe(options);
    await submit(options).expect(409);
    await submit('bad-version').expect(400);
    await submit(fresh).expect(200);
    expect(captures).toHaveLength(1);
    expect((await rows()).mirrors[0]).toMatchObject({ answer: 'Later', status: 'answered' });
  });

  it('allows legacy answers after a refresh or section move without material changes', async () => {
    const source = feed(['A'], t1);
    await push(source).expect(200);
    const initial = (await questions()).body.open[0].qs[0].questionVersion;
    await push({ ...source, issued_at: t2 }).expect(200);
    await push({ issued_at: t3, open: [], older: [{ client: 'Example', ...source.open[0]!.qs[0]! }] }).expect(200);
    expect((await questions()).body.older[0].questionVersion).toBe(initial);
    await answer('A').expect(200);
    expect(captures).toHaveLength(1);
  });

  it('moves one question to older and back without resetting reminders, touching its sibling or accepting a stale move', async () => {
    await push(feed(['A', 'B'], t1)).expect(200);
    const first = await rows();
    const older = {
      issued_at: t2, open: [],
      older: [{ client: 'Example', question_id: 'A', name: 'Updated title', q: 'Updated?', opts: ['Review'] }],
    };
    await push(older).expect(200);
    expect((await questions()).body).toMatchObject({
      open: [{ qs: [{ question_id: 'B' }] }], older: [{ question_id: 'A', name: 'Updated title', opts: ['Review'] }],
    });
    const second = await rows();
    expect(second.mirrors[0]).toMatchObject({
      id: first.mirrors[0]!.id, title: 'Updated title', older: true, body: 'Updated?', options: ['Review'],
      createdAt: first.mirrors[0]!.createdAt, remindAt: first.mirrors[0]!.remindAt, status: 'open',
    });
    expect(second.mirrors[1]).toEqual(first.mirrors[1]);
    await push(feed(['A'], t3, 'Recovered?')).expect(200);
    await push(older).expect(409);
    expect((await rows()).mirrors[0]).toMatchObject({ id: first.mirrors[0]!.id, older: false, body: 'Recovered?' });
    expect((await questions()).body.older).toHaveLength(0);
    expect(await db.select().from(notifications)).toHaveLength(1);
  });

  it('prevents unrelated items from being rewritten or settled through a reused Inbox key', async () => {
    await db.insert(inboxItems).values({
      dedupeKey: 'missioncontrol:A', title: 'Unrelated approval', source: 'purchasing', type: 'purchase_approval',
    });
    const first = await rows();
    await push(feed(['B', 'A'])).expect(409);
    await markAnswered({ question_id: 'A' }).expect(404);
    expect(await rows()).toEqual(first);
  });

  it('refuses revisions and chat acknowledgements during an active delivery but preserves the original answer on retries', async () => {
    await push(feed(['A'], t1)).expect(200);
    await db.execute(sql`insert into missioncontrol.sending (question_id, claimed_at) values ('A', now())`);
    await push(feed(['A'], t2, 'Replacement?')).expect(409);
    await markAnswered({ question_id: 'A', issued_at: t2 }).expect(409);
    await db.execute(sql`delete from missioncontrol.sending where question_id = 'A'`);
    await answer('A', 'Original response').expect(200);
    await answer('A', 'Late response').expect(200);
    await markAnswered({ question_id: 'A' }).expect(200);
    await push(feed(['A'], t3, 'Replacement?')).expect(200);
    expect((await rows()).mirrors[0]).toMatchObject({ status: 'answered', answer: 'Original response', body: 'Original?' });
    expect((await db.select().from(mcAnswered))[0]!.answer).toBe('Original response');
    expect(captures).toHaveLength(1);
  });

  it('rejects invalid times and ambiguous IDs while supporting the full 300-character ID limit', async () => {
    for (const bad of [
      feed(['A', 'A']), feed(['A ']), feed(['inbox:abc']), feed(['A'], 'bad'),
      feed(['A'], new Date(Date.now() + 3600_000).toISOString()),
    ]) await push(bad).expect(400);
    const id = 'x'.repeat(300);
    await push(feed([id], t1)).expect(200);
    await push(feed([id], t2, 'Other?', 'Different client')).expect(409);
    await markAnswered({ question_id: id, issued_at: t2 }).expect(200);
    expect((await rows()).mirrors).toMatchObject([{ data: { questionId: id }, status: 'answered' }]);
  });

  it('serializes simultaneous partial pushes, competing edits and closure racing a replay', async () => {
    await Promise.all([push(feed(['A'], t1)).expect(200), push(feed(['B'], t1)).expect(200), push(feed(['A'], t1)).expect(200)]);
    expect((await rows()).mirrors).toHaveLength(2);
    const [mid] = await Promise.all([push(feed(['A'], t2, 'Middle?')), push(feed(['A'], t3, 'Latest?')).expect(200)]);
    expect([200, 409]).toContain(mid.status);
    await Promise.all([markAnswered({ question_id: 'A', issued_at: t3 }).expect(200), push(feed(['A'], t3, 'Latest?')).expect(200)]);
    expect((await rows()).mirrors).toMatchObject([{ body: 'Latest?', status: 'answered' }, { body: 'Original?', status: 'open' }]);
    expect(await count(mcAnswered)).toBe(1);
    expect(await db.select().from(notifications)).toHaveLength(2);
  });

  it('rolls back a failed mirror update and a failed settlement including their version and answer', async () => {
    await push(feed(['A'], t1)).expect(200);
    const first = await rows();
    await db.execute(sql`create function missioncontrol.fail_mirror() returns trigger language plpgsql as $$
      begin raise exception 'private test message'; end $$`);
    await db.execute(sql`create trigger fail_mirror before update on core.inbox_items for each row execute function missioncontrol.fail_mirror()`);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await push(feed(['B', 'A'], t3, 'New text?')).expect(500);
      await markAnswered({ question_id: 'A', issued_at: t2 }).expect(500);
      expect(await count(mcAnswered)).toBe(0);
      expect(await rows()).toEqual(first);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private test message');
      expect(await db.select().from(notifications)).toHaveLength(1);
    } finally {
      log.mockRestore();
      await db.execute(sql`drop trigger fail_mirror on core.inbox_items`);
      await db.execute(sql`drop function missioncontrol.fail_mirror()`);
    }
    await push(feed(['A'], t2, 'Retry?')).expect(200);
  });
});

describe('machine chat acknowledgements (MC-017)', () => {
  const expectNoDeliverySideEffects = async () => {
    expect(captures).toHaveLength(0);
    expect(await count(mcAnswerAttempts)).toBe(0);
  };

  it('requires GrokBot’s token with the write scope', async () => {
    await request(app).post('/api/missioncontrol/questions/answered').send({ question_id: 'some-id' }).expect(401);
    await request(app).post('/api/missioncontrol/questions/answered').set('Authorization', 'Bearer wrong').send({ question_id: 'some-id' }).expect(401);
    await bot('post', '/questions/answered', readToken).send({ question_id: 'some-id' }).expect(403);
    await ben.post('/api/missioncontrol/questions/answered').send({ question_id: 'some-id' }).expect(403);
    await expectNoDeliverySideEffects();
  });

  it('rejects malformed, ambiguous, empty, oversized, and unknown-field bodies', async () => {
    for (const body of [
      {}, { question_id: 'one', question_ids: ['two'] },
      { question_id: '' }, { question_id: ' '.repeat(3) },
      { question_id: 'x'.repeat(301) }, { question_id: 17 },
      { question_ids: [] }, { question_ids: [''] },
      { question_ids: ['  '] }, { question_ids: ['x'.repeat(301)] },
      { question_ids: Array(201).fill('id') }, { question_ids: ['id'], extra: true },
    ]) {
      expect((await markAnswered(body).expect(400)).body).toEqual({ error: 'Provide either question_id or a question_ids array containing 1 to 200 non-empty ids' });
    }
    await expectNoDeliverySideEffects();
  });

  it('marks one known question in answered and immediately hides it from the user list', async () => {
    await push();
    expect((await markAnswered({ question_id: 'acme-audio-install-date' }).expect(200)).body).toEqual({
      ok: true, results: [{ question_id: 'acme-audio-install-date', status: 'marked' }], marked: 1, already_answered: 0, not_found: 0,
    });
    expect(await db.select({ question_id: mcAnswered.questionId, answer: mcAnswered.answer }).from(mcAnswered)).toEqual([{ question_id: 'acme-audio-install-date', answer: 'Answered in Grok chat' }]);
    expect((await questions().expect(200)).body.open).toEqual([]);
    await expectNoDeliverySideEffects();
  });

  it('returns per-ID batch outcomes for marked, already answered, unknown and repeated questions', async () => {
    await push();
    await db.insert(mcAnswered).values({ questionId: 'older-1', answer: 'Already answered before chat sync' });
    expect((await markAnswered({ question_ids: ['acme-audio-install-date', 'older-1', 'unknown-id', 'acme-audio-install-date'] }).expect(200)).body).toEqual({
      ok: true,
      results: [
        { question_id: 'acme-audio-install-date', status: 'marked' },
        { question_id: 'older-1', status: 'already_answered' },
        { question_id: 'unknown-id', status: 'not_found' },
        { question_id: 'acme-audio-install-date', status: 'already_answered' },
      ],
      marked: 1, already_answered: 2, not_found: 1,
    });
    expect((await questions().expect(200)).body).toMatchObject({ open: [], older: [], last_push_at: expect.any(String) });
    await expectNoDeliverySideEffects();
  });

  it('returns a 404 response shape when no IDs are found', async () => {
    expect((await markAnswered({ question_ids: ['unknown-a', 'unknown-b'] }).expect(404)).body).toEqual({
      ok: false,
      results: [{ question_id: 'unknown-a', status: 'not_found' }, { question_id: 'unknown-b', status: 'not_found' }],
      marked: 0, already_answered: 0, not_found: 2,
    });
    await expectNoDeliverySideEffects();
  });

  it('is idempotent, stays hidden after full-list re-push, and never delivers an answer (MC-016)', async () => {
    await push();
    await markAnswered({ question_id: 'acme-audio-install-date' }).expect(200);
    expect((await markAnswered({ question_id: 'acme-audio-install-date' }).expect(200)).body).toEqual({
      ok: true, results: [{ question_id: 'acme-audio-install-date', status: 'already_answered' }], marked: 0, already_answered: 1, not_found: 0,
    });
    expect((await push()).body).toEqual({ ok: true, open: 0, older: 1, hidden_answered: 1 });
    expect((await questions().expect(200)).body.open).toEqual([]);
    await expectNoDeliverySideEffects();
  });
});

describe('Grok sync requests (MC-031, MC-032)', () => {
  it('requires Mission Control edit and rejects cross-origin or non-JSON requests', async () => {
    await request(app).post('/api/missioncontrol/sync-request').set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1').send({}).expect(401);
    await createUser({ email: 'tech@protech.test', role: 'technician' });
    await sync(await loggedIn('tech@protech.test')).expect(403);
    await bot('post', '/sync-request').send({}).expect(403);
    await ben.raw.post('/api/missioncontrol/sync-request').set('Host', '127.0.0.1').set('Origin', 'http://evil.test').send({}).expect(403);
    expect((await ben.post('/api/missioncontrol/sync-request').type('text').send('{}').expect(403)).body).toEqual({ error: 'Request must use same-origin JSON' });
    await ben.post('/api/missioncontrol/sync-request').set('Sec-Fetch-Site', 'cross-site').send({}).expect(403);
    expect(captures).toHaveLength(0);
  });

  it('fails safe for missing or invalid webhook configuration without consuming the rate limit (MC-011)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const variable of ['GROK_WEBHOOK_URL', 'GROK_WEBHOOK_KEY']) {
      setEnv({ [variable]: '' });
      expect((await sync().expect(503)).body).toEqual({ error: 'not configured' });
      setEnv({ [variable]: variable === 'GROK_WEBHOOK_URL' ? webhookUrl : 'test-webhook-only' });
    }
    for (const url of ['not a url', 'http://external.test/capture', 'https://example.test/path?credential=no', 'https://user:pw@example.test/x']) {
      setEnv({ GROK_WEBHOOK_URL: url });
      await sync().expect(503);
    }
    expect(log.mock.calls.flat().join(' ')).not.toContain('test-webhook-only');
    log.mockRestore();
    expect(captures).toHaveLength(0);
    setEnv({ GROK_WEBHOOK_URL: webhookUrl });
    await sync().expect(200);
  });

  it('sends exactly the sync payload and authorization without writing answer attempts', async () => {
    const response = await sync().expect(200);
    expect(response.body).toEqual({ ok: true, requested_at: expect.any(String) });
    expect(new Date(response.body.requested_at).toISOString()).toBe(response.body.requested_at);
    expect(captures).toEqual([{
      authorization: 'Bearer test-webhook-only',
      body: {
        type: 'sync_request', requested_at: response.body.requested_at, source: 'mission-control',
        text: 'Sync request from the Mission Control app: please rebuild the question list and push it',
      },
    }]);
    expect(await count(mcAnswerAttempts)).toBe(0);
  });

  it('rate limits a second request app-wide (shared through the database) and accepts again after 60 seconds', async () => {
    const first = await sync().expect(200);
    const second = await sync().expect(429);
    expect(second.body).toEqual({ ok: false, error: 'Sync already requested', requested_at: first.body.requested_at, retry_after_seconds: expect.any(Number) });
    expect(second.body.retry_after_seconds).toBeGreaterThan(0);
    expect(second.body.retry_after_seconds).toBeLessThanOrEqual(60);
    // A-MC-01: the limit is in the database, so another person (another server instance) sees it too.
    await createUser({ email: 'second@protech.test', role: 'admin' });
    await sync(await loggedIn('second@protech.test')).expect(429);
    expect(captures).toHaveLength(1);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60_001);
    try {
      await sync().expect(200);
    } finally {
      clock.mockRestore();
    }
    expect(captures).toHaveLength(2);
  });

  it('blocks concurrent requests while the first sync is sending', async () => {
    holdMs = 100;
    const sending = sync().then((res) => res);
    while (captures.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    await sync().expect(429);
    expect((await sending).status).toBe(200);
    expect(captures).toHaveLength(1);
  });

  it('returns 502 after three HTTP 500 attempts and rate limits even a failed send', async () => {
    replyStatus = 500;
    expect((await sync().expect(502)).body).toEqual({ ok: false });
    expect(captures).toHaveLength(3);
    expect(captures[1]!.body).toEqual(captures[0]!.body);
    await sync().expect(429);
    expect(await count(mcAnswerAttempts)).toBe(0);
  });

  it('reports last_push_at after pushes, including empty and all-answered pushes (MC-018, kept in the database)', async () => {
    await push();
    const first = (await questions().expect(200)).body.last_push_at;
    expect(new Date(first).toISOString()).toBe(first);
    await markAnswered({ question_ids: ['acme-audio-install-date', 'older-1'] }).expect(200);
    await push();
    const allAnswered = (await questions()).body;
    expect(allAnswered.open).toEqual([]);
    expect(allAnswered.older).toEqual([]);
    expect(Date.parse(allAnswered.last_push_at)).toBeGreaterThanOrEqual(Date.parse(first));
    await push({ open: [], older: [] });
    const empty = (await questions()).body.last_push_at;
    expect(Date.parse(empty)).toBeGreaterThanOrEqual(Date.parse(allAnswered.last_push_at));
    const [state] = await db.select().from(mcState).where(eq(mcState.key, 'last_push_at'));
    expect(state!.at.toISOString()).toBe(empty);
  });

  it('uses the database maximum creation time when it is later than the recorded push time', async () => {
    await push();
    const later = new Date(Date.now() + 120_000);
    await db.update(mcQuestions).set({ createdAt: later }).where(eq(mcQuestions.questionId, 'older-1'));
    expect((await questions().expect(200)).body.last_push_at).toBe(later.toISOString());
  });
});

describe('answer delivery (MC-022 – MC-030)', () => {
  it('sends the exact server-built payload and authorization, logs it, and hides answered ids after repush', async () => {
    await push();
    expect((await answer().expect(200)).body).toEqual({ ok: true, delivery: 'acknowledged' });
    expect(captures).toHaveLength(1);
    expect(captures[0]!.authorization).toBe('Bearer test-webhook-only');
    expect(captures[0]!.body).toEqual({
      client: 'Acme Audio', question: 'Can we install on Friday?', answer: 'Yes',
      question_id: 'acme-audio-install-date', answered_at: expect.any(String),
      text: 'Mission Control: Acme Audio: Install date — Yes',
    });
    expect(captures[0]!.body.text).toContain(' — ');
    expect(new Date(captures[0]!.body.answered_at as string).toISOString()).toBe(captures[0]!.body.answered_at);
    expect(await db.select({ status: mcAnswerAttempts.status, http_status: mcAnswerAttempts.httpStatus, attempt_no: mcAnswerAttempts.attemptNo }).from(mcAnswerAttempts))
      .toEqual([{ status: 'sent', http_status: 200, attempt_no: 1 }]);
    expect((await questions()).body.open).toEqual([]);
    expect((await push()).body).toEqual({ ok: true, open: 0, older: 1, hidden_answered: 1 });
    expect((await questions()).body.open).toEqual([]);
  });

  it('A-MC-05: an answer to an already-answered question says so and sends nothing', async () => {
    await push();
    await answer().expect(200);
    expect((await answer().expect(200)).body).toEqual({ ok: true, already_answered: true });
    await markAnswered({ question_id: 'older-1' }).expect(200);
    expect((await answer('older-1', 'Send it').expect(200)).body).toEqual({ ok: true, already_answered: true });
    expect(captures).toHaveLength(1);
  });

  it('sends arbitrary answers and clarification text unchanged (MC-023, MC-030)', async () => {
    await push();
    await answer('older-1', ASK_MORE).expect(200);
    expect(captures[0]!.body.text).toBe('Mission Control: Old client: Invoice — I have a question, explain more');
    await push({ open: [{ client: 'P-12 Smith', qs: [{ question_id: 'raw', name: 'Approve (Q-211)', q: 'Q', opts: ['Approve (P-12)'] }] }], older: [] });
    await answer('raw', 'Approve (P-12)').expect(200);
    expect(captures[1]!.body).toMatchObject({ answer: 'Approve (P-12)', client: 'P-12 Smith', text: 'Mission Control: P-12 Smith: Approve (Q-211) — Approve (P-12)' });
  });

  it.each([[500, 'uncertain'], [408, 'uncertain'], [429, 'not_sent'], [400, 'not_sent']] as const)(
    'persists locally before HTTP %s and never automatically resends', async (status, delivery) => {
      await push();
      replyStatus = status;
      expect((await answer().expect(200)).body).toEqual({ ok: true, delivery });
      expect((await questions()).body.open).toEqual([]);
      expect(await count(mcAnswered)).toBe(1);
      expect((await db.select().from(mcAnswerAttempts))[0]).toMatchObject({ status: 'failed', httpStatus: status, attemptNo: 1 });
      const item = (await ben.get('/api/inbox?status=settled')).body.items[0];
      expect(item).toMatchObject({ answer: 'Yes', delivery, status: 'answered' });
      expect(item).not.toHaveProperty('error');
      expect(item).not.toHaveProperty('httpStatus');
      replyStatus = 204;
      await runJob(db, 'missioncontrol-outbox');
      await answer().expect(200);
      expect(captures).toHaveLength(1);
      expect(await count(mcAnswerAttempts)).toBe(1);
    },
  );

  it('records network uncertainty in the Inbox without retaining exception details or replaying', async () => {
    await push();
    const id = (await ben.get('/api/inbox')).body.items[0].id;
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('do not retain this'));
    try {
      const result = await ben.post(`/api/inbox/${id}/answer`).send({ answer: 'Yes' }).expect(200);
      expect(result.body).toMatchObject({ already: false, item: { answer: 'Yes', delivery: 'uncertain', status: 'answered' } });
      expect((await ben.get(`/api/inbox/${id}`).expect(200)).body.delivery).toBe('uncertain');
      const retry = await ben.post(`/api/inbox/${id}/answer`).send({ answer: 'Changed' }).expect(200);
      expect(retry.body).toMatchObject({ already: true, item: { answer: 'Yes', delivery: 'uncertain' } });
      expect(spy).toHaveBeenCalledTimes(1);
      expect((await db.select().from(mcAnswerAttempts))[0]!.error).toBe('Webhook network error or timeout');
      expect(spy.mock.calls[0]![1]!.redirect).toBe('error');
      expect(spy.mock.calls[0]![1]!.signal).toBeInstanceOf(AbortSignal);
    } finally {
      spy.mockRestore();
    }
  });

  it('respects the environment delivery gate even when global outbound is enabled', async () => {
    await push();
    setEnv({ VERCEL_ENV: 'preview', DELIVERY_BOT_PILOT: '' });
    const result = await answer().expect(200);
    expect(result.body).toEqual({ ok: true, held: true, delivery: 'held' });
    expect(captures).toHaveLength(0);
    expect((await db.select().from(mcAnswerAttempts))[0]).toMatchObject({ status: 'held', payload: { answer: 'Yes' } });
    expect((await ben.get('/api/inbox?status=settled')).body.items[0].delivery).toBe('held');
  });

  it.each(['GROK_WEBHOOK_URL', 'GROK_WEBHOOK_KEY'])('saves locally when %s is unset and never attempts a send', async (name) => {
    await push();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setEnv({ [name]: '' });
    try {
      expect((await answer().expect(200)).body).toEqual({ ok: true, delivery: 'not_sent' });
      expect(log.mock.calls.flat().join(' ')).toContain(name);
    } finally {
      log.mockRestore();
    }
    expect(captures).toHaveLength(0);
    expect(await count(mcAnswered)).toBe(1);
    expect((await ben.get('/api/inbox?status=settled')).body.items[0].delivery).toBe('not_sent');
  });

  it('rejects extra payload fields, unknown ids, and cross-origin or non-JSON requests (MC-009, A-MC-04)', async () => {
    await push();
    expect((await answer('does-not-exist').expect(404)).body).toMatchObject({ error: 'Question not found' });
    await ben.raw.post('/api/missioncontrol/answer').set('Host', '127.0.0.1').set('Origin', 'http://evil.test').send({ question_id: 'older-1', answer: 'Yes' }).expect(403);
    await ben.raw.post('/api/missioncontrol/answer').set('Host', '127.0.0.1').send({ question_id: 'older-1', answer: 'Yes' }).expect(403);
    await ben.post('/api/missioncontrol/answer').type('form').send({ question_id: 'older-1', answer: 'Yes' }).expect(403);
    await ben.post('/api/missioncontrol/answer').send({ question_id: 'older-1', answer: 'Yes', client: 'Spoofed' }).expect(400);
    await ben.post('/api/missioncontrol/answer').send({ question_id: 'older-1', answer: '   ' }).expect(400);
    await bot('post', '/answer').send({ question_id: 'older-1', answer: 'Yes' }).expect(403);
    expect(captures).toHaveLength(0);
  });

  it('A-MC-04: an unknown question gives 404 and an omitted question can still be answered', async () => {
    await push();
    await push({ open: [], older: [] });
    expect((await answer('unknown').expect(404)).body.error).toBe('Question not found');
    await answer().expect(200);
    expect(captures).toHaveLength(1);
  });

  it('never delivers when a previously mirrored question is settled independently', async () => {
    await push();
    await db.update(inboxItems).set({ status: 'expired' }).where(eq(inboxItems.dedupeKey, 'missioncontrol:acme-audio-install-date'));
    expect((await push()).body.hidden_answered).toBe(1);
    expect((await questions()).body.open).toEqual([]);
    expect((await answer().expect(200)).body.already_answered).toBe(true);
    expect(captures).toHaveLength(0);
  });

  it('commits before webhook receipt and blocks concurrent duplicate delivery (MC-028)', async () => {
    await push();
    holdMs = 600;
    const sending = answer().then((r) => r);
    for (let i = 0; i < 60 && captures.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect((await questions()).body.open).toEqual([]);
    expect((await ben.get('/api/inbox?status=settled')).body.items[0]).toMatchObject({ delivery: 'uncertain', answer: 'Yes' });
    expect((await answer().expect(409)).body).toEqual({ error: 'Answer is already sending' });
    expect((await sending).status).toBe(200);
    expect((await ben.get('/api/inbox?status=settled')).body.items[0].delivery).toBe('acknowledged');
    expect(captures).toHaveLength(1);
  });

  it('MC-029 / A-MC-07: legacy attempt history survives a separate explicit answer', async () => {
    await push();
    const old = new Date(Date.now() - 3 * 60_000);
    await db.insert(mcAnswerAttempts).values({ questionId: 'older-1', client: 'Old client', name: 'Invoice', answer: 'Send it', text: 't', attemptNo: 1, status: 'pending', createdAt: old });
    await db.insert(mcAnswerAttempts).values({ questionId: 'acme-audio-install-date', client: 'Acme Audio', name: 'Install date', answer: 'Yes', text: 't', attemptNo: 1, status: 'pending' });
    const list = (await questions()).body;
    expect(list.older[0].last_attempt).toEqual({ status: 'failed', answer: 'Send it' });
    expect(list.open[0].qs[0].last_attempt).toEqual({ status: 'pending', answer: 'Yes' });
    const { screen } = await makeDevice();
    const viewer = await createUser({ email: 'observer@protech.test', role: 'technician' });
    await db.insert(userPermissionOverrides).values({ userId: viewer.id, module: 'missioncontrol', level: 'view' });
    for (const who of [screen, await loggedIn('observer@protech.test')]) {
      const redacted = (await questions(who).expect(200)).body;
      expect(redacted.older[0].last_attempt).toEqual({ status: 'failed' });
      expect(redacted.open[0].qs[0].last_attempt).toEqual({ status: 'pending' });
    }
    // The poll itself writes nothing (A-MC-07).
    expect((await db.select().from(mcAnswerAttempts).where(eq(mcAnswerAttempts.questionId, 'older-1')))[0]!.status).toBe('pending');
    // A stale "sending" claim from a stopped process does not block a new answer.
    await db.execute(sql`insert into missioncontrol.sending (question_id, claimed_at) values ('older-1', now() - interval '3 minutes')`);
    await answer('older-1', 'Send it').expect(200);
    const rows = await db.select({ status: mcAnswerAttempts.status, error: mcAnswerAttempts.error, n: mcAnswerAttempts.attemptNo }).from(mcAnswerAttempts).where(eq(mcAnswerAttempts.questionId, 'older-1')).orderBy(mcAnswerAttempts.id);
    expect(rows).toEqual([{ status: 'pending', error: null, n: 1 }, { status: 'sent', error: null, n: 2 }]);
  });

  it('never contacts Grok when the local save fails', async () => {
    await push();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const first = (await failInsertsInto('answered', () => answer())) as request.Response;
      expect(first.status).toBe(500);
      expect(captures).toHaveLength(0);
      expect(await count(mcAnswerAttempts)).toBe(0);
      expect((await questions()).body.open).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
    await answer().expect(200);
    expect(captures).toHaveLength(1);
  });

  it('never replays after a receiver accepts but receipt persistence fails', async () => {
    await push();
    await db.execute(sql`create function missioncontrol.fail_receipt() returns trigger language plpgsql as $$
      begin raise exception 'receipt failure'; end $$`);
    await db.execute(sql`create trigger fail_receipt before update on missioncontrol.answer_attempts for each row execute function missioncontrol.fail_receipt()`);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect((await answer().expect(200)).body).toMatchObject({ ok: true, delivery: 'uncertain' });
    } finally {
      log.mockRestore();
      await db.execute(sql`drop trigger fail_receipt on missioncontrol.answer_attempts`);
      await db.execute(sql`drop function missioncontrol.fail_receipt()`);
    }
    expect((await ben.get('/api/inbox?status=settled')).body.items[0]).toMatchObject({ delivery: 'uncertain', answer: 'Yes' });
    await answer().expect(200);
    await runJob(db, 'missioncontrol-outbox');
    expect(captures).toHaveLength(1);
    expect(await count(mcAnswered)).toBe(1);
  });
});

describe('sending switched off in ProTech OS (OUTBOUND_ENABLED, plan §1)', () => {
  beforeEach(() => setEnv({ OUTBOUND_ENABLED: 'false' }));

  it('holds an answer: saved with its exact webhook body, the question is answered, nothing is sent', async () => {
    await push();
    expect((await questions()).body.delivery).toEqual({ outbound: false, held: 0 });
    expect((await answer().expect(200)).body).toEqual({ ok: true, held: true, delivery: 'held' });
    expect(captures).toHaveLength(0);
    const [row] = await db.select().from(mcAnswerAttempts);
    expect(row).toMatchObject({ status: 'held', attemptNo: 1, answer: 'Yes', text: 'Mission Control: Acme Audio: Install date — Yes' });
    expect(row!.payload).toEqual({
      client: 'Acme Audio', question: 'Can we install on Friday?', answer: 'Yes', question_id: 'acme-audio-install-date',
      answered_at: expect.any(String), text: 'Mission Control: Acme Audio: Install date — Yes',
    });
    const list = (await questions()).body;
    expect(list.open).toEqual([]);
    expect(list.delivery).toEqual({ outbound: false, held: 1 });
    // Grok re-pushing the same question does not bring it back.
    expect((await push()).body.hidden_answered).toBe(1);
  });

  it('retains held answers without replay while the separate sync request still works', async () => {
    await push();
    await answer().expect(200);
    const held = await sync().expect(200);
    expect(held.body).toEqual({ ok: true, held: true, requested_at: expect.any(String) });
    await sync().expect(429);
    expect(captures).toHaveLength(0);

    expect(await runJob(db, 'missioncontrol-outbox')).toMatchObject({ status: 'ok' });
    expect(captures).toHaveLength(0);

    setEnv({ OUTBOUND_ENABLED: 'true' });
    replyStatus = 500;
    await runJob(db, 'missioncontrol-outbox');
    expect(captures.map(c => c.body.type)).toEqual(['sync_request', 'sync_request', 'sync_request']);
    expect((await db.select().from(mcAnswerAttempts))[0]).toMatchObject({ status: 'held', httpStatus: null, error: null });

    replyStatus = 200;
    captures = [];
    await db.execute(sql`update core.jobs set locked_until = null`);
    await runJob(db, 'missioncontrol-outbox');
    expect(captures.map(c => c.body.type)).toEqual(['sync_request']);
    expect(captures[0]!.body).toMatchObject({ requested_at: held.body.requested_at, source: 'mission-control' });
    expect((await db.select().from(mcAnswerAttempts))[0]).toMatchObject({ status: 'held', httpStatus: null, error: null });
    expect((await questions()).body.delivery).toEqual({ outbound: true, held: 1 });

    captures = [];
    await db.execute(sql`update core.jobs set locked_until = null`);
    await runJob(db, 'missioncontrol-outbox');
    expect(captures).toHaveLength(0);
  });
});

describe('ProTech OS access (MC-001 – MC-006, MC-008, MC-010, D-30a)', () => {
  it('only Admin has Mission Control by default; everyone else gets 403, signed out gets 401', async () => {
    for (const path of ['/api/missioncontrol/questions', '/api/missioncontrol/tasks']) await request(app).get(path).expect(401);
    for (const role of ['project_manager', 'technician', 'virtual_assistant']) {
      await createUser({ email: `${role}@protech.test`, role });
      const a = await loggedIn(`${role}@protech.test`);
      await a.get('/api/missioncontrol/questions').expect(403);
      await a.post('/api/missioncontrol/answer').send({ question_id: 'x', answer: 'y' }).expect(403);
      await a.get('/api/missioncontrol/devices').expect(403);
    }
    await questions().expect(200);
  });

  it('a deactivated person loses access at once (MC-003)', async () => {
    await createUser({ email: 'second@protech.test', role: 'admin' });
    const a = await loggedIn('second@protech.test');
    await questions(a).expect(200);
    await db.execute(sql`update core.users set is_active = false where email = 'second@protech.test'`);
    await questions(a).expect(401);
  });

  it('the header shows Ben’s ProTech OS name (MC-006)', async () => {
    expect((await ben.get('/api/auth/me').expect(200)).body).toMatchObject({ name: 'Ben Owner', kind: 'user' });
  });

  it('answers are private: no-store, no-referrer, same-origin framing (MC-010)', async () => {
    const res = await questions().expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('a bot token cannot read the inbox or answer (it is Ben’s)', async () => {
    await bot('get', '/questions', readToken).expect(403);
  });
});

describe('device links for a TV or wall screen (D-30b)', () => {
  it('an admin creates a link; only its hash is stored; it opens once and gives a 400-day rolling cookie', async () => {
    const created = await ben.post('/api/missioncontrol/devices').send({ name: 'Office TV' }).expect(201);
    expect(created.body.url).toMatch(/^http:\/\/127\.0\.0\.1\/mission-control\/device#[A-Za-z0-9_-]{43}$/);
    const token = created.body.url.split('#')[1];
    const [row] = await db.select().from(mcDeviceLinks);
    expect(row!.linkHash).toBe(sha256(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect((await ben.get('/api/missioncontrol/devices').expect(200)).body.devices).toEqual([
      expect.objectContaining({ name: 'Office TV', status: 'waiting', createdBy: 'Ben Owner', lastUsedAt: null }),
    ]);

    const screen = agent();
    expect((await screen.post('/api/public/missioncontrol/device-link/check').send({ token }).expect(200)).body).toEqual({ name: 'Office TV' });
    await screen.post('/api/public/missioncontrol/device-link/check').send({ token: 'x'.repeat(43) }).expect(404);
    const redeemed = await screen.post('/api/public/missioncontrol/device-link/redeem').send({ token }).expect(200);
    const cookie = (redeemed.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('pt_device='))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const expires = Date.parse(/Expires=([^;]+)/.exec(cookie)![1]!);
    expect(expires - Date.now()).toBeGreaterThan(399 * 864e5);
    const sessionToken = cookie.split(';')[0]!.split('=')[1]!;
    const [after] = await db.select().from(mcDeviceLinks);
    expect(after!.sessionHash).toBe(sha256(sessionToken));
    expect(JSON.stringify(after)).not.toContain(sessionToken);

    // Single use: a second screen cannot open the same link.
    expect((await agent().post('/api/public/missioncontrol/device-link/redeem').send({ token }).expect(404)).body.error).toMatch(/already used/);

    expect((await screen.get('/api/auth/me').expect(200)).body).toMatchObject({ name: 'Office TV', kind: 'device', isAdmin: false, access: expect.objectContaining({ missioncontrol: 'edit', crm: 'none' }) });
    const list = (await ben.get('/api/missioncontrol/devices')).body.devices;
    expect(list[0]).toMatchObject({ status: 'active', lastUsedAt: expect.any(String), redeemedAt: expect.any(String) });
    expect(await db.select({ action: auditLog.action }).from(auditLog).where(sql`${auditLog.module} = 'missioncontrol'`).orderBy(auditLog.at))
      .toEqual([{ action: 'device_link.created' }, { action: 'device_link.opened' }]);
  });

  it('the screen sees and answers Mission Control like Ben does', async () => {
    await push();
    await taskPush({ tasks: [{ id: 't', title: 'Task', priority: 1 }] }).expect(200);
    const { screen } = await makeDevice();
    expect((await questions(screen).expect(200)).body.open[0].qs).toHaveLength(1);
    expect((await answer('acme-audio-install-date', 'Monday instead', screen).expect(200)).body).toEqual({ ok: true, delivery: 'acknowledged' });
    expect(captures[0]!.body.answer).toBe('Monday instead');
    await sync(screen).expect(200);
  });

  it('cannot reach any other module, admin route, the module list, files, notifications, the agent API or MCP', async () => {
    const { screen } = await makeDevice();
    const blocked = [
      ['get', '/api/modules'], ['get', '/api/search?q=sm'], ['get', '/api/crm/customers'], ['get', '/api/admin/users'],
      ['get', '/api/admin/tokens'], ['post', '/api/admin/tokens'], ['get', '/api/notifications'], ['get', '/api/files/x'],
      ['get', '/api/agent/tools'], ['get', '/api/sign/documents'], ['get', '/api/autosms/settings'], ['get', '/api/timeclock/api/me'],
      ['get', '/api/proposals/api/proposals'], ['get', '/api/inventory/api/items'], ['get', '/api/kgear/projects'],
      ['post', '/api/auth/password'], ['get', '/api/CRM/customers'], ['get', '/api/MissionControl/devices'],
      ['get', '/api/missioncontrol/devices'], ['post', '/api/missioncontrol/devices'], ['get', '/api/missioncontrol/Devices'],
      ['get', '/api/missioncontrol//devices'], ['post', '/api/public/intake/x'],
    ] as const;
    for (const [method, path] of blocked) {
      const res = await screen[method](path).send(method === 'post' ? {} : undefined);
      expect([path, res.status]).toEqual([path, 403]);
    }
    // MCP: refused before any tool runs.
    const mcp = await screen.raw.post('/mcp').set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(mcp.status).toBe(403);
    // Bot pushes need a token; a screen cannot push.
    await screen.post('/api/missioncontrol/questions').send(pushBody).expect(403);
  });

  it('revoking ends the screen’s login on its next request, and it is listed as revoked', async () => {
    const { screen, id } = await makeDevice();
    await questions(screen).expect(200);
    await ben.post(`/api/missioncontrol/devices/${id}/revoke`).send({}).expect(200);
    const res = await questions(screen).expect(401);
    expect((res.headers['set-cookie'] as unknown as string[]).some((c) => c.startsWith('pt_device=;'))).toBe(true);
    expect((await ben.get('/api/missioncontrol/devices')).body.devices[0]).toMatchObject({ status: 'revoked', revokedAt: expect.any(String) });
    await ben.post(`/api/missioncontrol/devices/${crypto.randomUUID()}/revoke`).send({}).expect(404);
  });

  it('rolls the 400-day expiry forward at most once an hour, and refuses an expired screen', async () => {
    const { screen, id } = await makeDevice();
    const [before] = await db.select().from(mcDeviceLinks);
    await questions(screen).expect(200);
    const [same] = await db.select().from(mcDeviceLinks);
    expect(same!.sessionExpiresAt).toEqual(before!.sessionExpiresAt);
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000);
    await db.update(mcDeviceLinks).set({ sessionRenewedAt: twoHoursAgo, sessionExpiresAt: new Date(Date.now() + 100 * 864e5) }).where(eq(mcDeviceLinks.id, id));
    const renewed = await questions(screen).expect(200);
    expect((renewed.headers['set-cookie'] as unknown as string[]).some((c) => c.startsWith('pt_device='))).toBe(true);
    const [rolled] = await db.select().from(mcDeviceLinks);
    expect(rolled!.sessionExpiresAt!.getTime() - Date.now()).toBeGreaterThan(399 * 864e5);
    await db.update(mcDeviceLinks).set({ sessionExpiresAt: new Date(Date.now() - 1000) }).where(eq(mcDeviceLinks.id, id));
    await questions(screen).expect(401);
    expect((await ben.get('/api/missioncontrol/devices')).body.devices[0].status).toBe('expired');
  });

  it('an unopened link stops working after 7 days or when revoked', async () => {
    const created = await ben.post('/api/missioncontrol/devices').send({ name: 'Kitchen' }).expect(201);
    const token = created.body.url.split('#')[1];
    await db.update(mcDeviceLinks).set({ linkExpiresAt: new Date(Date.now() - 1000) });
    await agent().post('/api/public/missioncontrol/device-link/redeem').send({ token }).expect(404);
    expect((await ben.get('/api/missioncontrol/devices')).body.devices[0].status).toBe('expired');
    const second = await ben.post('/api/missioncontrol/devices').send({ name: 'Garage' }).expect(201);
    await ben.post(`/api/missioncontrol/devices/${second.body.id}/revoke`).send({}).expect(200);
    await agent().post('/api/public/missioncontrol/device-link/redeem').send({ token: second.body.url.split('#')[1] }).expect(404);
  });

  it('Log out on the screen ends its login for good (MC-005)', async () => {
    const { screen } = await makeDevice();
    await screen.post('/api/auth/logout').send({}).expect(200);
    await questions(screen).expect(401);
    expect((await ben.get('/api/missioncontrol/devices')).body.devices[0].status).toBe('revoked');
  });

  it('opening a link in a browser where a person is signed in signs that person out', async () => {
    const created = await ben.post('/api/missioncontrol/devices').send({ name: 'Lobby' }).expect(201);
    const a = await loggedIn('ben@protech.test');
    await a.post('/api/public/missioncontrol/device-link/redeem').send({ token: created.body.url.split('#')[1] }).expect(200);
    expect((await a.get('/api/auth/me').expect(200)).body).toMatchObject({ kind: 'device', name: 'Lobby' });
    await questions(ben).expect(200); // Ben's other session is untouched
  });

  it('only Mission Control managers with their own session manage screens; names are required', async () => {
    await ben.post('/api/missioncontrol/devices').send({ name: '  ' }).expect(400);
    await bot('get', '/devices').expect(403);
    const { screen } = await makeDevice();
    await screen.post('/api/missioncontrol/devices').send({ name: 'Sneaky' }).expect(403);
    await request(app).get('/api/missioncontrol/devices').expect(401);
  });

  it('the cleanup job removes never-opened links a month after they expired', async () => {
    await ben.post('/api/missioncontrol/devices').send({ name: 'Old' }).expect(201);
    await makeDevice('Kept');
    await db.update(mcDeviceLinks).set({ linkExpiresAt: new Date(Date.now() - 31 * 864e5) }).where(eq(mcDeviceLinks.name, 'Old'));
    await runJob(db, 'missioncontrol-outbox');
    expect((await db.select({ name: mcDeviceLinks.name }).from(mcDeviceLinks)).map((r) => r.name)).toEqual(['Kept']);
  });
});
