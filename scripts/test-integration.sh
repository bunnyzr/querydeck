#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if ! docker info >/dev/null 2>&1; then
  echo "Docker is required for integration tests." >&2
  exit 1
fi

# Keep ephemeral database passwords out of the repository. The same values are
# consumed by docker compose and by the Go integration tests.
export QD_TEST_POSTGRES_PASSWORD="${QD_TEST_POSTGRES_PASSWORD:-$(openssl rand -hex 16)}"
export QD_TEST_MYSQL_PASSWORD="${QD_TEST_MYSQL_PASSWORD:-$(openssl rand -hex 16)}"

COMPOSE=(docker compose -f scripts/docker-compose.test.yml)

cleanup() {
  "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "Starting test databases (Postgres, MySQL, Redis, MongoDB, Qdrant, Weaviate, Elasticsearch)…"
"${COMPOSE[@]}" up -d --wait

echo "Running driver integration tests…"
QD_TEST_LOCAL=1 go test -count=1 ./internal/drivers -run Integration -v

echo "Integration tests passed."
