import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import {
  apiTokens,
  inboxItems,
  projects,
  purchaseOrderLines,
  purchaseOrders,
  purchaseOrderEvents,
  purchaseRequests,
  users,
} from '@shared/schema';
import { projects as lists } from '@shared/schema/projects';
import { sha256 } from '../../server/lib/crypto';
import { claimOrder, readyOrders, reportFailed, reportPlaced } from '../../server/purchasing/orders';
import { createPurchaseRequest } from '../../server/purchasing/requests';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

afterEach(() => vi.unstubAllEnvs());
const claimant = { key: 'buyer', name: 'Synthetic buyer' };
const receipt = {
  vendorOrderNumber: 'EXAMPLE-914',
  shipMethod: 'Ground',
  totalCents: 10000,
  confirmationText: 'Receipt received',
  lines: [{ name: 'Mounting rail', partNumber: null, quantity: 1, unitPriceCents: 10000 }],
};

async function fixture(price = 10000) {
  await resetDb();
  const primary = await createUser({ email: 'owner@example.test', name: 'Same Name', role: 'admin' });
  const second = await createUser({ email: 'manager@example.test', name: 'Same Name', role: 'admin' });
  vi.stubEnv('PROTECH_OWNER_USER_ID', primary.id);
  const owner = await loggedIn(primary.email);
  const admin = await loggedIn(second.email);
  const token = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({
    name: 'Owner',
    tokenHash: sha256(token),
    tokenPrefix: token.slice(0, 12),
    userId: primary.id,
    scopes: ['missioncontrol:write', 'purchasing:write', 'purchasing:read'],
  });
  const bot = (path: string) =>
    request(app)
      .post(path)
      .set('Authorization', 'Bearer ' + token);
  const [job] = await db.insert(projects).values({ name: 'Listening room', dtoolsStage: 'Accepted' }).returning();
  const [list] = await db.insert(lists).values({ name: 'Wall audio', coreProjectId: job!.id }).returning();
  const r = await createPurchaseRequest(db, {
    projectId: list!.id,
    itemName: 'Mounting rail',
    vendor: 'B&H',
    quantity: 1,
    unitCostCents: price,
    requestedBy: { role: 'project_manager', name: 'Project lead' },
  });
  const selection = { requestIds: [r.id] };
  const preview = '/api/purchasing/review/requests';
  const scope = (await owner.post(preview).send(selection).expect(200)).body.scope;
  const grant = '/api/purchasing/review/early';
  const early = {
    ...selection,
    projectId: list!.id,
    scope,
    confirmEarly: true,
    evidence: 'Branch stock held until Friday',
  };
  const prepare = async () => (await owner.post(grant).send(early).expect(201)).body.orders[0];
  const records = () => db.select().from(purchaseOrders);
  return { primary, second, owner, admin, bot, preview, selection, grant, early, prepare, records };
}

it('restricts early grant to the recorded owner, even with a valid captured review scope', async () => {
  const f = await fixture();
  await f.admin.post(f.grant).send(f.early).expect(403);
  await f.bot(f.grant).send(f.early).expect(403);
  expect((await f.admin.post(f.preview).send(f.selection).expect(200)).body.scope).toBeNull();
  expect((await f.admin.get('/api/purchasing/meta').expect(200)).body).toMatchObject({
    canEdit: true,
    purchaseOwner: 'other',
  });
  expect((await f.owner.get('/api/purchasing/meta').expect(200)).body.purchaseOwner).toBe('owner');
  for (const setting of [undefined, '', 'not-an-account', randomUUID()]) {
    vi.stubEnv('PROTECH_OWNER_USER_ID', setting);
    await f.owner.post(f.grant).send(f.early).expect(403);
    expect((await f.owner.get('/api/purchasing/meta').expect(200)).body.purchaseOwner).toBe('unavailable');
  }
  expect(await f.records()).toEqual([]);
  expect(await db.select().from(purchaseRequests)).toMatchObject([{ status: 'open', orderId: null }]);
  vi.stubEnv('PROTECH_OWNER_USER_ID', f.primary.id);
  expect(await f.prepare()).toMatchObject({ status: 'approved', earlyApproval: { actorId: f.primary.id } });
});

