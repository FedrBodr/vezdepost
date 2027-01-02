#!/usr/bin/env bash
# Tests for 56-telegram-link-watchdog.sh. The stubs keep systemd, the tunnel and
# the answers of Telegram in files. Nothing here touches the real network.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/56-telegram-link-watchdog.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

UNIT=vezdepost-telegram-link
WRAPPER=udp2raw-tg-client

fail() { echo "FAIL: $CASE_NAME: $*" >&2; sed 's/^/  | /' "$CASE/out" >&2 2>/dev/null || true; exit 1; }
has() { grep -qF -- "$1" "$2" || fail "$3 (missing '$1' in ${2##*/})"; }
hasnt() { ! grep -qF -- "$1" "$2" 2>/dev/null || fail "$3 (unexpected '$1' in ${2##*/})"; }
restarts() { grep -c "^systemctl restart $WRAPPER\$" "$CASE/calls" || true; }
alerts() { cat "$LOG" 2>/dev/null | grep -c ' ALERT: ' || true; }

setup_case() {
  CASE_NAME=$1
  CASE=$TMP_DIR/$1
  ROOT=$CASE/root
  STATE=$ROOT/run/$UNIT
  LOG=$ROOT/var/log/$UNIT.log
  mkdir -p "$CASE/bin" "$CASE/active" "$CASE/enabled" "$ROOT/run" "$ROOT/var/log" \
    "$ROOT/usr/local/sbin" "$ROOT/etc/systemd/system"
  : >"$CASE/calls"; : >"$CASE/out"
  echo 127.0.0.1:51821 >"$CASE/endpoint"
  # a real 90 s wait would make the tests slow
  sed 's/^RECOVERY_SECONDS=90$/RECOVERY_SECONDS=1/' "$SCRIPT" >"$CASE/new.sh" 2>/dev/null || fail 'script is missing'

  # "$CASE/dead": regex of probes that do not answer ("<from> <url>")
  cat >"$CASE/bin/answers" <<'STUB'
#!/usr/bin/env bash
echo "probe $*" >>"$CASE/calls"
[[ ! -s $CASE/dead || ! "$*" =~ $(cat "$CASE/dead") ]]
STUB
  cat >"$CASE/bin/docker" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  'exec postiz true') [[ ! -e $CASE/no-container ]] ;;
  'exec postiz node -e '*)
    [[ ! -e $CASE/container-dies ]] || touch "$CASE/no-container"
    [[ ! -e $CASE/no-container ]] || exit 1
    if answers container "${@: -1}"; then echo 302; else echo 000; fi ;;
  *) echo "UNEXPECTED docker $*" >>"$CASE/calls"; exit 99 ;;
esac
STUB
  cat >"$CASE/bin/curl" <<'STUB'
#!/usr/bin/env bash
case " $* " in *' --interface tg '*) from=tg ;; *' -6 '*) from=ipv6 ;; *) from=host ;; esac
[[ ! -e $CASE/no-dns ]] || { printf 000; exit 6; }
if answers "$from" "${@: -1}"; then printf 302; else printf 000; exit 28; fi
STUB
  cat >"$CASE/bin/awg" <<'STUB'
#!/usr/bin/env bash
[[ ! -e $CASE/no-interface ]] || { echo 'Unable to access interface: No such device' >&2; exit 1; }
case "$*" in
  'show tg endpoints') printf 'PEERKEY\t%s\n' "$(cat "$CASE/endpoint")" ;;
  'show tg latest-handshakes') printf 'PEERKEY\t%s\n' "$(($(date +%s) - 400))" ;;
  *) echo "UNEXPECTED awg $*" >>"$CASE/calls"; exit 99 ;;
esac
STUB
  cat >"$CASE/bin/systemctl" <<'STUB'
