// Client portal routes (docs/features/client-portal.md):
//   /api/client-portal/...          signed in: settings (admins), send / copy link and status for proposals
//                                   (Proposals edit) and change orders (project managers and admins who see money)
//   /api/public/portal/:token/...   the client's pages: no login (the link is the key), rate-limited, never cached
//                                   or indexed. Signing itself goes through ProTech Sign's own /api/public/sign/<token>.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { staffLedger } from '../../money/agent-views';
import { documentPayment } from './settlement';
import { runsJobs, seesMoney } from '@shared/lifecycle';
import { clientDocuments, clientSends } from '@shared/schema';
import type { Db } from '../../db';
import { currentPrincipal, requireAdmin, requireModule } from '../../access/middleware';
import { isOperationsOwner } from '../../access/owner';
import type { Principal } from '../../access/permissions';
import { audit } from '../../core/audit';
import { conflict, forbidden, HttpError, notFound, parseBody, uuidParam } from '../../lib/http';
import { portalGuide } from '../../service/owner-guide';
import { serveGuidePdf, serveGuideWeb } from '../../money/guide-pdf';
import { rateLimit } from '../../lib/rate-limit';
import { AppError } from '../http/errors';
import { os } from '../os/context';
import { acceptChangeOrder, declineChangeOrder, payChangeOrder, portalChangeOrder, sendChangeOrder, viewChangeOrder } from './change-order';
import { documentStatus, findDocument } from './documents';
import { invoicePay, portalAsset, portalOverview, signedPdf, touchPortal } from './portal';
import { acceptProposal, portalProposal, priceProposal, proposalDeposit, recipientsFor, sendProposal, sendView, viewProposal } from './proposal';
import { downloadProposal } from './proposal-download';
import { channelStatus, getPortalSettings, savePortalSettings } from './settings';
import { canShareDestination } from './release';
import { deliveryReviews, verifyDelivery } from './delivery';
import { portalFor, portalForToken, portalLinkForJob, portalUrl } from './tokens';
import './money-mirror';

const idParam = (v: unknown) => z.string().min(1).max(100).regex(/^[A-Za-z0-9_\-:.]+$/).parse(v);
const session = (p: Principal) => p.via === 'session';

function translate(err: unknown, _req: Request, _res: Response, next: NextFunction) {
  if (err instanceof AppError) return next(new HttpError(err.status, err.message, err.code));
  if (err instanceof z.ZodError) return next(new HttpError(400, err.issues[0]?.message ?? 'Invalid request.', 'invalid'));
  next(err);
}

const sendBody = z.object({
  message: z.string().max(4000).optional(),
  emails: z.array(z.string().trim().email('Check the email address.').max(254)).max(10).default([]),
  phones: z.array(z.string().trim().min(7).max(30)).max(10).default([]),
  reviewed: z.array(z.string().uuid()).max(20).optional(),
});

async function sendsFor(db: Db, documentId: string | null) {
  if (!documentId) return [];
  return (await db.select().from(clientSends).where(eq(clientSends.documentId, documentId)).orderBy(desc(clientSends.createdAt)).limit(30)).map(sendView);
}

async function statusFor(db: Db, p: Principal, d: Awaited<ReturnType<typeof findDocument>>) {
  const s = documentStatus(d);
  if (!s || !d?.acceptedAt || !staffLedger(p)) return s;
  return { ...s, paidAt: (await documentPayment(db, d)).paidAt };
}

