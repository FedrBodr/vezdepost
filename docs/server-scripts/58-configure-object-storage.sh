#!/usr/bin/env bash
# Connect an S3 storage as the second place for the uploads of Vezdepost
# production: asks for the five values, tries the keys on a small file and only
# then writes OBJECT_STORAGE_* to .env and recreates postiz. Nothing is copied
# until 59-object-storage-mode.sh turns the transfer on.
#
# The trial runs inside the postiz container, from the same address as the app:
# write a file into the folder 2000/01/01 (no user has files of that day), read
# it, write it once more and be refused, open it without a key and be refused,
# replace it with an empty one. The key cannot delete, so the empty file stays.
#
# Idempotent: Enter keeps the value that is already in .env. The keys are read
# without echo, never printed and never passed on a command line.
# Another endpoint or bucket is refused without CHANGE_STORAGE=1: the files that
# are only in the old one would stop opening.
# Do not remove the values while the bucket has files of the users.
# Run from the operator machine, not at a busy publishing hour:
#   scp -q -o BatchMode=yes -o ConnectTimeout=10 docs/server-scripts/58-configure-object-storage.sh vezdepost:/tmp/vezdepost-object-storage.sh
#   ssh -tt -o BatchMode=yes -o ConnectTimeout=10 vezdepost \
#     'status=0; bash /tmp/vezdepost-object-storage.sh || status=$?; rm -f /tmp/vezdepost-object-storage.sh; exit "$status"'
set -euo pipefail

REPO_DIR=${REPO_DIR:-/root/postiz-app}
ENV_FILE="$REPO_DIR/.env"
AUTODEPLOY_LOCK=${AUTODEPLOY_LOCK:-/var/lock/vezdepost-autodeploy.lock}
MONTHLY_READ_GB=${MONTHLY_READ_GB:-170}

[[ -f "$ENV_FILE" ]] || {
  echo 'Production .env file not found' >&2
  exit 1
}
cd "$REPO_DIR"

exec 9> "$AUTODEPLOY_LOCK"
flock -n 9 || {
  echo 'Another Vezdepost deployment is already running' >&2
  exit 3
}

compose_config=$(docker compose config)
if [[ "$compose_config" != *OBJECT_STORAGE_SECRET_KEY* ]]; then
  echo 'The deployed compose file does not pass OBJECT_STORAGE_* yet; wait for the autodeploy' >&2
  exit 1
fi
unset compose_config

current() {
  grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true
}

# ask <variable> <prompt> <pattern> [secret]: the answer goes to $answer
ask() {
  local now
  now=$(current "$1")
  printf '%s%s: ' "$2" "${now:+ (Enter keeps the current one)}"
  answer=''
  if [[ -n "${4:-}" ]]; then
    IFS= read -r -s answer || true
    printf '\n'
  else
    IFS= read -r answer || true
  fi
  answer=${answer:-$now}
  if [[ ! "$answer" =~ $3 ]]; then
    echo "Invalid value of $1; nothing was changed" >&2
    exit 2
  fi
}

# without encryption only to this very machine, for the spec
address='^(https://[A-Za-z0-9.-]+|http://127\.0\.0\.1)(:[0-9]+)?$'
ask OBJECT_STORAGE_ENDPOINT 'Address of the storage, for example https://storage.yandexcloud.net' "$address"
endpoint=$answer
ask OBJECT_STORAGE_REGION 'Region, for example ru-central1' '^[A-Za-z0-9-]+$'
region=$answer
ask OBJECT_STORAGE_BUCKET 'Bucket' '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'
bucket=$answer
ask OBJECT_STORAGE_ACCESS_KEY 'Key identifier (not shown)' '^[A-Za-z0-9_-]+$' secret
access_key=$answer
ask OBJECT_STORAGE_SECRET_KEY 'Secret key (not shown)' '^[A-Za-z0-9_+/=-]{8,}$' secret
secret_key=$answer
unset answer

old_endpoint=$(current OBJECT_STORAGE_ENDPOINT)
old_bucket=$(current OBJECT_STORAGE_BUCKET)
if [[ -n "$old_bucket" && "$old_endpoint $old_bucket" != "$endpoint $bucket" && "${CHANGE_STORAGE:-0}" != 1 ]]; then
  echo 'This is another storage: the files that are only in the old one would stop opening.' >&2
  echo 'Copy them first, then repeat with CHANGE_STORAGE=1; nothing was changed' >&2
  exit 1
fi

# The keys come through stdin. An error is reported by its step and its code:
# the error itself carries the signed request.
# shellcheck disable=SC2016
trial='
const { randomBytes } = require("node:crypto");
const s3 = require("@aws-sdk/client-s3");
const [endpoint, region, Bucket, accessKeyId, secretAccessKey] =
  require("node:fs").readFileSync(0, "utf8").split("\n");
