import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { quoteLineSchema } from '@shared/proposals/schemas';
import { app, db, resetDb, loggedIn, createUser } from './helpers';
import { setProposalsContext } from '../../server/proposals';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { getTenant } from '../../server/proposals/services/repo';
import { executeMutation } from '../../server/proposals/services/workspace';
import { approvedPreferences, editHistory, feedback } from '../../server/proposals/feedback/store';
import { selection, diff } from '../../server/proposals/feedback/capture';

const base = quoteLineSchema.parse({
  id: 'line',
  name: 'Ceiling speaker',
  location: 'Private room',
  sku: 'SPK1',
  productId: 'spk',
  priceCents: 5000,
  quantity: 2,
  laborHours: 0.5,
});
const replacement = { ...base, sku: 'SPK2', productId: 'alt' };
const path = '/api/proposals/os/feedback';
const system = systemPrincipal('protech', 'Consultation drafter');
const human = { ...system, userId: 'human', displayName: 'Editor' };
async function save(command: Record<string, unknown>, who = human) {
  const { ctx } = await os();
  return (await executeMutation(ctx, who, { command, revision: Number((await getTenant(ctx.db, 'protech')).revision) }))
    .selectedId!;
}
const update = (quoteId: string, line = base, who = human) =>
  save({ type: 'quote.save', quoteId, patch: { lines: [line] } }, who);
