/**
 * Stripe TEST payments. All provider behavior here runs against tests/payments-fake-stripe.ts
 * (a MOCK of the Stripe API driven through the real stripe-node SDK). These are mocked-provider
 * results, not a real Stripe connection.
 */
import { describe, expect, it } from 'vitest';
import { FAKE_TEST_KEYS, FakeStripe } from './payments-fake-stripe';
import { addProduct, api, makeEnv, makeOwner, run, scaffoldQuote, ws, type TestEnv, type TestOwner } from './helpers';

async function setup(keys: Record<string, string> = FAKE_TEST_KEYS) {
  const fake = new FakeStripe();
  const env = await makeEnv({ env: keys, providers: { stripeFetch: fake.fetch } });
  return { env, fake };
}

/** Builds an accepted project through the real publication + approval flow. */
async function acceptedProject(
  env: TestEnv,
  owner: TestOwner,
  opts: { priceCents?: number; quantity?: number; schedule?: { id: string; label: string; basisPoints: number; due?: string }[] } = {},
) {
  const productId = await addProduct(env, owner, { priceCents: opts.priceCents ?? 1_000_000, costCents: 1_000, laborHours: 0 });
  const { quoteId } = await scaffoldQuote(env, owner, `TEST Project ${Math.random().toString(36).slice(2, 6)}`);
  await run(env, owner, {
    type: 'quote.save',
    quoteId,
    patch: {
      lines: [{ id: 'l1', productId, name: 'TEST Equipment', quantity: opts.quantity ?? 1, priceCents: opts.priceCents ?? 1_000_000, costCents: 1_000, laborHours: 0 }],
      ...(opts.schedule ? { paymentSchedule: opts.schedule.map((m) => ({ due: '', ...m })) } : {}),
    },
  });
  const list = await api(env, owner, 'GET', `/api/proposals?quoteId=${quoteId}`);
  const fp = list.body.current.fingerprint;
  const presented = await api(env, owner, 'POST', '/api/proposals', { quoteId, expectedFingerprint: fp, action: 'present' });
  expect(presented.status).toBe(201);
  const acc = await api(env, owner, 'POST', `/api/proposals/${presented.body.publication.id}/accept`, {
    expectedFingerprint: fp,
    approverName: 'Pat Example',
    note: 'TEST approval reported by phone',
    acknowledgeOffline: true,
  });
  expect(acc.status).toBe(200);
  const projectId = (await run(env, owner, { type: 'opportunity.win', quoteId })).selectedId!;
  return { projectId, quoteId, project: (await ws(env, owner)).projects.find((p) => p.id === projectId)! };
}

async function newRequest(env: TestEnv, owner: TestOwner, projectId: string, milestone = 'deposit') {
  const r = await api(env, owner, 'POST', '/api/payments', { projectId, milestone });
  expect([200, 201]).toContain(r.status);
  return r.body.request;
}

