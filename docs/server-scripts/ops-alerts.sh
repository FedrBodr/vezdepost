#!/usr/bin/env bash
# Ops alerts for the Vezdepost owner, delivered through the assistant bot.
# Run by cron every 5 minutes (installed by 33-install-ops-alerts.sh).
#
# Each run reports what happened since the previous run: channels that need a
# refresh, failed and stuck posts, refresh failures from the logs, watchdog
# restarts, the postiz container being down outside a deploy, Meta not answering
# through the EU tunnel, trouble with the object storage of the uploads and new
# signups.
# Nothing is sent when nothing happened. The window end is stored only after
# a successful send, so a failed delivery is retried on the next run.
set -uo pipefail

REPO_DIR=${REPO_DIR:-/root/postiz-app}
STATE_DIR=${STATE_DIR:-/var/lib/vezdepost-ops-alerts}
WATCHDOG_LOG=${WATCHDOG_LOG:-/var/log/vezdepost-orchestrator-watchdog.log}
LOG=${LOG:-/var/log/vezdepost-ops-alerts.log}
# written by the backend once a minute (object.storage.reads.ts)
OBJECT_READS_FILE=${OBJECT_READS_FILE:-/var/lib/docker/volumes/postiz-app_postiz-config/_data/object-storage/reads.json}
# the transfer of the uploads writes its own next to it
OBJECT_TRANSFER_FILE=${OBJECT_READS_FILE%/*}/status.json
OBJECT_READS_DAY_GB=20
OBJECT_REQUESTS_DAY=30000
OBJECT_FAILURES=5
OBJECT_TURNED_AWAY=20
STUCK_MINUTES=15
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

lines=()
add_line() { lines+=("$1" ""); }
add_section() {
  local title=$1 body=$2
  [[ -n "$body" ]] || return 0
  lines+=("$title" "$body" "")
}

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

# --- object storage of the uploads, settings and reads --------------------
# What is wrong now is kept by name, so it is reported once and again only after
# it was gone. The list changes only after delivery.
storage_now=()
storage_alert() {
  storage_now+=("$1")
  grep -qxF -- "$1" "$STATE_DIR/object-storage" 2>/dev/null || add_line "$2"
}
save_storage_alerts() {
  printf '%s\n' ${storage_now[@]+"${storage_now[@]}"} > "$STATE_DIR/object-storage"
}
storage_read() {
  sed -nE "s/.*\"$1\":\"?([0-9-]+).*/\1/p" "$OBJECT_READS_FILE" 2>/dev/null | head -n 1
}

