#!/usr/bin/env bash
# Ops alerts for the Vezdepost owner, delivered through the assistant bot.
# Run by cron every 5 minutes (installed by 33-install-ops-alerts.sh).
#
# Each run reports what happened since the previous run: channels that need a
# refresh, failed and stuck posts, refresh failures from the logs, watchdog
# restarts, the postiz container being down outside a deploy, the link to
# Telegram failing, Meta not answering through the EU tunnel and new signups.
# Nothing is sent when nothing happened. The window end is stored only after
# a successful send, so a failed delivery is retried on the next run.
set -uo pipefail

REPO_DIR=${REPO_DIR:-/root/postiz-app}
STATE_DIR=${STATE_DIR:-/var/lib/vezdepost-ops-alerts}
WATCHDOG_LOG=${WATCHDOG_LOG:-/var/log/vezdepost-orchestrator-watchdog.log}
LINK_LOG=${LINK_LOG:-/var/log/vezdepost-telegram-link.log}
LINK_PULSE=${LINK_PULSE:-/run/vezdepost-telegram-link/pulse}
LOG=${LOG:-/var/log/vezdepost-ops-alerts.log}
STUCK_MINUTES=15
LINK_SILENT_MINUTES=15
MAX_TEXT=3900

log() { echo "$(date -u +'%Y-%m-%dT%H:%M:%SZ') $*" >> "$LOG"; }

env_value() {
  grep -E "^$1=" "$REPO_DIR/.env" 2>/dev/null | tail -n 1 | cut -d= -f2-
}

psql_query() {
  docker exec -i postiz-postgres psql -U postiz-user -d postiz-db-local \
    -At -v ON_ERROR_STOP=1 -v since="$since" -v until="$until" 2>> "$LOG"
}

mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

token=$(env_value TELEGRAM_ASSISTANT_TOKEN)
if [[ -z "$token" ]]; then
  log 'TELEGRAM_ASSISTANT_TOKEN is missing in .env; nothing sent'
  exit 1
fi

until=$(date -u +'%Y-%m-%d %H:%M:%S')
since=$(cat "$STATE_DIR/last-run" 2>/dev/null || true)
first_run=false
if [[ ! "$since" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}:[0-9]{2}$ ]]; then
  since=$until
  first_run=true
fi

db_up=true
docker exec postiz-postgres true 2>/dev/null || db_up=false

chat_id=$(env_value OPS_ALERT_CHAT_ID)
if [[ -z "$chat_id" && "$db_up" == true ]]; then
  chat_id=$(psql_query <<'SQL'
-- q:chat
select l."telegramUserId"
  from "TelegramAssistantLink" l
  join "User" u on u.id = l."userId"
 where u."isSuperAdmin"
 order by l."updatedAt" desc
 limit 1;
SQL
  )
fi
# OPS_ALERT_CHAT_ID may list several chats ("111,222"); each gets every alert.
# Spaces, quotes and empty items are ignored; duplicates are sent once.
chat_ids=()
IFS=',' read -ra raw_ids <<< "$chat_id"
for id in ${raw_ids[@]+"${raw_ids[@]}"}; do
  id=$(tr -d " \t\r\"'" <<< "$id")
  [[ -n "$id" ]] || continue
  if [[ ! "$id" =~ ^-?[0-9]+$ ]]; then
    log "Skipping invalid chat id in OPS_ALERT_CHAT_ID: ${id:0:20}"
  elif [[ " ${chat_ids[*]-} " != *" $id "* ]]; then
    chat_ids+=("$id")
  fi