describe('payments: configuration (mock provider)', () => {
  it('reports setup required without keys and never calls Stripe', async () => {
    const { env, fake } = await setup({});
    const owner = await makeOwner(env);
    const ov = await api(env, owner, 'GET', '/api/payments');
    expect(ov.status).toBe(200);
    expect(ov.body.configured).toBe(false);
    expect(ov.body.testMode).toBe(true);
    expect(ov.body.publishableKey).toBeNull();
    expect(ov.body.setupIssues.join(' ')).toMatch(/STRIPE_TEST_SECRET_KEY/);
    const demo = await newRequest(env, owner, 'demo-80000', 'demo');
    expect(demo.canCheckout).toBe(false);
    const co = await api(env, owner, 'POST', `/api/payments/${demo.id}/checkout`, {});
    expect(co.status).toBe(503);
    expect(co.body.error.code).toBe('stripe_setup_required');
    expect(fake.calls).toHaveLength(0);
  });

  it('rejects live and mixed keys before any provider call', async () => {
    for (const keys of [
      // Fieldline also checked sk_live_… and rk_live_… secret keys here. Those fake fixtures were left out because
      // GitHub push protection flags them as Stripe keys (see docs/attention.md).
      { STRIPE_TEST_SECRET_KEY: FAKE_TEST_KEYS.STRIPE_TEST_SECRET_KEY, STRIPE_TEST_PUBLISHABLE_KEY: 'pk_live_FAKE0MOCK0ONLY0not0a0real0key' },
      { STRIPE_TEST_SECRET_KEY: 'not-a-key', STRIPE_TEST_PUBLISHABLE_KEY: FAKE_TEST_KEYS.STRIPE_TEST_PUBLISHABLE_KEY },
    ]) {
      const { env, fake } = await setup(keys);
      const owner = await makeOwner(env);
      const ov = await api(env, owner, 'GET', '/api/payments');
      expect(ov.body.configured).toBe(false);
      expect(ov.body.publishableKey).toBeNull();
      const demo = await newRequest(env, owner, 'demo-80000', 'demo');
      const co = await api(env, owner, 'POST', `/api/payments/${demo.id}/checkout`, {});
      expect(co.status).toBe(503);
      expect(fake.calls).toHaveLength(0);
      expect(JSON.stringify(ov.body)).not.toContain('FAKE0MOCK');
    }
    const { env } = await setup({ STRIPE_TEST_SECRET_KEY: FAKE_TEST_KEYS.STRIPE_TEST_SECRET_KEY, STRIPE_TEST_PUBLISHABLE_KEY: 'pk_live_FAKE0MOCK0ONLY0not0a0real0key' });
    const owner = await makeOwner(env);
    const ov = await api(env, owner, 'GET', '/api/payments');
    expect(ov.body.liveKeyRejected).toBe(true);
    expect(ov.body.setupIssues.join(' ')).toMatch(/different environments/);
  });
});

