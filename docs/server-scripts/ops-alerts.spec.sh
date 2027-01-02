#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/ops-alerts.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

TOKEN='123456:testSecretTokenValueForOpsAlerts0000'

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

assert_contains() {
  [[ "$2" == *"$1"* ]] || fail "$3 (missing '$1' in: $2)"
}

assert_not_contains() {
  [[ "$2" != *"$1"* ]] || fail "$3 (unexpected '$1')"
}

# Stubs: docker answers each psql query from fixtures by its "-- q:<name>"
# marker; curl records its config (stdin) and message, then replies $CURL_REPLY.
setup_case() {
  CASE=$TMP_DIR/$1
  mkdir -p "$CASE/bin" "$CASE/repo" "$CASE/fixtures" "$CASE/state"
  printf 'JWT_SECRET=keep\nTELEGRAM_ASSISTANT_TOKEN=%s\n' "$TOKEN" > "$CASE/repo/.env"
  echo '777001' > "$CASE/fixtures/chat"
  cat > "$CASE/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CASE/docker.calls"
case "$1 $2" in
  'exec postiz')
    [[ "${POSTIZ_UP:-1}" == 1 ]] ;;
  'exec postiz-postgres')
    exit 0 ;;
  'exec -i')
    query=$(cat)
    name=$(sed -nE 's/^-- q:([a-z]+).*/\1/p' <<< "$query" | head -n 1)
    printf '%s\n' "$query" > "$CASE/query.$name"
    cat "$CASE/fixtures/$name" 2>/dev/null || true ;;
  'logs --since')
    cat "$CASE/fixtures/logs" 2>/dev/null || true ;;
esac
STUB
  cat > "$CASE/bin/curl" <<'STUB'
#!/usr/bin/env bash
cat > "$CASE/curl.config"
printf '%s\n' "$*" > "$CASE/curl.args"
printf '%s\n' "$*" >> "$CASE/curl.all"
for arg in "$@"; do
  [[ "$arg" == text@* ]] && cp "${arg#text@}" "$CASE/message"
  if [[ -n "${FAIL_CHAT:-}" && "$arg" == "chat_id=$FAIL_CHAT" ]]; then
    printf '%s' '{"ok":false,"description":"Forbidden: bot was blocked by the user"}'
    exit 0
  fi
done
printf '%s' "${CURL_REPLY:-{\"ok\":true}}"
STUB
  cat > "$CASE/bin/pgrep" <<'STUB'
#!/usr/bin/env bash
[[ "${DEPLOYING:-0}" == 1 ]]
STUB
  # the Meta egress unit (script 53): META_UNIT=1 installed, META_OK=0 does not answer
  cat > "$CASE/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == is-enabled && "${META_UNIT:-0}" == 1 ]]
STUB
  cat > "$CASE/bin/vezdepost-meta-egress" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$CASE/meta.calls"
[[ "${META_OK:-1}" == 1 ]] || echo '  the reason of the failure'
[[ "${META_OK:-1}" == 1 ]]
STUB
  # META_HANG=1: the limit ran out
  cat > "$CASE/bin/timeout" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$CASE/timeout.calls"
[[ "${META_HANG:-0}" == 0 ]] || { echo '  ok   half of the output'; exit 124; }
shift 3
exec "$@"
STUB
  chmod +x "$CASE/bin/"*
}

run_alerts() {
  PATH="$CASE/bin:$PATH" CASE="$CASE" REPO_DIR="$CASE/repo" \
    STATE_DIR="$CASE/state" WATCHDOG_LOG="$CASE/watchdog.log" \
    OBJECT_READS_FILE="$CASE/reads.json" \
    LOG="$CASE/alerts.log" bash "$SCRIPT"
}

message() { cat "$CASE/message" 2>/dev/null || true; }

