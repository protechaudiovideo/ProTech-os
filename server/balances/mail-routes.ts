// Email-only production entry points. The legacy fake portals exercise the original
// routes in isolated test runs. Reuse the site lease, job controls and run history.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { SITE_IDS, type SiteId } from '@shared/balances/types';
import { atLeast } from '@shared/modules';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { forbidden, notFound, parseBody } from '../lib/http';
import { listJobs, registerJob } from '../platform/jobs';
import { partnerUsesGmail } from './config';
import { partnerDue, partnerSnapshot, runPartnerLedger } from './partner-sync';
import { acquireLease, buildView, getSite, parseSiteParam, queueSites, releaseLease } from './store';
import type { RunOptions, RunOutcome } from './runner';
import { mailWorkbook } from './mail-workbook';
import './jobs';

export async function runMail(db: Db, site: SiteId, opts: RunOptions): Promise<RunOutcome> {
  const owner = randomUUID();
  if (!await acquireLease(db, site, 'run', owner)) return { status: 'busy', detail: 'This ledger is already updating.', run: null };
  try { return await runPartnerLedger(db, opts, owner, site); }
  finally { await releaseLease(db, site, owner); }
}

// Preserve each staggered cron slot and the explicit per-site pause. Only the test
// portal fixture can run the legacy reader. No payment prep runs on this schedule.
for (const site of SITE_IDS) {
  const job = listJobs().find(j => j.name === 'balances-' + site)!;
  registerJob({ ...job, async run(ctx) {
    if (!partnerUsesGmail()) return job.run(ctx);
    const { db } = ctx;
    const trigger = await partnerDue(db, new Date(), site) ? 'schedule' : (await getSite(db, site)).queuedAt ? 'refresh' : null;
    if (!trigger) return 'Not due.';
    const result = await runMail(db, site, { trigger });
    if (result.status === 'error') throw new Error('Gmail scan failed. Review Account Balances.');
    return result.detail;
  } });
}

async function emailView(db: Db, manage: boolean) {
  const view = await buildView(db, { manage });
  for (const row of view.sites) {
    const { attemptedDay, failures, retryAt, ...ledger } = await partnerSnapshot(db, row.id);
    row.partnerLedger = ledger;
    row.hold = null;
    if (!ledger.lastSyncAt) {
      row.data = null;
      row.fetchedAt = null;
      if (!attemptedDay) Object.assign(row, { lastRun: null, lastAttemptAt: null, status: 'pending', message: null,
        reason: null, reasonLabel: null, reasonHelp: null });
    }
    if (row.status === 'error') {
      row.reasonLabel = 'Gmail sync needs attention';
      row.reasonHelp = ledger.syncError;
    }
  }
  view.lastUpdated = view.sites.flatMap(s => s.fetchedAt ? [s.fetchedAt] : []).sort().at(-1) ?? null;
  view.paymentsLive = false;
  view.sessionsSaved = false;
  return view;
}

export function distributorMailRoutes(db: Db) {
  const r = Router();
  r.use((_req, res, next) => {
    if (!partnerUsesGmail()) return next('router');
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  // @mcp balances_status balances_invoices
  r.get('/', requireModule('balances', 'view'), async (req, res) => {
    res.json(await emailView(db, atLeast(currentPrincipal(req).access.balances ?? 'none', 'manage')));
  });
  // @mcp balances_mail_ledger balances_status balances_invoices
  r.get('/distributors.xlsx', requireModule('balances', 'view'), async (_req, res) => {
    res.attachment('Distributor ledger.xlsx').send(await mailWorkbook(db));
  });
  // @mcp skip Manual mailbox scans are restricted to a signed-in administrator.
  r.post('/mail/:site/sync', requireAdmin, async (req, res) => {
    const site = parseSiteParam(req.params.site);
    if (!site) throw notFound();
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const result = await runMail(db, site, { trigger: 'manual', syncMail: true, userId: p.userId });
    await audit(db, req, { module: 'balances', action: 'distributor.gmail_sync', entity: 'site', entityId: site, after: { outcome: result.status } });
    res.status(result.status === 'busy' ? 409 : 200).json({ status: result.status, detail: result.detail, ...(result.status === 'busy' ? { error: result.detail } : {}) });
  });
  // @mcp skip UI queue for recalculating saved amounts. Tools read the same ledger directly.
  r.post('/refresh', requireModule('balances', 'edit'), async (req, res) => {
    await queueSites(db, SITE_IDS);
    res.json(await emailView(db, atLeast(currentPrincipal(req).access.balances ?? 'none', 'manage')));
  });
  // @mcp skip Rebuild stored estimates only. No Gmail access, portal login or payment.
  r.post('/sites/:site/run', requireModule('balances', 'edit'), async (req, res) => {
    const site = parseSiteParam(req.params.site);
    if (!site) throw notFound();
    const p = currentPrincipal(req);
    const { trigger } = parseBody(z.object({ trigger: z.enum(['refresh', 'manual']).default('manual') }), req);
    if (trigger === 'manual' && !atLeast(p.access.balances ?? 'none', 'manage')) throw forbidden();
    if (trigger === 'refresh' && !(await getSite(db, site)).queuedAt) {
      res.json({ status: 'skipped', detail: 'Already refreshed.', run: null });
      return;
    }
    const result = await runMail(db, site, { trigger, userId: p.userId });
    if (trigger === 'manual') await audit(db, req, { module: 'balances', action: 'run_now', entity: 'site', entityId: site, after: { outcome: result.status } });
    res.status(result.status === 'busy' ? 409 : 200).json(result);
  });
  return r;
}
