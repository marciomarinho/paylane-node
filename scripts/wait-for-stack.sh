#!/usr/bin/env bash
# Block until every service in the compose stack reports ready, or fail loudly.
#
# Readiness, not liveness: `/health/ready` includes the database check, so this waits until a service
# can actually serve traffic rather than until its process has started. CI that proceeds on liveness
# alone produces flakes that look like application bugs.
set -euo pipefail

DASHBOARD=${DASHBOARD_URL:-http://localhost:3000}
ATTEMPTS=${ATTEMPTS:-90}

wait_for() {
  local name=$1 url=$2
  printf 'waiting for %-20s' "$name"
  for _ in $(seq 1 "$ATTEMPTS"); do
    if curl -fsS "$url" >/dev/null 2>&1; then
      echo 'ok'
      return 0
    fi
    printf '.'
    sleep 2
  done
  echo ' TIMEOUT'
  return 1
}

wait_for payment-api "${PAYMENT_URL:-http://localhost:8081}/health/ready"
wait_for ledger "${LEDGER_URL:-http://localhost:8082}/health/ready"
wait_for settlement-worker "${SETTLE_URL:-http://localhost:8083}/health/ready"
wait_for merchant-dashboard "$DASHBOARD"

echo 'stack ready'
