// The D-Tools move-out (D-43, DTM-050..056) API. Admins only (signed in, not a bot). D-51 removed its page and its
// every-minute job: the overview (read-only) and the cut over (which only switches D-Tools reads off) remain;
// starting, continuing and undoing the cut over answer 410 Gone.
import { Router } from 'express';
import { z } from 'zod';
import { dtoolsRemoved } from '../../lib/dtools-removed';
import type { Db } from '../../db';
import { currentPrincipal, requireAdmin } from '../../access/middleware';
import { parseBody } from '../../lib/http';
import { audit } from '../../core/audit';
import { cutOver } from './cutover';
import { moveOverview } from './move';

export function dtoolsMoveRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  r.get('/', async (_req, res) => {
    res.json(await moveOverview(db));
  });

  // D-51: D-Tools is no longer used; the move-out cannot be started or continued any more (410 Gone).
  r.post('/start', dtoolsRemoved);
  r.post('/tick', dtoolsRemoved);

  r.post('/cut-over', async (req, res) => {
    parseBody(z.object({ confirm: z.literal('CUT OVER') }), req);
    const p = currentPrincipal(req);
    const row = await cutOver(db, { id: p.userId, name: p.name });
    await audit(db, req, { module: 'admin', action: 'dtools.cut_over', entity: 'dtools_cutover', entityId: 'dtools', after: { cutAt: row.cutAt, previous: row.previous } });
    res.json(await moveOverview(db));
  });

  r.post('/undo-cut-over', dtoolsRemoved);

  return r;
}
