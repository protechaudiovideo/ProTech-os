// Account Balances routes (`/api/balances/...`). The app's API was open to anyone (A-BAL-01, BAL-053); here the
// module is Admin only by default (shared/modules.ts) and every route checks the level on the server:
//   view   — the dashboard and invoices (GET /)
//   edit   — Refresh All (queues the three sites; the page then starts each site's run and polls)
//   manage — Run now with the diagnostic, run history, screenshots, and paying (D-33)
// App → ProTech OS: GET /api/account-data → GET /api/balances; POST /api/account-refresh → POST /api/balances/refresh
// (+ one POST /sites/:site/run per site); POST /api/snapav/pay and /api/origin/pay → POST /api/balances/sites/:site/pay.
import { Router, type RequestHandler } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { balanceRuns } from '@shared/schema';
import { SITE_IDS, type PayRequest, type SiteId } from '@shared/balances/types';
import type { Db } from '../db';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import { atLeast } from '@shared/modules';
import { badRequest, forbidden, HttpError, notFound, parseBody, uuidParam } from '../lib/http';
import { getStorage } from '../platform/files';
import { audit } from '../core/audit';
import { buildView, getSite, parseSiteParam, queueSites, runView } from './store';
import { runSite } from './runner';
import { partnerUsesGmail } from './config';
import { changeCredentials, credentialBody, credentialStatus } from './credentials';
import { payInvoices } from './payments';

/** BAL-005: never HTTP-cached (a stale cached body showed "pending" after a restart). */
const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

function siteParam(v: unknown): SiteId {
  const s = parseSiteParam(v);
  if (!s) throw notFound('Unknown account.');
  return s;
}

const payBody = z
  .object({
    paymentRunId: uuidParam.optional(),
    externalPaymentChecked: z.boolean().optional(),
    expectedTotalCents: z.number().int().positive().max(2147483647).optional(),
    expectedChargeCents: z.number().int().nonnegative().max(2147483647).optional(),
    invoiceNumbers: z.array(z.string().trim().min(1).max(60)).min(1, 'At least one invoice must be selected.').max(100),
    walletRawValue: z.string().max(200).default(''),
    cardLabel: z.string().max(60).default(''),
    cvv: z.string().max(8).default(''),
    dryRun: z.boolean(),
    confirmOverLimit: z.boolean().optional(),
  })
  .superRefine((b, ctx) => {
    // BAL-037: Origin may send no card at all when credit memos cover everything; a half-filled card is an error.
    const any = b.walletRawValue.trim() !== '' || b.cardLabel.trim() !== '' || b.cvv.trim() !== '';
    if (!any) return;
    if (!b.walletRawValue.trim()) ctx.addIssue({ code: 'custom', path: ['walletRawValue'], message: 'A saved card must be selected.' });
    if (!b.cardLabel.trim()) ctx.addIssue({ code: 'custom', path: ['cardLabel'], message: 'Card label is required.' });
    if (!/^\d{3,4}$/.test(b.cvv.trim())) ctx.addIssue({ code: 'custom', path: ['cvv'], message: 'CVV must be 3 or 4 digits.' });
  });

