#!/usr/bin/env bash
# Vercel build: build the app, then apply database migrations. Preview builds migrate their own
# database; production migrations run only when ALLOW_PRODUCTION_MIGRATIONS=true (Ben's go-ahead).
set -euo pipefail
npx vite build
node scripts/build-server.mjs --vercel
if [ -z "${DATABASE_URL:-}" ]; then
  echo "No DATABASE_URL yet: skipping migrations (connect the Neon database in Vercel)."
elif [ "${VERCEL_ENV:-}" = "production" ] && [ "${ALLOW_PRODUCTION_MIGRATIONS:-}" != "true" ]; then
  echo "Production build: migrations not run (set ALLOW_PRODUCTION_MIGRATIONS=true to allow)."
else
  npx tsx scripts/migrate.ts
fi
