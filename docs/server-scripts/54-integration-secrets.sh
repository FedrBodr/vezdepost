#!/usr/bin/env bash
# Count how channel credentials are saved, or return them to the form without
# sealing before a rollback. Prints counts and channel ids, never values.
#
# Usage:
#   54-integration-secrets.sh                  counts, read only
#   54-integration-secrets.sh unseal           the same counts, dry run
#   APPLY=1 54-integration-secrets.sh unseal   changes the database
#
# unseal holds the autodeploy lock: a deploy would recreate the container in
# the middle. It writes only over the values it has read and is safe to repeat.
# Run:  ssh vezdepost 'bash -s' < docs/server-scripts/54-integration-secrets.sh
#       ssh vezdepost 'APPLY=1 bash -s unseal' < docs/server-scripts/54-integration-secrets.sh
set -euo pipefail

POSTIZ_CONTAINER=${POSTIZ_CONTAINER:-postiz}
AUTODEPLOY_LOCK=${AUTODEPLOY_LOCK:-/var/lock/vezdepost-autodeploy.lock}
COMMAND=/app/apps/backend/dist/apps/backend/src/integration.secrets.js

run() {
  docker exec "$POSTIZ_CONTAINER" \
    node --experimental-require-module "$COMMAND" "$1" < /dev/null
}

case "${1:-check}" in
  check)
    run --check
    ;;
  unseal)
    if [[ "${APPLY:-0}" != 1 ]]; then
      run --check
      echo 'Dry run only; nothing changed. Re-run with APPLY=1.'
      exit 0
    fi
    exec 9> "$AUTODEPLOY_LOCK"
    flock -n 9 || {
      echo 'Another Vezdepost deployment is already running' >&2
      exit 3
    }
    run --unseal
    run --check
    ;;
  *)
    echo 'Usage: 54-integration-secrets.sh [check|unseal]' >&2
    exit 2
    ;;
esac
