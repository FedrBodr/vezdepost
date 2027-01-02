#!/usr/bin/env bash
# With OBJECT_STORAGE_TEST_ENDPOINT (a MinIO, see object.storage.minio.spec.ts)
# the trial of the keys also runs for real.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/58-configure-object-storage.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

SECRET='YCsecretFixture_0123456789abcdef'
START_ENV='JWT_SECRET=keep
OTHER=1'
ANSWERS=$'https://storage.example.test\nregion-1\nuploads-bucket\nYCaccessFixture\n'"$SECRET"$'\n'
WRITTEN="$START_ENV
OBJECT_STORAGE_ENDPOINT=https://storage.example.test
OBJECT_STORAGE_REGION=region-1
OBJECT_STORAGE_BUCKET=uploads-bucket
OBJECT_STORAGE_ACCESS_KEY=YCaccessFixture
OBJECT_STORAGE_SECRET_KEY=$SECRET
OBJECT_STORAGE_MONTHLY_READ_GB=170"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

file_mode() {
  stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1"
}

mkdir -p "$TMP_DIR/bin"
cat > "$TMP_DIR/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CASE/docker.calls"
case "$*" in
  'compose config') printf '%s\n' "${COMPOSE_CONFIG-OBJECT_STORAGE_SECRET_KEY: x}" ;;
  'exec -i -w /app postiz node '*)
    if [[ -n "${REAL_TRIAL:-}" ]]; then
      shift 5
      cd "$REPO_ROOT" && exec "$@"
    fi
    cat > "$CASE/trial.stdin"
    exit "${TRIAL_STATUS:-0}" ;;
  *OBJECT_STORAGE_BUCKET*) sed -n 's/^OBJECT_STORAGE_BUCKET=//p' "$REPO_DIR/.env" ;;
esac
exit 0
STUB
printf '#!/usr/bin/env bash\n' > "$TMP_DIR/bin/flock"
chmod +x "$TMP_DIR/bin/"*

new_case() {
  CASE="$TMP_DIR/$1"
  mkdir -p "$CASE/repo"
  printf '%s\n' "${2:-$START_ENV}" > "$CASE/repo/.env"
}

run_case() {
  : > "$CASE/docker.calls"
  rm -f "$CASE/trial.stdin"
  printf '%s' "$1" | env PATH="$TMP_DIR/bin:$PATH" CASE="$CASE" \
    REPO_ROOT="$SCRIPT_DIR/../.." REPO_DIR="$CASE/repo" \
    AUTODEPLOY_LOCK="$CASE/lock" bash "$SCRIPT" > "$CASE/output" 2>&1
}

new_case good
run_case "$ANSWERS" || fail "good answers: $(cat "$CASE/output")"
[[ "$(cat "$CASE/repo/.env")" == "$WRITTEN" ]] || fail 'the values are not written'
[[ $(file_mode "$CASE/repo/.env") == 600 ]] || fail '.env mode is not 600'
grep -q 'compose up -d --no-deps --force-recreate postiz' "$CASE/docker.calls" || fail 'postiz was not recreated'
[[ "$(sed -n 5p "$CASE/trial.stdin")" == "$SECRET" ]] || fail 'the trial gets the key through stdin'
if grep -q "$SECRET\|YCaccessFixture" "$CASE/output" "$CASE/docker.calls"; then fail 'a key was printed or is in argv'; fi

# Enter keeps what is there.
run_case $'\n\n\n\n\n' || fail "second run: $(cat "$CASE/output")"
[[ "$(cat "$CASE/repo/.env")" == "$WRITTEN" ]] || fail 'the second run changed .env'

# The files of the users stay in the old bucket, so another one is no typo fix.
if run_case $'\n\nother-bucket\n\n\n'; then fail 'another bucket accepted'; fi
grep -q CHANGE_STORAGE "$CASE/output" || fail 'does not say how to go on'
[[ "$(cat "$CASE/repo/.env")" == "$WRITTEN" ]] || fail 'another bucket was written'
CHANGE_STORAGE=1 run_case $'\n\nother-bucket\n\n\n' || fail 'CHANGE_STORAGE=1 is not enough'
grep -q '^OBJECT_STORAGE_BUCKET=other-bucket$' "$CASE/repo/.env" || fail 'the new bucket is not written'

refuse() {
  local reason=$1
  new_case "refuse-$2"
  if run_case "$3"; then fail "accepted: $reason"; fi
  [[ "$(cat "$CASE/repo/.env")" == "$START_ENV" ]] || fail "$reason changed .env"
  if grep -q 'compose up' "$CASE/docker.calls"; then fail "$reason restarted postiz"; fi
}
refuse 'no answers' none ''
refuse 'an address without https' http "${ANSWERS/https/http}"
refuse 'an address with a path' path "${ANSWERS/example.test/example.test/uploads}"
refuse 'a bucket with a space' bucket "${ANSWERS/uploads-bucket/uploads bucket}"
refuse 'a key with a quote' quote "${ANSWERS/YCsecret/YC\'secret}"
refuse 'a key with a dollar' dollar "${ANSWERS/YCsecret/YC\$secret}"
TRIAL_STATUS=1 refuse 'keys that failed the trial' trial "$ANSWERS"
COMPOSE_CONFIG='' refuse 'an old compose file' compose "$ANSWERS"

if [[ -n "${OBJECT_STORAGE_TEST_ENDPOINT:-}" ]]; then
  bucket="trial-$(date +%s)"
  (cd "$SCRIPT_DIR/../.." && AWS_ACCESS_KEY_ID=minio-user AWS_SECRET_ACCESS_KEY=minio-password \
    node -e 'const s=require("@aws-sdk/client-s3");new s.S3Client({endpoint:process.argv[1],region:"us-east-1",forcePathStyle:true}).send(new s.CreateBucketCommand({Bucket:process.argv[2]}))' \
    "$OBJECT_STORAGE_TEST_ENDPOINT" "$bucket")
  real() { printf '%s\n' "$OBJECT_STORAGE_TEST_ENDPOINT" us-east-1 "$bucket" minio-user "$1"; }
  new_case real
  REAL_TRIAL=1 ALLOW_HTTP=1 run_case "$(real minio-password)"$'\n' || fail "real trial: $(cat "$CASE/output")"
  new_case real-wrong
  if REAL_TRIAL=1 ALLOW_HTTP=1 run_case "$(real minio-password-wrong)"$'\n'; then fail 'a wrong key passed'; fi
  grep -q 'write' "$CASE/output" || fail 'does not say which step has failed'
  if grep -q 'minio-password' "$CASE/output"; then fail 'the key was printed'; fi
  echo 'the trial of the keys ran against a real storage'
fi

echo '58-configure-object-storage.spec.sh: all tests passed'
