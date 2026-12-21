import type Stripe from 'stripe';
import { addDays, localDate } from '../lifecycle/store';

export const cancellationReview = 'Urgent cancellation request. Administrator must verify the next invoice and provider cutoff now.';

export type Cadence = 'monthly' | 'quarterly' | 'annual';
export interface Contract extends Record<string, unknown> {
  coverage: string; day_one: string | null;
  id: string; updated_at: string; customer_id: string; site_id: string; job_id: string | null; milestone_id: string | null; proposal_ref: string | null;
  version: number; family: 'support' | 'monitoring'; tier: string; cadence: Cadence; amount_cents: number;
  starts: string | null; ends: string | null; paid_through: string | null; free_until: string | null; next_bill: string | null;
  provider_active: string | null; provider: string | null; system_ref: string | null; fire: boolean;
  acceptance: string; authorization: string; billing_owner: string; collection: string; migration: string;
  cancellation: string; cancel_on: string | null; cleared: boolean; credit_cents: number;
  tax_status: string; terms: { noticeDays?: number; taxRateId?: string; renewal?: string; document?: string; cancellation?: string }; site_verified: boolean; overlap: boolean;
  stripe_customer: string; stripe_method: string; stripe_subscription: string | null;
  clearance_evidence?: { version?: number; tax?: string; taxRateId?: string } | null;
  manual_clearance: { invoiceId?: string; actor?: string; evidence?: string; clearedOn?: string } | null;
}
export interface Authority {
  customer_ref: string; method_ref: string; mandate_ref: string | null; method_type: 'card' | 'us_bank_account';
  version: number; livemode: boolean;
}

export const ref = (v: { id: string } | string | null | undefined) => typeof v === 'string' ? v : v?.id ?? null;
export const dateAt = (n: number) => localDate(new Date(n * 1000));

/** Each recurrence comes from the original anchor (Feb 29 returns in leap years). */
export function anniversary(anchor: string, cadence: Cadence, term = 1) {
  const [year, month, day] = anchor.split('-').map(Number);
  const offset = { annual: 12, quarterly: 3, monthly: 1 }[cadence] * term;
  const end = new Date(Date.UTC(year, month + offset, 0));
  end.setUTCDate(Math.min(day, end.getUTCDate()));
  return end.toISOString().slice(0, 10);
}

export function onAnniversary(anchor: string, cadence: Cadence, date: string) {
  const months = (Number(date.slice(0,4)) - Number(anchor.slice(0,4))) * 12 +
    Number(date.slice(5,7)) - Number(anchor.slice(5,7));
  const term = months / ({monthly:1,quarterly:3,annual:12}[cadence]);
  return Number.isInteger(term) && term >= 1 && anniversary(anchor,cadence,term) === date;
}

// A signed mapping wins. A later finance review is valid only for that accepted agreement version.
export function approvedRateId(c: Contract) {
  const proof = c.clearance_evidence;
  const rate = c.terms.taxRateId ?? (c.acceptance === 'accepted' && c.migration === 'native' &&
    proof?.version === c.version && proof?.tax === 'verified' ? proof.taxRateId : undefined);
  return rate && /^txr_[a-zA-Z0-9]+$/.test(rate) ? rate : undefined;
}

export function blocked(c: Contract, auth: Authority | undefined, live: boolean) {
  if (live && !Number.isInteger(c.terms.noticeDays)) return 'Confirm notice terms in the signed agreement';
  if (!c.terms.document || !c.terms.cancellation || !['automatic','fixed'].includes(c.terms.renewal ?? '') ||
      (c.terms.renewal === 'fixed' && !c.ends)) return 'Verify the signed renewal and cancellation policy';
  if (c.billing_owner !== 'stripe' || c.migration !== 'native' || !c.cleared) return 'Verify provider exit, credits and billing ownership';
  if (!c.site_verified || c.overlap) return 'Site or overlapping agreement needs review';
  if (c.acceptance !== 'accepted' || c.authorization !== 'valid' || !auth || auth.version !== c.version ||
      auth.livemode !== live || auth.customer_ref !== c.stripe_customer || auth.method_ref !== c.stripe_method ||
      !c.stripe_customer || !c.stripe_method || !['card','us_bank_account'].includes(auth.method_type) ||
      (auth.method_type === 'us_bank_account' && !auth.mandate_ref)) return 'New payment authorization needed';
  if (c.tax_status !== 'exempt' && !(c.tax_status === 'verified' && approvedRateId(c))) return 'Review tax mapping';
  if (c.amount_cents <= 0 || c.credit_cents > c.amount_cents || (c.credit_cents < c.amount_cents && c.amount_cents - c.credit_cents < 50))
    return 'Review free or multi-term credit before collection';
  if (c.family === 'monitoring' && (!c.provider_active || !c.provider?.trim() || !c.system_ref?.trim() ||
    c.fire !== c.tier.toLowerCase().includes('fire'))) return 'Confirm monitoring scope and activation with provider';
  return null;
}

