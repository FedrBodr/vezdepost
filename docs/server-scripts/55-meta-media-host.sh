#!/usr/bin/env bash
# media.vezdepost.ru: the address Facebook, Instagram and Threads download our
# files from (VEZ-33). The name points at the EU node, which passes TLS to this
# server unopened. Spec: docs/superpowers/specs/2027-01-02-meta-media-host-design.md
#
#   ssh vezdepost 'bash -s -- site <node IPv4>' < docs/server-scripts/55-meta-media-host.sh
#
#   site <node IPv4>  add the name to caddy; any failure puts the old state back
#   site-off          remove it from caddy
#   links on|off      give Meta links on this name (META_MEDIA_ORIGIN in .env);
#                     recreates postiz, about a minute of 502
#   status            read only
#   print-site        the caddy site, for checks outside the server
set -euo pipefail
umask 077
trap '' PIPE

HOST=media.vezdepost.ru
ZONE=vezdepost.ru
REPO_DIR=${REPO_DIR:-/root/postiz-app}
CADDY_SITES_DIR=${CADDY_SITES_DIR:-/etc/caddy/sites}
AUTODEPLOY_LOCK=${AUTODEPLOY_LOCK:-/var/lock/vezdepost-autodeploy.lock}
AUTODEPLOY_STATE=${AUTODEPLOY_STATE:-/var/lib/vezdepost-deployed-rev}
TEST_MODE=${META_MEDIA_TEST_MODE:-0}
SITE_FILE="$CADDY_SITES_DIR/media-vezdepost.caddy"
ENV_FILE="$REPO_DIR/.env"
WORK=''
UNDO=''

fail() {
  echo "META_MEDIA_FAILED $*" >&2
  exit 1
}

finish() {
  local rc=$?
  trap - EXIT
  trap '' HUP INT TERM
  set +e
  [[ -z "$UNDO" ]] || "$UNDO"
  [[ -z "$WORK" ]] || rm -rf "$WORK"
  exit "$rc"
}

print_site() {
  cat <<'CADDY'
# Installed by docs/server-scripts/55-meta-media-host.sh, do not edit here
media.vezdepost.ru {
	import access_log
	import security_headers
	# the node passes TCP 443 only: no HTTP/3, no HTTP-01 on port 80
	header -Alt-Svc
	tls {
		issuer acme {
			disable_http_challenge
		}
	}
	encode gzip
	# a regexp, because `path` ignores case: /UPLOADS/ would miss the files
	# location in the postiz nginx and open the app
	@files {
		method GET HEAD
		path_regexp ^/uploads/
	}
	@pages {
		method GET HEAD
		path /privacy /privacy/ /terms /terms/
	}
	handle @files {
		reverse_proxy postiz:5000
	}
	handle @pages {
		root * /srv/landing
		file_server
	}
	handle {
		respond 404
	}
}
CADDY
}

