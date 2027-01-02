#!/usr/bin/env bash
# Off-box uptime probe for Vezdepost prod, run on GitHub by
# .github/workflows/vezdepost-uptime-watchdog.yml (see there for the setup).
#
#   TG_TOKEN, TG_CHAT   bot token and chat ids (one or a comma-separated list)
#   TEST_MESSAGE=true   only send a test message; fails unless every chat got it
#
# The log of a public repository is public: recipients appear there by number.
set -u

APP_URL="${APP_URL:-https://app.vezdepost.ru}"
SITE_URL="${SITE_URL:-https://vezdepost.ru}"
TELEGRAM_API_URL="${TELEGRAM_API_URL:-https://api.telegram.org}"
# one lost connection between GitHub and the host is not an outage
ATTEMPTS=3
RETRY_PAUSE_SECONDS="${RETRY_PAUSE_SECONDS:-30}"

# spaces, quotes, empty items and duplicates are dropped
chat_items=$(printf '%s' "${TG_CHAT:-}" | tr ',' '\n' | tr -d " \t\r\"'" |
  awk 'NF && !seen[$0]++')
chats=$(grep -E '^-?[0-9]+$' <<<"$chat_items")
list_status=0
if [ "$chats" != "$chat_items" ]; then
  echo 'TELEGRAM_ALERT_CHAT_ID has an item that is not a numeric chat id, skipped'
  list_status=1
fi

# Sends $1 to every chat; fails unless Telegram accepted it for each of them.
send() {
  local chat code number=0 total status=0
  if [ -z "${TG_TOKEN:-}" ] || [ -z "$chats" ]; then
    echo 'nobody is notified: no TELEGRAM_BOT_TOKEN or no chat id in the repository secrets'
    return 1
  fi
  total=$(wc -w <<<"$chats" | tr -d ' ')
  for chat in $chats; do
    number=$((number + 1))
    # the URL with the token goes to curl through stdin, never argv
    code=$(printf 'url = "%s/bot%s/sendMessage"\n' "$TELEGRAM_API_URL" "$TG_TOKEN" |
      curl -s -m 10 -o /dev/null -w '%{http_code}' -K - \
        --data-urlencode "chat_id=${chat}" \
        --data-urlencode "text=[vezdepost][off-box] $1")
    if [ "$code" = 200 ]; then
      echo "recipient $number of $total: delivered"
    else
      echo "recipient $number of $total: NOT delivered (HTTP $code)"
      status=1
    fi
  done
  return "$status"
}

if [ "${TEST_MESSAGE:-}" = true ]; then
  status=$list_status
  send 'test message: the alerts reach this chat, nothing is broken' || status=1
  exit "$status"
fi

# Prints the HTTP code of $1 (000 without an answer); fails when it is down.
probe() {
  local answer code
  # a broken or unfinished answer counts as none, whatever its code was
  answer=$(curl -s -m 20 -L -w '\n%{http_code}' "$1") || answer=$'\n000'
  code=${answer##*$'\n'}
  echo "$code"
  case "$1" in
    # nginx passes /api/ to the backend, whose RootController answers this text;
    # the pages below come from the frontend and stay 200 without the backend
    */api/) [ "$code" = 200 ] && [[ "$answer" == *'App is running!'* ]] ;;
    *) [ "$code" -ge 200 ] && [ "$code" -lt 500 ] ;;
  esac
}

urls="$APP_URL/ $APP_URL/api/ $SITE_URL/"
for ((attempt = 1; attempt <= ATTEMPTS; attempt++)); do
  [ "$attempt" -eq 1 ] || sleep "$RETRY_PAUSE_SECONDS"
  down=''
  report=''
  for url in $urls; do
    if code=$(probe "$url"); then
      echo "$url -> HTTP $code"
    else
      echo "$url -> HTTP $code, down (attempt $attempt of $ATTEMPTS)"
      down="$down $url"
      report="$report"$'\n'"$url -> HTTP $code"
    fi
  done
  urls=$down
  [ -n "$down" ] || exit 0
done

echo "ALERT: production is down:$report"
send "production does not answer as expected:$report"
exit 1