export function clientPortalRoutes(db: Db) {
  const r = Router();

  r.get('/settings', requireAdmin, async (_req, res) => {
    const s = await getPortalSettings(db);
    res.json({ settings: s, status: channelStatus(s) });
  });

  r.put('/settings', requireAdmin, async (req, res) => {
    const body = parseBody(z.object({
      emailEnabled: z.boolean().optional(), smsEnabled: z.boolean().optional(),
      fromEmail: z.union([z.literal(''), z.string().trim().email('Enter a valid send-from address.')]).optional(),
      fromName: z.string().trim().max(120).optional(), replyTo: z.union([z.literal(''), z.string().trim().email('Enter a valid reply-to address.')]).optional(),
      remindAfterDays: z.number().int().min(1).max(60).nullable().optional(), remindMax: z.number().int().min(1).max(5).optional(),
      proposalMessage: z.string().max(4000).optional(), changeOrderMessage: z.string().max(4000).optional(),
    }), req);
    const before = await getPortalSettings(db);
    const after = await savePortalSettings(db, body, currentPrincipal(req).userId);
    await audit(db, req, { module: 'core', action: 'client_portal.settings_updated', entity: 'client_portal_settings', entityId: 'default', before, after });
    res.json({ settings: after, status: channelStatus(after) });
  });

  // ---------- Proposals ----------

  // @mcp proposals_sharing_status
  r.get('/proposals/:quoteId', requireModule('proposals', 'view'), async (req, res) => {
    const quoteId = idParam(req.params.quoteId);
    const p = currentPrincipal(req);
    const d = await findDocument(db, 'proposal', quoteId);
    const { ctx, tenantId } = await os();
    const ref = await ctx.db.prepare('SELECT c.customer_id FROM quotes q JOIN opportunities o ON o.id = q.opportunity_id JOIN clients c ON c.id = o.client_id WHERE q.tenant_id = ? AND q.id = ?').get(tenantId, quoteId) as { customer_id: string | null } | undefined;
    if (!ref) throw notFound('Proposal not found.');
    const pub = d ? await ctx.db.prepare('SELECT id FROM publications WHERE tenant_id = ? AND quote_id = ? AND shared_at IS NOT NULL ORDER BY shared_at DESC, created_at DESC LIMIT 1').get(tenantId, quoteId) as { id: string } | undefined : undefined;
    const canRelease = session(p) && await isOperationsOwner(db, p);
    const base = d && canRelease ? await portalLinkForJob(db, d.jobId, req) : null;
    res.setHeader('Cache-Control', 'no-store');
    const settings = await getPortalSettings(db);
    res.json({
      canRelease, document: await statusFor(db, p, d), sends: await sendsFor(db, d?.id ?? null), link: base && pub ? `${base}/proposals/${pub.id}` : null,
      reviews: canRelease ? await deliveryReviews(db, d) : [],
      recipients: await recipientsFor(db, ref.customer_id), channels: channelStatus(settings), defaultMessage: settings.proposalMessage,
    });
  });

  for (const mode of ['send', 'link'] as const) {
    r.post(`/proposals/:quoteId/${mode}`, requireModule('proposals', 'edit'), async (req, res) => {
      const p = currentPrincipal(req);
      if (!session(p)) throw forbidden('Only a signed-in person can send a proposal to a client.');
      const body = mode === 'send' ? parseBody(sendBody, req) : { emails: [], phones: [] };
      const quoteId = idParam(req.params.quoteId);
      const out = await sendProposal(db, req, p, quoteId, { ...body, mode });
      const action = mode === 'link' ? 'client_portal.proposal_link'
        : out.sends.some(s => s.status === 'sent') ? 'client_portal.proposal_sent' : 'client_portal.proposal_attempted';
      await audit(db, req, { module: 'proposals', action, entity: 'quote', entityId: quoteId, after: { sends: out.sends.map((s) => ({ channel: s.channel, status: s.status })) } });
      res.json(out);
    });
  }

  // ---------- Change orders ----------

  const coAccess = (p: Principal, write: boolean) => {
    if (!seesMoney(p) || !(runsJobs(p) || p.isAdmin) || (write && !session(p))) throw forbidden('Only a project manager or an admin can send a change order to the client.');
  };

  // @mcp skip Verifying provider evidence updates the send history and requires the original release authority in a signed-in session. Read stored results through proposals_sharing_status or change_order_list.
  r.post('/:kind/:id/check-delivery', async (req, res) => {
    const p = currentPrincipal(req);
    if (!session(p)) throw forbidden('Checking delivery requires a signed-in person.');
    const kind = z.enum(['proposals', 'change-orders']).parse(req.params.kind);
    if (kind === 'proposals') {
      if (!atLeast(p.access.proposals ?? 'none', 'edit') || !await isOperationsOwner(db, p)) throw forbidden();
    } else coAccess(p, true);
    const { attemptId } = parseBody(z.object({ attemptId: z.string().uuid() }).strict(), req);
    const doc = await findDocument(db, kind === 'proposals' ? 'proposal' : 'change_order', idParam(req.params.id));
    if (!doc) throw notFound('Document not found.');
    if (kind === 'change-orders' && (!doc.changeOrderId || !doc.customerId ||
        await customerOfChangeOrder(db, doc.changeOrderId) !== doc.customerId ||
        !await canShareDestination(db, p, { jobId: doc.jobId }))) throw forbidden();
    const send = await verifyDelivery(db, doc, attemptId);
    await audit(db, req, { module: kind === 'proposals' ? 'proposals' : 'crm', action: 'client_portal.delivery_verified',
      entity: 'client_send', entityId: send.id, after: { channel: send.channel, status: send.status } });
    res.json({ status: send.status });
  });

  // @mcp change_order_list
  r.get('/change-orders/:coId', async (req, res) => {
    const p = currentPrincipal(req);
    coAccess(p, false);
    if (!session(p)) throw forbidden('Private links require an office session.');
    const coId = uuidParam.parse(req.params.coId);
    const d = await findDocument(db, 'change_order', coId);
    const customerId = await customerOfChangeOrder(db, coId);
    if (d && (!customerId || d.customerId !== customerId || d.changeOrderId !== coId)) throw conflict('Check the original change and its customer.');
    res.setHeader('Cache-Control','no-store');
    const base = d && await canShareDestination(db, p, { jobId: d.jobId }) ? await portalLinkForJob(db, d.jobId, req) : null;
    const settings = await getPortalSettings(db);
    res.json({
      document: await statusFor(db, p, d), sends: await sendsFor(db, d?.id ?? null), link: base ? `${base}/change-orders/${coId}` : null,
      reviews: base ? await deliveryReviews(db, d) : [],
      recipients: await recipientsFor(db, customerId), channels: channelStatus(settings), defaultMessage: settings.changeOrderMessage,
    });
  });

  for (const mode of ['send', 'link'] as const) {
    r.post(`/change-orders/:coId/${mode}`, async (req, res) => {
      const p = currentPrincipal(req);
      coAccess(p, true);
      const body = mode === 'send' ? parseBody(sendBody, req) : { emails: [], phones: [] };
      const coId = uuidParam.parse(req.params.coId);
      const out = await sendChangeOrder(db, req, p, coId, { ...body, mode });
      const action = mode === 'link' ? 'client_portal.change_order_link'
        : out.sends.some(s => s.status === 'sent') ? 'client_portal.change_order_sent' : 'client_portal.change_order_attempted';
      await audit(db, req, { module: 'crm', action, entity: 'change_order', entityId: coId, after: { sends: out.sends.map((s) => ({ channel: s.channel, status: s.status })) } });
      res.json(out);
    });
  }

  // ---------- The job's portal link ----------

  r.get('/jobs/:jobId', async (req, res) => {
    const p = currentPrincipal(req);
    if (!(runsJobs(p) || atLeast(p.access.proposals ?? 'none', 'view'))) throw forbidden();
    const jobId = uuidParam.parse(req.params.jobId);
    const docs = await db.select().from(clientDocuments).where(eq(clientDocuments.jobId, jobId)).orderBy(desc(clientDocuments.createdAt));
    const canShare = session(p) && await canShareDestination(db, p, { jobId });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ link: canShare ? await portalLinkForJob(db, jobId, req) : null, documents: await Promise.all(docs.map((d) => statusFor(db, p, d))) });
  });

  /** A new link for the job's portal (the old one stops working at once). */
  r.post('/jobs/:jobId/new-link', async (req, res) => {
    const p = currentPrincipal(req);
    if (!session(p) || !(p.isAdmin || p.access.projects === 'manage')) throw forbidden('Only an admin or a project manager can replace the portal link.');
    const jobId = uuidParam.parse(req.params.jobId);
    const [job] = (await db.execute<{ customer_id: string | null }>(sqlJob(jobId))).rows;
    if (!job) throw notFound('Job not found.');
    if (!await canShareDestination(db, p, { jobId })) throw forbidden('Only the owner can replace a link containing a pending proposal.');
    const { token } = await portalFor(db, jobId, job.customer_id, p.userId, { replace: true });
    await audit(db, req, { module: 'crm', action: 'client_portal.link_replaced', entity: 'job', entityId: jobId });
    res.json({ link: portalUrl(token, req) });
  });

  r.use(translate);
  return r;
}

