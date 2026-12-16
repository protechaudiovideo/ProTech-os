#!/usr/bin/env bash
# Starts a throwaway local Postgres 16 for development and tests (data in .tmp/pg, port 54329).
set -euo pipefail
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
DIR="$(cd "$(dirname "$0")/.." && pwd)/.tmp/pg"
PORT="${PGPORT:-54329}"
AS=()
if [ "$(id -u)" = "0" ]; then
  # Postgres refuses to run as root: run it as the postgres user with its data outside the repo.
  DIR="/var/tmp/protech-os-pg"; AS=(runuser -u postgres --)
  mkdir -p "$DIR" && chown postgres "$DIR"
fi
if [ ! -f "$DIR/PG_VERSION" ]; then
  mkdir -p "$DIR"
  "${AS[@]}" "$PGBIN/initdb" -D "$DIR" -U postgres --auth=trust >/dev/null
fi
if ! "${AS[@]}" "$PGBIN/pg_ctl" -D "$DIR" status >/dev/null 2>&1; then
  "${AS[@]}" "$PGBIN/pg_ctl" -D "$DIR" -o "-p $PORT -k /tmp -c listen_addresses=127.0.0.1" -l "$DIR/pg.log" -w start >/dev/null
fi
for db in protech_os protech_os_test; do
  "$PGBIN/psql" -h 127.0.0.1 -p "$PORT" -U postgres -tc "select 1 from pg_database where datname='$db'" | grep -q 1 \
    || "$PGBIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres "$db"
done
echo "postgres://postgres@127.0.0.1:$PORT/protech_os"