#!/usr/bin/env bash
echo "systemctl $*" >>"$CASE/calls"
words=(); now=
for w in "$@"; do case $w in --now) now=1 ;; --quiet) ;; *) words+=("$w") ;; esac; done
dir=$LINK_WATCHDOG_ROOT/etc/systemd/system
case "${words[0]}" in
  daemon-reload) ;;
  is-active) [[ -e $CASE/active/${words[1]} ]] ;;
  is-enabled) [[ -e $CASE/enabled/${words[1]} ]] ;;
  enable) [[ -f $dir/${words[1]} ]] || exit 1; touch "$CASE/enabled/${words[1]}" ;;
  disable) rm -f "$CASE/enabled/${words[1]}"; [[ -z $now ]] || rm -f "$CASE/active/${words[1]}" ;;
  stop) rm -f "$CASE/active/${words[1]}" ;;
  restart)
    if [[ ${words[1]} == udp2raw-tg-client ]]; then
      ls "$LINK_WATCHDOG_ROOT/run/vezdepost-telegram-link" >"$CASE/state-at-restart"
      [[ ! -e $CASE/restart-helps ]] || rm -f "$CASE/dead"
      [[ ! -e $CASE/restart-fails ]] || exit 1
    else touch "$CASE/active/${words[1]}"; fi ;;
  start)
    [[ ${words[1]} == vezdepost-telegram-link.service && ! -e $CASE/service-fails ]] || exit 1
    bash "$LINK_WATCHDOG_ROOT/usr/local/sbin/vezdepost-telegram-link" check ;;
  *) echo "UNEXPECTED systemctl $*" >>"$CASE/calls"; exit 99 ;;
esac
STUB
  # every outside command must have a limit; HANG: regex of commands that run into it
  cat >"$CASE/bin/timeout" <<'STUB'
#!/usr/bin/env bash
echo "timeout $*" >>"$CASE/calls"
[[ "$1" == -k ]] || { echo "UNEXPECTED timeout $*" >>"$CASE/calls"; exit 99; }
shift 3
[[ -z "${HANG:-}" || ! "$*" =~ $HANG ]] || exit 124
exec "$@"
STUB
  # macOS has no flock; on Linux the real one is used
  # shellcheck disable=SC2016 # expanded by the stub
  command -v flock >/dev/null || printf '#!/usr/bin/env bash\n[[ ! -e $CASE/locked-$2 ]]\n' >"$CASE/bin/flock"
  # shellcheck disable=SC2016 # expanded by the stub
  printf '#!/usr/bin/env bash\necho "sleep $*" >>"$CASE/calls"\n' >"$CASE/bin/sleep"
  printf '#!/usr/bin/env bash\necho 0\n' >"$CASE/bin/id"
  chmod +x "$CASE/bin/"*
}

# shellcheck disable=SC2097,SC2098 # the stubs need both
run() { PATH="$CASE/bin:$PATH" CASE=$CASE LINK_WATCHDOG_ROOT=$ROOT bash "${FROM:-$CASE/new.sh}" "$@" >"$CASE/out" 2>&1; }
check() { run check || fail "${1:-check failed}"; }
all_dead() { echo 'container|tg' >"$CASE/dead"; }
ago() { echo $(($(date +%s) - $1)); }
installed() { find "$CASE/enabled" "$CASE/active" "$ROOT/etc" "$ROOT/usr" -name "$UNIT*"; }
hold() { # lock file, descriptor the script uses for it
  if command -v flock >/dev/null; then exec 7>>"$1"; flock -n 7; else touch "$CASE/locked-$2"; fi
}
release() { exec 7>&-; rm -f "$CASE"/locked-*; }
no_surprises() { hasnt UNEXPECTED "$CASE/calls" 'a command the stubs do not know'; hasnt PEERKEY "$LOG" 'keys in the log'; }

test_healthy_link_is_silent() {
  setup_case healthy
  check
  [[ $(alerts) == 0 && $(restarts) == 0 ]] || fail 'nothing to do on a healthy link'
  [[ -e $STATE/pulse ]] || fail 'every check leaves a pulse'
  # one answer out of three is enough
  cat >"$CASE/bin/answers" <<'STUB'
#!/usr/bin/env bash
echo x >>"$CASE/tries"; [[ "$1" != container || $(wc -l <"$CASE/tries") -ge 3 ]]
STUB
  check
  [[ ! -e $STATE/bad ]] || fail 'one answer out of three is a live link'
  no_surprises
}

