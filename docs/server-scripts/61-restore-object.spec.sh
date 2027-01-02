#!/usr/bin/env bash
# Runs 61-restore-object.sh against a real S3: a MinIO in Docker, removed at the
# end. Needs docker, aws and jq.
set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/61-restore-object.sh"
TMP_DIR=$(mktemp -d)
CONTAINER="restore-object-spec-$$"
trap 'docker rm -f "$CONTAINER" > /dev/null 2>&1 || true; rm -rf "$TMP_DIR"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
assert_contains() { [[ "$2" == *"$1"* ]] || fail "$3 (missing '$1' in: $2)"; }

docker run -d --rm --name "$CONTAINER" -p 127.0.0.1::9000 \
  -e MINIO_ROOT_USER=minio-user -e MINIO_ROOT_PASSWORD=minio-password \
  "${MINIO_IMAGE:-pgsty/minio:RELEASE.2026-08-04T00-00-00Z}" server /data > /dev/null
export YC_URL="http://$(docker port "$CONTAINER" 9000 | head -n 1)"
export AWS_CONFIG_FILE="$TMP_DIR/config" AWS_SHARED_CREDENTIALS_FILE="$TMP_DIR/credentials"
for profile in vpfiles-restore vpcopy-reader; do
  printf '[%s]\naws_access_key_id = minio-user\naws_secret_access_key = minio-password\n' \
    "$profile" >> "$AWS_SHARED_CREDENTIALS_FILE"
done
s3() {
  aws --profile vpfiles-restore --no-cli-pager --endpoint-url "$YC_URL" --region ru-central1 s3api "$@"
}
for _ in $(seq 1 40); do s3 list-buckets > /dev/null 2>&1 && break; sleep 0.25; done

export WORK=work-files
for bucket in work-files vezdepost-files-backups; do
  s3 create-bucket --bucket "$bucket" > /dev/null
  s3 put-bucket-versioning --bucket "$bucket" --versioning-configuration Status=Enabled
done

key() { printf '2027/01/02/%032x.jpg' "$1"; }
sha() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }
put() { # bucket key text [metadata]
  printf '%s' "$3" > "$TMP_DIR/body"
  s3 put-object --bucket "$1" --key "$2" --body "$TMP_DIR/body" --content-type image/jpeg \
    --metadata "${4:-mtime=1767340800,sha256=$(sha "$TMP_DIR/body")}" > /dev/null
}
text() { s3 get-object --bucket work-files --key "$1" "$TMP_DIR/got" > /dev/null && cat "$TMP_DIR/got"; }
meta() { s3 head-object --bucket work-files --key "$1" | jq -r ".Metadata[\"$2\"] // empty"; }
restore() { bash "$SCRIPT" "$@" 2>&1; }

# a deleted file: nothing changes without APPLY, then the last content is back
put work-files "$(key 1)" older
put work-files "$(key 1)" picture
put work-files "$(key 1)" ''
out=$(restore "$(key 1)") || fail "the plan failed: $out"
assert_contains 'прежняя версия' "$out" 'the plan names the source'
assert_contains 'APPLY=1' "$out" 'the plan says how to go on'
[[ -z "$(text "$(key 1)")" ]] || fail 'the plan must not change anything'
out=$(APPLY=1 restore "$(key 1)") || fail "restore failed: $out"
[[ "$(text "$(key 1)")" == picture ]] || fail 'the last content is back'
[[ "$(meta "$(key 1)" mtime)" == 1767340800 ]] || fail 'the time of the file is kept'
printf picture > "$TMP_DIR/picture"
[[ "$(meta "$(key 1)" sha256)" == "$(sha "$TMP_DIR/picture")" ]] || fail 'the sum is kept'
[[ "$(meta "$(key 1)" restored-at)" =~ ^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$ ]] || fail 'the file is marked as restored'
[[ "$(s3 head-object --bucket work-files --key "$(key 1)" --query ContentType --output text)" == image/jpeg ]] ||
  fail 'the type is kept'

# again: nothing to do
versions=$(s3 list-object-versions --bucket work-files --prefix "$(key 1)" --query 'length(Versions)')
out=$(APPLY=1 restore "$(key 1)") || fail 'a repeat is fine'
assert_contains 'уже на месте' "$out" 'says that it is there'
[[ "$(s3 list-object-versions --bucket work-files --prefix "$(key 1)" --query 'length(Versions)')" == "$versions" ]] ||
  fail 'a repeat writes nothing'

# a spoiled file: only with REPLACE, and a repeat does not bring the bad one back
put work-files "$(key 2)" good
put work-files "$(key 2)" spoiled
APPLY=1 restore "$(key 2)" > /dev/null || fail 'a file that is there is not a failure'
[[ "$(text "$(key 2)")" == spoiled ]] || fail 'not replaced without REPLACE'
REPLACE=1 APPLY=1 restore "$(key 2)" > /dev/null || fail 'REPLACE failed'
[[ "$(text "$(key 2)")" == good ]] || fail 'REPLACE brings the previous content'
REPLACE=1 APPLY=1 restore "$(key 2)" > /dev/null || fail 'repeated REPLACE failed'
[[ "$(text "$(key 2)")" == good ]] || fail 'a repeat must not bring the spoiled one back'

