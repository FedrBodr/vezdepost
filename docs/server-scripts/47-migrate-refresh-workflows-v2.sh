#!/usr/bin/env bash
# Move running refreshTokenWorkflow (v1) executions to refreshTokenWorkflowV2.
#
# v1 calls the "refreshToken" activity, which resolves to PostActivity and
# disconnects a channel on a transient VK ID failure (429/5xx/network). v2
# calls scheduledRefreshToken: transient failures are retried, a definitive
# rejection still sets refreshNeeded. New connections already start v2; this
# script moves the channels connected before the deploy.
#
# For every running v1 execution the original input (integrationId,
# organizationId) is read from its start event, and v2 is started under the
# same workflow id (refresh_<integrationId>) with TerminateExisting, which
# ends the v1 run. v2 re-reads the integration, so deleted/disconnected
# channels end immediately, exactly as v1 would.
#
# A v1 run with a pending activity (a refresh in flight) is skipped: Temporal
# does not stop a running activity when its workflow is terminated, so v1
# could store new tokens after v2 already read the old expiration. v1 spends
# almost all its time sleeping, so few runs are skipped; re-run the script a
# few minutes later for them (it exits 3 while anything was skipped). Should
# an activity start in the instant between the check and the start, v2 does
# not end on the expired token it reads: it waits longer than one v1 attempt
# can run (11 minutes), reads the integration again and plans from the new
# tokenExpiration, or refreshes if nobody did.
#
# Run only after the image with refreshTokenWorkflowV2 is deployed (otherwise
# the worker cannot run v2). Default is a read-only dry run; set APPLY=1 after
# reviewing the printed list. Reruns are safe: only running v1 executions are
# listed.
set -euo pipefail

TEMPORAL_CONTAINER=${TEMPORAL_CONTAINER:-temporal-admin-tools}
TEMPORAL_ADDRESS=${TEMPORAL_ADDRESS:-temporal:7233}
APPLY=${APPLY:-0}
QUERY="WorkflowType='refreshTokenWorkflow' AND ExecutionStatus='Running'"
RUNS_FILE=$(mktemp)
trap 'rm -f "$RUNS_FILE"' EXIT

if ! command -v jq >/dev/null 2>&1; then
  echo 'jq is required to parse Temporal workflow data.' >&2
  exit 1
fi

temporal() {
  docker exec "$TEMPORAL_CONTAINER" temporal "$@" --address "$TEMPORAL_ADDRESS"
}

echo 'Listing running WorkflowType=refreshTokenWorkflow executions...'
temporal workflow list --query "$QUERY" -o json | jq -r \
  '(.executions? // .)[]?
  | .execution.workflowId as $workflow_id
  | if (($workflow_id | type) == "string"
      and ($workflow_id | test("^refresh_[A-Za-z0-9_-]+$")))
    then $workflow_id
    else error("unexpected workflow id: \($workflow_id)")
    end' \
  > "$RUNS_FILE"

count=$(wc -l < "$RUNS_FILE" | tr -d ' ')
echo "Found $count running v1 refresh workflow(s)."
if [[ "$count" -eq 0 ]]; then
  exit 0
fi

# The start event of the current run holds the workflow input (CLI 1.4.1
# from temporalio/admin-tools in docker-compose.yaml)
read_input() {
  temporal workflow show --workflow-id "$1" -o json | jq -c \
    '[(.events? // .)[]?
      | select(.workflowExecutionStartedEventAttributes != null)][0]
      .workflowExecutionStartedEventAttributes.input.payloads[0]
    # CLI 1.x prints JSON payloads decoded (shorthand); raw ones are base64
    | if (type == "object" and (.data | type) == "string"
        and (.integrationId == null))
      then .data | @base64d | fromjson
      else .
      end
    | if ((.integrationId | type) == "string"
        and (.organizationId | type) == "string"
        and (.integrationId | test("^[A-Za-z0-9_-]+$"))
        and (.organizationId | test("^[A-Za-z0-9_-]+$")))
      then {integrationId, organizationId}
      else error("unexpected workflow input")
      end'
}

# Number of activities the current run has in flight
pending_activities() {
  temporal workflow describe --workflow-id "$1" -o json |
    jq '(.pendingActivities // []) | length'
}

migrated=0
failed=0
skipped=0
while IFS= read -r workflow_id; do
  if ! pending=$(pending_activities "$workflow_id"); then
    failed=$((failed + 1))
    printf 'FAILED to describe workflow_id=%s\n' "$workflow_id" >&2
    continue
  fi
  if [[ "$pending" != '0' ]]; then
    skipped=$((skipped + 1))
    printf '  SKIP workflow_id=%s: refresh in flight (%s pending activity), re-run later\n' \
      "$workflow_id" "$pending"
    continue
  fi
  if ! input=$(read_input "$workflow_id"); then
    failed=$((failed + 1))
    printf 'FAILED to read input workflow_id=%s\n' "$workflow_id" >&2
    continue
  fi
  if [[ "refresh_$(jq -r .integrationId <<< "$input")" != "$workflow_id" ]]; then
    failed=$((failed + 1))
    printf 'FAILED input does not match workflow_id=%s\n' "$workflow_id" >&2
    continue
  fi
  printf '  workflow_id=%s input=%s\n' "$workflow_id" "$input"
  if [[ "$APPLY" != '1' ]]; then
    continue
  fi
  if temporal workflow start \
    --type refreshTokenWorkflowV2 \
    --task-queue main \
    --workflow-id "$workflow_id" \
    --id-conflict-policy TerminateExisting \
    --input "$input" > /dev/null; then
    migrated=$((migrated + 1))
    printf 'Migrated workflow_id=%s\n' "$workflow_id"
  else
    failed=$((failed + 1))
    printf 'FAILED to start v2 workflow_id=%s\n' "$workflow_id" >&2
  fi
done < "$RUNS_FILE"

if [[ "$APPLY" != '1' ]]; then
  echo "Dry run only; nothing changed (unreadable: $failed, in flight: $skipped). Re-run with APPLY=1 after review."
  exit 0
fi

echo "Migration results: migrated=$migrated skipped=$skipped failed=$failed"
if [[ "$failed" -ne 0 ]]; then
  exit 1
fi
if [[ "$skipped" -ne 0 ]]; then
  echo 'Some refreshes were in flight; re-run in a few minutes.'
  exit 3
fi
