#!/usr/bin/env bash
# Tests for 55-meta-media-host.sh: docker, dig, curl, flock and sleep are stubs.
set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/55-meta-media-host.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT
NODE=203.0.113.7
OWN=2001:db8::5 # this server

fail() {
  echo "FAIL: $*" >&2
  [[ ! -f "${CASE:-}/out" ]] || sed 's/^/  | /' "$CASE/out" >&2
  exit 1
}

new_case() {
  CASE="$TMP_DIR/$1"
  mkdir -p "$CASE/bin" "$CASE/sites" "$CASE/repo/deploy/links"
  : > "$CASE/calls"
  printf 'other.example.test {\n\trespond 200\n}\n' > "$CASE/sites/other.caddy"
  printf 'vezdepost.ru {\n}\n\nimport /etc/caddy/sites/*.caddy\n' > "$CASE/repo/deploy/Caddyfile"
  printf 'JWT_SECRET=keep-me\n' > "$CASE/repo/.env"
  echo "META_MEDIA_ORIGIN: '\${META_MEDIA_ORIGIN:-}'" > "$CASE/repo/docker-compose.override.yaml"

  cat > "$CASE/bin/dig" <<'STUB'
#!/usr/bin/env bash
[[ "${DIG_FAIL:-0}" != 1 ]] || exit 9
case "$*" in
  *' NS '*) printf 'ns1.example.test.\nns2.example.test.\n' ;;
  *' AAAA '*) printf '%s' "${AAAA:-}" ;;
  *@ns2*) printf '%s' "${DNS_NS2-${A-203.0.113.7}}" ;;
  *) printf '%s' "${A-203.0.113.7}" ;;
esac
STUB
  cat > "$CASE/bin/ip" <<'STUB'
#!/usr/bin/env bash
printf '2: eth0    inet 198.51.100.2/24 scope global eth0\n2: eth0    inet6 2001:db8::5/128 scope global\n'
STUB
  cat > "$CASE/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >> "$CASE/calls"
case "$*" in
  'exec caddy cat /etc/caddy/Caddyfile') cat "$CASE/repo/deploy/Caddyfile" ;;
  'inspect '*) echo sha256:caddy-image ;;
  *'caddy validate'*)
    for arg in "$@"; do
      [[ "$arg" != *:/etc/caddy/Caddyfile:ro ]] || cp "${arg%%:*}" "$CASE/validated"
    done
    [[ "${INVALID:-0}" != 1 ]] || { echo 'Error: adapting config'; exit 1; } ;;
  *'caddy reload'*)
    [[ -f "$CASE/sites/media-vezdepost.caddy" ]] && echo up > "$CASE/live" || echo down > "$CASE/live"
    if [[ "${RELOAD_FAIL:-0}" == 1 && ! -f "$CASE/reload-failed" ]]; then
      touch "$CASE/reload-failed"; exit 1
    fi ;;
  *find*.jpg*) [[ "${POSTIZ_DOWN:-0}" != 1 ]] || exit 1
    echo 800000 /uploads/2027/01/02/a.jpg ;;
  *find*.mp4*) echo 9000000 /uploads/2027/01/02/v.mp4 ;;
  'exec postiz printenv META_MEDIA_ORIGIN')
    grep '^META_MEDIA_ORIGIN=' "$CASE/repo/.env" | cut -d= -f2- ;;
  'compose up '*)
    if [[ "${UP_FAIL:-0}" == 1 && ! -f "$CASE/up-failed" ]]; then
      touch "$CASE/up-failed"; exit 1
    fi ;;
esac
STUB
  cat > "$CASE/bin/curl" <<'STUB'
#!/usr/bin/env bash
url=${*: -1}
live=$(cat "$CASE/live" 2>/dev/null || echo down)
if [[ "$*" == *size_download* ]]; then
  case "$*" in
    *' -r 0-1023 '*) echo "${RANGE:-206 1024}" ;;
    *.jpg) echo "${PHOTO:-200 800000}" ;;
    *.mp4) echo "${VIDEO:-200 9000000}" ;;
  esac
  exit
