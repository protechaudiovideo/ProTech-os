// A fake Stripe for tests and local runs (PAY-026): PaymentIntents, charges with balance transactions (fees), refunds
// and the events Stripe would send, all in memory. Never used in production (PAYMENTS_FAKE_STRIPE is ignored there).
// It honours idempotency keys like Stripe does: the same key returns the same object.
import { randomBytes } from 'node:crypto';
import type { CreateIntentInput, PayBalanceTransaction, PayCharge, PayGateway, PayIntent, PayRefund, StripeEventLike } from './stripe';

export type FakeOutcome = 'succeeded' | 'processing' | 'failed' | 'verify';

export interface FakeStripe extends PayGateway {
  kind: 'fake';
  intents: Map<string, PayIntent>;
  calls: Array<{ op: string; idempotencyKey?: string }>;
  /** The client pays: card → succeeded (or failed); bank → processing (or "verify" with micro-deposits). */
  confirm(id: string, outcome: FakeOutcome): PayIntent;
  /** A bank payment clears (processing → succeeded). */
  settle(id: string): PayIntent;
  /** A bank payment bounces (processing → requires_payment_method with an error). */
  bounce(id: string): PayIntent;
  dispute(id: string): PayCharge;
  /** The event Stripe would send for an object. */
  event(type: string, object: object): StripeEventLike;
  reset(): void;
}

const rid = (p: string) => `${p}_fake${randomBytes(9).toString('hex')}`;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function createFakeStripe(): FakeStripe {
  const intents = new Map<string, PayIntent>();
  const balance = new Map<string, PayBalanceTransaction>();
  const idem = new Map<string, unknown>();
  const calls: FakeStripe['calls'] = [];

  const get = (id: string) => {
    const pi = intents.get(id);
    if (!pi) throw Object.assign(new Error(`No such payment_intent: ${id}`), { type: 'StripeInvalidRequestError', statusCode: 404, code: 'resource_missing' });
    return pi;
  };
  const charge = (pi: PayIntent): PayCharge => {
    if (pi.latest_charge && typeof pi.latest_charge === 'object') return pi.latest_charge;
    const card = pi.payment_method_types?.[0] === 'card';
    const fee = card ? Math.round(pi.amount * 0.029) + 30 : Math.min(500, Math.round(pi.amount * 0.008));
    const bt: PayBalanceTransaction = { id: rid('txn'), fee, net: pi.amount - fee };
    balance.set(bt.id, bt);
    const c: PayCharge = { id: rid('ch'), amount: pi.amount, amount_refunded: 0, refunded: false, disputed: false, balance_transaction: bt.id, payment_intent: pi.id };
    pi.latest_charge = c;
    return c;
  };
  const method = (pi: PayIntent) => {
    pi.payment_method = pi.payment_method_types?.[0] === 'card'
      ? { id: rid('pm'), type: 'card', card: { brand: 'visa', last4: '4242' } }
      : { id: rid('pm'), type: 'us_bank_account', us_bank_account: { bank_name: 'STRIPE TEST BANK', last4: '6789' } };
  };

  const fake: FakeStripe = {
    kind: 'fake',
    intents,
    calls,
    async createPaymentIntent(input: CreateIntentInput, key: string) {
      calls.push({ op: 'createPaymentIntent', idempotencyKey: key });
      if (idem.has(key)) return clone(get((idem.get(key) as PayIntent).id));
      const id = rid('pi');
      const pi: PayIntent = {
        id, object: 'payment_intent', livemode: false, status: 'requires_payment_method', amount: input.amountCents, currency: 'usd',
        ...(input.saveFor ? {customer:input.saveFor, setup_future_usage:'off_session'} : {}),
        metadata: { ...input.metadata }, client_secret: `${id}_secret_${randomBytes(6).toString('hex')}`,
        payment_method_types: [input.method === 'ach' ? 'us_bank_account' : 'card'], payment_method: null, latest_charge: null, next_action: null, last_payment_error: null,
      };
      intents.set(id, pi);
      idem.set(key, pi);
      return clone(pi);
    },
    async retrievePaymentIntent(id: string) {
      calls.push({ op: 'retrievePaymentIntent' });
      return clone(get(id));
    },
    async retrieveBalanceTransaction(id: string) {
      calls.push({ op: 'retrieveBalanceTransaction' });
      const bt = balance.get(id);
      if (!bt) throw Object.assign(new Error('No such balance transaction'), { type: 'StripeInvalidRequestError', statusCode: 404 });
      return clone(bt);
    },
    async createRefund(input, key: string): Promise<PayRefund> {
      calls.push({ op: 'createRefund', idempotencyKey: key });
      if (idem.has(key)) return clone(idem.get(key) as PayRefund);
      const pi = get(input.paymentIntentId);
      const c = pi.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
      if (!c || pi.status !== 'succeeded') throw Object.assign(new Error('This payment cannot be refunded yet.'), { type: 'StripeInvalidRequestError', statusCode: 400, code: 'charge_not_refundable' });
      if (c.amount_refunded + input.amountCents > c.amount) throw Object.assign(new Error('Refund is larger than the charge.'), { type: 'StripeInvalidRequestError', statusCode: 400, code: 'amount_too_large' });
      c.amount_refunded += input.amountCents;
      c.refunded = c.amount_refunded >= c.amount;
      const r: PayRefund = { id: rid('re'), status: 'succeeded', amount: input.amountCents, payment_intent: pi.id };
      idem.set(key, r);
      return clone(r);
    },
    confirm(id, outcome) {
      const pi = get(id);
      method(pi);
      pi.last_payment_error = null;
      pi.next_action = null;
      if (outcome === 'succeeded') { pi.status = 'succeeded'; charge(pi); }
      else if (outcome === 'processing') { pi.status = 'processing'; charge(pi); }
      else if (outcome === 'verify') {
        pi.status = 'requires_action';
        pi.next_action = { type: 'verify_with_microdeposits', verify_with_microdeposits: { hosted_verification_url: `https://payments.stripe.com/microdeposit/fake_${id}` } };
      } else {
        pi.status = 'requires_payment_method';
        pi.last_payment_error = { message: 'Your card was declined.', code: 'card_declined', decline_code: 'generic_decline' };
      }
      return clone(pi);
    },
    settle(id) {
      const pi = get(id);
      if (pi.status !== 'processing') throw new Error(`Cannot settle a ${pi.status} payment`);
      pi.status = 'succeeded';
      return clone(pi);
    },
    bounce(id) {
      const pi = get(id);
      pi.status = 'requires_payment_method';
      pi.latest_charge = null;
      pi.last_payment_error = { message: 'The bank account has insufficient funds.', code: 'insufficient_funds' };
      return clone(pi);
    },
    dispute(id) {
      const c = charge(get(id));
      c.disputed = true;
      return clone(c);
    },
    event(type, object) {
      return { id: rid('evt'), type, livemode: false, data: { object: clone(object) as Record<string, unknown> } };
    },
    reset() {
      intents.clear();
      balance.clear();
      idem.clear();
      calls.length = 0;
    },
  };
  return fake;
}

/** The one fake the server uses when PAYMENTS_FAKE_STRIPE=1 (outside production). */
export const fakeStripe = createFakeStripe();
