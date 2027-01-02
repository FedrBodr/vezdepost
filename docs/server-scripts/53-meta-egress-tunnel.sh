#!/usr/bin/env bash
# Send the postiz container's own calls to Meta (Facebook, Instagram, Threads)
# through the existing EU tunnel `tg`.
#
# Why: the direct path drops TLS handshakes with instagram/facebook names on
# most Meta addresses (VEZ-33, 2027-01-01). Spec:
# docs/superpowers/specs/2027-01-01-meta-egress-tunnel-design.md
#
# Only the Docker network postiz goes out through is routed: a policy rule bound
# to its subnet and bridge looks up table 178, which holds four Meta nets. The
# main table, tg.conf and the other projects on the host are not touched, and
# the host itself keeps the direct path (a plain curl to Instagram from the host
# still hangs). Replies to inbound connections keep leaving through the uplink:
# the rule of script 33 (pref 1000) comes first.
#
# A systemd unit restores the setup after a reboot or a restart of the tunnel.
# If the tunnel dies, Meta stops answering and ops-alerts.sh reports it; back to
# the direct path: systemctl stop vezdepost-meta-egress (until the next restart of
# the tunnel or reboot; for good: systemctl disable --now, which mutes the alert)
#
# Run from a file, not stdin:
#   bash 53-meta-egress-tunnel.sh apply     rolls back by itself on any failure
#   /usr/local/sbin/vezdepost-meta-egress status | check | undo
# If this script is broken:
#   while ip -4 rule del pref 1010; do :; done; systemctl disable --now vezdepost-meta-egress
set -euo pipefail

IFACE=tg
PREFIXES="57.144.0.0/14 157.240.0.0/17 157.240.192.0/18 163.70.128.0/17"
META_HOSTS="graph.facebook.com graph.threads.net graph.instagram.com api.instagram.com"
OTHER_URLS="https://api.telegram.org/ https://api.linkedin.com/v2/userinfo"
TELEGRAM_NET=149.154.160.0/20
TABLE=178
PREF=1010
INBOUND_MARK=0x177
INBOUND_UNIT=vezdepost-inbound-return-route
# containers announce MSS 1460, the tunnel carries 1300: see script 51
MSS=1240
MARK=vezdepost-meta
CONTAINER=postiz
ROLLBACK_AFTER=10min

ROOT=${META_EGRESS_ROOT:-} # tests only
UNIT=vezdepost-meta-egress
SELF=$ROOT/usr/local/sbin/$UNIT
UNIT_FILE=$ROOT/etc/systemd/system/$UNIT.service
CONF=$ROOT/etc/amnezia/amneziawg/$IFACE.conf
BACKUP_ROOT=$ROOT/root/backups
LOCK=$ROOT/run/$UNIT.lock

