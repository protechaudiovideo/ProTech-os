import { inventoryParity } from '../datamove/inventory-parity';
import { sourceFreshness } from '../datamove/freshness';
import { reviewStorage } from './storage-review';
import { Router } from 'express';
import { requireAdmin } from '../access/middleware';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { getJobHealth, jobControlRoutes } from './jobs';
import { deliveryHealth, deliveryRoutes } from './delivery-controls';
import { getFoundationHealth } from './foundation-health';
import { checkConnection, getConnectionHealth } from '../integrations/health';

export function healthRoutes(db: Db) {
  const routes = Router();
  routes.use(requireAdmin, (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  routes.use('/jobs', jobControlRoutes(db));
  routes.use('/delivery', deliveryRoutes(db));
  routes.post('/inventory-parity/:source', async (req, res) => {
    const source = req.params.source;
    if (source !== 'os' && !(source === 'legacy' && env().VERCEL_ENV === 'preview')) {
      return res.status(404).json({error:'Source not available here.'});
    }
    try {
      res.json(await inventoryParity(db, source));
    } catch {
      res.status(503).json({error:'Could not complete the stock comparison. No data was changed.'});
    }
  });
  routes.post('/source-review/:app', async (req, res) => {
    // The legacy read-only connections live in Preview only. Never inherit or copy them into Production.
    if (env().VERCEL_ENV !== 'preview' || !['projects','inventory','protrack','timeclock'].includes(req.params.app)) {
      return res.status(404).json({ error: 'No source check here.' });
    }
    res.json(await sourceFreshness(db, req.params.app));
  });
  routes.post('/storage/review', async (_req, res) => {
    try {
      res.json(await reviewStorage(db));
    } catch {
      res.status(503).json({error:'Could not verify the full storage list. No files were changed.'});
    }
  });
  routes.get('/', async (_req, res) => {
    // A single failed provider query must not hide the stop controls.
    const [connections, jobs, foundation, delivery] = await Promise.allSettled([
      getConnectionHealth(db), getJobHealth(db), getFoundationHealth(db), deliveryHealth(db),
    ]);
    res.json({
      environment: env().VERCEL_ENV === 'production' ? 'Live' : env().VERCEL_ENV === 'preview' ? 'Demo' : 'Local',
      checkedAt: new Date().toISOString(),
      outbound: outboundEnabled(),
      connections: connections.status === 'fulfilled' ? connections.value : null,
      jobs: jobs.status === 'fulfilled' ? jobs.value : null,
      foundation: foundation.status === 'fulfilled' ? foundation.value : null,
      delivery: delivery.status === 'fulfilled' ? delivery.value : null,
    });
  });
  routes.get('/connections/:id/check', async (req, res) => {
    res.json(await checkConnection(db, String(req.params.id)));
  });
  return routes;
}
