// Local server: Vite dev middleware in development, the built app in production mode.
import express from 'express';
import path from 'node:path';
import { getDb } from './db';
import { createApp } from './app';
import { env } from './env';
import { ensureBuiltInRoles } from './core/seed';
import { ensureOriginCatalog } from './origin/catalog';
import { staticApp, loadBuiltAssets } from './static';

async function main() {
  const db = getDb();
  await ensureBuiltInRoles(db);
  // Origin's speaker and amplifier catalog on a fresh database (ORG-053); start even if it fails.
  await ensureOriginCatalog(db).catch((err) => console.error('Origin catalog seed failed', err));
  const app = express();
  // Browser tests only: the fake distributor sites the Account Balances readers are pointed at (never on Vercel,
  // which uses server/vercel.ts; the path is a variable so the bundler never packs the test fixtures).
  if (env().NODE_ENV === 'test' && process.env.BALANCES_FAKE_PORTALS === '1') {
    const fixtures = '../tests/fake-portals/index.ts';
    const { fakePortalsRouter } = (await import(fixtures)) as typeof import('../tests/fake-portals/index');
    app.use('/__fake-portals', fakePortalsRouter());
  }
  app.use(createApp(db));

  if (env().NODE_ENV === 'production' || process.env.SERVE_BUILT === '1') {
    app.use(staticApp(await loadBuiltAssets(path.resolve(process.cwd(), 'dist/public'))));
  } else {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa', configFile: path.resolve(import.meta.dirname, '../vite.config.ts') });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT ?? 5000);
  app.listen(port, () => console.log(`ProTech OS on http://localhost:${port}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
