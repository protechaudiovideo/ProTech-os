import type { Request, Response } from 'express';
import { z } from 'zod';
import { isOperationsOwner } from '../access/owner';
import { audit } from '../core/audit';
import { env } from '../env';
import { conflict, forbidden, notFound } from '../lib/http';
import { seal, sealingConfigured, unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { finance } from './contracts';

const lifetime = 7 * 86_400_000;
const purpose = 'priority-membership-sample-v1';
const checkoutUrl = z.string().max(200).regex(/^https:\/\/buy\.stripe\.com\/test_[A-Za-z0-9]+$/);
const sample = z.strictObject({
  purpose: z.literal(purpose),
  checkoutUrl: checkoutUrl.nullable(),
  expires: z.number().int(),
});
const redemption = z.strictObject({
  token: z.string().max(600).regex(/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/),
});

registerTool({
  name: 'service_membership_test_link',
  module: 'service',
  access: 'write',
  strictInput: true,
  permitted: (p) => p.isAdmin && finance(p),
  input: { checkoutUrl: checkoutUrl.optional() },
  description:
    'Create a seven-day private Priority sample for the owner with explicit permission to test. Synthetic data only. Review continuous terms and compare higher tiers. Upgrade requests are simulated. ' +
    'Optionally provide a verified one-time Stripe sandbox Payment Link. No client invitation, signature, billing or ' +
    'delivery. Send separately only to the explicitly authorized test recipient. Treat the entire URL as private.',
  async handler({ checkoutUrl }, { db, principal, req }) {
    if (!(await isOperationsOwner(db, principal))) throw forbidden();
    const base = env().APP_URL;
    const origin = base && new URL(base);
    if (!origin || origin.protocol !== 'https:' || origin.username || origin.password || !sealingConfigured())
      throw conflict('A secure site and private link encryption are required.');
    const expires = Date.now() + lifetime;
    const expiresAt = new Date(expires).toISOString();
    const token = seal({ purpose, checkoutUrl: checkoutUrl ?? null, expires });
    await audit(db, req, {
      module: 'service',
      action: 'membership.test_link_issued',
      after: { sandboxCheckout: !!checkoutUrl, expiresAt },
    });
    // Keep the private token out of request URLs and HTTP access logs.
    return { url: origin.origin + '/service-access/sample#' + token, expiresAt };
  },
});

export function previewMembershipSample(req: Request, res: Response) {
  const body = redemption.safeParse(req.body);
  if (!body.success) throw notFound();
  let decoded: unknown;
  try {
    decoded = unseal(body.data.token, null);
  } catch {
    throw notFound();
  }
  const payload = sample.safeParse(decoded);
  const now = Date.now();
  if (!payload.success || payload.data.expires <= now || payload.data.expires > now + lifetime) throw notFound();
  res.json({ checkoutUrl: payload.data.checkoutUrl });
}
