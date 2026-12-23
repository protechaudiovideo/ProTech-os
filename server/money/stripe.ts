// Stripe for client invoice payments (docs/features/payments.md PAY-020..PAY-026). Builds on the Fieldline gateway
// (server/proposals/services/payments/gateway.ts): the same pinned API version, no SDK auto-retries (every write
// carries our own idempotency key) and bounded requests.
//
// Modes:
//   off   no keys (or keys that do not belong together): pay pages show the invoice and direct the payer to the office.
//   test  sk_test_/pk_test_ keys: Stripe's sandbox; no real money moves.
//   live  Matching live keys, signed-in administrator approval and either the dedicated production
//         Stripe release with a webhook secret, or an existing deployment with outbound enabled.
// Card and bank numbers never reach ProTech OS: Stripe's own fields collect them; we keep brand/bank and last 4.
import Stripe from 'stripe';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { STRIPE_API_VERSION, STRIPE_TIMEOUT_MS } from '../proposals/services/payments/gateway';
import { getPaymentSettings } from './payment-settings';
import { fakeStripe } from './stripe-fake';

export interface PayBalanceTransaction { id: string; fee: number; net: number }
export interface PayCharge {
  id: string; amount: number; amount_refunded: number; refunded: boolean; disputed: boolean;
  balance_transaction: string | PayBalanceTransaction | null;
  payment_intent?: string | null;
}
export interface PayPaymentMethod {
  id?: string; type: string;
  card?: { brand?: string | null; last4?: string | null } | null;
  us_bank_account?: { bank_name?: string | null; last4?: string | null } | null;
}
export interface PayIntent {
  customer?: string | null;
  setup_future_usage?: string | null;
  id: string; object: string; livemode: boolean; status: string; amount: number; currency: string;
  metadata: Record<string, string> | null; client_secret: string | null;
  payment_method_types?: string[];
  payment_method?: string | PayPaymentMethod | null;
  latest_charge?: string | PayCharge | null;
  next_action?: { type: string; verify_with_microdeposits?: { hosted_verification_url?: string | null } | null } | null;
  last_payment_error?: { message?: string | null; code?: string | null; decline_code?: string | null } | null;
}
export interface PayRefund { id: string; status: string | null; amount: number; payment_intent: string | null }
export interface StripeEventLike { id: string; type: string; livemode: boolean; data: { object: Record<string, unknown> } }

export interface CreateIntentInput {
  saveFor?: string;
  amountCents: number;
  method: 'card' | 'ach';
  description: string;
  metadata: Record<string, string>;
}

export interface PayGateway {
  kind: 'stripe' | 'fake';
  createPaymentIntent(input: CreateIntentInput, idempotencyKey: string): Promise<PayIntent>;
  retrievePaymentIntent(id: string): Promise<PayIntent>;
  retrieveBalanceTransaction(id: string): Promise<PayBalanceTransaction>;
  createRefund(input: { paymentIntentId: string; amountCents: number; metadata: Record<string, string> }, idempotencyKey: string): Promise<PayRefund>;
}

export function createStripePayGateway(secretKey: string): PayGateway {
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION as Stripe.LatestApiVersion,
    maxNetworkRetries: 0,
    timeout: STRIPE_TIMEOUT_MS,
    telemetry: false,
    appInfo: { name: 'ProTech OS' },
  });
  return {
    kind: 'stripe',
    async createPaymentIntent(input, idempotencyKey) {
      const ach = input.method === 'ach';
      const pi = await stripe.paymentIntents.create({
        amount: input.amountCents,
        currency: 'usd',
        ...(input.saveFor ? {customer:input.saveFor, setup_future_usage:'off_session'} : {}),
        allowed_payment_method_types: [ach ? 'us_bank_account' : 'card'],
        // Bank payments: instant bank login (Financial Connections), with micro-deposits when the bank is not listed.
        ...(ach ? { payment_method_options: { us_bank_account: { verification_method: 'automatic', financial_connections: { permissions: ['payment_method'] } } } } : {}),
        description: input.description,
        metadata: input.metadata,
      }, { idempotencyKey });
      return pi as unknown as PayIntent;
    },
    async retrievePaymentIntent(id) {
      return (await stripe.paymentIntents.retrieve(id, { expand: ['payment_method', 'latest_charge', 'latest_charge.balance_transaction'] })) as unknown as PayIntent;
    },
    async retrieveBalanceTransaction(id) {
      const bt = await stripe.balanceTransactions.retrieve(id);
      return { id: bt.id, fee: bt.fee, net: bt.net };
    },
    async createRefund(input, idempotencyKey) {
      const r = await stripe.refunds.create({ payment_intent: input.paymentIntentId, amount: input.amountCents, metadata: input.metadata }, { idempotencyKey });
      return { id: r.id, status: r.status, amount: r.amount, payment_intent: typeof r.payment_intent === 'string' ? r.payment_intent : r.payment_intent?.id ?? null };
    },
  };
}

// ---------- which Stripe, if any ----------

let override: PayGateway | null = null;
/** Tests: use this gateway (a fake) instead of Stripe. Pass null to go back. */
export function setPayGateway(g: PayGateway | null) {
  override = g;
}

export const fakeStripeEnabled = () => env().PAYMENTS_FAKE_STRIPE === '1' && env().NODE_ENV !== 'production';