# no versions: from the copies, and only when it is allowed to pass through here
export COPY=vezdepost-files-backups
put "$COPY" "$(key 3)" 'from the copy'
out=$(APPLY=1 restore "$(key 3)") && fail 'must not download without FROM_COPY'
assert_contains 'FROM_COPY=1' "$out" 'says what is needed'
FROM_COPY=1 APPLY=1 restore "$(key 3)" > /dev/null || fail 'restore from the copy failed'
[[ "$(text "$(key 3)")" == 'from the copy' ]] || fail 'the file is back from the copy'
[[ "$(meta "$(key 3)" mtime)" == 1767340800 && -n "$(meta "$(key 3)" restored-at)" ]] ||
  fail 'the metadata of the copy is kept'

# emptied in the copy too: its previous version
put "$COPY" "$(key 4)" 'hidden copy'
put "$COPY" "$(key 4)" ''
put work-files "$(key 4)" ''
FROM_COPY=1 APPLY=1 restore "$(key 4)" > /dev/null || fail 'restore of a hidden copy failed'
[[ "$(text "$(key 4)")" == 'hidden copy' ]] || fail 'the hidden copy is back'

# a list: CRLF, an empty line, a repeat, no line break at the end; one is nowhere
put work-files "$(key 5)" five; put work-files "$(key 5)" ''
put work-files "large/$(key 6)" six; put work-files "large/$(key 6)" ''
printf '%s\r\n\n%s\n%s\nlarge/%s' "$(key 5)" "$(key 5)" "$(key 7)" "$(key 6)" > "$TMP_DIR/list"
out=$(APPLY=1 restore "$TMP_DIR/list") && fail 'a file that is nowhere is a failure'
assert_contains "нет нигде: $(key 7)" "$out" 'names the file that is nowhere'
[[ "$(text "$(key 5)")" == five && "$(text "large/$(key 6)")" == six ]] || fail 'the others are restored'

# a copy that was uploaded in parts has no MD5 in the list: its SHA-256 decides
head -c 12000000 /dev/zero > "$TMP_DIR/big"
big() { # key, sha256
  aws --profile vpfiles-restore --endpoint-url "$YC_URL" --region ru-central1 s3 cp --quiet \
    --metadata "mtime=1767340800,sha256=$2" "$TMP_DIR/big" "s3://$COPY/$1"
}
big "$(key 8)" "$(sha "$TMP_DIR/big")"
FROM_COPY=1 APPLY=1 restore "$(key 8)" > /dev/null || fail 'restore of a copy in parts failed'
[[ "$(s3 head-object --bucket work-files --key "$(key 8)" --query ContentLength --output text)" == 12000000 ]] ||
  fail 'the copy in parts is back'
big "$(key 9)" 0123
out=$(FROM_COPY=1 APPLY=1 restore "$(key 9)") && fail 'a wrong sum must be refused'
assert_contains 'сумма не сошлась' "$out" 'says why'

# a long list needs its number: it could be the list of 62 by mistake
for n in $(seq 100 150); do key "$n"; echo; done > "$TMP_DIR/list"
put work-files "$(key 100)" many; put work-files "$(key 100)" ''
out=$(APPLY=1 restore "$TMP_DIR/list") && fail 'a long list needs an approval'
assert_contains 'APPROVE=51' "$out" 'says what to approve'
[[ -z "$(text "$(key 100)")" ]] || fail 'nothing is restored without it'
APPROVE=51 APPLY=1 restore "$TMP_DIR/list" > /dev/null && fail 'the others are nowhere'
[[ "$(text "$(key 100)")" == many ]] || fail 'restored with the approval'

# refuses before anything is done
for bad in '../etc/passwd' '2000/01/01/00000000000000000000000000000000.jpg' '2027/01/02/a b.jpg'; do
  printf '%s\n%s\n' "$(key 5)" "$bad" > "$TMP_DIR/list"
  APPLY=1 restore "$TMP_DIR/list" > /dev/null && fail "must refuse $bad"
done
: > "$TMP_DIR/list"
restore "$TMP_DIR/list" > /dev/null && fail 'an empty list is a mistake'
COPY=work-files restore "$(key 1)" > /dev/null && fail 'the two buckets must differ'
WORK=vezdepost-files-backups COPY='' restore "$(key 1)" > /dev/null && fail 'must not write to the copies'
WORK=no-such-bucket restore "$(key 1)" > /dev/null && fail 'no access is a failure'

echo '61-restore-object.spec.sh: all tests passed'
