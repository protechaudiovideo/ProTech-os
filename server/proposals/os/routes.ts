// ProTech OS routes for proposals (plan 5.9), next to Fieldline's own API:
//   /api/proposals/os/...                      signed in, Proposals access (view to read, edit to change)
//   /api/public/customer-link/:token/proposals  the client's private page (no login; the link is the key)
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { draftRackLines, proposalRacks } from './rack-plans';
import { engineeringRoutes } from '../../engineering/routes';
import { CONSTRUCTION_TYPES, CREW_KEYS, PAYMENT_TERMS_KEYS } from '@shared/proposals/constants';
import type { Db } from '../../db';
import { currentPrincipal, requireModule } from '../../access/middleware';
import { atLeast } from '@shared/modules';
import { canRead } from '../../crm/hub';
import { forbidden, HttpError, parseBody } from '../../lib/http';
import { rateLimit } from '../../lib/rate-limit';
import { customerForLinkToken, registerCustomerLinkSection } from '../../crm/links';
import { onSignDocumentFinished } from '../../sign/hooks';
import { AppError } from '../http/errors';
import { loadChangeOrder, lockChangeJob } from '../../lifecycle/change-orders';
import { applyRules, changeOrderProposal, changeOrderProposalLinks, ensureJobForQuote, linkAllClients, newProposalForCustomer, rulesFor, searchCustomers } from './actions';
import { getAcceptedPaymentSchedule } from './accepted';
import { depositCheckout, requestSignature, sharedProposalDetail, sharedProposalsFor, shareProposal, sharingStatus, syncSignatures } from './client-link';
import { handOffProject, readHandoff } from './handoff';
import { reviseImportedQuote } from './dtools-revise';
import { os } from './context';
import { dtoolsProjects } from './dtools-projects';
import { feedbackRoutes } from '../feedback/routes';
import { historyRoutes } from './history-routes';
import './money-wiring';

// The client's page lists the proposals shared with them; Sign tells Proposals when a client finished signing.
registerCustomerLinkSection('sharedProposals', (_db, customerId) => sharedProposalsFor(customerId));
onSignDocumentFinished(async (documentId) => {
  await syncSignatures({ documentId });
});

const crew = z.enum(CREW_KEYS).optional();
const terms = z.enum(PAYMENT_TERMS_KEYS).optional();
const idParam = (v: unknown) => z.string().min(1).max(100).regex(/^[A-Za-z0-9_\-:.]+$/).parse(v);

type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

/** Fieldline's errors (AppError) become ProTech OS errors with the same status and plain message. */
function translate(err: unknown, _req: Request, _res: Response, next: NextFunction) {
  if (err instanceof AppError) return next(new HttpError(err.status, err.message, err.code));
  if (err instanceof z.ZodError) return next(new HttpError(400, err.issues[0]?.message ?? 'Invalid request.', 'invalid'));
  next(err);
}

