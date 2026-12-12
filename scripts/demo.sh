#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

export QD_DEMO_POSTGRES_PASSWORD="${QD_DEMO_POSTGRES_PASSWORD:-querydeck-demo}"
export QD_DEMO_MYSQL_PASSWORD="${QD_DEMO_MYSQL_PASSWORD:-querydeck-demo}"
export QD_DEMO_POSTGRES_PORT="${QD_DEMO_POSTGRES_PORT:-55433}"
export QD_DEMO_MYSQL_PORT="${QD_DEMO_MYSQL_PORT:-53307}"
export QD_DEMO_MONGO_PORT="${QD_DEMO_MONGO_PORT:-57018}"
export QD_DEMO_REDIS_PORT="${QD_DEMO_REDIS_PORT:-56380}"
PORT="${QD_DEMO_PORT:-8080}"
DATA_DIR="${QD_DEMO_DATA_DIR:-./data/demo}"
ADMIN_USER="${QD_DEMO_ADMIN_USER:-admin}"
ADMIN_PASSWORD="${QD_DEMO_ADMIN_PASSWORD:-querydeck-demo}"

if ! command -v jq >/dev/null 2>&1; then
  echo "jq is required to bootstrap the demo connections." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Docker is required for the demo databases." >&2
  exit 1
fi

echo "Starting the fixed demo containers (PostgreSQL, MySQL, MongoDB, Redis)…"
docker compose -f scripts/docker-compose.demo.yml up -d --wait

echo "Seeding demo data…"
docker exec -i querydeck-demo-postgres psql -v ON_ERROR_STOP=1 -U postgres -d querydeck \
  < scripts/demo/seed-postgres.sql >/dev/null
docker exec -i querydeck-demo-mysql mysql -uroot -p"$QD_DEMO_MYSQL_PASSWORD" qd_demo \
  < scripts/demo/seed-mysql.sql
docker exec -i querydeck-demo-mongo mongosh --quiet qd_demo < scripts/demo/seed-mongo.js >/dev/null
./scripts/demo/seed-redis.sh

if [[ ! -x ./bin/querydeck ]]; then
  echo "bin/querydeck is missing; run 'make build' first." >&2
  exit 1
fi

echo "Starting QueryDeck on http://127.0.0.1:${PORT} …"
./bin/querydeck --addr "127.0.0.1:${PORT}" --data-dir "$DATA_DIR" &
SERVER_PID=$!
COOKIES="$(mktemp)"
cleanup() {
  rm -f "$COOKIES"
  kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

BASE="http://127.0.0.1:${PORT}"
for _ in $(seq 1 100); do
  if curl -fsS "$BASE/healthz" >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "QueryDeck exited before becoming ready. Is port ${PORT} already in use?" >&2
    exit 1
  fi
  sleep 0.1
done

if ! curl -fsS "$BASE/healthz" >/dev/null 2>&1; then
  echo "QueryDeck did not become ready on port ${PORT}." >&2
  exit 1
fi

if [[ "$(curl -fsS "$BASE/api/v1/setup/status")" == *'"needsSetup":true'* ]]; then
  jq -n --arg username "$ADMIN_USER" --arg password "$ADMIN_PASSWORD" \
    '{username: $username, displayName: "Admin", password: $password}' |
    curl -fsS -c "$COOKIES" -H 'Content-Type: application/json' \
      -H 'X-QueryDeck-Client: web' --data-binary @- "$BASE/api/v1/setup" >/dev/null
fi

jq -n --arg username "$ADMIN_USER" --arg password "$ADMIN_PASSWORD" \
  '{username: $username, password: $password}' |
  curl -fsS -c "$COOKIES" -H 'Content-Type: application/json' \
    -H 'X-QueryDeck-Client: web' --data-binary @- "$BASE/api/v1/auth/login" >/dev/null

connections="$(curl -fsS -b "$COOKIES" "$BASE/api/v1/connections")"
create_connection() {
  local name="$1" body="$2"
  if [[ "$connections" == *"\"name\":\"${name}\""* ]]; then
    return
  fi

  printf '%s' "$body" |
    curl -fsS -b "$COOKIES" -H 'Content-Type: application/json' \
      -H 'X-QueryDeck-Client: web' --data-binary @- "$BASE/api/v1/connections" >/dev/null
  echo "Created connection ${name}."
}

create_connection "Demo PostgreSQL" "$(jq -n \
  --arg name "Demo PostgreSQL" --argjson port "$QD_DEMO_POSTGRES_PORT" \
  --arg password "$QD_DEMO_POSTGRES_PASSWORD" \
  '{name: $name, type: "postgres", host: "127.0.0.1", port: $port,
    database: "querydeck", username: "postgres",
    credentials: {password: $password}, options: {sslMode: "disable"}}')"

create_connection "Demo MySQL" "$(jq -n \
  --arg name "Demo MySQL" --argjson port "$QD_DEMO_MYSQL_PORT" \
  --arg password "$QD_DEMO_MYSQL_PASSWORD" \
  '{name: $name, type: "mysql", host: "127.0.0.1", port: $port,
    database: "qd_demo", username: "root",
    credentials: {password: $password}, options: {sslMode: "disable"}}')"

create_connection "Demo MongoDB" "$(jq -n \
  --arg name "Demo MongoDB" --argjson port "$QD_DEMO_MONGO_PORT" \
  '{name: $name, type: "mongodb", host: "127.0.0.1", port: $port,
    database: "qd_demo", options: {}}')"

create_connection "Demo Redis" "$(jq -n \
  --arg name "Demo Redis" --argjson port "$QD_DEMO_REDIS_PORT" \
  '{name: $name, type: "redis", host: "127.0.0.1", port: $port, options: {}}')"

cat <<EOF

Demo ready: http://127.0.0.1:${PORT}
Account: ${ADMIN_USER} / ${ADMIN_PASSWORD}

Connections: Demo PostgreSQL, Demo MySQL, Demo MongoDB, Demo Redis.
The containers keep running when QueryDeck stops; re-run 'make demo' to reuse
them. Press Ctrl+C to stop QueryDeck.
EOF

wait "$SERVER_PID"
