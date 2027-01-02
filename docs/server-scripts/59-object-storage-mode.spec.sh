#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/59-object-storage-mode.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

mkdir -p "$TMP_DIR/bin"
# Runs the commands for the container right here, on the directories of the case
cat > "$TMP_DIR/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CASE/docker.calls"
[[ "$1" == exec ]] || exit 1
shift
[[ "$1" != -i ]] || shift
container=$1
shift
case "$container" in
  postiz) exec "$@" ;;
  temporal-admin-tools)
    [[ -z "${TEMPORAL_SAYS:-}" ]] || echo "$TEMPORAL_SAYS" >&2
    exit "${TEMPORAL_STATUS:-0}" ;;
esac
STUB
chmod +x "$TMP_DIR/bin/docker"

utc() { node -e 'console.log(new Date(Date.now() + 36e5 * process.argv[1]).toISOString().replace(/\.\d+/, ""))' -- "$1"; }

new_case() {
  CASE="$TMP_DIR/$1"
  mkdir -p "$CASE/config" "$CASE/uploads/2026/08/14" "$CASE/uploads/2026/12/30" "$CASE/uploads/2000/01/01"
  printf 12345 > "$CASE/uploads/2026/08/14/a.jpg"
  printf 1234567 > "$CASE/uploads/2026/12/30/b.jpg"
  printf 1 > "$CASE/uploads/2000/01/01/trial.jpg"
  touch -t 202608141200 "$CASE/uploads/2026/08/14/a.jpg"
}

run_case() {
  : > "$CASE/docker.calls"
  env PATH="$TMP_DIR/bin:$PATH" CASE="$CASE" CONFIG_DIR="$CASE/config" \
    UPLOADS_DIR="$CASE/uploads" bash "$SCRIPT" "$@" > "$CASE/output" 2>&1
}

mode() { cat "$CASE/config/mode" 2>/dev/null || echo none; }
synced() { printf '%s' "$1" > "$CASE/config/copy-synced.json"; }
good_sync() { synced "{\"startedAt\":\"$(utc -1)\",\"files\":2,\"bytes\":12}"; }

# Shows the numbers and changes nothing without APPLY=1.
new_case copy
run_case copy || fail "dry copy: $(cat "$CASE/output")"
grep -q '2 files, 12 bytes' "$CASE/output" || fail "no numbers: $(cat "$CASE/output")"
[[ $(mode) == none ]] || fail 'a dry run has written the mode'
APPLY=1 run_case copy || fail "copy: $(cat "$CASE/output")"
[[ $(mode) == copy ]] || fail 'copy is not written'
APPLY=1 run_case copy 2026-08-14 || fail 'copy of one day'
[[ $(mode) == $'copy\n2026-08-14' ]] || fail 'the day is not written'
grep -q '1 files, 5 bytes' "$CASE/output" || fail 'the numbers are not of the day'
APPLY=1 run_case copy older-than=30 || fail 'copy by age'
[[ $(mode) == $'copy\nolder-than=30' ]] || fail 'the age is not written'
APPLY=1 run_case off || fail 'off'
[[ $(mode) == off ]] || fail 'off is not written'

run_case status || fail 'status'
grep -q 'mode: off' "$CASE/output" || fail "status: $(cat "$CASE/output")"

for wrong in 'copy 2026-8-14' 'copy older-than=0' 'copy older-than=x' 'off 2026-08-14' 'back' 'copy 2026-08-14 older-than=3' ''; do
  # shellcheck disable=SC2086
  if APPLY=1 run_case $wrong; then fail "accepted: $wrong"; fi
  [[ $(mode) == off ]] || fail "changed the mode: $wrong"
done

# "move" needs a checked copy of the last three days.
new_case move
refuse() {
  if APPLY=1 run_case move; then fail "move accepted: $1"; fi
  [[ $(mode) == none ]] || fail "move written: $1"
  grep -q copy-synced.json "$CASE/output" || fail "no reason: $1"
}
refuse 'no mark'
synced '{"startedAt":'; refuse 'broken JSON'
synced 'null'; refuse 'null'
synced "{\"startedAt\":\"$(utc -1)\",\"files\":2}"; refuse 'no bytes'
synced "{\"startedAt\":\"$(utc -1)\",\"files\":0,\"bytes\":12}"; refuse 'no files'
synced "{\"startedAt\":\"$(utc -1)\",\"files\":\"2\",\"bytes\":12}"; refuse 'files as a text'
synced "{\"startedAt\":\"$(utc -1)\",\"files\":2,\"bytes\":1.5}"; refuse 'a part of a byte'
synced '{"startedAt":"2026-99-13T01:00:00Z","files":2,"bytes":12}'; refuse 'an impossible date'
synced "{\"startedAt\":\"$(utc -1 | tr -d Z)\",\"files\":2,\"bytes\":12}"; refuse 'not UTC'
synced "{\"startedAt\":\"$(utc 1)\",\"files\":2,\"bytes\":12}"; refuse 'the future'
synced "{\"startedAt\":\"$(utc -73)\",\"files\":2,\"bytes\":12}"; refuse 'older than three days'
good_sync
# the transfer has counted what would leave the disk, day by day
node -e 'const day=(files,bytes,held)=>({erasable:{files,bytes},held});console.log(JSON.stringify({passAt:"now",folders:{"2026/08/14":day(1,5,0),"2026/12/30":day(2,70,3)},alerts:{}}))' > "$CASE/config/status.json"
run_case move || fail "dry move: $(cat "$CASE/output")"
[[ $(mode) == none ]] || fail 'a dry run has written move'
grep -q 'would leave the disk: 3 files, 75 bytes; kept for the posts of the queue: 3' "$CASE/output" || fail "no numbers for move: $(cat "$CASE/output")"
run_case move 2026-08-14 || fail 'dry move of a day'
grep -q 'would leave the disk: 1 files, 5 bytes; kept for the posts of the queue: 0' "$CASE/output" || fail "the numbers are not of the day: $(cat "$CASE/output")"
rm "$CASE/config/status.json"
run_case move || fail 'dry move without a pass'
grep -q 'not counted yet' "$CASE/output" || fail 'does not say that there are no numbers'
APPLY=1 run_case move older-than=30 || fail "move: $(cat "$CASE/output")"
[[ $(mode) == $'move\nolder-than=30' ]] || fail 'move is not written'

# Before an older image: the transfer off first, then its process.
run_case stop-workflow || fail 'dry stop'
if grep -q terminate "$CASE/docker.calls"; then fail 'a dry run stopped the workflow'; fi
APPLY=1 run_case stop-workflow || fail "stop: $(cat "$CASE/output")"
[[ $(mode) == off ]] || fail 'the transfer is still on'
grep -q 'temporal workflow terminate --workflow-id object-storage ' "$CASE/docker.calls" || fail 'not terminated'
if TEMPORAL_SAYS='Error: connection refused' TEMPORAL_STATUS=1 APPLY=1 run_case stop-workflow; then fail 'a failed stop looks like a success'; fi
grep -q 'connection refused' "$CASE/output" || fail 'the reason is not shown'
for says in 'Error: failed to terminate workflow: workflow execution already completed' 'Error: failed to terminate workflow: workflow not found for ID: object-storage'; do
  TEMPORAL_SAYS=$says TEMPORAL_STATUS=1 APPLY=1 run_case stop-workflow || fail "a repeated stop is a failure: $says"
done
[[ -z "$(find "$CASE/config" -name '.mode*')" ]] || fail 'a draft of the mode is left'

echo '59-object-storage-mode.spec.sh: all tests passed'
