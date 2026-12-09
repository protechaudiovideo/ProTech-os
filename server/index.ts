// Local server: Vite dev middleware in development, the built app in production mode.
import express from 'express';
import path from 'node:path';
import { getDb } from './db';
import { createApp } from './app';
import { env } from './env';
import { ensureBuiltInRoles } from './core/seed';
import { staticApp, loadBuiltAssets } from './static';

async function main() {
  const db = getDb();
  await ensureBuiltInRoles(db);
  const app = express();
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