test_first_run_announces_without_backlog() {
  setup_case first-run
  echo '• vk «old» — someone@example.com' > "$CASE/fixtures/broken"

  run_alerts || fail 'first run failed'

  assert_contains 'Ops-алерты Вездепоста включены' "$(message)" 'first run greets'
  assert_not_contains 'old' "$(message)" 'first run must not replay history'
  [[ -s "$CASE/state/last-run" ]] || fail 'first run stores the window end'
  assert_contains 'chat_id=777001' "$(cat "$CASE/curl.args")" 'sends to the owner chat'
}

test_reports_events_since_last_run() {
  setup_case events
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  echo '• vk-group «Барахолка» — owner@example.com (на плановом обновлении)' > "$CASE/fixtures/broken"
  echo '• vk — owner@example.com: 2 шт. — VK photo upload returned invalid fields' > "$CASE/fixtures/failed"
  echo '• telegram — owner@example.com: 1 шт., должны были выйти с 11.10 09:55 UTC' > "$CASE/fixtures/stuck"
  echo '• new@example.com (GOOGLE)' > "$CASE/fixtures/signups"
  printf '%s\n' \
    'x Refresh failed for vk-group (id-1): VkTransientRefreshError: fetch failed' \
    'x Refresh failed for vk-group (id-1): VkTransientRefreshError: fetch failed' \
    'unrelated line' > "$CASE/fixtures/logs"
  printf '%s\n' \
    '2026-10-11T09:59:00Z ALERT: orchestrator unhealthy — restarting' \
    '2026-10-11T10:02:00Z ALERT: backend unhealthy — restarting' > "$CASE/watchdog.log"

  run_alerts || fail 'run with events failed'
  local text
  text=$(message)

  assert_contains 'Отвалились каналы' "$text" 'broken channels section'
  assert_contains 'Барахолка' "$text" 'broken channel listed'
  assert_contains 'Ошибки публикации' "$text" 'failed posts section'
  assert_contains 'Посты не ушли вовремя' "$text" 'stuck posts section'
  assert_contains 'new@example.com' "$text" 'signup listed'
  assert_contains '×2 Refresh failed for vk-group' "$text" 'refresh failures grouped'
  assert_contains 'backend unhealthy' "$text" 'watchdog restart in window'
  assert_not_contains 'orchestrator unhealthy' "$text" 'watchdog restart before window'
  grep -q 'since=2026-10-11 10:00:00' "$CASE/docker.calls" || fail 'psql gets the window start'
  assert_not_contains "$TOKEN" "$(cat "$CASE/curl.args") $(cat "$CASE/docker.calls")" 'token never in argv'
  assert_contains "$TOKEN/sendMessage" "$(cat "$CASE/curl.config")" 'token goes through curl stdin'
  [[ "$(cat "$CASE/state/last-run")" != '2026-10-11 10:00:00' ]] || fail 'window advances after send'
}

test_quiet_when_nothing_happened() {
  setup_case quiet
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"

  run_alerts || fail 'quiet run failed'

  [[ ! -e "$CASE/curl.args" ]] || fail 'nothing must be sent'
  [[ "$(cat "$CASE/state/last-run")" != '2026-10-11 10:00:00' ]] || fail 'window advances'
}

test_failed_delivery_keeps_window() {
  setup_case failed-send
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  echo '• new@example.com' > "$CASE/fixtures/signups"

  if CURL_REPLY='{"ok":false,"description":"Forbidden"}' run_alerts; then
    fail 'failed delivery must exit non-zero'
  fi
  [[ "$(cat "$CASE/state/last-run")" == '2026-10-11 10:00:00' ]] ||
    fail 'window must stay for the retry'
  assert_not_contains "$TOKEN" "$(cat "$CASE/alerts.log")" 'token not logged'
}

test_container_down_reported_once_and_recovery() {
  setup_case down
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"

  POSTIZ_UP=0 run_alerts || fail 'down run failed'
  assert_contains 'Контейнер postiz не запущен' "$(message)" 'down reported'

  rm -f "$CASE/message"
  POSTIZ_UP=0 run_alerts || fail 'second down run failed'
  [[ ! -e "$CASE/message" ]] || fail 'down must be reported only once'

  POSTIZ_UP=1 run_alerts || fail 'recovery run failed'
  assert_contains 'снова работает' "$(message)" 'recovery reported'
}