test_dead_tunnel_is_repaired_on_the_second_failure() {
  setup_case repaired
  all_dead; touch "$CASE/restart-helps"
  check
  [[ $(restarts) == 0 && $(alerts) == 0 ]] || fail 'one failure is not enough'
  check
  [[ $(restarts) == 1 ]] || fail 'the second failure restarts the wrapper'
  [[ $(alerts) == 1 ]] || fail 'one message about the failure and the repair'
  has 'связь вернулась' "$LOG" 'says it helped'
  has 'рукопожатие' "$LOG" 'keeps the handshake age for the analysis'
  check
  [[ $(restarts) == 1 && $(alerts) == 1 ]] || fail 'quiet after the repair'
  hasnt awg-quick "$CASE/calls" 'the interface is not touched'
  hasnt meta-egress "$CASE/calls" 'the Meta unit is not touched'
  no_surprises
}

test_failures_must_be_in_a_row() {
  setup_case flapping
  for _ in 1 2 3; do all_dead; check; rm "$CASE/dead"; check; done
  [[ $(restarts) == 0 && $(alerts) == 0 ]] || fail 'bad, good, bad is not a failure'
}

test_old_failure_does_not_count() {
  setup_case old-failure
  all_dead; check
  ago 3600 >"$STATE/failed-at"; check
  [[ $(restarts) == 0 && $(alerts) == 0 ]] || fail 'the watchdog was stopped in between, these are not two in a row'
  check
  [[ $(restarts) == 1 ]] || fail 'the next one is the second'
}

test_attempts_are_limited() {
  setup_case limited
  all_dead
  check; check
  [[ $(restarts) == 1 && $(alerts) == 1 ]] || fail 'first attempt'
  has "systemctl restart awg-quick@tg" "$LOG" 'gives the command for a human'
  for _ in 1 2 3; do check; done
  [[ $(restarts) == 1 && $(alerts) == 1 ]] || fail 'no circle of restarts or messages'
  ago 3500 >"$STATE/last-attempt"; check; [[ $(restarts) == 1 ]] || fail 'not before an hour'
  ago 3700 >"$STATE/last-attempt"; check; [[ $(restarts) == 2 ]] || fail 'second attempt after an hour'
  ago 10700 >"$STATE/last-attempt"; check; [[ $(restarts) == 2 ]] || fail 'not before three hours'
  ago 10900 >"$STATE/last-attempt"; check; [[ $(restarts) == 3 ]] || fail 'third attempt after three hours'
  ago 21500 >"$STATE/last-attempt"; check; [[ $(restarts) == 3 ]] || fail 'not before six hours'
  ago 21700 >"$STATE/last-attempt"; check; [[ $(restarts) == 4 ]] || fail 'fourth attempt after six hours'
  ago 999999 >"$STATE/last-attempt"; check; check
  [[ $(restarts) == 4 ]] || fail 'four attempts at most'
  has 'больше не перезапускаю' "$LOG" 'says that it gave up'
  [[ $(alerts) == 2 ]] || fail 'giving up is reported once'
  rm "$CASE/dead"; check
  has 'снова отвечает' "$LOG" 'recovery reported'
  [[ $(alerts) == 3 ]] || fail 'recovery is reported once'
  check; [[ $(alerts) == 3 ]] || fail 'quiet after the recovery'
}

test_attempts_start_anew_only_after_a_stable_hour() {
  setup_case stable
  all_dead; touch "$CASE/restart-helps"; check; check
  all_dead; check; check
  [[ $(restarts) == 1 ]] || fail 'a second failure right after the repair waits for the pause'
  [[ $(alerts) == 2 ]] || fail 'but it is reported'
  has 'Следующая попытка' "$LOG" 'and says when the next attempt is'
  rm "$CASE/dead"; check
  ago 9999 >"$STATE/last-attempt"; check
  [[ -e $STATE/attempts ]] || fail 'one answer long after the attempt is not a stable hour'
  ago 3700 >"$STATE/good-since"; all_dead; check; rm "$CASE/dead"; check
  [[ -e $STATE/attempts ]] || fail 'a failure starts the hour anew'
  ago 3700 >"$STATE/good-since"; check
  [[ ! -e $STATE/attempts ]] || fail 'a stable hour clears the counter'
  all_dead; check; check
  [[ $(restarts) == 2 ]] || fail 'a new failure gets an attempt at once'
}

