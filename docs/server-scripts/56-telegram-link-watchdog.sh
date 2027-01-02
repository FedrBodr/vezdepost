#!/usr/bin/env bash
# Watch the link between the postiz container and the Telegram API, and restart
# the transport of the EU tunnel `tg` when the tunnel went silent.
#
# Why: on 2026-12-16 the tunnel stopped carrying traffic for about 16 hours while
# systemd kept calling it active, so nothing restarted it (WOK-906). Spec:
# docs/superpowers/specs/2027-01-02-telegram-link-watchdog-design.md
#
# A systemd timer runs `check` every 5 minutes. Two failures in a row, and no
# other address answers through the tunnel either: restart udp2raw-tg-client, at
# most four times per failure with growing pauses. The interface, the routes, the
# peer and the Meta setup (script 53) stay as they are. In every other case it
# only reports. Messages are ALERT lines in the log, ops-alerts.sh delivers them.
#
# Run from a file, not stdin:
#   bash 56-telegram-link-watchdog.sh install
#   /usr/local/sbin/vezdepost-telegram-link check | status | uninstall
# Before any work on the tunnel:
#   systemctl stop vezdepost-telegram-link.timer vezdepost-telegram-link.service
set -euo pipefail

IFACE=tg
WRAPPER=udp2raw-tg-client
CONTAINER=postiz
TELEGRAM_URL=https://api.telegram.org/
# other addresses the tunnel carries (scripts 51 and 53)
WITNESS_URLS="https://api.linkedin.com/v2/userinfo https://graph.facebook.com/"
TRIES=3
# seconds since the previous attempt; the first one goes at once
PAUSES=(0 3600 10800 21600)
STABLE_AFTER=3600
RECOVERY_SECONDS=90
# an older failure is not the previous check: the watchdog was stopped in between
IN_A_ROW=900

ROOT=${LINK_WATCHDOG_ROOT:-} # tests only
UNIT=vezdepost-telegram-link
SELF=$ROOT/usr/local/sbin/$UNIT
UNIT_DIR=$ROOT/etc/systemd/system
STATE=$ROOT/run/$UNIT # tmpfs: a full disk must not stop the repair
LOCK=$ROOT/run/$UNIT.lock
META_LOCK=$ROOT/run/vezdepost-meta-egress.lock
LOG=$ROOT/var/log/$UNIT.log
REPO_COPY=$ROOT/root/postiz-app/docs/server-scripts/56-telegram-link-watchdog.sh

