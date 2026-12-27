import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import type { KickoffAction, KickoffView } from '@shared/kickoff';
import { purchaseOrders, purchaseRequests, purchaseOrderEvents } from '@shared/schema';
import { items } from '@shared/schema/projects';
import { kickoffProof } from '../../server/lifecycle/kickoff';
import { localDate } from '../../server/lifecycle/store';
import { recordManualPayment, voidManualPayment } from '../../server/money/payments';
import { workRelease } from '../../server/projects/accepted-plan';
import { setProposalsContext } from '../../server/proposals';
import { loadJob } from '../../server/purchasing/context';
import { createUser, db, loggedIn, resetDb } from './helpers';

// One published, accepted and paid job. Exercise the shared API and MCP checks
// with only the irreversible vendor action simulated.
const speaker = {
  id: 'sp',
  sku: 'SP-2',
  model: 'SP-2',
  manufacturer: 'Fixture',
  name: 'Wall speaker',
  location: 'Study',
  quantity: 1,
  priceCents: 49900,
  costCents: 10000,
  laborHours: 1,
};
async function fixture() {
  await resetDb();
  setProposalsContext(undefined);
  const owner = await createUser({ email: 'buyer@example.test', name: 'Avery Buyer', role: 'admin' });
  const manager = await createUser({ email: 'planner@example.test', name: 'Pat Manager', role: 'project_manager' });
  const admin = await loggedIn(owner.email);
  const pm = await loggedIn(manager.email);
  const customer = (
    await admin
      .post('/api/crm/customers')
      .send({
        displayName: 'Sample property',
        email: 'customer@example.test',
        property: { address1: '5 Pine Road', city: 'Media', state: 'PA', postalCode: '19063' },
      })
      .expect(201)
  ).body;
  const { quoteId } = (
    await admin.post('/api/proposals/os/proposals').send({ customerId: customer.id, name: 'Study audio' }).expect(201)
  ).body;
  const command = async (command: object) => {
    const { revision } = (await admin.get('/api/proposals/workspace').expect(200)).body;
    return (await admin.post('/api/proposals/workspace').send({ revision, command }).expect(200)).body.selectedId;
  };
  await command({ type: 'quote.save', quoteId, patch: { lines: [speaker], scope: 'Study: mount the wall speaker.' } });
  const expectedFingerprint = (await admin.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body.current
    .fingerprint;
  const { publication } = (
    await admin.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint, action: 'present' }).expect(201)
  ).body;
  await admin
    .post('/api/proposals/proposals/' + publication.id + '/accept')
    .send({ expectedFingerprint, acknowledgeOffline: true, approverName: 'Sam Sample', note: 'Approved in person' })
    .expect(200);
  const [{ jobId, list, projectId }] = (
    await db.execute<{ jobId: string; list: string; projectId: string }>(sql`
    select core_project_id "jobId", materials_project_id list, project_id "projectId" from proposals.job_handoffs where quote_id=${quoteId}
  `)
  ).rows;
  const [deposit] = (
    await db.execute(sql`select id,amount_cents from core.invoice_milestones
    where job_id=${jobId} and trigger='acceptance' and archived_at is null`)
  ).rows;
  const pay = () =>
    recordManualPayment(db, {
      method: 'check',
      milestoneId: String(deposit!.id),
      amountCents: Number(deposit!.amount_cents),
      userId: owner.id,
    });
  const payment = await pay();
  const engineering = '/api/proposals/os/engineering/quotes/' + quoteId;
  const path = '/api/lifecycle/jobs/' + jobId + '/pm-package';
  const read = async (): Promise<KickoffView> => (await pm.get(path).expect(200)).body;
  const submit = async (view: KickoffView, change: KickoffAction): Promise<KickoffView> =>
    (await pm.post(path).send({ operationId: randomUUID(), version: view.version, change }).expect(200)).body;
  const review = async () => {
    const { revision } = (await admin.get(engineering).expect(200)).body;
    await admin
      .post(engineering)
      .send({ revision, notes: 'Reviewed wall location.', answers: {}, research: false })
      .expect(200);
    let view = await read();
    if (!view.pmUserId) view = await submit(view, { action: 'assign', pmUserId: manager.id });
    view = await submit(view, {
      action: 'review',
      rooms: view.changedRooms,
      checkedPlans: true,
      noRackReason: 'Wall mounted only.',
    });
    if (!view.meeting)
      view = await submit(view, {
        action: 'meeting',
        attendeeId: owner.id,
        heldOn: localDate(),
        summary: 'Reviewed the mounting location.',
      });
    return submit(view, { action: 'accept', reviewId: view.review!.id });
  };
  await review();
  expect((await kickoffProof(db, jobId))?.rooms[0]?.blockers).toEqual([]);
  expect(await workRelease(db, list)).toBe('released');

  const toOrder = () => admin.get('/api/purchasing/to-order/' + list).expect(200);
  const original = (await toOrder()).body.requests[0];
  const [request] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.projectId, list));
  await admin
    .patch('/api/purchasing/requests/' + request!.id)
    .send({ vendor: 'B&H', expectedVendor: original.vendor, expectedRequestVersion: original.requestVersion })
    .expect(200);
  const prepare = async () =>
    (
      await admin
        .post('/api/purchasing/orders/prepare')
        .send({ requestIds: [request!.id] })
        .expect(201)
    ).body.orders[0];
  const order = await prepare();
  expect(order, JSON.stringify(order.approvalReasons)).toMatchObject({ status: 'approved', approvedTotalCents: 10000 });
  const tool = (name: string, args: object) => admin.post('/api/agent/tools/purchasing_' + name).send(args);
  const ready = async () => (await tool('orders_ready', {}).expect(200)).body.result.orders;
  expect(await ready()).toMatchObject([{ orderId: order.id }]);
  const claim = (orderId: string) => tool('order_claim', { orderId });
  const buy = vi.fn();
  const checkout = async (active = order) => {
    const cart = {
      orderId: active.id,
      vendor: active.vendor,
      shipMethod: 'Ground',
      taxCents: 0,
      shippingCents: 0,
      totalCents: active.approvedTotalCents,
      lines: [
        {
          lineId: active.lines[0].id,
          name: speaker.name,
          partNumber: speaker.sku,
          quantity: 1,
          unitPriceCents: speaker.costCents,
        },
      ],
    };
    const result = (await tool('order_check_checkout', cart).expect(200)).body.result;
    if (result.matches) buy(cart);
    return result;
  };
  const claimAndBuy = async (active: typeof order) => {
    const response = await claim(active.id);
    if (response.ok) await checkout(active);
    return response;
  };
  const materials = () => db.select().from(items).where(eq(items.projectId, list));
  const signed = async () =>
    (
      await db.execute(sql`select p.accepted,p.contract_quote::jsonb,q.acceptance_snapshot,
    q.content::jsonb,p.applied_change_order_ids::jsonb from proposals.projects p join proposals.quotes q on q.id=p.quote_id
    where p.id=${projectId}`)
    ).rows[0];
  return {
    list,
    jobId,
    projectId,
    command,
    owner,
    payment,
    pay,
    admin,
    pm,
    order,
    requestId: request!.id,
    tool,
    review,
    toOrder,
    prepare,
    ready,
    claim,
    claimAndBuy,
    checkout,
    buy,
    materials,
    signed,
  };
}