test_other_failures_do_not_restart() {
  local name dead text
  while IFS='|' read -r name dead text; do
    setup_case "$name"
    echo "${dead//;/|}" >"$CASE/dead"
    for _ in 1 2 3; do check; done
    [[ $(restarts) == 0 ]] || fail 'the tunnel is not to blame'
    [[ $(alerts) == 1 ]] || fail 'reported once'
    has "$text" "$LOG" 'names the culprit'
    no_surprises
  done <<'CASES'
container-net|container|сеть контейнера
telegram-down|telegram|другие адреса отвечают
linkedin-only|telegram;tg .*facebook|другие адреса отвечают
meta-only|telegram;tg .*linkedin|другие адреса отвечают
CASES
  setup_case dns
  all_dead; touch "$CASE/no-dns"; check; check
  [[ $(restarts) == 0 ]] || fail 'DNS is not the tunnel'
  has DNS "$LOG" 'names DNS'
}

test_verdict_may_change() {
  setup_case changes
  echo telegram >"$CASE/dead"; check; check
  all_dead; check
  [[ $(restarts) == 1 ]] || fail 'the tunnel died later'
  [[ $(alerts) == 2 ]] || fail 'the new culprit is reported'
  for _ in 1 2; do echo telegram >"$CASE/dead"; check; all_dead; check; done
  [[ $(alerts) == 2 ]] || fail 'going back and forth repeats nothing'
}

test_stopped_container_is_not_a_failure() {
  setup_case stopped
  touch "$CASE/no-container"
  check; check; check
  [[ $(restarts) == 0 && $(alerts) == 0 ]] || fail 'ops-alerts reports the container itself'
  [[ -e $STATE/pulse ]] || fail 'the watchdog is alive'
  rm "$CASE/no-container"
  all_dead; check; touch "$CASE/no-container"; check; rm "$CASE/no-container"; check
  [[ $(restarts) == 0 ]] || fail 'the count starts anew after a stop'
  setup_case dies-during-the-probe
  all_dead; check; touch "$CASE/container-dies"; check
  [[ $(restarts) == 0 && $(alerts) == 0 ]] || fail 'a container that stops during the probe is not a dead tunnel'
  setup_case hung-docker
  HANG='exec postiz true' check; HANG='exec postiz true' check
  [[ $(restarts) == 0 && $(alerts) == 0 ]] || fail 'a hung docker is not a dead tunnel'
  setup_case recreated
  all_dead; check; check; touch "$CASE/no-container"; check; rm "$CASE/no-container" "$CASE/dead"; check
  has 'снова отвечает' "$LOG" 'a deploy during the failure must not lose the recovery message'
}

test_wrapper_not_in_use() {
  setup_case direct
  echo 192.0.2.7:51821 >"$CASE/endpoint"
  all_dead; check; check
  [[ $(restarts) == 0 && $(alerts) == 1 ]] || fail 'the wrapper does not carry the tunnel'
  hasnt 192.0.2.7 "$LOG" 'no addresses in the message'
  setup_case no-interface
  touch "$CASE/no-interface"; all_dead; check; check
  [[ $(restarts) == 0 ]] || fail 'there is nothing to wrap'
  has 'systemctl start awg-quick@tg' "$LOG" 'gives the command'
}

test_meta_script_at_work() {
  setup_case meta-lock
  all_dead; hold "$ROOT/run/vezdepost-meta-egress.lock" 9
  check; check
  [[ $(restarts) == 0 && ! -e $STATE/attempts ]] || fail 'apply or undo of the Meta setup is running'
  release; check
  [[ $(restarts) == 1 ]] || fail 'the next check repairs'
}

test_attempt_is_written_before_the_restart() {
  setup_case written
  all_dead; check; check
  has attempts "$CASE/state-at-restart" 'a killed check must not lose the count'
  setup_case readonly
  all_dead; check
  mkdir "$STATE/attempts.new" "$STATE/attempts"
  if run check; then fail 'an unwritable state is an error'; fi
  [[ $(restarts) == 0 ]] || fail 'no restart without a record of it'
}

test_failed_restart_command() {
  setup_case restart-fails
  all_dead; touch "$CASE/restart-fails"
  check; check
  has 'не помог' "$LOG" 'reported as not helped'
  [[ -e $STATE/pulse ]] || fail 'the check goes to its end'
  setup_case restart-hangs
  all_dead; HANG='systemctl restart' check; HANG='systemctl restart' check
  has 'не помог' "$LOG" 'a hung restart is reported'
}

