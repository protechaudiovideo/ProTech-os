import { randomUUID } from 'node:crypto';
import { it, expect, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { quoteLineSchema } from '@shared/proposals/schemas';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { scheduleFromTerms } from '@shared/proposals/pricing-rules';
import { db, resetDb, loggedIn, createUser } from './helpers';
import { setProposalsContext } from '../../server/proposals';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { getTenant } from '../../server/proposals/services/repo';
import { executeMutation } from '../../server/proposals/services/workspace';
import { listPublications, publish, requestManagerReview } from '../../server/proposals/services/publications';
import { answerInboxItem } from '../../server/inbox/store';

const user = { ...systemPrincipal('protech', 'Editor'), userId: 'human' };
async function save(command: Record<string, unknown>, requestId?: string) {
  const { ctx } = await os();
  return (
    await executeMutation(ctx, user, {
      command,
      requestId,
      revision: Number((await getTenant(ctx.db, 'protech')).revision),
    })
  ).selectedId!;
}
beforeEach(async () => {
  await resetDb();
  user.userId = 'human';
  setProposalsContext(undefined);
  await os();
  await db.execute(sql`insert into proposals.clients (id,tenant_id,name,rev,created_at,updated_at)
   values ('c','protech','Test',0,'today','today')`);
  await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
   values('o','protech','c','Test','discovery',0,'today','today')`);
});
const unresolvedTerms = { construction: null, scheduleBps: [5000, 4000, 1000] };
async function draft(incomplete: boolean, commercial?: object, parent?: string) {
  const source = randomUUID(),
    request = randomUUID();
  await db.execute(sql`insert into proposals.estimate_runs(tenant_id,kind,source_id,request_id,status,report)
  values ('protech','native',${source},${request},'completed',${JSON.stringify({ commercial, completeness: { status: incomplete ? 'incomplete' : 'review' } })}::jsonb)`);
  const command = parent ? { type: 'quote.duplicate', quoteId: parent } : { type: 'quote.create', opportunityId: 'o' };
  const id = await save(command, 'cns:' + source + ':' + request + (parent ? ':ver' : ':new'));
  const line = quoteLineSchema.parse({ id: 'line', name: 'Test', sku: 'X', priceCents: 15000, quantity: 2 });
  await save({ type: 'quote.save', quoteId: id, patch: { lines: [line] } });
  return id;
}
it('requests an internal estimate review without ever publishing or accepting the saved design', async () => {
  const quoteId = await draft(true);
  const { ctx } = await os();
  const actor = { ...user, via: 'session' as const };
  const current = () => listPublications(ctx, actor.tenantId, quoteId);
  const initial = await current();
  const input = { quoteId, expectedFingerprint: initial.current!.fingerprint, revision: Number(initial.revision) };
  await expect(requestManagerReview(ctx, { ...actor, via: 'token' }, input)).rejects.toMatchObject({ status: 403 });
  await expect(requestManagerReview(ctx, actor, { ...input, action: 'present' })).rejects.toMatchObject({ status: 422 });
  await expect(requestManagerReview(ctx, actor, { ...input, expectedFingerprint: '0'.repeat(64) }))
    .rejects.toMatchObject({ code: 'revision_conflict' });
  expect((await current()).estimateReview).toBe('required');
  expect(await requestManagerReview(ctx, actor, input)).toEqual({ requested: true });
  expect(await requestManagerReview(ctx, actor, input)).toEqual({ requested: false });
  const items = await db.execute<{ id: string; actor: string }>(
    sql`select id, data->>'requestedBy' actor from core.inbox_items where handler='proposals.estimate-review'`,
  );
  expect(items.rows).toHaveLength(1);
  expect(items.rows[0].actor).toBe(actor.userId);
  expect(await current()).toMatchObject({ quoteStatus: 'open', publications: [], estimateReview: 'pending' });
  const manager = await createUser({ email: 'manager@review.test', role: 'admin' });
  await answerInboxItem(db, items.rows[0].id, { answer: 'Resolved missing network capacity' },
    { id: manager.id, kind: 'person', label: 'Manager' });
  expect(await requestManagerReview(ctx, actor, input)).toEqual({ requested: false });
  expect(await current()).toMatchObject({ quoteStatus: 'open', publications: [], estimateReview: 'reviewed' });
  await save({ type: 'quote.save', quoteId, patch: { title: 'Updated design' } });
  await expect(requestManagerReview(ctx, actor, input)).rejects.toMatchObject({ code: 'revision_conflict' });
});

it('permits previews and private snapshots but requires a manager decision for the exact incomplete revision', async () => {
  const admin = await createUser({ email: 'a@review.test', role: 'admin' });
  user.userId = admin.id;
  const actor = { id: admin.id, kind: 'person' as const, label: 'Manager' };
  const pm = await createUser({ email: 'b@review.test', role: 'project_manager' });
  const id = await draft(true);
  const { ctx } = await os();
  const history = (q = id) => listPublications(ctx, 'protech', q);
  const present = async (q = id, via: 'token' | 'session' = 'session') =>
    publish(
      ctx,
      { ...user, via },
      { quoteId: q, action: 'present', expectedFingerprint: (await history(q)).current!.fingerprint },
    );
  expect((await history()).estimateReview).toBe('required');
  await publish(ctx, user, {
    quoteId: id,
    action: 'capture',
    expectedFingerprint: (await history()).current!.fingerprint,
  });
  await expect(present(id, 'token')).rejects.toMatchObject({ status: 403 });
  await expect(present()).rejects.toMatchObject({ code: 'estimate_review' });
  await expect(present()).rejects.toMatchObject({ code: 'estimate_review' });
  expect((await history()).estimateReview).toBe('pending');
  const { rows } = await db.execute<{ id: string }>(
    sql`select id from core.inbox_items where handler='proposals.estimate-review' and status='open'`,
  );
  expect(rows).toHaveLength(1);
  const item = rows[0]!.id;
  const input = { answer: 'Resolved wiring and panel requirements' };
  await expect(answerInboxItem(db, item, input, { ...actor, id: pm.id })).rejects.toThrow(/manager/);
  await expect(answerInboxItem(db, item, input, { ...actor, kind: 'bot' })).rejects.toThrow(/manager/);
  await expect(answerInboxItem(db, item, input, actor, { viaTool: true })).rejects.toThrow(/manager/);
  await expect(answerInboxItem(db, item, { answer: 'OK' }, actor)).rejects.toThrow(/Resolved/);
  const manager = await loggedIn(admin.email);
  const editor = await loggedIn(pm.email);
  const path = '/api/proposals/proposals?quoteId=' + id;
  const editorView = await editor.get(path).expect(200);
  expect(editorView.body.estimateReview).toBe('pending');
  expect(editorView.body).not.toHaveProperty('reviewInboxItemId');
  expect((await manager.get(path).expect(200)).body.reviewInboxItemId).toEqual(item);
  await manager
    .post('/api/inbox/' + item + '/answer')
    .send(input)
    .expect(200);
  expect((await history()).estimateReview).toBe('reviewed');
  expect((await manager.get(path).expect(200)).body).not.toHaveProperty('reviewInboxItemId');
  const copy = await save({ type: 'quote.duplicate', quoteId: id });
  expect((await history(copy)).estimateReview).toBe('required');
  await present();
  expect((await history()).quoteStatus).toBe('presented');
  await save({ type: 'quote.transition', quoteId: id, to: 'open' });
  expect((await history()).estimateReview).toBe('required');
  await expect(present()).rejects.toMatchObject({ code: 'estimate_review' });
});
it('invalidates stale requests after edits and ignores a clientChoice field injected in the request', async () => {
  const manager = await createUser({ email: 'manager@check.test', role: 'admin' });
  user.userId = manager.id;
  const quoteId = await draft(true);
  const { ctx } = await os();
  const attempt = async () =>
    publish(ctx, user, {
      quoteId,
      action: 'present',
      clientChoice: true,
      expectedFingerprint: (await listPublications(ctx, 'protech', quoteId)).current!.fingerprint,
    });
  await expect(attempt()).rejects.toMatchObject({ code: 'estimate_review' });
  const {
    rows: [item],
  } = await db.execute<{ id: string }>(
    sql`select id from core.inbox_items where status='open' and handler='proposals.estimate-review'`,
  );
  await save({ type: 'quote.save', quoteId, patch: { title: 'Revised system design' } });
  await expect(
    answerInboxItem(
      db,
      item!.id,
      { answer: 'Resolved work included' },
      { id: manager.id, kind: 'person', label: 'Manager' },
    ),
  ).rejects.toThrow(/proposal changed/);
  await expect(attempt()).rejects.toMatchObject({ code: 'estimate_review' });
  expect((await db.execute(sql`select status from core.inbox_items where id=${item!.id}`)).rows[0]).toMatchObject({
    status: 'expired',
  });
});
it('leaves complete and independently reviewed drafts on the normal presentation path', async () => {
  user.userId = (await createUser({ email: 'owner@review.test', role: 'admin' })).id;
  const id = await draft(false);
  const { ctx } = await os();
  const snapshot = await listPublications(ctx, 'protech', id);
  expect(snapshot.estimateReview).toBeNull();
  await expect(
    publish(ctx, user, { quoteId: id, action: 'present', expectedFingerprint: snapshot.current!.fingerprint }),
  ).resolves.toMatchObject({ statusChanged: true });
});

it('keeps engineering maps private, detects stale edits and checks presentation against the latest map', async () => {
  user.userId = (await createUser({ email: 'owner@review.test', role: 'admin' })).id;
  const editor = await loggedIn((await createUser({ email: 'network@review.test', role: 'project_manager' })).email);
  const tech = await loggedIn((await createUser({ email: 'installer@review.test', role: 'technician' })).email);
  const id = await save({ type: 'quote.create', opportunityId: 'o' });
  const lines = ['USW-Pro-24-PoE', 'UVC-G6-Turret-W'].map((sku, i) =>
    quoteLineSchema.parse({ id: 'item' + i, name: sku, sku, priceCents: 10000, quantity: 1 }),
  );
  const patch = () => save({ type: 'quote.save', quoteId: id, patch: { lines } });
  await patch();
  const url = '/api/proposals/os/engineering/network-plan';
  const read = async () => (await editor.get(url).query({ proposalId: id }).expect(200)).body;
  await tech.get(url).query({ proposalId: id }).expect(403);
  const { revision, plan } = await read();
  const body = { proposalId: id, revision, plan };
  await editor
    .post(url)
    .send({ ...body, plan: { nodes: [] } })
    .expect(400);
  plan.nodes[1].port = 7;
  await editor.post(url).send(body).expect(200);
  await editor.post(url).send(body).expect(409);
  expect((await read()).result.links).toContainEqual(expect.objectContaining({ port: 7, id: 'item1.1' }));
  lines[1].quantity = 2;
  await patch();
  const revised = await read();
  expect(revised.stale).toBe(true);
  expect(revised.plan.nodes).toHaveLength(3);
  const { ctx } = await os();
  expect((await listPublications(ctx, 'protech', id)).estimateReview).toBe('required');
  const posted = (
    await editor.post(url).send({ proposalId: id, revision: revised.revision, plan: revised.plan }).expect(200)
  ).body;
  expect(posted.stale).toBe(false);
  const history = await listPublications(ctx, 'protech', id);
  expect(history.estimateReview).toBeNull();
  await publish(ctx, user, { quoteId: id, action: 'present', expectedFingerprint: history.current!.fingerprint });
  expect((await read()).canApply).toBe(false);
  await editor.post(url).send({ proposalId: id, revision: posted.revision, plan: posted.plan }).expect(409);
});

it('requires review if a later edit drops coverage even when the estimate passed', async () => {
  user.userId = (await createUser({ email: 'owner@review.test', role: 'admin' })).id;
  const id = await draft(false);
  const saved = [{ name: 'UniFi G6 Turret', sku: 'UVC-G6-Turret-W', quantity: 3, evidence: 'private speech' }];
  await db.execute(
    sql`update proposals.estimate_runs set report = jsonb_set(report,'{items}',${JSON.stringify(saved)}::jsonb)`,
  );
  const { ctx } = await os();
  const history = () => listPublications(ctx, 'protech', id);
  const patch = (quantity: number) =>
    save({
      type: 'quote.save',
      quoteId: id,
      patch: {
        lines: [
          quoteLineSchema.parse({ id: 'replacement', name: 'IP Camera', quantity, priceCents: 20000 }),
          quoteLineSchema.parse({
            id: 'optional',
            name: 'IP Camera',
            quantity: 1,
            priceCents: 20000,
            optional: true,
            selected: false,
          }),
          quoteLineSchema.parse({ id: 'box', name: 'Camera Junction Box', quantity: 3, priceCents: 2000 }),
        ],
      },
    });
  await patch(2);
  expect((await history()).estimateReview).toBe('required');
  await expect(
    publish(
      ctx,
      { ...user, via: 'session' },
      { quoteId: id, action: 'present', expectedFingerprint: (await history()).current!.fingerprint },
    ),
  ).rejects.toThrow('cameras (3 → 2)');
  const [review] = (
    await db.execute<{ body: string }>(sql`select body from core.inbox_items where handler='proposals.estimate-review'`)
  ).rows;
  expect(review.body).toContain('cameras (3 → 2)');
  expect(review.body).not.toContain('private speech');
  await patch(3);
  expect((await history()).estimateReview).toBeNull();
});

it('holds only explicit unknown construction on the latest native estimate with its generated standard schedule', async () => {
  const { ctx } = await os();
  const history = (id: string) => listPublications(ctx, 'protech', id);
  const uncertain = await draft(false, unresolvedTerms);
  expect(await history(uncertain)).toMatchObject({ estimateReview: 'required', confirmExistingHome: true });
  for (const scheduleBps of [undefined, null, 'unknown', [], [100], ['5000', 4000, 1000]]) {
    const id = await draft(false, { construction: null, scheduleBps });
    expect(await history(id)).toMatchObject({ estimateReview: 'required', confirmExistingHome: true });
  }
  const copy = await save({ type: 'quote.duplicate', quoteId: uncertain });
  expect(await history(copy)).toMatchObject({ estimateReview: 'required', confirmExistingHome: true });
  const corrected = await draft(false, { ...unresolvedTerms, construction: 'existing' }, copy);
  expect((await history(corrected)).estimateReview).toBeNull();
  for (const id of [corrected, await draft(false), await draft(false, { scheduleBps: unresolvedTerms.scheduleBps })]) {
    expect(await history(id)).not.toHaveProperty('confirmExistingHome');
  }
  // Custom terms remain custom even at the same percentages. An older editor
  // might also save a different set of milestones without clearing the key.
  const standard = scheduleFromTerms(DEFAULT_BUSINESS_RULES, 'standard');
  const custom = [{ id: 'end', due: 'Completion', label: 'By agreement', basisPoints: 10_000 }];
  for (const patch of [
    { paymentTermsKey: '', paymentSchedule: standard },
    { paymentTermsKey: 'standard', paymentSchedule: custom },
    { paymentTermsKey: 'wholeHome', paymentSchedule: scheduleFromTerms(DEFAULT_BUSINESS_RULES, 'wholeHome') },
    { paymentTermsKey: 'newConstruction', paymentSchedule: scheduleFromTerms(DEFAULT_BUSINESS_RULES, 'newConstruction') },
  ]) {
    await save({ type: 'quote.save', quoteId: uncertain, patch });
    const result = await history(uncertain);
    expect(result.estimateReview).toBeNull();
    expect(result).not.toHaveProperty('confirmExistingHome');
    expect(result.current?.document.paymentSchedule.map(m => m.basisPoints)).toEqual(patch.paymentSchedule.map(m => m.basisPoints));
  }
});

it('requires the current fingerprint and a specific construction decision in addition to any scope review', async () => {
  const admin = await createUser({ email: 'construction@review.test', role: 'admin' });
  user.userId = admin.id;
  const manager = await loggedIn(admin.email);
  const { ctx } = await os();
  const quoteId = await draft(true, unresolvedTerms);
  const history = () => listPublications(ctx, 'protech', quoteId, false, true);
  async function request() {
    const current = await history();
    const input = { quoteId, expectedFingerprint: current.current!.fingerprint, revision: Number(current.revision) };
    await expect(requestManagerReview(ctx, user, input)).resolves.toEqual({ requested: true });
    return (await history()).reviewInboxItemId!;
  }
  const first = await request();
  const before = await history();
  const resolve = (id: string, answer: string) => manager.post('/api/inbox/' + id + '/answer').send({ answer });
  const check = 'Resolved existing home. Verified wiring and labor allowances.';
  await resolve(first, 'Resolved wiring and labor allowances').expect(400);
  for (const invalid of [
    'Resolved existing home', 'Resolved existing home is wrong', 'Resolved existing home? Check again.',
    'Resolved existing home. ...', 'Resolved existing home. OK',
  ]) await resolve(first, invalid).expect(400);
  const decision = (await manager.get('/api/inbox/' + first).expect(200)).body;
  expect(decision.body).toContain('Network Planner');
  expect(decision.body).toContain('Resolved existing home');
  expect(decision.body).toContain('Payment schedule');
  // Client identity affects the published document without changing the quote revision.
  await db.execute(sql`update proposals.clients set name='Corrected name' where id='c'`);
  expect((await history()).current!.fingerprint).not.toBe(before.current!.fingerprint);
  await resolve(first, check).expect(400);
  const second = await request();
  expect(second).not.toBe(first);
  await resolve(second, check).expect(200);
  expect((await history()).estimateReview).toBe('reviewed');
  expect(await history()).not.toHaveProperty('confirmExistingHome');
  await save({ type: 'quote.save', quoteId, patch: { title: 'Revised design' } });
  expect(await history()).toMatchObject({ estimateReview: 'required', confirmExistingHome: true });
  await save({ type: 'quote.save', quoteId, patch: {
    paymentTermsKey: 'newConstruction', paymentSchedule: scheduleFromTerms(DEFAULT_BUSINESS_RULES, 'newConstruction'),
  } });
  expect((await history()).estimateReview).toBe('required');
  expect(await history()).not.toHaveProperty('confirmExistingHome');
});

it('expires only the superseded construction card on successful presentation, including rollback safety', async () => {
  const owner = await createUser({ email: 'confirmation@review.test', role: 'admin' });
  user.userId = owner.id;
  const manager = await loggedIn(owner.email);
  const { ctx } = await os();
  const first = await draft(false, unresolvedTerms);
  const other = await draft(false, unresolvedTerms);
  const current = (id: string) => listPublications(ctx, 'protech', id, false, true);
  const show = async (quoteId: string, action = 'present') =>
    publish(ctx, user, { quoteId, action, expectedFingerprint: (await current(quoteId)).current!.fingerprint });
  const request = async (id: string) => {
    await expect(show(id)).rejects.toMatchObject({ code: 'estimate_review' });
    return (await current(id)).reviewInboxItemId!;
  };
  const answered = await request(first);
  await manager.post('/api/inbox/' + answered + '/answer').send({ answer: 'Resolved existing home.' }).expect(200);
  await save({ type: 'quote.save', quoteId: first, patch: { title: 'New information' } });
  const changed = await request(first);
  const unrelated = await request(other);
  await save({ type: 'quote.save', quoteId: first, patch: {
    paymentTermsKey: 'newConstruction', paymentSchedule: scheduleFromTerms(DEFAULT_BUSINESS_RULES, 'newConstruction'),
  } });
  const status = async (id: string) => (await manager.get('/api/inbox/' + id).expect(200)).body.status;
  await show(first, 'capture');
  expect(await status(changed)).toBe('open');
  await db.execute(sql`create function test_abort_presentation() returns trigger language plpgsql as $$
    begin raise exception 'test-only publication failure'; end $$`);
  await db.execute(sql`create trigger test_abort_presentation before insert on proposals.activity
    for each row when (new.kind = 'quote.presented') execute function test_abort_presentation()`);
  try {
    await expect(show(first)).rejects.toThrow('test-only publication failure');
  } finally {
    await db.execute(sql`drop trigger test_abort_presentation on proposals.activity`);
    await db.execute(sql`drop function test_abort_presentation()`);
  }
  expect((await current(first)).quoteStatus).toBe('open');
  expect(await status(changed)).toBe('open');
  await show(first);
  expect(await status(changed)).toBe('expired');
  expect(await status(answered)).toBe('answered');
  expect(await status(unrelated)).toBe('open');
});
