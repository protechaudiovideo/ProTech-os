import { opportunityRows } from '@shared/proposals/opportunities';
import { withOriginals } from '../os/originals';
import type { Hono } from 'hono';
import { LIMITS, QUOTE_STATUS_LABELS, STAGE_LABELS, PROJECT_STATUS_LABELS } from '@shared/proposals/constants';
import { calculateQuote } from '@shared/proposals/calc';
import { readJson, requireOwner, type AppEnv } from '../http/hono';
import { catalogReadout, normalizeKey, searchCatalog } from '../services/catalog';
import { acceptOffline, auditReceipt, getPublicationDetail, listPublications, publish, requestManagerReview } from '../services/publications';
import { executeMutation, loadWorkspace } from '../services/workspace';
import { getTenant, listChangeOrders, listClients, listOpportunities, listProjects, listQuotes, listTemplates, tenantCompany } from '../services/repo';
import type { Product } from '@shared/proposals/schemas';
import type { ProductRow } from '../services/repo';
import { mapProduct } from '../services/repo';
import { badRequest } from '../http/errors';
import { canRelease } from '../services/release';

async function workspace(ctx: Parameters<typeof loadWorkspace>[0], p: ReturnType<typeof requireOwner>) {
  return { ...await loadWorkspace(ctx, p.tenantId, p.canReadHistory), canRelease: await canRelease(p) };
}

