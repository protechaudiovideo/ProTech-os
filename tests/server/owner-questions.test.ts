import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { auditLog, inboxItems, mcAnswerAttempts, notifications } from '@shared/schema';
import { sendInboxReminders } from '../../server/inbox/store';
import { agent, app, createUser, db, loggedIn, resetDb } from './helpers';

const pageId = '01234567-89ab-cdef-8abc-0123456789ab';
const otherId = '01234567-89ab-cdef-8abc-0123456789ac';
const compact = pageId.replaceAll('-', '');
const earlier = '2026-01-03T08:12:00-05:00';
const later = '2026-01-03T08:15:00-05:00';
const fixture = {
  pageId,
  editedAt: earlier,
  group: 'Demo customer',
  title: 'Private fixture',
  body: 'Which reference did you approve?',
  choices: ['Only A', 'Only B'],
  destinations: { project: 'b'.repeat(32), linear: 'OS-51' },
};

beforeEach(resetDb);
afterEach(() => vi.unstubAllEnvs());

async function prepare() {
  const owner = await createUser({ email: 'owner@test.local', role: 'admin' });
  const other = await createUser({ email: 'admin@test.local', role: 'admin' });
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  const ben = await loggedIn(owner.email);
  const separate = await loggedIn(other.email);
  const token = async (userId: string, scope: string) =>
    (
      await ben
        .post('/api/admin/tokens')
        .send({ name: 'Owner fixture', userId, scopes: [scope] })
        .expect(201)
    ).body.token as string;
  const writer = await token(owner.id, 'missioncontrol:write');
  const reader = await token(owner.id, 'missioncontrol:read');
  const wrong = await token(other.id, 'missioncontrol:write');
  const invoke = (name: string, payload: object, t = writer) =>
    request(app)
      .post('/api/agent/tools/inbox_' + name)
      .set('Authorization', 'Bearer ' + t)
      .send(payload);
  const post = (payload: object = fixture) => invoke('owner_question', payload);
  const status = async (page = pageId) =>
    (await invoke('owner_status', { pageId: page }, reader).expect(200)).body.result;
  return { owner, other, ben, separate, writer, reader, wrong, invoke, post, status };
}

it('uses the individual page, retains successive revisions and requires the displayed version in the signed-in owner Inbox', async () => {
  const { ben, invoke, post, status } = await prepare();
  const { itemId, questionVersion } = (await post().expect(200)).body.result;
  expect((await post({ ...fixture, pageId: compact.toUpperCase() }).expect(200)).body.result).toMatchObject({
    itemId,
    change: 'unchanged',
  });
  const another = (await post({ ...fixture, pageId: otherId }).expect(200)).body.result;
  expect(another.itemId).not.toEqual(itemId);
  const body = { ...fixture, editedAt: later, title: 'Revised private wording' };
  const newer = (await post(body).expect(200)).body.result;
  expect(newer.itemId).toBe(itemId);
  expect(newer.questionVersion).not.toEqual(questionVersion);
  await post().expect(409);
  await post({ ...body, title: 'An incompatible edit' }).expect(409);
  expect((await ben.get('/api/inbox/count').expect(200)).body).toEqual({ open: 2 });
  const card = (await ben.get('/api/inbox/' + itemId).expect(200)).body;
  expect(card).toMatchObject({
    title: body.title,
    questionVersion: newer.questionVersion,
    ownerFollowUp: ['register', 'project', 'linear'],
  });
  const answerUrl = '/api/inbox/' + itemId + '/answer';
  await ben.post(answerUrl).send({ answer: 'Changed' }).expect(409);
  await ben.post(answerUrl).send({ answer: 'Changed', questionVersion }).expect(409);
  await invoke('answer', { id: itemId, answer: 'Changed', questionVersion: newer.questionVersion }).expect(404);
  const submit = (answer: string) =>
    ben.post(answerUrl).send({ answer, questionVersion: card.questionVersion }).expect(200);
  const results = await Promise.all([submit('Private answer'), submit('Another answer')]);
  expect(results.map((r) => r.body.already).sort()).toEqual([false, true]);
  const settled = await status();
  expect(settled.revisions.map((r: { title: string }) => r.title)).toEqual([fixture.title, body.title]);
  expect(settled.answer).toMatch(/^(Private|Another) answer$/);
  expect((await status(otherId)).status).toBe('open');
  expect((await post().expect(200)).body.result.change).toBe('settled');
  await post({ ...body, editedAt: '2026-01-04T17:00:00Z', title: 'A different decision' }).expect(409);
  expect((await post({ ...body, editedAt: '2026-01-04T17:00:00Z' }).expect(200)).body.result.change).toBe('settled');
  expect((await status()).decision).toBe(settled.decision);
  expect((await ben.get('/api/inbox').expect(200)).body.items.map((a: { id: string }) => a.id)).toEqual([
    another.itemId,
  ]);
  expect(await db.select().from(mcAnswerAttempts)).toHaveLength(0);
  expect(JSON.stringify(await db.select().from(auditLog))).not.toMatch(
    /Private answer|Another answer|Revised private wording|Which reference/,
  );
});

