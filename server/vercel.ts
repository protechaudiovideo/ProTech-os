// Vercel entry. scripts/build-server.mjs --vercel bundles this file into dist/vercel/handler.mjs,
// and the root server.ts re-exports it (Vercel transpiles files one by one, so the server ships as one bundle).
import express from 'express';
import { getDb } from './db';
import { createApp } from './app';
import { ensureBuiltInRoles } from './core/seed';
import { staticApp } from './static';
import { INDEX_HTML, STATIC_ASSETS } from './static-assets.generated';

const db = getDb();
let seeded: Promise<void> | null = null;

const app = express();
app.use((_req, _res, next) => {
  seeded ??= ensureBuiltInRoles(db).catch((err) => {
    seeded = null;
    throw err;
  });
  seeded.then(() => next(), next);
});
app.use(createApp(db));
app.use(staticApp({ indexHtml: INDEX_HTML, assets: STATIC_ASSETS }));

export default app;