fi
[[ "$*" != *' -X POST '* ]] || { echo "${POST_CODE:-404}"; exit; }
[[ "$url" != */uploads/../auth ]] || { echo "${DOTS_CODE:-404}"; exit; }
case "$url" in
  https://app.vezdepost.ru/auth)
    [[ "$*" == *--resolve* && "${NODE_DOWN:-0}" == 1 ]] && { echo 000; exit 7; }
    echo 200 ;;
  https://media.vezdepost.ru/*)
    [[ "$live" == up && "${NO_CERT:-0}" != 1 ]] || { echo 000; exit 35; }
    case "$url" in
      */privacy/ | */terms/) echo 200 ;;
      */auth) echo "${AUTH_CODE:-404}" ;;
      *) echo 404 ;;
    esac ;;
  https://other.example.test/)
    [[ "$live" == up ]] && echo "${OTHER_AFTER:-200}" || echo 200 ;;
  *) echo 200 ;;
esac
STUB
  printf '#!/usr/bin/env bash\necho new-rev\n' > "$CASE/bin/git"
  echo new-rev > "$CASE/deployed-rev"
  printf '#!/usr/bin/env bash\necho ready >> "$CASE/calls"\n[[ "${NOT_READY:-0}" != 1 ]]\n' \
    > "$CASE/repo/deploy/check-readiness.sh"
  chmod +x "$CASE/repo/deploy/check-readiness.sh"
  printf '#!/usr/bin/env bash\n[[ "${LOCKED:-0}" != 1 ]]\n' > "$CASE/bin/flock"
  printf '#!/usr/bin/env bash\n' > "$CASE/bin/sleep"
  chmod +x "$CASE"/bin/*
}

# usage: run [VAR=value ...] -- args
run() {
  local vars=()
  while [[ "$1" != -- ]]; do vars+=("$1"); shift; done
  shift
  env ${vars[@]+"${vars[@]}"} CASE="$CASE" PATH="$CASE/bin:$PATH" \
    META_MEDIA_TEST_MODE=1 META_MEDIA_WAIT=1 CADDY_SITES_DIR="$CASE/sites" REPO_DIR="$CASE/repo" \
    AUTODEPLOY_LOCK="$CASE/lock" AUTODEPLOY_STATE="$CASE/deployed-rev" bash "$SCRIPT" "$@" > "$CASE/out" 2>&1
}

SITE=media-vezdepost.caddy
leftovers() {
  [[ -z "$(find "$CASE/sites" "$CASE/repo" -name '.*meta-media*' -o -name '.media-vezdepost*')" ]] ||
    fail "$1: temporary files left"
}
no_site() { [[ -z "$(find "$CASE/sites" -name '*media-vezdepost*')" ]] || fail "$1"; }
no_reload() { ! grep -q 'caddy reload' "$CASE/calls" || fail "$1"; }
calls_reload() { [[ "$(grep -c 'caddy reload' "$CASE/calls")" == "$1" ]] || fail "$2"; }

# --- site: refuses before any change ---------------------------------------
refuses() {
  local name=$1 reason=$2
  shift 2
  new_case "$name"
  if run "$@" -- site "$NODE"; then fail "$name was accepted"; fi
  grep -q "$reason" "$CASE/out" || fail "$name: no reason $reason"
  no_site "$name: site file left"
  no_reload "$name: caddy reloaded"
}
refuses dns-mismatch DNS_MISMATCH DNS_NS2=198.51.100.1
refuses dns-both-records DNS_MISMATCH AAAA=2001:db8::5
refuses dns-no-answer 'META_MEDIA_FAILED.*line' DIG_FAIL=1
refuses node-down ADDRESS_UNREACHABLE NODE_DOWN=1
refuses invalid-config CONFIG_INVALID INVALID=1
refuses deploy-running DEPLOY_RUNNING LOCKED=1

new_case bad-address
for bad in example.test '' 198.51.100.2 2001:db8::99; do
  if run -- site "$bad"; then fail "address '$bad' was accepted"; fi
done
no_site 'site file left after a bad address'

# --- site: the name points at this server over IPv6 ---------------------------
new_case direct-with-a-record
if run AAAA=$OWN -- site "$OWN"; then fail 'an A record next to AAAA was accepted'; fi
grep -q DNS_MISMATCH "$CASE/out" || fail 'no reason for the extra A record'
new_case direct
run AAAA=$OWN A= -- site "$OWN" || fail 'direct mode failed'
grep -q 'META_MEDIA_SITE_OK.*direct' "$CASE/out" || fail 'the mode is not named'
# from IPv6 to the node: the same caddy site, nothing to edit or reload
run -- site "$NODE" || fail 'switching to the node failed'
grep -q 'META_MEDIA_SITE_OK.*node' "$CASE/out" || fail 'the new mode is not named'
calls_reload 1 'switching the mode reloaded caddy'

# --- site: success ----------------------------------------------------------
new_case success
run -- site "$NODE" || fail 'site failed'
grep -q META_MEDIA_SITE_OK "$CASE/out" || fail 'no success line'
[[ -f "$CASE/sites/$SITE" ]] || fail 'site file not installed'
bash "$SCRIPT" print-site | cmp -s - "$CASE/sites/$SITE" || fail 'installed file differs'
[[ "$(ls -A "$CASE/sites" | wc -l | tr -d ' ')" == 2 ]] || fail 'temporary file left in sites'
calls_reload 1 'expected one reload'
# the candidate is validated with the live config and outside of sites
[[ "$(grep -n 'caddy validate' "$CASE/calls" | head -1 | cut -d: -f1)" -lt \
   "$(grep -n 'caddy reload' "$CASE/calls" | head -1 | cut -d: -f1)" ]] || fail 'reload before validation'
grep -q 'import /etc/caddy/sites/other.caddy' "$CASE/validated" || fail 'other sites not validated'
grep -q 'import /candidate/media-vezdepost.caddy' "$CASE/validated" || fail 'candidate not validated'
! grep -qF 'sites/*.caddy' "$CASE/validated" || fail 'the glob would import the installed site twice'

run -- site "$NODE" || fail 'second run failed'
calls_reload 1 'the second run reloaded caddy'

# an older version is replaced
echo '# old' > "$CASE/sites/$SITE"
run -- site "$NODE" || fail 'update failed'
! grep -q '# old' "$CASE/sites/$SITE" || fail 'old version kept'

# --- site: rolls back --------------------------------------------------------
rolls_back() {
  local name=$1 reason=$2
  shift 2
  new_case "$name"
  if run "$@" -- site "$NODE"; then fail "$name was accepted"; fi
  grep -q "$reason" "$CASE/out" || fail "$name: no reason $reason"
  no_site "$name: site file left"
  calls_reload 2 "$name: caddy not reloaded after rollback"
  leftovers "$name"
}
rolls_back no-certificate NO_ANSWER NO_CERT=1
rolls_back app-is-open UNEXPECTED_CODE AUTH_CODE=200
rolls_back short-photo FILE_DIFFERS 'PHOTO=200 16384'
rolls_back short-video FILE_DIFFERS 'VIDEO=200 16384'
rolls_back missing-file FILE_DIFFERS 'PHOTO=404 800000'
rolls_back postiz-restarting 'META_MEDIA_FAILED.*line' POSTIZ_DOWN=1
rolls_back no-range RANGE_FAILED 'RANGE=200 9000000'
rolls_back post-accepted UNEXPECTED_CODE POST_CODE=200
rolls_back dots-open-the-app UNEXPECTED_CODE DOTS_CODE=200
rolls_back other-site-broken OTHER_SITE_CHANGED OTHER_AFTER=502
rolls_back reload-failed RELOAD_FAILED RELOAD_FAIL=1

new_case update-rolls-back
echo '# old' > "$CASE/sites/$SITE"
if run AUTH_CODE=200 -- site "$NODE"; then fail 'bad update accepted'; fi
grep -q '# old' "$CASE/sites/$SITE" || fail 'previous version not restored'

# --- links -------------------------------------------------------------------
new_case links-without-site
if run -- links on; then fail 'links on without a working site'; fi
[[ "$(cat "$CASE/repo/.env")" == JWT_SECRET=keep-me ]] || fail '.env changed'

new_case links-old-code
echo up > "$CASE/live"
: > "$CASE/repo/docker-compose.override.yaml"
if run -- links on; then fail 'links on with the old code'; fi
grep -q CODE_NOT_DEPLOYED "$CASE/out" || fail 'no reason for old code'

# the repo is already at the new commit, its image did not arrive
new_case links-image-not-deployed
run -- site "$NODE" || fail 'site failed'
echo old-rev > "$CASE/deployed-rev"
if run -- links on; then fail 'links on before the new image runs'; fi
grep -q CODE_NOT_DEPLOYED "$CASE/out" || fail 'no reason for the old image'

new_case links
run -- site "$NODE" || fail 'site failed'
run -- links on || fail 'links on failed'
[[ "$(cat "$CASE/repo/.env")" == $'JWT_SECRET=keep-me\nMETA_MEDIA_ORIGIN=https://media.vezdepost.ru' ]] ||
  fail '.env is wrong after links on'
grep -q '^ready$' "$CASE/calls" || fail 'the app was not checked like after a deploy'
leftovers 'links on'
grep -q 'docker compose up -d --no-deps postiz' "$CASE/calls" || fail 'postiz not recreated'
! grep -q keep-me "$CASE/out" || fail 'a secret was printed'
if run -- site-off; then fail 'site removed while links use it'; fi
[[ -f "$CASE/sites/$SITE" ]] || fail 'site file removed while links use it'
run -- links off || fail 'links off failed'
[[ "$(cat "$CASE/repo/.env")" == JWT_SECRET=keep-me ]] || fail '.env is wrong after links off'
run -- site-off || fail 'site-off failed'
no_site 'site file left after site-off'
[[ -z "$(find "$CASE/repo" -name '.env.*')" ]] || fail 'a copy of .env was left'

new_case links-rollback
run -- site "$NODE" || fail 'site failed'
if run UP_FAIL=1 -- links on; then fail 'failed recreate accepted'; fi
[[ "$(cat "$CASE/repo/.env")" == JWT_SECRET=keep-me ]] || fail '.env not restored'
[[ "$(grep -c 'compose up' "$CASE/calls")" == 2 ]] || fail 'postiz not brought back'

new_case links-app-not-ready
run -- site "$NODE" || fail 'site failed'
chmod 640 "$CASE/repo/.env"
if run NOT_READY=1 -- links on; then fail 'an app that is not ready accepted'; fi
[[ "$(cat "$CASE/repo/.env")" == JWT_SECRET=keep-me ]] || fail '.env not restored'
[[ "$(ls -l "$CASE/repo/.env" | cut -c1-10)" == -rw-r----- ]] || fail 'the mode of .env changed'
leftovers 'links rollback'

# no space: the new file is short, .env must stay whole
new_case links-disk-full
run -- site "$NODE" || fail 'site failed'
cat > "$CASE/bin/grep" <<'STUB'
#!/usr/bin/env bash
[[ "$*" != '-av ^META_MEDIA_ORIGIN= '* ]] || exit 2
exec /usr/bin/grep "$@"
STUB
chmod +x "$CASE/bin/grep"
if run -- links on; then fail 'a short .env accepted'; fi
[[ "$(cat "$CASE/repo/.env")" == JWT_SECRET=keep-me ]] || fail '.env damaged'
! grep -q 'compose up' "$CASE/calls" || fail 'postiz recreated with a short .env'

new_case site-off-empty-quoted
echo 'META_MEDIA_ORIGIN=""' >> "$CASE/repo/.env"
run -- site-off || fail 'an empty quoted setting counts as on'

# --- status ------------------------------------------------------------------
new_case status
run -- status || fail 'status failed'
no_reload 'status reloaded caddy'
! grep -q 'compose up' "$CASE/calls" || fail 'status touched postiz'

echo 'Meta media host tests passed'
