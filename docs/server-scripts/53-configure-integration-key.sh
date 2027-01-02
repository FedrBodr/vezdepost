#!/usr/bin/env bash
# Create the key for channel credentials (INTEGRATION_SECRETS_KEYS) and store
# it in the production .env.
#
# Run it yourself, in your own terminal: the key is shown there once, so that
# it gets into the password manager before the server starts to depend on it.
# Losing both copies means that every channel has to be connected again.
#
# Idempotent: an existing key is never replaced, the script prints its
# fingerprint and stops. The container is not recreated: the variable is picked
# up by the next deploy. stdout carries only the fingerprint.
# Run from the operator machine:
#   scp -q -o BatchMode=yes -o ConnectTimeout=10 docs/server-scripts/53-configure-integration-key.sh vezdepost:/tmp/vezdepost-integration-key.sh
#   ssh -tt -o BatchMode=yes -o ConnectTimeout=10 vezdepost \
#     'status=0; bash /tmp/vezdepost-integration-key.sh || status=$?; rm -f /tmp/vezdepost-integration-key.sh; exit "$status"'
set -euo pipefail

REPO_DIR=${REPO_DIR:-/root/postiz-app}
ENV_FILE="$REPO_DIR/.env"
AUTODEPLOY_LOCK=${AUTODEPLOY_LOCK:-/var/lock/vezdepost-autodeploy.lock}
NAME=INTEGRATION_SECRETS_KEYS

[[ -f "$ENV_FILE" ]] || {
  echo 'Production .env file not found' >&2
  exit 1
}

# The first 8 characters of SHA-256 of the key bytes, as in AuthService
fingerprint() {
  printf '%s' "$1" | openssl base64 -d -A | openssl dgst -sha256 -r | cut -c1-8
}

exec 9> "$AUTODEPLOY_LOCK"
flock -n 9 || {
  echo 'Another Vezdepost deployment is already running' >&2
  exit 3
}

# every form that compose understands: spaces, quotes, "export"
LINE="^[[:space:]]*(export[[:space:]]+)?$NAME[[:space:]]*="
current=$(sed -nE "s/$LINE//p" "$ENV_FILE" | tail -n 1)
current=${current//[\"\'[:space:]]/}
if [[ -n "$current" ]]; then
  [[ "$current" =~ ^[A-Za-z0-9+/]{43}=(,[A-Za-z0-9+/]{43}=)*$ ]] || {
    echo "$NAME is set, but not to base64 of 32 bytes; nothing was changed. Correct it in $ENV_FILE by hand." >&2
    exit 4
  }
  echo "$NAME is already set, key $(fingerprint "${current%%,*}"). Nothing was changed."
  exit 0
fi

key=$(openssl rand -base64 32)
id=$(fingerprint "$key")
[[ "$key" =~ ^[A-Za-z0-9+/]{43}=$ && "$id" =~ ^[0-9a-f]{8}$ ]] || {
  echo 'Could not create a key; nothing was changed' >&2
  exit 1
}

{
  printf '\nNew key for channel credentials, fingerprint %s:\n\n%s\n\n' "$id" "$key"
  printf 'Save it in the password manager together with the fingerprint and the date, then press Enter.'
} > /dev/tty
IFS= read -r _ < /dev/tty
# the screen and its scrollback: the next answer has to come from the saved copy
printf '\033[2J\033[3J\033[H' > /dev/tty
printf 'Paste the key back from the password manager (it is not shown): ' > /dev/tty
IFS= read -r -s copy < /dev/tty || copy=''
printf '\n' > /dev/tty
if [[ "$copy" != "$key" ]]; then
  echo 'The copy does not match; nothing was changed. Run the script again, it makes a new key.' >&2
  exit 2
fi

umask 077
temp_file=$(mktemp "$REPO_DIR/.env.integration-key.XXXXXX")
trap 'rm -f "$temp_file"' EXIT
# 1 only means that no other lines are left
grep -Ev "$LINE" "$ENV_FILE" > "$temp_file" || [[ $? -eq 1 ]] || {
  echo 'Could not write the new .env; nothing was changed' >&2
  exit 1
}
printf '%s=%s\n' "$NAME" "$key" >> "$temp_file"
cp -p "$ENV_FILE" "$ENV_FILE.bak-integration-key"
chmod 600 "$temp_file"
mv "$temp_file" "$ENV_FILE"
trap - EXIT
unset key copy

echo "$NAME is stored, key $id. The next deploy passes it to postiz."
