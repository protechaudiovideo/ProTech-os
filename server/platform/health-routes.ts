import { sealedSource } from '../datamove/owner-snapshot';
import { amazonRoutes, verifyAmazon } from '../protrack/amazon-connection';
import { sql } from 'drizzle-orm';
import { packageParity, parcelSnapshot } from '../datamove/package-parity';
import { verifyCarrierAccess, lookupCarrier, detectCarrierFromTrackingNumber } from '../protrack/tracking';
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
  // @mcp skip Temporary encrypted read of original sources restricted to preview admin sessions.
  routes.get('/source-reconciliation/:app',async(req,res)=>{
    const app=req.params.app;
    if(env().VERCEL_ENV!=='preview'||Date.now()>=Date.parse('2026-12-30T00:00Z')||(app!=='timeclock'&&app!=='protrack'))return res.sendStatus(404);
    const data=await sealedSource(app);
    res.attachment(app+'-source28.bin').send(data);
  });
  routes.use('/amazon', amazonRoutes(db));
  routes.use('/jobs', jobControlRoutes(db));
  routes.use('/delivery', deliveryRoutes(db));
  routes.post('/package-parity', async (_req,res) => {
    if (env().VERCEL_ENV !== 'preview') return res.sendStatus(404);
    res.json(await packageParity(db));
  });
  // Only Preview may read the legacy tracker. Both datasets stay in their
  // respective environments. The admin compares salted digests in the browser.
  routes.post('/package-snapshot/:source', async (req, res) => {
    const legacy = req.params.source === 'legacy';
    if (legacy ? env().VERCEL_ENV !== 'preview' : req.params.source !== 'os') {
      return res.sendStatus(404);
    }
    const { salt, end } = req.body ?? {};
    if (!legacy && (typeof salt !== 'string' || typeof end !== 'string' ||
        Object.keys(req.body).some(key => key !== 'salt' && key !== 'end'))) {
      return res.sendStatus(400);
    }
    try {
      res.json(await parcelSnapshot(db, legacy, legacy ? undefined : { salt, end }));
    } catch {
      res.status(503).json({ error: 'Unable to verify the full time window. Create a new comparison code and retry.' });
    }
  });
  // On-demand, read-only. Only query this carrier about its own recent inbound
  // parcel. Never return the number, delivery details or provider response.
  routes.post('/parcel-check/:carrier', async (req,res) => {
    const {carrier} = req.params;
    if (carrier === 'amazon-business') return res.json(await verifyAmazon(db));
    if (carrier !== 'ups' && carrier !== 'usps' && carrier !== 'fedex') return res.sendStatus(404);
    const candidates = await db.execute<{number:string}>(sql`
      select tracking_number as number from protrack.packages
      where carrier=${carrier} and not is_return and status <> 'canceled'
        and created_at > now() - interval '60 days'
      order by from_email desc nulls last, created_at desc limit 20`);
    const candidate = candidates.rows.find(r => detectCarrierFromTrackingNumber(r.number)===carrier);
    if (!candidate) return res.json(await verifyCarrierAccess(carrier));
    const outcome = await lookupCarrier(candidate.number,carrier);
    const detail = outcome.failure ? 'Carrier check failed ('+outcome.failure.replaceAll('_',' ')+').'
      : 'Carrier confirmed a recent parcel. No records changed.';
    res.json({ok:!!outcome.result,detail});
  });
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
