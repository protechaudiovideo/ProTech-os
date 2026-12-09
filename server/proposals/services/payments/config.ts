import type { AppConfig } from '../../config';
import { sha256Hex } from '../../ids';

/**
 * Stripe configuration check. Fieldline baseline is TEST MODE ONLY: live keys,
 * mixed test/live keys and malformed keys are rejected before any provider call.
 */
export interface StripeSetup {
  configured: boolean;
  /** Human-readable, secret-free setup issues. */
  issues: string[];
  /** True when any configured key is a live key (always rejected). */
  liveKeyRejected: boolean;
  /** pk_test_ key safe to send to the browser (null unless fully configured). */
  publishableKey: string | null;
  /** Server-only secret key (null unless fully configured). */
  secretKey: string | null;
  /** sha256 of the secret key: identifies which key created a session, never the key itself. */
  keyHash: string | null;
}

const LIVE_SECRET = /^(sk|rk)_live_/;
const TEST_SECRET = /^(sk|rk)_test_[A-Za-z0-9_]{8,}$/;
const LIVE_PUBLISHABLE = /^pk_live_/;
const TEST_PUBLISHABLE = /^pk_test_[A-Za-z0-9_]{8,}$/;

export function stripeSetup(config: Pick<AppConfig, 'stripe'>): StripeSetup {
  const sk = config.stripe.secretKey;
  const pk = config.stripe.publishableKey;
  const issues: string[] = [];
  let live = false;
  if (!sk) issues.push('STRIPE_TEST_SECRET_KEY is not set.');
  else if (LIVE_SECRET.test(sk)) {
    live = true;
    issues.push('STRIPE_TEST_SECRET_KEY is a LIVE key. Fieldline only accepts Stripe test keys (sk_test_… or rk_test_…) in this release.');
  } else if (!TEST_SECRET.test(sk)) issues.push('STRIPE_TEST_SECRET_KEY is not a Stripe test secret key (expected sk_test_… or rk_test_…).');
  if (!pk) issues.push('STRIPE_TEST_PUBLISHABLE_KEY is not set.');
  else if (LIVE_PUBLISHABLE.test(pk)) {
    live = true;
    issues.push('STRIPE_TEST_PUBLISHABLE_KEY is a LIVE key. Use the pk_test_… key from the same Stripe sandbox.');
  } else if (!TEST_PUBLISHABLE.test(pk)) issues.push('STRIPE_TEST_PUBLISHABLE_KEY is not a Stripe test publishable key (expected pk_test_…).');
  if (sk && pk && (LIVE_SECRET.test(sk) !== LIVE_PUBLISHABLE.test(pk))) {
    issues.push('The secret and publishable keys are from different environments (one test, one live).');
  }
  const configured = issues.length === 0 && !!sk && !!pk;
  return {
    configured,
    issues,
    liveKeyRejected: live,
    publishableKey: configured ? pk! : null,
    secretKey: configured ? sk! : null,
    keyHash: configured ? sha256Hex(`stripe:${sk}`) : null,
  };
}