fail() { printf 'META_EGRESS_FAILED %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail 'run as root'

# --- the tunnel peer -------------------------------------------------------
allowed() { awg show "$IFACE" allowed-ips | cut -f2- | tr ' ' '\n' | sed '/^$/d'; }
# shellcheck disable=SC2086 # one line per net
nets() { printf '%s\n' $PREFIXES; }
foreign_allowed() { allowed | grep -vxF -f <(nets); }

set_allowed() { # awg replaces the whole list, and it also holds Telegram
  local want=$1
  grep -qxF "$TELEGRAM_NET" <<<"$want" || fail 'refusing to write a peer list without Telegram'
  awg set "$IFACE" peer "$(awg show "$IFACE" peers)" allowed-ips "$(paste -sd, - <<<"$want")"
  [ "$(allowed | sort)" = "$(sort <<<"$want")" ] || fail 'the peer list is not what was written'
}
peer_has_all() { ! grep -qvxF -f <(allowed) <<<"$(nets)"; }
peer_add() { peer_has_all || set_allowed "$(foreign_allowed; nets)"; }
peer_del() { ! grep -qxF -f <(nets) <<<"$(allowed)" || set_allowed "$(foreign_allowed)"; }

# --- MSS, table, rule ------------------------------------------------------
mss_rules() {
  local p
  for p in $PREFIXES; do
    echo "FORWARD -o $IFACE -d $p -p tcp --tcp-flags SYN,RST SYN -m comment --comment $MARK -j TCPMSS --set-mss $MSS"
    echo "FORWARD -i $IFACE -s $p -p tcp --tcp-flags SYN,RST SYN -m comment --comment $MARK -j TCPMSS --set-mss $MSS"
  done
}
mss() { # -C: all present, -A: add the missing ones
  local rule
  while read -r rule; do
    # shellcheck disable=SC2086 # the rule is a list of arguments
    iptables -w 5 -t mangle -C $rule 2>/dev/null || { [ "$1" = -A ] && iptables -w 5 -t mangle -A $rule; } || return 1
  done < <(mss_rules)
}
mss_live() { iptables -w 5 -t mangle -S FORWARD | grep -- "--comment $MARK " || true; }
mss_del() {
  local rule
  while read -r rule; do
    # shellcheck disable=SC2086 # the rule is a list of arguments
    [ -z "$rule" ] || iptables -w 5 -t mangle -D ${rule#-A }
  done < <(mss_live)
}

table() { ip -4 route show table "$TABLE" 2>/dev/null || true; }
# a rule whose bridge is gone is shown with "[detached]", which `ip rule del` rejects
rules() { ip -4 rule show | sed -n "s/^$PREF:[[:space:]]*//p" | sed 's/ \[detached\]//; s/ *$//'; }

# --- who goes through the tunnel -------------------------------------------
container_ip() { # the address postiz reaches Meta from; no packet is sent
  docker exec "$CONTAINER" node -e '
    const s = require("dgram").createSocket("udp4");
    s.connect(443, "57.144.0.1", () => { console.log(s.address().address); s.close(); });'
}
network_of() { # address
  docker inspect -f '{{range $n, $c := .NetworkSettings.Networks}}{{$n}} {{$c.IPAddress}}{{"\n"}}{{end}}' "$CONTAINER" |
    awk -v ip="$1" '$2 == ip {print $1}'
}
subnet_of() { docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{"\n"}}{{end}}' "$1" | grep -v -e : -e '^$'; }
route_dev() { awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}'; }
uplink() { ip -4 route show default | route_dev; }
rule_for() { # network
  local subnet bridge
  subnet=$(subnet_of "$1") || fail "no IPv4 subnet for the Docker network $1"
  [ "$(wc -l <<<"$subnet")" -eq 1 ] || fail "expected one IPv4 subnet in $1"
  bridge=$(ip -4 route show "$subnet" | route_dev)
  [ -n "$bridge" ] && [ "$bridge" != "$(uplink)" ] || fail "no bridge for $subnet"
  echo "from $subnet iif $bridge lookup $TABLE"
}
container_project() { docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$1"; }
strangers() { # network: containers of other projects in it
  local name names own
  own=$(container_project "$CONTAINER") || return 1
  names=$(docker network inspect -f '{{range .Containers}}{{.Name}}{{"\n"}}{{end}}' "$1") || return 1
  for name in $names; do
    [ "$(container_project "$name")" = "$own" ] || echo "$name"
  done
}

# Replies to connections Meta opens to us must keep leaving through the uplink.
inbound_paths() { # optional: "from <container> iif <bridge>", as Caddy's replies travel
  local p
  for p in $PREFIXES; do
    # shellcheck disable=SC2086 # selector words
    echo "${p%.*}.1 $(ip -4 route get "${p%.*}.1" ${1:-} mark "$INBOUND_MARK" | route_dev)"
  done
}
inbound_ok() {
  # no `cmd | grep -q`: with pipefail an early match makes the whole pipe fail
  grep -q "^1000:.*fwmark $INBOUND_MARK" <<<"$(ip -4 rule show)" || return 1
  ! grep -qv " $(uplink)$" <<<"$(inbound_paths "${1:-}")"
}

# --- what the unit runs ----------------------------------------------------
down() { # back to the direct path; the peer list and MSS rules route nothing
  while ip -4 rule del pref "$PREF" 2>/dev/null; do :; done
  ip -4 route flush table "$TABLE" 2>/dev/null || true
}
up() { # Docker network; the rule goes last, it is what moves the traffic
  local want old p
  trap down EXIT
  inbound_ok || fail "the rule of script 33 is missing: restart $INBOUND_UNIT first"
  want=$(rule_for "$1")
  mss -A
  peer_add
  for p in $PREFIXES; do ip -4 route replace "$p" dev "$IFACE" table "$TABLE"; done
  # shellcheck disable=SC2086 # selector words
  grep -qxF "$want" <<<"$(rules)" || ip -4 rule add $want pref "$PREF"
  while read -r old; do
    # shellcheck disable=SC2086 # selector words
    [ -z "$old" ] || [ "$old" = "$want" ] || ip -4 rule del $old pref "$PREF"
  done < <(rules)
  trap - EXIT
}
complete() { # Docker network: says what is missing
  local p want live
  systemctl is-active --quiet "$UNIT" || { echo "  unit $UNIT is not active"; return 1; }
  want=$(rule_for "$1") || return 1
  [ "$(rules)" = "$want" ] || { echo '  the routing rule is missing or stale'; return 1; }
  live=$(table)
  for p in $PREFIXES; do
    grep -q "^$p dev $IFACE" <<<"$live" || { echo "  no route for $p"; return 1; }
  done
  conf_clean || return 1
  peer_has_all || { echo '  the peer does not accept every Meta net'; return 1; }
  mss -C || { echo '  MSS rules are missing'; return 1; }
  inbound_ok || { echo '  replies to inbound connections would not use the uplink'; return 1; }
}
conf_clean() { # script 51 saves the whole live list, ours included, into tg.conf
  local rc=0
  grep -qF -f <(nets) "$CONF" || rc=$?
  case $rc in
    1) return 0 ;;
    0) echo '  Meta nets are in tg.conf: a tunnel restart would route them for the whole host; delete them from AllowedIPs there' ;;
    *) echo '  cannot read tg.conf' ;;
  esac
  return 1
}
unit_network() { sed -n 's/^ExecStart=.* up //p' "$UNIT_FILE" 2>/dev/null || true; }

