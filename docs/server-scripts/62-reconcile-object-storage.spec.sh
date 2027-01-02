#!/usr/bin/env bash
# Runs 62-reconcile-object-storage.sh against a real S3: a MinIO in Docker,
# removed at the end. The container of the app is replaced with the node of this
# computer. Needs docker, aws and the installed dependencies of the repository.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/62-reconcile-object-storage.sh"
CASE_DIR=$(mktemp -d)
CONTAINER="reconcile-spec-$$"
trap 'docker rm -f "$CONTAINER" > /dev/null 2>&1 || true; rm -rf "$CASE_DIR"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
assert_contains() { [[ "$2" == *"$1"* ]] || fail "$3 (missing '$1' in: $2)"; }

docker run -d --rm --name "$CONTAINER" -p 127.0.0.1::9000 \
  -e MINIO_ROOT_USER=minio-user -e MINIO_ROOT_PASSWORD=minio-password \
  "${MINIO_IMAGE:-pgsty/minio:RELEASE.2026-08-04T00-00-00Z}" server /data > /dev/null
URL="http://$(docker port "$CONTAINER" 9000 | head -n 1)"
export AWS_ACCESS_KEY_ID=minio-user AWS_SECRET_ACCESS_KEY=minio-password
s3() { aws --no-cli-pager --endpoint-url "$URL" --region ru-central1 s3api "$@"; }
for _ in $(seq 1 40); do s3 list-buckets > /dev/null 2>&1 && break; sleep 0.25; done
s3 create-bucket --bucket files > /dev/null
s3 put-bucket-versioning --bucket files --versioning-configuration Status=Enabled

mkdir -p "$CASE_DIR/bin" "$CASE_DIR/repo" "$CASE_DIR/uploads" "$CASE_DIR/config"
cat > "$CASE_DIR/bin/docker" <<'STUB'
#!/usr/bin/env bash
# exec -i --env-file F -w /app postiz node ...
printf '%s\n' "$*" >> "$CASE_DIR/docker.calls"
[[ "$1 $2 $3 $5 $6 $7" == 'exec -i --env-file -w /app postiz' ]] || { echo "unexpected: $*" >&2; exit 2; }
set -a; . "$4"; set +a
shift 7
cd "$APP_DIR" && UPLOADS="$CASE_DIR/uploads" CONFIG="$CASE_DIR/config" exec "$@"
STUB
chmod +x "$CASE_DIR/bin/docker"
cat > "$CASE_DIR/repo/.env" <<ENV
JWT_SECRET=keep
OBJECT_STORAGE_ENDPOINT="$URL"
OBJECT_STORAGE_REGION=ru-central1
OBJECT_STORAGE_BUCKET=files
OBJECT_STORAGE_ACCESS_KEY=minio-user
OBJECT_STORAGE_SECRET_KEY='minio-password'
ENV

reconcile() {
  env PATH="$CASE_DIR/bin:$PATH" CASE_DIR="$CASE_DIR" APP_DIR="$SCRIPT_DIR/../.." \
    REPO_DIR="$CASE_DIR/repo" LIST="$CASE_DIR/list" DISK_FILES=3 "$@" bash "$SCRIPT" 2>&1
}
key() { printf '2027/01/%02d/%032x.jpg' "$1" "$1"; }
stored() { printf '%s' "$2" > "$CASE_DIR/body"; s3 put-object --bucket files --key "$1" --body "$CASE_DIR/body" > /dev/null; }
on_disk() { mkdir -p "$CASE_DIR/uploads/$(dirname "$1")"; printf '%s' picture > "$CASE_DIR/uploads/$1"; }
size() { s3 head-object --bucket files --key "$1" --query ContentLength --output text; }

for n in 1 2 3; do on_disk "$(key $n)"; stored "$(key $n)" picture; done
stored "$(key 4)" picture                 # deleted while the storage was not seen
stored "$(key 5)" ''                      # deleted properly
stored "large/$(key 6)" picture           # never on the disk
stored '2000/01/01/probe' picture         # a test of the keys
stored "2027/01/07/other name.jpg" picture # not ours to touch

out=$(reconcile) || fail "the plan failed: $out"
assert_contains 'заменить пустым: 1' "$out" 'counts the deleted file'
assert_contains 'с другими именами: 1' "$out" 'counts what it does not know'
[[ "$(cat "$CASE_DIR/list")" == "$(key 4)" ]] || fail 'the list has the deleted file only'
[[ "$(size "$(key 4)")" == 7 ]] || fail 'the plan must not change anything'
[[ "$out" != *minio-password* && "$(cat "$CASE_DIR/docker.calls")" != *minio-password* ]] || fail 'the key is not shown'