storage_missing=()
for name in ENDPOINT REGION BUCKET ACCESS_KEY SECRET_KEY; do
  [[ -n "$(env_value "OBJECT_STORAGE_$name" | tr -d "\"' \r")" ]] ||
    storage_missing+=("OBJECT_STORAGE_$name")
done
if [[ ${#storage_missing[@]} -gt 0 && ${#storage_missing[@]} -lt 5 ]]; then
  names=$(printf ', %s' "${storage_missing[@]}")
  storage_alert "partial$names" "🚨 Хранилище файлов выключено: в .env нет ${names:2}. Файлы, которых нет на диске, не открываются"
elif [[ ${#storage_missing[@]} -eq 0 ]]; then
  gb=$((1024 * 1024 * 1024))
  reads_day=$(storage_read day)
  reads_month=$(storage_read month)
  day_bytes=$(storage_read dayBytes)
  day_requests=$(storage_read dayRequests)
  month_bytes=$(storage_read monthBytes)
  month_warn=$(storage_read monthWarnBytes)
  month_limit=$(storage_read monthLimitBytes)
  storage_failures=$(storage_read failures)
  storage_refused=$(storage_read refused)
  storage_stopped=$(storage_read stopped)
  storage_turned=$(storage_read turnedAway)
  # its reads go past the counter of the backend: {"reads":{...,"month":"2027-01","monthBytes":1}}
  transfer=$(grep -oE '"reads":\{[^{}]*\}' "$OBJECT_TRANSFER_FILE" 2>/dev/null | head -n 1)
  if [[ -n "$month_bytes" && "$transfer" =~ \"month\":\"$reads_month\" && "$transfer" =~ \"monthBytes\":([0-9]+) ]]; then
    month_bytes=$((month_bytes + BASH_REMATCH[1]))
  fi
  # the backend writes every minute; twice in a row, because it can be restarting
  if [[ -n "$(find "$OBJECT_READS_FILE" -mmin -10 2>/dev/null)" ]]; then
    rm -f "$STATE_DIR/object-storage-silent"
  elif [[ "$deploying" == false ]] && docker exec postiz true 2>/dev/null; then
    if [[ -f "$STATE_DIR/object-storage-silent" ]]; then
      storage_alert silent "🚨 Уже 10 минут счётчик хранилища файлов молчит: тревоги о чтении и отказах не сработают. Файл $OBJECT_READS_FILE"
    fi
    touch "$STATE_DIR/object-storage-silent"
  fi
  if [[ -n "$month_limit" ]]; then
    if [[ $day_bytes -gt $((OBJECT_READS_DAY_GB * gb)) ]]; then
      storage_alert "day $reads_day" "⚠️ $reads_day: за сутки из хранилища файлов прочитано $((day_bytes / gb)) ГБ, обычно меньше $OBJECT_READS_DAY_GB"
    fi
    if [[ $day_requests -gt $OBJECT_REQUESTS_DAY ]]; then
      storage_alert "requests $reads_day" "⚠️ $reads_day: запросов к хранилищу файлов за сутки: $day_requests, обычно меньше $OBJECT_REQUESTS_DAY. Запросы платные"
    fi
    if [[ $month_bytes -gt $month_limit ]]; then
      storage_alert "month $reads_month limit" "🚨 $reads_month: за месяц из хранилища файлов прочитано $((month_bytes / gb)) ГБ при пороге $((month_limit / gb)). Ничего не остановлено, каждый следующий гигабайт платный"
    elif [[ $month_bytes -gt $month_warn ]]; then
      storage_alert "month $reads_month warn" "⚠️ $reads_month: за месяц из хранилища файлов прочитано $((month_bytes / gb)) ГБ, бесплатны $((month_warn / gb)). Ничего не остановлено, дальше чтение платное"
    fi
    if [[ $storage_refused -gt 0 ]]; then
      storage_alert "refused $reads_day" "🚨 Хранилище файлов не принимает наш ключ ($reads_day). Возможны три причины: долг на счёте, ключ отозван, изменены права. Старые файлы не открываются, удаление файлов не проходит. Файлы с диска работают как обычно"
    elif [[ $storage_failures -ge $OBJECT_FAILURES ]]; then
      storage_alert "failures $reads_day" "🚨 Хранилище файлов не отвечает: отказов за $reads_day — $storage_failures. Проверьте баланс и доступ. Файлы с диска открываются как обычно"
    fi
    if [[ $storage_turned -gt $OBJECT_TURNED_AWAY ]]; then
      storage_alert "turned $reads_day" "⚠️ $reads_day: запросов к старым файлам, которые не дождались очереди: $storage_turned. Часть картинок и видео не открылась"
    fi
    if [[ $storage_stopped -gt 0 ]]; then
      storage_alert "stopped $reads_day $storage_stopped" "⚠️ Слишком много скачиваний из хранилища файлов: приостановлено на сутки адресов и файлов — $storage_stopped. Остальные ссылки работают"
    fi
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
    restarts=$(awk -v s="${since/ /T}Z" -v u="${until/ /T}Z" \
      '$1 > s && $1 <= u && /ALERT:/ { sub(/^[^ ]+ ALERT: /, "• "); print }' \
      "$WATCHDOG_LOG" | sort | uniq -c | sed -E 's/^ *1 //; s/^ *([0-9]+) (.*)/\2 ×\1/')
    add_section '🔁 Watchdog перезапускал процессы:' "$restarts"
  fi
fi

if [[ "$first_run" == true ]]; then
  lines=('🔔 Ops-алерты Вездепоста включены. Буду писать сюда о сбоях каналов, ошибках и зависших постах, новых регистрациях.' '' ${lines[@]+"${lines[@]}"})
fi

if [[ ${#lines[@]} -eq 0 ]]; then
  save_storage_alerts
  echo "$until" > "$STATE_DIR/last-run"
  exit 0
fi

message_file=$(mktemp)
trap 'rm -f "$message_file"' EXIT
{
  printf '%s\n' "${lines[@]}"
  [[ "$first_run" == true ]] || printf '%s — %s UTC\n' "${since:5:11}" "${until:11:5}"
} | head -c "$MAX_TEXT" > "$message_file"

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
  save_storage_alerts
  case $down_flag in
    set) touch "$STATE_DIR/postiz-down" ;;
    clear) rm -f "$STATE_DIR/postiz-down" ;;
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