it('keeps a proposed substitution under owner review without blocking normal cost changes', async () => {
  const f = await fixture();
  const path = '/api/purchasing/review/requests/' + f.selection.requestIds[0];
  const marked = { purpose: 'substitution', issueRef: 'Mounting rail', ancillaryCents: 0 };
  const corrected = { ...marked, purpose: 'unexpected' };
  await f.admin.post(path).send(marked).expect(200);
  await f.admin
    .post(path)
    .send({ ...marked, ancillaryCents: 500 })
    .expect(200);
  await f.admin.post(path).send(corrected).expect(403);
  await f.bot(path).send(corrected).expect(403);
  vi.stubEnv('PROTECH_OWNER_USER_ID', undefined);
  await f.owner.post(path).send(corrected).expect(403);
  expect(await db.select().from(purchaseRequests)).toMatchObject([{ purpose: 'substitution', ancillaryCents: 500 }]);
  vi.stubEnv('PROTECH_OWNER_USER_ID', f.primary.id);
  await f.owner.post(path).send(corrected).expect(200);
  expect(await db.select().from(purchaseRequests)).toMatchObject([{ purpose: 'unexpected', ancillaryCents: 0 }]);
});

it('checks the exception actor again before claim and keeps late supplier evidence after ownership changes', async () => {
  const f = await fixture();
  const order = await f.prepare();
  expect(await readyOrders(db, claimant)).toHaveLength(1);
  const exception = (await f.records())[0]!.earlyApproval!;
  for (const amendment of [{ actorId: '' }, { actorId: f.second.id }, { evidence: '   ' }]) {
    await db.update(purchaseOrders).set({ earlyApproval: { ...exception, ...amendment } });
    expect(await readyOrders(db, claimant)).toEqual([]);
    await expect(claimOrder(db, order.id, claimant)).rejects.toThrow(/owner|deposit/i);
  }
  await db.update(purchaseOrders).set({ earlyApproval: exception });
  for (const setting of [undefined, f.second.id, 'not-an-account']) {
    vi.stubEnv('PROTECH_OWNER_USER_ID', setting);
    expect(await readyOrders(db, claimant)).toEqual([]);
    await expect(claimOrder(db, order.id, claimant)).rejects.toThrow(/owner|deposit/i);
  }
  vi.stubEnv('PROTECH_OWNER_USER_ID', f.primary.id);
  await db.update(users).set({ isActive: false }).where(eq(users.id, f.primary.id));
  await expect(claimOrder(db, order.id, claimant)).rejects.toThrow(/owner|deposit/i);
  await db
    .update(users)
    .set({ isActive: true, authMethod: 'password', inviteAcceptedAt: null })
    .where(eq(users.id, f.primary.id));
  await expect(claimOrder(db, order.id, claimant)).rejects.toThrow(/owner|deposit/i);
  await db.update(users).set({ inviteAcceptedAt: new Date() }).where(eq(users.id, f.primary.id));
  await f.owner.post('/api/agent/tools/purchasing_order_claim').send({ orderId: order.id }).expect(200);
  const [line] = await db.select().from(purchaseOrderLines);
  const cart = {
    orderId: order.id,
    vendor: 'B&H',
    shipMethod: receipt.shipMethod,
    taxCents: 0,
    shippingCents: 0,
    totalCents: receipt.totalCents,
    lines: [{ ...receipt.lines[0], lineId: line!.id }],
  };
  const check = async () =>
    (await f.owner.post('/api/agent/tools/purchasing_order_check_checkout').send(cart).expect(200)).body.result;
  expect(await check()).toMatchObject({ matches: true, holds: [] });
  vi.stubEnv('PROTECH_OWNER_USER_ID', f.second.id);
  expect(await check()).toMatchObject({
    matches: false,
    holds: expect.arrayContaining([expect.stringMatching(/owner/)]),
    paymentNote: null,
  });
  const original = { key: 'user:' + f.primary.id, name: f.primary.name };
  const late = await reportPlaced(db, order.id, original, receipt);
  expect(late.order).toMatchObject({
    status: 'placed',
    mismatchStatus: 'open',
    earlyApproval: { actorId: f.primary.id },
    confirmationText: receipt.confirmationText,
  });
  await expect(reportPlaced(db, order.id, original, receipt)).rejects.toThrow(/claim/i);
});

