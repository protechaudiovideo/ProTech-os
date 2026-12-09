import { z } from 'zod';
import { DEMO_PAYMENT, LIMITS, type PaymentStatus } from '@shared/proposals/constants';
import { canonicalMilestoneId } from '@shared/proposals/schemas';
import type { AppContext, Principal } from '../../context';
import { tx } from '../../db';
import { AppError, busy, conflict, invalid, notFound, providerError, rateLimited } from '../../http/errors';
import { newId, randomToken, sha256Hex } from '../../ids';
import { canonicalJson } from '@shared/proposals/document';
import { getProject, listProjects, nextNumber } from '../repo';
import { stripeSetup, type StripeSetup } from './config';
import { classifyStripeError, createStripeGateway, type GatewayPaymentIntent, type GatewaySession, type StripeGateway } from './gateway';
import { deriveState, PAYABLE_STATUSES, PENDING_STATUSES, verifyProviderObjects } from './status';

/**
 * Stripe TEST-mode milestone payments.
 *
 * Invariants:
 * - Amounts come only from the accepted project's original payment schedule (server-side).
 * - One request per tenant + project + canonical milestone (install ≡ installation).
 * - Attempt identity/idempotency key is persisted BEFORE any provider call; an unknown
 *   network outcome reuses the same key, so Stripe never creates a duplicate session.
 * - A DB lease serializes competing checkout/verification work on one request.
 * - "paid" is recorded only from a verified, matching PaymentIntent with status succeeded.
 */

export const CHECKOUT_LEASE_MS = 60_000;
export const SESSION_TTL_SECONDS = 3_600;
/** A pending attempt whose outcome is unknown is retried with the same key for this long. */
export const PENDING_ATTEMPT_REUSE_MS = 20 * 60_000;
/** An open session is reused only when it has at least this much time left. */
const SESSION_REUSE_MARGIN_MS = 5 * 60_000;

interface PaymentRow {
  id: string;
  tenant_id: string;
  reference: string;
  project_id: string;
  project_name: string;
  client_name: string;
  milestone_key: string;
  milestone_label: string;
  milestone_due: string;
  basis_points: number | null;
  title: string;
  amount_cents: number;
  status: PaymentStatus;
  method: string;
  is_demo: number;
  created_at: string;
  checked_at: string | null;
  paid_at: string | null;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_key_hash: string | null;
  session_expires_at: string | null;
  attempt_number: number;
  attempt_started_at: string | null;
  attempt_idempotency_key: string | null;
  attempt_state: 'pending' | 'created' | 'failed' | null;
  attempt_expires_at: string | null;
  lock_id: string | null;
  lock_expires_at: string | null;
  lock_purpose: string | null;
  verification: string | null;
  last_error: string | null;
  provider_status: string | null;
  updated_at: string;
}

export interface PaymentVerificationView {
  type: 'amounts' | 'descriptor_code' | null;
  arrivalDate: string | null;
  hostedVerificationUrl: string | null;
}

/** Sanitized request view: no tenant/owner IDs, no Stripe secrets, client secrets or raw provider objects. */
export interface PaymentRequestView {
  id: string;
  reference: string;
  projectId: string;
  projectName: string;
  clientName: string;
  milestone: string;
  milestoneLabel: string;
  milestoneDue: string;
  basisPoints: number | null;
  title: string;
  amountCents: number;
  status: PaymentStatus;
  method: string;
  isDemo: boolean;
  createdAt: string;
  checkedAt: string | null;
  paidAt: string | null;
  sessionExpiresAt: string | null;
  hasSession: boolean;
  attemptNumber: number;
  verification: PaymentVerificationView | null;
  canCheckout: boolean;
  pending: boolean;
  busy: boolean;
  lastError: string | null;
}

const ERROR_MESSAGES: Record<string, string> = {
  network_unknown: 'Stripe did not confirm the last request. Retrying reuses the same attempt, so no duplicate checkout is created.',
  stripe_auth: 'Stripe rejected the configured test key. Check STRIPE_TEST_SECRET_KEY.',
  provider_rejected: 'Stripe rejected the last checkout request. Review the Stripe test configuration and try again.',
  provider_mismatch: 'Stripe returned data that does not match this request (amount, currency, metadata or test mode). Nothing was recorded.',
  key_mismatch: 'This checkout was created with a different Stripe key. Fieldline will not reuse or reconcile it with the current key.',
  verification_failed: 'The last bank verification attempt did not match.',
  rate_limited: 'Stripe rate-limited the last request. Wait a moment and try again.',
};