fail() { printf 'TELEGRAM_LINK_FAILED %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail 'run as root'

# stdout goes to the journal, so an event survives a full disk
note() {
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"
  echo "$line"
  LOGGED=yes
  { echo "$line" >>"$LOG"; } 2>/dev/null || LOGGED=
}
event() { note "ALERT: $*"; }

# --- state: one small file per fact ----------------------------------------
get() { cat "$STATE/$1" 2>/dev/null || true; }
put() { echo "$2" >"$STATE/$1.new" && mv -f "$STATE/$1.new" "$STATE/$1"; }
drop() {
  local name
  for name in "$@"; do rm -f "${STATE:?}/${name:?}"; done
}
since() { # file with a time: seconds passed
  local at
  at=$(get "$1")
  echo $(($(date +%s) - ${at:-0}))
}
report() { # kind, text: once per kind until the link is back
  local kinds
  kinds=$(get reported)
  ! grep -qxF "$1" <<<"$kinds" || return 0
  event "$2"
  # not in the log: ops-alerts.sh will not see it, so say it again next time
  [ -z "$LOGGED" ] || put reported "$kinds"$'\n'"$1"
}

# --- probes: any HTTP status is an answer ----------------------------------
is_code() { [[ "$1" =~ ^[1-5][0-9][0-9]$ ]]; }
container_alive() { timeout -k 5 10 docker exec "$CONTAINER" true >/dev/null 2>&1; }
via_container() {
  timeout -k 5 15 docker exec "$CONTAINER" node -e '
    fetch(process.argv[1], { redirect: "manual", signal: AbortSignal.timeout(8000) })
      .then((r) => r.status, () => "000")
      .then((code) => { console.log(code); process.exit(); });
  ' "$1" 2>/dev/null || true
}
via_tg() { curl -4 --interface "$IFACE" -s -o /dev/null --connect-timeout 5 -m 8 -w '%{http_code}' "$1" 2>/dev/null; }
via_ipv6() { curl -6 -s -o /dev/null --connect-timeout 5 -m 8 -w '%{http_code}' "$1" 2>/dev/null || true; }
container_answers() { # tries
  local i
  for ((i = 1; i <= $1; i++)); do
    ! is_code "$(via_container "$TELEGRAM_URL")" || return 0
  done
  return 1
}
culprit() { # the container gets no answer: whose failure is it
  local i code rc=0 url
  for ((i = 1; i <= TRIES; i++)); do
    rc=0
    code=$(via_tg "$TELEGRAM_URL") || rc=$?
    ! is_code "$code" || { echo container; return; }
  done
  [ "$rc" != 6 ] || { echo dns; return; } # curl: could not resolve the host
  for url in $WITNESS_URLS; do
    for i in 1 2; do
      code=$(via_tg "$url") || true
      ! is_code "$code" || { echo telegram; return; }
    done
  done
  echo tunnel
}

# --- the tunnel ------------------------------------------------------------
endpoint() { timeout -k 5 10 awg show "$IFACE" endpoints 2>/dev/null | cut -f2; }
wrapped() { [[ "$(endpoint)" == 127.0.0.1:* ]]; } # script 45; `undo` there points the peer at the relay
handshake_age() {
  local at
  at=$(timeout -k 5 10 awg show "$IFACE" latest-handshakes 2>/dev/null | head -1 | cut -f2) || true
  if [[ "$at" =~ ^[1-9][0-9]*$ ]]; then echo "$(($(date +%s) - at)) с назад"; else echo 'не было'; fi
}
restart_wrapper() { # attempt number; returns 2 when script 53 is at work
  local rc=0
  exec 9>>"$META_LOCK"
  flock -n 9 || { exec 9>&-; return 2; }
  # written first: a check killed during the restart must not lose the count
  if ! put attempts "$1" || ! put last-attempt "$(date +%s)"; then
    fail 'cannot record the attempt, nothing was restarted'
  fi
  note "restart $WRAPPER, attempt $1, рукопожатие WireGuard: $(handshake_age)"
  timeout -k 5 100 systemctl restart "$WRAPPER" || rc=$?
  [ "$rc" = 0 ] || note "systemctl restart $WRAPPER: code $rc"
  exec 9>&-
}
repair() { # since when
  local attempts pause waited until rc=0
  if ! wrapped; then
    report unwrapped "Telegram не отвечает с $1 UTC: через туннель не отвечает никто. Интерфейса $IFACE нет или он работает без $WRAPPER, поэтому сам не чиню. Посмотреть: awg show $IFACE. Поднять: systemctl start awg-quick@$IFACE"
    return
  fi
  attempts=$(get attempts)
  attempts=${attempts:-0}
  if [ "$attempts" -ge "${#PAUSES[@]}" ]; then
    report gave-up "Telegram не отвечает с $1 UTC: перезапуски туннеля ($attempts) не помогли, больше не перезапускаю. Нужен человек: проверить узел в ЕС, затем systemctl restart awg-quick@$IFACE"
    return
  fi
  pause=${PAUSES[$attempts]}
  waited=$(since last-attempt)
  if [ "$waited" -lt "$pause" ]; then
    report tunnel "Telegram не отвечает с $1 UTC: туннель снова не пропускает трафик. Следующая попытка через $(((pause - waited + 59) / 60)) мин. Не ждать: systemctl restart $WRAPPER"
    return
  fi
  restart_wrapper $((attempts + 1)) || rc=$?
  [ "$rc" != 2 ] || { note 'script 53 is at work, the restart waits for the next check'; return 0; }
  until=$((SECONDS + RECOVERY_SECONDS))
  while [ "$SECONDS" -lt "$until" ]; do
    if container_answers 1; then
      event "Telegram не отвечал с $1 UTC: туннель не пропускал трафик. Перезапустил $WRAPPER, связь вернулась"
      drop bad reported
      return
    fi
    sleep 5
  done
  report tunnel "Telegram не отвечает с $1 UTC: туннель не пропускает трафик, перезапуск $WRAPPER не помог. Повторю с паузами 1, 3 и 6 часов. Если за 10 минут связь не вернётся, можно вручную (на несколько секунд прервёт LinkedIn и Meta): systemctl restart awg-quick@$IFACE"
}

# --- one check -------------------------------------------------------------
# ops-alerts.sh reaches Telegram from the host over IPv6 when the tunnel is dead
check_alert_path() {
  if is_code "$(via_ipv6 "$TELEGRAM_URL")"; then
    [ ! -f "$STATE/ipv6-down" ] || event 'Запасной путь оповещений (IPv6 до Telegram) снова работает'
    drop ipv6-bad ipv6-down
  elif [ ! -f "$STATE/ipv6-bad" ]; then
    put ipv6-bad 1
  elif [ ! -f "$STATE/ipv6-down" ]; then
    event 'Запасной путь оповещений (IPv6 до Telegram) не работает: если туннель упадёт, сообщение придёт только после починки'
    put ipv6-down 1
  fi
}
link_is_up() {
  [ ! -f "$STATE/reported" ] || event "Telegram снова отвечает. Не отвечал с $(get bad) UTC"
  drop bad reported
  if [ ! -f "$STATE/good-since" ]; then
    put good-since "$(date +%s)"
  elif [ "$(since good-since)" -ge "$STABLE_AFTER" ]; then
    drop attempts last-attempt
  fi
  check_alert_path
}
link_is_down() {
  local since first=
  drop good-since
  since=$(get bad)
  if [ -z "$since" ] || { [ ! -f "$STATE/reported" ] && [ "$(since failed-at)" -gt "$IN_A_ROW" ]; }; then
    first=yes
    put bad "$(date -u +'%d.%m %H:%M')"
  fi
  put failed-at "$(date +%s)"
  [ -z "$first" ] || return 0
  case $(culprit) in
    container) report container "Telegram не отвечает с $since UTC: туннель работает, не работает сеть контейнера $CONTAINER. Туннель не трогаю" ;;
    dns) report dns "Telegram не отвечает с $since UTC: сервер не находит его адрес, сбой DNS. Туннель не трогаю" ;;
    telegram) report telegram "Telegram не отвечает с $since UTC, другие адреса отвечают через тот же туннель. Похоже на сбой самого Telegram или его маршрута. Туннель не трогаю" ;;
    tunnel) repair "$since" ;;
  esac
}
check() {
  mkdir -p "$STATE"
  exec 8>>"$LOCK"
  flock -n 8 || { echo 'another check is running'; return 0; }
  if container_alive && container_answers "$TRIES"; then
    link_is_up
  elif container_alive; then
    link_is_down
  else # stopped, hung or being replaced: ops-alerts.sh reports that
    echo "$CONTAINER does not run commands, the link was not checked"
    [ -f "$STATE/reported" ] || drop bad
  fi
  touch "$STATE/pulse"
}

