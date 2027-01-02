#!/usr/bin/env bash
# The transfer of the uploads from the disk to the object storage: shows its
# state and changes its mode. Works within seconds, without a deploy.
#
#   59-object-storage-mode.sh status
#   59-object-storage-mode.sh off
#   59-object-storage-mode.sh copy [2026-08-14 | older-than=30]
#       copies to the storage, removes nothing from the disk
#   59-object-storage-mode.sh move [2026-08-14 | older-than=30]
#       copies everything; of the files that fit the second word it removes from
#       the disk those that were read from the storage and are the same
#   59-object-storage-mode.sh stop-workflow
#       before an image that does not know the transfer: off, then ends its
#       process in Temporal. The next start of the orchestrator begins it again
#
# Shows the numbers and changes nothing; set APPLY=1 after reading them.
# "move" is refused without copy-synced.json: the mark that the bucket was
# copied and checked not more than three days ago. The transfer checks the same
# mark before every pass, see object.storage.transfer.ts.
# Run from the operator machine:
#   ssh vezdepost 'bash -s -- status' < docs/server-scripts/59-object-storage-mode.sh
#   ssh vezdepost 'APPLY=1 bash -s -- copy 2026-08-14' < docs/server-scripts/59-object-storage-mode.sh
set -euo pipefail

CONFIG_DIR=${CONFIG_DIR:-/config/object-storage}
UPLOADS_DIR=${UPLOADS_DIR:-/uploads}
APPLY=${APPLY:-0}

usage() {
  echo 'Usage: 59-object-storage-mode.sh status | off | copy [<day> | older-than=<days>] | move [<day> | older-than=<days>] | stop-workflow' >&2
  exit 2
}

[[ $# -ge 1 && $# -le 2 ]] || usage
mode=$1
scope=${2:-}
case "$mode" in
  copy | move)
    [[ -z "$scope" || "$scope" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ || "$scope" =~ ^older-than=[1-9][0-9]{0,4}$ ]] || usage ;;
  status | off | stop-workflow)
    [[ -z "$scope" ]] || usage ;;
  *) usage ;;
esac

# shellcheck disable=SC2016
show='
const fs = require("node:fs");
const { join } = require("node:path");
const [config, uploads, mode, scope] = process.argv.slice(1);
const read = (name) => { try { return fs.readFileSync(join(config, name), "utf8"); } catch { return ""; } };

console.log(`mode: ${read("mode").trim().replace("\n", ", only ") || "none, the transfer is off"}`);
try {
  const status = JSON.parse(read("status.json"));
  const full = status.full;
  console.log(`last pass: ${status.passAt}, in the mode ${status.mode}`);
  console.log(`waiting: ${status.waiting}, not looked at yet: ${status.unchecked}, all days checked at: ${full?.finishedAt || "not yet"}`);
  console.log(`different from the storage: ${status.mismatched}, removed by half: ${status.halfRemoved}, unknown: ${status.unknown}`);
  if (status.bucket) console.log(`in the storage: ${status.bucket.files} files, ${status.bucket.bytes} bytes, large/: ${status.bucket.largeBytes} bytes, at ${status.bucket.at}`);
  for (const text of Object.values(status.alerts || {})) console.log(`! ${text}`);
} catch {
  console.log("there has been no pass yet");
}

const day = /^\d/.test(scope) && scope.replaceAll("-", "/");
const age = +(/^older-than=(\d+)$/.exec(scope) || [])[1] || 0;
if (["copy", "move"].includes(mode)) {
  const list = (path) => { try { return fs.readdirSync(path, { withFileTypes: true }); } catch { return []; } };
  let files = 0, bytes = 0;
  const walk = (path, depth) => {
    for (const entry of list(join(uploads, path))) {
      const name = path ? `${path}/${entry.name}` : entry.name;
      if (depth < 3) {
        if (entry.isDirectory() && /^\d+$/.test(entry.name) && name !== "2000/01/01") walk(name, depth + 1);
      } else if (entry.isFile() && (!day || path === day)) {
        const { size, mtimeMs } = fs.lstatSync(join(uploads, name));
        if (Date.now() - mtimeMs >= age * 864e5) { files++; bytes += size; }
      }
    }
  };
  walk("", 0);
  console.log(`on the disk${scope ? `, ${scope}` : ""}: ${files} files, ${bytes} bytes`);
}

if (mode === "move") {
  const refuse = (reason) => {
    console.log(`"move" is refused, copy-synced.json: ${reason}`);
    process.exit(5);
  };
  let mark;
  try { mark = JSON.parse(read("copy-synced.json")); } catch { refuse("it is missing or damaged"); }
  const at = Date.parse(mark?.startedAt);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(mark?.startedAt) || !at) refuse("startedAt is not a time in UTC");
  if (![mark.files, mark.bytes].every((count) => Number.isSafeInteger(count) && count > 0)) refuse("files and bytes must be numbers above zero");
  if (at > Date.now()) refuse("startedAt is in the future");
  if (Date.now() - at > 3 * 864e5) refuse("the copy is older than three days");
  let status;
  try { status = JSON.parse(read("status.json")); } catch {}
  const limit = new Date(Date.now() - age * 864e5).toISOString().slice(0, 10).replaceAll("-", "/");
  const days = Object.entries(status?.folders || {}).filter(([name]) => day ? name === day : !age || name <= limit);
  const sum = (count) => days.reduce((all, [, report]) => all + (count(report) || 0), 0);
  console.log(status
    ? `would leave the disk: ${sum((r) => r.erasable?.files)} files, ${sum((r) => r.erasable?.bytes)} bytes; kept for the posts of the queue: ${sum((r) => r.held)}. Counted at ${status.passAt}, each one is checked again before it goes`
    : "would leave the disk: not counted yet, there has been no pass");
  console.log(`the copy of the bucket: ${mark.files} files, ${mark.bytes} bytes, started at ${mark.startedAt}`);
}
'
docker exec postiz node -e "$show" "$CONFIG_DIR" "$UPLOADS_DIR" "$mode" "$scope" < /dev/null

[[ "$mode" != status ]] || exit 0
if [[ "$APPLY" != 1 ]]; then
  echo "Nothing was changed. Repeat with APPLY=1 for: $*"
  exit 0
fi

new_mode=$mode
[[ "$mode" != stop-workflow ]] || new_mode='off'
# The transfer reads the file before every upload: it must never see a half
# shellcheck disable=SC2016
printf '%s\n' "$new_mode" ${scope:+"$scope"} | docker exec -i postiz sh -c \
  'mkdir -p "$1" && new=$(mktemp "$1/.mode.XXXXXX") && cat > "$new" && chmod 644 "$new" && mv "$new" "$1/mode"' sh "$CONFIG_DIR"
echo "The mode is now: $new_mode${scope:+, only $scope}"

if [[ "$mode" == stop-workflow ]]; then
  if answer=$(docker exec temporal-admin-tools temporal workflow terminate \
    --workflow-id object-storage --reason 'an older image' --address temporal:7233 2>&1 < /dev/null); then
    echo 'The process of the transfer is ended'
  elif [[ "$answer" == *'not found'* || "$answer" == *'already completed'* ]]; then
    echo 'There is no process of the transfer to end'
  else
    printf '%s\n' "$answer" >&2
    exit 1
  fi
fi