export function firstDue(c: Contract, dayOne: string | null) {
  const trigger = c.family === 'monitoring' ? c.provider_active : c.job_id ? dayOne : c.starts;
  if (!trigger) return null;
  return [trigger, c.starts, c.next_bill, c.paid_through && addDays(c.paid_through, 1), c.free_until && addDays(c.free_until, 1)]
    .filter((s): s is string => !!s).sort().at(-1)!;
}

export function subscriptionParams(c: Contract, method: Authority, key: string, product: string, coupon?: string): Stripe.SubscriptionCreateParams {
  if (method.method_ref !== c.stripe_method || method.customer_ref !== c.stripe_customer) throw new Error('Payer mismatch');
  const rate = approvedRateId(c);
  if (c.tax_status !== 'exempt' && !(c.tax_status === 'verified' && rate)) throw new Error('Review tax mapping');
  return {
    customer: c.stripe_customer, default_payment_method: c.stripe_method, collection_method: 'charge_automatically',
    payment_behavior: 'allow_incomplete', off_session: true, automatic_tax: { enabled: false },
    payment_settings: { save_default_payment_method: 'off' },
    metadata: { protech_contract: c.id, protech_site: c.site_id, protech_activation: key, protech_version: String(c.version) },
    ...(coupon ? { discounts: [{ coupon }] } : {}),
    items: [{ quantity: 1, tax_rates: c.tax_status === 'verified' ? [rate!] : [],
      price_data: { product, currency: 'usd', unit_amount: c.amount_cents, tax_behavior: 'inclusive',
        recurring: { interval: c.cadence === 'annual' ? 'year' : 'month', interval_count: c.cadence === 'quarterly' ? 3 : 1 } } }],
  };
}

/** Never infer payment from active subscription status. ACH can return after success. */
export function allocation(inv: Stripe.Invoice, pi: Stripe.PaymentIntent | null, c: Contract) {
  const charge = typeof pi?.latest_charge === 'object' ? pi.latest_charge : null;
  const tx = typeof charge?.balance_transaction === 'object' ? charge.balance_transaction : null;
  const fee = tx?.fee ?? null;
  const refund = charge?.amount_refunded ?? 0;
  const discount = (inv.total_discount_amounts ?? []).reduce((n, t) => n + t.amount, 0);
  const tax = (inv.total_taxes ?? []).reduce((n, t) => n + t.amount, 0);
  const period = inv.lines.data[0]?.period;
  const start = dateAt(period?.start ?? inv.period_start);
  const end = addDays(dateAt(period?.end ?? inv.period_end), -1);
  const paid = pi?.status === 'succeeded' && charge?.status === 'succeeded' && pi.amount_received === inv.amount_paid ? inv.amount_paid : 0;
  const creditOnly = inv.status === 'paid' && inv.total === 0 && discount === c.amount_cents;
  const mismatch = inv.lines.has_more || inv.lines.data.length !== 1 || inv.currency !== 'usd' || !period ||
    inv.lines.data[0].amount !== c.amount_cents || inv.total !== c.amount_cents - discount ||
    inv.amount_due !== inv.total || (pi && (pi.currency !== 'usd' || pi.amount !== inv.total || pi.livemode !== inv.livemode ||
      ref(pi.customer) !== ref(inv.customer)));
  const status = charge?.disputed ? 'disputed' : refund ? 'refunded' : inv.status === 'paid' && charge?.status === 'failed' ? 'returned' :
    inv.status === 'void' ? 'void' : mismatch ? 'review' :
    pi?.status === 'requires_action' ? 'action' : pi?.status === 'processing' ? 'processing' :
    pi?.status === 'requires_payment_method' && pi.last_payment_error || pi?.status === 'canceled' || charge?.status === 'failed' ||
      inv.status === 'uncollectible' ? 'failed' :
    creditOnly ? 'credited' : inv.status === 'paid' ? paid > 0 && paid === inv.total ? 'paid' : 'review' : 'open';
  return { start, end, status, fee, refund, discount, tax, paid, net: fee == null || charge?.disputed || (!paid && !creditOnly) ? null : paid - refund - fee,
    charge: charge?.id ?? null, paidAt: inv.status_transitions.paid_at ? new Date(inv.status_transitions.paid_at * 1000) : null };
}