done
if [[ ${#chat_ids[@]} -eq 0 ]]; then
  log 'No owner chat: link the superadmin Telegram in the assistant or set OPS_ALERT_CHAT_ID'
  exit 1
fi

# ALERT lines of a watchdog log ($1) inside the window
alert_lines() {
  awk -v s="${since/ /T}Z" -v u="${until/ /T}Z" \
    '$1 > s && $1 <= u && /ALERT:/ { sub(/^[^ ]+ ALERT: /, "• "); print }' "$1"
}

lines=()
add_line() { lines+=("$1" ""); }
add_section() {
  local title=$1 body=$2
  [[ -n "$body" ]] || return 0
  lines+=("$title" "$body" "")
}

# --- the link to Telegram (56-telegram-link-watchdog.sh) --------------------
# First in the message: after a long outage the rest may not fit into the limit.
if [[ "$first_run" == false && -f "$LINK_LOG" ]]; then
  add_section '📡 Связь с Telegram:' "$(alert_lines "$LINK_LOG")"
fi

# The watchdog must not go silent either; the flag changes only after delivery.
link_flag=keep
link_mark=$LINK_PULSE
if [[ -e "$LINK_PULSE" ]]; then
  rm -f "$STATE_DIR/link-no-pulse"
else # after a reboot: count from the first run that found none
  link_mark=$STATE_DIR/link-no-pulse
  [[ -e "$link_mark" ]] || touch "$link_mark"
fi
if ! systemctl is-enabled --quiet vezdepost-telegram-link.timer 2>/dev/null; then
  rm -f "$STATE_DIR/link-silent" "$STATE_DIR/link-no-pulse"
elif [[ -n "$(find "$link_mark" -mmin "+$LINK_SILENT_MINUTES")" ]]; then
  if [[ ! -f "$STATE_DIR/link-silent" ]]; then
    add_line "🚨 Сторож связи с Telegram не проверяет её больше $LINK_SILENT_MINUTES минут. Подробности: systemctl status vezdepost-telegram-link.timer vezdepost-telegram-link.service"
    link_flag=set
  fi
elif [[ -e "$LINK_PULSE" && -f "$STATE_DIR/link-silent" ]]; then
  add_line '✅ Сторож связи с Telegram снова работает'
  link_flag=clear
fi

# --- the app itself -------------------------------------------------------
deploying=false
pgrep -f '^/bin/bash .*/deploy/autodeploy.sh' > /dev/null 2>&1 && deploying=true

# Down/up transitions are reported once; the flag changes only after delivery.
down_flag=keep
if docker exec postiz true 2>/dev/null; then
  if [[ -f "$STATE_DIR/postiz-down" ]]; then
    add_line '✅ Контейнер postiz снова работает'
    down_flag=clear
  fi
elif [[ "$deploying" == false && ! -f "$STATE_DIR/postiz-down" ]]; then
  add_line '🚨 Контейнер postiz не запущен (деплой не идёт)'
  down_flag=set
fi

# Meta goes through the EU tunnel (53-meta-egress-tunnel.sh). Two bad runs in a
# row make one alert; the flag changes only after delivery.
meta_flag=keep
if ! systemctl is-enabled --quiet vezdepost-meta-egress 2>/dev/null; then
  rm -f "$STATE_DIR/meta-bad" "$STATE_DIR/meta-down"
elif [[ "$deploying" == false ]] && docker exec postiz true 2>/dev/null; then
  # a hung docker must not hold the other alerts; a file, because a pipe would
  # wait for a child that outlives the limit
  meta_rc=0
  timeout -k 5 90 vezdepost-meta-egress check > "$STATE_DIR/meta-check" 2>&1 || meta_rc=$?
  meta_reason=$(tail -n 1 "$STATE_DIR/meta-check" | sed 's/^ *//')
  [[ $meta_rc != 124 && $meta_rc != 137 ]] || meta_reason='проверка не уложилась в 90 секунд'
  if [[ $meta_rc == 0 ]]; then
    rm -f "$STATE_DIR/meta-bad"
    if [[ -f "$STATE_DIR/meta-down" ]]; then
      add_line '✅ Meta через туннель ЕС: снова отвечает'
      meta_flag=clear
    fi
  elif [[ ! -f "$STATE_DIR/meta-bad" ]]; then
    touch "$STATE_DIR/meta-bad"
  elif [[ ! -f "$STATE_DIR/meta-down" ]]; then
    add_line "🚨 Сбой настройки «Meta через туннель ЕС»: Facebook, Instagram и Threads могут не публиковаться. Причина: $meta_reason. Подробности: vezdepost-meta-egress status. Вернуть прямой путь: systemctl stop vezdepost-meta-egress"
    meta_flag=set
  fi
fi

if [[ "$db_up" == false ]]; then
  add_line '🚨 База postiz-postgres недоступна'
fi

# --- database events ------------------------------------------------------
if [[ "$db_up" == true && "$first_run" == false ]]; then
  broken=$(psql_query <<'SQL'
-- q:broken
select '• ' || i."providerIdentifier" || ' «' || left(i.name, 40) || '» — '
       || coalesce(u.email, '?')
       || case when i."tokenExpiration" is not null
                and abs(extract(epoch from i."updatedAt" - i."tokenExpiration")) < 120
               then ' (на плановом обновлении)' else '' end
  from "Integration" i
  left join lateral (
        select uo."userId" from "UserOrganization" uo
         where uo."organizationId" = i."organizationId"
         order by uo."createdAt" limit 1) owner on true
  left join "User" u on u.id = owner."userId"
 where i."deletedAt" is null and i."refreshNeeded"
   and i."updatedAt" > :'since'::timestamp and i."updatedAt" <= :'until'::timestamp
 order by i."updatedAt";
SQL
  )
  add_section '🔌 Отвалились каналы (нужно переподключение):' "$broken"

  failed=$(psql_query <<'SQL'
-- q:failed
select '• ' || provider || ' — ' || email || ': ' || cnt || ' шт. — ' || reason
  from (
    select i."providerIdentifier" as provider,
           coalesce(u.email, '?') as email,
           left(regexp_replace(
             coalesce(substring(p.error from '"message":"([^"]{1,160})'),
                      p.error, 'без текста ошибки'),
             '\s+', ' ', 'g'), 160) as reason,
           count(*) as cnt
      from "Post" p
      join "Integration" i on i.id = p."integrationId"
      left join lateral (
            select uo."userId" from "UserOrganization" uo
             where uo."organizationId" = p."organizationId"
             order by uo."createdAt" limit 1) owner on true
      left join "User" u on u.id = owner."userId"
     where p."deletedAt" is null and p.state = 'ERROR'
       and p."updatedAt" > :'since'::timestamp and p."updatedAt" <= :'until'::timestamp
     group by 1, 2, 3
  ) failures
 order by cnt desc
 limit 15;
SQL
  )
  add_section '❌ Ошибки публикации:' "$failed"

  stuck=$(psql_query <<SQL
-- q:stuck
select '• ' || i."providerIdentifier" || ' — ' || coalesce(u.email, '?')
       || ': ' || count(*) || ' шт., должны были выйти с '
       || to_char(min(p."publishDate"), 'DD.MM HH24:MI') || ' UTC'
  from "Post" p
  join "Integration" i on i.id = p."integrationId"
  left join lateral (
        select uo."userId" from "UserOrganization" uo
         where uo."organizationId" = p."organizationId"
         order by uo."createdAt" limit 1) owner on true
  left join "User" u on u.id = owner."userId"
 where p."deletedAt" is null and p.state = 'QUEUE' and p."parentPostId" is null
   and p."publishDate" > :'since'::timestamp - interval '$STUCK_MINUTES minutes'
   and p."publishDate" <= :'until'::timestamp - interval '$STUCK_MINUTES minutes'
 group by i."providerIdentifier", u.email;
SQL
  )
  add_section "⏳ Посты не ушли вовремя (в очереди дольше $STUCK_MINUTES мин):" "$stuck"

  signups=$(psql_query <<'SQL'
-- q:signups
select '• ' || email || coalesce(' (' || "providerName"::text || ')', '')
  from "User"
 where "createdAt" > :'since'::timestamp and "createdAt" <= :'until'::timestamp
 order by "createdAt";
SQL
  )
  add_section '🎉 Новые регистрации:' "$signups"
fi

# --- logs -----------------------------------------------------------------
if [[ "$first_run" == false ]]; then
  refresh_failures=$(docker logs --since "${since/ /T}Z" --until "${until/ /T}Z" postiz 2>&1 |
    grep -o 'Refresh failed for .*' | cut -c1-220 | sort | uniq -c | sort -rn | head -n 10 |
    sed -E 's/^ *([0-9]+) /• ×\1 /')
  add_section '⚠️ Сбои обновления токенов:' "$refresh_failures"

  if [[ -f "$WATCHDOG_LOG" ]]; then
    restarts=$(alert_lines "$WATCHDOG_LOG" | sort | uniq -c | sed -E 's/^ *1 //; s/^ *([0-9]+) (.*)/\2 ×\1/')
    add_section '🔁 Watchdog перезапускал процессы:' "$restarts"
  fi
fi

if [[ "$first_run" == true ]]; then
  lines=('🔔 Ops-алерты Вездепоста включены. Буду писать сюда о сбоях каналов, ошибках и зависших постах, новых регистрациях.' '' ${lines[@]+"${lines[@]}"})
fi

if [[ ${#lines[@]} -eq 0 ]]; then
  echo "$until" > "$STATE_DIR/last-run"
  exit 0
fi

message_file=$(mktemp)
trap 'rm -f "$message_file"' EXIT
# cut by whole lines: Telegram refuses a text that ends with half a letter
{
  printf '%s\n' "${lines[@]}"
  [[ "$first_run" == true ]] || printf '%s — %s UTC\n' "${since:5:11}" "${until:11:5}"
} | LC_ALL=C awk -v max="$MAX_TEXT" '{ size += length($0) + 1; if (size > max) exit; print }' > "$message_file"

# The URL with the token goes to curl through stdin, not argv.
send_to() {
  printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$token" |
    curl -sS --max-time 20 -K - \
      --data-urlencode "chat_id=$1" \
      --data-urlencode "text@$message_file" \
      --data-urlencode 'disable_web_page_preview=true' 2>> "$LOG"
}

# The window advances once any chat got the message: one recipient that
# blocked the bot must not make the others receive the same alert again.
delivered=0
for id in "${chat_ids[@]}"; do
  response=$(send_to "$id")
  if [[ "$response" == *'"ok":true'* ]]; then
    delivered=$((delivered + 1))
  else
    log "Telegram send to $id failed: $(printf '%s' "$response" | tr -d '\n' | cut -c1-200)"
  fi
done

if [[ $delivered -gt 0 ]]; then
  echo "$until" > "$STATE_DIR/last-run"
  case $down_flag in
    set) touch "$STATE_DIR/postiz-down" ;;
    clear) rm -f "$STATE_DIR/postiz-down" ;;
  esac
  case $link_flag in
    set) touch "$STATE_DIR/link-silent" ;;
    clear) rm -f "$STATE_DIR/link-silent" ;;
  esac
  case $meta_flag in
    set) touch "$STATE_DIR/meta-down" ;;
    clear) rm -f "$STATE_DIR/meta-down" ;;
  esac
  log "sent alert for $since .. $until to $delivered/${#chat_ids[@]} chats"
else
  log 'Telegram send failed for every chat'
  exit 1
fi
