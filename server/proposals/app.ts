import { Hono } from 'hono';
import type { AppContext } from './context';
import { AppError } from './http/errors';
import { authenticate, errorBody, type AppEnv } from './http/hono';
import { registerAgentRoutes } from './routes/agent';
import { registerAuthRoutes } from './routes/auth';
import { registerCatalogRoutes } from './routes/catalog';
import { registerCoreRoutes } from './routes/core';
import { registerPaymentRoutes } from './routes/payments';
import { registerQuickBooksRoutes } from './routes/quickbooks';
import { registerTranscriptRoutes } from './routes/transcripts';

/**
 * Fieldline's API, unchanged apart from sign-in: ProTech OS mounts it at /api/proposals (see ./index.ts),
 * which rewrites paths back to /api/... so the route files stay as Fieldline wrote them. The web app and
 * its CSP are ProTech OS's; Fieldline's own static serving and Stripe CSP live in server/static.ts.
 */
export function createApp(ctx: AppContext) {
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    c.set('ctx', ctx);
    c.set('principal', null);
    const started = Date.now();
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cache-Control', 'private, no-store');
    if (ctx.config.logLevel === 'debug') ctx.log.debug('http', { method: c.req.method, path: c.req.path, status: c.res.status, ms: Date.now() - started });
  });

  app.onError((err, c) => {
    if (err instanceof AppError) {
      if (err.status >= 500) ctx.log.warn('http.app_error', { path: c.req.path, code: err.code, status: err.status });
      return c.json(errorBody(err), err.status as 400);
    }
    ctx.log.error('http.unhandled', { path: c.req.path, method: c.req.method, error: err instanceof Error ? { name: err.name, message: err.message, stack: err.stack?.split('\n').slice(0, 6).join(' | ') } : String(err) });
    return c.json({ error: { code: 'internal_error', message: 'Something went wrong on the server. Nothing was changed if the operation was not confirmed.', retryable: true } }, 500);
  });

  app.use('/api/*', authenticate());

  app.get('/api/health', (c) => c.json({ ok: true, time: ctx.clock.now().toISOString() }));

  registerAuthRoutes(app);
  registerCoreRoutes(app);
  registerCatalogRoutes(app);
  registerTranscriptRoutes(app);
  registerAgentRoutes(app);
  registerPaymentRoutes(app);
  registerQuickBooksRoutes(app);

  app.all('/api/*', (c) => c.json({ error: { code: 'not_found', message: 'No such API endpoint.' } }, 404));
  return app;
}
