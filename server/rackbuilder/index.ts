// Rack Builder (rebuilt small, D-42 / plan 5.10). A rack belongs to a job; one builder screen with totals and three
// checks; deterministic auto-arrange; autosave with automatic history; "Lock for install"; a 3-page print.
// Removed features answer 410 Gone; their tables and rows are kept (nothing is dropped).
import { Router, type Request, type Response, type NextFunction } from 'express';
import { HttpError } from '../lib/http';
import libraryRouter from './routes/library';
import racksRouter from './routes/racks';
import mediaBoxesRouter from './routes/media-boxes';
import './media-box-tools';
import { InputError } from './lib/proposal-common';
import { logger } from './lib/logger';
import { seedStarterDevices } from './lib/seed';
import { onProposalAccepted } from '../proposals/os/accepted';
import { queueRackDraft } from './lib/acceptance';
import './tools';

onProposalAccepted(async event => {
  if (event.materialsProjectId) await queueRackDraft(event.materialsProjectId, event.coreProjectId);
});

// RCK-069: the starter devices are inserted once per server instance, before the first Rack Builder request (idempotent).
let seeded: Promise<void> | undefined;
export function ensureSeeded() {
  seeded ??= seedStarterDevices().catch((err) => {
    seeded = undefined;
    throw err;
  });
  return seeded;
}

/** Routes of features removed in the rebuild (D-42). Their data stays in the rackbuilder schema. */
const REMOVED = [
  /^\/projects(\/[^/]+)?$/, /^\/projects\/[^/]+\/(duplicate|status|racks|export\.pdf|proposal-imports)$/,
  /^\/proposal-mapping-presets/, /^\/proposal-imports/, /^\/dtools-cloud/, /^\/artwork/, /^\/devices\/[^/]+\/(artwork|evidence)/,
  /^\/device-requests/, /^\/rack-standards/, /^\/rack-templates/, /^\/rack-layout/, /^\/racks\/validate$/,
  /^\/racks\/[^/]+\/(approve|layout-tray)$/, /^\/notifications/, /^\/assets\/uploads$/, /^\/assets\/[^/]+\/(bytes|complete)$/,
];

export function rackbuilderRoutes() {
  const router = Router();
  router.use(async (_req, _res, next) => {
    try {
      await ensureSeeded();
      next();
    } catch (err) {
      next(err);
    }
  });
  router.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  router.use('/media-boxes', mediaBoxesRouter);
  router.use(libraryRouter);
  router.use(racksRouter);
  router.use((req, res, next) => {
    if (!REMOVED.some((r) => r.test(req.path))) return next();
    res.status(410).json({ error: 'This Rack Builder feature was removed in the simpler Rack Builder. Its saved data is kept.' });
  });
  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof InputError) return void res.status(err.status).json({ error: err.message });
    if (err instanceof HttpError) return next(err);
    if (err && typeof err === 'object' && 'type' in err && typeof (err as { type: unknown }).type === 'string' &&
      /^entity\./.test((err as { type: string }).type)) return next(err);
    logger.error({ err }, 'Request failed');
    if (res.headersSent) return next(err);
    return void res.status(500).json({ error: 'Something went wrong in Rack Builder. Please try again.' });
  });
  return router;
}
