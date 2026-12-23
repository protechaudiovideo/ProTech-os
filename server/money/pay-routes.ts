import { prepareDepositConsent, depositConsentSchema, depositOffers, confirmServiceIntent } from '../service/enrollment';
// The client's pay page API (PAY-013..PAY-019), public: /api/public/pay/<token>. The token is the invoice's private,
// unguessable link; nothing here needs a login. Rate-limited, never cached or indexed. It shows one invoice (no
// internal ids, costs or notes), its payment schedule, and takes a card or bank (ACH) payment through Stripe.
// The amount is always the invoice's open balance, worked out here; the browser never sends an amount.
import { Router, type Request } from 'express';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customers, payments, type Invoice } from '@shared/schema';
import { INVOICE_KIND_LABELS, MIN_PAYMENT_CENTS, PAYMENT_METHOD_LABELS, type InvoiceKindValue, type PaymentMethodValue } from '@shared/payments';
import type { Db } from '../db';
import { badRequest, clientIp, conflict, HttpError, notFound, parseBody } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { localDate } from '../lifecycle/store';
import { classifyStripeError } from '../proposals/services/payments/gateway';
import { invoiceIdentity } from './identity';
import { invoiceByToken, requireInvoiceEvidence, scheduleContext } from './invoices';
import { earlierInstructions, getPaymentSettings } from './payment-settings';
import { applyPaymentIntent } from './payments';
import { fakeStripeEnabled, payGateway, stripeState, type StripeState } from './stripe';
import { checkoutFees } from './card-fees';
import { fakeStripe, type FakeOutcome } from './stripe-fake';
import { handleStripeEvent } from './webhooks';

const BUSINESS = { name: 'ProTech Audio & Video', email: null as string | null };

export async function publicInvoiceView(db: Db, inv: Invoice, provider?: StripeState) {
  const settings = await getPaymentSettings(db);
  const state = provider ?? await stripeState(db);
  const [c] = inv.customerId ? await db.select({ name: customers.displayName, firstName: customers.firstName }).from(customers).where(eq(customers.id, inv.customerId)) : [];
  const schedule = await scheduleContext(db, inv.jobId);
  const jobName = inv.jobId ? ((await db.execute<{ name: string; number: string | null }>(sqlJob(inv.jobId, inv.customerId))).rows[0] ?? null) : null;
  const rows = await db.select().from(payments).where(and(eq(payments.invoiceId, inv.id), isNull(payments.voidedAt))).orderBy(asc(payments.receivedAt));
  if ((inv.jobId && !jobName) || rows.some(p => (p.customerId && p.customerId !== inv.customerId) ||
      (p.jobId && p.jobId !== inv.jobId)) || !(await invoiceIdentity(db, inv)))
    throw notFound('This payment link is not valid. Ask ProTech for a new one.');
  const balance = inv.status === 'void' ? 0 : Math.max(0, inv.amountCents - inv.paidCents);
  const open = Math.max(0, balance - inv.pendingCents);
  const closed = ['void', 'paid', 'draft'].includes(inv.status);
  // A corrected observation can withdraw the earned milestone before delivery. A received
  // invoice remains payable on its original terms unless the office voids it.
  const underReview = !closed && !inv.sentAt && !!inv.milestoneId &&
    !(await requireInvoiceEvidence(db, inv).then(() => true, () => false));
  const reason = inv.status === 'void' ? 'This invoice was cancelled.' : inv.status === 'paid' ? 'This invoice is paid. Thank you!'
    : underReview ? 'This installment is under review. Please contact the office.'
    : inv.status === 'draft' ? 'This invoice is not ready yet.'
      : open <= 0 && inv.pendingCents > 0 ? 'Your bank payment is processing. Nothing else is due right now.'
        : open < MIN_PAYMENT_CENTS ? 'Nothing is due online right now.'
          : !state.ready ? 'Online payment is not available right now. Please contact our office for help.'
            : null;
  return {
    business: BUSINESS,
    serviceOffers: open>0 && !closed ? await depositOffers(db,inv) : [],
    invoice: {
      number: inv.number, kind: inv.kind, kindLabel: INVOICE_KIND_LABELS[inv.kind as InvoiceKindValue] ?? 'Invoice', label: inv.label, status: inv.status,
      issuedOn: localDate(inv.issuedAt), dueDate: inv.dueDate, lines: inv.lines.map((l) => ({ label: l.label, amountCents: l.amountCents, detail: l.detail ?? null })),
      amountCents: inv.amountCents, paidCents: inv.paidCents, pendingCents: inv.pendingCents, balanceCents: balance, terms: inv.paymentTerms ?? (await earlierInstructions(db)).terms,
      overdue: balance > 0 && !closed && !!inv.dueDate && inv.dueDate < localDate(),
    },
    customer: { name: c?.name ?? null, firstName: c?.firstName ?? null },
    job: jobName ? { name: jobName.name, number: jobName.number } : null,
    schedule,
    payments: rows.filter((p) => p.status !== 'failed').map((p) => ({
      id: p.id, receivedOn: localDate(p.receivedAt), amountCents: p.amountCents, cardFeeCents: p.surchargeCents, method: p.method,
      methodLabel: PAYMENT_METHOD_LABELS[p.method as PaymentMethodValue] ?? p.method, methodDetail: p.methodDetail, status: p.status,
      providerStatus: p.providerStatus, verifyUrl: p.verifyUrl, refundedCents: p.refundedCents,
    })),
    pay: {
      available: !closed && !reason, reason, amountCents: open, mode: state.mode, fake: state.fake, publishableKey: state.ready ? state.publishableKey : null,
      ...checkoutFees(open, settings, state),
    },
  };
}

