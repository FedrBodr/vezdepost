#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/39-configure-social-app.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

ID='client-id-fixture.apps.example'
SECRET='s3cr3t-value-fixture'

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

file_mode() {
  stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1"
}

mkdir -p "$TMP_DIR/bin" "$TMP_DIR/repo"
cat > "$TMP_DIR/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_CALLS"
STUB
printf '#!/usr/bin/env bash\n' > "$TMP_DIR/bin/flock"
chmod +x "$TMP_DIR/bin/docker" "$TMP_DIR/bin/flock"

# The script reads the values from /dev/tty, so it needs a real terminal.
run_in_terminal() {
  env PATH="$TMP_DIR/bin:$PATH" DOCKER_CALLS="$TMP_DIR/docker.calls" \
    REPO_DIR="$TMP_DIR/repo" AUTODEPLOY_LOCK="$TMP_DIR/lock" \
    python3 - "$SCRIPT" "$@" > "$TMP_DIR/output" 2>&1 <<'PY'
import os, pty, select, sys, time

script, provider, *answers = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp('bash', ['bash', script, provider])
seen = b''
asked = 0
deadline = time.time() + 20
while time.time() < deadline:
    if select.select([fd], [], [], 0.2)[0]:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        seen += chunk
    if answers and seen.count(b': ') > asked:
        asked = seen.count(b': ')
        time.sleep(0.2)
        os.write(fd, answers.pop(0).encode() + b'\n')
sys.stdout.write(seen.decode())
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
PY
}

env_file="$TMP_DIR/repo/.env"
printf 'JWT_SECRET=keep\nYOUTUBE_CLIENT_ID=old\nGOOGLE_CLIENT_ID=login\n' > "$env_file"

run_in_terminal youtube "$ID" "$SECRET" ||
  fail "youtube case exited non-zero: $(cat "$TMP_DIR/output")"
expected="JWT_SECRET=keep
GOOGLE_CLIENT_ID=login
YOUTUBE_CLIENT_ID=$ID
YOUTUBE_CLIENT_SECRET=$SECRET"
[[ "$(cat "$env_file")" == "$expected" ]] || fail 'unexpected .env'
[[ $(file_mode "$env_file") == 600 ]] || fail '.env mode is not 600'
grep -qF -e "$SECRET" -e "$ID" "$TMP_DIR/output" "$TMP_DIR/docker.calls" &&
  fail 'a value was printed or passed on a command line'
grep -q 'compose up -d --no-deps --force-recreate postiz' "$TMP_DIR/docker.calls" ||
  fail 'postiz was not recreated'

# The second run with the same values changes nothing.
run_in_terminal youtube "$ID" "$SECRET" || fail 'second run exited non-zero'
[[ "$(cat "$env_file")" == "$expected" ]] || fail 'second run changed .env'

# An empty answer changes nothing.
if run_in_terminal youtube "$ID" ''; then fail 'an empty value was accepted'; fi
[[ "$(cat "$env_file")" == "$expected" ]] || fail 'an empty answer changed .env'

# A write that breaks half way, as on a full disk, leaves .env as it was.
real_grep=$(command -v grep)
cat > "$TMP_DIR/bin/grep" <<STUB
#!/usr/bin/env bash
[[ "\$1" == -Ev ]] || exec "$real_grep" "\$@"
echo 'JWT_SECRET=keep'
echo 'grep: write error: No space left on device' >&2
exit 2
STUB
chmod +x "$TMP_DIR/bin/grep"
: > "$TMP_DIR/docker.calls"
if run_in_terminal youtube "$ID" "$SECRET"; then fail 'a broken write was accepted'; fi
rm "$TMP_DIR/bin/grep"
[[ "$(cat "$env_file")" == "$expected" ]] || fail 'a broken write changed .env'
grep -q 'nothing was changed' "$TMP_DIR/output" || fail 'a broken write is not explained'
grep -q 'compose up' "$TMP_DIR/docker.calls" && fail 'a broken write restarted postiz'

echo 'PASS 39-configure-social-app'
