import Stripe from 'stripe';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { env } from '../env';
import type { Db } from '../db';
import { addDays, localDate, localTime } from '../lifecycle/store';
import { stripeState } from '../money/stripe';
import { STRIPE_API_VERSION, STRIPE_TIMEOUT_MS } from '../proposals/services/payments/gateway';
import { type Authority, type Contract, allocation, approvedRateId, dateAt, ref, subscriptionParams } from './billing-rules';

// A configured signing secret does not establish that Stripe sends billing events to this deployment.
const requiredEvents = [
  'invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required', 'invoice.voided',
  'customer.subscription.updated', 'customer.subscription.deleted', 'charge.dispute.created',
  'charge.dispute.closed', 'charge.refunded', 'setup_intent.succeeded', 'mandate.updated',
  'payment_method.detached', 'payment_intent.succeeded', 'payment_intent.processing',
  'payment_intent.payment_failed', 'payment_intent.canceled', 'payment_intent.requires_action',
  'checkout.session.completed', 'checkout.session.async_payment_succeeded',
];
export function serviceWebhookCoverage(
  endpoints: Pick<Stripe.WebhookEndpoint,'url'|'livemode'|'status'|'enabled_events'>[],
  live: boolean, base?: string,
) {
  const url = base && new URL('/api/webhooks/stripe', base).href;
  // There is one local signing secret. Never combine the event sets of separate destinations.
  const matching = endpoints.filter(e => e.url === url && e.livemode === live && e.status === 'enabled');
  const events = matching[0]?.enabled_events ?? [];
  const missing = requiredEvents.filter(name => !events.some(event => event === '*' || event === name));
  return { registered: matching.length > 0, missing, ready: matching.length === 1 && missing.length === 0 };
}
export async function serviceWebhookReady(stripe: Stripe, live: boolean) {
  const endpoints = await stripe.webhookEndpoints.list({limit:100}).catch(() => null);
  return !!endpoints && !endpoints.has_more && serviceWebhookCoverage(endpoints.data, live, env().APP_URL).ready;
}

export interface Provider { stripe: Stripe; live: boolean; account: string; writable: boolean; writeBlock?: string }
export async function serviceProvider(db: Db): Promise<Provider | null> {
  const state = await stripeState(db);
  const account = process.env.STRIPE_SERVICE_ACCOUNT_ID;
  if (!account || !state.ready || state.fake || !state.webhookConfigured) return null;
  const stripe = new Stripe((env().STRIPE_SECRET_KEY || env().STRIPE_TEST_SECRET_KEY || '').trim(), {
    apiVersion: STRIPE_API_VERSION as Stripe.LatestApiVersion, maxNetworkRetries: 0,
    timeout: STRIPE_TIMEOUT_MS, telemetry: false, appInfo: { name: 'ProTech OS' },
  });
  const current = await stripe.accounts.retrieveCurrent();
  if (current.id !== account) throw new Error('Service Stripe account mismatch');
  const live = state.mode === 'live';
  const enabled = process.env.SERVICE_COLLECTION_ENABLED === 'true' && current.charges_enabled;
  const writeBlock = enabled && !await serviceWebhookReady(stripe,live)
    ? 'Verify one enabled Stripe webhook endpoint and all required service events' : undefined;
  return { stripe, live, account, writable: enabled && !writeBlock, writeBlock };
}

export async function methodValid({ stripe, live }: Provider, c: Contract, auth: Authority) {
  const pm = await stripe.paymentMethods.retrieve(c.stripe_method);
  if (pm.id !== c.stripe_method || pm.livemode !== live || ref(pm.customer) !== c.stripe_customer || pm.type !== auth.method_type) return false;
  if (pm.type === 'card') return true;
  if (pm.type !== 'us_bank_account' || !auth.mandate_ref) return false;
  const mandate = await stripe.mandates.retrieve(auth.mandate_ref);
  return mandate.type === 'multi_use' && mandate.status === 'active' && mandate.livemode === live && ref(mandate.payment_method) === pm.id;
}

