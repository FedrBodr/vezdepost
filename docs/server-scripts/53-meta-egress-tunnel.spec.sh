#!/usr/bin/env bash
# Tests for 53-meta-egress-tunnel.sh. The stubs keep the state of routes, rules,
# iptables, the tunnel peer and systemd in files, so every case can compare the
# whole state before and after. Nothing here touches the real network.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/53-meta-egress-tunnel.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

UNIT=vezdepost-meta-egress
NETS='57.144.0.0/14 157.240.0.0/17 157.240.192.0/18 163.70.128.0/17'
RULE='from 172.20.0.0/16 iif br-postiz lookup 178'

fail() { echo "FAIL: $CASE_NAME: $*" >&2; sed 's/^/  | /' "$CASE/out" >&2 2>/dev/null || true; exit 1; }
has() { grep -qF -- "$1" "$CASE/$2" || fail "$3 (missing '$1' in $2)"; }
hasnt() { ! grep -qF -- "$1" "$CASE/$2" 2>/dev/null || fail "$3 (unexpected '$1' in $2)"; }

setup_case() {
  CASE_NAME=$1
  CASE=$TMP_DIR/$1
  ROOT=$CASE/root
  mkdir -p "$CASE/bin" "$CASE/active" "$CASE/enabled" "$ROOT/etc/amnezia/amneziawg" \
    "$ROOT/etc/systemd/system" "$ROOT/usr/local/sbin" "$ROOT/root/backups" "$ROOT/run"
  printf '[Interface]\nPrivateKey = SECRETKEY\n[Peer]\nAllowedIPs = 149.154.160.0/20, 91.108.4.0/22, 104.18.41.41/32\n' \
    >"$ROOT/etc/amnezia/amneziawg/tg.conf"
  printf '149.154.160.0/20\n91.108.4.0/22\n104.18.41.41/32\n' >"$CASE/allowed"
  printf '1000:\tfrom all fwmark 0x177/0x177 lookup 177\n' >"$CASE/rules"
  printf -- '-P FORWARD ACCEPT\n-A FORWARD -d 104.18.41.41/32 -o tg -m comment --comment vezdepost-linkedin -j TCPMSS --set-mss 1240\n' >"$CASE/mangle"
  : >"$CASE/table"; : >"$CASE/calls"; : >"$CASE/out"
  touch "$CASE/active/vezdepost-inbound-return-route" "$CASE/active/awg-quick@tg"
  cp "$SCRIPT" "$CASE/new.sh" 2>/dev/null || fail 'script is missing'

  cat >"$CASE/bin/ip" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == -4 ]] && shift
case "$*" in
  'link show tg') exit 0 ;;
  'route show default') echo 'default via 192.0.2.1 dev eth0 proto static' ;;
  'route show 172.20.0.0/16') echo '172.20.0.0/16 dev br-postiz proto kernel scope link src 172.20.0.1' ;;
  'route show table 178') [[ -s $CASE/table ]] || { echo 'FIB table does not exist' >&2; exit 2; }; cat "$CASE/table" ;;
  'route show table all') cat "$CASE/table" ;;
  'route flush table 178') : >"$CASE/table" ;;
  'route replace '*' dev tg table 178')
    [[ "$3" != "${BAD_ROUTE:-}" ]] || exit 2
    grep -qxF "$3 dev tg scope link" "$CASE/table" || echo "$3 dev tg scope link" >>"$CASE/table" ;;
  'rule show') sort -n "$CASE/rules" | sed 's/iif br-gone/iif br-gone [detached]/' ;;
  *'[detached]'*) echo 'argument "[detached]" is wrong' >&2; exit 255 ;;
  'rule add '*' pref 1010') shift 2; r="$*"; printf '1010:\t%s\n' "${r% pref 1010}" >>"$CASE/rules" ;;
  'rule del pref 1010')
    n=$(grep -n '^1010:' "$CASE/rules" | head -1 | cut -d: -f1); [[ -n "$n" ]] || exit 2
    sed "${n}d" "$CASE/rules" >"$CASE/rules.new"; mv "$CASE/rules.new" "$CASE/rules" ;;
  'rule del '*' pref 1010')
    shift 2; r="$*"; grep -vxF "$(printf '1010:\t%s' "${r% pref 1010}")" "$CASE/rules" >"$CASE/rules.new"; mv "$CASE/rules.new" "$CASE/rules" ;;
  'route get '*)
    dev=eth0
    if [[ "$*" == *'mark 0x177'* ]]; then
      [[ -z "${INBOUND_BROKEN:-}" ]] || dev=tg
      [[ -z "${BRIDGE_REPLIES_BROKEN:-}" || "$*" != *'iif br-postiz'* ]] || dev=tg
      grep -q 0x177 "$CASE/rules" || dev=tg
    elif [[ "$*" == *'from 172.20.0.5 iif br-postiz'* ]] && grep -q 'from 172.20.0.0/16 iif br-postiz lookup 178' "$CASE/rules"; then
      case $3 in 57.14[4-7].* | 157.240.* | 163.70.*) [[ ! -s $CASE/table ]] || dev=tg ;; esac
    fi
    echo "$3 dev $dev src 192.0.2.2" ;;
  *) echo "ip stub: unexpected: $*" >&2; echo "UNEXPECTED ip $*" >>"$CASE/calls"; exit 99 ;;
