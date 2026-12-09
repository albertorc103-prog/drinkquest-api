#!/usr/bin/env bash
# Runner Linux / Render Free (E.4.7 / E.4.12) — R1–R8 Redis IT private.
# Requiere env ya inyectado por Render. No imprime secretos.
# E.4.12: RUN_ID completo (no truncar a 8 caracteres).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "[e4.7-cloud-run] pwd=$ROOT node=$(node -v)"

if [[ "${DRINKQUEST_IT_ENV:-}" != "1" ]]; then
  echo "[e4.7-cloud-run] FAIL: DRINKQUEST_IT_ENV!=1" >&2
  exit 1
fi
if [[ "${DRINKQUEST_IT_REDIS_TEST_AUTHORIZED:-}" != "1" ]]; then
  echo "[e4.7-cloud-run] FAIL: missing DRINKQUEST_IT_REDIS_TEST_AUTHORIZED=1" >&2
  exit 1
fi
if [[ -z "${DRINKQUEST_IT_REDIS_HARNESS_RUN_ID:-}" ]]; then
  echo "[e4.7-cloud-run] FAIL: missing DRINKQUEST_IT_REDIS_HARNESS_RUN_ID" >&2
  exit 1
fi

HOST_PIN="${DRINKQUEST_IT_REDIS_HOST_PIN:-red-dcc7blei0phs738lpip0}"
SID="${DRINKQUEST_IT_REDIS_SERVICE_ID:-$HOST_PIN}"
export DRINKQUEST_IT_REDIS_MODE=private
export DRINKQUEST_REDIS_IT_URL="${DRINKQUEST_REDIS_IT_URL:-${REDIS_URL:-}}"

if [[ -z "${DRINKQUEST_REDIS_IT_URL}" ]]; then
  echo "[e4.7-cloud-run] FAIL: missing Redis IT URL env" >&2
  exit 1
fi

# E.4.12: identificador completo — el harness hashea SHA-256 internamente.
RUN_ID="${DRINKQUEST_IT_REDIS_HARNESS_RUN_ID}"
TIMEOUT_MS="${DRINKQUEST_IT_REDIS_HARNESS_TIMEOUT_MS:-120000}"

echo "[e4.7-cloud-run] redis_mode=private host_pin=${HOST_PIN} run_id_len=${#RUN_ID}"

exec node tools/fase6-3-7e4-3-redis-it-harness.mjs \
  --live \
  --redis-mode private \
  --expected-host "$HOST_PIN" \
  --expected-service-id "$SID" \
  --run-id "$RUN_ID" \
  --timeout-ms "$TIMEOUT_MS"
