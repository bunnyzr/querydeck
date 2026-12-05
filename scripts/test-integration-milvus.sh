#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if ! docker info >/dev/null 2>&1; then
  echo "Docker is required for Milvus integration tests." >&2
  exit 1
fi

COMPOSE=(docker compose -f scripts/docker-compose.milvus.yml)

cleanup() {
  "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

"${COMPOSE[@]}" up -d --wait

QD_TEST_LOCAL=1 QD_TEST_MILVUS=1 go test -count=1 ./internal/drivers -run TestMilvusIntegration -v

echo "Milvus integration tests passed."
