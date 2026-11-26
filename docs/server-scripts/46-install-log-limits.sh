#!/usr/bin/env bash
# 46-install-log-limits.sh
#
# Caps the two logs that grew without a limit on the 80 GB prod disk
# (2026-11-26, the disk hit 100% and blocked the deploy):
#   - journald: SystemMaxUse=200M (it had reached 2.2 GB);
#   - Docker json-file logs of every container on the box (caddy had reached
#     645 MB, temporal 350 MB): logrotate with copytruncate, 100 MB x 3
#     compressed, checked hourly.
#
# Why logrotate and not "log-opts" in /etc/docker/daemon.json: log-opts need a
# dockerd restart (every container of every project on the box) and apply only
# to containers created afterwards. copytruncate needs no restart; the tail of
# a log written during the copy can be lost, which is fine for these logs.
# Idempotent.
#
# Run:  ssh vezdepost 'bash /root/postiz-app/docs/server-scripts/46-install-log-limits.sh'
set -euo pipefail

JOURNALD_DROPIN=${JOURNALD_DROPIN:-/etc/systemd/journald.conf.d/vezdepost-size.conf}
LOGROTATE_CONF=${LOGROTATE_CONF:-/etc/logrotate.d/vezdepost-docker-containers}
CRON=${LOG_LIMITS_CRON:-/etc/cron.d/vezdepost-docker-logrotate}
CONTAINERS_DIR=${DOCKER_CONTAINERS_DIR:-/var/lib/docker/containers}
APPLY_NOW=${APPLY_NOW:-1}

echo "=== journald -> $JOURNALD_DROPIN (SystemMaxUse=200M) ==="
mkdir -p "$(dirname "$JOURNALD_DROPIN")"
cat > "$JOURNALD_DROPIN" <<'CONF'
# docs/server-scripts/46-install-log-limits.sh
[Journal]
SystemMaxUse=200M
CONF
chmod 644 "$JOURNALD_DROPIN"

echo "=== docker logs -> $LOGROTATE_CONF (100M x 3, copytruncate) ==="
mkdir -p "$(dirname "$LOGROTATE_CONF")"
cat > "$LOGROTATE_CONF" <<CONF
# docs/server-scripts/46-install-log-limits.sh
$CONTAINERS_DIR/*/*-json.log {
  size 100M
  rotate 3
  compress
  delaycompress
  copytruncate
  missingok
  notifempty
}
CONF
chmod 644 "$LOGROTATE_CONF"

echo "=== hourly check -> $CRON ==="
mkdir -p "$(dirname "$CRON")"
cat > "$CRON" <<CRONF
# Hourly size check of Docker container logs (docs/server-scripts/46-install-log-limits.sh);
# the daily logrotate.timer alone let caddy's log reach 645 MB.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
17 * * * * root logrotate $LOGROTATE_CONF
CRONF
chmod 644 "$CRON"

if [ "$APPLY_NOW" = 1 ]; then
  systemctl restart systemd-journald
  journalctl --vacuum-size=200M | tail -n 1
  logrotate "$LOGROTATE_CONF"
  journalctl --disk-usage
fi

echo "installed $JOURNALD_DROPIN, $LOGROTATE_CONF, $CRON"
