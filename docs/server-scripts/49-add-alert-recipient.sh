#!/usr/bin/env bash
# Add one more Telegram recipient to the Vezdepost ops alerts.
#
#   TELEGRAM_ALERT_CHAT_ID  deploy/check-alerts.sh (bot TELEGRAM_TOKEN)
#   OPS_ALERT_CHAT_ID       docs/server-scripts/ops-alerts.sh (assistant bot):
#                           signups, broken channels, refresh and publish errors
#
# Both are comma-separated lists. When OPS_ALERT_CHAT_ID is not set yet,
# ops-alerts.sh writes to the superadmin linked in the assistant, so that chat
# is seeded first and the owner keeps getting the messages.
#
# Usage: 49-add-alert-recipient.sh <chat_id>   add the chat to both lists
#        49-add-alert-recipient.sh --test      send a test message to every
#                                              recipient through both bots
#
# Idempotent; tokens are never printed or put on a command line. Needs the
# deployed checkout to support lists (the multi-recipient commit), otherwise it
# changes nothing. No container restart: both senders read .env on every run.
# Run from the operator machine:
#   scp -q docs/server-scripts/49-add-alert-recipient.sh vezdepost:/tmp/vezdepost-add-alert-recipient.sh
#   ssh vezdepost 'status=0; bash /tmp/vezdepost-add-alert-recipient.sh <chat_id> || status=$?; rm -f /tmp/vezdepost-add-alert-recipient.sh; exit "$status"'
set -euo pipefail

REPO_DIR=${REPO_DIR:-/root/postiz-app}
ENV_FILE="$REPO_DIR/.env"
AUTODEPLOY_LOCK=${AUTODEPLOY_LOCK:-/var/lock/vezdepost-autodeploy.lock}

env_value() {
  grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- || true
}

# Comma list -> unique valid ids, one per line (spaces, quotes, empty items dropped).
chat_id_list() {
  tr ',' '\n' <<< "$1" | tr -d " \t\r\"'" | grep -E '^-?[0-9]+$' | awk '!seen[$0]++' || true
}

[[ -f "$ENV_FILE" ]] || {
  echo 'Production .env file not found' >&2
  exit 1
}

send_test() { # token chat label
  local response
  response=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$1" |
    curl -sS --max-time 20 -K - \
      --data-urlencode "chat_id=$2" \
      --data-urlencode "text=🔔 [vezdepost] Тест: $3 — этот чат получает алерты Вездепоста." 2>&1 || true)
  if [[ "$response" == *'"ok":true'* ]]; then
    echo "$3 -> $2: ok"
  else
    echo "$3 -> $2: FAILED $(printf '%s' "$response" | grep -o '"description":"[^"]*"' || true)"
    return 1
  fi
}

test_list() { # token-var list-var label
  local token ids id status=0
  token=$(env_value "$1")
  ids=$(chat_id_list "$(env_value "$2")")
  if [[ -z "$token" ]]; then
    echo "$3: $1 is not set in .env" >&2
    return 1
  fi
  if [[ -z "$ids" ]]; then
    echo "$3: $2 has no chat ids in .env; add one with 49-add-alert-recipient.sh <chat_id>" >&2
    return 1
  fi
  for id in $ids; do
    send_test "$token" "$id" "$3" || status=1
  done
  return "$status"
}

if [[ "${1:-}" == --test ]]; then
  status=0
  test_list TELEGRAM_TOKEN TELEGRAM_ALERT_CHAT_ID 'серверные алерты (check-alerts)' || status=1
  test_list TELEGRAM_ASSISTANT_TOKEN OPS_ALERT_CHAT_ID 'ops-алерты (регистрации, каналы, ошибки)' || status=1
  exit "$status"
fi

new_id=${1:-}
[[ "$new_id" =~ ^-?[0-9]+$ ]] || {
  echo 'Usage: 49-add-alert-recipient.sh <numeric chat_id> | --test' >&2
  exit 2
}

grep -q 'chat_id_list' "$REPO_DIR/deploy/check-alerts.sh" &&
  grep -q 'chat_ids+=' "$REPO_DIR/docs/server-scripts/ops-alerts.sh" || {
  echo 'Deployed alert scripts do not support several chats yet; deploy the multi-recipient commit first' >&2
  exit 3
}

exec 9> "$AUTODEPLOY_LOCK"
flock -n 9 || {
  echo 'Another Vezdepost deployment is already running' >&2
  exit 3
}

ops=$(env_value OPS_ALERT_CHAT_ID)
if [[ -z "$ops" ]]; then
  ops=$(docker exec -i postiz-postgres psql -U postiz-user -d postiz-db-local -At <<'SQL'
select l."telegramUserId"
  from "TelegramAssistantLink" l
  join "User" u on u.id = l."userId"
 where u."isSuperAdmin"
 order by l."updatedAt" desc
 limit 1;
SQL
  )
  ops=$(chat_id_list "$ops")
  [[ "$ops" =~ ^-?[0-9]+$ ]] || {
    echo 'Cannot find the superadmin assistant chat to keep in OPS_ALERT_CHAT_ID; nothing changed' >&2
    exit 4
  }
fi

with_id() { # list id -> normalized list (no spaces, no duplicates) with id once
  { chat_id_list "$1"; printf '%s\n' "$2"; } | awk '!seen[$0]++' | paste -sd, -
}

alert=$(with_id "$(env_value TELEGRAM_ALERT_CHAT_ID)" "$new_id")
ops=$(with_id "$ops" "$new_id")

umask 077
cp -p "$ENV_FILE" "$ENV_FILE.bak-alert-recipient"
temp_file=$(mktemp "$REPO_DIR/.env.alert-recipient.XXXXXX")
trap 'rm -f "$temp_file"' EXIT
grep -Ev '^(TELEGRAM_ALERT_CHAT_ID|OPS_ALERT_CHAT_ID)=' "$ENV_FILE" > "$temp_file" || true
# Always quoted: check-alerts.sh sources .env, where an unquoted list with a
# space would run part of it as a command.
printf 'TELEGRAM_ALERT_CHAT_ID="%s"\nOPS_ALERT_CHAT_ID="%s"\n' "$alert" "$ops" >> "$temp_file"
chmod 600 "$temp_file"
mv "$temp_file" "$ENV_FILE"
trap - EXIT

count() { tr ',' '\n' <<< "$1" | grep -c .; }
echo "TELEGRAM_ALERT_CHAT_ID: $(count "$alert") chats; OPS_ALERT_CHAT_ID: $(count "$ops") chats"
echo 'Previous .env kept as .env.bak-alert-recipient. Next: run with --test'
