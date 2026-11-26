#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/autodeploy.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

make_stubs() {
  local case_dir=$1
  local changed=$2
  local running=${3:-running}
  local cleanup_exit=${4:-0}
  local build_exit=${5:-0}
  mkdir -p "$case_dir/bin" "$case_dir/repo/deploy" "$case_dir/repo/docs/server-scripts"
  printf '%b' "$changed" > "$case_dir/changed"
  : > "$case_dir/docker.calls"
  : > "$case_dir/cleanup.calls"
  cat > "$case_dir/repo/docs/server-scripts/41-docker-cleanup.sh" <<STUB
echo "APPLY=\$APPLY CLEANUP_LOCK_HELD=\$CLEANUP_LOCK_HELD PRUNE_PNPM=\$PRUNE_PNPM" >> "$case_dir/cleanup.calls"
exit $cleanup_exit
STUB
  cat > "$case_dir/bin/git" <<STUB
#!/usr/bin/env bash
case "\$*" in
  'fetch --no-recurse-submodules origin prod') exit 0 ;;
  'rev-parse origin/prod') echo new-revision ;;
  'diff --no-renames --name-only old-revision new-revision') cat "$case_dir/changed" ;;
  'reset --hard new-revision') echo 'HEAD is now at new-revision' ;;
  *) echo "unexpected git command: \$*" >&2; exit 2 ;;
esac
STUB
  cat > "$case_dir/bin/docker" <<STUB
#!/usr/bin/env bash
echo "\$*" >> "$case_dir/docker.calls"
case "\$*" in
  'inspect --type container -f {{.Image}} postiz')
    [ "$running" = running ] || exit 1
    echo sha256:running-image ;;
  'compose up -d --build') exit $build_exit ;;
  'compose up -d') exit 0 ;;
  'pull -q ghcr.example/vezdepost:new-revision')
    # PULL_FAILURES failed polls before the image appears ("never" = never)
    tries=\$(( \$(cat "$case_dir/pulls" 2>/dev/null || echo 0) + 1 ))
    echo "\$tries" > "$case_dir/pulls"
    [ "\${PULL_FAILURES:-0}" != never ] && [ "\$tries" -gt "\${PULL_FAILURES:-0}" ] ;;
  'tag ghcr.example/vezdepost:new-revision postiz-max:local'|'image rm ghcr.example/vezdepost:new-revision') exit 0 ;;
  'tag sha256:running-image postiz-max:prev'|'tag sha256:good-image postiz-max:prev') exit 0 ;;
  *) exit 2 ;;
esac
STUB
  cat > "$case_dir/bin/curl" <<'STUB'
#!/usr/bin/env bash
printf '%s' "${GHCR_STATUS:-401}"
STUB
  cat > "$case_dir/bin/sleep" <<STUB
#!/usr/bin/env bash
echo "\$*" >> "$case_dir/sleeps"
STUB
  chmod +x "$case_dir/bin/curl" "$case_dir/bin/sleep"
  cat > "$case_dir/bin/flock" <<'STUB'
#!/usr/bin/env bash
[[ "$*" == '-n 9' ]] || exit 2
STUB
  chmod +x "$case_dir/bin/git" "$case_dir/bin/docker" "$case_dir/bin/flock"
}

run_case() {
  local name=$1
  local readiness_exit=$2
  local changed=${3:-'apps/backend/src/main.ts\n'}
  local case_dir="$TMP_DIR/$name"
  make_stubs "$case_dir" "$changed" "${4:-running}" "${5:-0}" "${6:-0}"
  [ -z "${GOOD_IMAGE:-}" ] || printf '%s\n' "$GOOD_IMAGE" > "$case_dir/image-state"
  printf '%s\n' old-revision > "$case_dir/state"
  cat > "$case_dir/readiness" <<STUB
#!/usr/bin/env bash
echo readiness-exit-$readiness_exit
exit $readiness_exit
STUB
  chmod +x "$case_dir/readiness"

  PATH="$case_dir/bin:$PATH" \
    REPO_DIR="$case_dir/repo" \
    AUTODEPLOY_LOG="$case_dir/autodeploy.log" \
    AUTODEPLOY_LOCK="$case_dir/autodeploy.lock" \
    AUTODEPLOY_STATE="$case_dir/state" \
    AUTODEPLOY_IMAGE_STATE="$case_dir/image-state" \
    READINESS_SCRIPT="$case_dir/readiness" \
    REGISTRY_IMAGE=ghcr.example/vezdepost \
    IMAGE_WAIT_SECONDS=90 \
    IMAGE_POLL_SECONDS=30 \
    bash "$SCRIPT"
}