# HTTP code of a URL, 000 without an answer. $2: connect to this address
code() {
  local url=$1 name
  name=${url#https://}
  name=${name%%/*}
  curl -s -o /dev/null -m 10 -w '%{http_code}' \
    ${2:+--resolve "$name:443:$2"} "$url" || true
}

size() {
  curl -s -o /dev/null -m 60 -w '%{size_download}' \
    ${2:+--resolve "$HOST:443:$2"} "$1" || true
}

reload_caddy() {
  docker exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
}

# "<url> <code>" of every other site behind caddy
other_sites() {
  local file name
  echo "https://$ZONE/ $(code "https://$ZONE/")"
  echo "https://app.$ZONE/auth $(code "https://app.$ZONE/auth")"
  for file in "$CADDY_SITES_DIR"/*.caddy; do
    [[ -f "$file" && "$file" != "$SITE_FILE" ]] || continue
    name=$(grep -m1 -oE '^[A-Za-z0-9.-]+\.[A-Za-z]+' "$file" || true)
    [[ -z "$name" ]] || echo "https://$name/ $(code "https://$name/")"
  done
}

check_dns() {
  local node=$1 servers server
  servers=$(dig +short NS "$ZONE")
  [[ -n "$servers" ]] || fail DNS_NO_SERVERS
  for server in $servers; do
    [[ "$(dig +short A "$HOST" "@$server")" == "$node" ]] ||
      fail "DNS_MISMATCH at $server"
    [[ -z "$(dig +short AAAA "$HOST" "@$server")" ]] || fail "DNS_AAAA at $server"
  done
}

# In a throwaway container and outside of the sites directory: caddy runs with
# --watch, a broken file there stops the watcher and the next start of caddy
validate_site() {
  local image file
  mkdir "$WORK/candidate"
  print_site > "$WORK/candidate/media-vezdepost.caddy"
  docker exec caddy cat /etc/caddy/Caddyfile > "$WORK/live"
  grep -qx 'import /etc/caddy/sites/\*\.caddy' "$WORK/live" ||
    fail 'CONFIG_INVALID the live Caddyfile does not import the sites'
  {
    grep -vx 'import /etc/caddy/sites/\*\.caddy' "$WORK/live"
    for file in "$CADDY_SITES_DIR"/*.caddy; do
      [[ ! -f "$file" || "$file" == "$SITE_FILE" ]] || echo "import /etc/caddy/sites/${file##*/}"
    done
    echo 'import /candidate/media-vezdepost.caddy'
  } > "$WORK/Caddyfile"
  image=$(docker inspect --type container -f '{{.Image}}' caddy)
  docker run --rm --pull never --network none \
    -v "$WORK/Caddyfile:/etc/caddy/Caddyfile:ro" \
    -v "$WORK/candidate:/candidate:ro" \
    -v "$REPO_DIR/deploy/links:/etc/caddy/links:ro" \
    -v "$CADDY_SITES_DIR:/etc/caddy/sites:ro" \
    "$image" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile \
    > "$WORK/validate.log" 2>&1 || {
    grep -E '^Error' "$WORK/validate.log" >&2 || tail -n 3 "$WORK/validate.log" >&2
    fail CONFIG_INVALID
  }
}

# A hidden name without .caddy, then mv: the watcher never sees half a file
put_site() {
  local temp="$CADDY_SITES_DIR/.media-vezdepost.new"
  cat "$1" > "$temp"
  chmod 644 "$temp"
  mv "$temp" "$SITE_FILE"
}

undo_site() {
  echo 'Putting the previous caddy sites back' >&2
  if [[ -f "$WORK/previous" ]]; then
    put_site "$WORK/previous"
  else
    rm -f "$SITE_FILE" "$CADDY_SITES_DIR/.media-vezdepost.new"
  fi
  reload_caddy || echo 'WARN caddy did not reload, check the other sites' >&2
  echo "app after the rollback: $(code "https://app.$ZONE/auth")" >&2
}

