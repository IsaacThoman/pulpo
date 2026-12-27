#!/usr/bin/env bash
# From the repo root after installing dependencies and building contracts and client-core.
# Requires PostgreSQL binaries on PATH and the pgvector extension installed.
set -euo pipefail
test -x node_modules/.bin/vitest
dir="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d /tmp/pulpo-chat-search.XXXXXX)"
export PGHOST="$tmp" PGPORT=55791 PGUSER=pulpo_bench PGDATABASE=postgres
unset PGHOSTADDR PGSERVICE PGSERVICEFILE DATABASE_URL COOLIFY_BRANCH
cleanup() {
  if test -f "$tmp/db/postmaster.pid"; then pg_ctl -D "$tmp/db" -m fast stop; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
initdb -D "$tmp/db" -U "$PGUSER" --locale=C -E UTF8 -A trust > /dev/null
pg_ctl -D "$tmp/db" -l "$tmp/log" -o "-k $tmp -h '' -p $PGPORT" start
node -e 'for (const {tag} of require("./apps/server/drizzle/meta/_journal.json").entries)
  console.log(require("fs").readFileSync("./apps/server/drizzle/"+tag+".sql","utf8")+";")' |
  PGOPTIONS='-c client_min_messages=warning' psql -X -1 -v ON_ERROR_STOP=1 -q
psql -X -v ON_ERROR_STOP=1 -f "$dir/seed.sql"
PULPO_CHAT_SEARCH_SOCKET="$tmp" node_modules/.bin/vitest run --reporter=verbose --silent=false "$dir/search.postgres.test.ts"
