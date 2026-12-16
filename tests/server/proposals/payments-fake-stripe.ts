/**
 * MOCK Stripe API used only by tests/payments*.test.ts. It emulates the handful of
 * Stripe endpoints Fieldline calls, including idempotency-key replay, so the real
 * stripe-node SDK (with an injected fetch) can be exercised without network access.
 * Results from these tests are mocked-provider results, NOT a real Stripe connection.
 */
type Json = Record<string, any>;

export interface FakeCall {
  method: string;
  path: string;
  idempotencyKey: string | null;
  authorization: string | null;
  body: URLSearchParams;
}

export class FakeStripe {
  sessions = new Map<string, Json>();
  intents = new Map<string, Json>();
  methods = new Map<string, Json>();
  charges = new Map<string, Json>();
  idem = new Map<string, { status: number; body: Json }>();
  calls: FakeCall[] = [];
  /** 'network': fail before executing. 'network_after_execute': execute, then lose the response. */
  failNext: null | 'network' | 'network_after_execute' | { status: number; error: Json } = null;
  /** When set, POST /v1/checkout/sessions waits for this promise before responding. */
  gate: Promise<void> | null = null;
  /** Expected microdeposit values per PaymentIntent. */
  microdeposits = new Map<string, { type: 'amounts' | 'descriptor_code'; amounts?: [number, number]; code?: string }>();
  private seq = 0;

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers as HeadersInit);
    const body = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    const call: FakeCall = { method, path: url.pathname, idempotencyKey: headers.get('idempotency-key'), authorization: headers.get('authorization'), body };
    this.calls.push(call);
    if (url.hostname !== 'api.stripe.com') throw new TypeError(`fake stripe: unexpected host ${url.hostname}`);
    const mode = this.failNext;
    this.failNext = null;
    if (mode === 'network') throw new TypeError('fetch failed (simulated network error)');
    if (mode && typeof mode === 'object') return this.json(mode.status, { error: mode.error });

    let result: { status: number; body: Json };
    if (method === 'POST' && call.idempotencyKey && this.idem.has(call.idempotencyKey)) {
      result = this.idem.get(call.idempotencyKey)!;
    } else {
      if (method === 'POST' && url.pathname === '/v1/checkout/sessions' && this.gate) await this.gate;
      result = this.route(method, url.pathname, body);
      if (method === 'POST' && call.idempotencyKey) this.idem.set(call.idempotencyKey, result);
    }
    if (mode === 'network_after_execute') throw new TypeError('fetch failed (simulated lost response)');
    return this.json(result.status, result.body);
  };

  private json(status: number, body: Json) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'request-id': `req_fake_${++this.seq}` } });
  }

  private route(method: string, path: string, body: URLSearchParams): { status: number; body: Json } {
    let m: RegExpExecArray | null;
    if (method === 'POST' && path === '/v1/checkout/sessions') return { status: 200, body: this.createSession(body) };
    if (method === 'GET' && (m = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(path))) {
      const s = this.sessions.get(m[1]);
      if (!s) return { status: 404, body: { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such checkout session' } } };
      return { status: 200, body: this.expandSession(s) };
    }
    if (method === 'GET' && (m = /^\/v1\/payment_intents\/([^/]+)$/.exec(path))) {
      const pi = this.intents.get(m[1]);
      if (!pi) return { status: 404, body: { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such payment intent' } } };
      return { status: 200, body: this.expandIntent(pi) };
    }
    if (method === 'POST' && (m = /^\/v1\/payment_intents\/([^/]+)\/verify_microdeposits$/.exec(path))) return this.verify(m[1], body);
    return { status: 404, body: { error: { type: 'invalid_request_error', message: `fake: no route ${method} ${path}` } } };
  }

  private metadata(body: URLSearchParams, prefix: string): Json {
    const out: Json = {};
    for (const [k, v] of body) {
      const mm = new RegExp(`^${prefix.replace(/[[\]]/g, '\\$&')}\\[([^\\]]+)\\]$`).exec(k);
      if (mm) out[mm[1]] = v;
    }
    return out;
  }

  private createSession(body: URLSearchParams): Json {
    const id = `cs_test_fake${++this.seq}`;
    const s = {
      id,
      object: 'checkout.session',
      livemode: false,
      status: 'open',
      payment_status: 'unpaid',
      currency: body.get('line_items[0][price_data][currency]'),
      amount_total: Number(body.get('line_items[0][price_data][unit_amount]')),
      client_secret: `${id}_secret_fake${this.seq}`,
      expires_at: Number(body.get('expires_at')),
      metadata: this.metadata(body, 'metadata'),
      payment_intent: null as string | null,
      ui_mode: body.get('ui_mode'),
    };
    this.sessions.set(id, s);
    return { ...s };
  }

  private expandIntent(pi: Json): Json {
    const out = { ...pi };
    if (typeof out.payment_method === 'string') out.payment_method = this.methods.get(out.payment_method) ?? out.payment_method;
    if (typeof out.latest_charge === 'string') out.latest_charge = this.charges.get(out.latest_charge) ?? out.latest_charge;
    return out;
  }

  private expandSession(s: Json): Json {
    const out = { ...s };
    if (typeof out.payment_intent === 'string') {
      const pi = this.intents.get(out.payment_intent);
      if (pi) out.payment_intent = this.expandIntent(pi);
    }
    return out;
  }

  private verify(piId: string, body: URLSearchParams): { status: number; body: Json } {
    const pi = this.intents.get(piId);
    const expected = this.microdeposits.get(piId);
    if (!pi || !expected) return { status: 404, body: { error: { type: 'invalid_request_error', code: 'resource_missing' } } };
    const code = body.get('descriptor_code');
    const a0 = body.get('amounts[0]');
    const a1 = body.get('amounts[1]');
    const ok =
      expected.type === 'descriptor_code' ? code === expected.code : a0 !== null && a1 !== null && Number(a0) === expected.amounts![0] && Number(a1) === expected.amounts![1];
    if (!ok) {
      const errCode = expected.type === 'descriptor_code' ? 'payment_method_microdeposit_verification_descriptor_code_mismatch' : 'payment_method_microdeposit_verification_amounts_mismatch';
      return { status: 400, body: { error: { type: 'invalid_request_error', code: errCode, message: 'mismatch' } } };
    }
    pi.status = 'processing';
    pi.next_action = null;
    return { status: 200, body: this.expandIntent(pi) };
  }

  // ---------------------------------------------------------------- test controls
  lastSession(): Json {
    return [...this.sessions.values()].at(-1)!;
  }

  /** Simulates the payer completing checkout; attaches a PaymentIntent with the given status. */
  complete(
    sessionId: string,
    opts: {
      piStatus: string;
      method?: 'card' | 'us_bank_account';
      amount?: number;
      paymentStatus?: 'paid' | 'unpaid';
      microdeposits?: { type: 'amounts' | 'descriptor_code'; amounts?: [number, number]; code?: string };
    },
  ) {
    const s = this.sessions.get(sessionId)!;
    const piId = `pi_test_fake${++this.seq}`;
    const pmId = `pm_test_fake${this.seq}`;
    const chId = `ch_test_fake${this.seq}`;
    const method = opts.method ?? 'card';
    this.methods.set(pmId, {
      id: pmId,
      object: 'payment_method',
      type: method,
      card: method === 'card' ? { brand: 'visa', last4: '4242' } : null,
      us_bank_account: method === 'us_bank_account' ? { bank_name: 'STRIPE TEST BANK', last4: '6789' } : null,
    });
    this.charges.set(chId, { id: chId, object: 'charge', amount: opts.amount ?? s.amount_total, amount_refunded: 0, refunded: false, disputed: false, livemode: false });
    const pi: Json = {
      id: piId,
      object: 'payment_intent',
      livemode: false,
      status: opts.piStatus,
      amount: opts.amount ?? s.amount_total,
      currency: 'usd',
      metadata: { ...s.metadata },
      payment_method: pmId,
      latest_charge: opts.piStatus === 'succeeded' || opts.piStatus === 'processing' ? chId : null,
      next_action: null,
      last_payment_error: null,
    };
    if (opts.microdeposits) {
      pi.status = 'requires_action';
      pi.next_action = {
        type: 'verify_with_microdeposits',
        verify_with_microdeposits: { arrival_date: 1_800_000_000, hosted_verification_url: 'https://payments.stripe.com/microdeposit/fake', microdeposit_type: opts.microdeposits.type },
      };
      this.microdeposits.set(piId, opts.microdeposits);
    }
    this.intents.set(piId, pi);
    s.status = 'complete';
    s.payment_status = opts.paymentStatus ?? (opts.piStatus === 'succeeded' ? 'paid' : 'unpaid');
    s.payment_intent = piId;
    return { piId, chargeId: chId };
  }

  setIntent(piId: string, patch: Json) {
    Object.assign(this.intents.get(piId)!, patch);
  }

  setCharge(chId: string, patch: Json) {
    Object.assign(this.charges.get(chId)!, patch);
  }

  expire(sessionId: string) {
    this.sessions.get(sessionId)!.status = 'expired';
  }

  createCalls() {
    return this.calls.filter((c) => c.method === 'POST' && c.path === '/v1/checkout/sessions');
  }
}

/** Obviously fake placeholder keys accepted by the format check; they only ever reach FakeStripe. */
export const FAKE_TEST_KEYS = {
  STRIPE_TEST_SECRET_KEY: 'sk_test_FAKE0MOCK0ONLY0not0a0real0key',
  STRIPE_TEST_PUBLISHABLE_KEY: 'pk_test_FAKE0MOCK0ONLY0not0a0real0key',
};
