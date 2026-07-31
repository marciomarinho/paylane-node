#!/usr/bin/env bash
# Run the mixed workload against both HTTP adapters: three concurrency tiers plus a
# slow-downstream variant (200ms simulated card-scheme call).
#
# Both targets are the *same image* against the same database, differing only in HTTP_ADAPTER — that
# is the whole point of the comparison, so any difference is attributable to the HTTP layer and not
# to two codebases that drifted apart.
#
# Both are started here with identical settings (outbox poller off, so a background publisher cannot
# skew one side) and on their own ports, leaving the compose stack running and untouched.
#
# Requires the stack up (docker compose up -d --build) plus k6 and python3.
set -euo pipefail
cd "$(dirname "$0")/.."          # repo root
mkdir -p bench/out
rm -f bench/out/*.json
RUN_ID="run$(date +%s)"
# 300 VUs through Docker Desktop's port forwarder exhausts a laptop's ephemeral ports before it
# saturates the service, so the default tiers stop where the *client* is still the honest variable.
TIERS="${TIERS:-50 100 200}"
EXPRESS_PORT="${EXPRESS_PORT:-8092}"
FASTIFY_PORT="${FASTIFY_PORT:-8093}"
COMPOSE_SERVICE="${COMPOSE_SERVICE:-paylane-node-payment-api-1}"
# A dedicated database (created by infra/postgres/payment-init.sql). The benchmark generates tens of
# thousands of payments; pointing it at the demo stack's database would leave a settlement backlog and
# a seven-figure ledger balance behind for whoever opens the dashboard next.
BENCH_DB="${BENCH_DB:-payment_bench}"

CONTAINERS=()
cleanup() {
  for name in "${CONTAINERS[@]:-}"; do
    [ -n "$name" ] && docker rm -f "$name" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

wait_health() {
  printf 'waiting for %-10s' "$1"
  for _ in $(seq 1 60); do
    curl -fsS "$2/health/ready" >/dev/null 2>&1 && { echo ok; return; }
    printf '.'; sleep 2
  done
  echo TIMEOUT; exit 1
}

if ! docker inspect "$COMPOSE_SERVICE" >/dev/null 2>&1; then
  echo "expected $COMPOSE_SERVICE to exist — run 'docker compose up -d --build' first" >&2
  exit 1
fi
NETWORK=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$COMPOSE_SERVICE")
IMAGE=$(docker inspect -f '{{.Config.Image}}' "$COMPOSE_SERVICE")

start_twin() {
  local adapter=$1 port=$2
  local name="paylane-bench-${adapter}"
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" \
    --network "$NETWORK" \
    -p "${port}:${port}" \
    -e PORT="${port}" \
    -e HTTP_ADAPTER="${adapter}" \
    -e PAYMENT_DB_URL="postgres://paylane:paylane@postgres-payment:5432/${BENCH_DB}" \
    -e AWS_REGION=ap-southeast-2 \
    -e AWS_ENDPOINT=http://localstack:4566 \
    -e PAYLANE_SNS_TOPIC_ARN=arn:aws:sns:ap-southeast-2:000000000000:payment-events \
    -e OUTBOX_ENABLED=false \
    "$IMAGE" >/dev/null
  CONTAINERS+=("$name")
  wait_health "$adapter" "http://localhost:${port}"
}

echo 'starting both adapters from the same image'
start_twin express "$EXPRESS_PORT"
start_twin fastify "$FASTIFY_PORT"

# Cool down between runs so accumulated TIME_WAIT sockets drain.
#
# This matters more than it looks. On a laptop the ephemeral port range is ~16k
# (49152–65535) and each run burns thousands of them, so running eight scenarios back to back
# exhausts the *client* and the later runs report failures that have nothing to do with the service.
# The first version of this script did exactly that and made fastify look 30× worse than express.
COOLDOWN="${COOLDOWN:-30}"
cooldown() {
  printf 'cooling down %ss (draining TIME_WAIT sockets)\n' "$COOLDOWN"
  sleep "$COOLDOWN"
}

# Adapters interleaved *within* each tier, not one adapter after the other: whatever client-side
# drift remains then affects both equally instead of penalising whichever ran second.
run_scenario() {
  local name=$1 port=$2 label=$3 vus=$4 duration=$5 delay=${6:-}
  local base="http://localhost:${port}"
  echo ">> $name $label vus=$vus${delay:+ delay=${delay}ms}"
  k6 run -q \
    -e BASE_URL="$base" -e VUS="$vus" -e DURATION="$duration" \
    ${delay:+-e SCHEME_DELAY="$delay"} \
    -e RUN_ID="${RUN_ID}-${name}-${label}" \
    -e OUT="bench/out/${name}-${label}.json" \
    bench/mixed.js
  cooldown
}

for vus in $TIERS; do
  run_scenario express "$EXPRESS_PORT" "$vus" "$vus" 15s
  run_scenario fastify "$FASTIFY_PORT" "$vus" "$vus" 15s
done

run_scenario express "$EXPRESS_PORT" slow 200 20s 200
run_scenario fastify "$FASTIFY_PORT" slow 200 20s 200

echo '=== container memory after load (docker stats) ==='
docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' \
  | grep -E 'paylane-bench-(express|fastify)' | tee bench/out/mem.txt

python3 bench/summarize.py
echo 'wrote bench/results.md'
