#!/usr/bin/env bash
# Rewrite the tables after 54-integration-secrets.sh has changed them: Postgres
# keeps the previous versions of the rows in its files until then.
#
# "Integration" and "Errors" are small and are rewritten in full, each is locked
# for that moment (seconds). "Post" is large and everybody needs it: an ordinary
# VACUUM only lets the old versions be overwritten later.
# LOCK_TIMEOUT: a long query of somebody else must not make everybody wait
# behind this script; then it fails, run it again.
#
# Dry run by default (sizes only), APPLY=1 does it. Safe to repeat.
# Run:  ssh vezdepost 'bash -s' < docs/server-scripts/56-vacuum-channel-credentials.sh
#       ssh vezdepost 'APPLY=1 bash -s' < docs/server-scripts/56-vacuum-channel-credentials.sh
set -euo pipefail

POSTGRES_CONTAINER=${POSTGRES_CONTAINER:-postiz-postgres}
DB_USER=${DB_USER:-postiz-user}
DB_NAME=${DB_NAME:-postiz-db-local}
LOCK_TIMEOUT=${LOCK_TIMEOUT:-5s}

sql() {
  docker exec -e PGOPTIONS="-c lock_timeout=$LOCK_TIMEOUT" "$POSTGRES_CONTAINER" \
    psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -P pager=off -c "$1" < /dev/null
}

sizes() {
  sql "select relname, n_live_tup, n_dead_tup, pg_size_pretty(pg_total_relation_size(relid)) as size
         from pg_stat_user_tables where relname in ('Integration', 'Errors', 'Post') order by 1"
}

sizes
if [[ "${APPLY:-0}" != 1 ]]; then
  echo 'Dry run only; nothing changed. Re-run with APPLY=1.'
  exit 0
fi
# one statement per call: VACUUM does not work inside a transaction
sql 'VACUUM (FULL, ANALYZE) "Integration"'
sql 'VACUUM (FULL, ANALYZE) "Errors"'
sql 'VACUUM (ANALYZE) "Post"'
sizes