# --- probes: any HTTP status is an answer ----------------------------------
via_host() { curl -4 -s -o /dev/null --connect-timeout 5 -m 8 -w '%{http_code}' "$1" 2>/dev/null || true; }
via_tg() { curl -4 --interface "$IFACE" -s -o /dev/null --connect-timeout 5 -m 8 -w '%{http_code}' "$1" 2>/dev/null || true; }
via_container() { # 3 s also catches the stall of about 4 s without the MSS rules
  # exit at once: an idle or hanging socket would keep node alive for seconds
  docker exec "$CONTAINER" node -e '
    fetch(process.argv[1], { redirect: "manual", signal: AbortSignal.timeout(3000) })
      .then((r) => r.status, () => "000")
      .then((code) => { console.log(code); process.exit(); });
  ' "$1" 2>/dev/null || echo 000
}
probe() { # from, url, tries: every try must answer
  local i code
  for ((i = 1; i <= $3; i++)); do
    code=$("via_$1" "$2")
    [[ "$code" =~ ^[1-5][0-9][0-9]$ ]] || { echo "  FAIL $1 $2 try $i -> ${code:-000}"; return 1; }
  done
  echo "  ok   $1 $2 $3/$3"
}
others_answer() { # tries
  local url
  for url in $OTHER_URLS; do
    probe host "$url" "$1" || return 1
    probe container "$url" "$1" || return 1
  done
}
resolved() { # every IPv4 address postiz gets for the Meta hosts
  # shellcheck disable=SC2086 # one argument per host
  docker exec "$CONTAINER" node -e '
    const dns = require("dns").promises;
    Promise.all(process.argv.slice(1).map((h) => dns.lookup(h, { all: true, family: 4 })))
      .then((r) => console.log([...new Set(r.flat().map((a) => a.address))].join("\n")));
  ' $META_HOSTS
}
verify() { # Docker network: the whole setup, seen from postiz
  local ip host path addresses
  complete "$1" || return 1
  path="from $(container_ip) iif $(rule_for "$1" | awk '{print $4}')"
  inbound_ok "$path" || { echo '  replies of the postiz network would not use the uplink'; return 1; }
  addresses=$(resolved) && [ -n "$addresses" ] || { echo '  the Meta hosts do not resolve in postiz'; return 1; }
  for ip in $addresses; do
    # shellcheck disable=SC2086 # selector words
    [ "$(ip -4 route get "$ip" $path | route_dev)" = "$IFACE" ] || { echo "  a Meta host resolves to $ip, outside the routed nets"; return 1; }
  done
  for host in $META_HOSTS; do probe container "https://$host/" 5 || return 1; done
  others_answer 3
}