# --- commands --------------------------------------------------------------
status() {
  local url code since attempts
  since=$(get bad)
  attempts=$(get attempts)
  echo "timer: $(systemctl is-enabled --quiet "$UNIT.timer" && echo enabled || echo disabled), $(systemctl is-active --quiet "$UNIT.timer" && echo active || echo inactive)"
  if [ -f "$STATE/pulse" ]; then echo "last check: $(date -u -r "$STATE/pulse" +'%Y-%m-%d %H:%M:%S') UTC"; else echo 'last check: none since boot'; fi
  if cmp -s "$SELF" "$REPO_COPY"; then echo 'copy: same as in the repository'; else echo 'copy: differs from the repository, run install to update'; fi
  echo "failing since: ${since:-no}, attempts: ${attempts:-0}"
  echo "peer goes through $WRAPPER: $(wrapped && echo yes || echo no), last handshake: $(handshake_age)"
  echo "container -> $TELEGRAM_URL $(via_container "$TELEGRAM_URL")"
  for url in $TELEGRAM_URL $WITNESS_URLS; do
    code=$(via_tg "$url") || true
    echo "$IFACE -> $url $code"
  done
  echo "ipv6 -> $TELEGRAM_URL $(via_ipv6 "$TELEGRAM_URL")"
  tail -n 5 "$LOG" 2>/dev/null || true
}
install_file() { # source, target, mode: never leaves half a file
  install -m "$3" "$1" "$2.new" && mv -f "$2.new" "$2"
}
uninstall() {
  systemctl disable --now "$UNIT.timer" 2>/dev/null || true
  systemctl stop "$UNIT.service" 2>/dev/null || true
  rm -f "${SELF:?}" "${UNIT_DIR:?}/${UNIT:?}.service" "${UNIT_DIR:?}/${UNIT:?}.timer"
  drop pulse bad failed-at good-since reported attempts last-attempt ipv6-bad ipv6-down
  rmdir "$STATE" 2>/dev/null || true
  systemctl daemon-reload
  echo "TELEGRAM_LINK_REMOVED the tunnel was not touched, the log stays in $LOG"
}
install_watchdog() {
  [ -f "$0" ] || fail 'run it from a file, not from stdin'
  wrapped || fail "$IFACE does not go through $WRAPPER: there is nothing to restart"
  container_answers "$TRIES" || fail 'Telegram already does not answer the container: repair the link first'
  cmp -s "$0" "$SELF" || install_file "$0" "$SELF" 755
  cat >"$UNIT_DIR/$UNIT.service" <<UNIT_EOF
# Managed by docs/server-scripts/56-telegram-link-watchdog.sh
[Unit]
Description=Check the link to the Telegram API and repair the tunnel transport

[Service]
Type=oneshot
# longer than the slowest check, or systemd would kill a repair half way
TimeoutStartSec=480
ExecStart=$SELF check
UNIT_EOF
  cat >"$UNIT_DIR/$UNIT.timer" <<UNIT_EOF
# Managed by docs/server-scripts/56-telegram-link-watchdog.sh
[Unit]
Description=Check the link to the Telegram API every 5 minutes

[Timer]
# between the runs of ops-alerts.sh (cron, */5)
OnCalendar=*:2/5
AccuracySec=1s

[Install]
WantedBy=timers.target
UNIT_EOF
  drop pulse # an old one proves nothing
  if systemctl daemon-reload && systemctl start "$UNIT.service" && [ -f "$STATE/pulse" ] &&
    systemctl enable "$UNIT.timer" && systemctl restart "$UNIT.timer"; then
    echo 'TELEGRAM_LINK_OK checked every 5 minutes'
  else
    uninstall
    fail 'the first check did not pass, the watchdog is removed'
  fi
}

case "${1:-}" in
  install) install_watchdog ;;
  check | status | uninstall) "$1" ;;
  *) fail 'usage: 56-telegram-link-watchdog.sh install | check | status | uninstall' ;;
esac
