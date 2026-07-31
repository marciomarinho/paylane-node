#!/usr/bin/env bash
# Demonstrates the DLQ path: drop a malformed message straight onto the settlement queue.
# The worker fails to parse it, never deletes it, and after maxReceiveCount (3) SQS redrives it
# to settlement-dlq. Run against a live stack.
#
# The point is what does *not* happen: a message the consumer cannot understand is neither
# swallowed nor able to wedge the queue. It is parked where a human can look at it.
set -euo pipefail

CONTAINER=${LOCALSTACK_CONTAINER:-}
Q=http://localhost:4566/000000000000/settlement-queue
DLQ=http://localhost:4566/000000000000/settlement-dlq

# Works whether the stack was started by docker compose or by a bare `docker run`.
awslocal_exec() {
  if [ -n "$CONTAINER" ]; then
    docker exec "$CONTAINER" awslocal "$@"
  else
    docker compose exec -T localstack awslocal "$@"
  fi
}

echo "sending a poisoned message to $Q ..."
awslocal_exec sqs send-message --queue-url "$Q" \
  --message-body '{"paymentId":null,"merchantId":null,"amountMinor":-1,"garbage":true}' >/dev/null

echo "watching the DLQ (allow ~1.5 min for 3 receives + the visibility timeout)..."
for _ in $(seq 1 40); do
  N=$(awslocal_exec sqs get-queue-attributes \
    --queue-url "$DLQ" \
    --attribute-names ApproximateNumberOfMessages \
    --query 'Attributes.ApproximateNumberOfMessages' --output text 2>/dev/null || echo 0)
  printf '  messages in DLQ = %s\r' "$N"
  [ "$N" != "0" ] && { echo; echo 'poisoned message landed in the DLQ.'; exit 0; }
  sleep 3
done
echo; echo 'nothing in the DLQ yet — check the settlement-worker logs.'
exit 1