test_container_down_during_deploy_is_silent() {
  setup_case deploying
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"

  POSTIZ_UP=0 DEPLOYING=1 run_alerts || fail 'deploy run failed'
  [[ ! -e "$CASE/message" ]] || fail 'deploy downtime must not alert'
}

test_meta_egress_reported_after_two_bad_runs_and_recovery() {
  setup_case meta
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"

  META_UNIT=1 META_OK=0 run_alerts || fail 'first bad run failed'
  [[ ! -e "$CASE/message" ]] || fail 'one bad run is not an alert'

  if META_UNIT=1 META_OK=0 CURL_REPLY='{"ok":false}' run_alerts; then
    fail 'failed delivery must exit non-zero'
  fi
  rm -f "$CASE/message"
  META_UNIT=1 META_OK=0 run_alerts || fail 'retry run failed'
  assert_contains 'Meta через туннель' "$(message)" 'an undelivered alert is repeated'
  assert_contains 'the reason of the failure' "$(message)" 'names the reason'
  assert_contains 'systemctl stop vezdepost-meta-egress' "$(message)" 'says how to go direct'

  rm -f "$CASE/message"
  META_UNIT=1 META_OK=0 run_alerts || fail 'next bad run failed'
  [[ ! -e "$CASE/message" ]] || fail 'the failure must be reported only once'

  META_UNIT=1 run_alerts || fail 'recovery run failed'
  assert_contains 'снова отвечает' "$(message)" 'recovery reported'
}

test_meta_egress_needs_two_bad_runs_in_a_row() {
  setup_case meta-flap
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  for ok in 0 1 0; do META_UNIT=1 META_OK=$ok run_alerts || fail 'flapping run failed'; done
  [[ ! -e "$CASE/message" ]] || fail 'bad, good, bad is not an alert'
}

test_meta_egress_check_is_limited_in_time() {
  setup_case meta-hang
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  for _ in 1 2; do META_UNIT=1 META_HANG=1 run_alerts || fail 'run with a hung check failed'; done
  grep -qx -- '-k 5 90 vezdepost-meta-egress check' "$CASE/timeout.calls" || fail 'the check must have a limit'
  assert_contains 'Причина: проверка не уложилась в 90 секунд' "$(message)" 'a hung check is a failure with its own reason'
}

test_meta_egress_is_silent_when_not_in_use() {
  setup_case meta-off
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  touch "$CASE/state/meta-bad"

  META_OK=0 run_alerts || fail 'run without the unit failed'
  [[ ! -e "$CASE/meta.calls" ]] || fail 'nothing to check without the unit'
  [[ ! -e "$CASE/state/meta-bad" ]] || fail 'old marks are dropped'

  META_UNIT=1 META_OK=0 DEPLOYING=1 run_alerts || fail 'deploy run failed'
  META_UNIT=1 META_OK=0 POSTIZ_UP=0 DEPLOYING=1 run_alerts || fail 'deploy run failed'
  META_UNIT=1 META_OK=0 POSTIZ_UP=0 run_alerts || fail 'down run failed'
  [[ ! -e "$CASE/meta.calls" ]] || fail 'a deploy or a stopped container must not count as a failure'
}

test_missing_chat_fails_without_sending() {
  setup_case no-chat
  : > "$CASE/fixtures/chat"

  if run_alerts; then
    fail 'missing chat must exit non-zero'
  fi
  [[ ! -e "$CASE/curl.args" ]] || fail 'nothing sent without a chat'
}

test_sends_to_every_listed_chat() {
  setup_case many-chats
  echo 'OPS_ALERT_CHAT_ID=111, 222' >> "$CASE/repo/.env"
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  echo '• new@example.com' > "$CASE/fixtures/signups"

  run_alerts || fail 'run with two chats failed'

  local calls
  calls=$(cat "$CASE/curl.all")
  assert_contains 'chat_id=111' "$calls" 'first listed chat gets the alert'
  assert_contains 'chat_id=222' "$calls" 'second listed chat gets the alert'
  assert_not_contains 'chat_id=777001' "$calls" 'explicit list replaces the superadmin chat'
  [[ ! -e "$CASE/query.chat" ]] || fail 'superadmin lookup skipped when the list is set'
}