# --- removing and rolling back ---------------------------------------------
clean() { # every step runs even if the one before it failed
  down
  (peer_del) || true
  mss_del || true
}
leftovers() {
  rules; table; mss_live
  allowed | grep -xF -f <(nets) || true
}
install_file() { # source, target, mode: never leaves half a file
  install -m "$3" "$1" "$2.new" && mv -f "$2.new" "$2"
}
# Brings back what was there before this run: nothing, or the previous version.
rollback() { # backup folder
  local b=$1
  set +e
  trap '' INT TERM HUP PIPE
  # a hung apply that woke up after the timer did the work
  [ ! -f "$b/rolled-back" ] || { echo 'META_EGRESS_ROLLED_BACK earlier, by the timer' >&2; return; }
  {
    date -u
    systemctl stop "$UNIT"
    [ -f "$b/was-enabled" ] || systemctl disable "$UNIT"
    clean
    if [ -f "$b/previous.sh" ]; then
      install_file "$b/previous.sh" "$SELF" 755
      install_file "$b/previous.service" "$UNIT_FILE" 644
      systemctl daemon-reload
      [ ! -f "$b/was-enabled" ] || systemctl enable "$UNIT"
      [ ! -f "$b/was-active" ] || systemctl start "$UNIT"
    else
      rm -f "$SELF" "$UNIT_FILE"
      systemctl daemon-reload
    fi
    touch "$b/rolled-back"
    systemctl stop "$UNIT-deadman.timer"
  } >>"$b/rollback.log" 2>&1
  if [ -f "$b/was-active" ]; then
    if bash "$SELF" in-place >>"$b/rollback.log" 2>&1; then echo 'META_EGRESS_ROLLED_BACK the previous setup is running again' >&2
    else echo "META_EGRESS_ROLLBACK_INCOMPLETE the previous setup is not running, see $b/rollback.log" >&2; fi
  elif [ -z "$(leftovers)" ]; then echo 'META_EGRESS_ROLLED_BACK Meta goes direct, as before' >&2
  else echo "META_EGRESS_ROLLBACK_INCOMPLETE run undo, see $b/rollback.log" >&2; fi
}
deadman() { # backup folder; started by the timer when apply neither finished nor rolled back
  local b=$1 pid
  [ ! -f "$b/accepted" ] && [ ! -f "$b/rolled-back" ] || return 0
  pid=$(cat "$b/pid")
  # a hung apply rolls back by itself on TERM; the timer waits for it
  ! grep -q ' apply' <<<"$(ps -o args= -p "$pid" 2>/dev/null)" || kill -TERM "$pid" || true
  exec 9>"$LOCK"
  flock -w 60 9 || true
  [ ! -f "$b/accepted" ] && [ ! -f "$b/rolled-back" ] || return 0
  rollback "$b"
}

