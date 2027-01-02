// Scheduled jobs (plan §5): Vercel Cron calls /api/jobs/<name> with the CRON_SECRET bearer.
// A database lease per job means two runs never overlap, even across instances. This replaces
// the old apps' in-process timers, which stop when an autoscale app sleeps (audit A-PRJ-11,
// A-TCK-10, A-SGN-02, A-BAL-03).
import { Router, type Request } from 'express';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { integrationSettings, jobs } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { randomToken, safeEqual, sha256 } from '../lib/crypto';
import { conflict, forbidden, notFound, parseBody } from '../lib/http';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import { audit } from '../core/audit';
import { nextScheduledAt } from './job-schedule';

export interface JobContext {
  db: Db;
  log: (msg: string) => void;
}

export interface JobDef {
  name: string;
  /** Cron expression for vercel.json (UTC). */
  schedule: string;
  /** Longest a run may take before another run may start. */
  leaseSeconds: number;
  run: (ctx: JobContext) => Promise<string | void>;
}

const registry = new Map<string, JobDef>();

export function registerJob(job: JobDef) {
  registry.set(job.name, job);
}

export function listJobs(): JobDef[] {
  return [...registry.values()];
}

// Historical snapshots include unscoped lease rows. Their timestamps and controls
// cannot establish that anything was run or approved in a new deployment environment.
const keyFor = (name: string) => `job:${env().VERCEL_ENV ?? 'local'}:${name}`;
const leaseFor = (name: string) => env().VERCEL_ENV ? keyFor(name) : name;
// The existing Gmail opt-in covers only the three read-only distributor feeds. Existing
// per-job pauses still win. Never enable another schedule with this switch.
const partnerFeed = (name: string) => ['balances-snapone', 'balances-snapav', 'balances-origin'].includes(name) && env().VERCEL_ENV === 'production'
  && process.env.PARTNER_STORE_GMAIL_DAILY === 'true';
// Internal meeting processing only. Keep every other schedule and explicit pause intact.
const meetingWorker = (name:string)=> name==='meeting-follow-through' && env().VERCEL_ENV==='production';
// The D-Tools worker is inert until an admin starts a source refresh.
const dtoolsReader = (name: string) => name === 'dtools-refresh' && env().VERCEL_ENV === 'production'
  && Boolean(env().DTOOLS_API_KEY && env().DTOOLS_BASIC_AUTH && env().DATA_ENCRYPTION_KEY);
const defaultEnabled = (name: string) => dtoolsReader(name) || meetingWorker(name) || partnerFeed(name) || (!env().VERCEL_ENV && env().NODE_ENV === 'test');

function masterHold(name: string) {
  // The pilot value releases only this worker for individual approval in Integration Health.
  // It never enables the worker or releases other schedules, even if controls were copied.
  const mode = process.env.PRODUCTION_JOBS_ENABLED;
  const packagePilot = mode === 'protrack-email-checks' && name === mode;
  // This permits only the named worker. Its signed-in admin switch and cron credential still apply.
  const servicePilot = name === 'service-reconcile' && env().SERVICE_RECONCILE_ENABLED === 'true';
  if (env().VERCEL_ENV === 'production' && mode !== 'true' && !meetingWorker(name) && !dtoolsReader(name) && !packagePilot && !partnerFeed(name) && !servicePilot) {
    return 'Production schedules are held for launch review.';
  }
  if (!env().CRON_SECRET) return 'Scheduler credentials are missing.';
  return null;
}

export async function getJobHealth(db: Db) {
  const defs = listJobs();
  const [controls, leases] = await Promise.all([
    db.select().from(integrationSettings).where(inArray(integrationSettings.key, defs.map(d => keyFor(d.name)))),
    db.select().from(jobs).where(inArray(jobs.name, defs.map(d => leaseFor(d.name)))),
  ]);
  const now = new Date();
  return defs.map(({ name, schedule }) => {
    const control = controls.find(c => c.key === keyFor(name));
    const lease = leases.find(l => l.name === leaseFor(name));
    const enabled = control?.enabled ?? defaultEnabled(name);
    const blockedReason = masterHold(name);
    const active = enabled && !blockedReason;
    const running = !!lease?.lockedUntil && lease.lockedUntil > now;
    const lastFinishedAt = lease?.lastFinishedAt?.toISOString() ?? null;
    const success = control?.config.lastSuccessAt;
    const slot = nextScheduledAt(schedule, now);
    return {
      name, schedule, enabled, active, blockedReason, running,
      lastStartedAt: lease?.lastStartedAt?.toISOString() ?? null,
      lastFinishedAt, lastStatus: lease?.lastStatus ?? null,
      lastSuccessAt: lease?.lastStatus === 'ok' ? lastFinishedAt : typeof success === 'string' ? success : null,
      // Worker errors can contain provider URLs, tokens and client records.
      lastError: lease?.lastStatus === 'error' ? 'The last run failed. Check the app’s activity before retrying.' : null,
      nextScheduledAt: slot, nextRunAt: active ? slot : null, runCount: lease?.runCount ?? 0,
    };
  });
}

