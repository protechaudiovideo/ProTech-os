#!/usr/bin/env bash
# Vercel build: build the app, then apply database migrations. Preview builds migrate their own
# database; production migrations run only when ALLOW_PRODUCTION_MIGRATIONS=true (Ben's go-ahead).
set -euo pipefail
npx vite build
node scripts/build-server.mjs --vercel
# A UI-only preview must not run migrate.ts, which can also resume rehearsal and photo imports.
commit_message="${VERCEL_GIT_COMMIT_MESSAGE:-$(git log -1 --format=%s 2>/dev/null || true)}"
if [[ "${VERCEL_ENV:-}" = preview && "$commit_message" = "[ui-only] "* ]]; then
  echo "UI-only preview: skipping database migrations and rehearsal imports."
elif [ -z "${DATABASE_URL:-}" ]; then
  echo "No DATABASE_URL yet: skipping migrations (connect the Neon database in Vercel)."
elif [ "${VERCEL_ENV:-}" = "production" ] && [ "${ALLOW_PRODUCTION_MIGRATIONS:-}" != "true" ]; then
  echo "Production build: migrations not run (set ALLOW_PRODUCTION_MIGRATIONS=true to allow)."
else
  npx tsx scripts/migrate.ts
fi
