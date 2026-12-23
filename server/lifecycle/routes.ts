// REST for the job lifecycle (docs/features/lifecycle.md, LIF-xxx), mounted at /api/lifecycle. Everything needs
// Customers "view" (the job hub's own level); what a person may change is checked here, on the server:
//   runsJobs   project managers (Projects "manage") and admins: stages, schedule, kickoff, logins, change orders
//   field      technicians and up (Projects "edit"): My day, daily report, sundries, field change-order capture,
//              logins (view and reveal)
//   money      admins, Proposals or Account Balances users: change-order prices and totals, the PDF
//   approve    admins (Ben), in a signed-in session: approve or send back a change order
// Bot tokens may read and add change-order lines (MCP change_order_add_item); they never reveal logins, confirm
// stages or approve.
import { isOperationsOwner } from '../access/owner';
import { changeReviewSchema, fieldChangeSchema } from '@shared/field-change';
import { kickoffAnswer, kickoffInput } from '@shared/kickoff';
import { answerOwnDecision, canSeeKickoff, canSeeOwnDecisions, changeKickoff, kickoffOwnedQueue, ownDecisions, readKickoff } from './kickoff';
import { kickoffContract } from './kickoff-source';
import { fieldProducts, issueFieldChange } from './field-change';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { projects, users } from '@shared/schema';
import { createIntake } from '../intake/staff';
import { jobIntakes } from '../intake/sites';
import { PROJECT_STAGES } from '@shared/project-stages';
import { atLeast } from '@shared/modules';
import {
  approvesChangeOrders, CO_ITEM_KINDS, commSettingsSchema, dailyReportSchema, isFieldUser, isKickoffKey, isStageKey, MANUAL_STAGES, runsJobs, seesMoney,
  stageLabel, sundriesTemplateSchema,
} from '@shared/lifecycle';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { sealingConfigured } from '../lib/seal';
import { currentPrincipal, hasScope, requireModule } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { lifecycleRackEvent } from '../rackbuilder/lib/acceptance';
import { addTimeline } from '../crm/timeline';
import { getJobSummary } from '../spine/summary';
import { requestChangeOrderApproval } from './approvals';
import { settleChangeOrderItem } from '../inbox/lifecycle';
import { actorFrom } from '../inbox/store';
import {
  addChangeOrderItem, currentChangeSite, decideChangeOrder, listChangeOrders, loadChangeOrder, lockForApproval, markChangeOrderSent, removeChangeOrderItem,
  totalsFor, unsentChangeOrders, updateChangeOrderItem,
} from './change-orders';
import { renderChangeOrderPdf } from './co-pdf';
import { createJobDraft, jobComms, prepareComms, reviewComm, skipComm } from './comms';
import { recheckScheduledOrders } from '../purchasing/schedule';
import { jobAccessRoutes, temporaryAccessAllowed } from './job-access';
import { messageContext } from './message-context';
import { commReviewSchema, jobDraftSchema, unsafeJobMessage } from '@shared/job-messages';
import { listDailyReports, missingDailyReports, submitDailyReport } from './daily-reports';
import { addLogin, archiveLogin, getLogin, listLogins, LOGIN_KINDS, loginLabel, revealLogin, updateLogin } from './logins';
import { filedReport } from './report-day';
import { reportRoutes } from './report-routes';
import { myDay } from './my-day';
import { listStoredPurchaseRequests } from './purchasing-hooks';
import { readinessForViewer } from './materials-review';
import { visitRoutes } from './visit-routes';
import { computeLifecycle } from './stages';
import { getCommSettings, getSundriesTemplate, jobOr404, saveSetting, updateLifecycle } from './store';

const session = (p: Principal) => p.via === 'session';
/** Writes from a bot token also need the crm:write scope. */
const canWrite = (p: Principal) => hasScope(p, 'crm', 'edit');

function need(ok: boolean, message?: string) {
  if (!ok) throw forbidden(message);
}

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export function permissionsFor(p: Principal) {
  return { canSeeKickoff: canSeeKickoff(p), canFieldChange: (p.isAdmin || p.roleKey === 'project_manager') && runsJobs(p) && seesMoney(p) && session(p), runsJobs: runsJobs(p), field: isFieldUser(p), money: seesMoney(p), approve: approvesChangeOrders(p) && session(p), intake: atLeast(p.access.intake ?? 'none', 'edit') };
}

async function jobParam(db: Db, req: Request) {
  return jobOr404(db, uuidParam.parse(req.params.id));
}

