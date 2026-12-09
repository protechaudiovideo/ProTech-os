import type { PaymentStatus } from '@shared/proposals/constants';
import type { GatewayPaymentIntent, GatewaySession } from './gateway';

/** States from which a (new or reused) checkout may be opened. */
export const PAYABLE_STATUSES: readonly PaymentStatus[] = ['ready', 'failed', 'expired'];
/** States in which the processor may still change the outcome; the UI keeps polling. */
export const PENDING_STATUSES: readonly PaymentStatus[] = ['processing'];

export interface ExpectedIdentity {
  requestId: string;
  reference: string;
  amountCents: number;
  sessionId: string | null;
  paymentIntentId: string | null;
}

/**
 * Verifies a retrieved session (and its PaymentIntent) really belongs to this payment
 * request in TEST mode before Fieldline records any status or receipt.
 * Returns a list of mismatch descriptions (empty = verified).
 */
export function verifyProviderObjects(expected: ExpectedIdentity, session: GatewaySession, pi: GatewayPaymentIntent | null): string[] {
  const problems: string[] = [];
  if (session.object !== 'checkout.session') problems.push('object type');
  if (session.livemode !== false) problems.push('session is not a TEST-mode object');
  if (expected.sessionId && session.id !== expected.sessionId) problems.push('session ID');
  if ((session.currency ?? '').toLowerCase() !== 'usd') problems.push('session currency');
  if (session.amount_total !== expected.amountCents) problems.push('session amount');
  if (session.metadata?.fieldline_request_id !== expected.requestId) problems.push('session request metadata');
  if (session.metadata?.fieldline_reference !== expected.reference) problems.push('session reference metadata');
  if (session.metadata?.fieldline_env !== 'test') problems.push('session environment metadata');
  if (pi) {
    if (pi.object !== 'payment_intent') problems.push('payment intent object type');
    if (pi.livemode !== false) problems.push('payment intent is not a TEST-mode object');
    if (expected.paymentIntentId && pi.id !== expected.paymentIntentId) problems.push('payment intent ID');
    if ((pi.currency ?? '').toLowerCase() !== 'usd') problems.push('payment intent currency');
    if (pi.amount !== expected.amountCents) problems.push('payment intent amount');
    if (pi.metadata?.fieldline_request_id !== expected.requestId) problems.push('payment intent request metadata');
    if (pi.metadata?.fieldline_reference !== expected.reference) problems.push('payment intent reference metadata');
    const charge = typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
    if (charge && charge.livemode !== false) problems.push('charge is not a TEST-mode object');
  }
  return problems;
}

export interface DerivedState {
  status: PaymentStatus;
  method: string;
  providerStatus: string;
  verification: { type: 'amounts' | 'descriptor_code' | null; arrivalDate: string | null; hostedVerificationUrl: string | null } | null;
}

function methodLabel(pi: GatewayPaymentIntent | null): string {
  const pm = pi && typeof pi.payment_method === 'object' ? pi.payment_method : null;
  if (!pm) return '';
  if (pm.type === 'card') {
    const brand = pm.card?.brand ? pm.card.brand.charAt(0).toUpperCase() + pm.card.brand.slice(1) : 'Card';
    return pm.card?.last4 ? `${brand} card ending ${pm.card.last4}` : `${brand} card`;
  }
  if (pm.type === 'us_bank_account') {
    const last4 = pm.us_bank_account?.last4;
    return last4 ? `ACH bank account ending ${last4}` : 'ACH bank account';
  }
  return pm.type;
}

/**
 * Maps authoritative provider objects to a Fieldline payment status.
 * A completed Checkout Session is NOT proof an ACH debit settled: only a PaymentIntent
 * with status "succeeded" yields "paid".
 */
export function deriveState(session: GatewaySession, pi: GatewayPaymentIntent | null): DerivedState {
  const providerStatus = `session:${session.status ?? 'unknown'}/${session.payment_status}${pi ? `/pi:${pi.status}` : ''}`;
  const method = methodLabel(pi);
  if (pi) {
    if (pi.status === 'succeeded') {
      const charge = typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
      if (charge?.disputed) return { status: 'disputed', method, providerStatus, verification: null };
      if (charge && (charge.refunded || (charge.amount > 0 && charge.amount_refunded >= charge.amount))) return { status: 'refunded', method, providerStatus, verification: null };
      return { status: 'paid', method, providerStatus: charge && charge.amount_refunded > 0 ? `${providerStatus}/partially_refunded` : providerStatus, verification: null };
    }
    if (pi.status === 'processing') return { status: 'processing', method, providerStatus, verification: null };
    if (pi.status === 'requires_action' && pi.next_action?.type === 'verify_with_microdeposits') {
      const v = pi.next_action.verify_with_microdeposits;
      return {
        status: 'verification_required',
        method: method || 'ACH bank account',
        providerStatus,
        verification: {
          type: v?.microdeposit_type ?? null,
          arrivalDate: v?.arrival_date ? new Date(v.arrival_date * 1000).toISOString() : null,
          hostedVerificationUrl: v?.hosted_verification_url && /^https:\/\/[a-z0-9.-]*stripe\.com\//i.test(v.hosted_verification_url) ? v.hosted_verification_url : null,
        },
      };
    }
    if (pi.status === 'canceled') return { status: session.status === 'expired' ? 'expired' : 'failed', method, providerStatus, verification: null };
    if (pi.status === 'requires_payment_method' && pi.last_payment_error) {
      if (session.status === 'expired') return { status: 'expired', method, providerStatus, verification: null };
      return { status: 'failed', method, providerStatus, verification: null };
    }
  }
  if (session.status === 'expired') return { status: 'expired', method, providerStatus, verification: null };
  if (session.status === 'complete') {
    // Completed but not settled (e.g. ACH debit initiated). Not paid until the intent succeeds.
    return { status: 'processing', method, providerStatus, verification: null };
  }
  return { status: 'ready', method, providerStatus, verification: null };
}
