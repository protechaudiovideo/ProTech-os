// Admin → Data move (core Admin only, signed-in session): which apps are configured (whether the
// SRC_* setting exists, never its value), start or resume a rehearsal, progress, checks and the
// unmatched lists as CSV. The copying itself happens in the datamove-worker job.
import { Router } from 'express';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { datamoveChecks, datamoveRuns, datamoveSteps, datamoveUnmatched, users } from '@shared/schema';
import type { Db } from '../db';
import { notFound } from '../lib/http';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import { audit } from '../core/audit';
import { COPIERS, getCopier } from './registry';
import { datamoveBlocked, environmentName, isConfigured, resumeRun, runKind, startRun, tick } from './runner';

const runIdParam = z.coerce.number().int().positive();

export async function runDetail(db: Db, runId: number) {
  const [run] = await db
    .select({ run: datamoveRuns, startedBy: users.name })
    .from(datamoveRuns)
    .leftJoin(users, eq(users.id, datamoveRuns.startedById))
    .where(eq(datamoveRuns.id, runId));
  if (!run) return null;
  const copier = getCopier(run.run.app);
  const [steps, checks, unmatched] = await Promise.all([
    db.select().from(datamoveSteps).where(eq(datamoveSteps.runId, runId)).orderBy(asc(datamoveSteps.position)),
    db.select().from(datamoveChecks).where(eq(datamoveChecks.runId, runId)).orderBy(asc(datamoveChecks.id)),
    db.select().from(datamoveUnmatched).where(eq(datamoveUnmatched.runId, runId)).orderBy(desc(datamoveUnmatched.rows), sql`${datamoveUnmatched.key} collate "C"`),
  ]);
  return {
    ...run.run,
    startedBy: run.startedBy,
    steps: steps.map((s) => ({ ...s, label: copier?.steps.find((c) => c.key === s.key)?.label ?? s.key, skippedKeys: undefined })),
    checks,
    unmatched,
  };
}

export function datamoveRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  r.get('/', async (_req, res) => {
    const runs = await db.select().from(datamoveRuns).orderBy(desc(datamoveRuns.id));
    const apps = await Promise.all(
      COPIERS.map(async (c) => {
        const latest = runs.find((x) => x.app === c.key);
        return {
          key: c.key,
          label: c.label,
          envVar: c.envVar,
          configured: isConfigured(c),
          steps: c.steps.map((s) => ({ key: s.key, label: s.label })),
          notCopied: c.ignoredTables ?? {},
          latestRun: latest ? await runDetail(db, latest.id) : null,
          runs: runs.filter((x) => x.app === c.key).slice(0, 10).map((x) => ({ id: x.id, status: x.status, kind: x.kind, createdAt: x.createdAt, finishedAt: x.finishedAt })),
        };
      }),
    );
    res.json({ environment: environmentName(), kind: runKind(), blocked: datamoveBlocked(), apps });
  });

  r.get('/runs/:id', async (req, res) => {
    const detail = await runDetail(db, runIdParam.parse(req.params.id));
    if (!detail) throw notFound();
    res.json(detail);
  });

  r.post('/apps/:app/start', async (req, res) => {
    const run = await startRun(db, String(req.params.app), currentPrincipal(req).userId);
    await audit(db, req, { module: 'core', action: 'datamove.started', entity: 'datamove_run', entityId: String(run.id), after: { app: run.app, kind: run.kind } });
    res.status(201).json(run);
  });

  // Previews don't run Vercel's scheduled jobs, so the page keeps an active copy moving while it is open: one short
  // step of work per call (the same runner and lease as the every-minute job, so the two never overlap).
  r.post('/tick', async (_req, res) => {
    res.json({ message: await tick(db, { budgetMs: 45_000 }) });
  });

  r.post('/runs/:id/resume', async (req, res) => {
    const run = await resumeRun(db, runIdParam.parse(req.params.id));
    await audit(db, req, { module: 'core', action: 'datamove.resumed', entity: 'datamove_run', entityId: String(run.id), after: { app: run.app } });
    res.json(run);
  });

  r.get('/runs/:id/unmatched.csv', async (req, res) => {
    const runId = runIdParam.parse(req.params.id);
    const kind = z.enum(['person', 'customer']).parse(req.query.kind ?? 'person');
    const [run] = await db.select().from(datamoveRuns).where(eq(datamoveRuns.id, runId));
    if (!run) throw notFound();
    const rows = await db
      .select()
      .from(datamoveUnmatched)
      .where(and(eq(datamoveUnmatched.runId, runId), inArray(datamoveUnmatched.kind, [kind])))
      .orderBy(desc(datamoveUnmatched.rows), sql`${datamoveUnmatched.key} collate "C"`);
    const head = kind === 'person' ? ['Email', 'Name', 'Rows not copied', 'What', 'Examples'] : ['Source record', 'Name', 'Rows', 'What', 'Examples', 'Why', 'Candidate customer ids'];
    const lines = rows.map((u) => {
      const d = u.details as { what?: Record<string, number>; examples?: string[]; reason?: string; candidates?: string[] };
      const what = Object.entries(d.what ?? {}).map(([w, n]) => `${w}: ${n}`).join('; ');
      const base = [u.key, u.label, String(u.rows), what, (d.examples ?? []).join('; ')];
      return kind === 'person' ? base : [...base, d.reason ?? '', (d.candidates ?? []).join('; ')];
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="datamove-${run.app}-run${run.id}-unmatched-${kind === 'person' ? 'people' : 'customers'}.csv"`);
    res.send([head, ...lines].map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n');
  });

  return r;
}

/** CSV cell, quoted when needed; a leading = + - @ is prefixed so spreadsheets never run it as a formula. */
export function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
