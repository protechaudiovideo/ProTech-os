// Stripe webhooks (PAY-022): POST /api/webhooks/stripe with the raw body, checked against STRIPE_WEBHOOK_SECRET.
// Each event is handled once (core.stripe_events). The event only says "something changed": the PaymentIntent is
// read back from Stripe before anything is recorded, so a forged or stale event body can never mark an invoice paid.
//   payment_intent.succeeded / .processing / .payment_failed / .requires_action / .canceled
//   checkout.session.completed (a session made for one of our invoices)
//   charge.refunded, charge.dispute.created
// Events for anything that is not a ProTech OS invoice (e.g. Fieldline's own test deposits) are recorded as ignored.
import express, { Router } from 'express';
import { and, eq, lt, or } from 'drizzle-orm';
import { payments, stripeEvents } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { serviceEvent } from '../service/billing';
import { applyPaymentIntent } from './payments';
import { payGateway, stripeState, verifyStripeWebhook, type StripeEventLike } from './stripe';

export type EventOutcome = 'processed' | 'ignored' | 'duplicate' | 'error';

async function settle(db: Db, e: StripeEventLike, status: 'processed' | 'ignored' | 'error', detail: string | null) {
  await db.update(stripeEvents).set({ status, detail: detail?.slice(0, 500) ?? null }).where(eq(stripeEvents.id, e.id));
}

/** Handles one verified event. Errors are kept so Stripe's retry runs it again. */
export async function handleStripeEvent(db: Db, e: StripeEventLike): Promise<EventOutcome> {
  const [claimed] = await db.insert(stripeEvents).values({ id: e.id, type: e.type, livemode: e.livemode, status: 'processing' }).onConflictDoNothing().returning();
  if (!claimed) {
    const [retry] = await db.update(stripeEvents).set({status:'processing',receivedAt:new Date()}).where(and(
      eq(stripeEvents.id,e.id),or(eq(stripeEvents.status,'error'),and(eq(stripeEvents.status,'processing'),
      lt(stripeEvents.receivedAt,new Date(Date.now()-300_000)))))).returning();
    if (!retry) {
      const [seen] = await db.select().from(stripeEvents).where(eq(stripeEvents.id,e.id));
      return seen?.status === 'processing' ? 'error' : 'duplicate';
    }
  }
  try {
    // This endpoint uses the direct account, never a Connect or organization sub-account.
    if (('account' in e && e.account) || ('context' in e && e.context)) {
      await settle(db,e,'ignored','Unexpected Stripe account'); return 'ignored';
    }
    const state = await stripeState(db);
    if (!state.ready) { await settle(db, e, 'error', `Stripe is not taking payments (${state.label})`); return 'error'; }
    if (e.livemode !== (state.mode === 'live')) { await settle(db, e, 'ignored', `A ${e.livemode ? 'live' : 'test'} event while ProTech OS runs in ${state.mode} mode`); return 'ignored'; }
    const o = e.data.object as Record<string, unknown>;
    let piId: string | null = null;
    if (e.type.startsWith('payment_intent.')) {
      piId = (o.metadata as Record<string, string> | undefined)?.protech_invoice_id ? String(o.id) : null;
    } else if (e.type === 'checkout.session.completed') {
      piId = (o.metadata as Record<string, string> | undefined)?.protech_invoice_id && typeof o.payment_intent === 'string' ? o.payment_intent : null;
    } else if (e.type.startsWith('charge.') || e.type.startsWith('refund.')) {
      const ref = typeof o.payment_intent === 'string' ? o.payment_intent : null;
      if (ref) {
        const [known] = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.provider, 'stripe'), eq(payments.providerRef, ref)));
        piId = known ? ref : null;
      }
    }
    if (!piId && await serviceEvent(db,e.type,o,e.livemode)) {
      await settle(db,e,'processed','Service event reconciled'); return 'processed';
    }
    if (!piId) { await settle(db, e, 'ignored', 'Not a ProTech OS invoice payment'); return 'ignored'; }
    const gateway = payGateway(state);
    const pi = await gateway.retrievePaymentIntent(piId);
    const row = await applyPaymentIntent(db, pi, gateway, state.mode === 'live');
    await serviceEvent(db,e.type,o,e.livemode);
    await settle(db, e, row ? 'processed' : 'ignored', row ? `${row.status} ${row.id}` : 'Nothing to record');
    return row ? 'processed' : 'ignored';
  } catch {
    await settle(db, e, 'error', 'Stripe reconciliation failed');
    console.error('stripe webhook failed', e.type);
    return 'error';
  }
}

export function stripeWebhookRoutes(db: Db) {
  const r = Router();
  r.post('/', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    const secret = env().STRIPE_WEBHOOK_SECRET?.trim();
    if (!secret) { res.status(503).json({ error: 'Stripe webhooks are not set up (STRIPE_WEBHOOK_SECRET).' }); return; }
    const sig = req.get('stripe-signature');
    let event: StripeEventLike;
    try {
      if (!sig || !Buffer.isBuffer(req.body)) throw new Error('no signature');
      event = verifyStripeWebhook(req.body, sig, secret);
    } catch {
      res.status(400).json({ error: 'Invalid signature.' });
      return;
    }
    const outcome = await handleStripeEvent(db, event);
    if (outcome === 'error') { res.status(503).json({ received: true, retry: true }); return; }
    res.json({ received: true, outcome });
  });
  return r;
}