esac
STUB
  cat >"$CASE/bin/iptables" <<'STUB'
#!/usr/bin/env bash
a="$*"; a=${a/-w 5 /}; a=${a/-t mangle /}
# the real iptables prints rules in its own order of options; the stub keeps them as given
case "$a" in
  '-S FORWARD') cat "$CASE/mangle" ;;
  '-C '*) grep -qxF -- "-A ${a#-C }" "$CASE/mangle" ;;
  '-A '*) echo "$a" >>"$CASE/mangle" ;;
  '-D '*) grep -qxF -- "-A ${a#-D }" "$CASE/mangle" || exit 1
    grep -vxF -- "-A ${a#-D }" "$CASE/mangle" >"$CASE/mangle.new"; mv "$CASE/mangle.new" "$CASE/mangle" ;;
  *) echo "UNEXPECTED iptables $*" >>"$CASE/calls"; exit 99 ;;
esac
STUB
  printf '#!/usr/bin/env bash\ncat "$CASE/mangle"\n' >"$CASE/bin/iptables-save"
  cat >"$CASE/bin/awg" <<'STUB'
#!/usr/bin/env bash
case "$1 $3" in
  'show peers') echo PEERKEY; [[ -z "${TWO_PEERS:-}" ]] || echo PEER2 ;;
  'show allowed-ips') printf 'PEERKEY\t%s\n' "$(paste -sd' ' "$CASE/allowed")" ;;
  'set peer') echo "awg set $6" >>"$CASE/calls"; tr ',' '\n' <<<"$6" >"$CASE/allowed"
    [[ -z "${PEER_LOSES:-}" ]] || sed "\\|^$PEER_LOSES\$|d" "$CASE/allowed" >"$CASE/a.new"
    [[ -z "${PEER_LOSES:-}" ]] || mv "$CASE/a.new" "$CASE/allowed" ;;
  *) echo "UNEXPECTED awg $*" >>"$CASE/calls"; exit 99 ;;
esac
STUB
  cat >"$CASE/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
echo "systemctl $*" >>"$CASE/calls"
if [[ -e $CASE/kill-in-rollback && "$*" == 'stop vezdepost-meta-egress' ]]; then
  for s in HUP TERM INT; do kill -"$s" "$(cat "$META_EGRESS_ROOT"/root/backups/*/pid)"; done
fi
words=(); now=
for w in "$@"; do case $w in --now) now=1 ;; -q | --quiet | --no-pager) ;; *) words+=("$w") ;; esac; done
unit=$META_EGRESS_ROOT/etc/systemd/system/vezdepost-meta-egress.service
run() { sed -n "s/^$1=//p" "$unit" | while read -r c; do PATH="$PATH" bash $c; done; }
stop() { case $1 in vezdepost-meta-egress) [[ ! -e $CASE/active/$1 ]] || run ExecStop ;; esac; rm -f "$CASE/active/$1"; }
case ${words[0]} in
  daemon-reload) ;;
  is-active) [[ -e $CASE/active/${words[1]%.service} ]] ;;
  is-enabled) [[ -e $CASE/enabled/${words[1]%.service} ]] ;;
  enable) [[ -f $unit ]] || exit 1; touch "$CASE/enabled/${words[1]}" ;;
  disable) rm -f "$CASE/enabled/${words[1]}"; [[ -z $now ]] || stop "${words[1]}" ;;
  start) [[ -f $unit ]] || exit 5; run ExecStart || exit 1; touch "$CASE/active/${words[1]}" ;;
  stop) for u in "${words[@]:1}"; do stop "$u"; done ;;
  *) echo "UNEXPECTED systemctl $*" >>"$CASE/calls"; exit 99 ;;
