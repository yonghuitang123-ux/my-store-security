#!/usr/bin/env bash
# Serialised, audited build-and-deploy for a server where several AI coding agents work.
#
#   ./deploy.sh <agent> <target> "<what changed>"
#
# Guarantees:
#   1. flock serialises deploys: two agents can never build or recreate containers at once.
#      The second one waits (or gives up) and is told who holds the lock.
#   2. Every deploy builds fresh from the current source tree, so one agent can never
#      roll back another agent's edits by shipping a stale pre-built image.
#   3. A pre-deploy guard (predeploy-guard.mjs) must pass before a storefront ships.
#   4. Every attempt, including rejected ones, is appended to an audit log
#      (who, when, target, what changed, result).
#   5. Old images are pruned while the lock is held, so a full disk can't take the site down.
set -uo pipefail

AGENT="${1:?agent}"; TARGET="${2:?target}"; WHAT="${3:?what changed}"
LOCK=/var/lock/deploy.lock
LOG=${DEPLOY_LOG:-/opt/ops/DEPLOY-LOG.md}
SRC=${STOREFRONT_SRC:-/opt/storefront}
WAIT_SECONDS=${WAIT_SECONDS:-1800}
TAG="${AGENT}-$(date +%Y%m%d-%H%M)"

log_result() { printf -- "- result: %s\n\n" "$1" >> "$LOG"; }

exec 9>"$LOCK"
if ! flock -n 9; then
  echo "deploy: another deploy holds the lock ($(cat "$LOCK.owner" 2>/dev/null || echo unknown)); waiting..."
  flock -w "$WAIT_SECONDS" 9 || { echo "deploy: gave up waiting for the lock" >&2; exit 1; }
fi
echo "$AGENT $TARGET since $(date -Is)" > "$LOCK.owner"

printf "## %s — %s — %s\n- changed: %s\n- image tag: %s\n" "$(date -Is)" "$AGENT" "$TARGET" "$WHAT" "$TAG" >> "$LOG"

predeploy_guard() {
  # Run the guard read-only and offline, inside the image that is already serving
  # (the host has no Node). The source is mounted read-only.
  docker run --rm --network none -v "$SRC:/src:ro" "${GUARD_IMAGE:-node:20-alpine}" \
    node /src/scripts/predeploy-guard.mjs /src
}

case "$TARGET" in
  backend)
    (cd /opt/backend && docker compose build backend && docker compose up -d --force-recreate backend worker) \
      || { log_result "FAILED (build or start)"; exit 1; } ;;
  storefront)
    predeploy_guard || { log_result "rejected: predeploy guard failed"; exit 1; }
    # keep the lock until the new containers actually serve HTTP
    (cd "$SRC/deploy" && STOREFRONT_IMAGE_TAG="$TAG" docker compose build storefront \
      && STOREFRONT_IMAGE_TAG="$TAG" docker compose up -d --force-recreate --wait --wait-timeout 180 storefront) \
      || { log_result "FAILED (build or health wait)"; exit 1; } ;;
  *) echo "deploy: unknown target '$TARGET'" >&2; log_result "rejected: unknown target"; exit 2 ;;
esac

# keep what containers use plus the last 48h for rollback
docker image prune -af --filter "until=48h" >/dev/null 2>&1 || true
docker builder prune -af --keep-storage 20GB >/dev/null 2>&1 || true

log_result "success"
echo "deploy: OK agent=$AGENT target=$TARGET tag=$TAG"