export async function providerHistory(db: Db, { stripe }: Provider, c: Contract, customer: string, key: string) {
  const found: Stripe.Subscription[] = [];
  for await (const s of stripe.subscriptions.list({ customer, status: 'all', limit: 100 })) {
    if (s.metadata.protech_activation === key || s.metadata.protech_contract === c.id) {
      found.push(s);
      continue;
    }
    if (['canceled','incomplete_expired'].includes(s.status)) continue;
    // A provider tag alone is not evidence that an unrelated subscription is safe.
    // Permit other sites and other families only with an existing OS mapping.
    const linked = await db.execute(sql`select 1 from core.service_contracts where stripe_subscription=${s.id}
      and stripe_customer=${customer} and customer_id=${c.customer_id} and id::text=${s.metadata.protech_contract ?? null}
      and (site_id<>${c.site_id} or family<>${c.family})`);
    if (!linked.rowCount) found.push(s);
  }
  return found;
}

export async function providerReady({ stripe, live }: Provider, c: Contract, product: string) {
  const customer = await stripe.customers.retrieve(c.stripe_customer, {expand:['invoice_credit_balance']});
  if (customer.deleted || customer.livemode !== live || customer.balance || customer.invoice_credit_balance?.usd || customer.discount ||
    (await stripe.invoiceItems.list({ customer: c.stripe_customer, pending: true, limit: 1 })).data.length)
    return 'Review Stripe customer credits, discounts or pending charges';
  // A future schedule has no subscription yet. Check it separately before reserving and creating.
  for await (const schedule of stripe.subscriptionSchedules.list({ customer: c.stripe_customer, limit: 100 })) {
    if (schedule.status === 'not_started' || schedule.status === 'active')
      return 'Review active or future Stripe subscription schedule before collection';
  }
  const item = await stripe.products.retrieve(product);
  if (!item.active || item.livemode !== live) return 'Verify service product';
  if (c.tax_status === 'verified') {
    const id = approvedRateId(c);
    if (!id) return 'Review inclusive tax mapping';
    const rate = await stripe.taxRates.retrieve(id);
    if (rate.id !== id || !rate.active || !rate.inclusive || rate.livemode !== live) return 'Review inclusive tax mapping';
  }
  return null;
}

export async function createSubscription(provider: Provider, c: Contract, auth: Authority, key: string, product: string) {
  if (!provider.writable) throw new Error('Collection disabled');
  const coupon = c.credit_cents ? await provider.stripe.coupons.create({
    amount_off: c.credit_cents, currency: 'usd', duration: 'once', max_redemptions: 1,
    metadata: { protech_activation: key },
  }, { idempotencyKey: key + ':credit' }) : null;
  const params = subscriptionParams(c, auth, key, product, coupon?.id);
  if (c.terms.renewal === 'fixed' && c.ends) {
    params.cancel_at = Math.floor(localTime(addDays(c.ends, 1), 0).getTime() / 1000);
    params.proration_behavior = 'none';
  }
  return provider.stripe.subscriptions.create(params, { idempotencyKey: key });
}

export async function history(db: Db, c: Contract, action: string, reference: string | null, status: string | null) {
  await db.execute(sql`insert into core.service_billing_history(contract_id,action,ref,status) values(${c.id},${action},${reference},${status})`);
}

