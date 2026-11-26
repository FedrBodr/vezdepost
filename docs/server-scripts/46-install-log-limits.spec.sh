#!/usr/bin/env bash
# Tests for 46-install-log-limits.sh: journald and Docker log caps are written
# idempotently and the Docker rotation never restarts containers.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/46-install-log-limits.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

run() {
  JOURNALD_DROPIN="$TMP_DIR/journald.conf.d/vezdepost-size.conf" \
    LOGROTATE_CONF="$TMP_DIR/logrotate.d/vezdepost-docker-containers" \
    LOG_LIMITS_CRON="$TMP_DIR/cron.d/vezdepost-docker-logrotate" \
    DOCKER_CONTAINERS_DIR=/var/lib/docker/containers \
    APPLY_NOW=0 \
    bash "$SCRIPT" >/dev/null
}

run
grep -qx 'SystemMaxUse=200M' "$TMP_DIR/journald.conf.d/vezdepost-size.conf" ||
  fail 'journald is not capped at 200M'
conf="$TMP_DIR/logrotate.d/vezdepost-docker-containers"
grep -q '^/var/lib/docker/containers/\*/\*-json.log {' "$conf" ||
  fail 'logrotate does not cover every container json log'
for directive in 'size 100M' 'rotate 3' copytruncate compress; do
  grep -qx "  $directive" "$conf" || fail "logrotate lacks '$directive'"
done
! grep -qE 'docker (restart|compose)|systemctl restart docker' "$SCRIPT" ||
  fail 'the log limits restart docker or containers'
grep -Eq "^17 \* \* \* \* root logrotate $conf\$" "$TMP_DIR/cron.d/vezdepost-docker-logrotate" ||
  fail 'docker logs are not checked hourly'

run || fail 'second (idempotent) run failed'
[[ $(grep -c '^17 ' "$TMP_DIR/cron.d/vezdepost-docker-logrotate") -eq 1 ]] ||
  fail 'second run duplicated the cron line'

echo '46-install-log-limits.spec.sh: all tests passed'
