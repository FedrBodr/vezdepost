#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/52-configure-youtube-orgs.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

SECRET='s3cr3t-value-fixture'
START_ENV="JWT_SECRET=keep
YOUTUBE_CLIENT_ID=client
YOUTUBE_CLIENT_SECRET=$SECRET
OTHER=1"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

assert_env() {
  [[ "$(cat "$case_dir/repo/.env")" == "$1" ]] ||
    fail "$2: $(cat "$case_dir/output")"
}

assert_not_restarted() {
  ! grep -q 'compose up' "$case_dir/docker.calls" || fail "$1"
}

file_mode() {
  stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1"
}

mkdir -p "$TMP_DIR/bin"
# The person belongs to their own organization and to a client's one. The
# container answers with what the script has just written.
cat > "$TMP_DIR/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_CALLS"
case "$*" in
  *psql*UserOrganization*) [[ "$*" != *nobody@* ]] && printf 'org-own\tMy company\norg-client\tClient company\n' ;;
  *psql*)
    [[ "$*" == *"'org-own'"* ]] && printf 'org-own\tMy company\n'
    [[ "$*" == *"'org-client'"* ]] && printf 'org-client\tClient company\n'
    ;;
  'compose up'*) exit "${COMPOSE_UP_STATUS:-0}" ;;
  'compose config') printf '%s\n' "$COMPOSE_CONFIG" ;;
  *YOUTUBE_ORG_IDS*) sed -n 's/^YOUTUBE_ORG_IDS=//p' "$REPO_DIR/.env" ;;
esac
exit 0
STUB
printf '#!/usr/bin/env bash\n' > "$TMP_DIR/bin/flock"
chmod +x "$TMP_DIR/bin/docker" "$TMP_DIR/bin/flock"

new_case() {
  case_dir="$TMP_DIR/$1"
  mkdir -p "$case_dir/repo"
  printf '%s\n' "${2:-$START_ENV}" > "$case_dir/repo/.env"
}

# run_case <answers> <arguments...>
run_case() {
  local answers=$1
  shift
  : > "$case_dir/docker.calls"
  printf '%s' "$answers" | env PATH="$TMP_DIR/bin:$PATH" \
    DOCKER_CALLS="$case_dir/docker.calls" REPO_DIR="$case_dir/repo" \
    AUTODEPLOY_LOCK="$case_dir/lock" \
    COMPOSE_CONFIG="${COMPOSE_CONFIG:-      YOUTUBE_ORG_IDS: none}" \
    bash "$SCRIPT" "$@" > "$case_dir/output" 2>&1
}

# By email: both organizations are shown, only the confirmed one is written.
new_case email
run_case $'org-own\n' --email owner@example.com || fail "email: $(cat "$case_dir/output")"
grep -q 'org-client.*Client company' "$case_dir/output" || fail 'the list is not shown'
assert_env "$START_ENV
YOUTUBE_ORG_IDS=org-own" 'only the confirmed organization is written'
[[ $(file_mode "$case_dir/repo/.env") == 600 ]] || fail '.env mode is not 600'
grep -q "$SECRET" "$case_dir/output" && fail 'a secret was printed'
grep -q 'compose up -d --no-deps --force-recreate postiz' "$case_dir/docker.calls" ||
  fail 'postiz was not recreated'

# The second run changes nothing, another list replaces the old one.
run_case $'org-own\n' --email owner@example.com || fail 'second run failed'
assert_env "$START_ENV
YOUTUBE_ORG_IDS=org-own" 'second run changed .env'
run_case '' org-own org-client || fail "ids: $(cat "$case_dir/output")"
assert_env "$START_ENV
YOUTUBE_ORG_IDS=org-own,org-client" 'ids are not written'
grep -q 'org-own.*My company' "$case_dir/output" || fail 'the name of the first id is not shown'
grep -q 'org-client.*Client company' "$case_dir/output" || fail 'the name of the second id is not shown'
grep -q 'again' "$case_dir/output" && fail 'a good run asks to repeat it'

# "none" closes YouTube.
run_case '' none || fail "none: $(cat "$case_dir/output")"
assert_env "$START_ENV
YOUTUBE_ORG_IDS=none" 'none is not written'

# Nothing changes without a clear answer or with a wrong one.
new_case refuse
refuse() {
  local reason=$1
  shift
  if run_case "$@"; then fail "accepted: $reason"; fi
  assert_env "$START_ENV" "$reason changed .env"
  assert_not_restarted "$reason restarted postiz"
}
refuse 'an empty answer' $'\n' --email owner@example.com
refuse 'no answer' '' --email owner@example.com
refuse 'an id that was not offered' $'org-foreign\n' --email owner@example.com
refuse 'none typed as an id' $'none\n' --email owner@example.com
refuse 'an unknown person' $'org-own\n' --email nobody@example.com
refuse 'a broken email' $'org-own\n' --email "x'; drop"
refuse 'an unknown id' '' org-missing
refuse 'one unknown id of two' '' org-own org-missing
refuse 'a broken id' '' "org'own"
refuse 'no arguments' ''

# Before the new compose file is deployed the value would not reach the app.
COMPOSE_CONFIG='      JWT_SECRET: x' refuse 'an old compose file' '' org-own

# A write that breaks half way, as on a full disk, leaves .env as it was.
real_grep=$(command -v grep)
cat > "$TMP_DIR/bin/grep" <<STUB
#!/usr/bin/env bash
[[ "\$1" == -v ]] || exec "$real_grep" "\$@"
echo 'JWT_SECRET=keep'
echo 'grep: write error: No space left on device' >&2
exit 2
STUB
chmod +x "$TMP_DIR/bin/grep"
refuse 'a broken write' '' org-own
grep -q 'nothing was changed' "$case_dir/output" || fail 'a broken write is not explained'
rm "$TMP_DIR/bin/grep"

# postiz did not start: .env is new already, the person is told what to do.
new_case restart
if COMPOSE_UP_STATUS=1 run_case '' org-own; then fail 'a failed restart was hidden'; fi
assert_env "$START_ENV
YOUTUBE_ORG_IDS=org-own" 'the list is not written before the restart'
grep -q 'already in .env.*run this script again' "$case_dir/output" ||
  fail 'a failed restart does not say to run the script again'
run_case '' org-own || fail 'the repeated run failed'

# Without the keys the card would open an error page of Google.
new_case no-keys 'JWT_SECRET=keep
YOUTUBE_CLIENT_ID='
if run_case '' org-own; then fail 'opened without keys'; fi
assert_env 'JWT_SECRET=keep
YOUTUBE_CLIENT_ID=' 'no keys: .env changed'
run_case '' none || fail 'closing must work without keys'

echo 'PASS 52-configure-youtube-orgs'
