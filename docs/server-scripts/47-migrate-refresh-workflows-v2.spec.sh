#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SCRIPT_DIR/47-migrate-refresh-workflows-v2.sh"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

make_docker_stub() {
  local bin_dir=$1
  mkdir -p "$bin_dir"
  cat > "$bin_dir/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_CALLS"
b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
if [[ "$*" == *"workflow describe"*"refresh_int-4"* ]]; then
  printf '%s\n' '{"workflowExecutionInfo":{},"pendingActivities":[{"activityType":{"name":"refreshToken"}}]}'
elif [[ "$*" == *"workflow describe"* ]]; then
  printf '%s\n' '{"workflowExecutionInfo":{}}'
elif [[ "$*" == *"workflow list"* ]]; then
  printf '%s\n' '{"executions":[{"execution":{"workflowId":"refresh_int-1","runId":"run-1"}},{"execution":{"workflowId":"refresh_int-2","runId":"run-2"}},{"execution":{"workflowId":"refresh_int-3","runId":"run-3"}},{"execution":{"workflowId":"refresh_int-4","runId":"run-4"}}]}'
elif [[ "$*" == *"workflow show"*"refresh_int-1"* ]]; then
  printf '{"events":[{"eventId":"1","workflowExecutionStartedEventAttributes":{"input":{"payloads":[{"data":"%s"}]}}}]}\n' \
    "$(b64 '{"integrationId":"int-1","organizationId":"org-1"}')"
elif [[ "$*" == *"workflow show"*"refresh_int-2"* ]]; then
  # input of another integration: must be refused
  printf '{"events":[{"eventId":"1","workflowExecutionStartedEventAttributes":{"input":{"payloads":[{"data":"%s"}]}}}]}\n' \
    "$(b64 '{"integrationId":"int-9","organizationId":"org-2"}')"
elif [[ "$*" == *"workflow show"*"refresh_int-3"* ]]; then
  # CLI 1.x JSON shorthand: the payload is printed decoded
  printf '%s\n' '{"events":[{"eventId":"1","workflowExecutionStartedEventAttributes":{"input":{"payloads":[{"integrationId":"int-3","organizationId":"org-3"}]}}}]}'
fi
STUB
  chmod +x "$bin_dir/docker"
}

run_case() {
  local apply=$1
  local case_dir="$TMP_DIR/apply-$apply"
  local bin_dir="$case_dir/bin"
  local calls="$case_dir/docker.calls"
  mkdir -p "$case_dir"
  make_docker_stub "$bin_dir"
  : > "$calls"
  if [[ "$apply" == 'unset' ]]; then
    env -u APPLY PATH="$bin_dir:$PATH" DOCKER_CALLS="$calls" bash "$SCRIPT" \
      > "$case_dir/output" 2>&1 || true
  else
    PATH="$bin_dir:$PATH" DOCKER_CALLS="$calls" APPLY="$apply" bash "$SCRIPT" \
      > "$case_dir/output" 2>&1 || true
  fi
  printf '%s' "$calls"
}

dry_calls=$(run_case unset)
grep -q -- "workflow list --query WorkflowType='refreshTokenWorkflow' AND ExecutionStatus='Running' -o json" "$dry_calls" ||
  fail 'must query only running v1 refresh workflows as JSON'
! grep -q 'workflow start' "$dry_calls" ||
  fail 'dry-run must not start workflows'

! grep -q 'workflow start' "$(run_case yes)" ||
  fail 'only the exact APPLY=1 gate may start workflows'

apply_calls=$(run_case 1)
grep -q -- 'workflow start --type refreshTokenWorkflowV2 --task-queue main --workflow-id refresh_int-1 --id-conflict-policy TerminateExisting --input {"integrationId":"int-1","organizationId":"org-1"}' "$apply_calls" ||
  fail 'apply must start v2 under the same id with the original input'
! grep -q -- 'workflow start .*refresh_int-2' "$apply_calls" ||
  fail 'a workflow whose input names another integration must be skipped'
grep -q 'FAILED input does not match workflow_id=refresh_int-2' "$TMP_DIR/apply-1/output" ||
  fail 'the mismatch must be reported'
grep -q -- 'workflow start --type refreshTokenWorkflowV2 --task-queue main --workflow-id refresh_int-3 --id-conflict-policy TerminateExisting --input {"integrationId":"int-3","organizationId":"org-3"}' "$apply_calls" ||
  fail 'apply must read a shorthand (decoded) payload too'
! grep -q -- 'refresh_int-4 --id-conflict-policy' "$apply_calls" ||
  fail 'a v1 run with a refresh in flight must not be replaced'
! grep -q -- 'workflow show .*refresh_int-4' "$apply_calls" ||
  fail 'a v1 run with a refresh in flight is skipped before reading its input'
grep -q 'SKIP workflow_id=refresh_int-4' "$TMP_DIR/apply-1/output" ||
  fail 'the skipped run must be reported'
grep -q 'migrated=2 skipped=1 failed=1' "$TMP_DIR/apply-1/output" ||
  fail 'results must be counted'

echo 'Refresh workflow v2 migration script tests passed'
