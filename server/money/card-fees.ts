import { cardFeeCents, type CardFeeReview, type PaymentSettings } from '@shared/payments';
import { env } from '../env';
import type { StripeState } from './stripe';

// The card is entered after the payment intent is created. Neither the saved
// preference nor a ready Stripe account proves the funding type or eligibility.
// Only the in-process fixture simulates an eligible credit card before checkout.
export function cardFeeReview(settings: PaymentSettings, stripe: StripeState): CardFeeReview {
  const configured = settings.cardFeeEnabled && settings.cardFeePercent > 0;
  const local = env().NODE_ENV !== 'production' && !env().VERCEL_ENV && env().STRIPE_PAYMENTS_ENABLED !== 'true';
  const simulate = configured && local && stripe.fake && stripe.ready && stripe.mode === 'test' &&
    !stripe.liveKeys && !stripe.livePayments && !settings.livePayments && !stripe.stripePaymentsEnabled;
  return {
    status: !configured ? 'off' : simulate ? 'simulation' : 'unverified',
    customerPercent: 0,
    simulatedPercent: simulate ? settings.cardFeePercent : 0,
  };
}

export function checkoutFees(amountCents: number, settings: PaymentSettings, stripe: StripeState) {
  const review = cardFeeReview(settings, stripe);
  const cardFeePercent = review.status === 'simulation' ? review.simulatedPercent : review.customerPercent;
  return { cardFeePercent, cardFeeCents: cardFeeCents(amountCents, { cardFeeEnabled: cardFeePercent > 0, cardFeePercent }), achFeeCents: 0 };
}
