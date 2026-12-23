// Use a separate, single-use write-only form. The existing intake link is
// reusable and can display previous answers, so it is unsuitable for this.
import { Router, type Request } from 'express';
import { and, desc, eq, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { jobAccessRequests as requests, jobLogins, projects } from '@shared/schema';
import { runsJobs } from '@shared/lifecycle';
import { currentPrincipal } from '../access/middleware';
import { loadPrincipal, type Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { randomToken, sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { seal, sealingConfigured } from '../lib/seal';

const unavailable = () => notFound('This form is no longer available. Ask the project manager for a new form.');
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const form = z.object({ token }).strict();
const submission = form.extend({ username: z.string().trim().min(1).max(300), password: z.string().min(1).max(500) }).strict();
const requestInput = z.object({ kind: z.enum(['app','wifi','device']), hours: z.union([z.literal(4),z.literal(24),z.literal(72)]) }).strict();

function manager(req: Request) {
  const actor = currentPrincipal(req);
  if (actor.via !== 'session' || !runsJobs(actor)) throw forbidden();
  return actor;
}

// A reassigned, merged or inactive client must not receive or supply credentials.
const eligible = sql`exists (
  select 1 from core.customers c where c.id=${projects.customerId} and c.is_active and c.removed_at is null and c.merged_into_id is null
    and (${projects.propertyId} is null or exists (select 1 from core.properties s where s.id=${projects.propertyId} and s.customer_id=c.id))
    and lower(coalesce(${projects.status},'')) not in ('cancelled','canceled','deleted','archived','lost'))`;

export async function temporaryAccessAllowed(db: Db, jobId:string, actor:Principal) {
  if (actor.via !== 'session') return false;
  if (runsJobs(actor)) return true;
  const [scope] = (await db.execute(sql`select to_regclass('core.field_visits') as visits,
    exists(select 1 from core.job_lifecycle where job_id=${jobId} and ${actor.userId}::uuid=any(crew_user_ids)) as assigned`)).rows;
  if (scope?.assigned) return true;
  if (!scope?.visits) return false;
  const { rowCount } = await db.execute(sql`select 1 from core.field_visits v join core.projects p on p.id=v.job_id
    where v.job_id=${jobId} and v.cancelled_at is null and v.property_id is not distinct from p.property_id
      and ${actor.userId}::uuid=any(v.crew_user_ids)
      and v.visit_date=(now() at time zone 'America/New_York')::date limit 1`);
  return !!rowCount;
}

export async function jobAccessStatus(db: Db, jobId: string) {
  const rows = await db.select({ id: requests.id, kind: requests.kind, expiresAt: requests.expiresAt,
    submittedAt: requests.submittedAt, revokedAt: requests.revokedAt,
    current: sql<boolean>`(${eligible} and ${requests.customerId} = ${projects.customerId} and ${requests.propertyId} is not distinct from ${projects.propertyId})`,
  }).from(requests).innerJoin(projects, eq(requests.jobId, projects.id)).where(eq(requests.jobId, jobId))
    .orderBy(desc(sql`${requests.revokedAt} is null and ${requests.expiresAt} > now()`), desc(requests.createdAt)).limit(20);
  return rows.map(r => ({ id: r.id, kind: r.kind, expiresAt: r.expiresAt.toISOString(),
    status: r.revokedAt ? 'revoked' : !r.current ? 'invalid' : r.expiresAt.getTime() <= Date.now() ? 'expired' : r.submittedAt ? 'received' : 'waiting' }));
}

export async function purgeTemporaryLogins(db: Db) {
  await db.update(jobLogins).set({ sealed: '', archivedAt: new Date(), updatedAt: new Date() })
    .where(and(isNull(jobLogins.archivedAt), lte(jobLogins.expiresAt, new Date())));
}

export function jobAccessRoutes(db: Db) {
  const r = Router();
  // @mcp job_access_status
  r.get('/jobs/:id/access-requests', async (req,res) => {
    manager(req);
    const jobId = uuidParam.parse(req.params.id);
    res.json({ forms: await jobAccessStatus(db,jobId) });
  });
  // @mcp skip Only a signed-in manager can receive a one-time private link. It is never sent by the app.
  r.post('/jobs/:id/access-requests', async (req,res) => {
    const p = manager(req);
    if (!sealingConfigured()) throw badRequest('Encrypted storage must be configured first.');
    const jobId = uuidParam.parse(req.params.id);
    const { kind, hours } = parseBody(requestInput, req);
    const value = randomToken();
    const result = await db.transaction(async tx => {
      const [job] = await tx.select().from(projects).where(and(eq(projects.id,jobId), eligible)).for('update');
      if (!job?.customerId) throw conflict('Link the customer to this job first.');
      const [prior] = await tx.select({ id: requests.id }).from(requests).where(and(eq(requests.jobId,jobId), eq(requests.kind,kind),
        eq(requests.customerId, job.customerId), sql`${requests.propertyId} is not distinct from ${job.propertyId}`,
        isNull(requests.revokedAt), sql`${requests.expiresAt} > now()`));
      if (prior) throw conflict('Revoke the existing form before creating another one.');
      const [created] = await tx.insert(requests).values({ jobId, customerId: job.customerId, propertyId: job.propertyId,
        kind, tokenHash: sha256(value), createdById: p.userId, expiresAt: new Date(Date.now()+hours*3600_000) }).returning();
      await audit(tx,req,{ module: 'crm', action: 'job_access.created', entity: 'job_access', entityId: created.id,
        after: { jobId, kind, expiresAt: created.expiresAt } });
      return { id: created.id, expiresAt: created.expiresAt.toISOString(), path: '/job-access#' + value };
    });
    res.setHeader('Cache-Control','no-store');
    res.status(201).json(result);
  });
  // @mcp skip Revocation deletes temporary secrets and requires a signed-in manager.
  r.delete('/jobs/:id/access-requests/:requestId', async (req,res) => {
    const p = manager(req);
    const jobId = uuidParam.parse(req.params.id);
    const id = uuidParam.parse(req.params.requestId);
    await db.transaction(async tx => {
      const [row] = await tx.update(requests).set({ revokedAt: new Date() })
        .where(and(eq(requests.id,id), eq(requests.jobId,jobId), isNull(requests.revokedAt))).returning();
      if (!row) throw unavailable();
      if (row.loginId) await tx.update(jobLogins).set({ archivedAt: new Date(), sealed: '', updatedAt: new Date(), updatedById: p.userId })
        .where(and(eq(jobLogins.id,row.loginId),eq(jobLogins.jobId,jobId)));
      await audit(tx,req,{ module: 'crm', action: 'job_access.revoked', entity: 'job_access', entityId: id, after: { jobId } });
    });
    res.json({ ok:true });
  });
  return r;
}

async function validRequest(db: Db, value: string) {
  const [row] = await db.select({ request: requests }).from(requests).innerJoin(projects, eq(projects.id,requests.jobId)).where(and(
    eligible, eq(requests.tokenHash, sha256(value)), eq(requests.customerId,projects.customerId),
    sql`${requests.propertyId} is not distinct from ${projects.propertyId}`, isNull(requests.revokedAt),
    isNull(requests.submittedAt), sql`${requests.expiresAt} > now()`)).for('update');
  if (!row) throw unavailable();
  const actor = await loadPrincipal(db,row.request.createdById);
  if (!actor || !runsJobs(actor)) throw unavailable();
  return row.request;
}

export function publicJobAccessRoutes(db: Db) {
  const r = Router();
  r.use('/job-access', async (req,res,next) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    await rateLimit(db,'job-access:' + (req.ip ?? 'unknown'),60,10*60_000);
    next();
  });
  // @mcp skip Only the recipient holding this one-time link can check the type and expiry.
  r.post('/job-access/check', async (req,res) => {
    const input = parseBody(form,req);
    const row = await validRequest(db,input.token);
    res.json({ kind: row.kind, expiresAt: row.expiresAt.toISOString() });
  });
  // @mcp skip Public write-only form. Secrets and access links are never exposed to agents.
  r.post('/job-access/submit', async (req,res) => {
    const input = parseBody(submission,req);
    await db.transaction(async tx => {
      const row = await validRequest(tx,input.token);
      const sealed = seal({ username: input.username, password: input.password, notes: '' });
      const [login] = await tx.insert(jobLogins).values({ jobId: row.jobId, kind: row.kind, expiresAt: row.expiresAt,
        label: row.kind === 'wifi' ? 'Temporary Wi-Fi' : row.kind === 'app' ? 'Temporary app access' : 'Temporary device access', sealed }).returning({ id: jobLogins.id });
      await tx.update(requests).set({ submittedAt: new Date(), loginId: login.id }).where(eq(requests.id,row.id));
      await audit(tx,null,{ module:'crm', action:'job_access.received', entity:'job_access', entityId:row.id, after:{ jobId:row.jobId, kind:row.kind } });
    });
    res.json({ received:true });
  });
  return r;
}