describe('payments: requests', () => {
  it('derives amounts server-side and creates one request per canonical milestone', async () => {
    const { env } = await setup();
    const owner = await makeOwner(env);
    const { projectId, project } = await acceptedProject(env, owner, {
      priceCents: 1_000_001,
      schedule: [
        { id: 'deposit', label: 'Deposit', basisPoints: 3_333 },
        { id: 'install', label: 'Installation', basisPoints: 6_667 },
      ],
    });
    const first = await api(env, owner, 'POST', '/api/payments', { projectId, milestone: 'deposit', amountCents: 1, amount: 1 });
    expect(first.status).toBe(201);
    expect(first.body.request.amountCents).toBe(project.paymentSchedule[0].amountCents);
    expect(first.body.request.amountCents).toBe(333_300);
    const again = await api(env, owner, 'POST', '/api/payments', { projectId, milestone: 'DEPOSIT' });
    expect(again.status).toBe(200);
    expect(again.body.request.id).toBe(first.body.request.id);
    // Legacy install ≡ installation
    const inst = await api(env, owner, 'POST', '/api/payments', { projectId, milestone: 'installation' });
    expect(inst.status).toBe(201);
    expect(inst.body.request.amountCents).toBe(1_000_001 - 333_300);
    const inst2 = await api(env, owner, 'POST', '/api/payments', { projectId, milestone: 'install' });
    expect(inst2.status).toBe(200);
    expect(inst2.body.request.id).toBe(inst.body.request.id);
    const ov = await api(env, owner, 'GET', '/api/payments');
    expect(ov.body.requests).toHaveLength(2);
    expect(ov.body.totals.requestedCents).toBe(1_000_001);
  });

  it('enforces the $0.50–$80,000 range and unknown milestones', async () => {
    const { env } = await setup();
    const owner = await makeOwner(env);
    const small = await acceptedProject(env, owner, { priceCents: 60 });
    const tooSmall = await api(env, owner, 'POST', '/api/payments', { projectId: small.projectId, milestone: 'final' });
    expect(tooSmall.status).toBe(422);
    const big = await acceptedProject(env, owner, { priceCents: 50_000_000 });
    const tooBig = await api(env, owner, 'POST', '/api/payments', { projectId: big.projectId, milestone: 'deposit' });
    expect(tooBig.status).toBe(422);
    expect(tooBig.body.error.message).toMatch(/80,000/);
    const missing = await api(env, owner, 'POST', '/api/payments', { projectId: big.projectId, milestone: 'nope' });
    expect(missing.status).toBe(404);
  });

  it('applies the fictional $80,000 demo rules', async () => {
    const { env } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const demo = await api(env, owner, 'POST', '/api/payments', { projectId: 'demo-80000', milestone: 'demo' });
    expect(demo.status).toBe(201);
    expect(demo.body.request.amountCents).toBe(8_000_000);
    expect(demo.body.request.isDemo).toBe(true);
    expect((await api(env, owner, 'POST', '/api/payments', { projectId, milestone: 'demo' })).status).toBe(422);
    expect((await api(env, owner, 'POST', '/api/payments', { projectId: 'demo-80000', milestone: 'deposit' })).status).toBe(422);
  });

  it('keeps original milestone obligations after a change order is applied', async () => {
    const { env } = await setup();
    const owner = await makeOwner(env);
    const { projectId, project } = await acceptedProject(env, owner, { priceCents: 1_000_000 });
    const coId = (await run(env, owner, { type: 'changeOrder.create', projectId, title: 'Add zone', reason: 'TEST' })).selectedId!;
    const lines = (await ws(env, owner)).changeOrders[0].proposed.lines;
    await run(env, owner, { type: 'changeOrder.save', changeOrderId: coId, patch: { lines: lines.map((l) => ({ ...l, quantity: 2 })) } });
    await run(env, owner, { type: 'changeOrder.transition', changeOrderId: coId, to: 'presented' });
    await run(env, owner, { type: 'changeOrder.transition', changeOrderId: coId, to: 'accepted' });
    await run(env, owner, { type: 'changeOrder.apply', changeOrderId: coId });
    expect((await ws(env, owner)).projects[0].contractCents).toBe(2_000_000);
    const req = await newRequest(env, owner, projectId, 'deposit');
    expect(req.amountCents).toBe(project.paymentSchedule[0].amountCents);
    expect(req.amountCents).toBe(500_000);
  });

  it('isolates tenants', async () => {
    const { env } = await setup();
    const a = await makeOwner(env);
    const b = await makeOwner(env);
    const { projectId } = await acceptedProject(env, a);
    const req = await newRequest(env, a, projectId);
    expect((await api(env, b, 'GET', '/api/payments')).body.requests).toHaveLength(0);
    expect((await api(env, b, 'POST', '/api/payments', { projectId, milestone: 'deposit' })).status).toBe(404);
    for (const path of [`/api/payments/${req.id}/checkout`, `/api/payments/${req.id}/refresh`]) {
      expect((await api(env, b, 'POST', path, {})).status).toBe(404);
    }
    expect((await api(env, b, 'POST', `/api/payments/${req.id}/verify`, { descriptorCode: 'SM11AA' })).status).toBe(404);
    expect((await api(env, b, 'GET', `/api/payments/${req.id}/receipt.txt`)).status).toBe(404);
    expect((await api(env, null, 'GET', '/api/payments')).status).toBe(401);
    // Cross-origin writes: refused by ProTech OS before the bridge (proposals-module.test.ts).
  });
});