site_on() {
  local node=${1:-} attempt got path wanted kind file before after
  [[ "$node" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || fail 'usage: site <node IPv4>'
  check_dns "$node"
  [[ "$(code "https://app.$ZONE/auth" "$node")" == 200 ]] || fail NODE_UNREACHABLE
  validate_site
  before=$(other_sites)

  if ! cmp -s "$WORK/candidate/media-vezdepost.caddy" "$SITE_FILE"; then
    [[ ! -f "$SITE_FILE" ]] || cp -p "$SITE_FILE" "$WORK/previous"
    UNDO=undo_site
    put_site "$WORK/candidate/media-vezdepost.caddy"
    reload_caddy || fail RELOAD_FAILED
  fi

  # the first start also gets the certificate
  for attempt in $(seq 1 60); do
    [[ "$(code "https://$HOST/privacy/" "$node")" != 200 ]] || break
    [[ "$attempt" != 60 ]] ||
      fail 'NO_ANSWER: no certificate? docker logs caddy; not more often than once an hour'
    sleep 2
  done
  while read -r path wanted; do
    got=$(code "https://$HOST$path" "$node")
    [[ "$got" == "$wanted" ]] || fail "UNEXPECTED_CODE $path $got, expected $wanted"
  done <<'CODES'
/terms/ 200
/ 404
/auth 404
/api/user/self 404
/UPLOADS/ 404
CODES

  # a photo and a video, whole
  for kind in "*.jpg +300k" "*.mp4 +5M"; do
    file=$(docker exec postiz find /uploads -type f -name "${kind% *}" \
      -size "${kind#* }" -size -60M -print -quit)
    if [[ -z "$file" ]]; then
      echo "WARN no ${kind% *} to compare" >&2
      continue
    fi
    got=$(size "https://$HOST$file" "$node")
    wanted=$(size "https://app.$ZONE$file")
    [[ "$got" == "$wanted" ]] || fail "FILE_DIFFERS ${kind% *} $got, expected $wanted"
  done

  # a site may be restarting by itself: only a lasting difference counts
  for attempt in 1 2 3 4 5; do
    after=$(other_sites)
    [[ "$after" != "$before" ]] || break
    [[ "$attempt" != 5 ]] || {
      diff <(echo "$before") <(echo "$after") >&2 || true
      fail OTHER_SITE_CHANGED
    }
    sleep 3
  done
  UNDO=''
  echo "$after"
  echo "META_MEDIA_SITE_OK https://$HOST"
}

site_off() {
  ! grep -q '^META_MEDIA_ORIGIN=.' "$ENV_FILE" || fail 'LINKS_ARE_ON: run links off first'
  rm -f "$SITE_FILE"
  reload_caddy || fail RELOAD_FAILED
  other_sites
  echo META_MEDIA_SITE_REMOVED
}

put_env() {
  cat "$1" > "$WORK/env"
  chmod 600 "$WORK/env"
  # the same file system as .env, so that mv is atomic
  cp -p "$WORK/env" "$ENV_FILE.meta-media"
  mv "$ENV_FILE.meta-media" "$ENV_FILE"
}

recreate_postiz() {
  (cd "$REPO_DIR" && docker compose up -d --no-deps postiz)
}

undo_links() {
  echo 'Putting the previous .env back' >&2
  put_env "$WORK/env.before"
  recreate_postiz || echo 'WARN postiz was not recreated' >&2
}

links() {
  local value='' attempt
  case "${1:-}" in
    on)
      value="https://$HOST"
      grep -q 'META_MEDIA_ORIGIN' "$REPO_DIR/docker-compose.override.yaml" ||
        fail CODE_NOT_DEPLOYED
      # autodeploy resets the repo before the image arrives
      [[ "$(cat "$AUTODEPLOY_STATE")" == "$(git -C "$REPO_DIR" rev-parse HEAD)" ]] ||
        fail 'CODE_NOT_DEPLOYED: the last deploy did not finish'
      [[ "$(code "$value/privacy/")" == 200 ]] || fail 'NO_ANSWER: run site first'
      ;;
    off) ;;
    *) fail 'usage: links on|off' ;;
  esac
  [[ -f "$ENV_FILE" ]] || fail NO_ENV_FILE
  cat "$ENV_FILE" > "$WORK/env.before"
  grep -v '^META_MEDIA_ORIGIN=' "$ENV_FILE" > "$WORK/env.after" || true
  [[ -z "$value" ]] || echo "META_MEDIA_ORIGIN=$value" >> "$WORK/env.after"

  UNDO=undo_links
  put_env "$WORK/env.after"
  recreate_postiz || fail POSTIZ_NOT_RECREATED
  for attempt in $(seq 1 90); do
    [[ "$(code "https://app.$ZONE/auth")" != 200 ]] || break
    [[ "$attempt" != 90 ]] || fail APP_DOWN
    sleep 2
  done
  [[ "$(docker exec postiz printenv META_MEDIA_ORIGIN || true)" == "$value" ]] ||
    fail SETTING_NOT_APPLIED
  UNDO=''
  echo "META_MEDIA_LINKS_OK ${1}"
}

status() {
  echo "DNS: $(dig +short A "$HOST" | tr '\n' ' ')"
  [[ -f "$SITE_FILE" ]] && echo 'caddy site: installed' || echo 'caddy site: none'
  echo "https://$HOST/privacy/ $(code "https://$HOST/privacy/")"
  echo "links for Meta: $(docker exec postiz printenv META_MEDIA_ORIGIN || true)"
  other_sites
}

main() {
  local command=${1:-}
  shift || true
  case "$command" in
    print-site) print_site; return ;;
    status) status; return ;;
    site | site-off | links) ;;
    *) fail 'usage: site <node IPv4> | site-off | links on|off | status | print-site' ;;
  esac
  [[ "$TEST_MODE" == 1 || $EUID -eq 0 ]] || fail ROOT_REQUIRED
  exec 9> "$AUTODEPLOY_LOCK"
  flock -n 9 || fail 'DEPLOY_RUNNING: try again later'
  WORK=$(mktemp -d)
  trap finish EXIT
  trap 'exit 130' HUP INT TERM
  case "$command" in
    site) site_on "$@" ;;
    site-off) site_off ;;
    links) links "$@" ;;
  esac
}

main "$@"
