#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/53-configure-integration-key.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

file_mode() {
  # GNU first: there "stat -f" is about the file system and prints anyway
  stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"
}

mkdir -p "$TMP_DIR/bin" "$TMP_DIR/repo"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "%s"\n' \
  "$TMP_DIR/docker.calls" > "$TMP_DIR/bin/docker"
printf '#!/usr/bin/env bash\n' > "$TMP_DIR/bin/flock"
chmod +x "$TMP_DIR/bin/docker" "$TMP_DIR/bin/flock"
env_file="$TMP_DIR/repo/.env"

# A person at a terminal: copies the key from the screen, presses Enter and
# types ANSWER ("same" repeats the key). stdout goes to a file of its own, the
# screen to another one.
run_in_terminal() {
  env PATH="$TMP_DIR/bin:$PATH" REPO_DIR="$TMP_DIR/repo" \
    AUTODEPLOY_LOCK="$TMP_DIR/lock" \
    python3 - "$SCRIPT" "$1" "$TMP_DIR/stdout" > "$TMP_DIR/screen" <<'PY'
import os, pty, re, select, signal, sys, time

script, answer, stdout = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0:
    out = os.open(stdout, os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600)
    os.dup2(out, 1)
    os.execvp('bash', ['bash', script])
seen = b''
step = 0
sent = b''
sent_at = 0
finished = False


def send(data):
    global sent, sent_at
    sent, sent_at = data, time.time()
    os.write(fd, data)


deadline = time.time() + 40
while time.time() < deadline:
    if select.select([fd], [], [], 0.2)[0]:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            chunk = b''
        if not chunk:
            finished = True
            break
        seen += chunk
    if step == 0 and b'press Enter' in seen:
        key = re.search(rb'[A-Za-z0-9+/]{43}=', seen).group()
        send(b'\n')
        step = 1
    elif step == 1 and b'Paste the key' in seen:
        time.sleep(0.2)
        send((key if answer == 'same' else answer.encode()) + b'\n')
        step = 2
    elif step == 2 and time.time() - sent_at > 4:
        # typed while the terminal was switching modes, and dropped
        send(sent)
if not finished:
    os.kill(pid, signal.SIGKILL)
    seen += b'\nTIMEOUT\n'
sys.stdout.write(seen.decode())
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
PY
}

saved_key() {
  sed -n 's/^INTEGRATION_SECRETS_KEYS=//p' "$env_file"
}

printf 'JWT_SECRET=keep\nINTEGRATION_SECRETS_KEYS=\nA=b\n' > "$env_file"
before=$(cat "$env_file")

# A copy that does not match proves nothing was saved: .env stays as it was.
if run_in_terminal 'not-the-key'; then fail 'a wrong copy was accepted'; fi
[[ "$(cat "$env_file")" == "$before" ]] || fail 'a wrong copy changed .env'

run_in_terminal same || fail "exited non-zero: $(cat "$TMP_DIR/screen")"
key=$(saved_key)
[[ "$key" =~ ^[A-Za-z0-9+/]{43}=$ ]] || fail 'the key is not base64 of 32 bytes'
[[ "$(grep -v '^INTEGRATION_SECRETS_KEYS=' "$env_file")" == $'JWT_SECRET=keep\nA=b' ]] ||
  fail 'other settings changed'
[[ "$(grep -c '^INTEGRATION_SECRETS_KEYS=' "$env_file")" == 1 ]] ||
  fail 'the setting is repeated'
[[ $(file_mode "$env_file") == 600 ]] || fail '.env mode is not 600'
[[ "$(grep -cF "$key" "$TMP_DIR/screen")" == 1 ]] ||
  fail 'the key is not shown exactly once'
grep -qF "$key" "$TMP_DIR/stdout" && fail 'the key went to stdout'

# the same fingerprint as AuthService.secretKeys()
fingerprint=$(node -e '
  const key = Buffer.from(process.argv[1], "base64");
  const hash = require("node:crypto").createHash("sha256").update(key);
  console.log(hash.digest("hex").slice(0, 8));' "$key")
grep -q "$fingerprint" "$TMP_DIR/stdout" || fail 'the fingerprint is not printed'

# The second run changes nothing and shows only the fingerprint.
run_in_terminal same || fail 'the second run exited non-zero'
[[ "$(saved_key)" == "$key" ]] || fail 'the second run replaced the key'
grep -q "$fingerprint" "$TMP_DIR/stdout" || fail 'the second run has no fingerprint'
grep -qF "$key" "$TMP_DIR/stdout" "$TMP_DIR/screen" && fail 'the second run shows the key'

# Other ways to write the same line are recognized too.
printf 'A=b\n export INTEGRATION_SECRETS_KEYS = "%s"\n' "$key" > "$env_file"
run_in_terminal same || fail 'a line with export and spaces exited non-zero'
grep -q "already set, key $fingerprint" "$TMP_DIR/stdout" || fail 'a line with export is not seen'

# A value that is not a key is reported, never replaced or called a key.
printf 'INTEGRATION_SECRETS_KEYS=garbage # note\n' > "$env_file"
before=$(cat "$env_file")
if run_in_terminal same; then fail 'a broken value was accepted'; fi
[[ "$(cat "$env_file")" == "$before" ]] || fail 'a broken value was replaced'

[[ ! -e "$TMP_DIR/docker.calls" ]] || fail 'the script touched the containers'
ls "$TMP_DIR/repo"/.env.integration-key.* 2>/dev/null && fail 'a temporary file is left'

echo 'PASS 53-configure-integration-key'