export type StripeMode = 'off' | 'test' | 'live';
export interface StripeState {
  mode: StripeMode;
  /** Payments can be taken now. */
  ready: boolean;
  /** A fake Stripe inside the server (tests and local runs only). */
  fake: boolean;
  publishableKey: string | null;
  liveKeys: boolean;
  livePayments: boolean;
  outboundEnabled: boolean;
  stripePaymentsEnabled: boolean;
  webhookConfigured: boolean;
  issues: string[];
  label: string;
}

function keys() {
  const e = env();
  const sk = (e.STRIPE_SECRET_KEY || e.STRIPE_TEST_SECRET_KEY || '').trim();
  const pk = (e.STRIPE_PUBLISHABLE_KEY || e.STRIPE_TEST_PUBLISHABLE_KEY || '').trim();
  return { sk, pk };
}

export async function stripeState(db: Db): Promise<StripeState> {
  const settings = await getPaymentSettings(db);
  const { sk, pk } = keys();
  const outbound = outboundEnabled();
  const webhookConfigured = !!env().STRIPE_WEBHOOK_SECRET?.trim();
  const stripePaymentsEnabled = env().VERCEL_ENV === 'production' && env().STRIPE_PAYMENTS_ENABLED === 'true';
  const base = { livePayments: settings.livePayments, outboundEnabled: outbound, stripePaymentsEnabled, webhookConfigured };
  const fake = !sk && !pk && (!!override || fakeStripeEnabled());
  if (fake) {
    return { ...base, mode: 'test', ready: true, fake: true, publishableKey: 'pk_test_fake', liveKeys: false, issues: [], label: 'Test mode (a fake Stripe inside ProTech OS: no network, no money).' };
  }
  if (!sk || !pk) {
    const missing = [!sk && 'STRIPE_SECRET_KEY', !pk && 'STRIPE_PUBLISHABLE_KEY'].filter(Boolean).join(' and ');
    return { ...base, mode: 'off', ready: false, fake: false, publishableKey: null, liveKeys: false, issues: [`Add ${missing} in settings.`], label: `Off — add ${missing} in settings to take card and bank payments.` };
  }
  const skLive = /^(sk|rk)_live_/.test(sk);
  const skTest = /^(sk|rk)_test_/.test(sk);
  const pkLive = /^pk_live_/.test(pk);
  const pkTest = /^pk_test_/.test(pk);
  if (!(skLive || skTest) || !(pkLive || pkTest)) {
    return { ...base, mode: 'off', ready: false, fake: false, publishableKey: null, liveKeys: false, issues: ['The Stripe keys are not Stripe secret and publishable keys.'], label: 'Off — the Stripe keys in settings are not recognised.' };
  }
  if (skLive !== pkLive) {
    return { ...base, mode: 'off', ready: false, fake: false, publishableKey: null, liveKeys: false, issues: ['The secret and publishable keys are from different modes (one test, one live).'], label: 'Off — one Stripe key is a test key and the other is live.' };
  }
  const issues: string[] = [];
  if (!webhookConfigured) issues.push('Add STRIPE_WEBHOOK_SECRET so bank payments that clear later, refunds and disputes are recorded by themselves.');
  if (skTest) {
    return { ...base, mode: 'test', ready: true, fake: false, publishableKey: pk, liveKeys: false, issues, label: 'Test mode: Stripe’s sandbox. No real money moves.' };
  }
  const hold = !settings.livePayments ? 'An administrator must switch on Live payments.'
    : stripePaymentsEnabled && !webhookConfigured ? 'Configure the Stripe webhook signing secret first.'
    : !stripePaymentsEnabled && !outbound ? 'Enable STRIPE_PAYMENTS_ENABLED in production to accept payments separately from email.'
    : null;
  if (hold) {
    return { ...base, mode: 'live', ready: false, fake: false, publishableKey: null, liveKeys: true, issues, label: hold };
  }
  return { ...base, mode: 'live', ready: true, fake: false, publishableKey: pk, liveKeys: true, issues, label: 'Live: real card and bank payments.' };
}

/** The gateway for a ready state (throws when payments are off). */
export function payGateway(state: StripeState): PayGateway {
  if (!state.ready) throw new Error('Stripe is not ready');
  if (override) return override;
  if (state.fake) return fakeStripe;
  return createStripePayGateway(keys().sk);
}

// ---------- webhooks ----------

let verifier: Stripe | null = null;
/** Checks the Stripe-Signature header against the raw body (HMAC; no network). Throws when it does not match. */
export function verifyStripeWebhook(raw: Buffer, signature: string, secret: string): StripeEventLike {
  verifier ??= new Stripe('sk_test_signature_check_only', { apiVersion: STRIPE_API_VERSION as Stripe.LatestApiVersion, telemetry: false });
  return verifier.webhooks.constructEvent(raw, signature, secret) as unknown as StripeEventLike;
}

/** Tests: a valid Stripe-Signature header for a payload. */
export function signStripePayload(payload: string, secret: string): string {
  verifier ??= new Stripe('sk_test_signature_check_only', { apiVersion: STRIPE_API_VERSION as Stripe.LatestApiVersion, telemetry: false });
  return verifier.webhooks.generateTestHeaderString({ payload, secret });
}
