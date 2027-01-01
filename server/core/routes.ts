import { Router } from 'express';
import { z } from 'zod';
import { isModuleKey, MODULES } from '@shared/modules';
import { forbidden, parseBody } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { revision } from '../platform/mcp-refresh';
import { federatedSearch } from './search';
import './search-tool';
import './feedback-tools';
import { feedbackRoutes } from './feedback';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';

const pageFailure = z.strictObject({
  kind: z.enum(['asset', 'render']),
  module: z.string().refine(value => value === 'shell' || isModuleKey(value)),
  version: z.enum(['current', 'changed', 'unknown']),
});

export function coreRoutes(db: Db) {
  const r = Router();
  r.use(feedbackRoutes(db));

  // @mcp skip Only a signed-in browser can report a failure in its own page loader.
  r.post('/page-failures', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const report = parseBody(pageFailure, req);
    if (report.module !== 'shell' && (p.access[report.module] ?? 'none') === 'none') throw forbidden();
    await rateLimit(db, 'page-failure:' + p.userId, 6, 60_000);
    // Keep the log suitable for counting by release. Never include request or principal details.
    console.warn('page_failure', { ...report, revision });
    res.sendStatus(204);
  });

  /** The modules this person can open; the shell builds its sidebar from this. */
  r.get('/modules', (req, res) => {
    const p = currentPrincipal(req);
    res.json(MODULES.map((m) => ({ ...m, level: p.access[m.key] ?? 'none' })).filter((m) => m.level !== 'none'));
  });

  /** Federated search (TOD-040): grouped results from every module the person may view, filtered on the server. */
  // @mcp core_search
  r.get('/search', async (req, res) => {
    res.json(await federatedSearch(db, currentPrincipal(req), String(req.query.q ?? '')));
  });

  return r;
}
