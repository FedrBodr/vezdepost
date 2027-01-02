#!/usr/bin/env bash
# Count how channel credentials are saved, seal them, or return them to the form
# without sealing before a rollback. Prints counts and channel ids, never values.
#
# Usage:
#   54-integration-secrets.sh                          counts, read only
#   54-integration-secrets.sh <mode>                   the same counts, dry run
#   APPLY=1 54-integration-secrets.sh <mode>           changes the database
# Modes:
#   apply [platform,platform]   seal what is not sealed; LIMIT=n stops after n channels
#   errors                      clean the errors saved earlier, cannot be undone
#   rekey                       seal again with the first key of the setting
#   unseal                      return to the form without sealing
#
# A change holds the autodeploy lock: a deploy would recreate the container in
# the middle. It writes only over the values it has read and is safe to repeat;
# exit code 1 means that something was busy or unreadable, see the report.
# Run:  ssh vezdepost 'bash -s' < docs/server-scripts/54-integration-secrets.sh
#       ssh vezdepost 'APPLY=1 bash -s apply telegram,max' < docs/server-scripts/54-integration-secrets.sh
set -euo pipefail

POSTIZ_CONTAINER=${POSTIZ_CONTAINER:-postiz}
AUTODEPLOY_LOCK=${AUTODEPLOY_LOCK:-/var/lock/vezdepost-autodeploy.lock}
COMMAND=/app/apps/backend/dist/apps/backend/src/integration.secrets.js

run() {
  docker exec "$POSTIZ_CONTAINER" \
    node --experimental-require-module "$COMMAND" "$@" < /dev/null
}

usage() {
  echo 'Usage: 54-integration-secrets.sh [check | apply [platform,platform] | errors | rekey | unseal]' >&2
  exit 2
}

mode=${1:-check}
args=("--$mode")
case "$mode" in
  check | errors | rekey | unseal)
    [[ $# -le 1 ]] || usage
    ;;
  apply)
    [[ $# -le 2 ]] || usage
    if [[ -n "${2:-}" ]]; then
      [[ "$2" =~ ^[a-z0-9-]+(,[a-z0-9-]+)*$ ]] || usage
      args+=(--provider "$2")
    fi
    if [[ -n "${LIMIT:-}" ]]; then
      [[ "$LIMIT" =~ ^[1-9][0-9]*$ ]] || usage
      args+=(--limit "$LIMIT")
    fi
    ;;
  *) usage ;;
esac

if [[ "$mode" == check ]]; then
  run --check
  exit 0
fi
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
status=0
run "${args[@]}" || status=$?
run --check
exit "$status"