esac
STUB
  cat >"$CASE/bin/systemd-run" <<'STUB'
#!/usr/bin/env bash
echo "systemd-run $*" >>"$CASE/calls"
while [[ "$1" == --* ]]; do shift; done
printf '%s\n' "$*" >"$CASE/deadman"; touch "$CASE/active/vezdepost-meta-egress-deadman.timer"
STUB
  # "/bad": regex of probes that never answer; "/bad-after": only once traffic is switched
  cat >"$CASE/bin/answer" <<'STUB'
#!/usr/bin/env bash
[[ ! -s $CASE/bad || ! "$*" =~ $(cat "$CASE/bad") ]] || { echo 000; exit; }
if grep -q '^1010:' "$CASE/rules" && [[ -s $CASE/bad-after && "$*" =~ $(cat "$CASE/bad-after") ]]; then
  # one signal or several at once, as when a session dies
  [[ ! -e $CASE/kill-after ]] || for s in $(cat "$CASE/kill-after"); do kill -"$s" "$(cat "$META_EGRESS_ROOT"/root/backups/*/pid)"; done
  [[ ! -e $CASE/timer-was-here ]] || touch "$(ls -d "$META_EGRESS_ROOT"/root/backups/*)/rolled-back"
  echo 000; exit
fi
[[ ! -e $CASE/touch-conf ]] || ! grep -q '^1010:' "$CASE/rules" || echo '# edited' >>"$META_EGRESS_ROOT/etc/amnezia/amneziawg/tg.conf"
[[ ! -e $CASE/kill-on-tg || $1 != tg ]] || kill -KILL "$(cat "$(ls -t "$META_EGRESS_ROOT"/root/backups/*/pid | head -1)")"
echo 302
STUB
  cat >"$CASE/bin/curl" <<'STUB'
#!/usr/bin/env bash
[[ "$*" == *'--interface tg'* ]] && how=tg || how=host
printf '%s' "$(answer "$how" "${@: -1}")"
STUB
  cat >"$CASE/bin/docker" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  'exec postiz node -e '*dgram*) echo 172.20.0.5 ;;
  'exec postiz node -e '*'dns'*) printf '57.144.244.192\n%s\n' "${RESOLVED:-157.240.0.13}" ;;
  'exec postiz node -e '*) answer container "${@: -1}" ;;
  'inspect '*Networks*' postiz') printf 'app_postiz-network 172.20.0.5\ntemporal-network 172.21.0.9\n' ;;
  'inspect '*compose.project*) [[ "${@: -1}" == stranger ]] && echo another || echo app ;;
  'network inspect '*Subnet*' app_postiz-network') echo 172.20.0.0/16 ;;
  'network inspect '*Containers*' app_postiz-network') [[ -z "${DOCKER_BROKEN:-}" ]] || exit 1; printf 'postiz\ncaddy\n%s\n' "${STRANGER:-}" ;;
  *) echo "UNEXPECTED docker $*" >>"$CASE/calls"; exit 99 ;;
esac
STUB
  printf '#!/usr/bin/env bash\necho "${RP_FILTER:-2}"\n' >"$CASE/bin/sysctl"
  printf '#!/usr/bin/env bash\necho 0\n' >"$CASE/bin/id"
  printf '#!/usr/bin/env bash\n[[ -z "${LOCKED:-}" ]]\n' >"$CASE/bin/flock"
  command -v sha256sum >/dev/null || printf '#!/usr/bin/env bash\nshasum -a 256 "$@"\n' >"$CASE/bin/sha256sum"
  chmod +x "$CASE/bin/"*
}

run() { PATH="$CASE/bin:$PATH" CASE=$CASE META_EGRESS_ROOT=$ROOT bash "${FROM:-$CASE/new.sh}" "$@" >"$CASE/out" 2>&1; }
state() { # everything the script may change
  cat "$CASE/rules" "$CASE/table" "$CASE/mangle" "$ROOT/etc/amnezia/amneziawg/tg.conf"; sort "$CASE/allowed"
  (cd "$CASE" && ls active enabled root/usr/local/sbin root/etc/systemd/system)
  cat "$ROOT/usr/local/sbin/"* "$ROOT/etc/systemd/system/"* 2>/dev/null || true
}
unchanged() { diff "$CASE/before" <(state) >"$CASE/diff" || { cat "$CASE/diff" >&2; fail "$1"; }; }
telegram_always_allowed() { ! grep '^awg set' "$CASE/calls" | grep -qv '149.154.160.0/20' || fail 'a peer list without Telegram was written'; }
no_surprises() { hasnt UNEXPECTED calls 'a command the stubs do not know'; hasnt SECRETKEY out 'secret printed'; telegram_always_allowed; }
refused() { # the case must stop before the first change
  state >"$CASE/before"
  if run apply; then fail 'apply must refuse'; fi
  unchanged 'a refusal must change nothing'; hasnt 'systemd-run' calls 'no rollback timer on a refusal'; no_surprises
}
rolled_back() {
  state >"$CASE/before"
  if run apply; then fail 'apply must fail'; fi
  unchanged 'rollback must restore the state'; has 'systemd-run' calls 'the rollback timer was armed'; no_surprises
}
new_version() { sed 's/^MSS=1240$/MSS=1200/; s| 163.70.128.0/17"| 163.70.128.0/18"|' "$SCRIPT" >"$CASE/v2.sh"; ! cmp -s "$SCRIPT" "$CASE/v2.sh" || fail 'v2 is the same'; }

test_apply_routes_only_the_postiz_network() {
  setup_case apply
  cp "$ROOT/etc/amnezia/amneziawg/tg.conf" "$CASE/conf"
  run apply || fail 'apply failed'
  [[ "$(tail -1 "$CASE/out")" == META_EGRESS_OK* ]] || fail 'last line is the verdict'
  [[ "$(grep '^1010:' "$CASE/rules")" == "$(printf '1010:\t%s' "$RULE")" ]] || fail 'one rule, bound to the subnet and its bridge'
  for p in $NETS; do has "$p dev tg" table 'route in the own table'; has "$p" allowed 'peer accepts the net'; done
  [[ $(grep -c 'vezdepost-meta ' "$CASE/mangle") -eq 8 ]] || fail 'two MSS rules per net'
  has vezdepost-linkedin mangle 'LinkedIn rule kept'; has 104.18.41.41/32 allowed 'LinkedIn kept'
  cmp -s "$CASE/conf" "$ROOT/etc/amnezia/amneziawg/tg.conf" || fail 'tg.conf changed'
  [[ -e $CASE/enabled/$UNIT && -e $CASE/active/$UNIT ]] || fail 'unit enabled and active'
  [[ ! -e $CASE/active/$UNIT-deadman.timer ]] || fail 'rollback timer must be cancelled'
  grep -q "ExecStart=.* up app_postiz-network" "$ROOT/etc/systemd/system/$UNIT.service" || fail 'unit knows the network'
  no_surprises
}

test_traffic_moves_only_after_meta_answers_through_the_tunnel() {
  setup_case tunnel-first
  echo 'tg .*instagram' >"$CASE/bad"
  rolled_back
  hasnt "systemctl start $UNIT" calls 'traffic must not be switched'
}

test_refusals() {
  setup_case two-peers; TWO_PEERS=1 refused
  setup_case strict-rp; RP_FILTER=1 refused
  setup_case stranger; STRANGER=stranger refused; has stranger out 'names the foreign container'
  setup_case locked; LOCKED=1 refused
  setup_case inbound; INBOUND_BROKEN=1 refused
  setup_case no-unit-33; rm "$CASE/active/vezdepost-inbound-return-route"; refused
  setup_case no-rule-33; : >"$CASE/rules"; refused
}

test_more_refusals() {
  setup_case telegram-down; echo 'host .*telegram' >"$CASE/bad"; refused
  setup_case linkedin-down; echo 'container .*linkedin' >"$CASE/bad"; refused
  setup_case pref-taken; printf '1010:\tfrom 10.1.0.0/16 lookup 200\n' >>"$CASE/rules"; refused
  setup_case table-taken; echo '10.9.0.0/16 dev eth1' >"$CASE/table"; refused
  setup_case conf-has-meta; sed 's|104.18.41.41/32|57.144.0.0/14|' "$ROOT/etc/amnezia/amneziawg/tg.conf" >"$CASE/c"; cp "$CASE/c" "$ROOT/etc/amnezia/amneziawg/tg.conf"; refused
  setup_case no-tunnel-unit; rm "$CASE/active/awg-quick@tg"; refused
  setup_case save-config; echo 'SaveConfig = true' >>"$ROOT/etc/amnezia/amneziawg/tg.conf"; refused
  setup_case save-config-indented; printf ' \tSaveConfig=true\n' >>"$ROOT/etc/amnezia/amneziawg/tg.conf"; refused
  setup_case docker-broken; DOCKER_BROKEN=1 refused
  setup_case pending; touch "$CASE/active/$UNIT-deadman.timer"; refused
}

test_rollback_after_every_late_failure() {
  setup_case meta-container; echo 'container .*threads' >"$CASE/bad-after"; rolled_back
}

test_rollback_after_more_late_failures() {
  setup_case telegram-after; echo 'host .*telegram' >"$CASE/bad-after"; rolled_back
  setup_case linkedin-after; echo 'container .*linkedin' >"$CASE/bad-after"; rolled_back
  setup_case outside; RESOLVED=31.13.72.12 rolled_back; has 31.13.72.12 out 'names the address outside the nets'
  setup_case bridge-replies; BRIDGE_REPLIES_BROKEN=1 rolled_back
  setup_case peer-loses; PEER_LOSES=157.240.0.0/17 rolled_back; has 'not what was written' out 'the written list is read back'
  setup_case up-fails; BAD_ROUTE=157.240.192.0/18 rolled_back
  setup_case signal; echo 'container .*threads' >"$CASE/bad-after"; echo TERM >"$CASE/kill-after"; rolled_back
}

test_more_signals_do_not_stop_the_rollback() {
  setup_case signals
  echo 'container .*threads' >"$CASE/bad-after"; echo 'TERM HUP INT' >"$CASE/kill-after"; touch "$CASE/kill-in-rollback"
  rolled_back
  ls "$ROOT"/root/backups/*/rolled-back >/dev/null 2>&1 || fail 'the rollback must reach its end'
}