export function balancesRoutes(db: Db) {
  const r = Router();
  r.use(noStore);

  r.post('/partner-store/reconcile', requireAdmin, async (req, res) => {
    if (!partnerUsesGmail()) throw notFound();
    const principal = currentPrincipal(req);
    if (principal.via !== 'session') throw forbidden('Sign in to reconcile invoices.');
    const portalCheck = parseBody(z.object({
      cycle: z.string().regex(/^\d{4}-\d{2}-16$/),
      statementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      invoiceNumbers: z.array(z.string().regex(/^INV-\d{1,20}$/)).min(1).max(500),
      settledCents: z.number().int().positive().max(2147483647),
      netCents: z.number().int().min(-2147483647).max(2147483647),
    }).strict(), req);
    const result = await runSite(db, 'snapone', { trigger: 'manual', portalCheck, userId: principal.userId });
    if (result.status !== 'ok') throw new HttpError(409, result.detail);
    await audit(db, req, { module: 'balances', action: 'partner.reconciled', entity: 'site', entityId: 'snapone', after: portalCheck });
    res.json({ status: result.status, detail: result.detail });
  });

  r.post('/partner-store/sync', requireAdmin, async (req, res) => {
    if (!partnerUsesGmail()) throw notFound();
    const result = await runSite(db, 'snapone', { trigger: 'manual', syncMail: true, userId: currentPrincipal(req).userId });
    await audit(db, req, { module: 'balances', action: 'partner.gmail_sync', entity: 'site', entityId: 'snapone', after: { outcome: result.status } });
    res.status(result.status === 'busy' ? 409 : 200).json({ status: result.status, detail: result.detail, ...(result.status === 'busy' ? { error: result.detail } : {}) });
  });

  r.use('/credentials', requireAdmin);
  r.get('/credentials', async (_req, res) => {
    res.json(await credentialStatus(db));
  });
  r.put('/credentials/:site', async (req, res) => {
    const site = siteParam(req.params.site);
    const login = (() => {
      try { return parseBody(credentialBody, req); }
      finally { req.body = undefined; }
    })();
    await changeCredentials(db, req, site, login);
    res.json(await credentialStatus(db));
  });
  r.delete('/credentials/:site', async (req, res) => {
    await changeCredentials(db, req, siteParam(req.params.site), null);
    res.json(await credentialStatus(db));
  });
  r.post('/credentials/:site/test', async (req, res) => {
    const site = siteParam(req.params.site);
    if (site === 'snapone' && partnerUsesGmail()) throw badRequest('Partner Store uses Gmail. Sync it in Account Balances.');
    const result = await runSite(db, site, { trigger: 'manual', userId: currentPrincipal(req).userId, testLogin: true });
    await audit(db, req, { module: 'balances', action: 'credentials.tested', entity: 'site', entityId: site, after: { outcome: result.status } });
    if (result.status === 'busy') throw new HttpError(409, result.detail, 'busy');
    if (result.run?.reason === 'not_configured') throw badRequest('Save a valid login before testing.', 'not_configured');
    res.json({ status: result.status, detail: result.detail });
  });

  r.get('/', requireModule('balances', 'view'), async (req, res) => {
    const p = currentPrincipal(req);
    res.json(await buildView(db, { manage: atLeast(p.access.balances ?? 'none', 'manage') }));
  });

  // BAL-004 Refresh All: queue the three sites. The page then starts each run (POST /sites/:site/run with
  // trigger "refresh") and polls GET / for per-site progress; a queued site no page picks up is run by its job.
  r.post('/refresh', requireModule('balances', 'edit'), async (req, res) => {
    await queueSites(db, SITE_IDS);
    const p = currentPrincipal(req);
    res.json(await buildView(db, { manage: atLeast(p.access.balances ?? 'none', 'manage') }));
  });

  r.post('/sites/:site/run', requireModule('balances', 'edit'), async (req, res) => {
    const site = siteParam(req.params.site);
    const p = currentPrincipal(req);
    const { trigger } = parseBody(z.object({ trigger: z.enum(['refresh', 'manual']).default('manual') }), req);
    if (trigger === 'manual' && !atLeast(p.access.balances ?? 'none', 'manage')) throw forbidden('Run now needs Account Balances manage.');
    if (trigger === 'refresh' && !(await getSite(db, site)).queuedAt) {
      res.json({ status: 'skipped', detail: 'Already refreshed.', run: null });
      return;
    }
    const outcome = await runSite(db, site, { trigger, userId: p.userId });
    if (trigger === 'manual') await audit(db, req, { module: 'balances', action: 'run_now', entity: 'site', entityId: site, after: { outcome: outcome.status } }).catch(() => undefined);
    res.status(outcome.status === 'busy' ? 409 : 200).json(outcome);
  });

  r.get('/sites/:site/runs', requireModule('balances', 'manage'), async (req, res) => {
    const site = siteParam(req.params.site);
    const rows = await db.select().from(balanceRuns).where(eq(balanceRuns.siteId, site)).orderBy(desc(balanceRuns.startedAt)).limit(25);
    res.json({ runs: rows.map(runView) });
  });

  r.get('/runs/:id/screenshot', requireModule('balances', 'manage'), async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [run] = await db.select().from(balanceRuns).where(and(eq(balanceRuns.id, id)));
    const key = (run?.diagnostic as { screenshotKey?: string } | null)?.screenshotKey;
    if (!key) throw notFound();
    const png = await getStorage().get(key);
    if (!png) throw notFound();
    res.set({ 'Content-Type': 'image/png', 'Content-Disposition': 'inline' });
    res.send(png);
  });

  // BAL-036 – BAL-043: pay (or validate) selected invoices. Admin only (manage).
  r.post('/sites/:site/pay', requireModule('balances', 'manage'), async (req, res) => {
    const site = siteParam(req.params.site);
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden('Only a person signed in to ProTech OS can pay invoices.');
    let body: PayRequest;
    try {
      body = parseBody(payBody, req) as PayRequest;
    } finally {
      // BAL-042: the CVV leaves the request as soon as it is read.
      if (req.body && typeof req.body === 'object' && 'cvv' in req.body) (req.body as Record<string, unknown>).cvv = '[redacted]';
    }
    try {
      if (body.paymentRunId && (!p.isAdmin || !atLeast(p.access.purchasing ?? 'none', 'view'))) throw forbidden('An admin must review the payment run.');
      const out = await payInvoices(db, site, body, p.userId);
      await audit(db, req, {
        module: 'balances', action: body.dryRun ? 'validate_payment' : 'pay', entity: 'payment', entityId: out.paymentId,
        after: { site, paymentRunId: body.paymentRunId, externalPaymentChecked: body.externalPaymentChecked, invoices: body.invoiceNumbers, status: out.result.status, ambiguous: Boolean(out.result.ambiguous), totalChargedCents: out.result.totalChargedCents },
      }).catch(() => undefined);
      res.status(out.httpStatus).json(out.result);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw badRequest('The payment could not be started.');
    } finally {
      body.cvv = '';
    }
  });

  return r;
}