describe('payments: checkout (mock provider)', () => {
  it('creates an embedded TEST session with fixed amount, synthetic labels and minimal response', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    const co = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, { amountCents: 1 });
    expect(co.status).toBe(200);
    expect(Object.keys(co.body).sort()).toEqual(['clientSecret', 'publishableKey', 'reused', 'sessionId', 'status']);
    expect(co.body.publishableKey).toBe(FAKE_TEST_KEYS.STRIPE_TEST_PUBLISHABLE_KEY);
    const call = fake.createCalls()[0];
    const b = call.body;
    expect(b.get('ui_mode')).toBe('embedded_page');
    expect(b.get('mode')).toBe('payment');
    expect([b.get('allowed_payment_method_types[0]'), b.get('allowed_payment_method_types[1]')]).toEqual(['card', 'us_bank_account']);
    expect(b.get('wallet_options[link][display]')).toBe('never');
    expect(b.get('payment_method_options[us_bank_account][verification_method]')).toBe('automatic');
    expect(b.get('line_items[0][price_data][unit_amount]')).toBe(String(req.amountCents));
    expect(b.get('line_items[0][price_data][currency]')).toBe('usd');
    expect(b.get('metadata[fieldline_request_id]')).toBe(req.id);
    expect(b.get('metadata[fieldline_env]')).toBe('test');
    expect(b.has('payment_method_types[0]')).toBe(false);
    const expiresAt = Number(b.get('expires_at'));
    expect(expiresAt - Math.floor(env.clock.now().getTime() / 1000)).toBe(3600);
    expect(call.idempotencyKey).toMatch(/^fieldline_/);
    // Real client/project contact details are not sent to Stripe.
    const raw = b.toString();
    expect(raw).not.toContain('Pat%20Example');
    expect(raw).not.toContain('pat%40example.test');
    expect(raw).not.toContain('TEST%20Client%20Family');
    // Overview never exposes secrets, client secrets or owner IDs.
    const ov = await api(env, owner, 'GET', '/api/payments');
    const text = JSON.stringify(ov.body);
    expect(text).not.toContain(co.body.clientSecret);
    expect(text).not.toContain('_secret_');
    expect(text).not.toContain(FAKE_TEST_KEYS.STRIPE_TEST_SECRET_KEY);
    expect(text).not.toContain(owner.tenantId);
    expect(text).not.toContain(owner.userId);
    expect(text).not.toContain('cs_test_');
  });

  it('reuses a valid open session instead of creating another', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    const a = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    const b = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(b.status).toBe(200);
    expect(b.body.sessionId).toBe(a.body.sessionId);
    expect(b.body.reused).toBe(true);
    expect(fake.createCalls()).toHaveLength(1);
  });

  it('reuses the same idempotency key after a lost response (no duplicate session)', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    fake.failNext = 'network_after_execute';
    const lost = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(lost.status).toBe(503);
    expect(lost.body.error.code).toBe('provider_unreachable');
    expect(lost.body.error.retryable).toBe(true);
    env.clock.advance(30_000);
    const retry = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(retry.status).toBe(200);
    const creates = fake.createCalls();
    expect(creates).toHaveLength(2);
    expect(creates[1].idempotencyKey).toBe(creates[0].idempotencyKey);
    expect(creates[1].body.toString()).toBe(creates[0].body.toString());
    expect(fake.sessions.size).toBe(1);
  });

  it('reuses the attempt after a network failure before execution', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    fake.failNext = 'network';
    expect((await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {})).status).toBe(503);
    expect(fake.sessions.size).toBe(0);
    const ok = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(ok.status).toBe(200);
    const creates = fake.createCalls();
    expect(creates[1].idempotencyKey).toBe(creates[0].idempotencyKey);
    expect(fake.sessions.size).toBe(1);
  });

  it('a definitive provider rejection starts a fresh attempt next time', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    fake.failNext = { status: 400, error: { type: 'invalid_request_error', code: 'parameter_invalid_integer', message: 'raw provider detail should not leak' } };
    const bad = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(bad.status).toBe(502);
    expect(bad.body.error.code).toBe('provider_rejected');
    expect(JSON.stringify(bad.body)).not.toContain('raw provider detail');
    const ok = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(ok.status).toBe(200);
    const creates = fake.createCalls();
    expect(creates[1].idempotencyKey).not.toBe(creates[0].idempotencyKey);
  });

  it('serializes concurrent checkout creation with a lease', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    let release!: () => void;
    fake.gate = new Promise<void>((r) => (release = r));
    const first = api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    await new Promise((r) => setTimeout(r, 30));
    const second = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('busy');
    release();
    fake.gate = null;
    expect((await first).status).toBe(200);
    expect(fake.createCalls()).toHaveLength(1);
    // Lease released: a later call reuses the open session.
    const third = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(third.status).toBe(200);
    expect(third.body.reused).toBe(true);
  });

  it('renews an expired session with a new controlled attempt', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    const a = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    fake.expire(a.body.sessionId);
    env.clock.advance(61 * 60_000);
    const refreshed = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(refreshed.body.request.status).toBe('expired');
    expect(refreshed.body.request.canCheckout).toBe(true);
    const b = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(b.status).toBe(200);
    expect(b.body.sessionId).not.toBe(a.body.sessionId);
    const creates = fake.createCalls();
    expect(creates).toHaveLength(2);
    expect(creates[1].idempotencyKey).not.toBe(creates[0].idempotencyKey);
    expect(creates[1].body.get('metadata[fieldline_attempt]')).toBe('2');
  });

  it('refuses to open a second checkout for a session created with a different key', async () => {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    env.ctx.config.stripe.secretKey = 'sk_test_FAKE0ROTATED0KEY0mock0only00';
    const calls = fake.calls.length;
    const co = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(co.status).toBe(409);
    expect(co.body.error.code).toBe('key_mismatch');
    const rf = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(rf.status).toBe(409);
    expect(fake.calls.length).toBe(calls);
  });
});