it.each([
  { scope: 'increased quantity', lines: [{ ...speaker, quantity: 2 }], difference: /2 accepted, 1 listed/ },
  {
    scope: 'additional model',
    lines: [speaker, { ...speaker, changeOrderTechnicians: 1, id: 'bracket', name: 'Wall bracket', sku: 'BR-2', model: 'BR-2' }],
    difference: /bracket|BR-2/i,
  },
])('holds a stale populated list after an accepted revision with $scope', async ({ lines, difference }) => {
  const f = await fixture();
  const before = await f.materials();
  expect(before).toMatchObject([{ qtyRequired: 1 }]);
  const changeOrderId = await f.command({ type: 'changeOrder.create', projectId: f.projectId, title: 'Revise audio' });
  await f.command({ type: 'changeOrder.save', changeOrderId, patch: { lines } });
  for (const to of ['presented', 'accepted']) await f.command({ type: 'changeOrder.transition', changeOrderId, to });
  await f.command({ type: 'changeOrder.apply', changeOrderId });
  const signed = await f.signed();
  expect(signed).toMatchObject({
    content: { lines: [{ id: speaker.id, quantity: 1 }] },
    contract_quote: { lines: lines.map(({ id, quantity }) => ({ id, quantity })) },
    applied_change_order_ids: [changeOrderId],
  });
  // Replay the native handoff on a populated list. A discrepancy is
  // information to review, never permission to regenerate the list.
  await f.admin
    .post('/api/proposals/os/projects/' + f.projectId + '/handoff')
    .send({})
    .expect(200);
  // Isolate the materials hold. Engineering and PM have both reviewed the
  // latest revision and the entire deposit remains settled.
  const reviewed = await f.review();
  expect(reviewed.accepted).toBe(true);
  expect(reviewed.engineering.status).toBe('local');
  const gaps = reviewed.rooms[0]!.materials;
  expect(gaps.join(' ')).toMatch(difference);
  expect((await kickoffProof(db, f.jobId))?.rooms[0]?.blockers).toEqual(gaps);
  expect((await loadJob(db, f.list))?.depositCleared).toBe(true);
  expect(await f.ready()).toEqual([]);
  const rejected = await f.claimAndBuy(f.order);
  expect(rejected.status, rejected.text).toBe(409);
  expect(rejected.text).toMatch(/room|kickoff|plan/i);

  // A new approval cannot override the unresolved difference, either.
  await f.admin
    .post('/api/purchasing/orders/' + f.order.id + '/cancel')
    .send({})
    .expect(200);
  await f.toOrder();
  const held = await f.prepare();
  expect(held.status).toBe('needs_approval');
  await f.admin
    .post('/api/purchasing/orders/' + held.id + '/approve')
    .send({})
    .expect(409);
  expect((await f.claimAndBuy(held)).status).toBe(409);

  // Correcting a quantity toggles the request to manual but does not remove
  // its project item link, the signed scope checks or equipment cost controls.
  await f.admin
    .post('/api/purchasing/orders/' + held.id + '/cancel')
    .send({})
    .expect(200);
  const edit = '/api/purchasing/requests/' + f.requestId;
  for (const quantity of [2, 1]) {
    const request = (await f.pm.patch(edit).send({ quantity }).expect(200)).body;
    expect(request).toMatchObject({
      source: 'manual',
      quantity,
      projectItemId: before[0]!.id,
      unitCostCents: null,
      priceHidden: true,
      canReviewCosts: false,
    });
  }
  await f.pm
    .post('/api/purchasing/review/requests/' + f.requestId)
    .send({ purpose: 'unexpected', issueRef: null, unitCostCents: 1, ancillaryCents: 0 })
    .expect(403);
  const corrected = await f.prepare();
  await f.admin
    .post('/api/purchasing/orders/' + corrected.id + '/approve')
    .send({})
    .expect(409);
  expect((await f.claimAndBuy(corrected)).status).toBe(409);
  expect((await f.pm.get('/api/purchasing/orders').expect(200)).body.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: corrected.id, totalHidden: true, approvedTotalCents: null }),
    ]),
  );
  const get = await f.pm.post('/api/agent/tools/purchasing_order_get').send({ orderId: corrected.id }).expect(200);
  expect(get.body.result).toMatchObject({
    paymentNote: null,
    approvedTotal: null,
    lines: [{ expectedUnitPrice: null }],
  });
  expect(await f.ready()).toEqual([]);
  expect(f.buy).not.toHaveBeenCalled();
  expect((await db.select().from(purchaseOrderEvents)).map((e) => e.kind)).not.toContain('claimed');
  expect(await f.materials()).toEqual(before);
  expect(await f.signed()).toEqual(signed);
});