const sqlJob = (jobId: string, customerId: string | null) => sql`select name, number from core.projects where id = ${jobId} and customer_id is not distinct from ${customerId}`;

async function limit(db: Db, req: Request, bucket: string, n: number) {
  await rateLimit(db, `pay:${bucket}:${clientIp(req)}`, n, 15 * 60_000);
}

function noStore(res: import('express').Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}

function stripeFailure(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  const c = classifyStripeError(err);
  if (c.kind === 'unknown') return new HttpError(503, 'The payment service did not answer. Please try again in a moment.', 'stripe_unreachable');
  if (c.kind === 'rate_limit') return new HttpError(429, 'Too many tries. Please wait a moment and try again.', 'rate_limited');
  return new HttpError(502, 'The payment service could not start this payment. Please try again, or call us.', 'stripe_rejected');
}

export function publicPayRoutes(db: Db) {
  const r = Router();
  const token = (req: Request) => z.string().max(80).parse(req.params.token);

  // @mcp skip Only a payer using the private invoice link can see checkout details or initiate payment.
  r.get('/:token', async (req, res) => {
    noStore(res);
    await limit(db, req, 'view', 300);
    const inv = await invoiceByToken(db, token(req));
    res.json(await publicInvoiceView(db, inv));
  });

  // Use the same provider state to quote and create the intent. The client never supplies a rate or amount.
  // @mcp skip Only a payer using the private invoice link can see checkout details or initiate payment.
  r.post('/:token/intent', async (req, res) => {
    noStore(res);
    await limit(db, req, 'intent', 40);
    const inv = await invoiceByToken(db, token(req));
    const body = parseBody(z.object({ method: z.enum(['card', 'ach']), consent:depositConsentSchema.optional() }), req);
    const state = await stripeState(db);
    const view = await publicInvoiceView(db, inv, state);
    if (!view.pay.available) throw conflict(view.pay.reason ?? 'This invoice cannot be paid online right now.', 'not_payable');
    const amount = view.pay.amountCents;
    const fee = body.method === 'card' ? view.pay.cardFeeCents : 0;
    const total = amount + fee;
    const key = `protech_${inv.id}_${body.method}_${total}_${fee}_${inv.paidCents}_${inv.pendingCents}_${localDate()}`;
    try {
      const consent=body.consent ? await prepareDepositConsent(db,inv,body.consent,state) : null;
      const pi = await payGateway(state).createPaymentIntent({
        ...(consent?{saveFor:consent.customer}:{}),
        amountCents: total, method: body.method,
        description: `${BUSINESS.name} invoice ${inv.number}${fee ? ' (includes card processing fee)' : ''}`,
        metadata: { protech_invoice_id: inv.id, protech_invoice_number: inv.number, protech_card_fee_cents: String(fee), protech_env: state.mode },
      }, consent?key+"_"+consent.suffix:key);
      if (!pi.client_secret || pi.amount !== total || pi.metadata?.protech_invoice_id !== inv.id ||
        Number(pi.metadata?.protech_card_fee_cents ?? 0) !== fee) throw new HttpError(502, 'The payment service returned something unexpected. Nothing was charged.', 'stripe_mismatch');
      if(consent) {
        if(pi.customer!==consent.customer || pi.setup_future_usage!=='off_session') throw conflict('Could not confirm the authorization setup.');
        await consent.record(pi.id);
      }
      res.json({ intentId: pi.id, clientSecret: pi.client_secret, publishableKey: state.publishableKey, fake: state.fake, method: body.method, amountCents: amount, cardFeeCents: fee, totalCents: total });
    } catch (err) {
      throw stripeFailure(err);
    }
  });

  // After the client pays (or comes back from their bank), read the payment back from Stripe and record it.
  r.post('/:token/refresh', async (req, res) => {
    noStore(res);
    await limit(db, req, 'refresh', 120);
    const inv = await invoiceByToken(db, token(req));
    const body = parseBody(z.object({ intentId: z.string().regex(/^pi_[A-Za-z0-9_]+$/).max(100) }), req);
    const state = await stripeState(db);
    if (!state.ready) throw conflict('Online payment is not available right now.', 'stripe_off');
    const gateway = payGateway(state);
    let payment = null;
    try {
      const pi = await gateway.retrievePaymentIntent(body.intentId);
      if (pi.metadata?.protech_invoice_id !== inv.id) throw notFound('That payment is not for this invoice.');
      payment = await applyPaymentIntent(db, pi, gateway, state.mode === 'live');
      if (pi.status==='succeeded' && pi.setup_future_usage==='off_session') {
        await confirmServiceIntent(db,'payment_intent.succeeded',pi.id,state.mode==='live').catch(()=>console.warn('[service] Method verification pending'));
      }
      res.json({ status: payment?.status ?? null, providerStatus: payment?.providerStatus ?? null, paymentId: payment?.id ?? null, failure: payment?.failureReason ?? pi.last_payment_error?.message ?? null, view: await publicInvoiceView(db, await invoiceByToken(db, token(req))) });
    } catch (err) {
      throw stripeFailure(err);
    }
  });

  r.get('/:token/receipt/:paymentId', async (req, res) => {
    noStore(res);
    await limit(db, req, 'view', 300);
    const inv = await invoiceByToken(db, token(req));
    const id = z.string().uuid().safeParse(req.params.paymentId);
    if (!id.success) throw notFound('No such receipt.');
    const [p] = await db.select().from(payments).where(and(eq(payments.id, id.data), eq(payments.invoiceId, inv.id), isNull(payments.voidedAt)));
    if (!p || p.status === 'failed') throw notFound('No such receipt.');
    const view = await publicInvoiceView(db, inv);
    res.json({
      ...view,
      authorizations: p.provider==='stripe' && inv.kind==='deposit' ? (await db.execute(sql`
        select a.terms,a.verified_at,a.revoked_at from core.service_authorizations a
        join core.service_contracts c on c.id=a.contract_id where a.intent_id=${p.providerRef}
        and c.customer_id=${inv.customerId} and c.job_id=${inv.jobId} order by c.number`)).rows : [],
      receipt: {
        id: p.id, receivedOn: localDate(p.receivedAt), amountCents: p.amountCents, cardFeeCents: p.surchargeCents, appliedCents: p.appliedCents, method: p.method,
        methodLabel: PAYMENT_METHOD_LABELS[p.method as PaymentMethodValue] ?? p.method, methodDetail: p.methodDetail, status: p.status, providerStatus: p.providerStatus,
        refundedCents: p.refundedCents, reference: p.provider === 'stripe' ? p.providerRef?.slice(-10).toUpperCase() ?? null : p.providerRef,
      },
    });
  });

  // ---- Tests and local runs only: play Stripe's part (the client paying, a bank payment clearing). ----
  r.post('/:token/fake/:action', async (req, res) => {
    const state = await stripeState(db);
    if (!fakeStripeEnabled() || !state.fake) throw notFound();
    const inv = await invoiceByToken(db, token(req));
    const body = parseBody(z.object({ intentId: z.string().max(100), outcome: z.enum(['succeeded', 'processing', 'failed', 'verify']).optional() }), req);
    const pi = fakeStripe.intents.get(body.intentId);
    if (!pi || pi.metadata?.protech_invoice_id !== inv.id) throw notFound();
    let next;
    if (req.params.action === 'confirm') next = fakeStripe.confirm(pi.id, (body.outcome ?? 'succeeded') as FakeOutcome);
    else if (req.params.action === 'settle') next = fakeStripe.settle(pi.id);
    else if (req.params.action === 'bounce') next = fakeStripe.bounce(pi.id);
    else throw badRequest('Unknown action.');
    const type = next.status === 'succeeded' ? 'payment_intent.succeeded' : next.status === 'processing' ? 'payment_intent.processing' : next.status === 'requires_action' ? 'payment_intent.requires_action' : 'payment_intent.payment_failed';
    await handleStripeEvent(db, fakeStripe.event(type, next));
    res.json({ status: next.status });
  });

  return r;
}