test_no_second_rollback_after_the_timer() {
  setup_case woken
  echo 'container .*threads' >"$CASE/bad-after"; touch "$CASE/timer-was-here"
  if run apply; then fail 'apply must fail'; fi
  hasnt 'systemctl stop vezdepost-meta-egress' calls 'the timer has already rolled back, another setup may be running by now'
  ! ls "$ROOT"/root/backups/*/rollback.log >/dev/null 2>&1 || fail 'no second rollback'
}

test_dropped_output_rolls_back() {
  setup_case pipe
  state >"$CASE/before"
  # the reader goes away in the middle, as when an ssh session without a terminal dies
  (PATH="$CASE/bin:$PATH" CASE=$CASE META_EGRESS_ROOT=$ROOT bash "$CASE/new.sh" apply 2>&1 || true) | head -7 >/dev/null || true
  has 'systemd-run' calls 'the session must die after the change began'
  ls "$ROOT"/root/backups/*/rolled-back >/dev/null 2>&1 || fail 'a lost session must roll back'
  unchanged 'a lost session must restore the state'
  no_surprises
}

test_timer_rolls_back_a_killed_run() {
  setup_case killed
  echo 'container .*threads' >"$CASE/bad-after"; echo KILL >"$CASE/kill-after"
  state >"$CASE/before"
  if run apply; then fail 'killed apply cannot succeed'; fi
  grep -q '^1010:' "$CASE/rules" || fail 'the case must die after the switch'
  rm "$CASE/kill-after"
  cmd=$(cat "$CASE/deadman"); cmd=${cmd#* }   # without the interpreter
  # shellcheck disable=SC2086 # the timer command is a list of arguments
  FROM=${cmd%% *} run ${cmd#* } || fail 'timer rollback failed'
  unchanged 'the timer must restore the state'; no_surprises
}

test_timer_leaves_an_accepted_run_alone() {
  setup_case accepted
  run apply || fail 'apply failed'
  state >"$CASE/before"
  cmd=$(cat "$CASE/deadman"); cmd=${cmd#* }
  # shellcheck disable=SC2086
  FROM=${cmd%% *} run ${cmd#* } || fail 'late timer must exit quietly'
  unchanged 'a late timer must not remove an accepted setup'
}

test_repeat_is_harmless() {
  setup_case repeat
  run apply || fail 'apply failed'
  state >"$CASE/before"; : >"$CASE/calls"
  run apply || fail 'repeat failed'
  unchanged 'repeat changes nothing'; hasnt 'awg set' calls 'no needless peer writes'; hasnt 'systemd-run' calls 'no timer'
  rm "$CASE/enabled/$UNIT"
  run apply || fail 'repeat with the autostart off failed'
  unchanged 'repeat turns the autostart on again and changes nothing else'; hasnt 'awg set' calls 'no needless peer writes'
  echo 'container .*threads' >"$CASE/bad"
  if run apply; then fail 'repeat must report the failure'; fi
  unchanged 'a failed repeat must keep the working setup'
}

test_upgrade() {
  setup_case upgrade
  new_version
  run apply || fail 'first version failed'
  state >"$CASE/before"
  echo 'container .*threads' >"$CASE/bad-after"
  if FROM=$CASE/v2.sh run apply; then fail 'upgrade must fail'; fi
  has 'the previous setup is running again' out 'the verdict judges the previous version by its own nets'
  unchanged 'a failed upgrade must bring the previous version back'
  rm "$CASE/bad-after"
  FROM=$CASE/v2.sh run apply || fail 'upgrade failed'
  hasnt 163.70.128.0/17 allowed 'the old net left the peer'; has 163.70.128.0/18 allowed 'the new net is there'
  hasnt 163.70.128.0/17 table 'the old route is gone'
  ! grep 'vezdepost-meta ' "$CASE/mangle" | grep -q 1240 || fail 'old MSS rules are gone'
  no_surprises
}

test_conf_edited_during_the_run() {
  setup_case conf-edited; touch "$CASE/touch-conf"
  if run apply; then fail 'a changed tg.conf must stop the run'; fi
  has 'tg.conf changed during the run' out 'says why'; hasnt '1010:' rules 'rolled back'
}

test_stdin_is_refused() {
  setup_case stdin
  state >"$CASE/before"
  if (cd "$CASE" && PATH="$CASE/bin:$PATH" CASE=$CASE META_EGRESS_ROOT=$ROOT bash -s apply <"$CASE/new.sh" >"$CASE/out" 2>&1); then fail 'stdin must be refused'; fi
  has 'from a file' out 'says how to run it'; unchanged 'nothing changed'
}

test_reboot_in_the_middle_of_an_upgrade() {
  setup_case reboot
  new_version
  run apply || fail 'apply failed'
  touch "$CASE/kill-on-tg"
  if FROM=$CASE/v2.sh run apply; then fail 'killed upgrade cannot succeed'; fi
  # a reboot forgets the timer; the unit must come up by itself
  [[ -e $CASE/enabled/$UNIT ]] || fail 'the unit must stay enabled during an upgrade'
}

test_undo_and_stop() {
  setup_case undo
  state >"$CASE/before"
  run apply || fail 'apply failed'
  PATH="$CASE/bin:$PATH" CASE=$CASE META_EGRESS_ROOT=$ROOT systemctl stop $UNIT
  hasnt '1010:' rules 'stop returns to the direct path'; has 57.144.0.0/14 allowed 'stop does not rewrite the peer'
  PATH="$CASE/bin:$PATH" CASE=$CASE META_EGRESS_ROOT=$ROOT systemctl start $UNIT
  has '1010:' rules 'start brings it back'
  FROM=$ROOT/usr/local/sbin/$UNIT run undo || fail 'undo failed'
  has META_EGRESS_REMOVED out 'undo verdict'; unchanged 'undo must restore the first state'
  run undo || fail 'a second undo is harmless'
  unchanged 'second undo changes nothing'; no_surprises
}

test_undo_reports_problems() {
  setup_case undo-conf
  run apply || fail 'apply failed'
  sed 's|104.18.41.41/32|104.18.41.41/32, 57.144.0.0/14|' "$ROOT/etc/amnezia/amneziawg/tg.conf" >"$CASE/c"; cp "$CASE/c" "$ROOT/etc/amnezia/amneziawg/tg.conf"
  if run undo; then fail 'undo must not hide Meta nets in tg.conf'; fi
  has 'AllowedIPs' out 'says what to clean'; hasnt '1010:' rules 'removed anyway'
  setup_case undo-telegram
  run apply || fail 'apply failed'
  echo 'host .*telegram' >"$CASE/bad"
  if run undo; then fail 'undo must notice dead Telegram'; fi
  setup_case undo-locked
  run apply || fail 'apply failed'
  state >"$CASE/before"
  if LOCKED=1 run undo; then fail 'undo must wait for apply'; fi
  unchanged 'a locked undo changes nothing'
}

test_up_by_hand() {
  setup_case up
  run apply || fail 'apply failed'
  sed 's/br-postiz/br-gone/' "$CASE/rules" >"$CASE/r"; cp "$CASE/r" "$CASE/rules"
  run up app_postiz-network || fail 'up must replace a rule of a removed bridge'
  [[ "$(grep '^1010:' "$CASE/rules")" == "$(printf '1010:\t%s' "$RULE")" ]] || fail 'only the current rule is left'
  grep '^1000:' "$CASE/rules" >"$CASE/rule33"; : >"$CASE/rules"
  if run up app_postiz-network; then fail 'up needs the rule of script 33'; fi
  hasnt '1010:' rules 'no rule without the one of script 33'
  cp "$CASE/rule33" "$CASE/rules"
  if BAD_ROUTE=157.240.0.0/17 run up app_postiz-network; then fail 'up must fail'; fi
  [[ ! -s $CASE/table ]] || fail 'a failed up must leave the direct path'
}

test_peer_guard() {
  setup_case guard
  run apply || fail 'apply failed'
  printf '104.18.41.41/32\n57.144.0.0/14\n' >"$CASE/allowed"; : >"$CASE/calls"
  if run undo; then fail 'undo must report the damaged list'; fi
  hasnt 'awg set' calls 'a list without Telegram is never written'
  hasnt '1010:' rules 'the direct path is back anyway'
}

test_check_and_status() {
  setup_case check
  if run check; then fail 'check fails without a setup'; fi
  run apply || fail 'apply failed'
  run check || fail 'check passes'
  run status || fail 'status failed'
  for p in 57.144.0.1 157.240.0.1 157.240.192.1 163.70.128.1; do has "$p" out 'status shows the reply path per net'; done
  echo 'container .*instagram' >"$CASE/bad"; if run check; then fail 'check sees a dead tunnel'; fi; rm "$CASE/bad"
  STRANGER=stranger run status || fail 'status failed'; has stranger out 'status names a foreign container'
  if INBOUND_BROKEN=1 run check; then fail 'check sees broken replies'; fi
  broken() { # file, sed expression, what, expected reason
    cp "$1" "$CASE/saved"; sed "$2" "$CASE/saved" >"$1"
    if run check; then fail "check sees $3"; fi
    has "$4" out "check names the reason: $3"; cp "$CASE/saved" "$1"
  }
  broken "$CASE/rules" 's/br-postiz/br-old/' 'a stale rule' 'rule is missing or stale'
  broken "$CASE/table" '/163.70/d' 'a missing route' 'no route'
  broken "$CASE/allowed" '/163.70/d' 'a peer without a net' 'the peer does not accept'
  broken "$CASE/mangle" '/163.70/d' 'missing MSS rules' 'MSS rules are missing'
  broken "$ROOT/etc/amnezia/amneziawg/tg.conf" 's|104.18.41.41/32|163.70.128.0/17|' 'Meta nets in tg.conf' 'tg.conf'
  mv "$ROOT/etc/amnezia/amneziawg/tg.conf" "$CASE/conf"; if run check; then fail 'an unreadable tg.conf is not a clean one'; fi
  has 'cannot read tg.conf' out 'names the reason'; mv "$CASE/conf" "$ROOT/etc/amnezia/amneziawg/tg.conf"
  rm "$CASE/active/$UNIT"; if run check; then fail 'check sees a stopped unit'; fi; touch "$CASE/active/$UNIT"
  run check || fail 'check passes again'
  no_surprises
}

# every case has its own folder, so they run side by side
pids=()
for t in $(declare -F | awk '$3 ~ /^test_/ {print $3}'); do "$t" & pids+=($!); done
failed=0
for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
[[ $failed == 0 ]] || exit 1
echo '53-meta-egress-tunnel.spec.sh: all tests passed'
