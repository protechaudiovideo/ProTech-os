// Proposals module (Fieldline, plan §3 step 6). Fieldline's Hono API runs inside ProTech OS: this router
// takes a request under /api/proposals, checks the ProTech OS module level, and hands it to Fieldline's app
// with the path rewritten back to /api/..., so Fieldline's route and service code stay as written.
import { Readable } from 'node:stream';
import { Router, type Request, type Response, type NextFunction } from 'express';
import type { Hono } from 'hono';
import type pg from 'pg';
import { atLeast, type AccessLevel } from '@shared/modules';
import { forbidden, unauthorized } from '../lib/http';
import { hasScope } from '../access/middleware';
import { getDb, getPool } from '../db';
import { onProposalSaved } from '../engineering/worker';
import { createApp } from './app';
import { loadConfig } from './config';
import { canRead } from '../crm/hub';
import { systemClock, type AppContext, type Principal } from './context';
import { createDb } from './db';
import { createLogger } from './log';
import { ensureTenant, PROTECH_TENANT } from './services/tenants';
import { addProposalTimeline, linkClientsToCustomers } from './customers';
import { handOffProject } from './os/handoff';
import { emitQuoteAccepted } from './os/accepted';

let context: AppContext | undefined;
let app: Hono<any> | undefined;
let tenantReady: Promise<string> | undefined;

/** The Fieldline context on ProTech OS's database pool. Tests may pass their own pool. */
export function proposalsContext(pool: pg.Pool = getPool()): AppContext {
  if (context) return context;
  const config = loadConfig({
    ...process.env,
    APP_BASE_URL: process.env.APP_BASE_URL || process.env.APP_URL || undefined,
    // Fieldline's env schema only knows these three; ProTech OS uses NODE_ENV the same way.
    NODE_ENV: ['development', 'production', 'test'].includes(process.env.NODE_ENV ?? '') ? process.env.NODE_ENV : 'development',
  });
  context = { config, db: createDb(pool), log: createLogger(config.logLevel), clock: systemClock, fetch: globalThis.fetch.bind(globalThis) };
  return context;
}

/** Test hook: use a different context (fake clock, fake providers). */
export function setProposalsContext(ctx: AppContext | undefined) {
  context = ctx;
  app = undefined;
  tenantReady = undefined;
}

/** The one ProTech workspace (tenant) inside Proposals, created on first use. */
export async function proposalsTenant(): Promise<string> {
  const ctx = proposalsContext();
  tenantReady ??= ensureTenant(ctx, { companyName: 'ProTech Audio & Video' }).catch((e) => {
    tenantReady = undefined;
    throw e;
  });
  return tenantReady;
}

function honoApp(): Hono<any> {
  app ??= createApp(proposalsContext()) as unknown as Hono<any>;
  return app;
}

/**
 * The level a request needs. Reads need view; writes need edit; company settings, payments setup and
 * the QuickBooks connection need manage, matching who could change settings in other modules.
 */
export function levelFor(method: string, path: string, body: unknown): Exclude<AccessLevel, 'none'> {
  if (method === 'GET' || method === 'HEAD') return 'view';
  const command = (body as { command?: { type?: unknown } } | undefined)?.command?.type;
  if (path === '/workspace' && command === 'company.save') return 'manage';
  // D-01: admins manage labor rates. Payment options and service plans are the team's (edit).
  if (path === '/workspace' && (command === 'library.save' || command === 'library.retire')) {
    const c = (body as { command?: { kind?: unknown; item?: { kind?: unknown } } }).command;
    return (c?.item?.kind ?? c?.kind) === 'labor_rate' ? 'manage' : 'edit';
  }
  if (path.startsWith('/quickbooks/')) return 'manage';
  return 'edit';
}

export function proposalsRoutes(): Router {
  const r = Router();
  r.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      const p = req.principal;
      if (!p) return next(unauthorized());
      const level = levelFor(req.method, req.path, req.body);
      if (!atLeast(p.access.proposals ?? 'none', level)) return next(forbidden());
      if (p.via === 'token' && !hasScope(p, 'proposals', level)) return next(forbidden('This token does not have that scope.'));

      const ctx = proposalsContext();
      const tenantId = await proposalsTenant();
      const principal: Principal = {
        userId: p.userId,
        tenantId,
        displayName: p.name,
        email: p.email,
        via: p.via === 'session' ? 'session' : 'token',
        // 'owner' opens Fieldline's browser endpoints, 'agent' its agent tools; the module level above decides
        // what this person may do.
        scopes: ['owner', 'agent'],
        canReadHistory: canRead(p, 'crm'),
        canReadInbox: p.via === 'session' && canRead(p, 'missioncontrol'),
      };

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined || k === 'host' || k === 'connection') continue;
        headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      }
      let body: BodyInit | undefined;
      const isJson = (req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (isJson) {
          // ProTech OS has already parsed JSON bodies (express.json); send the same JSON on.
          body = JSON.stringify(req.body ?? {});
          headers.delete('content-length');
        } else {
          body = Readable.toWeb(req) as unknown as BodyInit;
        }
      }
      const url = `http://proposals.local/api${req.url === '/' ? '' : req.url}`;
      const request = new Request(url, { method: req.method, headers, body, ...(body && !isJson ? { duplex: 'half' } : {}) } as RequestInit);
      const response = await honoApp().fetch(request, { principal });
      if (response.status < 400 && req.method !== 'GET' && req.method !== 'HEAD') {
        // Keep every Fieldline client tied to its CRM customer and its proposal history on the customer's
        // timeline (plan §3: everything hangs off the customer).
        const command = (req.body as { command?: { type?: unknown } } | undefined)?.command?.type;
        const accepting = command === 'opportunity.win' || /^\/proposals\/[^/]+\/accept$/.test(req.path);
        // Acceptance records the existing agreement. It must never reconcile an unlinked payer by contact details.
        await (accepting ? addProposalTimeline : linkClientsToCustomers)(ctx, tenantId)
          .catch((e) => ctx.log.warn('proposals.customer_link_failed', { message: e instanceof Error ? e.message : String(e) }));
        // Plan 5.9: a project made from an accepted proposal creates the job and its equipment list.
        if (req.path === '/workspace' && command === 'quote.save' && p.via==='session' && typeof req.body.command.quoteId==='string') {
          onProposalSaved(getDb(),req.body.command.quoteId,p.userId);
        }
        if (req.path === '/workspace' && command === 'opportunity.win') {
          const selectedId = (JSON.parse(await response.clone().text()) as { selectedId?: string | null }).selectedId;
          if (selectedId) {
            await handOffProject(ctx, tenantId, selectedId, { method: 'offline_acceptance', actorName: p.name }).catch((e) =>
              ctx.log.warn('proposals.handoff_failed', { projectId: selectedId, message: e instanceof Error ? e.message : String(e) }));
          }
        }
        // AUT-010: recording a client's approval (offline acceptance) sets the job up when the automation is on.
        if (/^\/proposals\/[^/]+\/accept$/.test(req.path)) {
          const accepted = JSON.parse(await response.clone().text()) as { quoteId?: string; replayed?: boolean };
          if (accepted.quoteId) await emitQuoteAccepted({ quoteId: accepted.quoteId, method: 'offline_acceptance', actorName: p.name });
        }
      }
      res.status(response.status);
      response.headers.forEach((value, key) => {
        if (key === 'content-length' || key === 'transfer-encoding') return;
        res.setHeader(key, value);
      });
      res.send(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      next(e);
    }
  });
  return r;
}

export { PROTECH_TENANT };
