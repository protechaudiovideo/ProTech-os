// Scheduled jobs (plan §5): Vercel Cron calls /api/jobs/<name> with the CRON_SECRET bearer.
// A database lease per job means two runs never overlap, even across instances. This replaces
// the old apps' in-process timers, which stop when an autoscale app sleeps (audit A-PRJ-11,
// A-TCK-10, A-SGN-02, A-BAL-03).
import { Router } from 'express';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { jobs } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { randomToken, safeEqual, sha256 } from '../lib/crypto';
import { forbidden, notFound } from '../lib/http';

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

export async function runJob(db: Db, name: string): Promise<{ status: 'ok' | 'error' | 'skipped'; detail?: string }> {
  const job = registry.get(name);
  if (!job) throw notFound('Unknown job.');
  const owner = randomToken(8);
  await db.insert(jobs).values({ name }).onConflictDoNothing();
  const now = new Date();
  const claimed = await db
    .update(jobs)
    .set({ lockedUntil: new Date(now.getTime() + job.leaseSeconds * 1000), lockedBy: owner, lastStartedAt: now, runCount: sql`${jobs.runCount} + 1` })
    .where(and(eq(jobs.name, name), or(isNull(jobs.lockedUntil), lt(jobs.lockedUntil, now))))
    .returning();
  if (!claimed.length) return { status: 'skipped', detail: 'Another run is still going.' };
  const lines: string[] = [];
  try {
    const detail = await job.run({ db, log: (m) => lines.push(m) });
    await db.update(jobs).set({ lockedUntil: null, lockedBy: null, lastFinishedAt: new Date(), lastStatus: 'ok', lastError: null }).where(and(eq(jobs.name, name), eq(jobs.lockedBy, owner)));
    return { status: 'ok', detail: detail ?? lines.join('\n') };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.update(jobs).set({ lockedUntil: null, lockedBy: null, lastFinishedAt: new Date(), lastStatus: 'error', lastError: message.slice(0, 2000) }).where(and(eq(jobs.name, name), eq(jobs.lockedBy, owner)));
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
    // A new live snapshot can contain old queues. Do not process them on first deployment.
    if (env().VERCEL_ENV === 'production' && process.env.PRODUCTION_JOBS_ENABLED !== 'true') {
      return void res.json({ status: 'skipped', detail: 'Scheduled jobs held for launch review.' });
    }
    const result = await runJob(db, String(req.params.name));
    res.status(result.status === 'error' ? 500 : 200).json(result);
  });
  return r;
}