run_case success 0
[[ "$(cat "$TMP_DIR/success/state")" == new-revision ]] ||
  fail 'successful readiness did not advance marker'
grep -q 'deploy finished' "$TMP_DIR/success/autodeploy.log" ||
  fail 'successful readiness did not finish deploy'
grep -qx 'pull -q ghcr.example/vezdepost:new-revision' "$TMP_DIR/success/docker.calls" ||
  fail 'a code change did not pull the image built for its commit'
grep -qx 'tag ghcr.example/vezdepost:new-revision postiz-max:local' "$TMP_DIR/success/docker.calls" ||
  fail 'the pulled image was not retagged postiz-max:local for compose'
grep -qx 'image rm ghcr.example/vezdepost:new-revision' "$TMP_DIR/success/docker.calls" ||
  fail 'the registry tag was kept and would pin every replaced image'
grep -qx 'compose up -d' "$TMP_DIR/success/docker.calls" ||
  fail 'the pulled image was not deployed'
! grep -q -- '--build' "$TMP_DIR/success/docker.calls" ||
  fail 'the server built the image although GHCR had it'
[[ "$(sed -n 2p "$TMP_DIR/success/docker.calls")" == 'tag sha256:running-image postiz-max:prev' ]] ||
  fail 'the running image was not kept as :prev before the rebuild'
! grep -q 'tag postiz-max:local' "$TMP_DIR/success/docker.calls" ||
  fail ':prev was copied from :local, which a failed build may have moved'
[[ "$(cat "$TMP_DIR/success/cleanup.calls")" == 'APPLY=1 CLEANUP_LOCK_HELD=1 PRUNE_PNPM=0' ]] ||
  fail 'a successful image deploy did not clean up docker under the held lock, keeping the pnpm cache'
[[ "$(cat "$TMP_DIR/success/image-state")" == sha256:running-image ]] ||
  fail 'a deploy that passed readiness did not record its image for :prev'

GOOD_IMAGE=sha256:good-image run_case known-good 0
grep -qx 'tag sha256:good-image postiz-max:prev' "$TMP_DIR/known-good/docker.calls" ||
  fail ':prev did not come from the last image that passed readiness'

PULL_FAILURES=2 run_case image-late 0
[[ "$(wc -l < "$TMP_DIR/image-late/sleeps")" -eq 2 ]] ||
  fail 'the poller did not wait for the image still being built'
[[ "$(cat "$TMP_DIR/image-late/state")" == new-revision ]] ||
  fail 'an image published while waiting was not deployed'

if PULL_FAILURES=never run_case image-missing 0; then
  fail 'a commit without a published image was reported as deployed'
fi
[[ "$(cat "$TMP_DIR/image-missing/state")" == old-revision ]] ||
  fail 'a commit without a published image advanced the marker'
! grep -qE '^compose up' "$TMP_DIR/image-missing/docker.calls" ||
  fail 'a commit whose Actions build failed was deployed or built locally'
grep -q 'not deploying' "$TMP_DIR/image-missing/autodeploy.log" ||
  fail 'a missing image was not logged'
[[ -s "$TMP_DIR/image-missing/cleanup.calls" ]] ||
  fail 'a failed deploy did not free its leftovers'

GHCR_STATUS=000 run_case ghcr-down 0
grep -qx 'compose up -d --build' "$TMP_DIR/ghcr-down/docker.calls" ||
  fail 'an unreachable GHCR did not fall back to the local build'