export async function syncInvoice(db: Db, p: Provider, c: Contract, sub: Stripe.Subscription, invoiceId: string) {
  const inv = await p.stripe.invoices.retrieve(invoiceId, { expand: ['payments'] });
  if (inv.livemode !== p.live || ref(inv.parent?.subscription_details?.subscription) !== sub.id ||
      ref(inv.customer) !== ref(sub.customer) || inv.id !== invoiceId) throw new Error('Unrelated invoice');
  const payments = inv.payments?.data.filter(x => x.status !== 'canceled') ?? [];
  const piId = ref(payments[0]?.payment.payment_intent);
  const pi = piId ? await p.stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge.balance_transaction'] }) : null;
  const a = allocation(inv, pi, c);
  if (payments.length > 1 || inv.payments?.has_more) a.status = 'review';
  const [old] = (await db.execute(sql`select status,contract_id from core.service_ledger where invoice_ref=${inv.id} for update`)).rows;
  if (['paid','returned'].includes(String(old?.status)) && a.status === 'failed') a.status = 'returned';
  if (old && old.contract_id !== c.id) throw new Error('Invoice assigned to another agreement');
  await db.execute(sql`insert into core.service_ledger(invoice_ref,subscription_ref,intent_ref,charge_ref,contract_id,site_id,
    livemode,period_start,period_end,status,gross_cents,discount_cents,tax_cents,due_cents,paid_cents,refund_cents,fee_cents,net_cents,paid_at)
    values(${inv.id},${sub.id},${piId},${a.charge},${c.id},${c.site_id},${p.live},${a.start},${a.end},${a.status},
      ${inv.lines.data[0]?.amount ?? inv.subtotal},${a.discount},${a.tax},${inv.amount_due},${a.paid},${a.refund},${a.fee},${a.net},${a.paidAt})
    on conflict(invoice_ref) do update set status=excluded.status,intent_ref=excluded.intent_ref,charge_ref=excluded.charge_ref,
      period_start=excluded.period_start,period_end=excluded.period_end,discount_cents=excluded.discount_cents,
      gross_cents=excluded.gross_cents,tax_cents=excluded.tax_cents,due_cents=excluded.due_cents,
      paid_cents=excluded.paid_cents,refund_cents=excluded.refund_cents,fee_cents=excluded.fee_cents,
      net_cents=excluded.net_cents,paid_at=excluded.paid_at,reconciled_at=now()`);
  if (old?.status !== a.status) await history(db, c, 'invoice', inv.id, a.status);
  if (a.status === 'paid' || a.status === 'credited') {
    await db.execute(sql`update core.service_contracts set coverage=case when cancellation in ('cancelled','withdrawn') then coverage else 'active' end,
      ends=case when terms->>'renewal'='automatic' then greatest(ends,${a.end}::date) else ends end,
      paid_through=case when ${a.status}='paid' then greatest(paid_through,${a.end}::date) else paid_through end,
      free_until=case when ${a.status}='credited' then greatest(free_until,${a.end}::date) else free_until end,
      credit_cents=case when ${!old || !['paid','credited'].includes(String(old.status))} and ${inv.billing_reason}='subscription_create' and ${a.discount}=credit_cents then 0 else credit_cents end
      where id=${c.id}`);
    if (a.status === 'paid') await db.execute(sql`update core.service_billing_work set first_paid=least(first_paid,${a.start}::date) where contract_id=${c.id}`);
  }
  return a;
}