it('supports a typed decision without inventing a choice or exposing a write-in prompt as an answer', async () => {
  const { post, ben, separate, status } = await prepare();
  const body = 'Which room should the team start in? ' + 'Check the drawing. '.repeat(27) + 'Confirm the date first.';
  const input = { ...fixture, body, choices: [] };
  await post({ ...input, choices: undefined }).expect(400);
  await post({ ...input, choices: [' '] }).expect(400);
  await post({ ...input, choices: Array(9).fill('One') }).expect(400);
  const { itemId, questionVersion } = (await post(input).expect(200)).body.result;
  expect((await post(input).expect(200)).body.result.change).toBe('unchanged');
  const url = '/api/inbox/' + itemId;
  expect((await ben.get(url).expect(200)).body).toMatchObject({ body, options: [], questionVersion });
  await separate.get(url).expect(404);
  const choices = ['Kitchen', 'Typed answer.', '(d) Typed answer', '(5) Typed answer.', 'Ask for a typed answer'];
  const next = (await post({ ...input, editedAt: later, choices }).expect(200)).body.result;
  expect((await ben.get(url).expect(200)).body.options).toEqual(['Kitchen', 'Ask for a typed answer']);
  await ben.post(url + '/answer').send({ questionVersion, answer: 'First floor' }).expect(409);
  for (const answer of ['Typed answer', ' typed  ANSWER. ', '(d) Typed answer', '(5) Typed answer.']) {
    await ben.post(url + '/answer').send({ questionVersion: next.questionVersion, answer }).expect(400);
  }
  expect((await status()).status).toBe('open');
  expect((await status()).revisions[1].choices).toEqual(choices);
  const revised = (await post({ ...input, editedAt: '2026-01-04T18:00:00Z' }).expect(200)).body.result;
  const reply = { questionVersion: revised.questionVersion, answer: 'First floor after the walkthrough.' };
  await ben.post(url + '/answer').send(reply).expect(200);
  expect((await ben.post(url + '/answer').send(reply).expect(200)).body.already).toBe(true);
  expect((await status()).answer).toBe(reply.answer);
  expect(await db.select().from(mcAnswerAttempts)).toHaveLength(0);
});

it('keeps both content and counts away from screens, generic tools, other admins, reminders and expired permissions', async () => {
  const { ben, separate, owner, other, post, invoke, reader, wrong } = await prepare();
  const impersonator = (
    await separate
      .post('/api/admin/tokens')
      .send({
        userId: owner.id,
        name: 'Delegated fixture',
        scopes: ['missioncontrol:write'],
      })
      .expect(201)
  ).body.token;
  const { itemId, questionVersion } = (await post().expect(200)).body.result;
  const created = await ben.post('/api/missioncontrol/devices').send({ name: 'Demo wall' }).expect(201);
  const screen = agent();
  await screen
    .post('/api/public/missioncontrol/device-link/redeem')
    .send({ token: created.body.url.split('#')[1] })
    .expect(200);
  expect((await screen.get('/api/missioncontrol/questions').expect(200)).body).toMatchObject({ open: [], older: [] });
  await screen
    .post('/api/missioncontrol/answer')
    .send({ question_id: 'inbox:' + itemId, answer: 'No', questionVersion })
    .expect(404);
  expect((await separate.get('/api/inbox?includeOwner=true').expect(200)).body).toMatchObject({
    open: 0,
    groups: [],
    items: [],
  });
  expect((await separate.get('/api/inbox/count').expect(200)).body.open).toBe(0);
  expect(JSON.stringify((await separate.get('/api/today').expect(200)).body)).not.toContain(fixture.title);
  await separate.get('/api/inbox/' + itemId).expect(404);
  await separate
    .post('/api/inbox/' + itemId + '/answer')
    .send({ answer: 'No', questionVersion })
    .expect(404);
  await invoke('owner_question', fixture, wrong).expect(403);
  await invoke('owner_question', fixture, impersonator).expect(403);
  await invoke('owner_status', { pageId }, impersonator).expect(403);
  await invoke('owner_status', { pageId }, wrong).expect(403);
  await invoke('owner_question', fixture, reader).expect(403);
  expect((await invoke('list', { status: 'all' }).expect(200)).body.result).toMatchObject({ open: 0, items: [] });
  await invoke('get', { id: itemId }).expect(404);
  await invoke('post', { dedupeKey: 'owner-register:' + compact, title: 'x', type: 'decision' }).expect(403);
  await invoke('post', { source: 'owner-register', dedupeKey: 'something', title: 'x', type: 'decision' }).expect(403);
  await db
    .update(inboxItems)
    .set({ remindAt: new Date(0) })
    .where(eq(inboxItems.id, itemId));
  expect(await sendInboxReminders(db)).toEqual({ due: 0, notified: 0 });
  expect(await db.select().from(notifications)).toHaveLength(0);
  vi.stubEnv('PROTECH_OWNER_USER_ID', '');
  await ben.get('/api/inbox/' + itemId).expect(404);
  await invoke('owner_status', { pageId }).expect(403);
  vi.stubEnv('PROTECH_OWNER_USER_ID', other.id);
  await separate.get('/api/inbox/' + itemId).expect(404);
  expect((await separate.get('/api/inbox/count').expect(200)).body.open).toBe(0);
  await ben.get('/api/inbox/' + itemId).expect(404);
  await invoke('owner_status', { pageId }).expect(403);
});