it.each(['approve', 'decline'])(
  'keeps %s owner-only from Purchasing, the inbox, Mission Control and the tool mirror',
  async (decision) => {
    const f = await fixture(52000);
    const order = await f.prepare();
    expect(order.status).toBe('needs_approval');
    const [item] = await db.select().from(inboxItems).where(eq(inboxItems.type, 'purchase_approval'));
    const path = '/api/purchasing/orders/' + order.id + '/' + decision;
    const answer = '/api/inbox/' + item!.id + '/answer';
    const alias = '/api/agent/tools/inbox_answer';
    const payload = { id: item!.id, answer: decision };
    await f.admin.post(path).send({}).expect(403);
    await f.admin.post(answer).send({ answer: decision }).expect(403);
    await f.admin
      .post('/api/missioncontrol/answer')
      .send({ question_id: 'inbox:' + item!.id, answer: decision })
      .expect(403);
    await f.admin.post(alias).send(payload).expect(403);
    await f.owner.post(alias).send(payload).expect(403);
    await f.bot(alias).send(payload).expect(403);
    await f.bot(answer).send({ answer: decision }).expect(403);
    await f.bot(path).send({}).expect(403);
    expect(await f.records()).toMatchObject([{ status: 'needs_approval' }]);
    expect((await f.owner.get('/api/inbox/' + item!.id).expect(200)).body.status).toBe('open');
    if (decision === 'approve') await f.owner.post(answer).send({ answer: decision }).expect(200);
    else await f.owner.post(path).send({}).expect(200);
    expect(await f.records()).toMatchObject([{ status: decision + 'd' }]);
    const events = await db.select().from(purchaseOrderEvents);
    expect(events.filter((e) => e.kind === decision + 'd')).toMatchObject([{ data: { actorId: f.primary.id } }]);
  },
);

it.each(['receipt', 'no-purchase'])(
  'requires the owner for %s after an uncertain claim and keeps confirmed history',
  async (operation) => {
    const f = await fixture();
    const order = await f.prepare();
    await claimOrder(db, order.id, claimant);
    await reportFailed(db, order.id, claimant, 'Vendor timed out', true);
    const path = '/api/purchasing/review/orders/' + order.id + '/' + operation;
    const proof =
      operation === 'receipt'
        ? { ...receipt, confirmedPurchased: true }
        : { confirmedNoOrder: true, evidence: 'Vendor confirmed no order.' };
    await f.admin.post(path).send(proof).expect(403);
    await f.bot(path).send(proof).expect(403);
    vi.stubEnv('PROTECH_OWNER_USER_ID', undefined);
    await f.owner.post(path).send(proof).expect(403);
    expect(await f.records()).toMatchObject([{ status: 'claimed', confirmationText: null }]);
    vi.stubEnv('PROTECH_OWNER_USER_ID', f.primary.id);
    await f.owner.post(path).send(proof).expect(200);
    await f.owner.post(path).send(proof).expect(409);
    if (operation === 'receipt') {
      const resolve = '/api/purchasing/orders/' + order.id + '/resolve-differences';
      await f.admin.post(resolve).send({}).expect(403);
      await f.owner.post(resolve).send({ note: 'Compared vendor receipt' }).expect(200);
      expect(await f.records()).toMatchObject([
        { status: 'placed', mismatchStatus: 'accepted', confirmationText: receipt.confirmationText },
      ]);
    } else expect(await f.records()).toMatchObject([{ status: 'failed', uncertainAt: null }]);
    const events = await db.select().from(purchaseOrderEvents);
    expect(events.filter((e) => e.kind.startsWith('verified_'))).toMatchObject([{ data: { actorId: f.primary.id } }]);
    if (operation === 'receipt')
      expect(events.filter((e) => e.kind === 'mismatch_accepted')).toMatchObject([{ data: { actorId: f.primary.id } }]);
  },
);