export async function setSchedule(db: Db, req: Request, name: string, enabled: boolean) {
    if (!currentPrincipal(req).isAdmin) throw forbidden();
    if (!registry.has(name)) throw notFound('Unknown job.');
    const reason = masterHold(name);
    if (enabled && reason) throw conflict(reason);
    const key = keyFor(name);
    await db.transaction(async tx => {
      await tx.insert(integrationSettings).values({ key, enabled: defaultEnabled(name) }).onConflictDoNothing();
      const [before] = await tx.select().from(integrationSettings).where(eq(integrationSettings.key, key)).for('update');
      if (before!.enabled === enabled) return;
      await tx.update(integrationSettings).set({ enabled, updatedById: currentPrincipal(req).userId, updatedAt: new Date() })
        .where(eq(integrationSettings.key, key));
      await audit(tx, req, {
        module: 'core', action: 'schedule.updated', entity: 'schedule', entityId: key,
        before: { enabled: before!.enabled }, after: { enabled },
      });
    });
}

export function jobControlRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);
  r.get('/:name/preflight', async (req, res) => {
    const job = (await getJobHealth(db)).find(j => j.name === req.params.name);
    if (!job) throw notFound('Unknown job.');
    const reason = job.blockedReason ?? (!job.enabled ? 'Schedule is paused.' : job.running ? 'A run is in progress.' : null);
    res.json({ ...job, wouldRun: !reason, reason: reason ?? 'Schedule gates passed. No worker was started.' });
  });
  r.post('/:name', async (req, res) => {
    const name = String(req.params.name);
    if (!registry.has(name)) throw notFound('Unknown job.');
    const { enabled } = parseBody(z.object({ enabled: z.boolean() }).strict(), req);
    await setSchedule(db,req,name,enabled);
    res.json((await getJobHealth(db)).find(j => j.name === name));
  });
  return r;
}

export async function runJob(db: Db, name: string): Promise<{ status: 'ok' | 'error' | 'skipped'; detail?: string }> {
  const job = registry.get(name);
  if (!job) throw notFound('Unknown job.');
  const hold = masterHold(name);
  if (hold) return { status: 'skipped', detail: hold };
  const key = keyFor(name);
  const lease = leaseFor(name);
  const owner = randomToken(8);
  // Serialize a pause with the lease claim. Pausing never interrupts an in-flight worker.
  const skipped = await db.transaction(async tx => {
    const [control] = await tx.select().from(integrationSettings).where(eq(integrationSettings.key, key)).for('share');
    if (!(control?.enabled ?? defaultEnabled(name))) return 'Schedule is paused.';
    await tx.insert(jobs).values({ name: lease }).onConflictDoNothing();
    const now = new Date();
    const claimed = await tx
      .update(jobs)
      .set({ lockedUntil: new Date(now.getTime() + job.leaseSeconds * 1000), lockedBy: owner, lastStartedAt: now, runCount: sql`${jobs.runCount} + 1` })
      .where(and(eq(jobs.name, lease), or(isNull(jobs.lockedUntil), lt(jobs.lockedUntil, now))))
      .returning();
    return claimed.length ? null : 'Another run is still going.';
  });
  if (skipped) return { status: 'skipped', detail: skipped };
  const owned = and(eq(jobs.name, lease), eq(jobs.lockedBy, owner));
  const lines: string[] = [];
  try {
    const detail = await job.run({ db, log: (m) => lines.push(m) });
    const lastFinishedAt = new Date();
    await db.transaction(async tx => {
      // Use the same lock order as a claim and never mark a superseded lease successful.
      await tx.select({ key: integrationSettings.key }).from(integrationSettings).where(eq(integrationSettings.key, key)).for('update');
      const done = await tx.update(jobs)
        .set({ lockedUntil: null, lockedBy: null, lastFinishedAt, lastStatus: 'ok', lastError: null })
        .where(owned).returning({ name: jobs.name });
      if (done.length) await tx.update(integrationSettings).set({ config: { lastSuccessAt: lastFinishedAt.toISOString() } })
        .where(eq(integrationSettings.key, key));
    });
    return { status: 'ok', detail: detail ?? lines.join('\n') };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.update(jobs).set({ lockedUntil: null, lockedBy: null, lastFinishedAt: new Date(), lastStatus: 'error', lastError: message.slice(0, 2000) }).where(owned);
    return { status: 'error', detail: message };
  }
}

export function jobRoutes(db: Db) {
  const r = Router();
  // Vercel Cron sends GET with "Authorization: Bearer <CRON_SECRET>".
  r.get('/:name', async (req, res) => {
    const secret = env().CRON_SECRET;
    const given = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    if (!secret || !safeEqual(sha256(given), sha256(secret))) throw forbidden();
    const result = await runJob(db, String(req.params.name));
    res.status(result.status === 'error' ? 500 : 200).json(result);
  });
  return r;
}