# --- commands --------------------------------------------------------------
lock() {
  exec 9>"$LOCK"
  flock -n 9 || fail 'another apply or undo is running'
}
preflight() { # changes nothing; sets NETWORK
  local address found
  ! systemctl is-active --quiet "$UNIT-deadman.timer" || fail 'an earlier run waits for its rollback timer: wait for it or run undo'
  [ "$(awg show "$IFACE" peers | wc -l)" -eq 1 ] || fail 'expected exactly one peer'
  [ "$(sysctl -n net.ipv4.conf.all.rp_filter)" != 1 ] && [ "$(sysctl -n "net.ipv4.conf.$IFACE.rp_filter")" != 1 ] ||
    fail 'strict rp_filter would drop the replies coming through the tunnel'
  # the unit hangs on this one; SaveConfig would write the Meta nets into tg.conf
  systemctl is-active --quiet "awg-quick@$IFACE" || fail "awg-quick@$IFACE is not active"
  ! grep -qi '^[[:space:]]*SaveConfig[[:space:]]*=[[:space:]]*true' "$CONF" || fail 'tg.conf has SaveConfig = true'
  systemctl is-active --quiet "$INBOUND_UNIT" || fail "$INBOUND_UNIT (script 33) is not active"
  inbound_ok || fail 'replies to inbound connections would not use the uplink'
  conf_clean || fail 'clean tg.conf first'
  [ -z "$(rules | sed "/ lookup $TABLE\$/d")" ] || fail "rule pref $PREF is taken"
  [ -z "$(table | sed "/ dev $IFACE /d")" ] || fail "table $TABLE is taken"
  address=$(container_ip) || fail "$CONTAINER is not running"
  NETWORK=$(network_of "$address")
  [ -n "$NETWORK" ] || fail "no Docker network of $CONTAINER has the address $address"
  rule_for "$NETWORK" >/dev/null
  found=$(strangers "$NETWORK") || fail "cannot list the containers of $NETWORK"
  [ -z "$found" ] || fail "other projects are in the network $NETWORK: $found"
  others_answer 2 || fail 'the tunnel is unhealthy before the change'
}
write_unit() { # target
  cat >"$1" <<UNIT_EOF
# Managed by docs/server-scripts/53-meta-egress-tunnel.sh
[Unit]
Description=Route Meta traffic of the postiz network through the EU tunnel
After=awg-quick@$IFACE.service docker.service $INBOUND_UNIT.service
PartOf=awg-quick@$IFACE.service

[Service]
Type=oneshot
RemainAfterExit=yes
TimeoutStartSec=60
TimeoutStopSec=20
ExecStart=$SELF up $NETWORK
ExecStop=$SELF down

[Install]
WantedBy=awg-quick@$IFACE.service
UNIT_EOF
}
apply() {
  local b host conf_hash
  [ -f "$0" ] || fail 'run it from a file, not from stdin'
  lock
  preflight
  if cmp -s "$0" "$SELF" && [ "$(unit_network)" = "$NETWORK" ] && complete "$NETWORK" >/dev/null; then
    verify "$NETWORK" || fail 'the setup is in place but does not answer; nothing was changed'
    if ! systemctl is-enabled --quiet "$UNIT"; then # a reboot would send Meta direct, without an alert
      systemctl enable "$UNIT"
      echo 'META_EGRESS_OK already in place, the autostart was off and is on again'
      return
    fi
    echo 'META_EGRESS_OK already in place, nothing changed'
    return
  fi

  # from here any exit brings the previous state back; the timer does it if we are killed
  b=$BACKUP_ROOT/meta-egress-$(date -u +%Y%m%dT%H%M%SZ)-$$
  (umask 077; mkdir -p "$b")
  ip -4 route show table all >"$b/routes.txt"
  ip -4 rule show >"$b/rules.txt"
  iptables-save >"$b/iptables.txt"
  allowed >"$b/allowed-ips.txt"
  conf_hash=$(sha256sum <"$CONF")
  echo "$conf_hash" >"$b/tg.conf.sha256"
  echo "$$" >"$b/pid"
  install -m 755 "$0" "$b/script.sh"
  if [ -f "$SELF" ] && [ -f "$UNIT_FILE" ]; then
    cp -p "$SELF" "$b/previous.sh"
    cp -p "$UNIT_FILE" "$b/previous.service"
    ! systemctl is-enabled --quiet "$UNIT" || touch "$b/was-enabled"
    ! systemctl is-active --quiet "$UNIT" || touch "$b/was-active"
  fi
  systemd-run --quiet --collect --unit="$UNIT-deadman" --on-active="$ROLLBACK_AFTER" \
    --timer-property=AccuracySec=1s /bin/bash "$b/script.sh" deadman "$b"
  BACKUP=$b
  trap 'rollback "$BACKUP"' EXIT
  trap 'trap "" INT TERM HUP; exit 1' INT TERM HUP
  # the session is gone: drop the dead output first, or bash 5.3 skips the EXIT trap
  trap 'trap "" PIPE; exec >/dev/null; exit 1' PIPE
  echo "backup $b"

  if [ -f "$b/previous.sh" ]; then # every version removes its own nets
    # stop, not disable: a reboot forgets the timer, so the unit must still come up
    systemctl stop "$UNIT"
    bash "$b/previous.sh" clean
  fi
  # the peer accepts Meta, nothing is routed yet
  mss -A
  peer_add
  for host in $META_HOSTS; do probe tg "https://$host/" 5 || fail 'Meta does not answer through the tunnel'; done
  install_file "$b/script.sh" "$SELF" 755
  write_unit "$b/new.service"
  install_file "$b/new.service" "$UNIT_FILE" 644
  systemctl daemon-reload
  systemctl start "$UNIT"
  verify "$NETWORK" || fail 'the check after the switch did not pass'
  [ "$(sha256sum <"$CONF")" = "$conf_hash" ] || fail 'tg.conf changed during the run'

  systemctl enable "$UNIT"
  touch "$b/accepted"
  trap - EXIT INT TERM HUP PIPE
  systemctl stop "$UNIT-deadman.timer" "$UNIT-deadman.service" 2>/dev/null || true
  complete "$NETWORK" || fail 'accepted, but the state changed since: run status'
  echo 'META_EGRESS_OK Meta goes through the tunnel for the postiz network'
}
undo() {
  lock
  systemctl stop "$UNIT-deadman.timer" "$UNIT-deadman.service" 2>/dev/null || true
  systemctl disable --now "$UNIT" 2>/dev/null || true
  clean
  rm -f "$SELF" "$UNIT_FILE"
  systemctl daemon-reload
  [ -z "$(leftovers)" ] || fail "undo is incomplete: $(leftovers | paste -sd';' -)"
  probe host https://api.telegram.org/ 2 || fail 'removed, but Telegram does not answer: check the tunnel'
  conf_clean || fail 'removed, but tg.conf needs attention'
  echo 'META_EGRESS_REMOVED Meta goes direct'
}
check() { # for ops-alerts.sh: in place, and Meta answers postiz at least once in three tries
  local host i
  complete "$(unit_network)" || return 1
  for host in graph.instagram.com graph.facebook.com; do
    for i in 1 2 3; do
      ! probe container "https://$host/" 1 || continue 2
    done
    return 1
  done
}
in-place() { complete "$(unit_network)"; } # no probes; each version knows its own nets
status() {
  local host
  echo "rule: $(rules)"
  echo "table $TABLE:"; table
  echo "peer: $(allowed | paste -sd, -)"
  echo "tg.conf sha256: $(sha256sum <"$CONF")"
  echo 'replies to inbound connections (must be the uplink):'; inbound_paths
  if [ -f "$UNIT_FILE" ] && complete "$(unit_network)"; then echo 'setup: in place'; else echo 'setup: NOT in place, Meta goes direct'; fi
  host=$(strangers "$(unit_network)" 2>/dev/null) || host='unknown'
  echo "containers of other projects in the routed network: ${host:-none}"
  ! systemctl is-active --quiet "$UNIT-deadman.timer" || echo 'a rollback timer is pending'
  for host in $META_HOSTS; do
    probe tg "https://$host/" 2 || true
    probe container "https://$host/" 2 || true
  done
  others_answer 2 || true
}

case "${1:-}" in
  apply | undo | status | down | clean | in-place) "$1" ;;
  check) [ -f "$UNIT_FILE" ] || fail 'not installed'; check ;;
  up | deadman) [ -n "${2:-}" ] || fail "$1 needs an argument"; "$1" "$2" ;;
  *) fail 'usage: 53-meta-egress-tunnel.sh apply | status | check | undo' ;;
esac
