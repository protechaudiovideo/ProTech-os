import Stripe from 'stripe';
import type { FetchFn } from '../../context';

/**
 * Thin Stripe gateway. Fieldline pins the API version shipped with stripe-node 23.1.0
 * (verified 2026-11-18, see docs/PROVIDER_NOTES.md), disables SDK auto-retries (retries
 * are controlled by Fieldline with persisted idempotency keys), and bounds every request.
 */
export const STRIPE_API_VERSION = '2026-10-28.endive';
export const STRIPE_TIMEOUT_MS = 20_000;

/** The subset of a Checkout Session Fieldline reads. */
export interface GatewaySession {
  id: string;
  object: string;
  livemode: boolean;
  status: 'open' | 'complete' | 'expired' | string | null;
  payment_status: 'paid' | 'unpaid' | 'no_payment_required' | string;
  currency: string | null;
  amount_total: number | null;
  client_secret: string | null;
  expires_at: number;
  metadata: Record<string, string> | null;
  payment_intent: string | GatewayPaymentIntent | null;
}

export interface GatewayPaymentIntent {
  id: string;
  object: string;
  livemode: boolean;
  status: string;
  amount: number;
  currency: string;
  metadata: Record<string, string> | null;
  last_payment_error?: { code?: string; type?: string } | null;
  next_action?: {
    type: string;
    verify_with_microdeposits?: { arrival_date: number; hosted_verification_url: string; microdeposit_type: 'amounts' | 'descriptor_code' | null };
  } | null;
  payment_method?: string | { id: string; type: string; card?: { brand?: string; last4?: string } | null; us_bank_account?: { bank_name?: string | null; last4?: string | null } | null } | null;
  latest_charge?: string | { id: string; amount: number; amount_refunded: number; refunded: boolean; disputed: boolean; livemode: boolean } | null;
}

export interface CreateSessionInput {
  amountCents: number;
  reference: string;
  productLabel: string;
  returnUrl: string;
  expiresAt: number;
  metadata: Record<string, string>;
}

export interface StripeGateway {
  createCheckoutSession(input: CreateSessionInput, idempotencyKey: string): Promise<GatewaySession>;
  retrieveSession(id: string): Promise<GatewaySession>;
  retrievePaymentIntent(id: string): Promise<GatewayPaymentIntent>;
  verifyMicrodeposits(paymentIntentId: string, params: { amounts: [number, number] } | { descriptor_code: string }, idempotencyKey: string): Promise<GatewayPaymentIntent>;
}

const EXPAND_PI = ['payment_intent', 'payment_intent.payment_method', 'payment_intent.latest_charge'];

export function createStripeGateway(secretKey: string, fetchFn: FetchFn): StripeGateway {
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    httpClient: Stripe.createFetchHttpClient(fetchFn as typeof fetch),
    maxNetworkRetries: 0,
    timeout: STRIPE_TIMEOUT_MS,
    telemetry: false,
    appInfo: { name: 'Fieldline' },
  });
  return {
    async createCheckoutSession(input, idempotencyKey) {
      const session = await stripe.checkout.sessions.create(
        {
          ui_mode: 'embedded_page',
          mode: 'payment',
          allowed_payment_method_types: ['card', 'us_bank_account'],
          payment_method_options: { us_bank_account: { verification_method: 'automatic' } },
          wallet_options: { link: { display: 'never' } },
          redirect_on_completion: 'if_required',
          return_url: input.returnUrl,
          expires_at: input.expiresAt,
          customer_email: 'test.payer@example.com',
          line_items: [
            {
              quantity: 1,
              price_data: { currency: 'usd', unit_amount: input.amountCents, product_data: { name: input.productLabel } },
            },
          ],
          metadata: input.metadata,
          payment_intent_data: { metadata: input.metadata, description: `Fieldline TEST payment ${input.reference}` },
        },
        { idempotencyKey },
      );
      return session as unknown as GatewaySession;
    },
    async retrieveSession(id) {
      return (await stripe.checkout.sessions.retrieve(id, { expand: EXPAND_PI })) as unknown as GatewaySession;
    },
    async retrievePaymentIntent(id) {
      return (await stripe.paymentIntents.retrieve(id, { expand: ['payment_method', 'latest_charge'] })) as unknown as GatewayPaymentIntent;
    },
    async verifyMicrodeposits(paymentIntentId, params, idempotencyKey) {
      return (await stripe.paymentIntents.verifyMicrodeposits(paymentIntentId, params, { idempotencyKey })) as unknown as GatewayPaymentIntent;
    },
  };
}

/** Classifies a provider failure. "unknown" means the request may or may not have executed. */
export function classifyStripeError(err: unknown): { kind: 'unknown' | 'definitive' | 'auth' | 'rate_limit'; code?: string; status?: number } {
  const e = err as { type?: string; code?: string; statusCode?: number; name?: string };
  const type = e?.type ?? '';
  if (type === 'StripeConnectionError' || type === 'StripeAPIError' || (e?.statusCode !== undefined && e.statusCode >= 500)) return { kind: 'unknown', code: e.code, status: e.statusCode };
  if (type === 'StripeAuthenticationError' || type === 'StripePermissionError') return { kind: 'auth', code: e.code, status: e.statusCode };
  if (type === 'StripeRateLimitError') return { kind: 'rate_limit', code: e.code, status: e.statusCode };
  if (type.startsWith('Stripe') || e?.statusCode) return { kind: 'definitive', code: e.code, status: e.statusCode };
  // Plain network/timeout errors outside the SDK error hierarchy.
  return { kind: 'unknown', code: e?.code };
}
