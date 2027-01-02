#!/usr/bin/env bash
# Brings back uploads that were deleted or spoiled in the object storage.
#
#   WORK=<bucket> bash 61-restore-object.sh <path or file with paths>     the plan
#   APPLY=1 WORK=<bucket> bash 61-restore-object.sh <path or file>        does it
#
# A path is the part of the link after /uploads/: 2027/01/02/<name>.jpg
#
# The previous content is taken from the older versions of the same bucket, the
# storage copies it by itself. When there is none:
#   COPY=<bucket with the copies> FROM_COPY=1
# takes the file from the copies. It then passes through this computer, so run it
# on a machine in Russia only.
# REPLACE=1 also replaces a file that is there, when its content is spoiled. It
# takes the newest version before the current one, so a healthy file would go back
# to an older content: list the spoiled files only. A file that was restored once is
# not replaced again.
# More than 50 files need APPROVE=<their number>.
#
# Runs on the owner's computer, never on the server: the keys are the profiles
# vpfiles-restore and vpcopy-reader of the aws command. Needs aws and jq.
# Nothing is written to the disk of the server: the links open from the storage.
set -euo pipefail

die() { echo "СТОП: $*" >&2; exit 1; }
[[ -n "${1:-}" ]] || die 'укажите путь файла или список путей'
WORK=${WORK:?имя рабочего бакета}
COPY=${COPY:-}
URL=${YC_URL:-https://storage.yandexcloud.net}
case "$WORK" in *-backups*) die "$WORK — бакет копий, в него не пишем" ;; esac
[[ "$COPY" != "$WORK" ]] || die 'рабочий бакет и бакет копий совпали'
command -v aws > /dev/null && command -v jq > /dev/null || die 'нужны команды aws и jq'

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT
if [[ -f "$1" ]]; then cat "$1"; else printf '%s\n' "$1"; fi |
  tr -d '\r' | awk 'NF && !seen[$0]++' > "$TMP_DIR/list"
[[ -s "$TMP_DIR/list" ]] || die 'список пуст'
if grep -nvE '^(large/)?20[0-9]{2}/[0-9]{2}/[0-9]{2}/[0-9a-f]{32,64}\.[a-z0-9]{3,4}$' "$TMP_DIR/list" ||
  grep -n '^2000/' "$TMP_DIR/list"; then
  die 'это не пути загруженных файлов, ничего не сделано'
fi

count=$(grep -c '' "$TMP_DIR/list")
if [[ "${APPLY:-}" == 1 && $count -gt 50 && "${APPROVE:-}" != "$count" ]]; then
  die "в списке $count файлов. Проверьте, что это список на возврат, а не на удаление, затем APPROVE=$count"
fi

s3() { # profile, then the arguments
  local profile=$1
  shift
  aws --profile "$profile" --no-cli-pager --endpoint-url "$URL" --region ru-central1 --output json s3api "$@"
}
work() { s3 vpfiles-restore "$@"; }
copies() { s3 vpcopy-reader "$@"; }

work list-object-versions --bucket "$WORK" --max-items 1 > /dev/null || die "нет доступа к $WORK, ничего не сделано"
[[ -z "$COPY" ]] || copies list-object-versions --bucket "$COPY" --max-items 1 > /dev/null ||
  die "нет доступа к $COPY, ничего не сделано"

# "<version> <size> <etag>" of the newest version with content, none if there is none
newest() { # file with the versions, key, the condition
  jq -r --arg key "$2" "[.Versions[]? | select(.Key == \$key and .Size > 0 and $3)][0]
    | select(. != null) | \"\(.VersionId) \(.Size) \(.ETag | gsub(\"\\\"\"; \"\"))\"" "$1"
}
# the metadata stays as it was, with the mark that the file was restored: without
# it the file would be taken for a deleted one
restored_metadata() {
  jq -c --arg now "$(date -u +%FT%TZ)" '(.Metadata // {}) + {"restored-at": $now}' "$1"
}