describe('payments: reconciliation (mock provider)', () => {
  async function withSession() {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    const co = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    return { env, fake, owner, req, sessionId: co.body.sessionId as string };
  }

  it('keeps a completed-but-unsettled ACH payment processing until the intent succeeds', async () => {
    const { env, fake, owner, req, sessionId } = await withSession();
    const { piId } = fake.complete(sessionId, { piStatus: 'processing', method: 'us_bank_account' });
    let r = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(r.body.request.status).toBe('processing');
    expect(r.body.request.paidAt).toBeNull();
    expect(r.body.request.pending).toBe(true);
    expect(r.body.request.method).toBe('ACH bank account ending 6789');
    const co = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(co.status).toBe(409);
    expect(co.body.error.code).toBe('not_payable');
    expect((await api(env, owner, 'GET', `/api/payments/${req.id}/receipt.txt`)).status).toBe(409);
    fake.setIntent(piId, { status: 'succeeded' });
    r = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(r.body.request.status).toBe('paid');
    expect(r.body.request.paidAt).toBeTruthy();
    const receipt = await api(env, owner, 'GET', `/api/payments/${req.id}/receipt.txt`);
    expect(receipt.status).toBe(200);
    expect(receipt.headers.get('content-type')).toMatch(/text\/plain/);
    expect(receipt.body).toContain('TEST RECEIPT');
    expect(receipt.body).toContain('No real money moved');
    expect(receipt.body).toContain('Not posted to QuickBooks');
    expect(receipt.body).toContain(req.reference);
    const ov = await api(env, owner, 'GET', '/api/payments');
    expect(ov.body.totals.paidCents).toBe(req.amountCents);
  });

  it('a completed session alone is never treated as paid', async () => {
    const { env, fake, owner, req, sessionId } = await withSession();
    const s = fake.sessions.get(sessionId)!;
    s.status = 'complete';
    s.payment_status = 'unpaid';
    const r = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(r.body.request.status).toBe('processing');
    expect(r.body.request.paidAt).toBeNull();
  });

  it('marks a card payment paid only with a matching succeeded intent', async () => {
    const { env, fake, owner, req, sessionId } = await withSession();
    const { piId } = fake.complete(sessionId, { piStatus: 'succeeded', method: 'card', amount: req.amountCents + 1 });
    const bad = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(bad.status).toBe(502);
    expect(bad.body.error.code).toBe('provider_mismatch');
    const ov = await api(env, owner, 'GET', '/api/payments');
    expect(ov.body.requests[0].status).toBe('ready');
    expect(ov.body.requests[0].paidAt).toBeNull();
    fake.setIntent(piId, { amount: req.amountCents });
    const good = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(good.body.request.status).toBe('paid');
    expect(good.body.request.method).toBe('Visa card ending 4242');
  });

  it('wrong currency, metadata or live mode cannot overwrite a recorded receipt', async () => {
    const { env, fake, owner, req, sessionId } = await withSession();
    const { piId } = fake.complete(sessionId, { piStatus: 'succeeded' });
    const ok = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(ok.body.request.status).toBe('paid');
    const paidAt = ok.body.request.paidAt;
    const tamper: [string, () => void, () => void][] = [
      ['currency', () => fake.setIntent(piId, { currency: 'eur' }), () => fake.setIntent(piId, { currency: 'usd' })],
      ['metadata', () => fake.setIntent(piId, { metadata: { fieldline_request_id: 'pay_other', fieldline_reference: req.reference } }), () => fake.setIntent(piId, { metadata: { ...fake.sessions.get(sessionId)!.metadata } })],
      ['livemode', () => (fake.sessions.get(sessionId)!.livemode = true), () => (fake.sessions.get(sessionId)!.livemode = false)],
      ['session amount', () => (fake.sessions.get(sessionId)!.amount_total = 1), () => (fake.sessions.get(sessionId)!.amount_total = req.amountCents)],
    ];
    for (const [, apply, undo] of tamper) {
      apply();
      // Even a provider-side "refund" alongside tampered identity must not be recorded.
      fake.setCharge(fake.intents.get(piId)!.latest_charge, { refunded: true, amount_refunded: req.amountCents });
      env.clock.advance(1000);
      const r = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
      expect(r.status).toBe(502);
      const ov = await api(env, owner, 'GET', '/api/payments');
      expect(ov.body.requests[0].status).toBe('paid');
      expect(ov.body.requests[0].paidAt).toBe(paidAt);
      fake.setCharge(fake.intents.get(piId)!.latest_charge, { refunded: false, amount_refunded: 0 });
      undo();
    }
  });

  it('reflects refunds and disputes and blocks new checkouts for them', async () => {
    const { env, fake, owner, req, sessionId } = await withSession();
    const { chargeId } = fake.complete(sessionId, { piStatus: 'succeeded' });
    fake.setCharge(chargeId, { refunded: true, amount_refunded: req.amountCents });
    let r = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(r.body.request.status).toBe('refunded');
    expect((await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {})).status).toBe(409);
    fake.setCharge(chargeId, { refunded: false, amount_refunded: 0, disputed: true });
    r = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(r.body.request.status).toBe('disputed');
    expect((await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {})).status).toBe(409);
  });

  it('allows a new attempt after a failed ACH debit', async () => {
    const { env, fake, owner, req, sessionId } = await withSession();
    const { piId } = fake.complete(sessionId, { piStatus: 'processing', method: 'us_bank_account' });
    await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    fake.setIntent(piId, { status: 'requires_payment_method', last_payment_error: { code: 'insufficient_funds', type: 'card_error' } });
    const r = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(r.body.request.status).toBe('failed');
    expect(r.body.request.canCheckout).toBe(true);
    const co = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    expect(co.status).toBe(200);
    expect(co.body.sessionId).not.toBe(sessionId);
  });
});