for refusal in moved few no-count unmounted partial; do
  case $refusal in
    moved) mkdir -p "$CASE_DIR/config/object-storage"; touch "$CASE_DIR/config/object-storage/moved-at"
      out=$(reconcile APPLY=1) && fail 'must refuse after files left the disk'; rm "$CASE_DIR/config/object-storage/moved-at" ;;
    few) out=$(reconcile APPLY=1 DISK_FILES=4) && fail 'must refuse with too few files on the disk' ;;
    no-count) out=$(reconcile APPLY=1 DISK_FILES=) && fail 'must refuse without the number of files' ;;
    unmounted) mv "$CASE_DIR/config" "$CASE_DIR/config-off"
      out=$(reconcile APPLY=1) && fail 'must refuse without the config volume'; mv "$CASE_DIR/config-off" "$CASE_DIR/config" ;;
    partial) sed -i.bak '/BUCKET/d' "$CASE_DIR/repo/.env"
      out=$(reconcile APPLY=1) && fail 'must refuse with partial settings'; mv "$CASE_DIR/repo/.env.bak" "$CASE_DIR/repo/.env" ;;
  esac
  assert_contains 'СТОП' "$out" "$refusal"
  [[ "$(size "$(key 4)")" == 7 ]] || fail "nothing is changed: $refusal"
done

out=$(reconcile APPLY=1) || fail "apply failed: $out"
[[ "$(size "$(key 4)")" == 0 ]] || fail 'the deleted file is emptied'
for kept in "$(key 1)" "$(key 2)" "$(key 3)" "large/$(key 6)" 2000/01/01/probe '2027/01/07/other name.jpg'; do
  [[ "$(size "$kept")" == 7 ]] || fail "$kept must stay"
done
assert_contains 'заменить пустым: 0' "$(reconcile)" 'nothing is left'

# 61 brings a file back to the storage only: 62 must leave it alone
export AWS_SHARED_CREDENTIALS_FILE="$CASE_DIR/credentials" AWS_CONFIG_FILE="$CASE_DIR/aws-config"
printf '[vpfiles-restore]\naws_access_key_id = minio-user\naws_secret_access_key = minio-password\n' > "$AWS_SHARED_CREDENTIALS_FILE"
env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY YC_URL="$URL" WORK=files APPLY=1 \
  bash "$SCRIPT_DIR/61-restore-object.sh" "$(key 4)" > /dev/null || fail '61 failed'
[[ "$(size "$(key 4)")" == 7 ]] || fail '61 brought the file back'
out=$(reconcile APPLY=1) || fail "the run after 61 failed: $out"
assert_contains 'заменить пустым: 0' "$out" 'a restored file is not a deleted one'
assert_contains 'возвращённых: 1' "$out" 'and it is counted'
[[ "$(size "$(key 4)")" == 7 ]] || fail 'a restored file must stay'

# not one file of the storage is on this disk: it is another disk
mv "$CASE_DIR/uploads" "$CASE_DIR/uploads-off"
mkdir -p "$CASE_DIR/uploads"; touch "$CASE_DIR/uploads/other"
out=$(reconcile APPLY=1 DISK_FILES=1) && fail 'must refuse another disk'
assert_contains 'ни одного' "$out" 'says why'
rm -r "$CASE_DIR/uploads"; mv "$CASE_DIR/uploads-off" "$CASE_DIR/uploads"

# many at once need the exact number
mkdir -p "$CASE_DIR/many"
for n in $(seq 1 51); do printf x > "$CASE_DIR/many/$(printf '%032x.png' "$n")"; done
aws --no-cli-pager --endpoint-url "$URL" --region ru-central1 s3 cp --recursive --quiet "$CASE_DIR/many" s3://files/2027/02/01/
out=$(reconcile APPLY=1) && fail 'many files need an approval'
assert_contains 'APPROVE=51' "$out" 'says what to approve'
[[ "$out" != *2027/02/01* ]] || fail 'the names are not shown'
[[ $(wc -l < "$CASE_DIR/list") -eq 51 ]] || fail 'the names are in the list'
reconcile APPLY=1 APPROVE=50 > /dev/null && fail 'another number is not an approval'
reconcile APPLY=1 APPROVE=51 > /dev/null || fail 'approved run failed'
[[ "$(size "2027/02/01/$(printf '%032x.png' 51)")" == 0 ]] || fail 'approved files are emptied'

echo '62-reconcile-object-storage.spec.sh: all tests passed'