const client = new s3.S3Client({
  endpoint, region, credentials: { accessKeyId, secretAccessKey },
  forcePathStyle: true, maxAttempts: 2,
  requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
  requestHandler: { connectionTimeout: 5000, requestTimeout: 20000 },
});
const Key = `2000/01/01/${randomBytes(16).toString("hex")}.jpg`;
const body = `trial ${Key}`;
const write = () => client.send(new s3.PutObjectCommand({ Bucket, Key, Body: body, IfNoneMatch: "*" }));
const read = async () =>
  (await client.send(new s3.GetObjectCommand({ Bucket, Key }))).Body.transformToString();
const expect = (fine, problem) => { if (!fine) throw new Error(problem); };
const steps = {
  "write a file": write,
  "read it": async () => expect((await read()) === body, "the content is not the same"),
  "be refused to write it again": async () => {
    const status = await write().then(() => 200, (error) => error.$metadata?.httpStatusCode);
    expect(status === 412, `expected 412, got ${status}`);
  },
  "be refused without a key": async () => {
    const { status } = await fetch(`${endpoint}/${Bucket}/${Key}`, { signal: AbortSignal.timeout(20000) });
    expect(status === 403 || status === 401, `expected 403, got ${status}: the file is open to everybody`);
  },
  "list the folder": async () => {
    const list = await client.send(new s3.ListObjectsV2Command({ Bucket, Prefix: Key }));
    expect(list.KeyCount === 1, "the file is not in the list");
  },
  "replace it with an empty one": () =>
    client.send(new s3.PutObjectCommand({ Bucket, Key, Body: "", ContentLength: 0 })),
  "read the empty one": async () => expect((await read()) === "", "the old content is still there"),
};
(async () => {
  for (const [name, step] of Object.entries(steps)) {
    try {
      await step();
      console.log(`  ok: ${name}`);
    } catch (error) {
      const code = error.$metadata?.httpStatusCode;
      console.log(`  FAILED: ${name}: ${code ? `${code} ${error.name}` : error.code || error.message}`);
      // leave no content behind, if the key can do that much
      await client.send(new s3.PutObjectCommand({ Bucket, Key, Body: "", ContentLength: 0 })).catch(() => {});
      process.exit(1);
    }
  }
})();
'
echo 'Trying the keys:'
if ! printf '%s\n' "$endpoint" "$region" "$bucket" "$access_key" "$secret_key" |
  docker exec -i -w /app postiz node -e "$trial"; then
  echo 'The storage did not pass the trial; nothing was changed' >&2
  exit 4
fi

umask 077
backup="$ENV_FILE.bak-object-storage-$(date -u +%Y%m%dT%H%M%SZ)"
if ! cp -p "$ENV_FILE" "$backup"; then
  rm -f "$backup"
  echo 'Could not keep a copy of .env; nothing was changed' >&2
  exit 1
fi
chmod 600 "$backup"
# an old copy holds an old key: the last three are enough
find "$REPO_DIR" -maxdepth 1 -name '.env.bak-object-storage-*' | sort -r | tail -n +4 |
  while IFS= read -r old; do rm -f "$old"; done
temp_file=$(mktemp "$REPO_DIR/.env.object-storage.XXXXXX")
trap 'rm -f "$temp_file"' EXIT

# 1 only means that no other lines are left
grep -vE '^OBJECT_STORAGE_(ENDPOINT|REGION|BUCKET|ACCESS_KEY|SECRET_KEY|MONTHLY_READ_GB)=' \
  "$ENV_FILE" > "$temp_file" || [[ $? -eq 1 ]] || {
  echo 'Could not write the new .env; nothing was changed' >&2
  exit 1
}
{
  printf 'OBJECT_STORAGE_ENDPOINT=%s\n' "$endpoint"
  printf 'OBJECT_STORAGE_REGION=%s\n' "$region"
  printf 'OBJECT_STORAGE_BUCKET=%s\n' "$bucket"
  printf 'OBJECT_STORAGE_ACCESS_KEY=%s\n' "$access_key"
  printf 'OBJECT_STORAGE_SECRET_KEY=%s\n' "$secret_key"
  printf 'OBJECT_STORAGE_MONTHLY_READ_GB=%s\n' "$MONTHLY_READ_GB"
} >> "$temp_file"
unset access_key secret_key
chmod 600 "$temp_file"
mv "$temp_file" "$ENV_FILE"
trap 'echo "The values are already in .env, but postiz may still run without them; run this script again" >&2' EXIT

docker compose config -q
docker compose up -d --no-deps --force-recreate postiz > /dev/null

# shellcheck disable=SC2016
in_container=$(docker exec postiz sh -c 'printf %s "$OBJECT_STORAGE_BUCKET"' < /dev/null)
if [[ "$in_container" != "$bucket" ]]; then
  echo 'The postiz container did not get the new values' >&2
  exit 4
fi
trap - EXIT

echo "The uploads are also looked for in the bucket $bucket; previous .env kept as ${backup##*/}"
echo 'Nothing is copied yet: 59-object-storage-mode.sh turns the transfer on'
