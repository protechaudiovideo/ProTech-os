import { Router } from 'express';
import { and, ilike, or, sql } from 'drizzle-orm';
import { visibleCustomer } from '../crm/visible';
import { MODULES, atLeast } from '@shared/modules';
import { customers, projects } from '@shared/schema';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';

export function coreRoutes(db: Db) {
  const r = Router();

  /** The modules this person can open; the shell builds its sidebar from this. */
  r.get('/modules', (req, res) => {
    const p = currentPrincipal(req);
    res.json(MODULES.map((m) => ({ ...m, level: p.access[m.key] ?? 'none' })).filter((m) => m.level !== 'none'));
  });

  /** Global search. Customers and projects fill in from Phase 2; modules add their own results later. */
  r.get('/search', async (req, res) => {
    const p = currentPrincipal(req);
    const q = String(req.query.q ?? '').trim().slice(0, 100);
    if (q.length < 2 || !atLeast(p.access.crm ?? 'none', 'view')) return res.json({ results: [] });
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const [cs, ps] = await Promise.all([
      db.select({ id: customers.id, name: customers.displayName, email: customers.email }).from(customers)
        .where(and(visibleCustomer(), or(ilike(customers.displayName, like), ilike(customers.email, like), ilike(customers.phone, like)))).limit(8),
      db.select({ id: projects.id, name: projects.name, number: projects.number }).from(projects)
        .where(or(ilike(projects.name, like), ilike(sql`coalesce(${projects.number}, '')`, like))).limit(8),
    ]);
    res.json({
      results: [
        ...cs.map((c) => ({ type: 'customer', id: c.id, title: c.name, subtitle: c.email, url: `/customers/${c.id}` })),
        ...ps.map((x) => ({ type: 'project', id: x.id, title: x.name, subtitle: x.number, url: `/projects/${x.id}` })),
      ],
    });
  });

  return r;
}
