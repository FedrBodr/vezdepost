#!/usr/bin/env bash
# The return itself is tested in object.storage.transfer.spec.ts
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/60-return-uploads-to-disk.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

mkdir -p "$TMP_DIR/bin"
cat > "$TMP_DIR/bin/docker" <<'STUB'
#!/usr/bin/env bash
[[ "$1 $2 $3 $4" == 'exec -w /app postiz' ]] || exit 9
shift 4
exec "$@"
STUB
chmod +x "$TMP_DIR/bin/docker"
cat > "$TMP_DIR/transfer.js" <<'STUB'
exports.ObjectStorageTransfer = class {
  constructor(options) { this.options = options; }
  async returnAll(apply, tell) {
    console.log(`called: ${apply} ${this.options.directory} ${this.options.bytesPerSecond}`);
    if (process.env.REFUSE) throw new Error(process.env.REFUSE);
    if (apply) tell(1000);
    return { missing: 3, bytes: 30, free: 99, noSpace: false, returned: apply ? 3 : 0, removed: 0, failed: 0, ...JSON.parse(process.env.RESULT || '{}') };
  }
};
STUB

run_case() {
  env PATH="$TMP_DIR/bin:$PATH" MODULE="${MODULE-$TMP_DIR/transfer.js}" \
    CONFIG_DIR=/config/object-storage bash "$SCRIPT" "$@" > "$TMP_DIR/output" 2>&1
}
says() { grep -q -- "$1" "$TMP_DIR/output" || fail "no \"$1\": $(cat "$TMP_DIR/output")"; }

run_case || fail 'dry run'
says 'called: false /config/object-storage 10485760'
says 'only in the storage: 3 files, 30 bytes'
says 'APPLY=1'

APPLY=yes run_case || fail 'APPLY=yes'
says 'called: false'

APPLY=1 RATE_MB=4 run_case || fail 'apply'
says 'called: true /config/object-storage 4194304'
says '1000 files'
says 'returned: 3'

if RESULT='{"noSpace":true,"returned":0}' APPLY=1 run_case; then fail 'no space looks like a success'; fi
says '15 GB'
if RESULT='{"failed":1,"returned":2}' APPLY=1 run_case; then fail 'a failed file looks like a success'; fi
says 'failed: 1'
if REFUSE='The mode has to be "off"' APPLY=1 run_case; then fail 'a refusal looks like a success'; fi
says 'The mode has to be "off"'
if MODULE="$TMP_DIR/none.js" run_case; then fail 'an old image looks like a success'; fi
says 'does not know the transfer'
if run_case everything; then fail 'an argument accepted'; fi

echo '60-return-uploads-to-disk.spec.sh: all tests passed'
