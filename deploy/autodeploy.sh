#!/bin/bash
# Polls origin/prod and redeploys on new commits. Installed on the server via:
#   cp deploy/vezdepost-autodeploy.cron /etc/cron.d/vezdepost-autodeploy
# Logs to /var/log/vezdepost-autodeploy.log.
set -euo pipefail

REPO_DIR=${REPO_DIR:-/root/postiz-app}
LOG=${AUTODEPLOY_LOG:-/var/log/vezdepost-autodeploy.log}
LOCK=${AUTODEPLOY_LOCK:-/var/lock/vezdepost-autodeploy.lock}
STATE=${AUTODEPLOY_STATE:-/var/lib/vezdepost-deployed-rev}
# image id of the last deploy that passed readiness: the :prev rollback source
IMAGE_STATE=${AUTODEPLOY_IMAGE_STATE:-/var/lib/vezdepost-deployed-image}
READINESS_SCRIPT=${READINESS_SCRIPT:-$REPO_DIR/deploy/check-readiness.sh}
# built by .github/workflows/vezdepost-image.yml for every push to prod (WOK-808)
REGISTRY_IMAGE=${REGISTRY_IMAGE:-ghcr.io/fedrbodr/vezdepost}
IMAGE_WAIT_SECONDS=${IMAGE_WAIT_SECONDS:-2700}
IMAGE_POLL_SECONDS=${IMAGE_POLL_SECONDS:-30}

# a build takes ~10 min; skip silently if a previous run is still going
exec 9>"$LOCK"
flock -n 9 || exit 0

cd "$REPO_DIR"
git fetch --no-recurse-submodules origin prod

# compare against the last SUCCESSFUL deploy, not HEAD: a failed deploy
# (e.g. image pull error) already moved HEAD and would never be retried
REMOTE=$(git rev-parse origin/prod)
DEPLOYED=$(cat "$STATE" 2>/dev/null || echo none)
[ "$DEPLOYED" = "$REMOTE" ] && exit 0

# landing/blog/short links are caddy bind-mounts, host scripts in deploy/ and docs/*.md are in
# .dockerignore, so such a change needs no app image. Skipping compose also
# keeps postiz running: even a fully cached rebuild gets a new image id (its
# attestation manifest) and compose recreates the container (WOK-655).
# Unknown history (first deploy, force-push) always rebuilds.
needs_image() {
  local changed
  [ "$DEPLOYED" = none ] && return 0
  # --no-renames: a move out of apps/ into docs/ must list the old path too
  changed=$(git diff --no-renames --name-only "$DEPLOYED" "$REMOTE") || return 0
  # deploy/*.sh (this poller, readiness, alerts) run on the host only: the
  # whole deploy/ dir is in .dockerignore and no container mounts them
  grep -qvE '^(deploy/(landing|blog|links)/|deploy/[^/]+\.sh$|docs/)|\.md$' <<<"$changed"
}

# Dangling images and stale build-cache records only (41-docker-cleanup.sh);
# PRUNE_PNPM=0 keeps the pnpm install/build cache so the next deploy is not a
# full rebuild. Never fails the deploy.
docker_cleanup() {
  CLEANUP_LOCK_HELD=1 PRUNE_PNPM=0 APPLY=1 \
    bash "$REPO_DIR/docs/server-scripts/41-docker-cleanup.sh" ||
    echo "$(date -Is) WARN docker cleanup failed"
}

registry_reachable() {
  curl -s -o /dev/null -m 10 -w '%{http_code}' https://ghcr.io/v2/ |
    grep -qE '^(200|401)$'
}

# The image of the deployed commit comes from GitHub Actions; the server no
# longer builds it (the 80 GB disk filled up building, 2026-11-26). It is
# retagged postiz-max:local, so compose, :prev and the cleanup work as before.
# A missing image means the Actions build failed or is still running: wait,
# then give up without deploying. Only an unreachable GHCR builds locally.
deploy_image() {
  local image="$REGISTRY_IMAGE:$REMOTE" waited=0
  if ! registry_reachable; then
    echo "$(date -Is) WARN ghcr.io unreachable, building the image locally"
    docker compose up -d --build
    return
  fi
  until docker pull -q "$image" >/dev/null 2>&1; do
    if [ "$waited" -ge "$IMAGE_WAIT_SECONDS" ]; then
      echo "$(date -Is) $image not published after ${waited}s (Actions build failed?), not deploying"
      return 1
    fi
    sleep "$IMAGE_POLL_SECONDS"
    waited=$((waited + IMAGE_POLL_SECONDS))
  done
  docker tag "$image" postiz-max:local
  # drop the registry tag, or every replaced image would stay tagged forever
  docker image rm "$image" >/dev/null
  docker compose up -d
}

{
  echo "$(date -Is) deploying $DEPLOYED -> $REMOTE"
  # hard reset instead of pull: prod may be force-updated; untracked
  # server files (.env, max-extra-ca.pem) are not touched
  git reset --hard "$REMOTE"
  built=0
  if needs_image; then
    # containerd image store drops the old image when the tag moves; keep the
    # last image that passed readiness as :prev so a rollback is a retag, not
    # a 30-minute rebuild. Not :local: a build that failed while unpacking
    # (disk full, 2026-11-26) had already moved :local to its broken image and
    # the retry copied it into :prev. Not blindly the running container
    # either: after a failed readiness it already runs the bad image.
    good=$(cat "$IMAGE_STATE" 2>/dev/null ||
      docker inspect --type container -f '{{.Image}}' postiz 2>/dev/null) &&
      docker tag "$good" postiz-max:prev || true
    if ! deploy_image; then
      # a failed build or pull leaves its layers behind; free them so the
      # next retry does not start from an even fuller disk
      docker_cleanup
      exit 1
    fi
    built=1
  else
    echo "$(date -Is) static-only change: app image rebuild skipped"
  fi
  # re-read deploy/links (short links) without restarting caddy; a broken
  # links file keeps the previous config and must not block the app deploy
  docker exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile ||
    echo "$(date -Is) WARN caddy reload failed, short links not applied"
  # the Caddyfile itself is a single-file mount that keeps the old inode
  # after git reset; script 29 recreates caddy only when the file changed
  bash "$REPO_DIR/docs/server-scripts/29-apply-caddyfile.sh" ||
    echo "$(date -Is) WARN Caddyfile not applied"
  "$READINESS_SCRIPT"
  echo "$REMOTE" > "$STATE"
  docker inspect --type container -f '{{.Image}}' postiz > "$IMAGE_STATE" ||
    echo "$(date -Is) WARN could not record the deployed image for :prev"
  echo "$(date -Is) deploy finished"
  # every image deploy leaves the replaced image (~8 GB); on the 80 GB disk
  # two of them block the next build
  if [ "$built" = 1 ]; then
    docker_cleanup
  fi
} >> "$LOG" 2>&1
