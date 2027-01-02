#!/usr/bin/env bash
# Bring the uploads that are only in the object storage back to the disk. For an
# emergency: the storage has to be given up, or an image without it is needed.
#
# Order: 59-object-storage-mode.sh off, this script, then the older image. It
# uses the code of the running image (object.storage.transfer.ts), so run it
# before the image is changed.
#
# A file gets its name only after its SHA-256 is right; a file that is removed
# meanwhile stays removed. The files of large/ and the trial files of 2000/01/01
# are left out. All the files have to fit, with 15 GB left free. Nothing is
# deleted in the storage. Can be stopped and run again: it takes what is missing.
#
# Shows the numbers and changes nothing; set APPLY=1 after reading them.
# RATE_MB is the speed limit in MB/s, 10 by default.
# Run from the operator machine:
#   ssh vezdepost 'bash -s' < docs/server-scripts/60-return-uploads-to-disk.sh
#   ssh vezdepost 'APPLY=1 bash -s' < docs/server-scripts/60-return-uploads-to-disk.sh
set -euo pipefail

CONFIG_DIR=${CONFIG_DIR:-/config/object-storage}
MODULE=${MODULE:-/app/apps/orchestrator/dist/libraries/nestjs-libraries/src/upload/object.storage.transfer.js}
RATE_MB=${RATE_MB:-10}

[[ $# -eq 0 && "$RATE_MB" =~ ^[1-9][0-9]*$ ]] || {
  echo 'Usage: [APPLY=1] [RATE_MB=10] 60-return-uploads-to-disk.sh' >&2
  exit 2
}

# shellcheck disable=SC2016
code='
const [modulePath, directory, apply, rate] = process.argv.slice(1);
(async () => {
  let ObjectStorageTransfer;
  try {
    ({ ObjectStorageTransfer } = require(modulePath));
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    console.log("The running image does not know the transfer; run this before changing the image");
    process.exit(1);
  }
  const transfer = new ObjectStorageTransfer({ directory, bytesPerSecond: rate * 1024 * 1024 });
  let told = 0;
  const result = await transfer.returnAll(apply === "1", (returned) => {
    if (returned - told < 1000) return;
    told = returned;
    console.log(`  ${returned} files`);
  });
  console.log(`only in the storage: ${result.missing} files, ${result.bytes} bytes; free on the disk: ${result.free} bytes`);
  if (result.noSpace) console.log("They do not fit: 15 GB have to stay free");
  if (apply !== "1") {
    console.log("Nothing was changed. Repeat with APPLY=1");
    process.exit(0);
  }
  console.log(`returned: ${result.returned}, removed meanwhile: ${result.removed}, failed: ${result.failed}`);
  process.exit(result.noSpace || result.failed ? 1 : 0);
})().catch((error) => {
  console.log(`Stopped: ${error.message}`);
  process.exit(1);
});
'
docker exec -w /app postiz node --experimental-require-module -e "$code" \
  "$MODULE" "$CONFIG_DIR" "${APPLY:-0}" "$RATE_MB" < /dev/null
