// Customer links (plan §2, §5): one reusable link per customer that Ben can replace or revoke.
// It shows the customer's proposals and signatures (filled in as those modules arrive in Phase 3).
// Only a hash of the link is stored; replacing a link revokes the old one at once.
import { Router } from 'express';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { customerLinks, customers, timelineEvents } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { randomToken, sha256 } from '../lib/crypto';
import { forbidden, notFound, uuidParam } from '../lib/http';
import { canShareDestination } from '../proposals/portal/release';
import { currentPrincipal, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { addTimeline, timelineContent, timelineVisibility } from './timeline';

/** Creates a link for the customer (any earlier one stops working). Returns the token, shown once. */
export async function issueCustomerLink(db: Db, customerId: string, userId: string): Promise<string> {
  const token = randomToken();
  await db.transaction(async (tx) => {
    await tx.update(customerLinks).set({ revokedAt: new Date() }).where(and(eq(customerLinks.customerId, customerId), isNull(customerLinks.revokedAt)));
    await tx.insert(customerLinks).values({ customerId, tokenHash: sha256(token), createdById: userId });
  });
  await addTimeline(db, { customerId, kind: 'link', title: 'Customer link created (any earlier link stopped working)', actorUserId: userId });
  return token;
}

export async function hasActiveCustomerLink(db: Db, customerId: string): Promise<boolean> {
  const [link] = await db.select({ id: customerLinks.id }).from(customerLinks).where(and(eq(customerLinks.customerId, customerId), isNull(customerLinks.revokedAt))).limit(1);
  return Boolean(link);
}

/** The customer a link token opens (404 when the link is unknown or turned off). */
export async function customerForLinkToken(db: Db, token: string): Promise<{ customerId: string; name: string }> {
  if (token.length < 20) throw notFound('This link is not valid.');
  const [link] = await db.select().from(customerLinks).where(and(eq(customerLinks.tokenHash, sha256(token)), isNull(customerLinks.revokedAt)));
  if (!link) throw notFound('This link is not valid. Ask ProTech for a new one.');
  const [c] = await db.select({ name: customers.displayName }).from(customers).where(eq(customers.id, link.customerId));
  if (!c) throw notFound('This link is not valid.');
  return { customerId: link.customerId, name: c.name };
}

/** Other modules add a section to the customer's page (e.g. Proposals: the proposals shared with them). */
type LinkSection = (db: Db, customerId: string) => Promise<unknown>;
const linkSections = new Map<string, LinkSection>();
export function registerCustomerLinkSection(name: string, fn: LinkSection) {
  linkSections.set(name, fn);
}

export async function customerLinkStatus(db: Db, customerId: string) {
  const [link] = await db.select({ createdAt: customerLinks.createdAt }).from(customerLinks)
    .where(and(eq(customerLinks.customerId, customerId), isNull(customerLinks.revokedAt)))
    .orderBy(desc(customerLinks.createdAt)).limit(1);
  return { active: Boolean(link), createdAt: link?.createdAt ?? null };
}

export function customerLinkRoutes(db: Db) {
  const r = Router();

  // @mcp crm_customer_link_status
  r.get('/customers/:id/link', requireModule('crm', 'view'), async (req, res) => {
    const customerId = uuidParam.parse(req.params.id);
    res.json(await customerLinkStatus(db, customerId));
  });

  // Creates a link, or replaces the current one. The full link is shown once.
  r.post('/customers/:id/link', requireModule('crm', 'manage'), async (req, res) => {
    const customerId = uuidParam.parse(req.params.id);
    const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
    if (!c) throw notFound();
    const p = currentPrincipal(req);
    if (!await canShareDestination(db, p, { customerId })) throw forbidden('Only the owner can replace a link containing a pending proposal.');
    const token = await issueCustomerLink(db, customerId, p.userId);
    await audit(db, req, { module: 'crm', action: 'customer_link.created', entity: 'customer', entityId: customerId });
    const base = env().APP_URL ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
    res.status(201).json({ url: `${base}/c/${token}` });
  });

  r.delete('/customers/:id/link', requireModule('crm', 'manage'), async (req, res) => {
    const customerId = uuidParam.parse(req.params.id);
    const p = currentPrincipal(req);
    const revoked = await db.update(customerLinks).set({ revokedAt: new Date() }).where(and(eq(customerLinks.customerId, customerId), isNull(customerLinks.revokedAt))).returning();
    if (revoked.length) {
      await addTimeline(db, { customerId, kind: 'link', title: 'Customer link turned off', actorUserId: p.userId });
      await audit(db, req, { module: 'crm', action: 'customer_link.revoked', entity: 'customer', entityId: customerId });
    }
    res.json({ ok: true });
  });

  return r;
}

/** Public, no login: what the customer sees through their link. Never shows internal data. */
export function publicCustomerRoutes(db: Db) {
  const r = Router();
  r.get('/customer-link/:token', async (req, res) => {
    const token = String(req.params.token ?? '');
    const found = await customerForLinkToken(db, token);
    const link = { customerId: found.customerId };
    const c = { name: found.name };
    // Proposals and signatures arrive with the Proposals and Sign modules (Phase 3); their events show here.
    const docs = await db
      .select({ kind: timelineEvents.kind, title: timelineContent(null).title, occurredAt: timelineEvents.occurredAt })
      .from(timelineEvents)
      .where(and(eq(timelineEvents.customerId, link.customerId), inArray(timelineEvents.kind, ['proposal', 'signature']), timelineVisibility(null)))
      .orderBy(desc(timelineEvents.occurredAt));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    const sections: Record<string, unknown> = {};
    for (const [name, fn] of linkSections) {
      try {
        const value = await fn(db, link.customerId);
        // Empty sections are left out, so a page with nothing from a module looks as it always did.
        if (value != null && !(Array.isArray(value) && value.length === 0)) sections[name] = value;
      } catch (err) {
        console.error(`[customer-link] section ${name} failed`, err instanceof Error ? err.message : err);
      }
    }
    res.json({ customerName: c.name, proposals: docs.filter((d) => d.kind === 'proposal'), signatures: docs.filter((d) => d.kind === 'signature'), ...sections });
  });
  return r;
}
