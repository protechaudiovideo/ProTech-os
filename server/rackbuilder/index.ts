// Rack Builder module (Phase 4), ported as it is (decision D-08). The app's API (artifacts/api-server) is kept
// route for route under /api/rackbuilder: same paths, bodies, checks, replies and error messages. Changes to
// fit ProTech OS: ProTech OS login and module access instead of Clerk (lib/auth.ts), ProTech OS file storage
// instead of Replit object storage (lib/private-assets.ts), ProTech's own OpenAI key (lib/openai.ts),
// ProTech OS's D-Tools settings (lib/dtools-cloud.ts), and a scheduled job for the artwork worker (jobs.ts).
import { Router, type Request, type Response, type NextFunction } from 'express';
import { HttpError } from '../lib/http';
import libraryRouter from './routes/library';
import projectsRouter from './routes/projects';
import assetsRouter from './routes/assets';
import proposalsRouter from './routes/proposals';
import artworkRouter from './routes/artwork';
import rackPlanningRouter from './routes/rack-planning';
import exportsRouter from './routes/exports';
import dtoolsCloudRouter from './routes/dtools-cloud';
import { InputError } from './lib/proposal-common';
import { logger } from './lib/logger';
import { seedStarterDevices } from './lib/seed';
import './jobs';

// RCK-069: the app seeded its starter library before listening. Serverless functions have no start hook,
// so the seed runs once per server instance, before the first Rack Builder request (idempotent).
let seeded: Promise<void> | undefined;
export function ensureSeeded() {
  seeded ??= seedStarterDevices().catch((err) => {
    seeded = undefined;
    throw err;
  });
  return seeded;
}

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
  // RCK-110: the app's health check (ProTech OS's own public one is /api/health).
  router.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  router.use(libraryRouter);
  router.use(projectsRouter);
  router.use(assetsRouter);
  router.use(proposalsRouter);
  router.use(artworkRouter);
  router.use(rackPlanningRouter);
  router.use(exportsRouter);
  router.use(dtoolsCloudRouter);
  // RCK-111: input errors keep their status and message; anything unexpected is logged and gets the app's reply.
  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof InputError) return void res.status(err.status).json({ error: err.message });
    if (err instanceof HttpError) return next(err);
    if (err && typeof err === 'object' && 'type' in err && typeof (err as { type: unknown }).type === 'string' &&
      /^entity\./.test((err as { type: string }).type)) return next(err);
    logger.error({ err }, 'Request failed');
    if (res.headersSent) return next(err);
    return void res.status(500).json({ error: 'Request failed. Please retry or use a local product image upload.' });
  });
  return router;
}
