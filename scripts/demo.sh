#!/usr/bin/env bash
# End-to-end demo: onboard a merchant, take three payments, watch them flow through SNS/SQS to the
# settlement worker, settle, and show the ledger balancing to zero. Requires the stack to be up
# (docker compose up --build) and curl + node on the host.
set -euo pipefail

PAYMENT=${PAYMENT_URL:-http://localhost:8081}
LEDGER=${LEDGER_URL:-http://localhost:8082}
SETTLE=${SETTLE_URL:-http://localhost:8083}

bold() { printf '\n\033[1m%s\033[0m\n' "$1"; }

# One tiny node helper instead of jq, so the demo has no dependency the repo does not already have.
field() { node -e '
  let raw = "";
  process.stdin.on("data", (d) => (raw += d)).on("end", () => {
    const value = process.argv[1].split(".").reduce((acc, k) => acc?.[k], JSON.parse(raw));
    console.log(value === undefined ? "" : value);
  });' "$1"; }

pretty() { node -e '
  let raw = "";
  process.stdin.on("data", (d) => (raw += d))
    .on("end", () => console.log(JSON.stringify(JSON.parse(raw), null, 2)));'; }

wait_health() {
  printf 'waiting for %-18s' "$1"
  for _ in $(seq 1 60); do
    if curl -fsS "$2/health/ready" >/dev/null 2>&1; then echo 'ok'; return; fi
    printf '.'; sleep 2
  done
  echo 'TIMEOUT'; exit 1
}

bold "0. Waiting for services"
wait_health payment-api "$PAYMENT"
wait_health ledger "$LEDGER"
wait_health settlement-worker "$SETTLE"

bold "1. Onboard a merchant"
MERCHANT=$(curl -fsS -X POST "$PAYMENT/merchants" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: merchant-acme' \
  -d '{"name":"Acme Coffee","settlementAccount":"BSB-062-000-12345678"}')
echo "$MERCHANT" | pretty
MERCHANT_ID=$(echo "$MERCHANT" | field id)

bold "2. Take three payments (create -> authorize -> capture)"
TOTAL=0
for AMOUNT in 12000 5000 8000; do
  PAYMENT_JSON=$(curl -fsS -X POST "$PAYMENT/payments" \
    -H 'Content-Type: application/json' -H "Idempotency-Key: pay-${AMOUNT}" \
    -d "{\"merchantId\":\"$MERCHANT_ID\",\"amountMinor\":$AMOUNT,\"currency\":\"AUD\"}")
  PID=$(echo "$PAYMENT_JSON" | field id)
  curl -fsS -X POST "$PAYMENT/payments/$PID/capture" -H "Idempotency-Key: cap-$AMOUNT" >/dev/null
  echo "  captured $AMOUNT  payment=$PID"
  TOTAL=$((TOTAL + AMOUNT))
done
echo "  gross captured = $TOTAL minor units"

bold "3. Idempotency: replay 'pay-12000' with the same key -> same payment, no new charge"
REPLAY=$(curl -fsS -X POST "$PAYMENT/payments" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: pay-12000' \
  -d "{\"merchantId\":\"$MERCHANT_ID\",\"amountMinor\":12000,\"currency\":\"AUD\"}")
echo "  replayed payment id = $(echo "$REPLAY" | field id)  (status $(echo "$REPLAY" | field status))"

bold "3b. Same key, a different amount -> 409, not a silent overwrite"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$PAYMENT/payments" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: pay-12000' \
  -d "{\"merchantId\":\"$MERCHANT_ID\",\"amountMinor\":999999,\"currency\":\"AUD\"}")
echo "  HTTP $CODE (expected 409)"

bold "4. Wait for the worker to consume payment.captured and post captures to the ledger"
for _ in $(seq 1 30); do
  SR=$(curl -fsS "$LEDGER/accounts/scheme_receivable/balance" | field balanceMinor)
  printf '  scheme_receivable = %s\r' "$SR"
  [ "$SR" -ge "$TOTAL" ] && break
  sleep 2
done
echo

bold "5. Run settlement (batch per merchant, reconcile, pay out)"
curl -fsS -X POST "$SETTLE/settlements/run" | pretty

bold "6. Ledger trial balance — the books net to zero"
TRIAL=$(curl -fsS "$LEDGER/trial-balance")
echo "$TRIAL" | pretty
TOTAL_BAL=$(echo "$TRIAL" | field totalMinor)
BALANCED=$(echo "$TRIAL" | field balanced)
echo
echo "sum of all account balances = $TOTAL_BAL  (must be 0) · balanced=$BALANCED"
[ "$TOTAL_BAL" = "0" ] || { echo 'LEDGER DOES NOT BALANCE'; exit 1; }