test_everything_outside_has_a_limit() {
  setup_case limits
  all_dead; check; check
  grep -q '^timeout -k .* docker exec postiz true' "$CASE/calls" || fail 'docker exec has a limit'
  grep -q '^timeout -k .* docker exec postiz node' "$CASE/calls" || fail 'the probe has a limit'
  grep -q "^timeout -k .* systemctl restart $WRAPPER" "$CASE/calls" || fail 'the restart has a limit'
}

test_unwritable_log_does_not_stop_the_repair() {
  setup_case full-disk
  mkdir "$LOG"
  all_dead; touch "$CASE/restart-helps"; check; check
  [[ $(restarts) == 1 ]] || fail 'repair works without the log'
  has 'ALERT' "$CASE/out" 'the event is in the journal anyway'
  rm "$CASE/restart-helps"; all_dead; check; check
  rmdir "$LOG"; check
  has 'ALERT' "$LOG" 'a message that was not written is repeated'
}

test_alert_path_over_ipv6() {
  setup_case ipv6
  echo ipv6 >"$CASE/dead"
  check; [[ $(alerts) == 0 ]] || fail 'one lost probe is not a failure'
  check; check; [[ $(alerts) == 1 ]] || fail 'reported once'
  has IPv6 "$LOG" 'names the path'
  rm "$CASE/dead"; check; check
  [[ $(alerts) == 2 ]] || fail 'recovery reported once'
  setup_case ipv6-with-telegram
  echo telegram >"$CASE/dead"; check; check
  hasnt IPv6 "$LOG" 'not judged while Telegram itself is silent'
}

test_parallel_check_steps_aside() {
  setup_case parallel
  all_dead; check; rm "$STATE/pulse"; hold "$ROOT/run/$UNIT.lock" 8; check; release
  [[ $(restarts) == 0 ]] || fail 'only one check at a time'
  [[ ! -e $STATE/pulse ]] || fail 'a check that stepped aside has checked nothing'
}

test_install_and_uninstall() {
  setup_case install
  run install || fail 'install failed'
  [[ "$(tail -1 "$CASE/out")" == TELEGRAM_LINK_OK* ]] || fail 'last line is the verdict'
  cmp -s "$CASE/new.sh" "$ROOT/usr/local/sbin/$UNIT" || fail 'the copy is installed'
  [[ -e $CASE/enabled/$UNIT.timer && -e $CASE/active/$UNIT.timer ]] || fail 'the timer is on'
  has 'OnCalendar=*:2/5' "$ROOT/etc/systemd/system/$UNIT.timer" 'every five minutes, between the runs of ops-alerts'
  has TimeoutStartSec= "$ROOT/etc/systemd/system/$UNIT.service" 'a hung check is killed'
  has "$ROOT/usr/local/sbin/$UNIT check" "$ROOT/etc/systemd/system/$UNIT.service" 'the unit runs the copy'
  run install || fail 'repeat failed'
  run status || fail 'status failed'
  has 'container -> https://api.telegram.org/ 302' "$CASE/out" 'status shows the probes'
  FROM=$ROOT/usr/local/sbin/$UNIT run uninstall || fail 'uninstall failed'
  [[ -z $(installed) ]] || fail 'nothing is left'
  [[ ! -e $STATE ]] || fail 'the state is removed'
  hasnt "restart $WRAPPER" "$CASE/calls" 'the tunnel is not touched'
  run uninstall || fail 'a second uninstall is harmless'
  no_surprises
}

test_install_refuses_a_broken_link() {
  setup_case install-dead
  all_dead
  if run install; then fail 'must refuse'; fi
  [[ -z $(installed) ]] || fail 'nothing is installed'
  setup_case install-direct
  echo 192.0.2.7:51821 >"$CASE/endpoint"
  if run install; then fail 'must refuse without the wrapper'; fi
  setup_case install-service
  touch "$CASE/service-fails"
  if run install; then fail 'must fail'; fi
  [[ ! -e $CASE/enabled/$UNIT.timer && ! -e $ROOT/usr/local/sbin/$UNIT ]] || fail 'a failed install removes itself'
}

# names of tests as arguments: run only these
# shellcheck disable=SC2046 # one word per test
[[ $# -gt 0 ]] || set -- $(declare -F | awk '$3 ~ /^test_/ {print $3}')
for t in "$@"; do "$t"; done
echo "56-telegram-link-watchdog.spec.sh: all tests passed ($#)"
