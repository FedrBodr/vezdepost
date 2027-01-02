#!/usr/bin/env bash
# media.vezdepost.ru: the address Facebook, Instagram and Threads download our
# files from (VEZ-33). The name points either at this server over IPv6 (AAAA) or
# at the EU node, which passes TLS here unopened (A); caddy is the same in both.
# Spec: docs/superpowers/specs/2027-01-02-meta-media-host-design.md
#
#   ssh vezdepost 'bash -s -- site <address>' < docs/server-scripts/55-meta-media-host.sh
#
#   site <IPv6|IPv4>  add the name to caddy; any failure puts the old state back.
#                     IPv6: of this server, IPv4: of the node. After a change of
#                     the DNS record run it again with the new address
#   site-off          remove it from caddy
#   links on|off      give Meta links on this name (META_MEDIA_ORIGIN in .env);
#                     recreates postiz, about a minute of 502. Run it detached
#                     (nohup), not inside an ssh session that may drop
#   status            read only
#   print-site        the caddy site, for checks outside the server
set -Eeuo pipefail
umask 077
trap '' PIPE

HOST=media.vezdepost.ru
ZONE=vezdepost.ru
REPO_DIR=${REPO_DIR:-/root/postiz-app}
CADDY_SITES_DIR=${CADDY_SITES_DIR:-/etc/caddy/sites}
AUTODEPLOY_LOCK=${AUTODEPLOY_LOCK:-/var/lock/vezdepost-autodeploy.lock}
AUTODEPLOY_STATE=${AUTODEPLOY_STATE:-/var/lib/vezdepost-deployed-rev}
WAIT=${META_MEDIA_WAIT:-180}
TEST_MODE=${META_MEDIA_TEST_MODE:-0}
SITE_FILE="$CADDY_SITES_DIR/media-vezdepost.caddy"
ENV_FILE="$REPO_DIR/.env"
# Backups and new files live next to the originals: a rollback is a bare mv and
# works on a full disk. Neither name matches *.caddy
SITE_BACKUP="$CADDY_SITES_DIR/.media-vezdepost.before"
SITE_NEW="$CADDY_SITES_DIR/.media-vezdepost.new"
ENV_BACKUP="$ENV_FILE.meta-media-before"
ENV_NEW="$ENV_FILE.meta-media-new"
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
  rm -f "$SITE_NEW" "$ENV_NEW"
  [[ -z "$WORK" ]] || rm -rf "$WORK"
  exit "$rc"
}