! grep -q '^pull ' "$TMP_DIR/ghcr-down/docker.calls" ||
  fail 'the image was pulled although GHCR was unreachable'

if GHCR_STATUS=000 run_case build-fails 0 'apps/backend/src/main.ts\n' running 0 1; then
  fail 'a failed local build was reported as successful'
fi
[[ "$(cat "$TMP_DIR/build-fails/state")" == old-revision ]] ||
  fail 'a failed build advanced the marker'
[[ -s "$TMP_DIR/build-fails/cleanup.calls" ]] ||
  fail 'a failed build did not free its leftovers'

run_case no-container 0 'apps/backend/src/main.ts\n' missing
! grep -q ' postiz-max:prev$' "$TMP_DIR/no-container/docker.calls" ||
  fail ':prev was retagged although no postiz container was running'
grep -qx 'compose up -d' "$TMP_DIR/no-container/docker.calls" ||
  fail 'a missing postiz container blocked the deploy'

run_case cleanup-fails 0 'apps/backend/src/main.ts\n' running 1
[[ "$(cat "$TMP_DIR/cleanup-fails/state")" == new-revision ]] ||
  fail 'a failed cleanup undid the deploy marker'
grep -q 'WARN docker cleanup failed' "$TMP_DIR/cleanup-fails/autodeploy.log" ||
  fail 'a failed cleanup was not logged'

if run_case failure 1; then
  fail 'failed readiness was reported as successful'
fi
[[ "$(cat "$TMP_DIR/failure/state")" == old-revision ]] ||
  fail 'failed readiness advanced marker'
! grep -q 'deploy finished' "$TMP_DIR/failure/autodeploy.log" ||
  fail 'failed readiness logged deploy finished'
grep -q 'readiness-exit-1' "$TMP_DIR/failure/autodeploy.log" ||
  fail 'readiness diagnostics were not retained'
[[ ! -s "$TMP_DIR/failure/cleanup.calls" ]] ||
  fail 'docker cleanup ran after failed readiness'
[[ ! -e "$TMP_DIR/failure/image-state" ]] ||
  fail 'an image that failed readiness was recorded as the rollback source'

run_case static 0 'deploy/landing/index.html\ndeploy/blog/articles/a.html\ndocs/PROJECT.md\nREADME.md\n'
! grep -q 'compose' "$TMP_DIR/static/docker.calls" ||
  fail 'a landing/blog/docs-only change rebuilt the image'
grep -q 'image rebuild skipped' "$TMP_DIR/static/autodeploy.log" ||
  fail 'a skipped rebuild was not logged'
[[ "$(cat "$TMP_DIR/static/state")" == new-revision ]] ||
  fail 'a static-only deploy did not advance marker'
[[ ! -s "$TMP_DIR/static/cleanup.calls" ]] ||
  fail 'docker cleanup ran after a static-only deploy'

run_case host-scripts 0 'deploy/autodeploy.sh\ndeploy/autodeploy.spec.sh\ndocs/server-scripts/41-docker-cleanup.sh\n'
! grep -q 'compose' "$TMP_DIR/host-scripts/docker.calls" ||
  fail 'a host-script-only change rebuilt the image'
[[ "$(cat "$TMP_DIR/host-scripts/state")" == new-revision ]] ||
  fail 'a host-script-only deploy did not advance marker'
[[ ! -s "$TMP_DIR/host-scripts/cleanup.calls" ]] ||
  fail 'docker cleanup ran after a host-script-only deploy'

run_case mixed 0 'deploy/landing/index.html\ndocker-compose.override.yaml\n'
grep -qx 'compose up -d' "$TMP_DIR/mixed/docker.calls" ||
  fail 'a compose change next to a landing change skipped the image deploy'

grep -q 'docs/server-scripts/29-apply-caddyfile.sh' "$SCRIPT" ||
  fail 'a changed Caddyfile is not applied on deploy'

echo 'Autodeploy readiness-gate tests passed'
