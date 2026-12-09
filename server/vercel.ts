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
  // Origin's speaker and amplifier catalog on a fresh database (ORG-053); start even if it fails.
  await ensureOriginCatalog(db).catch((err) => console.error('Origin catalog seed failed', err));
  return createApp(db);
}

const app = express();
app.disable('x-powered-by');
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
app.use(staticApp({ indexHtml: INDEX_HTML, assets: STATIC_ASSETS }));

export default app;