it('only updates an exact destination after a matching saved decision, with no automatic resend or task completion', async () => {
  const { ben, post, invoke, status, wrong, writer } = await prepare();
  const rpc = async (method: string, params: object) =>
    (
      await request(app)
        .post('/mcp')
        .set('Authorization', 'Bearer ' + writer)
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method, params })
        .expect(200)
    ).body.result;
  const list = await rpc('tools/list', {});
  expect(list.tools.map((t: { name: string }) => t.name)).toEqual(
    expect.arrayContaining(['inbox_owner_question', 'inbox_owner_status', 'inbox_owner_readback']),
  );
  const prepared = await rpc('tools/call', { name: 'inbox_owner_question', arguments: fixture });
  expect(prepared.isError).not.toBe(true);
  const { itemId, questionVersion } = (await post().expect(200)).body.result;
  const observation = {
    pageId,
    decision: '0'.repeat(64),
    target: 'register',
    record: compact,
    reference: 'check-17',
    observedAt: new Date().toISOString(),
    observation: 'matched',
  };
  const readback = (extra: object = {}, t = writer) => invoke('owner_readback', { ...observation, ...extra }, t);
  await readback().expect(409);
  await ben
    .post('/api/inbox/' + itemId + '/answer')
    .send({ questionVersion, answer: 'Only B' })
    .expect(200);
  const saved = await status();
  observation.observedAt = new Date().toISOString();
  await readback().expect(409);
  observation.decision = saved.decision;
  await readback({}, wrong).expect(403);
  await readback({ target: 'board' }).expect(409);
  await readback({ record: otherId.replaceAll('-', '') }).expect(409);
  await readback({ observedAt: earlier }).expect(409);
  const first = await readback().expect(200);
  expect(first.body.result.recorded).toBe(true);
  expect((await readback().expect(200)).body.result.recorded).toBe(false);
  await readback({ observation: 'missing' }).expect(409);
  await readback({ target: 'project', record: 'b'.repeat(32), observation: 'uncertain' }).expect(200);
  const observed = await status();
  expect(observed.followUp.map((s: { result: string }) => s.result)).toEqual(['matched', 'uncertain', 'waiting']);
  expect(observed.history).toHaveLength(2);
  expect(observed.answer).toBe('Only B');
  const activity = (await ben.get('/api/inbox?lane=activity').expect(200)).body.items;
  expect(activity[0]).toMatchObject({ id: itemId, ownerFollowUp: ['project', 'linear'], status: 'answered' });
  expect((await db.execute(sql`select count(*)::int as n from missioncontrol.tasks`)).rows[0]).toEqual({ n: 0 });
});