print_site() {
  cat <<'CADDY'
# Installed by docs/server-scripts/55-meta-media-host.sh, do not edit here
media.vezdepost.ru {
	import access_log
	import security_headers
	# the node passes TCP 443 only: no HTTP/3, no HTTP-01 on port 80;
	# over IPv6 the same settings work too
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
	# the two pages and their logo and icons
	@pages {
		method GET HEAD
		path /privacy /privacy/ /terms /terms/ /assets/*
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

# For curl --resolve, which wants IPv6 in brackets
bracketed() {
  [[ "$1" == *:* ]] && echo "[$1]" || echo "$1"
}

# HTTP code of a URL, 000 without an answer. $2: connect to this address,
# the rest goes to curl
code() {
  local url=$1 address=${2:-} name
  shift; shift || true
  name=${url#https://}
  name=${name%%/*}
  curl -s -o /dev/null -m 10 -w '%{http_code}' \
    ${address:+--resolve "$name:443:$(bracketed "$address")"} "$@" "$url" || true
}

# "<code> <bytes>" of a download from the media name
download() {
  local url=$1 address=$2
  shift 2
  curl -s -o /dev/null -m 60 -w '%{http_code} %{size_download}' \
    --resolve "$HOST:443:$(bracketed "$address")" "$@" "$url" || true
}

# Output to a file: docker dies on its first write to a dropped ssh session,
# and compose killed halfway leaves the app stopped
quiet() {
  local rc=0
  "$@" > "$WORK/log" 2>&1 || rc=$?
  [[ $rc == 0 ]] || tail -n 5 "$WORK/log" >&2 || true
  return "$rc"
}

reload_caddy() {
  quiet docker exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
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

# The name must have this record alone: with both, Meta picks the path itself
check_dns() {
  local address=$1 wanted=$2 other=$3 servers server found extra
  servers=$(dig +short NS "$ZONE")
  [[ -n "$servers" ]] || fail DNS_NO_SERVERS
  for server in $servers; do
    found=$(dig +short "$wanted" "$HOST" "@$server" | tr 'A-F' 'a-f')
    extra=$(dig +short "$other" "$HOST" "@$server")
    [[ "$found" == "$address" && -z "$extra" ]] ||
      fail "DNS_MISMATCH at $server: $wanted '$found', $other '$extra'"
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

# mv from a hidden name without .caddy: the watcher never sees half a file
put_site() {
  cat "$WORK/candidate/media-vezdepost.caddy" > "$SITE_NEW"
  cmp "$WORK/candidate/media-vezdepost.caddy" "$SITE_NEW"
  chmod 644 "$SITE_NEW"
  mv "$SITE_NEW" "$SITE_FILE"
}

undo_site() {
  echo 'Putting the previous caddy sites back' >&2
  if [[ -f "$SITE_BACKUP" ]]; then
    mv "$SITE_BACKUP" "$SITE_FILE"
  else
    rm -f "$SITE_FILE"
  fi
  reload_caddy || echo 'WARN caddy did not reload, check the other sites' >&2
  echo "app after the rollback: $(code "https://app.$ZONE/auth")" >&2
}

site_on() {
  local address=${1:-} mode own deadline attempt got path wanted kind before after
  own=$(ip -o addr show scope global)
  if [[ "$address" =~ ^[0-9a-f:]+:[0-9a-f:]+$ ]]; then
    mode='direct, IPv6'
    grep -qF " $address/" <<< "$own" || fail 'NOT_OUR_ADDRESS: IPv6 must be of this server'
    check_dns "$address" AAAA A
  elif [[ "$address" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
    mode='through the node'
    ! grep -qF " $address/" <<< "$own" || fail 'OUR_OWN_ADDRESS: IPv4 must be of the node'
    check_dns "$address" A AAAA
  else
    fail 'usage: site <IPv6 of this server | IPv4 of the node>'
  fi
  [[ "$(code "https://app.$ZONE/auth" "$address")" == 200 ]] || fail NODE_UNREACHABLE
  validate_site
  before=$(other_sites)

  if ! cmp -s "$WORK/candidate/media-vezdepost.caddy" "$SITE_FILE"; then
    rm -f "$SITE_BACKUP"
    if [[ -f "$SITE_FILE" ]]; then
      cp -p "$SITE_FILE" "$SITE_NEW"
      cmp "$SITE_FILE" "$SITE_NEW"
      mv "$SITE_NEW" "$SITE_BACKUP"
    fi
    UNDO=undo_site
    put_site
    reload_caddy || fail RELOAD_FAILED
  fi

  # the first start also gets the certificate
  deadline=$((SECONDS + WAIT))
  until [[ "$(code "https://$HOST/privacy/" "$address")" == 200 ]]; do
    [[ $SECONDS -lt $deadline ]] ||
      fail 'NO_ANSWER: no certificate? docker logs caddy; not more often than once an hour'
    sleep 2
  done
  while read -r path wanted; do
    got=$(code "https://$HOST$path" "$address" --path-as-is)
    [[ "$got" == "$wanted" ]] || fail "UNEXPECTED_CODE $path $got, expected $wanted"
  done <<'CODES'
/terms/ 200
/ 404
/auth 404
/api/user/self 404
/UPLOADS/ 404
/uploads/../auth 404
CODES
  got=$(code "https://$HOST/uploads/" "$address" -X POST)
  [[ "$got" == 404 ]] || fail "UNEXPECTED_CODE POST $got, expected 404"

  # a photo and a video, whole, against the size on the disk
  for kind in '*.jpg +300k' '*.mp4 +5M'; do
    read -r wanted path <<< "$(docker exec postiz find /uploads -type f \
      -name "${kind% *}" -size "${kind#* }" -size -20M -printf '%s %p\n' -quit)"
    if [[ -z "$path" ]]; then
      echo "WARN no ${kind% *} to check" >&2
      continue
    fi
    got=$(download "https://$HOST$path" "$address")
    [[ "$got" == "200 $wanted" ]] ||
      fail "FILE_DIFFERS ${kind% *}: got $got, expected 200 $wanted"
    got=$(download "https://$HOST$path" "$address" -r 0-1023)
    [[ "$got" == '206 1024' ]] || fail "RANGE_FAILED ${kind% *}: $got"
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
  rm -f "$SITE_BACKUP"
  echo "$after"
  echo "META_MEDIA_SITE_OK https://$HOST ($mode)"
}

site_off() {
  ! grep -qE "^META_MEDIA_ORIGIN=[\"']?[^\"']" "$ENV_FILE" ||
    fail 'LINKS_ARE_ON: run links off first'
  rm -f "$SITE_FILE"
  reload_caddy || fail RELOAD_FAILED
  other_sites
  echo META_MEDIA_SITE_REMOVED
}

recreate_postiz() {
  (cd "$REPO_DIR" && quiet docker compose up -d --no-deps postiz)
}

undo_links() {
  echo 'Putting the previous .env back' >&2
  mv "$ENV_BACKUP" "$ENV_FILE"
  recreate_postiz || echo 'WARN postiz was not recreated' >&2
  quiet "$REPO_DIR/deploy/check-readiness.sh" || echo 'WARN the app is not ready' >&2
}

links() {
  echo 'Putting the previous .env back' >&2
  put_env "$WORK/env.before"
  recreate_postiz || echo 'WARN postiz was not recreated' >&2
}

links() {
  local value='' rc=0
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
  [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || fail NO_ENV_FILE

  # cp -p keeps the owner and the mode; grep returns 1 when no line is left
  cp -p "$ENV_FILE" "$ENV_NEW"
  grep -av '^META_MEDIA_ORIGIN=' "$ENV_FILE" > "$ENV_NEW" || rc=$?
  [[ $rc -le 1 ]] || fail ENV_NOT_WRITTEN
  [[ -z "$value" ]] || echo "META_MEDIA_ORIGIN=$value" >> "$ENV_NEW"
  cp -p "$ENV_FILE" "$ENV_BACKUP"
  cmp "$ENV_FILE" "$ENV_BACKUP"

  UNDO=undo_links
  mv "$ENV_NEW" "$ENV_FILE"
  recreate_postiz || fail POSTIZ_NOT_RECREATED
  # the same check as after a deploy
  quiet "$REPO_DIR/deploy/check-readiness.sh" || fail APP_NOT_READY
  [[ "$(docker exec postiz printenv META_MEDIA_ORIGIN || true)" == "$value" ]] ||
    fail SETTING_NOT_APPLIED
  UNDO=''
  rm -f "$ENV_BACKUP"
  echo "META_MEDIA_LINKS_OK ${1}"
}

status() {
  echo "DNS: $({ dig +short A "$HOST"; dig +short AAAA "$HOST"; } | tr '\n' ' ')"
  [[ -f "$SITE_FILE" ]] && echo 'caddy site: installed' || echo 'caddy site: none'
  echo "https://$HOST/privacy/ $(code "https://$HOST/privacy/")"
  echo "links for Meta: $(docker exec postiz printenv META_MEDIA_ORIGIN || true)"
  other_sites
}

main() {
  local command=${1:-} tool
  shift || true
  case "$command" in
    print-site) print_site; return ;;
    status) status; return ;;
    site | site-off | links) ;;
    *) fail 'usage: site <IPv6|IPv4> | site-off | links on|off | status | print-site' ;;
  esac
  [[ "$TEST_MODE" == 1 || $EUID -eq 0 ]] || fail ROOT_REQUIRED
  for tool in curl dig docker flock git ip; do
    command -v "$tool" > /dev/null || fail "NO_TOOL $tool"
  done
  exec 9> "$AUTODEPLOY_LOCK"
  flock -n 9 || fail 'DEPLOY_RUNNING: try again later'
  WORK=$(mktemp -d)
  trap finish EXIT
  trap 'echo "META_MEDIA_FAILED unexpected error, line $LINENO" >&2' ERR
  trap 'exit 130' HUP INT TERM
  case "$command" in
    site) site_on "$@" ;;
    site-off) site_off ;;
    links) links "$@" ;;
  esac
}

main "$@"