test_single_chat_id_still_works() {
  setup_case one-chat
  echo 'OPS_ALERT_CHAT_ID=333' >> "$CASE/repo/.env"
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  echo '• new@example.com' > "$CASE/fixtures/signups"

  run_alerts || fail 'run with one chat failed'

  [[ $(wc -l < "$CASE/curl.all") -eq 1 ]] || fail 'one chat gets exactly one message'
  assert_contains 'chat_id=333' "$(cat "$CASE/curl.all")" 'single chat id is used'
}

test_duplicates_and_empty_items_send_once() {
  setup_case duplicates
  echo 'OPS_ALERT_CHAT_ID=111,, 111 ,"222",' >> "$CASE/repo/.env"
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  echo '• new@example.com' > "$CASE/fixtures/signups"

  run_alerts || fail 'run with duplicate chats failed'

  [[ $(wc -l < "$CASE/curl.all") -eq 2 ]] || fail 'each distinct chat gets exactly one message'
  [[ $(grep -c 'chat_id=111' "$CASE/curl.all") -eq 1 ]] || fail 'duplicate chat sent twice'
  assert_contains 'chat_id=222' "$(cat "$CASE/curl.all")" 'quoted chat id is used'
}

test_one_blocked_chat_does_not_repeat_for_others() {
  setup_case one-blocked
  echo 'OPS_ALERT_CHAT_ID=111,222' >> "$CASE/repo/.env"
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  echo '• new@example.com' > "$CASE/fixtures/signups"

  FAIL_CHAT=222 run_alerts || fail 'one delivered chat is a success'

  [[ "$(cat "$CASE/state/last-run")" != '2026-10-11 10:00:00' ]] ||
    fail 'window advances when at least one chat got the alert'
  assert_contains 'send to 222 failed' "$(cat "$CASE/alerts.log")" 'failed chat logged'
  assert_not_contains "$TOKEN" "$(cat "$CASE/alerts.log")" 'token not logged'
}

storage_case() {
  setup_case "$1"
  echo '2027-01-02 10:00:00' > "$CASE/state/last-run"
  cat >> "$CASE/repo/.env" <<'ENV'
OBJECT_STORAGE_ENDPOINT=https://storage.example.test
OBJECT_STORAGE_REGION=region-1
OBJECT_STORAGE_BUCKET=bucket
OBJECT_STORAGE_ACCESS_KEY=test-access
OBJECT_STORAGE_SECRET_KEY=test-secret
ENV
}

# day GB, month GB, failures, stopped, [day]; REFUSED is how many were 401 or 403, REQUESTS how many were made
storage_reads() {
  local gb=$((1024 * 1024 * 1024)) day=${5:-2027-01-02}
  printf '{"updatedAt":"%sT10:00:00.000Z","day":"%s","dayBytes":%s,"dayRequests":%s,"failures":%s,"refused":%s,"stopped":%s,"turnedAway":%s,"month":"%s","monthBytes":%s,"monthWarnBytes":%s,"monthLimitBytes":%s}' \
    "$day" "$day" $(($1 * gb)) "${REQUESTS:-30000}" "$3" "${REFUSED:-0}" "$4" "${AWAY:-0}" "${day%-*}" $(($2 * gb)) $((100 * gb)) $((170 * gb)) > "$CASE/reads.json"
}

# runs once more and prints what was sent this time
next_message() {
  rm -f "$CASE/message"
  run_alerts || fail 'run failed'
  message
}