it('requires distinct Notion pages, canonicalizes only their receipts and keeps opaque IDs exact', async () => {
  const { ben, post, invoke, status, wrong } = await prepare();
  const duplicate = { ...fixture, destinations: { project: compact.toUpperCase() } };
  await invoke('owner_question', duplicate, wrong).expect(403);
  await post(duplicate).expect(400);
  expect(await db.select().from(inboxItems)).toHaveLength(0);
  const board = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const destinations = { project: otherId, linear: 'OS-51', board };
  const { itemId, questionVersion } = (await post({ ...fixture, destinations }).expect(200)).body.result;
  await post({ ...duplicate, editedAt: later, destinations: { project: pageId } }).expect(400);
  await ben
    .post('/api/inbox/' + itemId + '/answer')
    .send({ questionVersion, answer: 'Only B' })
    .expect(200);
  const saved = await status();
  expect(saved.revisions).toHaveLength(1);
  const readback = (target: string, record: string) => invoke('owner_readback', {
    pageId, decision: saved.decision, target, record, observedAt: saved.answeredAt,
    reference: 'checked-' + target, observation: 'matched',
  });
  await readback('project', pageId).expect(409);
  await readback('register', otherId).expect(409);
  await readback('register', pageId.replace('-', '')).expect(409);
  await readback('linear', 'os-51').expect(409);
  await readback('board', board.toLowerCase()).expect(409);
  await readback('board', board.replaceAll('-', '')).expect(409);
  await readback('board', ' ' + board).expect(409);
  for (const [target, id] of Object.entries({ register: pageId, project: otherId })) {
    expect((await readback(target, id.toUpperCase()).expect(200)).body.result.recorded).toBe(true);
    expect((await readback(target, id.replaceAll('-', '')).expect(200)).body.result.recorded).toBe(false);
  }
  await readback('linear', destinations.linear).expect(200);
  await readback('board', board).expect(200);
  const checked = await status();
  expect(checked.history).toMatchObject([
    { target: 'register', record: compact },
    { target: 'project', record: otherId.replaceAll('-', '') },
    { target: 'linear', record: destinations.linear },
    { target: 'board', record: board },
  ]);
  expect(checked.followUp).toMatchObject(Array(4).fill({ result: 'matched' }));
});

it('keeps a legacy self-referencing project open for review without changing the decision or its history', async () => {
  const { ben, owner, post, invoke, status } = await prepare();
  const { itemId, questionVersion } = (await post({ ...fixture, destinations: {} }).expect(200)).body.result;
  await ben
    .post('/api/inbox/' + itemId + '/answer')
    .send({ questionVersion, answer: 'Only A' })
    .expect(200);
  const saved = await status();
  const steps = [{ target: 'register', record: compact }, { target: 'project', record: pageId.toUpperCase() }];
  const observations = steps.map((step) => ({
    ...step, observation: 'matched', observedAt: saved.answeredAt, reference: 'old-check', by: owner.id,
  }));
  const [item] = await db.select().from(inboxItems).where(eq(inboxItems.id, itemId));
  const legacy = { ...item.data, revisions: [{ ...saved.revisions[0], steps }], observations };
  await db.update(inboxItems).set({ data: legacy }).where(eq(inboxItems.id, itemId));
  const receipt = {
    pageId, decision: saved.decision, observedAt: saved.answeredAt, reference: 'old-check', observation: 'matched',
  };
  for (const record of [compact, pageId.toUpperCase()]) {
    await invoke('owner_readback', { ...receipt, target: 'project', record }).expect(409);
  }
  const replay = await invoke('owner_readback', { ...receipt, target: 'register', record: pageId }).expect(200);
  expect(replay.body.result.recorded).toBe(false);
  const checked = await status();
  expect(checked).toMatchObject({ answer: saved.answer, decision: saved.decision, questionVersion, status: 'answered' });
  expect(checked.history).toEqual(observations);
  expect(checked.revisions).toEqual(legacy.revisions);
  expect(checked.followUp).toMatchObject([
    { target: 'register', result: 'matched' },
    { target: 'project', result: 'uncertain', observedAt: null },
  ]);
  expect(replay.body.result.followUp).toEqual(checked.followUp);
  expect((await ben.get('/api/inbox/' + itemId).expect(200)).body.ownerFollowUp).toEqual(['project']);
});

it('rolls back a failed save and suppresses private SQL values in both channels', async () => {
  const { post, ben, status } = await prepare();
  const { itemId, questionVersion } = (await post().expect(200)).body.result;
  await db.execute(
    sql.raw(`create function core.test_private_failure() returns trigger language plpgsql
    as $$ begin raise exception 'private database error'; end $$`),
  );
  try {
    await db.execute(
      sql.raw(
        'create trigger on_private_save before update on core.inbox_items for each row execute function core.test_private_failure()',
      ),
    );
    const revision = await post({ ...fixture, editedAt: later, body: 'Sensitive note' }).expect(503);
    const res = await ben
      .post('/api/inbox/' + itemId + '/answer')
      .send({ questionVersion, answer: 'Sensitive reply' })
      .expect(503);
    for (const r of [revision, res]) {
      expect(r.body.error).toMatch(/Private question unavailable/);
      expect(r.text).not.toMatch(/Sensitive|private database error|INSERT|UPDATE|Demo customer/);
    }
    const stillOpen = await status();
    expect(stillOpen).toMatchObject({ status: 'open', questionVersion, answer: null, decision: null });
  } finally {
    await db.execute(sql.raw('drop trigger if exists on_private_save on core.inbox_items'));
    await db.execute(sql.raw('drop function if exists core.test_private_failure()'));
  }
});
