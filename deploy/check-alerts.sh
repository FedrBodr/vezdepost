#!/usr/bin/env bash
# Vezdepost ops alerts — Telegram notifications when production signals drift.
# Installed as a root cron job (*/15 * * * *). State file prevents repeat alerts
# within the cooldown window. All thresholds are tuned at the top.
#
# Checks:
#   1. postiz app container is running and backend answers 200
#   2. root filesystem disk usage
#   3. uploads docker volume size (media accumulation)
#   4. rich-message fallback warnings in the app logs (rich transport failing)
#   5. /uploads request volume in Caddy logs over the last 24h (bandwidth proxy)
set -u

REPO_DIR="${REPO_DIR:-/root/postiz-app}"
STATE_DIR="${STATE_DIR:-/var/lib/vezdepost-alerts}"
mkdir -p "$STATE_DIR"

# --- tuning -----------------------------------------------------------------
ROOT_DISK_PERCENT=85
UPLOADS_GB=5
UPLOADS_REQUESTS_PER_DAY=50000
RICH_FALLBACK_MAX_PER_WINDOW=10
COOLDOWN_MINUTES=180
# how long prod may lag origin/prod before it counts as a stuck deploy (a build
# takes ~10m, so the grace window must comfortably exceed one deploy)
DRIFT_GRACE_MINUTES="${DRIFT_GRACE_MINUTES:-30}"
AUTODEPLOY_CRON="${AUTODEPLOY_CRON:-/etc/cron.d/vezdepost-autodeploy}"
AUTODEPLOY_STATE="${AUTODEPLOY_STATE:-/var/lib/vezdepost-deployed-rev}"