export async function updateSubscription(db: Db, p: Provider, c: Contract, s: Stripe.Subscription, auth: Authority | undefined,
  issue: string | null, resume: boolean) {
  if (!p.writable || s.status === 'incomplete' || s.status === 'canceled' || s.status === 'incomplete_expired') return;
  const changes: Stripe.SubscriptionUpdateParams = { proration_behavior: 'none' };
  const item = s.items.data[0];
  if (c.cancel_on && c.cancellation === 'scheduled' && c.cancel_on > localDate() &&
      (!s.cancel_at || dateAt(s.cancel_at)>=c.cancel_on) &&
      (!s.cancel_at_period_end || !item || dateAt(item.current_period_end)>=c.cancel_on) &&
      (c.terms.renewal!=='fixed' || c.ends && c.cancel_on<=addDays(c.ends,1))) {
    if (item && dateAt(item.current_period_end) === c.cancel_on) {
      if (!s.cancel_at_period_end) changes.cancel_at_period_end = true;
    } else if (!s.cancel_at || dateAt(s.cancel_at) !== c.cancel_on) {
      changes.cancel_at = Math.floor(localTime(c.cancel_on, 0).getTime() / 1000);
    }
  }
  if (issue) {
    if (!s.pause_collection) changes.pause_collection = { behavior: 'keep_as_draft' };
  } else if (auth) {
    if (resume && !c.cancel_on && c.terms.renewal !== 'fixed') {
      if (s.cancel_at_period_end) changes.cancel_at_period_end = false;
      else if (s.cancel_at) changes.cancel_at = '';
    }
    if (resume && s.pause_collection) changes.pause_collection = '';
    if (ref(s.default_payment_method) !== c.stripe_method) {
      changes.default_payment_method = c.stripe_method;
    }
  }
  if (Object.keys(changes).length === 1) return;
  const hash = createHash('sha256').update(JSON.stringify(changes)).digest('hex');
  const result = await p.stripe.subscriptions.update(s.id, changes, { idempotencyKey: 'service:' + s.id + ':' + hash + ':' + c.version + ':' + c.updated_at });
  await history(db, c, 'subscription update', result.id, Object.keys(changes).slice(1).join(','));
}

// Admin diagnostics. Do not return email, URLs, keys, customer identifiers or Stripe error payloads.
export async function serviceBillingStatus(db: Db) {
  const { mode, ready, fake, webhookConfigured, livePayments, outboundEnabled, stripePaymentsEnabled } = await stripeState(db);
  const base = { mode, ready, fake, webhookConfigured, livePayments, outboundEnabled, stripePaymentsEnabled, api: STRIPE_API_VERSION,
    enrollment: process.env.SERVICE_ENROLLMENT_ENABLED === 'true', collection: process.env.SERVICE_COLLECTION_ENABLED === 'true',
    accountConfigured: !!process.env.STRIPE_SERVICE_ACCOUNT_ID };
  if (fake || mode === 'off') return { ...base, provider: 'unavailable' };
  const stripe = new Stripe((env().STRIPE_SECRET_KEY || env().STRIPE_TEST_SECRET_KEY || '').trim(), {
    apiVersion: STRIPE_API_VERSION as Stripe.LatestApiVersion, timeout: STRIPE_TIMEOUT_MS, maxNetworkRetries: 0, telemetry: false,
  });
  const account = await stripe.accounts.retrieveCurrent().catch(() => null);
  if (!account) return { ...base, provider: 'account lookup unavailable' };
  const matches = account.id === process.env.STRIPE_SERVICE_ACCOUNT_ID;
  const identity = { ...base, matches, accountSuffix: account.id.slice(-6), chargesEnabled: account.charges_enabled,
    cards: account.capabilities?.card_payments, bank: account.capabilities?.us_bank_account_ach_payments };
  if (base.accountConfigured && !matches) return { ...identity, provider: 'account mismatch' };
  const [webhooks, subscriptions] = await Promise.all([
    stripe.webhookEndpoints.list({limit:100}).catch(() => null),
    stripe.subscriptions.list({status:'all',limit:100}).catch(() => null),
  ]);
  const routing = serviceWebhookCoverage(webhooks?.data ?? [], mode === 'live', env().APP_URL);
  const statuses: Record<string, number> = {};
  for (const sub of subscriptions?.data ?? []) statuses[sub.status] = (statuses[sub.status] ?? 0) + 1;
  return { ...identity, webhookRegistered: webhooks ? routing.registered : null, webhookReady: !!webhooks && !webhooks.has_more && routing.ready, additionalWebhooks: webhooks?.has_more,
    missingEvents: webhooks ? routing.missing : null,
    subscriptions: subscriptions ? statuses : null, additionalSubscriptions: subscriptions?.has_more };
}