const sqlJob = (jobId: string) => sql`select customer_id from core.projects where id = ${jobId}`;

async function customerOfChangeOrder(db: Db, coId: string): Promise<string | null> {
  const [r] = (await db.execute<{ customer_id: string | null }>(sql`select p.customer_id from core.change_orders co join core.projects p on p.id = co.job_id where co.id = ${coId}`)).rows;
  return r?.customer_id ?? null;
}

/** The client's pages. 120 requests a minute per address; never cached, indexed or sent as a referrer. */
export function publicPortalRoutes(db: Db) {
  const r = Router();
  r.use('/:token', (req, res, next) => {
    rateLimit(db, `client-portal:${req.ip ?? 'unknown'}`, 120, 60_000).then(() => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Referrer-Policy', 'no-referrer');
      next();
    }, next);
  });
  const portal = (req: Request) => portalForToken(db, String(req.params.token ?? ''));
  const staff = (req: Request) => !!req.principal;
  const signer = z.object({ signerName: z.string().trim().min(2, 'Type your full name.').max(120) });

  // @mcp skip Only a client portal token may access the customer overview
  r.get('/:token', async (req, res) => {
    const pt = await portal(req);
    await touchPortal(db, pt, staff(req));
    const [overview,guide] = await Promise.all([portalOverview(db, pt),portalGuide(db,pt)]);
    res.json({ ...overview, ...(guide ? { guide: true } : {}) });
  });

  // @mcp skip Existing private portal token and signed-in manager approval required
  r.get('/:token/guide', async (req,res) => {
    const guide = await portalGuide(db, await portal(req));
    if (!guide) throw notFound('Guide unavailable. Contact ProTech for the current guide.');
    await serveGuideWeb(res,guide,'guide.pdf');
  });

  // @mcp skip Existing private portal token and signed-in manager approval required
  r.get('/:token/guide.pdf', async (req,res) => {
    const guide = await portalGuide(db, await portal(req));
    if (!guide) throw notFound('Guide unavailable. Contact ProTech for the current guide.');
    await serveGuidePdf(res,guide);
  });

  r.get('/:token/proposals/:id', async (req, res) => {
    res.json(await portalProposal(db, await portal(req), idParam(req.params.id)));
  });
  r.post('/:token/proposals/:id/view', async (req, res) => {
    await viewProposal(db, await portal(req), idParam(req.params.id), staff(req));
    res.json({ ok: true });
  });
  r.post('/:token/proposals/:id/price', async (req, res) => {
    res.json(await priceProposal(db, await portal(req), idParam(req.params.id), (req.body ?? {}).choices));
  });
  // @mcp skip Private customer PDF bytes require a job-specific portal token. Staff control access through proposals_edit_proposal.
  r.post('/:token/proposals/:id/pdf', async (req, res) => {
    const pt = await portal(req);
    const body = parseBody(z.object({ choices: z.unknown().optional() }).strict(), req);
    const { bytes, filename } = await downloadProposal(db, pt, idParam(req.params.id), body.choices);
    res.attachment(filename).type('application/pdf').set('X-Content-Type-Options', 'nosniff').send(Buffer.from(bytes));
  });
  r.post('/:token/proposals/:id/accept', async (req, res) => {
    const body = parseBody(signer.extend({ choices: z.unknown().optional() }), req);
    res.json(await acceptProposal(db, req, await portal(req), idParam(req.params.id), body));
  });
  r.post('/:token/proposals/:id/deposit', async (req, res) => {
    res.json(await proposalDeposit(db, await portal(req), idParam(req.params.id)));
  });

  r.get('/:token/change-orders/:id', async (req, res) => {
    res.json(await portalChangeOrder(db, await portal(req), uuidParam.parse(req.params.id)));
  });
  r.post('/:token/change-orders/:id/view', async (req, res) => {
    await viewChangeOrder(db, await portal(req), uuidParam.parse(req.params.id), staff(req));
    res.json({ ok: true });
  });
  r.post('/:token/change-orders/:id/accept', async (req, res) => {
    res.json(await acceptChangeOrder(db, req, await portal(req), uuidParam.parse(req.params.id), parseBody(signer, req)));
  });
  r.post('/:token/change-orders/:id/decline', async (req, res) => {
    const { reason } = parseBody(z.object({ reason: z.string().trim().min(1, 'Tell ProTech why, so they can adjust it.').max(1000) }), req);
    res.json(await declineChangeOrder(db, await portal(req), uuidParam.parse(req.params.id), reason));
  });
  r.post('/:token/change-orders/:id/pay', async (req, res) => {
    res.json(await payChangeOrder(db, await portal(req), uuidParam.parse(req.params.id)));
  });

  r.post('/:token/invoices/:id/pay', async (req, res) => {
    res.json(await invoicePay(db, await portal(req), idParam(req.params.id)));
  });

  r.get('/:token/assets/:id', async (req, res) => {
    const id = z.string().regex(/^[A-Za-z0-9_-]{6,80}$/).parse(req.params.id);
    const a = await portalAsset(db, await portal(req), id);
    res.setHeader('Content-Type', a.contentType);
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.end(a.bytes);
  });

  r.get('/:token/signed/:id', async (req, res) => {
    const { bytes, name } = await signedPdf(db, await portal(req), uuidParam.parse(req.params.id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${name}"`);
    res.end(bytes);
  });

  r.use(translate);
  return r;
}

