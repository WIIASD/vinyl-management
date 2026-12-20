#!/usr/bin/env bash
set -euo pipefail

# Deploy vinyl-management via the Portainer REST API wrapper.
# Supports two modes:
#   DEPLOY_MODE=ghcr  (default) — pull published image from GHCR + enable Watchtower updates
#   DEPLOY_MODE=build           — tar local repo and build directly on Portainer Docker endpoint

: "${PORTAINER_ENDPOINT_ID:?Set PORTAINER_ENDPOINT_ID}"
: "${DATA_HOST_DIR:?Set DATA_HOST_DIR}"
: "${DISCOGS_ENV_HOST_PATH:?Set DISCOGS_ENV_HOST_PATH}"

PORTAINER_API="${PORTAINER_API:-$HOME/.local/bin/portainer-api}"
DEPLOY_MODE="${DEPLOY_MODE:-ghcr}"
STACK_NAME="${STACK_NAME:-vinyl-dashboard}"
IMAGE_TAG="${IMAGE_TAG:-ghcr.io/wiiasd/vinyl-management:latest}"
HOST_PORT="${HOST_PORT:-7577}"
DISCOGS_USERNAME="${DISCOGS_USERNAME:-}"
TZ_NAME="${TZ_NAME:-UTC}"
ENABLE_SCHEDULER="${ENABLE_SCHEDULER:-true}"

if [[ "$DEPLOY_MODE" == "build" ]]; then
  REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  TMP_TAR="$(mktemp /tmp/vinyl-management-build-XXXXXX.tar)"
  trap 'rm -f "$TMP_TAR"' EXIT

  tar -cf "$TMP_TAR" -C "$REPO_ROOT" \
    --exclude='.git' \
    --exclude='node_modules' \
    --exclude='.venv' \
    --exclude='__pycache__' \
    --exclude='.pytest_cache' \
    --exclude='.ruff_cache' \
    --exclude='frontend/dist' \
    --exclude='data' \
    --exclude='*.env' \
    --exclude='.env' \
    .

  echo "Building ${IMAGE_TAG} via Portainer endpoint ${PORTAINER_ENDPOINT_ID}..."
  "$PORTAINER_API" POST "/endpoints/${PORTAINER_ENDPOINT_ID}/docker/build?t=${IMAGE_TAG}&rm=true" \
    --no-buffer \
    -H "Content-Type: application/x-tar" \
    --data-binary "@${TMP_TAR}" | python3 -c '
import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    evt = json.loads(line)
    if "stream" in evt:
        sys.stdout.write(evt["stream"])
        sys.stdout.flush()
    if "error" in evt or "errorDetail" in evt:
        err = evt.get("error") or evt.get("errorDetail")
        print(f"BUILD ERROR: {err}", file=sys.stderr)
        raise SystemExit(1)
'
  PULL_IMAGE="false"
  WATCHTOWER_LABEL="false"
elif [[ "$DEPLOY_MODE" == "ghcr" ]]; then
  PULL_IMAGE="true"
  WATCHTOWER_LABEL="true"
else
  echo "error: DEPLOY_MODE must be 'ghcr' or 'build' (got '$DEPLOY_MODE')" >&2
  exit 2
fi

COMPOSE_CONTENT="$(cat <<EOF
services:
  vinyl-dashboard:
    image: ${IMAGE_TAG}
    container_name: ${STACK_NAME}
    restart: unless-stopped
    labels:
      - "com.centurylinklabs.watchtower.enable=${WATCHTOWER_LABEL}"
    ports:
      - "${HOST_PORT}:8000"
    environment:
      - DISCOGS_ENV_FILE=/run/secrets/discogs.env
      - DISCOGS_USERNAME=${DISCOGS_USERNAME}
      - DATA_DIR=/data
      - TZ=${TZ_NAME}
      - ENABLE_SCHEDULER=${ENABLE_SCHEDULER}
    volumes:
      - ${DATA_HOST_DIR}:/data
      - ${DISCOGS_ENV_HOST_PATH}:/run/secrets/discogs.env:ro
EOF
)"

EXISTING_ID="$("$PORTAINER_API" GET /stacks | python3 -c "
import json, sys
stacks = json.load(sys.stdin)
match = next((s['Id'] for s in stacks if s['Name'] == '${STACK_NAME}'), '')
print(match)
")"

PAYLOAD="$(STACK_NAME="$STACK_NAME" COMPOSE_CONTENT="$COMPOSE_CONTENT" PULL_IMAGE="$PULL_IMAGE" python3 - <<'PY'
import json, os
print(json.dumps({
    "name": os.environ["STACK_NAME"],
    "stackFileContent": os.environ["COMPOSE_CONTENT"],
    "prune": True,
    "pullImage": os.environ["PULL_IMAGE"] == "true",
}))
PY
)"

if [[ -n "$EXISTING_ID" ]]; then
  echo "Updating Portainer stack ${STACK_NAME} (id=${EXISTING_ID}, pullImage=${PULL_IMAGE})..."
  "$PORTAINER_API" PUT "/stacks/${EXISTING_ID}?endpointId=${PORTAINER_ENDPOINT_ID}" -d "$PAYLOAD" >/dev/null
else
  echo "Creating Portainer stack ${STACK_NAME} (pullImage=${PULL_IMAGE})..."
  "$PORTAINER_API" POST "/stacks/create/standalone/string?endpointId=${PORTAINER_ENDPOINT_ID}" -d "$PAYLOAD" >/dev/null
fi

echo "Deployed ${STACK_NAME} (${IMAGE_TAG}) on host port ${HOST_PORT}."
