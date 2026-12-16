#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-}"
if [[ "$TARGET" != "prod" && "$TARGET" != "staging" ]]; then echo "Usage: scripts/deploy.sh <prod|staging>" >&2; exit 2; fi
BASE="/opt/rajasthan"
if [[ "$TARGET" == "prod" ]]; then
  DIR="$BASE/app-prod"; BRANCH="main"; SERVICE="app-prod"; ENV_FILE="$BASE/env/production.env"
else
  DIR="$BASE/app-staging"; BRANCH="staging"; SERVICE="app-staging"; ENV_FILE="$BASE/env/staging.env"
  if ! git -C "$DIR" show-ref --verify --quiet "refs/remotes/origin/$BRANCH"; then BRANCH="main"; fi
fi

echo "[deploy] target=$TARGET branch=$BRANCH dir=$DIR"
sudo -u ubuntu git -C "$DIR" fetch origin --prune
sudo -u ubuntu git -C "$DIR" reset --hard "origin/$BRANCH"

get_env() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '"' || true; }
DATA_SOURCE="$(get_env NEXT_PUBLIC_DATA_SOURCE)"; DATA_SOURCE="${DATA_SOURCE:-cdse}"
SITE_URL="$(get_env NEXT_PUBLIC_SITE_URL)"
HOSTS="$(cat "$BASE/hosts.env")"
set -a; eval "$HOSTS"; set +a

cd "$DIR/deploy"
export APP_PROD_DIR="$BASE/app-prod" APP_STAGING_DIR="$BASE/app-staging"
export NEXT_PUBLIC_DATA_SOURCE="$DATA_SOURCE"
if [[ "$TARGET" == "prod" ]]; then export PROD_SITE_URL="${SITE_URL:-https://${PROD_HOST}}"; else export STAGING_SITE_URL="${SITE_URL:-https://${STAGING_HOST}}"; fi

# Build first; a failed build exits before touching the running container.
docker compose -f docker-compose.yml build "$SERVICE"
docker compose -f docker-compose.yml up -d --no-deps "$SERVICE"
docker compose -f docker-compose.yml up -d caddy scheduler

echo "[deploy] waiting for health..."
for i in $(seq 1 60); do
  if docker compose -f docker-compose.yml ps --status running --services | grep -qx "$SERVICE"; then
    CONTAINER="$(docker compose -f docker-compose.yml ps -q "$SERVICE")"
    if docker inspect --format '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null | grep -q healthy; then
      docker image prune -f >/dev/null || true
      echo "[deploy] $TARGET is healthy: https://${PROD_HOST:-$STAGING_HOST}"
      exit 0
    fi
  fi
  sleep 2
done
echo "[deploy] health check timed out after 120s" >&2
exit 1