# --- alert transport --------------------------------------------------------
# .env is sourced as before, so it can still override any setting above. Only
# the chat list line is left out and read raw: an unquoted "111, 222" is valid
# for docker compose but would run "222" as a command under `. .env`.
ALERT_CHAT_LINE=""
if [ -f "$REPO_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1090
  . <(grep -v '^TELEGRAM_ALERT_CHAT_ID=' "$REPO_DIR/.env")
  set +a
  ALERT_CHAT_LINE=$(grep -E '^TELEGRAM_ALERT_CHAT_ID=' "$REPO_DIR/.env" | tail -n 1) || true
fi
if [ -n "$ALERT_CHAT_LINE" ]; then
  # drop the name and an inline " # comment", as sourcing would
  ALERT_CHATS=$(printf '%s' "${ALERT_CHAT_LINE#*=}" | sed -E 's/(^|[[:space:]])#.*$//')
else
  ALERT_CHATS="${TELEGRAM_ALERT_CHAT_ID:-}"
fi
# One chat id or a comma-separated list; spaces, quotes, empty items, invalid
# ids and duplicates are dropped, so each chat gets an alert exactly once.
chat_id_list() {
  tr ',' '\n' <<<"$1" | tr -d " \t\r\"'" | grep -E '^-?[0-9]+$' | awk '!seen[$0]++'
}
BOT_TOKEN="${TELEGRAM_TOKEN:-}"
CHAT_IDS=$(chat_id_list "$ALERT_CHATS")

send_alert() {
  local message="$1" chat_id
  echo "$(date -Is) ALERT: $message" >>"$STATE_DIR/alerts.log"
  [ -n "$BOT_TOKEN" ] || return 0
  for chat_id in $CHAT_IDS; do
    # the URL with the token goes to curl through stdin, never argv (ps/logs)
    printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$BOT_TOKEN" |
      curl -s -m 10 -o /dev/null -K - \
        --data-urlencode "chat_id=${chat_id}" \
        --data-urlencode "text=[vezdepost] ${message}" >/dev/null
  done
}

in_cooldown() {
  local key="$1"
  local marker="$STATE_DIR/${key}.last"
  if [ -f "$marker" ]; then
    local last now
    last=$(cat "$marker" 2>/dev/null || echo 0)
    now=$(date +%s)
    [ $((now - last)) -lt $((COOLDOWN_MINUTES * 60)) ] && return 0
  fi
  date +%s >"$marker"
  return 1
}

# --- 1. app container + backend --------------------------------------------
if ! docker ps --format '{{.Names}}' | grep -qx 'postiz'; then
  in_cooldown app_down && exit 0
  send_alert "postiz container is NOT running"
elif ! docker exec postiz node -e \
  "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))" \
  >/dev/null 2>&1; then
  in_cooldown backend_down && exit 0
  send_alert "postiz backend is not answering inside the container"
fi

# --- 2. root filesystem ------------------------------------------------------
root_used=$(df -P / | awk 'NR==2 {gsub("%",""); print $5}')
if [ "${root_used:-100}" -ge "$ROOT_DISK_PERCENT" ]; then
  in_cooldown disk_root && exit 0
  send_alert "root filesystem at ${root_used}% (threshold ${ROOT_DISK_PERCENT}%)"
fi

# --- 3. uploads volume size ---------------------------------------------------
uploads_volume="/var/lib/docker/volumes/postiz-app_postiz-uploads/_data"
if [ -d "$uploads_volume" ]; then
  uploads_gb=$(du -sg "$uploads_volume" 2>/dev/null | awk '{print $1}')
  if [ "${uploads_gb:-0}" -ge "$UPLOADS_GB" ]; then
    in_cooldown uploads_size && exit 0
    send_alert "uploads volume at ${uploads_gb}GB (threshold ${UPLOADS_GB}GB) — plan media retention or a CDN"
  fi
fi

# --- 4. rich-message fallback warnings ---------------------------------------
rich_fallbacks=$(docker logs postiz --since 15m 2>&1 | grep -c 'rich message failed' || true)
if [ "${rich_fallbacks:-0}" -gt "$RICH_FALLBACK_MAX_PER_WINDOW" ]; then
  in_cooldown rich_fallback && exit 0
  send_alert "rich-message fallback fired ${rich_fallbacks}x in 15m (threshold ${RICH_FALLBACK_MAX_PER_WINDOW}) — check rich payload/API status"
fi

# --- 5. media request volume (Caddy, last 24h) --------------------------------
media_requests=$(docker logs caddy --since 24h 2>&1 | grep -c 'GET /uploads/' || true)
if [ "${media_requests:-0}" -ge "$UPLOADS_REQUESTS_PER_DAY" ]; then
  in_cooldown media_traffic && exit 0
  send_alert "/uploads served ${media_requests}x in 24h (threshold ${UPLOADS_REQUESTS_PER_DAY}) — consider moving media off the app origin"
fi

# --- 6. autodeploy poller installed ------------------------------------------
# The cron file vanished after a host snapshot restore (2026-10-24) and prod
# silently stopped updating for two days. Catch that directly.
if [ ! -f "$AUTODEPLOY_CRON" ]; then
  in_cooldown autodeploy_missing && exit 0
  send_alert "autodeploy poller is NOT installed ($AUTODEPLOY_CRON missing) — prod will not update; run docs/server-scripts/40-install-autodeploy-cron.sh"
fi

# --- 7. prod drifted from origin/prod ----------------------------------------
# A stuck or failing deploy shows up here too: the marker only advances on a
# successful deploy, so repeated failures keep prod behind origin/prod.
drift_marker="$STATE_DIR/deploy_drift.since"
if [ -d "$REPO_DIR/.git" ]; then
  git -C "$REPO_DIR" fetch --no-recurse-submodules -q origin prod 2>/dev/null || true
  remote=$(git -C "$REPO_DIR" rev-parse origin/prod 2>/dev/null || echo '')
  deployed=$(cat "$AUTODEPLOY_STATE" 2>/dev/null || echo '')
  if [ -n "$remote" ] && [ "$remote" != "$deployed" ]; then
    now=$(date +%s)
    since=$(cat "$drift_marker" 2>/dev/null || echo '')
    [ -n "$since" ] || { since=$now; printf '%s' "$now" > "$drift_marker"; }
    if [ $(((now - since) / 60)) -ge "$DRIFT_GRACE_MINUTES" ]; then
      in_cooldown deploy_drift && exit 0
      short_deployed=${deployed:0:7}; short_deployed=${short_deployed:-none}
      send_alert "prod is behind origin/prod for >=${DRIFT_GRACE_MINUTES}m (deployed ${short_deployed}, origin ${remote:0:7}) — autodeploy may be stuck"
    fi
  else
    rm -f "$drift_marker"
  fi
fi

exit 0
