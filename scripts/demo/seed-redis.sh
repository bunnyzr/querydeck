#!/usr/bin/env bash
set -euo pipefail

container="${1:-querydeck-demo-redis}"

# Only add missing demo values. Re-running the demo must not overwrite a value
# the user changed through the app.
docker exec "$container" redis-cli HSETNX demo:config region sh >/dev/null
docker exec "$container" redis-cli HSETNX demo:config retries 3 >/dev/null
docker exec "$container" redis-cli SET demo:requests 1842 NX >/dev/null
if [[ "$(docker exec "$container" redis-cli EXISTS demo:queue)" == "0" ]]; then
  docker exec "$container" redis-cli RPUSH demo:queue job-101 job-102 job-103 >/dev/null
fi
