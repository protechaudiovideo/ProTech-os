// Vercel entry. scripts/build-server.mjs --vercel bundles this file into dist/vercel/handler.mjs,
// and the root server.ts re-exports it (Vercel transpiles files one by one, so the server ships as one bundle).
// The API is built on the first request, so a missing setting (for example before the database is
// connected) gives a clear 503 instead of crashing the function.
import express, { type Express } from 'express';
import { getDb } from './db';
import { createApp } from './app';
import { ensureBuiltInRoles } from './core/seed';
import { ensureOriginCatalog } from './origin/catalog';
import { staticApp } from './static';
import { INDEX_HTML, STATIC_ASSETS } from './static-assets.generated';

let api: Promise<Express> | null = null;

async function buildApi(): Promise<Express> {
  const db = getDb();
  await ensureBuiltInRoles(db);
  // Origin's speaker and amplifier catalog on a fresh database (ORG-053). Not awaited: it only matters on a new
  // database, and a cold start should not wait on its transaction.
  void ensureOriginCatalog(db).catch((err) => console.error('Origin catalog seed failed', err));
  return createApp(db);
}

const app = express();
app.disable('x-powered-by');
// A staging deployment on the live domain must not expose copied records, endpoints or cron tasks.
if (process.env.VERCEL_ENV === 'production' && (process.env.COPY_LIVE_FILES === 'true' || process.env.LIVE_ACCESS_ENABLED !== 'true')) {
  app.use((_req, res) => {
    res.set('Cache-Control', 'no-store').status(503).type('text/plain').send('ProTech OS is being prepared for launch.');
  });
}
// The web app's page and files first: they need no database, so a cold start shows the app without waiting for
// the API to start (and the database to wake). API paths and /mcp pass through to the API below.
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(staticApp({ indexHtml: INDEX_HTML, assets: STATIC_ASSETS }));
app.use(async (req, res, next) => {
  try {
    const inner = await (api ??= buildApi().catch((err) => {
      api = null; // retry on the next request, e.g. after the database is connected
      throw err;
    }));
    inner(req, res, next);
  } catch (err) {
    console.error('ProTech OS could not start', err instanceof Error ? err.message : err);
    if (req.path.startsWith('/api/') || req.path === '/mcp') {
      res.status(503).json({ error: 'ProTech OS is not connected to its database yet.', code: 'not_configured' });
    } else {
      next();
    }
  }
});

export default app;
