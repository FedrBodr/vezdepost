#!/usr/bin/env bash
# Tests for 49-add-alert-recipient.sh: adds a chat to TELEGRAM_ALERT_CHAT_ID and
# OPS_ALERT_CHAT_ID, keeps the superadmin chat, is idempotent, refuses to run
# against alert scripts that do not support lists, and --test hits every chat.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/49-add-alert-recipient.sh"
REPO_ROOT=$(cd "$SCRIPT_DIR/../.." && pwd)
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

TOKEN='123456:testSecretTokenValueForAlerts0000'

fail() { echo "FAIL: $*" >&2; exit 1; }

setup_case() {
  CASE=$TMP_DIR/$1
  mkdir -p "$CASE/bin" "$CASE/repo/deploy" "$CASE/repo/docs/server-scripts"
  cp "$REPO_ROOT/deploy/check-alerts.sh" "$CASE/repo/deploy/"
  cp "$REPO_ROOT/docs/server-scripts/ops-alerts.sh" "$CASE/repo/docs/server-scripts/"
  printf 'JWT_SECRET=keep\nTELEGRAM_TOKEN=%s\nTELEGRAM_ASSISTANT_TOKEN=%s\nTELEGRAM_ALERT_CHAT_ID=777001\n' \
    "$TOKEN" "$TOKEN" > "$CASE/repo/.env"
  cat > "$CASE/bin/docker" <<'STUB'
#!/usr/bin/env bash
cat > /dev/null
echo 777001
STUB
  cat > "$CASE/bin/flock" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
  cat > "$CASE/bin/curl" <<'STUB'
#!/usr/bin/env bash
cat >> "$CASE/curl.config"
printf '%s\n' "$*" >> "$CASE/curl.args"
printf '%s' '{"ok":true}'
STUB
  chmod +x "$CASE/bin/"*
}

run() {
  PATH="$CASE/bin:$PATH" CASE="$CASE" REPO_DIR="$CASE/repo" \
    AUTODEPLOY_LOCK="$CASE/lock" bash "$SCRIPT" "$@"
}

env_line() { grep -E "^$1=" "$CASE/repo/.env"; }

# adds the chat to both lists and seeds the superadmin chat for ops alerts
setup_case add
run 1036783968 > "$CASE/out" || fail 'add run failed'
[[ "$(env_line TELEGRAM_ALERT_CHAT_ID)" == 'TELEGRAM_ALERT_CHAT_ID="777001,1036783968"' ]] ||
  fail "alert list wrong: $(env_line TELEGRAM_ALERT_CHAT_ID)"
[[ "$(env_line OPS_ALERT_CHAT_ID)" == 'OPS_ALERT_CHAT_ID="777001,1036783968"' ]] ||
  fail "ops list wrong: $(env_line OPS_ALERT_CHAT_ID)"
grep -q '^JWT_SECRET=keep$' "$CASE/repo/.env" || fail 'other .env lines lost'
[[ -f "$CASE/repo/.env.bak-alert-recipient" ]] || fail 'no .env backup'
grep -q "$TOKEN" "$CASE/out" && fail 'token printed'

# idempotent
run 1036783968 > /dev/null || fail 'second run failed'
[[ $(grep -c '^TELEGRAM_ALERT_CHAT_ID=' "$CASE/repo/.env") -eq 1 ]] || fail 'duplicated line'
[[ "$(env_line OPS_ALERT_CHAT_ID)" == 'OPS_ALERT_CHAT_ID="777001,1036783968"' ]] ||
  fail 'second run changed the ops list'

# --test sends one message per chat per bot, token only through curl stdin
run --test > "$CASE/test.out" || fail '--test failed'
[[ $(wc -l < "$CASE/curl.args") -eq 4 ]] || fail 'expected 4 test messages'
grep -q 'chat_id=1036783968' "$CASE/curl.args" || fail 'new chat not tested'
grep -q "$TOKEN" "$CASE/curl.args" && fail 'token in argv'
grep -q "$TOKEN" "$CASE/test.out" && fail 'token printed by --test'

# a messy existing list is normalized: spaces, empty items, duplicates dropped
setup_case messy
sed -i.orig 's/^TELEGRAM_ALERT_CHAT_ID=.*/TELEGRAM_ALERT_CHAT_ID="777001, ,777001,555"/' "$CASE/repo/.env"
run 1036783968 > /dev/null || fail 'messy list run failed'
[[ "$(env_line TELEGRAM_ALERT_CHAT_ID)" == 'TELEGRAM_ALERT_CHAT_ID="777001,555,1036783968"' ]] ||
  fail "messy list not normalized: $(env_line TELEGRAM_ALERT_CHAT_ID)"

# --test with an empty list fails loudly instead of reporting success
setup_case empty-test
if run --test > "$CASE/out" 2> "$CASE/err"; then fail '--test with empty OPS_ALERT_CHAT_ID must fail'; fi
grep -q 'OPS_ALERT_CHAT_ID has no chat ids' "$CASE/err" || fail 'no clear error for the empty list'
grep -q 'chat_id=777001' "$CASE/curl.args" || fail 'the non-empty list must still be tested'

# --test sends once per distinct chat even when the list has duplicates
setup_case dup-test
printf 'OPS_ALERT_CHAT_ID=1,1, 2\n' >> "$CASE/repo/.env"
run --test > /dev/null || fail '--test with duplicates failed'
[[ $(wc -l < "$CASE/curl.args") -eq 3 ]] || fail 'expected 1 + 2 test messages'

# refuses on alert scripts that predate lists, nothing changes
setup_case legacy
echo 'CHAT_ID="${TELEGRAM_ALERT_CHAT_ID:-}"' > "$CASE/repo/deploy/check-alerts.sh"
before=$(cat "$CASE/repo/.env")
if run 1036783968 > /dev/null 2>&1; then fail 'legacy scripts must abort'; fi
[[ "$(cat "$CASE/repo/.env")" == "$before" ]] || fail 'legacy run changed .env'

# rejects a non-numeric id
setup_case bad
if run '@schweizer_koala' > /dev/null 2>&1; then fail 'username must be rejected'; fi

echo '49-add-alert-recipient.spec.sh: all tests passed'
