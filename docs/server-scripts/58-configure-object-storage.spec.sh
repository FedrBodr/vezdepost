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
refuse 'a name that only begins as this machine' local "${ANSWERS/https:\/\/storage.example.test/http://127.0.0.1.example.test}"

# Every run keeps its own copy of the previous .env.
new_case copies
run_case "$ANSWERS" || fail 'first run'
sleep 1
run_case $'\n\n\n\n\n' || fail 'second run'
copies=("$CASE/repo"/.env.bak-object-storage-*)
[[ ${#copies[@]} == 2 && "$(cat "${copies[0]}")" == "$START_ENV" && "$(cat "${copies[1]}")" == "$WRITTEN" ]] ||
  fail "the copies of .env: ${copies[*]}"
[[ $(file_mode "${copies[0]}") == 600 ]] || fail 'the copy of .env is not 600'

# Old copies hold old keys: three are enough, and only our own are removed.
touch "$CASE/repo/.env.bak-youtube-orgs"
for name in 20260101T000000Z 20260102T000000Z 20260103T000000Z; do
  echo "$name" > "$CASE/repo/.env.bak-object-storage-$name"
done
sleep 1
run_case $'\n\n\n\n\n' || fail 'third run'
copies=("$CASE/repo"/.env.bak-object-storage-*)
[[ ${#copies[@]} == 3 && "$(cat "${copies[0]}")" == "$START_ENV" ]] || fail "the last three copies must stay: ${copies[*]}"
[[ -f "$CASE/repo/.env.bak-youtube-orgs" ]] || fail 'a copy of another script was removed'

# No space for the copy: nothing is changed and no half of it is left.
new_case full
cat > "$TMP_DIR/bin/cp" <<'STUB'
#!/usr/bin/env bash
printf 'half' > "${@: -1}"
exit 1
STUB
chmod +x "$TMP_DIR/bin/cp"
if run_case "$ANSWERS"; then fail 'a failed copy of .env looks like a success'; fi
rm "$TMP_DIR/bin/cp"
[[ "$(cat "$CASE/repo/.env")" == "$START_ENV" ]] || fail 'a failed copy changed .env'
[[ -z "$(find "$CASE/repo" -name '.env.*')" ]] || fail 'a half of the copy is left'

if [[ -n "${OBJECT_STORAGE_TEST_ENDPOINT:-}" ]]; then
  bucket="trial-$(date +%s)"
  (cd "$SCRIPT_DIR/../.." && AWS_ACCESS_KEY_ID=minio-user AWS_SECRET_ACCESS_KEY=minio-password \
    node -e 'const s=require("@aws-sdk/client-s3");new s.S3Client({endpoint:process.argv[1],region:"us-east-1",forcePathStyle:true}).send(new s.CreateBucketCommand({Bucket:process.argv[2]}))' \
    "$OBJECT_STORAGE_TEST_ENDPOINT" "$bucket")
  real() { printf '%s\n' "$OBJECT_STORAGE_TEST_ENDPOINT" us-east-1 "$bucket" minio-user "$1"; }
  new_case real
  REAL_TRIAL=1 run_case "$(real minio-password)"$'\n' || fail "real trial: $(cat "$CASE/output")"
  new_case real-wrong
  if REAL_TRIAL=1 run_case "$(real minio-password-wrong)"$'\n'; then fail 'a wrong key passed'; fi
  grep -q 'write' "$CASE/output" || fail 'does not say which step has failed'
  if grep -q 'minio-password' "$CASE/output"; then fail 'the key was printed'; fi
  # a bucket that is open to everybody: refused, and the trial file is emptied
  s3() {
    (cd "$SCRIPT_DIR/../.." && AWS_ACCESS_KEY_ID=minio-user AWS_SECRET_ACCESS_KEY=minio-password node -e '
      const s = require("@aws-sdk/client-s3");
      const c = new s.S3Client({ endpoint: process.argv[1], region: "us-east-1", forcePathStyle: true });
      const Bucket = process.argv[2];
      (async () => {
        if (process.argv[3] === "open") await c.send(new s.PutBucketPolicyCommand({ Bucket, Policy: JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: "*", Action: "s3:GetObject", Resource: `arn:aws:s3:::${Bucket}/*` }] }) }));
        else console.log((await c.send(new s.ListObjectsV2Command({ Bucket }))).Contents.filter((o) => o.Size).length);
      })();' "$OBJECT_STORAGE_TEST_ENDPOINT" "$bucket" "$1")
  }
  s3 open
  new_case real-open
  if REAL_TRIAL=1 run_case "$(real minio-password)"$'\n'; then fail 'an open bucket passed'; fi
  grep -q 'open to everybody' "$CASE/output" || fail "no reason: $(cat "$CASE/output")"
  [[ "$(s3 count)" == 0 ]] || fail 'a trial file with a content is left'
  echo 'the trial of the keys ran against a real storage'
fi

echo '58-configure-object-storage.spec.sh: all tests passed'
