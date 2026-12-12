// Admin → Data move → D-Tools move-out (D-43, DTM-050..056). Admins only (signed in, not a bot). Dry run, import,
// progress (the page keeps a running import moving while it is open; the every-minute job does the rest), the list
// of things that need Ben, and the cut over with its undo. Every start and the cut over are in the audit log.
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../db';
import { currentPrincipal, requireAdmin } from '../../access/middleware';
import { parseBody } from '../../lib/http';
import { audit } from '../../core/audit';
import { cutOver, undoCutOver } from './cutover';
import { moveOverview, startMove, tickWithLease } from './move';

/** The page waits for one call; shorter than the job's so the page stays responsive. */
const PAGE_BUDGET_MS = 20_000;

export function dtoolsMoveRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  r.get('/', async (_req, res) => {
    res.json(await moveOverview(db));
  });

  r.post('/start', async (req, res) => {
    const { mode } = parseBody(z.object({ mode: z.enum(['dry_run', 'import']) }), req);
    const p = currentPrincipal(req);
    const run = await startMove(db, mode, { id: p.userId, name: p.name });
    await audit(db, req, { module: 'admin', action: mode === 'dry_run' ? 'dtools_move.dry_run_started' : 'dtools_move.import_started', entity: 'dtools_move_run', entityId: String(run.id) });
    const first = await tickWithLease(db, { budgetMs: PAGE_BUDGET_MS });
    res.status(201).json({ run: first.run ?? run, message: first.message });
  });

  // Previews do not run Vercel's scheduled jobs: while an import is running and this page is open, the page calls
  // this again and again (the same lease as the job, so two calls never overlap).
  r.post('/tick', async (_req, res) => {
    res.json(await tickWithLease(db, { budgetMs: PAGE_BUDGET_MS }));
  });

  r.post('/cut-over', async (req, res) => {
    parseBody(z.object({ confirm: z.literal('CUT OVER') }), req);
    const p = currentPrincipal(req);
    const row = await cutOver(db, { id: p.userId, name: p.name });
    await audit(db, req, { module: 'admin', action: 'dtools.cut_over', entity: 'dtools_cutover', entityId: 'dtools', after: { cutAt: row.cutAt, previous: row.previous } });
    res.json(await moveOverview(db));
  });

  r.post('/undo-cut-over', async (req, res) => {
    const p = currentPrincipal(req);
    const row = await undoCutOver(db, { id: p.userId, name: p.name });
    await audit(db, req, { module: 'admin', action: 'dtools.cut_over_undone', entity: 'dtools_cutover', entityId: 'dtools', after: { undoneAt: row.undoneAt, restored: row.previous } });
    res.json(await moveOverview(db));
  });

  return r;
}
