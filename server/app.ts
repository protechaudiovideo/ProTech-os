import { healthRoutes } from './platform/health-routes';
// Builds the Express app. Used by the local server, the Vercel function and the tests.
import express, { Router } from 'express';
import type { Db } from './db';
import { errorHandler, notFound } from './lib/http';
import { authenticate, sameOrigin } from './auth/authenticate';
import { requireUser } from './access/middleware';
import { authRoutes } from './auth/routes';
import { googleRoutes } from './auth/google';
import './purchasing/order-tools';
import './platform/operations-lookups';
import { orderLedgerRoutes } from './purchasing/ledger';
import { nativeReturnRoutes, slackReturnRoutes } from './purchasing/native-returns';
import { grokProbeRoutes } from './platform/grok-probe';
import { releaseRoutes } from './platform/releases';
import { openRouterRoutes } from './openrouter/routes';
import { adminRoutes } from './admin/routes';
import { coreRoutes } from './core/routes';
import { fileRoutes } from './platform/files';
import { jobRoutes } from './platform/jobs';
import { activityContext } from './activity/capture';
import { activityRoutes } from './activity/search';
import { notificationRoutes } from './platform/notifications';
import './platform/notification-tools';
import './messages/mcp';
import { messageRoutes } from './messages/routes';
import { revision } from './platform/mcp-refresh';
import { deploymentHeaders } from './core/feedback-proof';
import { agentRestRoutes, mcpRoutes } from './platform/mcp';
import { inquiryRoutes } from './crm/inquiries/routes';
import { crmRoutes } from './crm/routes';
import { pipelineRoutes } from './crm/pipeline';
import { crmAdminRoutes } from './crm/admin';
import { customerLinkRoutes, publicCustomerRoutes } from './crm/links';
import { intakeRoutes, publicIntakeRoutes } from './intake/routes';
import { publicSignRoutes, signRoutes } from './sign/routes';
import { proposalsRoutes } from './proposals';
import { proposalsOsRoutes, publicProposalRoutes } from './proposals/os/routes';
import { clientPortalRoutes, publicPortalRoutes } from './proposals/portal/routes';
import { consultationRoutes, plaudAdminRoutes, plaudWebhookRoutes } from './proposals/consultations/routes';
import { projectAccountRoutes } from './projects/project-accounts';
import { projectNoteRoutes } from './projects/project-notes';
import { fieldReportRoutes } from './projects/field-report-routes';
import { projectsRoutes } from './projects';
import './conduit/tools';
import { inventoryRoutes } from './inventory';
import { timeclockRoutes } from './timeclock';
import { protrackRoutes } from './protrack';
import { kgearRoutes } from './kgear/routes';
import { originRoutes, publicOriginRoutes } from './origin/routes';
import { rackbuilderRoutes } from './rackbuilder';
import { autosmsRoutes, autosmsWebhookRoutes } from './autosms/routes';
import { missionControlRoutes, publicMissionControlRoutes } from './missioncontrol/routes';
import { deviceGuard } from './missioncontrol/devices';
import { datamoveRoutes } from './datamove/routes';
import { dtoolsMoveRoutes } from './datamove/dtools/routes';
import { companyCamMoveRoutes } from './datamove/companycam/routes';
import { balancesRoutes } from './balances/routes';
import { datamoveFileRoutes } from './datamove/files/admin';
import { importRoutes } from './datamove/files/import';
import { workingSessionRoutes } from './connect/routes';
import { spineRoutes } from './spine/routes';
import { catalogRoutes } from './spine/catalog';
import { businessRulesRoutes } from './rules/routes';
import { calendarRoutes, integrationAdminRoutes, integrationWebhookRoutes } from './integrations/routes';
import { calendarConnectionRoutes } from './integrations/calendar/routes';
import { publicJobAccessRoutes } from './lifecycle/job-access';
import { lifecycleRoutes } from './lifecycle';
import { moneyRoutes, publicPayRoutes, stripeWebhookRoutes } from './money';
import { accountingRoutes } from './accounting';
import { enrollmentRoutes } from './service/enrollment';
import { serviceRoutes } from './service';
import { neededRoutes, purchasingRoutes, purchasingWebhookRoutes } from './purchasing';
import { inboxRoutes } from './inbox/routes';
import { todayRoutes } from './today/routes';
import { automationsRoutes } from './automations';
import { dictationRoutes } from './photos/dictation';
import { photosRoutes } from './photos';
import { driveRoutes } from './drive';
import { layoutRoutes } from './layout/routes';
import { parkingRoutes } from './parking';
import { onboardingRoutes } from './onboarding';
import './platform/core-jobs';
import './crm/jobs';
import './crm/tools';
import './sign/jobs';
import './proposals/portal/jobs';
import './proposals/tools';
import './proposals/os/quote-stock';
import './proposals/consultations/mcp';
import './dtools';
import './proposals/consultations/today';
import { benchRoutes } from './engineering/bench';
import { fieldRoutes } from './engineering/field';
import './inventory/tools';
import './inventory/projects-link';
import './protrack/projects-link';
import './kgear/tools';
import './autosms/jobs';
import './missioncontrol/jobs';
import './datamove/jobs';
// D-51: the D-Tools move-out worker and its MCP tools (dtools_move_status, dtools_move_quote_check) were removed.
import './datamove/companycam/jobs';
import { distributorMailRoutes } from './balances/mail-routes';
import { emailGuard } from './balances/email-guard';
import './spine/jobs';
import './spine/tools';
import './rules/tools';
import './integrations/tools';
import './inbox/missioncontrol';
import './inbox/lifecycle';
import './inbox/money';
import './inbox/purchasing';
import './inbox/tools';
import './inbox/jobs';