describe('payments: microdeposit verification (mock provider)', () => {
  async function awaitingVerification(type: 'amounts' | 'descriptor_code') {
    const { env, fake } = await setup();
    const owner = await makeOwner(env);
    const { projectId } = await acceptedProject(env, owner);
    const req = await newRequest(env, owner, projectId);
    const co = await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {});
    const { piId } = fake.complete(co.body.sessionId, {
      piStatus: 'requires_action',
      method: 'us_bank_account',
      microdeposits: type === 'amounts' ? { type, amounts: [32, 45] } : { type, code: 'SM11AA' },
    });
    const r = await api(env, owner, 'POST', `/api/payments/${req.id}/refresh`, {});
    expect(r.body.request.status).toBe('verification_required');
    expect(r.body.request.verification.type).toBe(type);
    return { env, fake, owner, req, piId };
  }

  it('validates input and the expected microdeposit type', async () => {
    const { env, fake, owner, req } = await awaitingVerification('descriptor_code');
    expect((await api(env, owner, 'POST', `/api/payments/${req.id}/checkout`, {})).status).toBe(409);
    for (const body of [{ descriptorCode: 'XX1234' }, { descriptorCode: 'SM12' }, { amounts: [0, 45] }, { amounts: [32, 100] }, { amounts: [32] }, { descriptorCode: 'SM11AA', amounts: [1, 2] }, {}]) {
      const r = await api(env, owner, 'POST', `/api/payments/${req.id}/verify`, body);
      expect(r.status).toBe(422);
    }
    const before = fake.calls.filter((c) => c.path.endsWith('/verify_microdeposits')).length;
    const wrongType = await api(env, owner, 'POST', `/api/payments/${req.id}/verify`, { amounts: [32, 45] });
    expect(wrongType.status).toBe(422);
    expect(wrongType.body.error.message).toMatch(/code/);
    expect(fake.calls.filter((c) => c.path.endsWith('/verify_microdeposits')).length).toBe(before);
  });

  it('verifies a descriptor code, retries idempotently, and reconciles to processing (not paid)', async () => {
    const { env, fake, owner, req } = await awaitingVerification('descriptor_code');
    const wrong1 = await api(env, owner, 'POST', `/api/payments/${req.id}/verify`, { descriptorCode: 'SM99ZZ' });
    expect(wrong1.status).toBe(422);
    expect(wrong1.body.error.message).toMatch(/10 attempts/);
    const wrong2 = await api(env, owner, 'POST', `/api/payments/${req.id}/verify`, { descriptorCode: 'sm99zz' });
    expect(wrong2.status).toBe(422);
    const verifyCalls = fake.calls.filter((c) => c.path.endsWith('/verify_microdeposits'));
    expect(verifyCalls[1].idempotencyKey).toBe(verifyCalls[0].idempotencyKey);
    let ov = await api(env, owner, 'GET', '/api/payments');
    expect(ov.body.requests[0].status).toBe('verification_required');
    const ok = await api(env, owner, 'POST', `/api/payments/${req.id}/verify`, { descriptorCode: 'sm11aa' });
    expect(ok.status).toBe(200);
    expect(ok.body.request.status).toBe('processing');
    expect(ok.body.request.paidAt).toBeNull();
    ov = await api(env, owner, 'GET', '/api/payments');
    expect(ov.body.requests[0].status).toBe('processing');
    expect((await api(env, owner, 'POST', `/api/payments/${req.id}/verify`, { descriptorCode: 'SM11AA' })).status).toBe(409);
  });

  it('verifies amounts and serializes concurrent verification', async () => {
    const { env, fake, owner, req, piId } = await awaitingVerification('amounts');
    const other = await makeOwner(env);
    expect((await api(env, other, 'POST', `/api/payments/${req.id}/verify`, { amounts: [32, 45] })).status).toBe(404);
    // Hold a verification lease by blocking the provider's PaymentIntent read.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const original = fake.fetch;
    let blocked = false;
    env.ctx.providers!.stripeFetch = async (input, init) => {
      if (!blocked && String(input).includes(`/v1/payment_intents/${piId}`) && (init?.method ?? 'GET') === 'GET') {
        blocked = true;
        await gate;
      }
      return original(input, init);
    };
    const first = api(env, owner, 'POST', `/api/payments/${req.id}/verify`, { amounts: [32, 45] });
    await new Promise((r) => setTimeout(r, 30));
    const second = await api(env, owner, 'POST', `/api/payments/${req.id}/verify`, { amounts: [32, 45] });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('busy');
    release();
    const done = await first;
    expect(done.status).toBe(200);
    expect(done.body.request.status).toBe('processing');
  });
});