async function estimate(id: string, client = id) {
  await db.execute(sql`insert into proposals.clients (id,tenant_id,name,rev,created_at,updated_at)
   values (${client},'protech','Test',0,'today','today') on conflict do nothing`);
  await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
   values(${id},'protech',${client},'Test','discovery',0,'today','today')`);
  const quoteId = await save({ type: 'quote.create', opportunityId: id }, system);
  await update(quoteId, base, system);
  return quoteId;
}
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
  await os();
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,price_cents,labor_hours,created_at,updated_at)
   values('spk','protech','Test speaker','Test','SPK1','spk1','verified','speaker',5000,0.5,'2024','2024'),
    ('alt','protech','Test speaker','Test','SPK2','spk2','verified','speaker',5000,0.5,'2024','2024')`);
});
it('recognizes product, room, crew time and count changes while ignoring unselected options and rule allowances', () => {
  const a = selection([base]);
  expect(diff(a, selection([{ ...replacement, id: 'other' }]))).toMatchObject([{ kind: 'swap' }]);
  expect(
    diff(a, selection([{ ...base, quantity: 4, location: 'Office', laborHours: 1 }]))
      .map((c) => c.kind)
      .sort(),
  ).toEqual(['labor', 'quantity', 'room']);
  expect(diff([], selection([{ ...base, ruleKey: 'unifi_markup' }]))).toMatchObject([{ kind: 'add' }]);
  expect(
    diff(
      a,
      selection([
        { ...base, optional: true, selected: false },
        { ...base, ruleKey: 'pm' },
      ]),
    ),
  ).toMatchObject([{ kind: 'remove' }]);
});
it('captures only signed-in edits, keeps revision evidence and counts each client once across copies and undos', async () => {
  const id = await estimate('a');
  await update(id, replacement);
  await update(id, replacement);
  const copy = await save({ type: 'quote.duplicate', quoteId: id });
  await update(await estimate('another', 'a'), replacement);
  expect((await editHistory(db, id)).edits).toHaveLength(1);
  expect(await feedback(db)).toEqual({ tracked: 2, patterns: [] });
  const b = await estimate('b');
  await update(b, replacement, { ...human, via: 'token' });
  await update(b, { ...replacement, quantity: 3 });
  expect((await feedback(db)).patterns).toHaveLength(0);
  await update(b, base);
  await update(b, replacement);
  expect((await feedback(db)).patterns).toMatchObject([{ count: 2, kind: 'swap' }]);
  await update(b, base);
  expect((await feedback(db)).patterns).toHaveLength(0);
  expect((await feedback(db)).tracked).toBe(3);
  expect((await editHistory(db, copy)).edits).toHaveLength(0);
});
it('limits evidence to managers, rejects stale and bot decisions, and applies scoped hints only with active catalog matches', async () => {
  const admin = await createUser({ email: 'admin@feedback.test', role: 'admin' });
  const editor = await createUser({ email: 'pm@feedback.test', role: 'project_manager' });
  const manager = await loggedIn(admin.email);
  const pm = await loggedIn(editor.email);
  const a = await estimate('a'),
    b = await estimate('b');
  await update(a, replacement);
  await update(b, replacement);
  const { patterns } = (await manager.get(path).expect(200)).body;
  expect(patterns).toMatchObject([{ kind: 'swap', count: 2, status: 'pending' }]);
  expect((await manager.get(path + '?quoteId=' + a).expect(200)).body.edits).toHaveLength(1);
  await pm.get(path).expect(403);
  const mint = async (scope: string) =>
    (
      await manager
        .post('/api/admin/tokens')
        .send({ userId: admin.id, scopes: [scope], name: 'Feedback test' })
        .expect(201)
    ).body.token;
  const write = await mint('proposals:write'),
    read = await mint('proposals:read');
  const call = (token: string, endpoint = '/api/agent/tools/proposals_feedback', body = {}) =>
    request(app)
      .post(endpoint)
      .set('Authorization', 'Bearer ' + token)
      .send(body);
  await call(read).expect(403);
  expect((await call(write).expect(200)).body.result.patterns).toEqual(patterns);
  await call(write, undefined, { approve: true }).expect(400);
  const input = { key: patterns[0].key, revision: patterns[0].revision, decision: 'approved' };
  await call(write, path + '/decision', input).expect(403);
  await pm
    .post(path + '/decision')
    .send(input)
    .expect(403);
  expect(await approvedPreferences(db, 'Ceiling speakers')).toEqual([]);
  await manager
    .post(path + '/decision')
    .send(input)
    .expect(200);
  await manager
    .post(path + '/decision')
    .send(input)
    .expect(409);
  const hints: string[] = [];
  expect(await approvedPreferences(db, 'Ceiling speakers', hints)).toEqual([
    'Consider SPK2 over SPK1 when equivalent and compatible.',
  ]);
  expect(hints).toEqual(['SPK2']);
  expect(await approvedPreferences(db, 'Speaker 1: A patio tv')).toEqual([]);
  await db.execute(sql`update proposals.products set price_cents=0 where id='alt'`);
  expect(await approvedPreferences(db, 'Ceiling speakers')).toEqual([]);
  await db.execute(sql`update proposals.products set price_cents=5000 where id='alt'`);
  await update(b, base);
  expect(await approvedPreferences(db, 'Ceiling speakers')).toEqual([]);
  const current = (await feedback(db)).patterns[0];
  await manager
    .post(path + '/decision')
    .send({ ...input, revision: current.revision, decision: 'rejected' })
    .expect(200);
  await update(b, replacement);
  expect(await approvedPreferences(db, 'Ceiling speakers')).toEqual([]);
});
it('recovers a pre-release proposal only from the specific materialized native draft and its matching successful run', async () => {
  const a = await estimate('a'),
    b = await estimate('b');
  await db.execute(sql`delete from proposals.estimating_baselines`);
  for (const id of [a, b]) {
    const runId = randomUUID();
    const draft = {
      runId,
      materializedQuoteId: id,
      lines: [
        {
          source: 'pricelist',
          productId: 'spk',
          sku: 'SPK1',
          name: 'Ceiling speaker',
          quantity: 2,
          room: 'Private room',
          category: 'Audio',
          laborHoursPerUnit: 0.5,
        },
      ],
      labor: [],
    };
    await db.execute(sql`with consultation as (insert into proposals.consultations(source,title,draft,quote_id)
   values ('plaud','Visit',${JSON.stringify(draft)}::jsonb,${id}) returning id)
   insert into proposals.consultation_runs (id,consultation_id,kind,status,quote_id)
   select ${runId},id,'draft',${id === a ? 'ok' : 'failed'},${id} from consultation`);
    await update(id, replacement);
  }
  expect((await editHistory(db, a)).edits[0].changes[0].kind).toBe('swap');
  expect((await editHistory(db, b)).edits).toHaveLength(0);
  expect((await feedback(db)).tracked).toBe(1);
});
it('pairs a human removal and replacement across autosaves but excludes an agent contribution', async () => {
  const a = await estimate('a');
  const b = await estimate('b');
  const c = await estimate('c');
  await update(a, replacement);
  const remove = (quoteId: string) => save({ type: 'quote.save', quoteId, patch: { lines: [] } });
  await remove(b);
  await update(b, { ...replacement, id: 'new' });
  await remove(c);
  await update(c, { ...replacement, id: 'new' }, { ...human, via: 'token' });
  expect((await feedback(db)).patterns).toMatchObject([{ kind: 'swap', count: 2 }]);
});
