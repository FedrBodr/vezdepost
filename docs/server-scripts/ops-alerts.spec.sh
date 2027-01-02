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
    [[ "${POSTIZ_UP:-1}" == 1 ]] || exit 1
    # the state of the transfer is read by the node of the container
    [[ "$3" != node ]] || { shift 2; exec "$@"; } ;;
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
    LOG="$CASE/alerts.log" TRANSFER_DIR="$CASE/transfer" bash "$SCRIPT"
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

# transfer_state <mode> <minutes since the pass> <alerts as JSON>
transfer_state() {
  mkdir -p "$CASE/transfer"
  echo "$1" > "$CASE/transfer/mode"
  touch -t 202610110000 "$CASE/transfer/mode"
  node -e 'console.log(JSON.stringify({ passAt: new Date(Date.now() - process.argv[1] * 6e4), alerts: JSON.parse(process.argv[2]) }))' \
    "$2" "$3" > "$CASE/transfer/status.json"
}

test_transfer_troubles_are_reported_once_and_recovery() {
  setup_case transfer
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  transfer_state copy 1 '{"waiting":"Загрузки ждут: 3"}'

  if CURL_REPLY='{"ok":false}' run_alerts; then fail 'failed delivery must exit non-zero'; fi
  rm -f "$CASE/message"
  run_alerts || fail 'run failed'
  assert_contains 'Загрузки ждут: 3' "$(message)" 'an undelivered alert is repeated'

  rm -f "$CASE/message"
  transfer_state copy 1 '{"waiting":"Загрузки ждут: 4"}'
  run_alerts || fail 'next run failed'
  [[ ! -e "$CASE/message" ]] || fail 'the same trouble must be reported only once'

  transfer_state copy 1 '{"waiting":"Загрузки ждут: 4","mismatched":"Не совпадают: 1"}'
  run_alerts || fail 'run with a second trouble failed'
  assert_contains 'Не совпадают: 1' "$(message)" 'a new trouble is reported'
  assert_not_contains 'Загрузки ждут' "$(message)" 'the old one is not repeated'

  rm -f "$CASE/message"
  transfer_state copy 1 '{}'
  run_alerts || fail 'recovery run failed'
  assert_contains 'Перенос загрузок: снова в порядке' "$(message)" 'recovery reported'
  rm -f "$CASE/message"
  run_alerts || fail 'quiet run failed'
  [[ ! -e "$CASE/message" ]] || fail 'recovery must be reported only once'
}

test_transfer_post_without_file_is_one_message() {
  setup_case transfer-post
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  transfer_state move 1 '{"post:one":"Пост ссылается на удалённый файл: one"}'
  run_alerts || fail 'run failed'
  assert_contains 'удалённый файл: one' "$(message)" 'the post is reported'
  transfer_state move 1 '{"post:one":"Пост ссылается на удалённый файл: one","post:two":"Пост ссылается на удалённый файл: two"}'
  run_alerts || fail 'run failed'
  assert_contains 'удалённый файл: two' "$(message)" 'the other post is reported'
  assert_not_contains 'файл: one' "$(message)" 'one message for a post'

  # the post is published or deleted: nothing was broken, nothing is repaired
  rm -f "$CASE/message"
  transfer_state move 1 '{"unknown:1":"Остаются только на диске: 2"}'
  run_alerts || fail 'run failed'
  assert_contains 'только на диске: 2' "$(message)" 'the files without a copy are reported'
  assert_not_contains 'снова в порядке' "$(message)" 'nothing is repaired'
  rm -f "$CASE/message"
  transfer_state move 1 '{}'
  run_alerts || fail 'run failed'
  [[ ! -e "$CASE/message" ]] || fail "the end of it is no news: $(message)"
}

test_transfer_that_has_stopped() {
  setup_case transfer-stopped
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  transfer_state copy 29 '{}'
  run_alerts || fail 'run failed'
  [[ ! -e "$CASE/message" ]] || fail '29 minutes without a pass is not an alert'

  transfer_state copy 31 '{}'
  DEPLOYING=1 run_alerts || fail 'deploy run failed'
  [[ ! -e "$CASE/message" ]] || fail 'a deploy stops the transfer, that is not an alert'
  run_alerts || fail 'run failed'
  assert_contains 'прохода не было больше 30 минут' "$(message)" 'a stopped transfer'

  # never ran at all
  rm -f "$CASE/transfer/status.json" "$CASE/state/transfer-alerts" "$CASE/message"
  run_alerts || fail 'run without a pass failed'
  assert_contains 'прохода не было больше 30 минут' "$(message)" 'no pass since the mode was set'

  rm -f "$CASE/state/transfer-alerts" "$CASE/message"
  touch "$CASE/transfer/mode"
  run_alerts || fail 'run failed'
  [[ ! -e "$CASE/message" ]] || fail 'the mode has just been set'
}

test_transfer_that_cannot_be_checked() {
  setup_case transfer-broken
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  transfer_state copy 1 '{}'
  printf '#!/usr/bin/env bash\nexit 1\n' > "$CASE/bin/node"
  chmod +x "$CASE/bin/node"
  run_alerts || fail 'run failed'
  [[ ! -e "$CASE/message" ]] || fail 'one failed check is not an alert'
  run_alerts || fail 'run failed'
  assert_contains 'не удалось проверить два раза подряд' "$(message)" 'two in a row are'
  rm -f "$CASE/message"
  run_alerts || fail 'run failed'
  [[ ! -e "$CASE/message" ]] || fail 'reported only once'
  rm "$CASE/bin/node"
  run_alerts || fail 'run failed'
  assert_contains 'снова в порядке' "$(message)" 'recovery reported'
}

test_transfer_is_silent_when_off() {
  setup_case transfer-off
  echo '2026-10-11 10:00:00' > "$CASE/state/last-run"
  run_alerts || fail 'run without the transfer failed'
  transfer_state off 500 '{}'
  run_alerts || fail 'run with the mode off failed'
  echo '{"passAt":' > "$CASE/transfer/status.json"
  run_alerts || fail 'run with damaged notes failed'
  [[ ! -e "$CASE/message" ]] || fail "nothing to tell: $(message)"

  transfer_state cpoy 500 '{"mode":"Непонятное значение"}'
  run_alerts || fail 'run with a wrong mode failed'
  assert_contains 'Непонятное значение' "$(message)" 'a wrong mode is reported'

  rm -f "$CASE/message" "$CASE/state/transfer-alerts"
  : > "$CASE/transfer/mode"
  run_alerts || fail 'run with an empty mode failed'
  assert_contains 'Непонятное значение' "$(message)" 'an empty mode is a wrong one'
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
test_transfer_troubles_are_reported_once_and_recovery
test_transfer_post_without_file_is_one_message
test_transfer_that_has_stopped
test_transfer_that_cannot_be_checked
test_transfer_is_silent_when_off
test_missing_chat_fails_without_sending
echo 'ops-alerts.spec.sh: all tests passed'
