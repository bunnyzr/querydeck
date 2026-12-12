# Fixed demo containers

## Context

Local demo environments were built by hand. Containers were created with ad-hoc names and
anonymous volumes, they did not publish ports to the host, and each session left another
set behind. The PostgreSQL container happened to contain demo tables; MySQL was empty, so
the same demo did not exercise the second SQL source. The integration-test compose file was
sometimes reused for demos even though its lifecycle ends in `down -v`, and its passwords
are generated per run.

## Decision

- `scripts/docker-compose.demo.yml` is the single demo environment. It uses the fixed
  project name `querydeck-demo`, fixed `container_name`s, named volumes, and loopback port
  bindings for PostgreSQL (55433), MySQL (53307), MongoDB (57018), and Redis (56380).
- `make demo` starts those containers with `up -d --wait`, applies idempotent seed scripts
  under `scripts/demo/`, builds the binary, starts QueryDeck on 127.0.0.1:8080 with
  `data/demo`, bootstraps `admin` / `querydeck-demo` and the four demo connections through
  the API, then waits in the foreground. The app process is stopped by Ctrl+C; the
  containers and their named volumes stay up for the next run.
- Seeds are re-applied on every start but only insert missing rows and fields
  (`ON CONFLICT DO NOTHING`, `INSERT IGNORE`, Mongo `$setOnInsert`, Redis `HSETNX` /
  `SET … NX`), so a restart does not duplicate or overwrite data the user changed.
- The integration-test compose file remains separate and ephemeral. `make test-integration`
  still owns its own containers, random passwords, and `down -v` cleanup.

## Consequences

- Repeated demos reuse the same containers and data; `docker ps` shows four stable demo
  containers plus whatever the user runs.
- The demo and the test suite cannot collide on ports. Integration tests still create and
  remove their own containers.
- Switching an existing ad-hoc demo to this set requires removing the old containers once.
  Their data is disposable; the seed scripts recreate an equivalent data set. Anonymous
  volumes left by the old containers can be pruned manually.
- The demo needs `jq` on the host to build connection payloads safely.

## Rejected

- **Running QueryDeck inside the compose network.** It avoids publishing database ports,
  but the image would have to be rebuilt for every frontend/backend change and the app data
  would move into a container volume. A host binary against loopback ports keeps iteration
  fast and the data directory visible.
- **Reusing the integration-test containers.** Their passwords are generated per run, and
  their cleanup is designed to delete the data. Sharing them would make the demo depend on
  whether tests ran.
- **Seeding only through image initdb scripts.** Those scripts run only on an empty volume,
  so a container that already existed would never receive new demo tables.