restored=0 there=0 planned=0 failed=0
while IFS= read -r key <&3; do
  work list-object-versions --bucket "$WORK" --prefix "$key" > "$TMP_DIR/versions"
  current=$(newest "$TMP_DIR/versions" "$key" .IsLatest)
  if [[ -n "$current" ]]; then
    work head-object --bucket "$WORK" --key "$key" > "$TMP_DIR/head"
    if [[ "${REPLACE:-}" != 1 ]] || jq -e '.Metadata["restored-at"]' "$TMP_DIR/head" > /dev/null; then
      echo "уже на месте: $key"
      there=$((there + 1))
      continue
    fi
  fi

  found=$(newest "$TMP_DIR/versions" "$key" '(.IsLatest | not)')
  from='прежняя версия'
  if [[ -z "$found" && -n "$COPY" ]]; then
    copies list-object-versions --bucket "$COPY" --prefix "$key" > "$TMP_DIR/versions"
    found=$(newest "$TMP_DIR/versions" "$key" true)
    from='файл из копии'
  fi
  if [[ -z "$found" ]]; then
    echo "нет нигде: $key$([[ -n "$COPY" ]] || echo ' (копии не проверены, нужен COPY)')"
    failed=$((failed + 1))
    continue
  fi
  read -r version size etag <<< "$found"
  if [[ "${APPLY:-}" != 1 ]]; then
    echo "$from, $size байт: $key"
    planned=$((planned + 1))
    continue
  fi

  if [[ "$from" == 'прежняя версия' ]]; then
    work head-object --bucket "$WORK" --key "$key" --version-id "$version" > "$TMP_DIR/head"
    work copy-object --bucket "$WORK" --key "$key" \
      --copy-source "$WORK/$key?versionId=$version" --metadata-directive REPLACE \
      --metadata "$(restored_metadata "$TMP_DIR/head")" \
      --content-type "$(jq -r '.ContentType // "application/octet-stream"' "$TMP_DIR/head")" > /dev/null
  else
    if [[ "${FROM_COPY:-}" != 1 ]]; then
      echo "есть только в копии: $key. Он пройдёт через этот компьютер: если компьютер в России, добавьте FROM_COPY=1"
      failed=$((failed + 1))
      continue
    fi
    copies get-object --bucket "$COPY" --key "$key" --version-id "$version" "$TMP_DIR/body" > "$TMP_DIR/head"
    # the ETag of a file that was uploaded in parts is not its MD5
    expected=$(jq -r '.Metadata.sha256 // empty' "$TMP_DIR/head")
    if [[ -n "$expected" ]]; then
      sum=$(openssl dgst -sha256 -r "$TMP_DIR/body" | cut -d' ' -f1)
    else
      expected=$etag
      sum=$(openssl md5 -r "$TMP_DIR/body" | cut -d' ' -f1)
    fi
    if [[ "$sum" != "$expected" ]]; then
      echo "сумма не сошлась со списком копий: $key"
      failed=$((failed + 1))
      rm -f "$TMP_DIR/body"
      continue
    fi
    work put-object --bucket "$WORK" --key "$key" --body "$TMP_DIR/body" \
      --content-md5 "$(openssl md5 -binary "$TMP_DIR/body" | base64)" \
      --metadata "$(restored_metadata "$TMP_DIR/head")" \
      --content-type "$(jq -r '.ContentType // "application/octet-stream"' "$TMP_DIR/head")" > /dev/null
    rm -f "$TMP_DIR/body"
  fi

  # the storage is asked again before anything is reported as done
  work head-object --bucket "$WORK" --key "$key" > "$TMP_DIR/head"
  if jq -e --argjson size "$size" '.ContentLength == $size and .Metadata["restored-at"]' "$TMP_DIR/head" > /dev/null; then
    echo "возвращён ($from): $key"
    restored=$((restored + 1))
  else
    echo "не сошлось после записи: $key"
    failed=$((failed + 1))
  fi
done 3< "$TMP_DIR/list"

if [[ "${APPLY:-}" == 1 ]]; then
  echo "возвращено $restored, уже на месте $there, не вышло $failed"
else
  echo "вернём $planned, уже на месте $there, нет источника $failed. Ничего не изменено, сделать: APPLY=1"
fi
[[ $failed -eq 0 ]]
