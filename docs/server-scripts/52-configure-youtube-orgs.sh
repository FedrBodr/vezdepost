#!/usr/bin/env bash
# Choose the organizations that may connect YouTube in Vezdepost production
# (YOUTUBE_ORG_IDS), then recreate postiz. Channels already connected keep
# publishing, whatever the list says.
#
# Usage:
#   52-configure-youtube-orgs.sh --email <address>   show the organizations of
#       this person and ask which ids to write
#   52-configure-youtube-orgs.sh <org-id> [<org-id>...]
#   52-configure-youtube-orgs.sh none                close YouTube for everybody
#
# Idempotent. The new list replaces the old one. Organization ids are not
# secrets; .env contents are never printed.
# Requires the deployed docker-compose.override.yaml to pass YOUTUBE_ORG_IDS,
# and the keys written by 39-configure-social-app.sh youtube.
# Run from the operator machine:
#   scp -q -o BatchMode=yes -o ConnectTimeout=10 docs/server-scripts/52-configure-youtube-orgs.sh vezdepost:/tmp/vezdepost-configure-youtube-orgs.sh
#   ssh -tt -o BatchMode=yes -o ConnectTimeout=10 vezdepost \
#     'status=0; bash /tmp/vezdepost-configure-youtube-orgs.sh --email someone@example.com || status=$?; rm -f /tmp/vezdepost-configure-youtube-orgs.sh; exit "$status"'
set -euo pipefail

REPO_DIR=${REPO_DIR:-/root/postiz-app}
ENV_FILE="$REPO_DIR/.env"
AUTODEPLOY_LOCK=${AUTODEPLOY_LOCK:-/var/lock/vezdepost-autodeploy.lock}

usage() {
  echo 'Usage: 52-configure-youtube-orgs.sh --email <address> | <org-id>... | none' >&2
  exit 2
}

# id<TAB>name lines; control characters of a name are dropped
query_organizations() {
  docker exec postiz-postgres psql -U postiz-user -d postiz-db-local -tA -F $'\t' -c \
    "SELECT o.id, regexp_replace(o.name, '[[:cntrl:]]', ' ', 'g') FROM \"Organization\" o WHERE $1 ORDER BY 1;" < /dev/null
}

[[ $# -gt 0 ]] || usage
email=''
ids=()
if [[ "$1" == --email ]]; then
  [[ $# -eq 2 ]] || usage
  email=$2
  if [[ ! "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]]; then
    echo 'Invalid email' >&2
    exit 2
  fi
else
  ids=("$@")
fi

[[ -f "$ENV_FILE" ]] || {
  echo 'Production .env file not found' >&2
  exit 1
}
cd "$REPO_DIR"

exec 9> "$AUTODEPLOY_LOCK"
flock -n 9 || {
  echo 'Another Vezdepost deployment is already running' >&2
  exit 3
}

compose_config=$(docker compose config)
if [[ "$compose_config" != *YOUTUBE_ORG_IDS* ]]; then
  echo 'The deployed compose file does not pass YOUTUBE_ORG_IDS yet; wait for the autodeploy' >&2
  exit 1
fi
unset compose_config

offered=''
if [[ -n "$email" ]]; then
  offered=$(query_organizations "o.id IN (SELECT uo.\"organizationId\" FROM \"UserOrganization\" uo JOIN \"User\" u ON u.id = uo.\"userId\" WHERE u.email = '$email' AND uo.disabled = false)")
  if [[ -z "$offered" ]]; then
    echo 'No active organizations found for this email' >&2
    exit 1
  fi
  printf 'Organizations of this person (some may belong to other people):\n%s\n' "$offered"
  printf 'Ids to allow, separated by spaces (empty = change nothing): '
  answer=''
  IFS= read -r answer || true
  printf '\n'
  read -r -a ids <<< "$answer"
  if [[ ${#ids[@]} -eq 0 ]]; then
    echo 'Nothing was chosen; nothing was changed' >&2
    exit 1
  fi
fi

if [[ -z "$email" && "${ids[*]}" == none ]]; then
  org_ids=none
else
  for id in "${ids[@]}"; do
    if [[ ! "$id" =~ ^[A-Za-z0-9-]+$ ]]; then
      echo 'Invalid organization id; nothing was changed' >&2
      exit 2
    fi
    [[ -n "$email" ]] || offered+="$(query_organizations "o.id = '$id'")"$'\n'
    if ! cut -f1 <<< "$offered" | grep -qxF -e "$id"; then
      echo "Organization $id was not found; nothing was changed" >&2
      exit 1
    fi
  done
  [[ -n "$email" ]] || printf 'Organizations to allow:\n%s' "$offered"
  if ! grep -Eq '^YOUTUBE_CLIENT_ID=.+' "$ENV_FILE" ||
    ! grep -Eq '^YOUTUBE_CLIENT_SECRET=.+' "$ENV_FILE"; then
    echo 'The YouTube keys are missing; run 39-configure-social-app.sh youtube first' >&2
    exit 1
  fi
  org_ids=$(IFS=,; echo "${ids[*]}")
fi

umask 077
cp -p "$ENV_FILE" "$ENV_FILE.bak-youtube-orgs"
temp_file=$(mktemp "$REPO_DIR/.env.youtube-orgs.XXXXXX")
trap 'rm -f "$temp_file"' EXIT

# 1 only means that no other lines are left
grep -v '^YOUTUBE_ORG_IDS=' "$ENV_FILE" > "$temp_file" || [[ $? -eq 1 ]] || {
  echo 'Could not write the new .env; nothing was changed' >&2
  exit 1
}
printf 'YOUTUBE_ORG_IDS=%s\n' "$org_ids" >> "$temp_file"
chmod 600 "$temp_file"
mv "$temp_file" "$ENV_FILE"
trap 'echo "The new list is already in .env, but postiz may still run with the old one; run this script again" >&2' EXIT

docker compose config -q
docker compose up -d --no-deps --force-recreate postiz > /dev/null

# shellcheck disable=SC2016
in_container=$(docker exec postiz sh -c 'printf %s "$YOUTUBE_ORG_IDS"' < /dev/null)
if [[ "$in_container" != "$org_ids" ]]; then
  echo 'The postiz container did not get the new list' >&2
  exit 4
fi
trap - EXIT

echo "YouTube may be connected by: $org_ids; previous .env kept as .env.bak-youtube-orgs"
