#!/usr/bin/env bash
set -euo pipefail

container="${1:-querydeck-demo-redis}"

docker exec "$container" redis-cli HSET demo:config region sh retries 3 >/dev/null
docker exec "$container" redis-cli SET demo:requests 1842 >/dev/null
docker exec "$container" redis-cli DEL demo:queue >/dev/null
docker exec "$container" redis-cli RPUSH demo:queue job-101 job-102 job-103 >/dev/null
