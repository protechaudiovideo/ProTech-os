// QuickBooks Online SANDBOX: OAuth connection + read-only previews. No accounting writes.
import type { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { todayIn } from '@shared/proposals/dates';
import { readJson, requireOwner, type AppEnv } from '../http/hono';
import {
  disconnect,
  handleCallback,
  qboDataRequestSchema,
  qboStatus,
  QBO_BROWSER_COOKIE,
  QBO_CALLBACK_ERRORS,
  readPreview,
  startConnect,
} from '../services/quickbooks';

// ProTech OS: paths the browser sees are under /api/proposals and /proposals (the bridge strips the prefix).
const COOKIE_PATH = '/api/proposals/quickbooks';
const ACCOUNTING = '/proposals/accounting';

export function registerQuickBooksRoutes(app: Hono<AppEnv>): void {
  /** Setup/connection status only — never secrets. */
  app.get('/api/quickbooks', async (c) => {
    const p = requireOwner(c);
    return c.json(await qboStatus(c.get('ctx'), p.tenantId));
  });

  /** Creates a one-time OAuth authorization flow bound to this owner and browser. */
  app.post('/api/quickbooks/connect', async (c) => {
    const p = requireOwner(c);
    const ctx = c.get('ctx');
    const body = await readJson(c, z.object({ reconnect: z.boolean().optional() }), 10_000);
    const { authorizeUrl, browserNonce, expiresAt } = await startConnect(ctx, p, { reconnect: body.reconnect });
    setCookie(c, QBO_BROWSER_COOKIE, browserNonce, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: ctx.config.secureCookies,
      path: COOKIE_PATH,
      maxAge: 600,
    });
    return c.json({ authorizeUrl, expiresAt });
  });

  /** Intuit redirects the browser here. Validates everything before the single code exchange. */
  app.get('/api/quickbooks/callback', async (c) => {
    const ctx = c.get('ctx');
    const p = c.get('principal');
    if (!p || p.via !== 'session') return c.redirect(`${ACCOUNTING}?qbo_error=session_required`, 302);
    const q = (k: string) => {
      const v = c.req.query(k);
      return v && v.length <= 2_000 ? v : undefined;
    };
    const browserNonce = getCookie(c, QBO_BROWSER_COOKIE);
    deleteCookie(c, QBO_BROWSER_COOKIE, { path: COOKIE_PATH });
    const outcome = await handleCallback(ctx, p, { code: q('code'), state: q('state'), realmId: q('realmId'), error: q('error') }, browserNonce);
    if (outcome.ok) return c.redirect(`${ACCOUNTING}?qbo=connected`, 302);
    const code = (QBO_CALLBACK_ERRORS as readonly string[]).includes(outcome.error) ? outcome.error : 'provider_error';
    return c.redirect(`${ACCOUNTING}?qbo_error=${code}`, 302);
  });

  /** Revokes at Intuit; only confirmed revocation removes the connection. */
  app.post('/api/quickbooks/disconnect', async (c) => {
    const p = requireOwner(c);
    const body = await readJson(c, z.object({ removeLocalOnly: z.boolean().optional() }), 10_000);
    return c.json(await disconnect(c.get('ctx'), p, { removeLocalOnly: body.removeLocalOnly }));
  });

  /** Allowlisted sandbox read preview (POST for a JSON body; performs no accounting write). */
  app.post('/api/quickbooks/data', async (c) => {
    const p = requireOwner(c);
    const ctx = c.get('ctx');
    const body = await readJson(c, qboDataRequestSchema, 10_000);
    return c.json(await readPreview(ctx, p.tenantId, body.entity, body.page, todayIn(ctx.config.timeZone, ctx.clock.now())));
  });
}