export function createApp(db: Db) {
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  app.use(activityContext);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.set(deploymentHeaders()).set('X-ProTech-Revision', revision).set('Cache-Control', 'no-store').json({ ok: true });
  });

  // Cron calls carry their own secret and no user.
  app.use('/api/jobs', jobRoutes(db));
  // ClickSend posts Auto SMS replies here: no login and no Origin header, so a shared secret in the URL (A-SMS-02).
  app.use('/api/webhooks/autosms', autosmsWebhookRoutes(db));
  // Plaud recordings (wave 4B consultations): Ben's Zapier Zap or Plaud's signed webhooks. Secret generated in-app.
  app.use('/api/webhooks/plaud', plaudWebhookRoutes(db));
  // Stripe (docs/features/payments.md PAY-022): signed with STRIPE_WEBHOOK_SECRET, raw body, each event once.
  app.use('/api/webhooks/stripe', stripeWebhookRoutes(db));
  // JustCall and Fireflies post here (plan 5.12): no login, a shared secret or signature, rate-limited.
  app.use('/api/webhooks/return-intake', slackReturnRoutes(db));
  app.use('/api/webhooks', integrationWebhookRoutes(db));
  // Purchasing (plan 5.4): forwarded vendor emails and tracking updates. No login: a secret setting (off when unset).
  app.use('/api/purchasing', purchasingWebhookRoutes(db));
  // Phase 6 file move: the export script run in a Replit app's Shell sends that app's files here with a
  // one-time import code (no session, no cookies; docs/datamove.md "Files").
  app.use('/api/import-files', importRoutes(db));

  const api = Router();
  // Page diagnostics contain three fixed choices, never an error body or URL.
  api.use('/page-failures', express.json({ limit: 512 }));
  // 4 MB: a signer's drawn signatures arrive as images (Sign allowed 4 MB; Vercel's cap is about 4.5 MB).
  api.use(express.json({ limit: '4mb' }));
  api.use(authenticate(db));
  api.use(sameOrigin);
  // A Mission Control screen (D-30b) may only reach Mission Control.
  api.use(deviceGuard);
  api.use('/public/sign', publicSignRoutes(db));
  api.use('/public/missioncontrol', publicMissionControlRoutes(db));
  api.use('/public/origin', publicOriginRoutes(db));
  // A client's proposals on their private customer page (plan 5.9): view, sign with Sign, deposit.
  api.use('/public/customer-link', publicProposalRoutes(db));
  // A client's invoice and its pay page (PAY-013): the private pay link, no login.
  api.use('/service-access',enrollmentRoutes(db));
  api.use('/public/pay', publicPayRoutes(db));
  // The client portal (docs/features/client-portal.md): one link per job with proposals, change orders and invoices.
  api.use('/public/portal', publicPortalRoutes(db));
  api.use('/public', publicCustomerRoutes(db), publicIntakeRoutes(db), publicJobAccessRoutes(db));
  api.use('/auth/google', googleRoutes(db));
  api.use('/auth', authRoutes(db));
  api.use('/admin/datamove/files', datamoveFileRoutes(db));
  api.use('/admin/datamove/dtools', dtoolsMoveRoutes(db));
  api.use('/admin/datamove/companycam', companyCamMoveRoutes(db));
  api.use('/admin/datamove', datamoveRoutes(db));
  api.use('/admin/grok-probe', grokProbeRoutes(db));
  api.use('/admin/releases', releaseRoutes(db));
  api.use('/admin/health', healthRoutes(db));
  api.use('/admin/integrations/plaud', plaudAdminRoutes(db));
  // The one admin Google Calendar connection (D-44): Connect, the calendar picker, Disconnect.
  api.use('/admin/integrations/google-calendar', calendarConnectionRoutes(db));
  api.use('/admin/integrations', integrationAdminRoutes(db));
  api.use('/admin/openrouter', openRouterRoutes(db));
  api.use('/admin', adminRoutes(db));
  api.use('/activity', requireUser, activityRoutes(db));
  api.use('/messages', requireUser, messageRoutes(db));
  api.use('/notifications', requireUser, notificationRoutes(db));
  api.use('/files', requireUser, fileRoutes(db));
  api.use('/agent', requireUser, agentRestRoutes(db));
  api.use('/intake', requireUser, intakeRoutes(db));
  api.use('/sign', requireUser, signRoutes(db));
  // ProTech OS additions to Proposals (plan 5.9): CRM customers, pricing rules, client link, job hand-off.
  // Consultations (wave 4B): recording → transcript → draft proposal by Claude from the catalog.
  api.use('/engineering/tests', requireUser, benchRoutes(db));
  api.use('/engineering/field', requireUser, fieldRoutes(db));
  api.use('/proposals/os/consultations', requireUser, consultationRoutes(db));
  api.use('/proposals/os', requireUser, proposalsOsRoutes(db));
  api.use('/client-portal', requireUser, clientPortalRoutes(db));
  api.use('/proposals', requireUser, proposalsRoutes());
  api.use('/project-notes', requireUser, projectNoteRoutes(db));
  api.use('/projects/projects/:projectId/accounts', requireUser, projectAccountRoutes(db));
  api.use('/projects/field-reports', requireUser, fieldReportRoutes(db));
  api.use('/projects', requireUser, projectsRoutes());
  api.use('/inventory', requireUser, inventoryRoutes());
  api.use('/timeclock', requireUser, timeclockRoutes());
  api.use('/protrack', requireUser, protrackRoutes());
  api.use('/kgear', requireUser, kgearRoutes(db));
  api.use('/origin', requireUser, originRoutes(db));
  api.use('/rackbuilder', requireUser, rackbuilderRoutes());
  // Layout (D-49, docs/features/layout.md): floor-plan design plans tied to jobs.
  api.use('/layout', requireUser, layoutRoutes(db));
  api.use('/autosms', requireUser, autosmsRoutes(db));
  api.use('/missioncontrol', requireUser, missionControlRoutes(db));
  api.use('/balances', requireUser, emailGuard(db), distributorMailRoutes(db), balancesRoutes(db));
  api.use('/integrations/calendar', requireUser, calendarRoutes(db));
  // A technician's "flag needed" (Projects edit) sits beside the Purchasing module's own routes.
  api.use('/purchasing/ledger', requireUser, orderLedgerRoutes(db));
  api.use('/purchasing/native-returns', requireUser, nativeReturnRoutes(db));
  api.use('/purchasing', requireUser, neededRoutes(db), purchasingRoutes(db));
  // Images uploaded in Proposals are stored as /api/assets/<id> inside proposals (Fieldline's paths, kept so
  // its data moves over unchanged): serve those through the Proposals module too.
  api.get('/assets/:id', requireUser, (req, _res, next) => { req.url = `/assets/${encodeURIComponent(req.params.id as string)}`; next(); }, proposalsRoutes());
  // The job spine (plan 5.1): /api/jobs/<id>/... (one-segment /api/jobs/<name> is the cron runner above).
  api.use('/jobs/:jobId/working-sessions', requireUser, workingSessionRoutes(db));
  api.use('/jobs', requireUser, spineRoutes(db));
  api.use('/catalog', requireUser, catalogRoutes(db));
  // Job lifecycle (plan 5.3, 5.5, 5.6): stages, readiness, logins, change orders, daily reports, My day.
  api.use('/lifecycle', requireUser, lifecycleRoutes(db));
  // Money (plan 5.7, closeout 5.3) and the service desk (plan 5.8): docs/features/money-service.md.
  api.use('/money', requireUser, moneyRoutes(db));
  // QuickBooks accounting sync (Finance → Accounting): docs/features/accounting.md.
  api.use('/accounting', requireUser, accountingRoutes(db));
  api.use('/service', requireUser, serviceRoutes(db));
  api.use('/business-rules', requireUser, businessRulesRoutes(db));
  // Automations (Ben, Dec 13): the rules' switches, timing and recent activity.
  api.use('/automations', requireUser, automationsRoutes(db));
  // Photos (CompanyCam-lite): job and customer photos, markup, captions, tags (docs/features/photos.md).
  api.use('/photos/dictation', requireUser, dictationRoutes(db));
  api.use('/photos', requireUser, photosRoutes(db));
  // Files (docs/features/files.md): company folders and a folder for every customer and job.
  api.use('/drive', requireUser, driveRoutes(db));
  // Parking tickets (docs/features/parking-tickets.md): photograph, read with Claude, Ben approves, Penny pays.
  api.use('/parking-tickets', requireUser, parkingRoutes(db));
  // Onboarding (Launchpad, D-49; docs/features/onboarding.md): training paths, practical sign-offs, readiness.
  api.use('/onboarding', requireUser, onboardingRoutes(db));
  api.use('/inbox', requireUser, inboxRoutes(db));
  api.use('/today', requireUser, todayRoutes(db));
  api.use('/crm/inquiries', requireUser, inquiryRoutes(db));
  api.use('/crm', requireUser, crmRoutes(db), pipelineRoutes(db), crmAdminRoutes(db), customerLinkRoutes(db));
  api.use('/', requireUser, coreRoutes(db));
  api.use((_req, _res, next) => next(notFound()));
  app.use('/api', api);

  const mcp = Router();
  mcp.use(express.json({ limit: '1mb' }));
  mcp.use(authenticate(db));
  mcp.use(deviceGuard);
  mcp.use(mcpRoutes(db));
  app.use('/mcp', mcp);

  app.use(errorHandler);
  return app;
}