it('revalidates a reversed payment before claim and before the irreversible vendor action', async () => {
  const f = await fixture();
  await voidManualPayment(db, f.payment.id, f.owner.id, 'Returned check');
  expect(await f.ready()).toEqual([]);
  const rejected = await f.claimAndBuy(f.order);
  expect(rejected.status, rejected.text).toBe(409);
  expect(rejected.text).toMatch(/deposit/i);
  const replacement = await f.pay();
  await f.claim(f.order.id).expect(200);
  await voidManualPayment(db, replacement.id, f.owner.id, 'Returned replacement');
  expect(await f.checkout()).toMatchObject({
    matches: false,
    holds: expect.arrayContaining([expect.stringMatching(/deposit/i)]),
  });
  expect(f.buy).not.toHaveBeenCalled();
  expect(await f.ready()).toEqual([]);
  await f.claim(f.order.id).expect(409);
  expect(await db.select().from(purchaseOrders)).toMatchObject([{ status: 'claimed', placedAt: null }]);
});

it('records a late supplier receipt once when payment reverses after simulated submission', async () => {
  const f = await fixture();
  expect((await f.claimAndBuy(f.order)).status).toBe(200);
  expect(f.buy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ orderId: f.order.id, totalCents: 10000 }));
  await voidManualPayment(db, f.payment.id, f.owner.id, 'Payment reversed after submission');
  const pending = await f
    .tool('order_report_failed', { orderId: f.order.id, uncertain: true, reason: 'Timed out during confirmation.' })
    .expect(200);
  expect(pending.body.result.uncertain).toBe(true);
  await f.claim(f.order.id).expect(409);
  const path = '/api/purchasing/review/orders/' + f.order.id + '/receipt';
  const receipt = {
    confirmedPurchased: true,
    vendorOrderNumber: 'EXAMPLE-004',
    shipMethod: 'Ground',
    totalCents: 10000,
    confirmationText: 'Owner receipt, wholesale 100.00',
    lines: [{ name: speaker.name, partNumber: speaker.sku, quantity: 1, unitPriceCents: 10000 }],
  };
  await f.pm.post(path).send(receipt).expect(403);
  const result = (await f.admin.post(path).send(receipt).expect(200)).body;
  expect(result).toMatchObject({
    status: 'placed',
    mismatchStatus: 'open',
    confirmationText: receipt.confirmationText,
  });
  await f.admin.post(path).send(receipt).expect(409);
  const detail = await f.pm.get('/api/purchasing/orders/' + f.order.id).expect(200);
  expect(detail.text).not.toContain(receipt.confirmationText);
  expect(detail.body).toMatchObject({
    confirmationText: null,
    paymentNote: null,
    totalHidden: true,
    placedTotalCents: null,
  });
  expect(await f.ready()).toEqual([]);
  expect(await f.materials()).toMatchObject([{ qtyOrdered: 1 }]);
  expect(f.buy).toHaveBeenCalledTimes(1);
});