function view(row: PaymentRow, configured: boolean, nowIso: string): PaymentRequestView {
  const lockActive = !!row.lock_id && !!row.lock_expires_at && row.lock_expires_at > nowIso;
  let verification: PaymentVerificationView | null = null;
  if (row.status === 'verification_required' && row.verification) {
    try {
      verification = JSON.parse(row.verification) as PaymentVerificationView;
    } catch {
      verification = null;
    }
  }
  const errCode = row.last_error?.split(':')[0] ?? null;
  return {
    id: row.id,
    reference: row.reference,
    projectId: row.project_id,
    projectName: row.project_name,
    clientName: row.client_name,
    milestone: row.milestone_key,
    milestoneLabel: row.milestone_label,
    milestoneDue: row.milestone_due,
    basisPoints: row.basis_points,
    title: row.title,
    amountCents: row.amount_cents,
    status: row.status,
    method: row.method,
    isDemo: row.is_demo === 1,
    createdAt: row.created_at,
    checkedAt: row.checked_at,
    paidAt: row.paid_at,
    sessionExpiresAt: row.session_expires_at,
    hasSession: !!row.stripe_session_id,
    attemptNumber: row.attempt_number,
    verification,
    canCheckout: configured && PAYABLE_STATUSES.includes(row.status),
    pending: PENDING_STATUSES.includes(row.status),
    busy: lockActive,
    lastError: errCode ? ERROR_MESSAGES[errCode] ?? 'The last provider request failed.' : null,
  };
}

async function getRow(ctx: AppContext, tenantId: string, id: string): Promise<PaymentRow> {
  const row = await ctx.db.prepare('SELECT * FROM payment_requests WHERE tenant_id = ? AND id = ?').get(tenantId, id) as PaymentRow | undefined;
  if (!row) throw notFound('Payment request');
  return row;
}

async function update(ctx: AppContext, row: PaymentRow, fields: Partial<PaymentRow>) {
  const now = ctx.clock.now().toISOString();
  const entries = Object.entries({ ...fields, updated_at: now });
  await ctx.db.prepare(`UPDATE payment_requests SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE tenant_id = ? AND id = ?`).run(...entries.map(([, v]) => v as unknown), row.tenant_id, row.id);
}

function gatewayFor(ctx: AppContext, setup: StripeSetup): StripeGateway {
  return createStripeGateway(setup.secretKey!, ctx.providers?.stripeFetch ?? ctx.fetch);
}

function requireConfigured(ctx: AppContext): StripeSetup {
  const setup = stripeSetup(ctx.config);
  if (!setup.configured) {
    throw new AppError(503, 'stripe_setup_required', `Stripe TEST payments are not configured: ${setup.issues.join(' ')}`, { retryable: false });
  }
  return setup;
}

// ---------------------------------------------------------------------------
// Leases
// ---------------------------------------------------------------------------
async function acquireLease(ctx: AppContext, row: PaymentRow, purpose: 'checkout' | 'verify'): Promise<string> {
  const lockId = newId('lk');
  const now = ctx.clock.now();
  const res = await ctx.db
    .prepare(
      `UPDATE payment_requests SET lock_id = ?, lock_expires_at = ?, lock_purpose = ?
       WHERE tenant_id = ? AND id = ? AND (lock_id IS NULL OR lock_expires_at IS NULL OR lock_expires_at <= ?)`,
    )
    .run(lockId, new Date(now.getTime() + CHECKOUT_LEASE_MS).toISOString(), purpose, row.tenant_id, row.id, now.toISOString());
  if (res.changes === 0) {
    throw busy('Another checkout or bank verification for this payment request is already in progress. Wait a moment, then refresh.');
  }
  return lockId;
}

