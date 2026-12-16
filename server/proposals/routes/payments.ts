// Owned by the Stripe payments slice.
// Scope: /api/payments* — Stripe TEST-mode embedded checkout for accepted-project milestones.
import type { Hono } from 'hono';
import { readJson, requireOwner, type AppEnv } from '../http/hono';
import {
  createPaymentRequest,
  createRequestSchema,
  paymentReceipt,
  paymentsOverview,
  refreshPayment,
  startCheckout,
  verifyMicrodeposits,
  verifySchema,
} from '../services/payments/service';

export function registerPaymentRoutes(app: Hono<AppEnv>): void {
  /** Overview: configuration status, sanitized requests, aggregates and payable project milestones. */
  app.get('/api/payments', async (c) => {
    const p = requireOwner(c);
    return c.json(await paymentsOverview(c.get('ctx'), p));
  });

  /** Create (or reuse) the request for {projectId, milestone}. Amounts are derived server-side; any client amount is ignored. */
  app.post('/api/payments', async (c) => {
    const p = requireOwner(c);
    const body = await readJson(c, createRequestSchema, 16_000);
    const result = await createPaymentRequest(c.get('ctx'), p, body);
    return c.json(result, result.created ? 201 : 200);
  });

  /** Create or reuse a verified embedded Checkout Session. Returns only what the browser needs. */
  app.post('/api/payments/:id/checkout', async (c) => {
    const p = requireOwner(c);
    const r = await startCheckout(c.get('ctx'), p, c.req.param('id'));
    return c.json({ clientSecret: r.clientSecret, sessionId: r.sessionId, publishableKey: r.publishableKey, status: r.status, reused: r.reused });
  });

  /** Reconcile authoritative processor status. */
  app.post('/api/payments/:id/refresh', async (c) => {
    const p = requireOwner(c);
    return c.json(await refreshPayment(c.get('ctx'), p, c.req.param('id')));
  });

  /** Verify bank microdeposits: {descriptorCode:"SMxxxx"} or {amounts:[cents, cents]}. */
  app.post('/api/payments/:id/verify', async (c) => {
    const p = requireOwner(c);
    const body = await readJson(c, verifySchema, 4_000);
    return c.json(await verifyMicrodeposits(c.get('ctx'), p, c.req.param('id'), body));
  });

  /** Plain-text TEST receipt for a paid request. */
  app.get('/api/payments/:id/receipt.txt', async (c) => {
    const p = requireOwner(c);
    const { filename, text } = await paymentReceipt(c.get('ctx'), p, c.req.param('id'));
    c.header('Content-Type', 'text/plain; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${filename}"`);
    return c.body(text);
  });
}