export function lifecycleRoutes(db: Db) {
  const r = Router();
  r.use(requireModule('crm', 'view'));
  r.use(visitRoutes(db));
  r.use(jobAccessRoutes(db));

  // ---------- Stages, schedule, kickoff ----------

  // @mcp job_lifecycle_get
  r.get('/jobs/:id', async (req, res) => {
    const p = currentPrincipal(req);
    const job = await jobParam(db, req);
    const view = await computeLifecycle(db, job.id, p);
    const permissions = permissionsFor(p);
    const assignedKickoff = view.versionedKickoff && !permissions.canSeeKickoff && canSeeOwnDecisions(p)
      && !!(await kickoffOwnedQueue(db, p.userId, job.id)).length;
    res.json({ ...view, permissions: { ...permissions, assignedKickoff } });
  });

  // @mcp skip Only a signed-in manager can confirm stages. The current blockers are available via job_lifecycle_get.
  r.post('/jobs/:id/stages/:key/confirm', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p), 'Only a project manager or an admin can confirm a stage.');
    const job = await jobParam(db, req);
    const key = String(req.params.key);
    if (!isStageKey(key)) throw notFound('No such stage.');
    const { note } = parseBody(z.object({ note: z.string().trim().max(300).optional() }), req);
    let kickoffVersion: string | null = null;
    let intakeSiteKey: string | null = null;
    if (key === 'intake') {
      const site = await jobIntakes(db, job.id);
      if (!site.propertyKey || (site.blocked && !site.current)) throw conflict('Match the site intake in Documents first.');
      intakeSiteKey = site.propertyKey;
    }
    if (key === 'ready') {
      const view = await computeLifecycle(db, job.id, p);
      kickoffVersion = view.kickoffVersion;
      if (view.readyBlockers.length) throw conflict(`Not ready yet: ${view.readyBlockers.join(' ')}`, 'not_ready');
    } else if (!MANUAL_STAGES.includes(key)) {
      throw badRequest(`“${stageLabel(key)}” is worked out from the job’s data and cannot be confirmed by hand.`);
    }
    const { before, after } = await updateLifecycle(db, job.id, p.userId, (row) => ({
      stageConfirmations: { ...row.stageConfirmations, [key]: { ...(key === 'deposit_cleared' && { depositCustomerId: job.customerId }), ...(kickoffVersion && { kickoffVersion }), ...(intakeSiteKey && { intakeSiteKey }), at: new Date().toISOString(), byId: p.userId, byName: p.name, ...(note ? { note } : {}) } },
    }));
    if (key === 'accepted' && !before.stageConfirmations.accepted?.at) await lifecycleRackEvent(job, 'confirm');
    await audit(db, req, { module: 'crm', action: 'job.stage_confirmed', entity: 'job', entityId: job.id, before: before.stageConfirmations[key] ?? null, after: { stage: key, note } });
    if (job.customerId) {
      await addTimeline(db, { customerId: job.customerId, projectId: job.id, kind: 'project', module: 'lifecycle', sourceRef: `stage:${job.id}:${key}:${after.updatedAt.getTime()}`, title: `${job.name}: ${stageLabel(key)}`, body: note ?? null, actorUserId: p.userId });
    }
    res.json(await computeLifecycle(db, job.id, p));
  });

  r.delete('/jobs/:id/stages/:key', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p), 'Only a project manager or an admin can undo a stage.');
    const job = await jobParam(db, req);
    const key = String(req.params.key);
    if (!isStageKey(key)) throw notFound('No such stage.');
    const { before } = await updateLifecycle(db, job.id, p.userId, (row) => {
      const next = { ...row.stageConfirmations };
      delete next[key];
      return { stageConfirmations: next };
    });
    if (key === 'accepted' && before.stageConfirmations.accepted?.at) await lifecycleRackEvent(job, 'undo');
    await audit(db, req, { module: 'crm', action: 'job.stage_unconfirmed', entity: 'job', entityId: job.id, before: before.stageConfirmations[key] ?? null, after: { stage: key } });
    res.json(await computeLifecycle(db, job.id, p));
  });

  r.put('/jobs/:id/schedule', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && canWrite(p), 'Only a project manager or an admin can schedule a job.');
    const job = await jobParam(db, req);
    const body = parseBody(z.object({ installStart: dateStr.nullable().optional(), installEnd: dateStr.nullable().optional(), crewUserIds: z.array(z.string().uuid()).max(20).optional() }), req);
    if (body.installStart && body.installEnd && body.installEnd < body.installStart) throw badRequest('The last install day is before the first.');
    if (body.crewUserIds?.length) {
      const found = (await db.execute(sql`select count(*)::int as n from core.users where is_active and id in (${sql.join(body.crewUserIds.map((u) => sql`${u}`), sql`, `)})`)).rows[0] as { n: number };
      if (Number(found.n) !== new Set(body.crewUserIds).size) throw badRequest('Pick active people for the crew.');
    }
    const { before, after } = await updateLifecycle(db, job.id, p.userId, (row) => ({
      installStart: body.installStart !== undefined ? body.installStart : row.installStart,
      installDateCleared: body.installStart !== undefined ? body.installStart === null : row.installDateCleared,
      installEnd: body.installEnd !== undefined ? body.installEnd : body.installStart !== undefined ? body.installStart : row.installEnd,
      crewUserIds: body.crewUserIds ? [...new Set(body.crewUserIds)] : row.crewUserIds,
    }));
    await audit(db, req, { module: 'crm', action: 'job.schedule_updated', entity: 'job', entityId: job.id, before: { installStart: before.installStart, installEnd: before.installEnd, crew: before.crewUserIds }, after: { installStart: after.installStart, installEnd: after.installEnd, crew: after.crewUserIds } });
    if (before.installStart !== after.installStart || before.installDateCleared !== after.installDateCleared)
      await recheckScheduledOrders(db, job.id, 'job');
    res.json(await computeLifecycle(db, job.id, p));
  });

  /** Project stage in D-Tools' words (Deposit Paid … Completed); a project manager moves the job (D-Tools order). */
  r.put('/jobs/:id/project-stage', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && canWrite(p), 'Only a project manager or an admin can move a job to another stage.');
    const job = await jobParam(db, req);
    const body = parseBody(z.object({ stage: z.enum(PROJECT_STAGES) }), req);
    await db.update(projects).set({ dtoolsStage: body.stage, updatedAt: new Date() }).where(eq(projects.id, job.id));
    if (job.dtoolsStage !== body.stage) await lifecycleRackEvent(job, 'move');
    await audit(db, req, { module: 'crm', action: 'job.stage_changed', entity: 'job', entityId: job.id, before: { stage: job.dtoolsStage }, after: { stage: body.stage } });
    if (job.customerId && job.dtoolsStage !== body.stage) {
      await addTimeline(db, { customerId: job.customerId, kind: 'project', occurredAt: new Date(), module: 'crm', projectId: job.id, sourceRef: `job-stage:${job.id}:${body.stage}:${Date.now()}`, title: `${job.name}: ${body.stage}` }).catch(() => undefined);
    }
    res.json(await computeLifecycle(db, job.id, p));
  });

  /** People who can be on a crew (names only). */
  r.get('/people', async (req, res) => {
    need(runsJobs(currentPrincipal(req)));
    const rows = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.isActive, true)).orderBy(users.name);
    res.json(rows);
  });

  // @mcp job_kickoff_assigned
  r.get('/jobs/:id/pm-decisions', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await ownDecisions(db, uuidParam.parse(req.params.id), currentPrincipal(req)));
  });

  // @mcp skip Only the signed-in decision owner records evidence. The question is visible via job_kickoff_assigned.
  r.post('/jobs/:id/pm-decisions', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await answerOwnDecision(db, uuidParam.parse(req.params.id), req, parseBody(kickoffAnswer, req)));
  });

  // @mcp job_kickoff_get
  r.get('/jobs/:id/pm-package', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await readKickoff(db, uuidParam.parse(req.params.id), currentPrincipal(req)));
  });

  // @mcp job_kickoff_return
  // Assignment, review, evidence, meeting and sign-off require a signed-in person.
  r.post('/jobs/:id/pm-package', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await changeKickoff(db, uuidParam.parse(req.params.id), req, parseBody(kickoffInput, req)));
  });

  // @mcp skip Legacy checklist changes require a signed-in person. Accepted jobs use the current PM package.
  r.post('/jobs/:id/kickoff/:key', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p), 'Only a project manager or an admin can tick the kickoff checklist.');
    const job = await jobParam(db, req);
    const key = String(req.params.key);
    if (!isKickoffKey(key)) throw notFound('No such kickoff item.');
    if (await kickoffContract(db, job.id)) throw conflict('Review the current package in Kickoff. A checklist tick cannot approve an accepted job.');
    const { done, note } = parseBody(z.object({ done: z.boolean(), note: z.string().trim().max(300).optional() }), req);
    await updateLifecycle(db, job.id, p.userId, (row) => {
      const next = { ...row.kickoff };
      if (done) next[key] = { at: new Date().toISOString(), byId: p.userId, byName: p.name, ...(note ? { note } : {}) };
      else delete next[key];
      return { kickoff: next };
    });
    await audit(db, req, { module: 'crm', action: done ? 'job.kickoff_checked' : 'job.kickoff_unchecked', entity: 'job', entityId: job.id, after: { item: key, note } });
    res.json(await computeLifecycle(db, job.id, p));
  });

  // ---------- Readiness ----------

  // @mcp job_readiness
  r.get('/jobs/:id/readiness', async (req, res) => {
    const job = await jobParam(db, req);
    res.json(await readinessForViewer(db, job.id, currentPrincipal(req)));
  });

  r.post('/jobs/:id/sundries', async (req, res) => {
    const p = currentPrincipal(req);
    need(isFieldUser(p) && session(p), 'Only the field team can tick the van sundries.');
    const job = await jobParam(db, req);
    const { item, checked } = parseBody(z.object({ item: z.string().trim().min(1).max(200), checked: z.boolean() }), req);
    if (!(await getSundriesTemplate(db)).includes(item)) throw badRequest('That item is not on the sundries checklist.');
    await updateLifecycle(db, job.id, p.userId, (row) => {
      const next = { ...row.sundries };
      if (checked) next[item] = { at: new Date().toISOString(), byId: p.userId, byName: p.name };
      else delete next[item];
      return { sundries: next };
    });
    res.json(await readinessForViewer(db, job.id, p));
  });

  // ---------- Settings (client messages, sundries template) ----------

  r.get('/settings', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p));
    res.json({ comms: await getCommSettings(db), sundries: await getSundriesTemplate(db), canEditComms: p.isAdmin && session(p) });
  });

  // @mcp skip Sender switches and templates belong to a signed-in administrator.
  r.put('/settings/comms', async (req, res) => {
    const p = currentPrincipal(req);
    need(p.isAdmin && session(p), 'Admins only.');
    const value = parseBody(commSettingsSchema, req);
    if (/[\r\n]/.test(value.fromEmail) || unsafeJobMessage(value.fromEmail) || Object.values(value.kinds).some(k =>
      /[\r\n]/.test(k.subject) || unsafeJobMessage(k.subject + ' ' + k.body))) throw badRequest('Use the secure form for temporary access. Remove sensitive information from the message.');
    const enabled = (comms: typeof value) => Object.entries(comms.kinds).filter(([,k]) => k.enabled).map(([key]) => key);
    const before = await getCommSettings(db);
    await saveSetting(db, 'comms', value, p.userId);
    await audit(db, req, { module: 'crm', action: 'lifecycle.comms_settings', before: enabled(before), after: enabled(value) });
    res.json(await getCommSettings(db));
  });

  r.put('/settings/sundries', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p), 'Only a project manager or an admin can change the checklist.');
    const value = parseBody(sundriesTemplateSchema, req);
    const before = await getSundriesTemplate(db);
    await saveSetting(db, 'sundries', { items: [...new Set(value.items)] }, p.userId);
    await audit(db, req, { module: 'crm', action: 'lifecycle.sundries_template', before, after: value });
    res.json({ sundries: await getSundriesTemplate(db) });
  });

  // ---------- Start site intake ----------

  async function startIntake(req: Request, customerId: string | null, jobId: string | null, name: string) {
    const p = currentPrincipal(req);
    need(atLeast(p.access.intake ?? 'none', 'edit') && hasScope(p, 'intake', 'edit'), 'You need Intake access to start a site intake.');
    return createIntake(db, req, { name, customerId, jobId: jobId ?? undefined });
  }

  // @mcp intake_create
  r.post('/jobs/:id/intake', async (req, res) => {
    const job = await jobParam(db, req);
    const row = await startIntake(req, job.customerId, job.id, `${job.customerName ? `${job.customerName} – ` : ''}${job.name}`);
    res.status(201).json({ id: row.id, url: `/intake?id=${row.id}` });
  });

  // @mcp intake_create
  r.post('/customers/:id/intake', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [c] = (await db.execute(sql`select id, display_name from core.customers where id = ${id}`)).rows as Array<{ id: string; display_name: string }>;
    if (!c) throw notFound('No such customer.');
    const row = await startIntake(req, c.id, null, c.display_name);
    res.status(201).json({ id: row.id, url: `/intake?id=${row.id}` });
  });

  // ---------- Logins ----------

  // @mcp skip Use job_access_status for form state. Login labels and secrets stay in the signed-in UI.
  r.get('/jobs/:id/logins', async (req, res) => {
    const p = currentPrincipal(req);
    need(isFieldUser(p) || runsJobs(p));
    const job = await jobParam(db, req);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ logins: (await listLogins(db, job.id, await temporaryAccessAllowed(db, job.id, p))).map(loginLabel), canEdit: runsJobs(p) && session(p), canReveal: session(p), configured: sealingConfigured() });
  });

  const loginBody = z.object({
    label: z.string().trim().min(1).max(120), kind: z.enum(LOGIN_KINDS).default('other'), url: z.string().trim().max(500).nullable().optional(),
    username: z.string().max(300).default(''), password: z.string().max(500).default(''), notes: z.string().max(2000).default(''),
  });

  r.post('/jobs/:id/logins', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p), 'Only a project manager or an admin can add logins.');
    const job = await jobParam(db, req);
    const body = parseBody(loginBody, req);
    const row = await addLogin(db, job.id, body, p.userId);
    await audit(db, req, { module: 'crm', action: 'job_login.added', entity: 'job_login', entityId: row.id, after: { jobId: job.id, label: row.label, kind: row.kind } });
    res.status(201).json(loginLabel(row));
  });

  r.patch('/jobs/:id/logins/:loginId', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p), 'Only a project manager or an admin can change logins.');
    const job = await jobParam(db, req);
    const body = parseBody(z.object({
      label: z.string().trim().min(1).max(120).optional(), kind: z.enum(LOGIN_KINDS).optional(), url: z.string().trim().max(500).nullable().optional(),
      username: z.string().max(300).optional(), password: z.string().max(500).optional(), notes: z.string().max(2000).optional(),
    }), req);
    const before = await getLogin(db, job.id, uuidParam.parse(req.params.loginId));
    const row = await updateLogin(db, job.id, before.id, body, p.userId);
    await audit(db, req, { module: 'crm', action: 'job_login.changed', entity: 'job_login', entityId: row.id, before: { label: before.label, kind: before.kind }, after: { label: row.label, kind: row.kind, secretChanged: body.username !== undefined || body.password !== undefined || body.notes !== undefined } });
    res.json(loginLabel(row));
  });

  r.delete('/jobs/:id/logins/:loginId', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p), 'Only a project manager or an admin can remove logins.');
    const job = await jobParam(db, req);
    const id = uuidParam.parse(req.params.loginId);
    const row = await getLogin(db, job.id, id);
    await archiveLogin(db, job.id, id, p.userId);
    await audit(db, req, { module: 'crm', action: 'job_login.removed', entity: 'job_login', entityId: id, before: { label: row.label } });
    res.json({ ok: true });
  });

  r.post('/jobs/:id/logins/:loginId/reveal', async (req, res) => {
    const p = currentPrincipal(req);
    need((isFieldUser(p) || runsJobs(p)) && session(p), 'Logins are shown only to the team, signed in.');
    if (!sealingConfigured()) throw badRequest('Logins need DATA_ENCRYPTION_KEY to be set.', 'not_configured');
    const job = await jobParam(db, req);
    const row = await getLogin(db, job.id, uuidParam.parse(req.params.loginId));
    if (row.expiresAt) need(await temporaryAccessAllowed(db,job.id,p), 'Temporary access is limited to the assigned team.');
    await audit(db, req, { module: 'crm', action: 'job_login.revealed', entity: 'job_login', entityId: row.id, after: { jobId: job.id, label: row.label } });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...loginLabel(row), ...revealLogin(row) });
  });

  // ---------- Change orders ----------

  // @mcp change_order_field_products
  r.get('/jobs/:id/field-change/products', async (req, res) => {
    const p = currentPrincipal(req);
    need(permissionsFor(p).canFieldChange);
    await jobParam(db, req);
    const q = z.string().trim().max(120).parse(req.query.q ?? '');
    res.json({ products: await fieldProducts(db, q) });
  });

  // @mcp skip Human PM session required to authorize a fixed price or record a courtesy decision.
  r.post('/jobs/:id/field-change', async (req, res) => {
    const p = currentPrincipal(req);
    need(permissionsFor(p).canFieldChange, 'A signed-in project manager with pricing access must review this change.');
    const job = await jobParam(db, req);
    const result = await issueFieldChange(db, req, job, parseBody(fieldChangeSchema, req));
    res.status(result.repeated ? 200 : 201).json(result);
  });

  // @mcp change_order_list
  r.get('/jobs/:id/change-orders', async (req, res) => {
    const p = currentPrincipal(req);
    const job = await jobParam(db, req);
    const permissions = permissionsFor(p);
    const owner = permissions.approve && await isOperationsOwner(db, p);
    res.json({ changeOrders: await listChangeOrders(db, job.id, session(p) && seesMoney(p), permissions.canFieldChange, owner),
      permissions: { ...permissions, approve: owner } });
  });

  const itemBody = z.object({
    review: changeReviewSchema.optional(),
    kind: z.enum(CO_ITEM_KINDS).default('scope'), description: z.string().trim().min(1).max(500), quantity: z.number().positive().max(100_000).optional(),
    unitPriceCents: z.number().int().min(0).max(100_000_000).nullable().optional(), technicians: z.number().int().min(1).max(20).nullable().optional(),
    hours: z.number().positive().max(500).nullable().optional(), creditCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    promiseNote: z.string().trim().max(500).nullable().optional(), promisedBy: z.string().trim().max(120).nullable().optional(), promisedOn: dateStr.nullable().optional(),
    note: z.string().trim().max(2000).nullable().optional(), photoFileId: z.string().uuid().nullable().optional(), dedupeKey: z.string().trim().max(200).optional(),
  });

  // @mcp change_order_add_item
  r.post('/jobs/:id/change-orders/items', async (req, res) => {
    const p = currentPrincipal(req);
    need((isFieldUser(p) || runsJobs(p)) && canWrite(p), 'Only the field team and project managers can add to a change order.');
    const job = await jobParam(db, req);
    const body = parseBody(itemBody, req);
    const money = seesMoney(p) && session(p);
    // Field people capture what changed (a photo and a note); pricing is for the office.
    if (!money && (body.unitPriceCents != null || body.creditCents != null || !['scope', 'note', 'labor'].includes(body.kind))) {
      throw forbidden('Add the change with a photo and a note; the office prices it.');
    }
    if (body.photoFileId) {
      const [f] = (await db.execute(sql`select module from core.files where id = ${body.photoFileId}`)).rows as Array<{ module: string }>;
      if (!f || !atLeast(p.access[f.module] ?? 'none', 'view')) throw badRequest('That photo was not found.');
    }
    const source = p.via === 'token' ? 'bot' : runsJobs(p) && money ? 'office' : 'field';
    const out = await addChangeOrderItem(db, { ...body, jobId: job.id, source, by: { userId: p.userId, name: p.name } });
    if (!out.deduped) await audit(db, req, { module: 'crm', action: 'change_order.item_added', entity: 'change_order_item', entityId: out.item.id, after: { jobId: job.id, kind: out.item.kind, description: out.item.description, source } });
    res.status(out.deduped ? 200 : 201).json({ id: out.item.id, changeOrderId: out.changeOrder.id, seq: out.changeOrder.seq, deduped: out.deduped });
  });

  // @mcp skip Pricing and corrections need a signed-in manager.
  r.patch('/change-order-items/:itemId', async (req, res) => {
    const p = currentPrincipal(req);
    need(seesMoney(p) && (runsJobs(p) || p.isAdmin) && session(p), 'Only the office can change a change-order line.');
    const body = parseBody(itemBody.omit({ kind: true, photoFileId: true, dedupeKey: true }).partial(), req);
    const { before, after } = await updateChangeOrderItem(db, uuidParam.parse(req.params.itemId), body, p.userId);
    await audit(db, req, { module: 'crm', action: 'change_order.item_changed', entity: 'change_order_item', entityId: after.id, before, after });
    res.json({ ok: true });
  });

  // @mcp skip Removing an issue is a human project decision.
  r.delete('/change-order-items/:itemId', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p), 'Only a project manager or an admin can remove a change-order line.');
    const item = await removeChangeOrderItem(db, uuidParam.parse(req.params.itemId), p.userId);
    await audit(db, req, { module: 'crm', action: 'change_order.item_removed', entity: 'change_order_item', entityId: item.id, before: { description: item.description, kind: item.kind } });
    res.json({ ok: true });
  });

  // @mcp skip Only a signed-in manager may submit for approval.
  r.post('/change-orders/:coId/send', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && seesMoney(p) && session(p), 'Only a project manager or an admin can send a change order for approval.');
    const result = await db.transaction(async tx => {
      const co = await lockForApproval(tx, uuidParam.parse(req.params.coId), p.userId);
      const routed = await requestChangeOrderApproval(tx, co);
      await audit(tx, req, { module: 'crm', action: 'change_order.ready_for_approval', entity: 'change_order', entityId: co.id, after: { jobId: co.jobId, seq: co.seq, routedTo: routed.channel } });
      return { id: co.id, status: co.status, routedTo: routed.channel };
    });
    res.json(result);
  });

  for (const decision of ['approve', 'decline'] as const) {
    r.post(`/change-orders/:coId/${decision}`, async (req, res) => {
      const p = currentPrincipal(req);
      need(approvesChangeOrders(p) && session(p), 'Only Ben (an admin) approves change orders.');
      const { note } = parseBody(z.object({ note: z.string().trim().max(500).optional() }), req);
      const co = await db.transaction(async tx => {
        const row = await decideChangeOrder(tx, uuidParam.parse(req.params.coId), decision, p.userId, note ?? null);
        await settleChangeOrderItem(tx, row.id, decision, actorFrom(p));
        await audit(tx, req, { module: 'crm', action: decision === 'approve' ? 'change_order.approved' : 'change_order.sent_back',
          entity: 'change_order', entityId: row.id, after: { jobId: row.jobId, seq: row.seq, status: row.status } });
        return row;
      });
      res.json({ id: co.id, status: co.status });
    });
  }

  // @mcp skip Only a signed-in manager may record external delivery.
  r.post('/change-orders/:coId/mark-sent', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && seesMoney(p) && session(p), 'Only a project manager or an admin can mark a change order sent.');
    if ((await loadChangeOrder(db, uuidParam.parse(req.params.coId))).field) throw conflict('Use the private client link for fixed prices.');
    const co = await markChangeOrderSent(db, uuidParam.parse(req.params.coId), p.userId);
    const job = await jobOr404(db, co.jobId);
    if (job.customerId) await addTimeline(db, { customerId: job.customerId, projectId: job.id, kind: 'document', module: 'lifecycle', sourceRef: `change-order:${co.id}:sent`, title: `Change order ${co.seq} sent to the client`, actorUserId: p.userId });
    await audit(db, req, { module: 'crm', action: 'change_order.marked_sent', entity: 'change_order', entityId: co.id, after: { jobId: co.jobId, seq: co.seq } });
    res.json({ id: co.id, status: co.status });
  });

  // @mcp skip This priced client document is available only in a signed-in office session.
  r.get('/change-orders/:coId/pdf', async (req, res) => {
    const p = currentPrincipal(req);
    need(session(p) && seesMoney(p), 'The change-order PDF has prices: office only.');
    const co = await loadChangeOrder(db, uuidParam.parse(req.params.coId));
    if (!['approved', 'sent'].includes(co.status) || co.field?.kind === 'courtesy') throw conflict('Only approved, billable changes have a client PDF.');
    await currentChangeSite(db, co);
    const t = await totalsFor(db, co);
    const s = await getJobSummary(db, co.jobId);
    const bytes = await renderChangeOrderPdf({ co, items: t.items, rateCents: t.rate, totalCents: t.totalCents, job: { name: s?.name ?? 'Job', number: s?.number ?? null, customerName: s?.customer?.name ?? null, address: s?.address ?? null } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="change-order-${co.seq}.pdf"`);
    res.end(Buffer.from(bytes));
  });

  /** For the Today page: change orders not yet sent to the client. */
  // @mcp change_order_unsent
  r.get('/change-orders/unsent', async (req, res) => {
    need(session(currentPrincipal(req)) && seesMoney(currentPrincipal(req)));
    res.json({ changeOrders: await unsentChangeOrders(db) });
  });

  // ---------- Daily reports ----------

  r.use(reportRoutes(db));

  // @mcp daily_report_list
  r.get('/jobs/:id/daily-reports', async (req, res) => {
    const p = currentPrincipal(req);
    need(isFieldUser(p) || runsJobs(p) || p.isAdmin);
    const job = await jobParam(db, req);
    const reports = await listDailyReports(db, job.id);
    res.json({
      reports: reports.map(filedReport),
      purchaseRequests: runsJobs(p) ? (await listStoredPurchaseRequests(db, job.id)).filter(r => r.status !== 'cancelled') : null,
    });
  });

  // @mcp skip The confirmed lead must personally file this report. daily_report_preview validates without creating work.
  r.post('/jobs/:id/daily-reports', async (req, res) => {
    const p = currentPrincipal(req);
    need((isFieldUser(p) || runsJobs(p)) && session(p), 'Only the field team can file a daily report.');
    const job = await jobParam(db, req);
    const input = parseBody(dailyReportSchema, req);
    const out = await submitDailyReport(db, job.id, { ...p, userId: p.userId, name: p.name }, input);
    await audit(db, req, { module: 'crm', action: 'daily_report.submitted', entity: 'daily_report', entityId: out.report.id, after: { jobId: job.id, date: out.report.reportDate, revision: out.revision, alreadyFiled: out.alreadyFiled, ...out.report.review } });
    res.status(201).json({ id: out.report.id, revision: out.revision, alreadyFiled: out.alreadyFiled, issueIds: out.report.review?.issueIds, purchaseRequests: out.purchaseRequests, changeOrderLines: out.changeOrderLines });
  });

  // @mcp daily_report_missing
  r.get('/daily-reports/missing', async (req, res) => {
    need(runsJobs(currentPrincipal(req)));
    const parsed = z.iso.date().optional().safeParse(req.query.date || undefined);
    if (!parsed.success) throw badRequest('Choose a valid date.');
    const date = parsed.data;
    res.json({ missing: await missingDailyReports(db, date) });
  });

  // ---------- Client messages ----------

  // @mcp job_communications
  r.get('/jobs/:id/comms', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p));
    const job = await jobParam(db, req);
    const context = await messageContext(db,job.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ comms: await jobComms(db, job.id, context), canReview: p.isAdmin, audiences: context.audiences,
      templates: context.templates, materialCount: context.materialCount, installStart: context.facts.installStart,
      fromEmail: context.settings.fromEmail });
  });

  // @mcp job_communication_prepare
  r.post('/jobs/:id/comms/prepare', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p));
    const job = await jobParam(db, req);
    const result = await prepareComms(db, new Date(), job.id);
    await audit(db, req, { module: 'crm', action: 'client_message.prepared', entity: 'job', entityId: job.id, after: result });
    res.json(result);
  });

  // @mcp job_communication_draft
  r.post('/jobs/:id/comms/draft', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p));
    const job = await jobParam(db, req);
    const result = await createJobDraft(db,req,job.id,parseBody(jobDraftSchema,req));
    res.status(result.repeated ? 200 : 201).json(result);
  });

  // @mcp skip Only a signed-in admin can approve the exact message for delivery.
  r.post('/jobs/:id/comms/:commId/review', async (req,res) => {
    const job = await jobParam(db,req);
    const { version, resendOf } = parseBody(commReviewSchema,req);
    await reviewComm(db,req,job.id,uuidParam.parse(req.params.commId),version,resendOf);
    res.json({ ok:true });
  });

  // @mcp skip A signed-in job manager must skip a message.
  r.post('/jobs/:id/comms/:commId/skip', async (req, res) => {
    const p = currentPrincipal(req);
    need(runsJobs(p) && session(p));
    const job = await jobParam(db, req);
    const row = await skipComm(db, job.id, uuidParam.parse(req.params.commId), p.userId);
    if (!row) throw conflict('Only a pending message can be skipped.');
    await audit(db, req, { module: 'crm', action: 'client_message.skipped', entity: 'client_comm', entityId: row.id, after: { kind: row.kind } });
    res.json({ comms: await jobComms(db, job.id) });
  });

  // ---------- My day ----------

  // @mcp job_my_day
  r.get('/my-day', async (req, res) => {
    const p = currentPrincipal(req);
    need(isFieldUser(p) || runsJobs(p), 'My day is for the field team.');
    const parsed = z.iso.date().optional().safeParse(req.query.date || undefined);
    if (!parsed.success) throw badRequest('Choose a valid date.');
    const date = parsed.data;
    const day = await myDay(db, p, date, session(p));
    if (!session(p) && !hasScope(p, 'projects', 'view')) {
      return void res.json({ date: day.date, upcoming: day.upcoming, jobs: day.jobs.map(({ previous, logins, ...j }) => j) });
    }
    res.json(day);
  });

  return r;
}