async function releaseLease(ctx: AppContext, row: PaymentRow, lockId: string) {
  await ctx.db.prepare('UPDATE payment_requests SET lock_id = NULL, lock_expires_at = NULL, lock_purpose = NULL WHERE tenant_id = ? AND id = ? AND lock_id = ?').run(row.tenant_id, row.id, lockId);
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
export interface PayableMilestone {
  milestone: string;
  label: string;
  due: string;
  basisPoints: number;
  amountCents: number;
  payable: boolean;
  reason: string | null;
  requestId: string | null;
  requestStatus: PaymentStatus | null;
}

export async function paymentsOverview(ctx: AppContext, principal: Principal) {
  const setup = stripeSetup(ctx.config);
  const nowIso = ctx.clock.now().toISOString();
  const rows = await ctx.db.prepare('SELECT * FROM payment_requests WHERE tenant_id = ? ORDER BY created_at DESC, id').all(principal.tenantId) as PaymentRow[];
  const requests = rows.map((r) => view(r, setup.configured, nowIso));
  const byKey = new Map(rows.map((r) => [`${r.project_id}|${r.milestone_key}`, r]));
  const projects = (await listProjects(ctx.db, principal.tenantId)).map((p) => ({
    id: p.id,
    number: p.number,
    name: p.name,
    clientName: p.accepted.client.name,
    status: p.status,
    contractCents: p.contractCents,
    baseContractCents: p.baseContractCents,
    milestones: p.paymentSchedule.map((m): PayableMilestone => {
      const key = canonicalMilestoneId(m.id);
      const existing = byKey.get(`${p.id}|${key}`);
      const reason = amountProblem(m.amountCents);
      return {
        milestone: key,
        label: m.label,
        due: m.due,
        basisPoints: m.basisPoints,
        amountCents: m.amountCents,
        payable: !reason,
        reason,
        requestId: existing?.id ?? null,
        requestStatus: existing?.status ?? null,
      };
    }),
  }));
  const sum = (statuses: PaymentStatus[]) => rows.filter((r) => statuses.includes(r.status)).reduce((s, r) => s + r.amount_cents, 0);
  const demo = byKey.get(`${DEMO_PAYMENT.projectId}|${DEMO_PAYMENT.milestone}`);
  return {
    configured: setup.configured,
    testMode: true as const,
    setupIssues: setup.issues,
    liveKeyRejected: setup.liveKeyRejected,
    publishableKey: setup.publishableKey,
    limits: { minCents: LIMITS.paymentMinCents, maxCents: LIMITS.paymentMaxCents, requestsPerOwner: LIMITS.paymentRequestsPerOwner },
    totals: {
      count: rows.length,
      requestedCents: rows.reduce((s, r) => s + r.amount_cents, 0),
      processingCents: sum(['processing', 'verification_required']),
      paidCents: sum(['paid']),
    },
    requests,
    projects,
    demo: { projectId: DEMO_PAYMENT.projectId, milestone: DEMO_PAYMENT.milestone, amountCents: DEMO_PAYMENT.amountCents, requestId: demo?.id ?? null },
  };
}

function amountProblem(amountCents: number): string | null {
  if (amountCents <= 0) return 'This milestone has no payable amount.';
  if (amountCents < LIMITS.paymentMinCents) return `Payments must be at least $${(LIMITS.paymentMinCents / 100).toFixed(2)}.`;
  if (amountCents > LIMITS.paymentMaxCents) return `TEST payments are limited to $${(LIMITS.paymentMaxCents / 100).toLocaleString('en-US')} per request.`;
  return null;
}

// ---------------------------------------------------------------------------
// Create / reuse a request
// ---------------------------------------------------------------------------
export const createRequestSchema = z.object({
  projectId: z.string().min(1).max(100),
  milestone: z.string().min(1).max(LIMITS.milestoneIdMax).regex(/^[A-Za-z0-9_-]+$/, 'Milestone IDs use letters, numbers, underscore and dash'),
});

export function createPaymentRequest(ctx: AppContext, principal: Principal, input: z.infer<typeof createRequestSchema>) {
  const setup = stripeSetup(ctx.config);
  const key = canonicalMilestoneId(input.milestone);
  const isDemo = input.projectId === DEMO_PAYMENT.projectId;
  return tx(ctx.db, async () => {
    const now = ctx.clock.now().toISOString();
    let fields: { projectName: string; clientName: string; label: string; due: string; bps: number | null; title: string; amount: number };
    if (isDemo) {
      if (key !== DEMO_PAYMENT.milestone) throw invalid('The TEST example only supports the "demo" milestone.');
      fields = {
        projectName: 'TEST $80,000 example (fictional)',
        clientName: 'Fictional TEST client',
        label: 'TEST large-payment example',
        due: 'Fictional example — no project or contract',
        bps: null,
        title: 'Fictional $80,000 TEST payment',
        amount: DEMO_PAYMENT.amountCents,
      };
    } else {
      if (key === DEMO_PAYMENT.milestone) throw invalid('"demo" is reserved for the fictional TEST example and cannot be used with a real project.');
      const project = await getProject(ctx.db, principal.tenantId, input.projectId);
      if (!project) throw notFound('Project');
      const m = project.paymentSchedule.find((s) => canonicalMilestoneId(s.id) === key);
      if (!m) throw notFound('Milestone');
      const problem = amountProblem(m.amountCents);
      if (problem) throw invalid(problem);
      fields = {
        projectName: `${project.number} · ${project.name}`,
        clientName: project.accepted.client.name,
        label: m.label,
        due: m.due,
        bps: m.basisPoints,
        title: `${project.number} — ${m.label}`,
        amount: m.amountCents,
      };
    }
    const existing = await ctx.db
      .prepare('SELECT * FROM payment_requests WHERE tenant_id = ? AND project_id = ? AND milestone_key = ?')
      .get(principal.tenantId, input.projectId, key) as PaymentRow | undefined;
    if (existing) return { request: view(existing, setup.configured, now), created: false };
    const count = (await ctx.db.prepare('SELECT COUNT(*) AS n FROM payment_requests WHERE tenant_id = ?').get(principal.tenantId) as { n: number }).n;
    if (count >= LIMITS.paymentRequestsPerOwner) throw invalid(`You have reached the limit of ${LIMITS.paymentRequestsPerOwner} payment requests.`);
    const id = newId('pay');
    const reference = `PAY-${await nextNumber(ctx.db, principal.tenantId, 'next_payment_number')}`;
    await ctx.db
      .prepare(
        `INSERT INTO payment_requests (id, tenant_id, reference, project_id, project_name, client_name, milestone_key, milestone_label, milestone_due,
           basis_points, title, amount_cents, status, method, is_demo, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'ready','',?,?,?)`,
      )
      .run(id, principal.tenantId, reference, input.projectId, fields.projectName, fields.clientName, key, fields.label, fields.due, fields.bps, fields.title, fields.amount, isDemo ? 1 : 0, now, now);
    ctx.log.info('payments.request_created', { requestId: id, reference, demo: isDemo });
    return { request: view(await getRow(ctx, principal.tenantId, id), setup.configured, now), created: true };
  });
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------
function notPayableMessage(status: PaymentStatus): string {
  switch (status) {
    case 'processing':
      return 'This payment is processing (ACH debits can take several business days). A second checkout is not allowed.';
    case 'verification_required':
      return 'This payment is waiting for bank microdeposit verification. Verify the deposits instead of starting another checkout.';
    case 'paid':
      return 'This request is already paid (TEST).';
    case 'refunded':
      return 'This payment was refunded. Fieldline does not start new checkouts for refunded requests.';
    case 'disputed':
      return 'This payment is disputed. Fieldline does not start new checkouts for disputed requests.';
    default:
      return 'This request cannot be paid right now.';
  }
}

function tenantTag(tenantId: string) {
  return sha256Hex(`tenant:${tenantId}`).slice(0, 16);
}

function sessionMetadata(row: PaymentRow, attempt: number): Record<string, string> {
  return {
    fieldline_request_id: row.id,
    fieldline_reference: row.reference,
    fieldline_tenant: tenantTag(row.tenant_id),
    fieldline_env: 'test',
    fieldline_attempt: String(attempt),
  };
}

function piOf(session: GatewaySession): GatewayPaymentIntent | null {
  return session.payment_intent && typeof session.payment_intent === 'object' ? session.payment_intent : null;
}

function piIdOf(session: GatewaySession): string | null {
  if (!session.payment_intent) return null;
  return typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent.id;
}

async function providerFailure(ctx: AppContext, row: PaymentRow, err: unknown, attemptPending: boolean): Promise<AppError> {
  const c = classifyStripeError(err);
  ctx.log.warn('payments.provider_error', { requestId: row.id, kind: c.kind, code: c.code, status: c.status });
  if (c.kind === 'unknown') {
    await update(ctx, row, { last_error: 'network_unknown' });
    return providerError(
      attemptPending
        ? 'Stripe did not confirm whether the request succeeded. Try again — Fieldline will reuse the same attempt, so no duplicate checkout is created.'
        : 'Stripe could not be reached. Try again in a moment.',
      'provider_unreachable',
      503,
      true,
    );
  }
  if (c.kind === 'rate_limit') {
    await update(ctx, row, { last_error: 'rate_limited' });
    return rateLimited('Stripe is rate-limiting requests. Wait a moment and try again.');
  }
  if (c.kind === 'auth') {
    await update(ctx, row, { last_error: 'stripe_auth', ...(attemptPending ? { attempt_state: 'failed' as const } : {}) });
    return providerError('Stripe rejected the configured test key. Check STRIPE_TEST_SECRET_KEY and restart Fieldline.', 'stripe_auth_failed', 502, false);
  }
  await update(ctx, row, { last_error: `provider_rejected:${(c.code ?? '').slice(0, 60)}`, ...(attemptPending ? { attempt_state: 'failed' as const } : {}) });
  return providerError(`Stripe rejected the request${c.code ? ` (${c.code})` : ''}. Nothing was charged.`, 'provider_rejected', 502, false);
}

/** Applies a verified provider state to the request. Returns the refreshed row. */
async function applyState(ctx: AppContext, row: PaymentRow, session: GatewaySession, pi: GatewayPaymentIntent | null): Promise<PaymentRow> {
  const state = deriveState(session, pi);
  const now = ctx.clock.now().toISOString();
  const fields: Partial<PaymentRow> = {
    status: state.status,
    method: state.method || row.method,
    provider_status: state.providerStatus,
    checked_at: now,
    verification: state.verification ? JSON.stringify(state.verification) : null,
    last_error: null,
    session_expires_at: new Date(session.expires_at * 1000).toISOString(),
  };
  const piId = pi?.id ?? piIdOf(session);
  if (piId && !row.stripe_payment_intent_id) fields.stripe_payment_intent_id = piId;
  if (state.status === 'paid' && !row.paid_at) fields.paid_at = now;
  await update(ctx, row, fields);
  if (state.status !== row.status) ctx.log.info('payments.status', { requestId: row.id, from: row.status, to: state.status });
  return getRow(ctx, row.tenant_id, row.id);
}

function expectedIdentity(row: PaymentRow, sessionId: string | null) {
  return { requestId: row.id, reference: row.reference, amountCents: row.amount_cents, sessionId, paymentIntentId: row.stripe_payment_intent_id };
}

async function loadVerifiedSession(ctx: AppContext, gateway: StripeGateway, row: PaymentRow): Promise<{ session: GatewaySession; pi: GatewayPaymentIntent | null }> {
  const session = await gateway.retrieveSession(row.stripe_session_id!);
  let pi = piOf(session);
  const piId = piIdOf(session);
  if (!pi && piId) pi = await gateway.retrievePaymentIntent(piId);
  const problems = verifyProviderObjects(expectedIdentity(row, row.stripe_session_id), session, pi);
  if (problems.length) {
    await update(ctx, row, { last_error: `provider_mismatch:${problems.join(',').slice(0, 200)}` });
    ctx.log.warn('payments.provider_mismatch', { requestId: row.id, problems });
    throw providerError('Stripe returned data that does not match this payment request (amount, currency, metadata or test mode). Nothing was recorded.', 'provider_mismatch', 502, false);
  }
  return { session, pi };
}

export async function startCheckout(ctx: AppContext, principal: Principal, id: string) {
  const setup = requireConfigured(ctx);
  let row = await getRow(ctx, principal.tenantId, id);
  if (!PAYABLE_STATUSES.includes(row.status)) throw conflict(notPayableMessage(row.status), 'not_payable');
  const lockId = await acquireLease(ctx, row, 'checkout');
  try {
    const gateway = gatewayFor(ctx, setup);
    const now = ctx.clock.now();
    row = await getRow(ctx, principal.tenantId, id);

    // 1) Reconcile any existing session before starting another one, and reuse it while it is open.
    if (row.stripe_session_id && row.attempt_state === 'created') {
      if (row.stripe_key_hash !== setup.keyHash) {
        // The session belongs to a different Stripe key/account. Fieldline cannot see whether it was paid,
        // so it refuses to open a second checkout that could double-charge.
        await update(ctx, row, { last_error: 'key_mismatch' });
        throw conflict(
          'This request already has a checkout created with a different Stripe key. Restore the original test key to reconcile it; Fieldline will not start a second checkout that could double-charge.',
          'key_mismatch',
        );
      }
      let loaded: { session: GatewaySession; pi: GatewayPaymentIntent | null };
      try {
        loaded = await loadVerifiedSession(ctx, gateway, row);
      } catch (e) {
        if (e instanceof AppError) throw e;
        throw await providerFailure(ctx, row, e, false);
      }
      if (loaded.session.status === 'open' && new Date(loaded.session.expires_at * 1000).getTime() - now.getTime() > SESSION_REUSE_MARGIN_MS) {
        if (!loaded.session.client_secret) throw providerError('Stripe did not return a checkout client secret.', 'provider_incomplete', 502, true);
        await update(ctx, row, { checked_at: now.toISOString(), last_error: null });
        return { clientSecret: loaded.session.client_secret, sessionId: loaded.session.id, publishableKey: setup.publishableKey!, status: row.status, reused: true };
      }
      row = await applyState(ctx, row, loaded.session, loaded.pi);
      if (!PAYABLE_STATUSES.includes(row.status)) throw conflict(notPayableMessage(row.status), 'not_payable');
      if (loaded.session.status === 'open' || loaded.session.status === 'complete') {
        // An open session about to expire, or a completed session whose payment failed: never reuse it; start a new attempt.
      }
    }

    // 2) Persist the attempt identity BEFORE calling Stripe.
    let attempt = row.attempt_number;
    let idempotencyKey = row.attempt_idempotency_key;
    let expiresAtSec = row.attempt_expires_at ? Math.floor(new Date(row.attempt_expires_at).getTime() / 1000) : 0;
    const reusePending =
      row.attempt_state === 'pending' &&
      !!idempotencyKey &&
      !!row.attempt_started_at &&
      row.stripe_key_hash === setup.keyHash &&
      now.getTime() - new Date(row.attempt_started_at).getTime() < PENDING_ATTEMPT_REUSE_MS &&
      expiresAtSec * 1000 - now.getTime() > 30 * 60_000;
    if (!reusePending) {
      attempt = row.attempt_number + 1;
      idempotencyKey = `fieldline_${row.id}_attempt${attempt}_${randomToken(9)}`;
      expiresAtSec = Math.floor(now.getTime() / 1000) + SESSION_TTL_SECONDS;
      await update(ctx, row, {
        attempt_number: attempt,
        attempt_idempotency_key: idempotencyKey,
        attempt_started_at: now.toISOString(),
        attempt_state: 'pending',
        attempt_expires_at: new Date(expiresAtSec * 1000).toISOString(),
        stripe_key_hash: setup.keyHash,
      });
      row = await getRow(ctx, principal.tenantId, id);
    }

    // 3) Provider call (bounded timeout inside the gateway).
    let session: GatewaySession;
    try {
      session = await gateway.createCheckoutSession(
        {
          amountCents: row.amount_cents,
          reference: row.reference,
          productLabel: `TEST payment ${row.reference}${row.is_demo ? ' (fictional example)' : ''}`,
          returnUrl: `${ctx.config.baseUrl}/proposals/payments?request=${encodeURIComponent(row.id)}&session_id={CHECKOUT_SESSION_ID}`,
          expiresAt: expiresAtSec,
          metadata: sessionMetadata(row, attempt),
        },
        idempotencyKey!,
      );
    } catch (e) {
      throw await providerFailure(ctx, row, e, true);
    }
    const problems = verifyProviderObjects(expectedIdentity(row, null), session, null);
    if (problems.length || session.status !== 'open') {
      await update(ctx, row, { attempt_state: 'failed', last_error: `provider_mismatch:${problems.join(',') || `status ${session.status}`}`.slice(0, 220) });
      throw providerError('Stripe returned a checkout that does not match this payment request. Nothing was recorded.', 'provider_mismatch', 502, false);
    }
    if (!session.client_secret) {
      await update(ctx, row, { attempt_state: 'failed', last_error: 'provider_rejected:no_client_secret' });
      throw providerError('Stripe did not return a checkout client secret.', 'provider_incomplete', 502, true);
    }
    await update(ctx, row, {
      stripe_session_id: session.id,
      stripe_payment_intent_id: null,
      session_expires_at: new Date(session.expires_at * 1000).toISOString(),
      attempt_state: 'created',
      status: 'ready',
      verification: null,
      checked_at: now.toISOString(),
      provider_status: `session:${session.status}/${session.payment_status}`,
      last_error: null,
    });
    ctx.log.info('payments.checkout_created', { requestId: row.id, attempt, reusedPendingKey: reusePending });
    return { clientSecret: session.client_secret, sessionId: session.id, publishableKey: setup.publishableKey!, status: 'ready' as PaymentStatus, reused: false };
  } finally {
    await releaseLease(ctx, row, lockId);
  }
}

// ---------------------------------------------------------------------------
// Refresh / reconcile
// ---------------------------------------------------------------------------
export async function refreshPayment(ctx: AppContext, principal: Principal, id: string) {
  const setup = requireConfigured(ctx);
  let row = await getRow(ctx, principal.tenantId, id);
  const nowIso = ctx.clock.now().toISOString();
  if (!row.stripe_session_id || row.attempt_state === null) return { request: view(row, setup.configured, nowIso), checked: false };
  if (row.stripe_key_hash !== setup.keyHash) {
    await update(ctx, row, { last_error: 'key_mismatch' });
    throw conflict('This request was created with a different Stripe key, so Fieldline cannot reconcile it with the current key. Nothing was changed.', 'key_mismatch');
  }
  const gateway = gatewayFor(ctx, setup);
  let loaded: { session: GatewaySession; pi: GatewayPaymentIntent | null };
  try {
    loaded = await loadVerifiedSession(ctx, gateway, row);
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw await providerFailure(ctx, row, e, false);
  }
  row = await applyState(ctx, row, loaded.session, loaded.pi);
  return { request: view(row, setup.configured, ctx.clock.now().toISOString()), checked: true };
}

// ---------------------------------------------------------------------------
// Microdeposit verification
// ---------------------------------------------------------------------------
export const verifySchema = z.union([
  z.strictObject({
    descriptorCode: z
      .string()
      .trim()
      .transform((s) => s.toUpperCase())
      .pipe(z.string().regex(/^SM[A-Z0-9]{4}$/, 'The descriptor code is 6 characters and starts with SM (for example SM11AA).')),
  }),
  z.strictObject({
    amounts: z.tuple([z.int().min(1).max(99), z.int().min(1).max(99)], { error: 'Enter both deposit amounts in cents (1–99).' }),
  }),
]);

const VERIFY_ERRORS: Record<string, string> = {
  payment_method_microdeposit_verification_amounts_mismatch: 'Those amounts do not match the deposits. Check your bank statement and try again — Stripe allows only 3 attempts with amounts.',
  payment_method_microdeposit_verification_descriptor_code_mismatch: 'That code does not match. Stripe allows up to 10 attempts with a descriptor code.',
  payment_method_microdeposit_verification_attempts_exceeded: 'Stripe has locked verification after too many failed attempts. The payment cannot be completed with this bank account.',
  payment_method_microdeposit_verification_timeout: 'The 10-day verification window has expired. Start a new checkout to pay.',
  payment_method_microdeposit_verification_amounts_invalid: 'Enter the two deposit amounts in cents (for example 32 and 45).',
};

export async function verifyMicrodeposits(ctx: AppContext, principal: Principal, id: string, input: z.infer<typeof verifySchema>) {
  const setup = requireConfigured(ctx);
  let row = await getRow(ctx, principal.tenantId, id);
  if (row.status !== 'verification_required' || !row.stripe_payment_intent_id) {
    throw conflict('This payment is not waiting for bank microdeposit verification. Refresh its status.', 'verification_not_required');
  }
  if (row.stripe_key_hash !== setup.keyHash) throw conflict('This request was created with a different Stripe key. Nothing was changed.', 'key_mismatch');
  const lockId = await acquireLease(ctx, row, 'verify');
  try {
    const gateway = gatewayFor(ctx, setup);
    let pi: GatewayPaymentIntent;
    try {
      pi = await gateway.retrievePaymentIntent(row.stripe_payment_intent_id);
    } catch (e) {
      throw await providerFailure(ctx, row, e, false);
    }
    const problems: string[] = [];
    if (pi.id !== row.stripe_payment_intent_id) problems.push('payment intent ID');
    if (pi.livemode !== false) problems.push('test mode');
    if (pi.amount !== row.amount_cents || (pi.currency ?? '').toLowerCase() !== 'usd') problems.push('amount/currency');
    if (pi.metadata?.fieldline_request_id !== row.id || pi.metadata?.fieldline_reference !== row.reference) problems.push('metadata');
    if (problems.length) {
      await update(ctx, row, { last_error: `provider_mismatch:${problems.join(',')}` });
      throw providerError('Stripe returned a payment that does not match this request. Nothing was verified.', 'provider_mismatch', 502, false);
    }
    const next = pi.next_action?.type === 'verify_with_microdeposits' ? pi.next_action.verify_with_microdeposits : undefined;
    if (pi.status !== 'requires_action' || !next) {
      throw conflict('Stripe reports this payment no longer needs microdeposit verification. Refresh its status.', 'verification_not_required');
    }
    const params: { amounts: [number, number] } | { descriptor_code: string } = 'descriptorCode' in input ? { descriptor_code: input.descriptorCode } : { amounts: input.amounts };
    if (next.microdeposit_type === 'descriptor_code' && 'amounts' in params) {
      throw invalid('Stripe sent one deposit with a 6-character code starting with SM. Enter that code instead of amounts.');
    }
    if (next.microdeposit_type === 'amounts' && 'descriptor_code' in params) {
      throw invalid('Stripe sent two small deposits. Enter both amounts in cents instead of a code.');
    }
    // Same verified input → same idempotency key, so a transport retry is not counted as a new attempt.
    const idemKey = `fieldline_verify_${pi.id}_${sha256Hex(canonicalJson(params)).slice(0, 24)}`;
    try {
      await gateway.verifyMicrodeposits(pi.id, params, idemKey);
    } catch (e) {
      const c = classifyStripeError(e);
      if (c.kind === 'definitive') {
        await update(ctx, row, { last_error: 'verification_failed' });
        throw invalid(VERIFY_ERRORS[c.code ?? ''] ?? 'Stripe did not accept that verification. Check the values and try again; verification attempts are limited.');
      }
      throw await providerFailure(ctx, row, e, false);
    }
    ctx.log.info('payments.microdeposits_verified', { requestId: row.id });
    // Bank verification is not settlement: reconcile to the authoritative status.
    try {
      const loaded = await loadVerifiedSession(ctx, gateway, row);
      row = await applyState(ctx, row, loaded.session, loaded.pi);
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw await providerFailure(ctx, row, e, false);
    }
    return { request: view(row, setup.configured, ctx.clock.now().toISOString()), verified: true };
  } finally {
    await releaseLease(ctx, row, lockId);
  }
}

// ---------------------------------------------------------------------------
// TEST receipt
// ---------------------------------------------------------------------------
export async function paymentReceipt(ctx: AppContext, principal: Principal, id: string): Promise<{ filename: string; text: string }> {
  const row = await getRow(ctx, principal.tenantId, id);
  if (row.status !== 'paid') throw conflict('A TEST receipt is available only after Stripe confirms the payment succeeded.', 'not_paid');
  const money = `$${(row.amount_cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`;
  const lines = [
    '==============================================',
    '  TEST RECEIPT — STRIPE TEST MODE',
    '  No real money moved. Not posted to QuickBooks.',
    '==============================================',
    '',
    `Reference:        ${row.reference}`,
    `Project:          ${row.project_name}`,
    `Client:           ${row.client_name}`,
    `Milestone:        ${row.milestone_label}${row.milestone_due ? ` (${row.milestone_due})` : ''}`,
    `Amount:           ${money}`,
    `Method:           ${row.method || 'Not reported'}`,
    `Confirmed:        ${row.paid_at ?? 'n/a'} (UTC)`,
    `Last checked:     ${row.checked_at ?? 'n/a'} (UTC)`,
    `Generated:        ${ctx.clock.now().toISOString()} (UTC)`,
    '',
    'This document records a Stripe TEST-mode payment confirmed by Fieldline from a',
    'matching, successful test PaymentIntent. It is not a receipt for a real payment,',
    'it is not an invoice, and nothing was recorded in QuickBooks or any accounting system.',
    row.is_demo ? 'This was the fictional $80,000 TEST example and is not tied to any project.' : '',
  ].filter((l, i, a) => !(l === '' && i === a.length - 1));
  return { filename: `fieldline-TEST-receipt-${row.reference}.txt`, text: lines.join('\n') + '\n' };
}