export function registerCoreRoutes(app: Hono<AppEnv>) {
  // -------------------------------------------------------------------------
  // Workspace snapshot + shared command endpoint
  // -------------------------------------------------------------------------
  // @mcp proposals_workspace
  app.get('/api/workspace', async (c) => {
    const p = requireOwner(c);
    return c.json(await workspace(c.get('ctx'), p));
  });

  app.post('/api/workspace', async (c) => {
    const p = requireOwner(c);
    const ctx = c.get('ctx');
    const body = await readJson(c, undefined, LIMITS.workspaceBodyBytes);
    const outcome = await executeMutation(ctx, p, body);
    return c.json({ ...outcome, workspace: await workspace(ctx, p) });
  });

  // -------------------------------------------------------------------------
  // Fixed proposal snapshots and reported offline approval
  // -------------------------------------------------------------------------
  // @mcp proposals_history
  app.get('/api/proposals', async (c) => {
    const p = requireOwner(c);
    const quoteId = c.req.query('quoteId');
    if (!quoteId) throw badRequest('quoteId is required.');
    return c.json(await listPublications(c.get('ctx'), p.tenantId, quoteId, p.canReadHistory, p.canReadInbox));
  });

  app.post('/api/proposals', async (c) => {
    const p = requireOwner(c);
    const body = await readJson(c);
    const result = await publish(c.get('ctx'), p, body);
    return c.json(result, result.created ? 201 : 200);
  });

  // @mcp skip Opening the Inbox decision requires a signed-in designer. proposals_history exposes the review state.
  app.post('/api/proposals/estimate-review', async (c) => {
    const p = requireOwner(c);
    return c.json(await requestManagerReview(c.get('ctx'), p, await readJson(c)));
  });

  // @mcp proposals_snapshot
  app.get('/api/proposals/:id', async (c) => {
    const p = requireOwner(c);
    const publication = await getPublicationDetail(c.get('ctx'), p.tenantId, c.req.param('id'));
    return c.json({ ...publication, canAccept: publication.canAccept && await canRelease(p) });
  });

  // @mcp proposals_snapshot
  app.get('/api/proposals/:id/receipt', async (c) => {
    const p = requireOwner(c);
    const receipt = await auditReceipt(c.get('ctx'), p.tenantId, c.req.param('id'));
    c.header('Content-Disposition', `attachment; filename="fieldline-${receipt.proposal.number}-v${receipt.proposal.version}-audit-${receipt.snapshotId}.json"`);
    return c.json(receipt);
  });

  app.post('/api/proposals/:id/accept', async (c) => {
    const p = requireOwner(c);
    const body = await readJson(c);
    return c.json(await acceptOffline(c.get('ctx'), p, c.req.param('id'), body));
  });

  // -------------------------------------------------------------------------
  // Global search (server-side, full catalog)
  // -------------------------------------------------------------------------
  app.get('/api/search', async (c) => {
    const p = requireOwner(c);
    const ctx = c.get('ctx');
    const q = (c.req.query('q') ?? '').trim().slice(0, 120);
    if (!q) return c.json({ query: '', groups: [] });
    const needle = normalizeKey(q);
    const has = (...fields: string[]) => fields.some((f) => normalizeKey(f).includes(needle));
    const clients = await listClients(ctx.db, p.tenantId);
    const clientName = new Map(clients.map((cl) => [cl.id, cl.name]));
    const opps = await listOpportunities(ctx.db, p.tenantId);
    const oppById = new Map(opps.map((o) => [o.id, o]));
    const quotes = await listQuotes(ctx.db, p.tenantId);
    const projects = await listProjects(ctx.db, p.tenantId);
    const matches = quotes
      .filter((qt) => {
        const opp = oppById.get(qt.opportunityId);
        return has(qt.title, qt.number, opp ? clientName.get(opp.clientId) ?? '' : '');
      })
      .slice(0, 10);
    const proposals = (await withOriginals(ctx.db, p.tenantId, matches, p.canReadHistory))
      .map((qt) => {
        const opp = oppById.get(qt.opportunityId);
        return {
          id: qt.id,
          title: `${qt.number} v${qt.version} · ${qt.title}`,
          subtitle: `${opp ? clientName.get(opp.clientId) ?? '' : ''} · ${QUOTE_STATUS_LABELS[qt.status]} · $${((qt.original?.totalCents ?? calculateQuote(qt).totalCents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
          href: `/quotes/${qt.id}`,
        };
      });
    const projectHits = projects
      .filter((pj) => has(pj.name, pj.number, clientName.get(pj.clientId) ?? ''))
      .slice(0, 8)
      .map((pj) => ({ id: pj.id, title: `${pj.number} · ${pj.name}`, subtitle: `${clientName.get(pj.clientId) ?? ''} · ${PROJECT_STATUS_LABELS[pj.status]}`, href: `/projects/${pj.id}` }));
    const clientHits = clients
      .filter((cl) => has(cl.name, cl.contact, cl.email))
      .slice(0, 8)
      .map((cl) => ({ id: cl.id, title: cl.name, subtitle: [cl.contact, cl.email].filter(Boolean).join(' · '), href: `/clients?focus=${cl.id}` }));
    const oppHits = opportunityRows(opps, clients, quotes)
      .filter((o) => has(o.name, o.clientName, o.jobName))
      .slice(0, 8)
      .map((o) => ({ id: o.id, title: o.clientName, subtitle: [o.jobName, STAGE_LABELS[o.stage]].filter(Boolean).join(' · '), href: `/opportunities?focus=${o.id}` }));
    const products = (await searchCatalog(ctx.db, p.tenantId, { q, limit: 8 })).products.map((pr: Product) => ({
      id: pr.id,
      title: pr.name,
      subtitle: pr.category,
      href: `/catalog?focus=${pr.id}`,
    }));
    const groups = [
      { type: 'proposals', label: 'Proposals', items: proposals },
      { type: 'projects', label: 'Projects', items: projectHits },
      { type: 'clients', label: 'Clients', items: clientHits },
      { type: 'opportunities', label: 'Opportunities', items: oppHits },
      { type: 'products', label: 'Products', items: products },
    ].filter((g) => g.items.length);
    // Cap the displayed result count at 30.
    let remaining = 30;
    for (const g of groups) {
      g.items = g.items.slice(0, Math.max(0, remaining));
      remaining -= g.items.length;
    }
    return c.json({ query: q, groups: groups.filter((g) => g.items.length) });
  });

  // -------------------------------------------------------------------------
  // Full workspace JSON export (includes every catalog page; never secrets)
  // -------------------------------------------------------------------------
  app.get('/api/export/workspace', async (c) => {
    const p = requireOwner(c);
    const ctx = c.get('ctx');
    const t = await getTenant(ctx.db, p.tenantId);
    const catalog = (await ctx.db.prepare('SELECT * FROM products WHERE tenant_id = ? ORDER BY manufacturer, name, id').all(p.tenantId) as ProductRow[]).map(row => ({ ...catalogReadout(mapProduct(row)), isActive: row.is_active }));
    const data = {
      clients: await listClients(ctx.db, p.tenantId),
      opportunities: await listOpportunities(ctx.db, p.tenantId),
      quotes: await withOriginals(ctx.db, p.tenantId, await listQuotes(ctx.db, p.tenantId), p.canReadHistory),
      templates: await listTemplates(ctx.db, p.tenantId),
      changeOrders: await listChangeOrders(ctx.db, p.tenantId),
      projects: await listProjects(ctx.db, p.tenantId),
      catalog,
    };
    const exportedAt = ctx.clock.now().toISOString();
    const body = {
      format: 'fieldline.workspace-export/1',
      exportedAt,
      revision: t.revision,
      sampleData: t.sample_data === 1,
      company: tenantCompany(t),
      counts: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length])),
      scopeNote:
        'Includes company, clients, opportunities, proposals, templates, change orders, projects and the full catalog. Excludes transcripts, publication/audit records, payment records, QuickBooks connections, API tokens and all secrets. This is not a full disaster-recovery backup, and Fieldline does not yet import this file.',
      ...data,
    };
    const safeName = (tenantCompany(t).name || 'workspace').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'workspace';
    c.header('Content-Disposition', `attachment; filename="fieldline-${safeName}-export-${exportedAt.slice(0, 10)}.json"`);
    return c.json(body);
  });
}