export function proposalsOsRoutes(db: Db) {
  const r = Router();
  r.use('/feedback', feedbackRoutes(db));
  r.use('/history', historyRoutes(db));
  r.use('/engineering', engineeringRoutes(db));
  const view = requireModule('proposals', 'view');
  const edit = requireModule('proposals', 'edit');

  // @mcp skip Historical D-Tools jobs require a signed-in session.
  r.get('/dtools-projects', view, wrap(async (req, res) => {
    res.set('Cache-Control', 'private, no-store').json(await dtoolsProjects(db, currentPrincipal(req)));
  }));

  // @mcp proposals_customer_search
  r.get('/customers', view, wrap(async (req, res) => {
    res.json({ customers: await searchCustomers(db, String(req.query.q ?? '').slice(0, 100)) });
  }));

  // @mcp skip Keep the agent draft workflow subject to revision and evidence checks.
  r.post('/proposals', edit, wrap(async (req, res) => {
    const input = parseBody(z.object({ customerId: z.string().uuid(), name: z.string().trim().min(1).max(120), crew, constructionType: z.enum(CONSTRUCTION_TYPES).optional(), paymentTermsKey: z.enum(['standard','newConstruction']).optional() }), req);
    res.status(201).json(await newProposalForCustomer(db, currentPrincipal(req), input));
  }));

  // @mcp proposals_client_link_preview
  r.post('/clients/link-all', requireModule('proposals', 'manage'), wrap(async (_req, res) => {
    res.json(await linkAllClients(db));
  }));

  // @mcp proposals_pricing_check
  r.post('/rack-preview', view, wrap(async (req, res) => {
    const { lines } = parseBody(z.object({ lines: draftRackLines }), req);
    res.json(await proposalRacks(lines));
  }));

  // @mcp proposals_pricing_check
  r.get('/rules', view, wrap(async (req, res) => {
    res.json(await rulesFor(db, typeof req.query.quoteId === 'string' ? idParam(req.query.quoteId) : undefined));
  }));

  // @mcp skip Applying prices requires a signed-in editor. Agents can set construction terms only on authorized drafts.
  r.post('/quotes/:id/apply-rules', edit, wrap(async (req, res) => {
    const input = parseBody(z.object({ crew, paymentTermsKey: terms, revision: z.number().int().min(0).optional() }), req);
    res.json(await applyRules(db, currentPrincipal(req), idParam(req.params.id), input));
  }));

  // D-43: a proposal imported from D-Tools is read-only history; Revise makes a new editable ProTech OS version.
  r.post('/quotes/:id/revise', edit, wrap(async (req, res) => {
    res.status(201).json(await reviseImportedQuote(currentPrincipal(req), idParam(req.params.id)));
  }));

  r.post('/quotes/:id/job', edit, wrap(async (req, res) => {
    res.json(await ensureJobForQuote(db, currentPrincipal(req), idParam(req.params.id)));
  }));

  // @mcp proposals_sharing_status
  r.get('/quotes/:id/sharing', view, wrap(async (req, res) => {
    res.json(await sharingStatus(idParam(req.params.id)));
  }));

  r.post('/quotes/:id/share', edit, wrap(async (req, res) => {
    const input = parseBody(z.object({ newLink: z.boolean().default(false) }), req);
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw new HttpError(403, 'Only a signed-in person can share a proposal with a client.', 'forbidden');
    res.json(await shareProposal(db, req, p, idParam(req.params.id), input));
  }));

  /** A project made before this existed (or whose job failed to be made) gets its job and equipment list. */
  r.post('/projects/:id/handoff', edit, wrap(async (req, res) => {
    const { ctx, tenantId } = await os();
    res.json(await handOffProject(ctx, tenantId, idParam(req.params.id), { method: 'offline_acceptance', actorName: currentPrincipal(req).name }));
  }));

  // @mcp proposals_handoff
  r.get('/projects/:id/handoff', view, wrap(async (req, res) => {
    const { ctx, tenantId } = await os();
    const principal = currentPrincipal(req);
    const handoff = await readHandoff(ctx, tenantId, idParam(req.params.id), { db, principal });
    res.json({
      handoff,
      canOpenJob: !!handoff && canRead(principal, 'crm'),
      canCreateJob: handoff === null && principal.via === 'session' && atLeast(principal.access.proposals ?? 'none', 'edit'),
    });
  }));

  /** For the invoicing tracker and the job hub: the accepted proposal's milestones for a job. */
  // @mcp proposals_payment_schedule
  r.get('/jobs/:jobId/payment-schedule', view, wrap(async (req, res) => {
    res.json({ schedule: await getAcceptedPaymentSchedule(db, z.string().uuid().parse(req.params.jobId)) });
  }));

  // @mcp proposals_change_order_links
  r.get('/jobs/:jobId/change-order-proposals', view, wrap(async (req, res) => {
    res.json({ links: await changeOrderProposalLinks(z.string().uuid().parse(req.params.jobId)) });
  }));

  // @mcp skip Only a person can prepare a new change proposal. Agents can inspect existing links.
  r.post('/change-orders/:id/proposal', edit, wrap(async (req, res) => {
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    const id = z.string().uuid().parse(req.params.id);
    res.json(await db.transaction(async tx => {
      const co = await loadChangeOrder(tx, id);
      await lockChangeJob(tx, co.jobId);
      return changeOrderProposal(tx, currentPrincipal(req), id);
    }));
  }));

  r.use(translate);
  return r;
}

/** The client's private page (no login). 60 requests a minute per address. */
export function publicProposalRoutes(db: Db) {
  const r = Router();
  r.use('/:token/proposals', (req, res, next) => {
    rateLimit(db, `customer-link:${req.ip ?? 'unknown'}`, 60, 60_000).then(() => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex');
      res.setHeader('Referrer-Policy', 'no-referrer');
      next();
    }, next);
  });
  const customer = async (req: Request) => (await customerForLinkToken(db, String(req.params.token ?? ''))).customerId;

  r.get('/:token/proposals/:id', wrap(async (req, res) => {
    res.json(await sharedProposalDetail(db, await customer(req), idParam(req.params.id)));
  }));
  r.post('/:token/proposals/:id/sign', wrap(async (req, res) => {
    res.json(await requestSignature(db, req, await customer(req), idParam(req.params.id)));
  }));
  r.post('/:token/proposals/:id/deposit', wrap(async (req, res) => {
    res.json(await depositCheckout(db, await customer(req), idParam(req.params.id)));
  }));
  r.use(translate);
  return r;
}