test_storage_is_silent_when_unused_or_fine() {
  setup_case storage-unused
  echo '2027-01-02 10:00:00' > "$CASE/state/last-run"
  printf 'OBJECT_STORAGE_BUCKET=\nOBJECT_STORAGE_REGION=""\n' >> "$CASE/repo/.env"
  [[ -z "$(next_message)" ]] || fail 'empty variables are not a mistake'

  storage_case storage-fine
  [[ -z "$(next_message)" ]] || fail 'no file with the reads yet'
  storage_reads 20 100 4 0
  [[ -z "$(next_message)" ]] || fail 'nothing to say below the limits'
  echo '{"day":' > "$CASE/reads.json"
  [[ -z "$(next_message)" ]] || fail 'a broken file is not an alert'
}

test_storage_partial_settings_reported_once() {
  storage_case storage-partial
  sed -i.bak -e '/BUCKET/d' -e 's/^OBJECT_STORAGE_REGION=.*/OBJECT_STORAGE_REGION=""/' "$CASE/repo/.env"
  local text
  text=$(next_message)
  assert_contains 'OBJECT_STORAGE_REGION, OBJECT_STORAGE_BUCKET' "$text" 'names what is missing'
  assert_not_contains 'test-secret' "$text" 'values are not sent'
  [[ -z "$(next_message)" ]] || fail 'reported once'
  mv "$CASE/repo/.env.bak" "$CASE/repo/.env"
  [[ -z "$(next_message)" ]] || fail 'silent when repaired'
  sed -i.bak '/BUCKET/d' "$CASE/repo/.env"
  assert_contains 'OBJECT_STORAGE_BUCKET' "$(next_message)" 'reported again after a repair'
}

test_storage_reads_reported_once_per_day_and_month() {
  storage_case storage-reads
  storage_reads 21 60 0 0
  assert_contains 'за сутки из хранилища файлов прочитано 21 ГБ' "$(next_message)" 'a day over the limit'
  storage_reads 30 100 0 0
  [[ -z "$(next_message)" ]] || fail 'the same day is reported once'
  storage_reads 30 101 0 0
  assert_contains 'за месяц из хранилища файлов прочитано 101 ГБ, бесплатны 100' "$(next_message)" 'more than is free'
  storage_reads 1 169 0 0 2027-01-03
  [[ -z "$(next_message)" ]] || fail 'reported once'
  storage_reads 1 171 0 0 2027-01-03
  assert_contains '171 ГБ при пороге 170' "$(next_message)" 'the threshold'
  [[ -z "$(next_message)" ]] || fail 'the threshold is reported once'
  storage_reads 1 1 0 0 2027-02-01
  [[ -z "$(next_message)" ]] || fail 'a new month is silent'
  storage_reads 1 101 0 0 2027-02-20
  assert_contains '101 ГБ, бесплатны 100' "$(next_message)" 'and is counted anew'
}

test_storage_requests_reported_once_a_day() {
  storage_case storage-requests
  REQUESTS=30001 storage_reads 1 1 0 0
  assert_contains 'запросов к хранилищу файлов за сутки: 30001' "$(next_message)" 'too many requests'
  REQUESTS=90000 storage_reads 1 1 0 0
  [[ -z "$(next_message)" ]] || fail 'reported once a day'
}

test_storage_turned_away_reported() {
  storage_case storage-turned
  AWAY=20 storage_reads 1 1 0 0
  [[ -z "$(next_message)" ]] || fail 'a few are not worth a message'
  AWAY=21 storage_reads 1 1 0 0
  assert_contains 'не дождались очереди: 21' "$(next_message)" 'turned away'
  AWAY=90 storage_reads 1 1 0 0
  [[ -z "$(next_message)" ]] || fail 'reported once a day'
}

test_storage_reads_of_the_transfer_are_added() {
  storage_case storage-transfer
  local gb=$((1024 * 1024 * 1024))
  transfer_reads() {
    printf '{"passAt":"now","alerts":{"x":"monthBytes\":1"},"reads":{"day":"%s-05","dayBytes":1,"month":"%s","monthBytes":%s},"waiting":0}' \
      "$1" "$1" $(($2 * gb)) > "$CASE/status.json"
  }
  storage_reads 1 60 0 0
  transfer_reads 2026-12 60
  [[ -z "$(next_message)" ]] || fail 'the month before is not added'
  transfer_reads 2027-01 41
  assert_contains 'прочитано 101 ГБ, бесплатны 100' "$(next_message)" 'both are added'
  storage_reads 1 100 0 0
  transfer_reads 2027-01 71
  assert_contains '171 ГБ при пороге 170' "$(next_message)" 'for the threshold too'
  echo '{"reads":' > "$CASE/status.json"
  run_alerts || fail 'a broken file of the transfer'
}

