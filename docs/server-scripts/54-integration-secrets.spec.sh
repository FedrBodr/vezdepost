#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/54-integration-secrets.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

mkdir -p "$TMP_DIR/bin"
cat > "$TMP_DIR/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CALLS"
exit "${DOCKER_STATUS:-0}"
STUB
cat > "$TMP_DIR/bin/flock" <<'STUB'
#!/usr/bin/env bash
echo flock >> "$CALLS"
exit "${FLOCK_STATUS:-0}"
STUB
chmod +x "$TMP_DIR/bin/docker" "$TMP_DIR/bin/flock"

run() {
  : > "$TMP_DIR/calls"
  env PATH="$TMP_DIR/bin:$PATH" CALLS="$TMP_DIR/calls" \
    AUTODEPLOY_LOCK="$TMP_DIR/lock" "$@" > "$TMP_DIR/output" 2>&1
}

run bash "$SCRIPT" || fail 'check exited non-zero'
grep -q -- 'integration.secrets.js --check$' "$TMP_DIR/calls" || fail 'check is not the default'
grep -q flock "$TMP_DIR/calls" && fail 'check holds the deploy lock'

run bash "$SCRIPT" unseal || fail 'the dry run exited non-zero'
grep -q -- '--unseal' "$TMP_DIR/calls" && fail 'unseal ran without APPLY=1'

run APPLY=1 bash "$SCRIPT" unseal || fail 'unseal exited non-zero'
[[ "$(sed -n 1p "$TMP_DIR/calls")" == flock ]] || fail 'the deploy lock is not taken first'
grep -q -- '--unseal$' "$TMP_DIR/calls" || fail 'unseal did not run'
tail -n 1 "$TMP_DIR/calls" | grep -q -- '--check$' || fail 'no check after unseal'

for mode in apply errors rekey; do
  run bash "$SCRIPT" $mode || fail "the dry run of $mode exited non-zero"
  [[ "$(cat "$TMP_DIR/calls")" == *'--check' ]] || fail "$mode changed something without APPLY=1"
  run APPLY=1 bash "$SCRIPT" $mode || fail "$mode exited non-zero"
  [[ "$(sed -n 1p "$TMP_DIR/calls")" == flock ]] || fail "$mode does not take the lock first"
  grep -q -- "integration.secrets.js --$mode\$" "$TMP_DIR/calls" || fail "$mode did not run"
  tail -n 1 "$TMP_DIR/calls" | grep -q -- '--check$' || fail "no check after $mode"
done

run APPLY=1 LIMIT=2 bash "$SCRIPT" apply telegram,max || fail 'apply with platforms exited non-zero'
grep -q -- '--apply --provider telegram,max --limit 2$' "$TMP_DIR/calls" ||
  fail 'the platforms and the limit are not passed on'
if run APPLY=1 bash "$SCRIPT" apply 'vk; rm'; then fail 'a wrong platform was accepted'; fi
if run APPLY=1 bash "$SCRIPT" unseal vk; then fail 'unseal takes no platforms'; fi
[[ ! -s "$TMP_DIR/calls" ]] || fail 'something ran with wrong arguments'

if run APPLY=1 FLOCK_STATUS=1 bash "$SCRIPT" unseal; then
  fail 'unseal ran next to a deployment'
fi
grep -q docker "$TMP_DIR/calls" && fail 'the container was used without the lock'
if run APPLY=1 DOCKER_STATUS=1 bash "$SCRIPT" unseal; then fail 'a failure is hidden'; fi
if run bash "$SCRIPT" anything; then fail 'an unknown mode was accepted'; fi

echo 'PASS 54-integration-secrets'
