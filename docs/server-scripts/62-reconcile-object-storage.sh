#!/usr/bin/env bash
# After a rollback in which the app did not see the object storage (an older
# image, or OBJECT_STORAGE_* taken out of .env): what was deleted in the meantime
# left the disk only. Finds such files and replaces them with empty ones, as the
# app itself deletes.
#
# Run it on the server BEFORE the app sees the storage again: put the five
# variables back to .env, do not recreate the container yet, then
#   DISK_FILES=<files at the last count> bash 62-reconcile-object-storage.sh
#   APPLY=1 DISK_FILES=... bash 62-reconcile-object-storage.sh
# The first run changes nothing and saves the list to $LIST.
#
# Only for the time when nothing leaves the disk. Once files were moved, a file
# that is not on the disk means nothing, and the script refuses.
set -euo pipefail

REPO_DIR=${REPO_DIR:-/root/postiz-app}
ENV_FILE=${ENV_FILE:-$REPO_DIR/.env}
LIST=${LIST:-/root/object-storage-reconcile.txt}

die() { echo "СТОП: $*" >&2; exit 1; }
[[ "${DISK_FILES:-}" =~ ^[1-9][0-9]*$ ]] || die 'нужен DISK_FILES: сколько файлов было на диске при последнем замере'

umask 077
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT
for name in ENDPOINT REGION BUCKET ACCESS_KEY SECRET_KEY; do
  value=$(grep -E "^OBJECT_STORAGE_$name=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d "\"' \r") || true
  [[ -n "$value" ]] || die "в $ENV_FILE нет OBJECT_STORAGE_$name"
  printf 'OBJECT_STORAGE_%s=%s\n' "$name" "$value"
done > "$TMP_DIR/env"
printf '%s\n' "DISK_FILES=$DISK_FILES" "APPLY=${APPLY:-}" "APPROVE=${APPROVE:-}" >> "$TMP_DIR/env"

failed=0
# The container has the volumes, node and the S3 client
docker exec -i --env-file "$TMP_DIR/env" -w /app postiz node --input-type=module - \
  > "$TMP_DIR/out" <<'NODE' || failed=1
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import s3 from '@aws-sdk/client-s3';

const { env } = process;
const uploads = env.UPLOADS || '/uploads';
const config = env.CONFIG || '/config';
const stop = (reason) => {
  console.log(`СТОП: ${reason}. Ничего не изменено`);
  process.exit(1);
};
const moved = () => existsSync(join(config, 'object-storage/moved-at'));
const onDisk = (key) => {
  try {
    lstatSync(join(uploads, key));
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
};

if (!existsSync(config)) stop('том /config не подключён');
if (moved()) stop('файлы уже уходили с диска (moved-at), отсутствие на диске ничего не значит');
const files = existsSync(uploads)
  ? readdirSync(uploads, { recursive: true, withFileTypes: true }).filter((file) => file.isFile()).length
  : 0;
if (files < Number(env.DISK_FILES)) {
  stop(`на диске ${files} файлов, а было ${env.DISK_FILES}: том не подключён или пуст`);
}

const Bucket = env.OBJECT_STORAGE_BUCKET;
const client = new s3.S3Client({
  endpoint: env.OBJECT_STORAGE_ENDPOINT,
  region: env.OBJECT_STORAGE_REGION,
  credentials: {
    accessKeyId: env.OBJECT_STORAGE_ACCESS_KEY,
    secretAccessKey: env.OBJECT_STORAGE_SECRET_KEY,
  },
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
});

try {
  const isRestored = async (Key) => {
    const { Metadata } = await client.send(new s3.HeadObjectCommand({ Bucket, Key }));
    return !!Metadata?.['restored-at'];
  };
  // large/ never was on the disk, 2000/01/01/ holds tests of the keys
  const ours = /^(?!2000\/01\/01\/)20\d{2}\/\d{2}\/\d{2}\/[\da-f]{32,64}\.[a-z\d]{3,4}$/;
  let stored = 0;
  let other = 0;
  let restored = 0;
  const missing = [];
  let ContinuationToken;
  do {
    const page = await client.send(new s3.ListObjectsV2Command({ Bucket, ContinuationToken }));
    for (const { Key, Size } of page.Contents || []) {
      if (!Size || /^(large|2000\/01\/01)\//.test(Key)) continue;
      if (!ours.test(Key)) {
        other++;
        continue;
      }
      stored++;
      if (onDisk(Key)) continue;
      // brought back by 61-restore-object.sh, which writes to the storage only
      if (await isRestored(Key)) restored++;
      else missing.push(Key);
    }
    ContinuationToken = page.NextContinuationToken;
  } while (ContinuationToken);

  console.log(`на диске файлов: ${files}, в хранилище: ${stored}, с другими именами: ${other}`);
  console.log(`заменить пустым: ${missing.length}`);
  if (restored) console.log(`возвращённых: ${restored}, их не трогаем`);
  for (const key of missing) console.log(`> ${key}`);
  if (stored && missing.length + restored === stored) {
    stop('на диске нет ни одного файла из хранилища, это другой диск');
  }
  if (env.APPLY === '1' && missing.length) {
    if (missing.length > 50 && missing.length > stored * 0.02 && env.APPROVE !== String(missing.length)) {
      stop(`слишком много. Сверьте список, затем APPROVE=${missing.length}`);
    }
    let done = 0;
    for (const Key of missing) {
      if (moved()) {
        console.log(`СТОП: файлы начали уходить с диска, заменено ${done}`);
        process.exit(1);
      }
      if (onDisk(Key) || (await isRestored(Key))) continue;
      await client.send(new s3.PutObjectCommand({ Bucket, Key, Body: '', ContentLength: 0 }));
      const { ContentLength } = await client.send(new s3.HeadObjectCommand({ Bucket, Key }));
      if (ContentLength) throw new Error(`объект не стал пустым, заменено ${done}`);
      done++;
    }
    console.log(`заменено: ${done}`);
  }
} catch (error) {
  // the original error carries the signed request
  console.log(`СТОП: хранилище отказало: ${error.$metadata?.httpStatusCode || ''} ${error.name}. Повторите, сделанное не пропадёт`);
  process.exit(1);
}
NODE

# the names are links that open the files, so they go to a file, not to the screen
sed -n 's/^> //p' "$TMP_DIR/out" > "$LIST"
grep -v '^> ' "$TMP_DIR/out" || true
[[ $failed -eq 0 ]] || exit 1
if [[ "${APPLY:-}" == 1 ]]; then
  echo 'теперь можно пересоздать контейнер с переменными'
else
  echo "ничего не изменено. Список: $LIST. Сделать: APPLY=1"
fi