test_storage_silent_counter_reported() {
  storage_case storage-stale
  storage_reads 1 1 0 0
  touch -t 202701020000 "$CASE/reads.json"
  [[ -z "$(next_message)" ]] || fail 'the first time can be a restart'
  assert_contains 'счётчик хранилища файлов молчит' "$(next_message)" 'a silent counter'
  [[ -z "$(next_message)" ]] || fail 'reported once'
  storage_reads 1 1 0 0
  [[ -z "$(next_message)" ]] || fail 'silent when it counts again'
  rm "$CASE/reads.json"
  next_message > /dev/null
  assert_contains 'счётчик хранилища файлов молчит' "$(next_message)" 'no file at all'

  storage_case storage-stale-down
  POSTIZ_UP=0 run_alerts || fail 'run failed'
  POSTIZ_UP=0 run_alerts || fail 'run failed'
  assert_not_contains 'счётчик' "$(message)" 'nobody counts while the container is down'
}

test_storage_failures_and_stops_reported() {
  storage_case storage-failures
  storage_reads 1 1 5 0
  assert_contains 'Хранилище файлов не отвечает' "$(next_message)" 'failures'
  storage_reads 1 1 50 0
  [[ -z "$(next_message)" ]] || fail 'failures are reported once a day'
  storage_reads 1 1 50 1
  assert_contains 'на сутки' "$(next_message)" 'a stop'
  [[ -z "$(next_message)" ]] || fail 'the same stop is reported once'
  storage_reads 1 1 50 2
  assert_contains 'на сутки' "$(next_message)" 'one more stop'
}

test_storage_refused_key_reported_from_the_first_time() {
  storage_case storage-refused
  REFUSED=1 storage_reads 1 1 1 0
  assert_contains 'не принимает наш ключ' "$(next_message)" 'one refusal is enough'
  REFUSED=40 storage_reads 1 1 40 0
  [[ -z "$(next_message)" ]] || fail 'reported once a day'
  REFUSED=1 storage_reads 1 1 1 0 2027-01-03
  assert_contains 'не принимает наш ключ' "$(next_message)" 'and again the next day'
}

test_storage_alert_survives_a_failed_delivery() {
  storage_case storage-delivery
  storage_reads 21 1 0 0
  CURL_REPLY='{"ok":false}' run_alerts && fail 'delivery should fail'
  assert_contains '21 ГБ' "$(next_message)" 'sent with the next run'
}

test_storage_is_silent_when_unused_or_fine
test_storage_partial_settings_reported_once
test_storage_reads_reported_once_per_day_and_month
test_storage_requests_reported_once_a_day
test_storage_turned_away_reported
test_storage_reads_of_the_transfer_are_added
test_storage_silent_counter_reported
test_storage_failures_and_stops_reported
test_storage_refused_key_reported_from_the_first_time
test_storage_alert_survives_a_failed_delivery
test_first_run_announces_without_backlog
test_sends_to_every_listed_chat
test_single_chat_id_still_works
test_duplicates_and_empty_items_send_once
test_one_blocked_chat_does_not_repeat_for_others
test_reports_events_since_last_run
test_quiet_when_nothing_happened
test_failed_delivery_keeps_window
test_container_down_reported_once_and_recovery
test_container_down_during_deploy_is_silent
test_meta_egress_reported_after_two_bad_runs_and_recovery
test_meta_egress_needs_two_bad_runs_in_a_row
test_meta_egress_check_is_limited_in_time
test_meta_egress_is_silent_when_not_in_use
test_missing_chat_fails_without_sending
echo 'ops-alerts.spec.sh: all tests passed'
