# QueryDeck

[![CI](https://github.com/bunnyzr/querydeck/actions/workflows/ci.yml/badge.svg)](https://github.com/bunnyzr/querydeck/actions/workflows/ci.yml)
[![Release](https://github.com/bunnyzr/querydeck/actions/workflows/release.yml/badge.svg)](https://github.com/bunnyzr/querydeck/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A self-hosted, browser-based IDE for querying and managing databases and data stores.
QueryDeck keeps each source's native language instead of hiding everything behind one
query box: SQL for relational databases, commands for Redis, Extended JSON for MongoDB,
and native REST consoles for search and vector systems.

![QueryDeck workspace](docs/screenshots/workspace.png)

## What it does

- **One workspace, many stores.** MySQL, PostgreSQL, Redis, MongoDB, Elasticsearch,
  Milvus, Qdrant, and Weaviate connections live in the same tab workspace, grouped in the
  sidebar by source family instead of being split into separate products.
- **Native consoles.** SQL editors with schema-aware completion that resolves tables,
  columns, and aliases against the same schema the query runs in, a Redis command console
  with a browsable keyspace (TCP Redis), MongoDB Extended JSON commands, and HTTP consoles
  for Elasticsearch/Kibana-style DSL and vector-database APIs.
- **Join-ready SQL tabs.** Each SQL tab carries its own MySQL database or PostgreSQL
  schema context, so unqualified table names and joins work without opening a table first.
  Start a blank query from a connection, database/schema, or the tab bar; switch context
  from the editor toolbar.
- **Dialect-aware formatting.** Format the selected SQL or the whole script in place with
  MySQL/PostgreSQL-aware keyword casing and indentation. Short flat clauses stay on one
  line; lists and nested expressions keep their indentation.
- **Visual data browsing.** Click a SQL table or view, or a MongoDB collection, and its
  rows load immediately in the result grid. Search across the loaded columns, sort on the
  server by clicking a column header, hide columns, move between pages, change the page
  size, refresh, or open the generated statement in a separate query tab while the data
  tab keeps its filters and page.
- **Graphical filters.** Every data tab opens with a filter row. Add conditions with the
  operators the source speaks (`=`, `≠`, `LIKE`, comparisons, `IS NULL` in SQL; the regex
  helpers in MongoDB), toggle each condition on or off without losing its value, combine
  them with match-all or match-any, and see the generated `WHERE` (or Mongo filter) under
  the conditions. `LIKE` takes a raw SQL pattern, so `%` and `_` keep their wildcard
  meaning. Date and time conditions accept calendar dates plus SQL-style and ISO 8601
  timestamps and reject malformed values before Apply. Filtering runs in the database, not
  in the browser. On SQL sources, use the SQL
  action in the filter row to see the exact statement the filters produce, or replace
  everything after the table name with a custom `WHERE` / `ORDER BY` / `LIMIT` clause; the
  panel previews the result and the two modes are mutually exclusive. **Open SQL** instead
  opens the current statement in a separate query tab and leaves the data tab intact, so
  returning to the filters and page is just a tab click.
- **Editable cells.** Double-click a value to edit it. Values that do not fit their cell,
  structured JSON, and date/time columns open an editor dialog; typing in a cell and
  pressing Enter opens the same dialog. The new value stays editable there, Save applies it,
  and Cancel discards the draft instead of leaving a half-edited cell behind. Date and
  time fields accept SQL-style values such as `2026-12-12 10:35:22` and ISO 8601 values,
  including an explicit zone (converted to UTC for timezone-aware columns), so values can
  be pasted from another client. Invalid dates and times are rejected before they reach
  the database. A nullable cell can be set to `NULL`; an empty text box writes an empty
  string on Save, while an untouched editor leaves a `NULL` cell unchanged. Structured JSON
  opens formatted for editing. Writes identify the row by its
  primary key, including primary-key edits; when two
  sessions edit the same row the later write wins, so refresh to see values changed
  elsewhere. Editing is available for MySQL and PostgreSQL tables with a primary key; views,
  keyless tables, binary columns, and generated columns stay read-only.
- **Row deletion.** Select one or more rows and delete them from the result header after a
  confirmation. Deletes use the displayed primary keys, run in one transaction, and refresh
  the current page. The same read-only rules apply: views and keyless tables cannot be
  deleted from.
- **Row-level export.** Select individual rows and copy or download only those rows as CSV
  or JSON, or export the entire result set. MySQL result messages include multiple result
  sets, affected rows, last insert ID, and server notes/warnings; `EXPLAIN` output is a
  normal result grid.
- **Table structure inspector.** The Structure view lists column types, lengths,
  unsigned/zerofill/binary flags, nullability, defaults, keys, per-column encoding and
  collation, and comments; detailed index rows with sequence, cardinality, sub-part,
  packed, and comments; foreign-key relations; triggers; and table details such as engine,
  character set, collation, row/size estimates, owner, and definitions for views. Pin a
  table into the resizable right-hand inspector to keep its fields visible while writing
  SQL.
- **Server-enforced access.** Every connection operation is authorized on the server.
  Connection credentials are encrypted at rest and never returned to the browser.
- **Single binary deployment.** The React UI is embedded in a Go binary; the only runtime
  state is a SQLite database file.
- **Dense, keyboard-first UI.** Multi-tab queries, a command palette, resizable panes,
  virtualized result grids, query history, an administrator audit log, coordinated
  soft-white and graphite themes, and a monospace code editor.
- **Complete administration.** Accounts can self-register; administrators create, disable,
  and delete accounts, clear passwords, control platform access, inspect every connection,
  and grant users access to connections owned by others.

## Supported sources

| Source | Query experience | Schema browser |
| --- | --- | --- |
| MySQL | SQL editor | Databases → tables/views → columns |
| PostgreSQL | SQL editor | Schemas → tables/views → columns |
| Redis | One command per line; selection-aware execution | Keyspace scanner with key inspector |
| MongoDB | Extended JSON commands (`find`, `aggregate`, …) | Databases → collections; documents or table view |
| Elasticsearch | Native HTTP console (`_search`, `_cat`, mappings) | Indices → mapped fields |
| Milvus | Native REST v2 console | Collections → fields/vector dimensions |
| Qdrant | Native REST console | Collections → vectors/payload schema |
| Weaviate | Native REST/GraphQL console | Classes → properties |

SQL tables and views plus MongoDB collections have a paginated data browser: selecting one
loads its rows immediately, with cross-column search, a graphical filter builder,
server-side sorting, column visibility, page sizing, refresh, and an **Open SQL** / **Open
query** action that opens the current statement in a separate query tab while the data tab
and its filters and page stay available. Search, filtering, and sorting are applied
by the database, not just to the visible page. MySQL and PostgreSQL tables and views also
have a **Structure** view with schema and table metadata. The same structure can be pinned
into a right-hand inspector, which stays open while you edit unrelated SQL tabs. Redis has
its keyspace inspector; HTTP-native sources show structured JSON and raw response views.

![QueryDeck data browser](docs/screenshots/data-browser.png)

![QueryDeck table structure](docs/screenshots/table-structure.png)

HTTP-based sources use their own route, body, status code, and response shapes.

## Installation

QueryDeck ships as a single binary with the React UI embedded. Docker is used only for the
optional Compose deployment and the integration-test databases.

### Prebuilt packages (recommended)

Download the archive for the host from the
[GitHub releases page](https://github.com/bunnyzr/querydeck/releases):

- Linux: `querydeck_<version>_linux_amd64.tar.gz` or `querydeck_<version>_linux_arm64.tar.gz`
- macOS: `querydeck_<version>_darwin_amd64.tar.gz` or `querydeck_<version>_darwin_arm64.tar.gz`

Each archive contains the `querydeck` binary, `LICENSE`, `querydeck.service`,
`querydeck.toml.example`, and `querydeck.env.example`. Verify the download against
`SHA256SUMS`, extract it, then run:

```sh
mkdir -p data
./querydeck --addr 127.0.0.1:8080 --data-dir ./data
```

The target needs a writable data directory and, for outbound TLS to databases,
`ca-certificates`. The Linux binary is static (`CGO_ENABLED=0`). The macOS binary uses only
macOS system libraries and requires macOS 13 or newer.

#### RPM and DEB packages

Release packages are produced for x86_64/amd64 and aarch64/arm64:

```sh
sudo rpm -ivh querydeck-<version>-1.x86_64.rpm   # RHEL, CentOS, Rocky, Alma
sudo dpkg -i querydeck_<version>-1_amd64.deb     # Debian, Ubuntu
sudo apt-get -f install                           # if base packages are missing
sudo systemctl enable --now querydeck
```

Both packages install `/usr/bin/querydeck`, `querydeck.service`, a default
`/etc/querydeck/config.toml` (mode `0644`), an optional `/etc/querydeck/querydeck.env`
(mode `0600`, for secrets), and the `/var/lib/querydeck` data directory owned by the
`querydeck` system user. The DEB keeps these files as dpkg conffiles; the RPM marks them as
noreplace config files. Upgrades keep the configuration and data; uninstalling keeps the
data directory and the user.

The binary is static. The packages declare only base-system packages (`systemd`,
`ca-certificates`, and `shadow-utils` or `passwd` for account creation). The service unit
uses only directives available in systemd 219, so it also runs on CentOS/RHEL 7. The
packages are unsigned; sign them with your own GPG key before distributing them.

#### Homebrew (macOS)

The formula lives in this repository, so tap the repository explicitly:

```sh
brew tap bunnyzr/querydeck https://github.com/bunnyzr/querydeck
brew install querydeck
brew services start querydeck
```

If Homebrew asks you to trust the tap, run `brew trust bunnyzr/querydeck` once.

The service listens on <http://127.0.0.1:8080> and stores its SQLite database and
encryption key under `$(brew --prefix)/var/querydeck`. Logs are written to
`$(brew --prefix)/var/log/querydeck.log`. Use `brew services stop querydeck` to stop it and
`brew upgrade querydeck` to upgrade. The first visit still creates the passwordless
administrator, so set a password before exposing the instance.

#### Linux systemd service from an archive

For a production Linux host without a package manager, extract the archive and install the
binary, unit, and environment example:

```sh
sudo useradd --system --home /var/lib/querydeck --shell /usr/sbin/nologin querydeck
sudo install -d -m 0700 -o querydeck -g querydeck /var/lib/querydeck
sudo install -m 0755 querydeck /usr/bin/querydeck
sudo install -d -m 0755 /etc/querydeck
sudo install -m 0644 querydeck.service /etc/systemd/system/querydeck.service
sudo install -m 0644 querydeck.toml.example /etc/querydeck/config.toml
sudo install -m 0600 querydeck.env.example /etc/querydeck/querydeck.env
sudo systemctl daemon-reload
sudo systemctl enable --now querydeck
```

See [docs/deployment.md](docs/deployment.md) for reverse proxy, HTTPS, firewall, backup,
and upgrade guidance. The service binds to loopback by default; put an HTTPS reverse proxy
in front of it.

### Build from source

Building requires Go 1.27+ and Node.js 24+. Node.js is only needed to rebuild the embedded
frontend; `make build` does that before compiling the binary. The frontend build is not
committed, so `go build` or `go test ./...` on a fresh clone needs `make build-web` first.

#### make build / make release

From a checkout:

```sh
make build                     # host-architecture binary in bin/querydeck
make build CGO_ENABLED=1       # host binary that uses the system resolver and NSS modules
make release                   # Linux and macOS amd64/arm64 binaries and archives in dist/
make packages VERSION=0.1.2    # RPM and DEB packages from the Linux binaries
```

Run the built binary with:

```sh
mkdir -p data
./bin/querydeck --addr 127.0.0.1:8080 --data-dir ./data
```

The version is read from `git describe`, so a build from a tagged commit records that tag.
`make build` is static by default; build with `CGO_ENABLED=1` when database hostnames depend
on system resolver features such as NSS modules or macOS scoped DNS, and see
[docs/deployment.md](docs/deployment.md#build-the-binary) for the requirements.
`make release` requires Node.js to rebuild the frontend; `make packages` additionally uses
nfpm, downloaded on first run, and requires an explicit `MAJOR.MINOR.PATCH` version, with an
optional `-alpha.N`, `-beta.N`, or `-rc.N` suffix. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the release process.

#### Docker Compose (optional)

```sh
echo "QUERYDECK_SECRET_KEY=$(openssl rand -base64 32)" > .env
# Optional settings are documented in .env.example.
docker compose up -d --build
```

Each release also publishes a multi-architecture image for `linux/amd64` and
`linux/arm64` to `ghcr.io/bunnyzr/querydeck`:

```sh
docker pull ghcr.io/bunnyzr/querydeck:latest
```

Run it with the same environment variables and `/data` volume as the Compose service, and
keep `QUERYDECK_SECRET_KEY` stable across restarts.

## First run

Open <http://127.0.0.1:8080>. The first launch asks you to create the administrator
account. It starts without a password; set one from Settings after signing in. Everyone
else can create a regular account from the sign-in page — registration is open, and new
accounts never receive administrator rights. The platform database and the credential
encryption key are created under `--data-dir`; back up that directory. Set up the instance
before exposing it broadly: while no account exists, the first visitor can claim the
administrator role, and any registered account can create connections to hosts reachable
from this server.

## Local demo

`make demo` builds QueryDeck, starts a fixed set of Docker containers, seeds them, and
serves the app on <http://127.0.0.1:8080> with the account `admin` / `querydeck-demo`.
The demo, `make dev`, and `make dev-server` all start the Go service on the app's default
address, so run one at a time or set `QD_DEMO_PORT` to give the demo another port.
The containers keep their names and named volumes, so repeated runs reuse the same
databases instead of creating a new set:

| Connection | Container | Port | Data |
| --- | --- | --- | --- |
| Demo PostgreSQL | `querydeck-demo-postgres` | 55433 | `querydeck.demo_events`, `demo_users` |
| Demo MySQL | `querydeck-demo-mysql` | 53307 | `qd_demo.demo_events`, `demo_users` |
| Demo MongoDB | `querydeck-demo-mongo` | 57018 | `qd_demo.demo_events` |
| Demo Redis | `querydeck-demo-redis` | 56380 | `demo:*` keys |

Ports bind to loopback. The seed scripts under `scripts/demo/` only add missing rows, so
restarting the demo does not duplicate or overwrite data. Ports and the administrator
password are set with `QD_DEMO_*` variables; changing them after the first run requires
recreating the named volumes and `data/demo`, because the containers and stored connections
keep their first-run values. See `scripts/demo.sh`.

## Configuration

Configuration lives in a commented TOML file. QueryDeck looks for `--config <path>`,
`QUERYDECK_CONFIG`, `/etc/querydeck/config.toml`, then `./querydeck.toml`; an explicit path
must exist, while the default search is optional. Precedence is built-in defaults, config
file, environment, then command-line flags. Environment overrides remain available for
containers and for the secret, but normal deployments use the file.

```toml
[server]
addr = "127.0.0.1:8080"
trust_proxy = false
secure_cookies = "auto"

[storage]
data_dir = "/var/lib/querydeck"

[query]
timeout = "60s"
max_rows = 2000

[session]
ttl = "720h"

[history]
retention_days = 90

[log]
level = "info"   # debug, info, warn, error
format = "json"  # json or text
```

| Key | Default | Description |
| --- | --- | --- |
| `server.addr` | `127.0.0.1:8080` | HTTP listen address. Use `0.0.0.0:8080` only for direct LAN access or containers. |
| `server.trust_proxy` | `false` | Trust `X-Forwarded-For`, `X-Forwarded-Host`, and `X-Forwarded-Proto`. |
| `server.secure_cookies` | `auto` | `auto`, `true`, or `false`. `auto` follows TLS / trusted proxy headers. |
| `storage.data_dir` | `./data` | Directory for the platform database and encryption key. |
| `storage.db_path` | `<data-dir>/querydeck.db` | SQLite database path. |
| `query.timeout` | `60s` | Maximum execution time per request. |
| `query.max_rows` | `2000` | Upper bound on rows/documents returned per execution. |
| `session.ttl` | `720h` | Session lifetime. |
| `history.retention_days` | `90` | Query history retention; `0` disables pruning. |
| `log.level` | `info` | `debug`, `info`, `warn`, or `error`. |
| `log.format` | `json` | `json` (structured) or `text` (local development). |

The main file contains no secrets and is installed with mode `0644`. The optional
`/etc/querydeck/querydeck.env` is `0600` because it can hold `QUERYDECK_SECRET_KEY`; the
generated `<data-dir>/secret.key` is also `0600`. **Back up that key with the SQLite
database.** Changing it makes existing connection credentials unreadable.

API requests log one `info` line with a request id, status, duration, and user; see
[Logging](docs/logging.md). Set `log.level = "debug"` for development detail. Request ids
are also stored in query history and audit events so an action can be traced from the
database to the process log.

When deploying behind a reverse proxy:

- Forward the original `Host` header.
- Terminate TLS at the proxy and set `X-Forwarded-Proto: https`.
- Set `server.trust_proxy = true` so secure cookies and client IPs are handled correctly.

### Data and backups

The platform database stores users, sessions, connections (with AES-GCM-encrypted
credentials), grants, query history, and audit events. For a consistent backup, stop the
service and copy the entire data directory, or use SQLite's online backup tooling. The
directory contains the WAL files and `secret.key`.

## Security model

- **Authentication.** Password sign-in with bcrypt hashes and HttpOnly, SameSite=Lax
  session cookies. Accounts without a password sign in with only their username; an
  account that has a password rejects an empty one. Sessions are revoked when an account is
  disabled, a password is reset or cleared, or a user changes their own password.
- **Authorization is server-side.** Hiding a UI button is never the control. Every
  connection read, execute, schema, history, and grant request is checked against the
  current session.
- **Grid writes.** Cell edits use the connection's execution permission, but the update
  statement is built on the server from validated table, column, and key names; values are
  bound parameters, and the row is located by the primary key that was displayed.
  Concurrent edits are last-write-wins.
- **Roles.** Administrators see and manage all connections, users, and grants. Owners can
  edit and delete their own connections and run queries. Grantees can run queries and
  browse schema, but cannot edit settings, view credentials, or change access.
- **Credentials.** Secrets are encrypted with AES-256-GCM before storage. Responses expose
  only `hasPassword` / `hasApiKey` / `hasToken` flags, never the credentials.
- **CSRF.** Mutating API calls require the `X-QueryDeck-Client: web` header and, when an
  `Origin` is present, a same-origin check. The session cookie is SameSite=Lax.
- **Account policy.** Registration is open: anyone who can reach the instance can create a
  regular account, and new accounts never receive administrator rights. Administrators can
  create, disable, and delete accounts, reset passwords, and clear a regular user's
  password so that account signs in with only its username. The last active administrator
  cannot be disabled, demoted, or deleted. Deleting a user removes their sessions and query
  history; the connections they own and grants they created are transferred to the
  administrator performing the deletion.
- **Abuse controls.** Login attempts are rate-limited per account/IP pair and per IP.
  Registration is rate-limited per IP.
- **Network reach.** Any account can create a connection, and connections make the
  QueryDeck server reach hosts that are reachable from it. Because registration is open,
  deploy QueryDeck on a trusted network or behind an authenticating reverse proxy, and
  treat the instance URL as a privileged endpoint.

Platform access and database permissions are separate boundaries: QueryDeck enforces who
may use a connection; the database enforces what that connection's credentials may do.

## Development

Development requires Go 1.27+, Node.js 24+, and `golangci-lint` v2 for `make check` and
`make lint`.

```sh
make dev          # Go API on :8080 and Vite on :5173 (proxy)
make test         # Go unit and API tests
make test-web     # frontend unit tests
make check        # TypeScript typecheck, ESLint, frontend tests, Go tests/vet, golangci-lint
make lint         # golangci-lint
make build        # production frontend + single binary
make packages VERSION=X.Y.Z   # release archives + RPM and DEB packages in dist/
make rpm VERSION=X.Y.Z        # release archives + RPM packages in dist/
make deb VERSION=X.Y.Z        # release archives + DEB packages in dist/
```

UI tests are Playwright-based and expect a running instance:

```sh
cd web
QD_E2E_URL=http://127.0.0.1:8080 \
QD_E2E_USER=admin \
QD_E2E_PASSWORD='…' \
QD_E2E_CONNECTION='<PostgreSQL connection name>' \
QD_E2E_SQL='SELECT 1;' \
npx playwright test e2e/workspace.spec.ts
```

`QD_E2E_PASSWORD` must be set even when the account has no password; use
`QD_E2E_PASSWORD=` for a passwordless account.

The data browser test is opt-in and needs a connection with a table that has more than one
page of rows:

```sh
cd web
QD_E2E_URL=http://127.0.0.1:8080 \
QD_E2E_USER=admin \
QD_E2E_PASSWORD='…' \
QD_E2E_BROWSE_CONNECTION='<PostgreSQL connection name>' \
QD_E2E_BROWSE_SCHEMA='<schema>' \
QD_E2E_BROWSE_TABLE='<table>' \
npx playwright test e2e/browse.spec.ts
```

The MySQL message test is also opt-in:

```sh
cd web
QD_E2E_URL=http://127.0.0.1:8080 \
QD_E2E_USER=admin \
QD_E2E_PASSWORD='…' \
QD_E2E_MYSQL_CONNECTION='<MySQL connection name>' \
npx playwright test e2e/sql-messages.spec.ts
```

The README screenshots are generated by `e2e/demo.spec.ts`. Set
`QD_E2E_SCREENSHOT_DIR=../docs/screenshots` and the `QD_E2E_BROWSE_*` variables to capture
the workspace, data browser, and table structure images.

Driver integration tests start Docker databases (Postgres, MySQL, Redis, MongoDB, Qdrant,
Weaviate, Elasticsearch) and exercise real queries:

```sh
make test-integration
```

The script generates ephemeral database passwords for each run; no test credentials are
stored in the repository.

Architecture and contributor references:

- [Architecture](docs/architecture.md)
- [Logging and request correlation](docs/logging.md)
- [Deployment without Docker](docs/deployment.md)
- [Adding a data source](docs/drivers.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## Limits

- MongoDB uses Extended JSON (`{"$oid":"…"}`, `{"$numberLong":"…"}`), not the legacy
  `mongosh` JavaScript syntax.
- SQL scripts do not implement MySQL `DELIMITER` blocks. Submit statements individually.
- Result sets are bounded by `query.max_rows`; very large cells and HTTP responses are
  truncated with a visible marker.
- MySQL notes, warnings, and errors are retrieved from `SHOW WARNINGS` after each
  statement and labeled by level; `EXPLAIN`'s `Note 1003` is a normal server note, not a
  warning. QueryDeck issues this read-only retrieval query without re-executing your
  statement. Include `SHOW WARNINGS` in the same execution if you want the raw
  `Level / Code / Message` table; later executions may use a different pooled session.
  PostgreSQL `NOTICE` messages are not surfaced, and MySQL's OK-packet `info` text (for
  example `Rows matched`) is not exposed by `database/sql`; affected rows, last insert ID,
  server messages, and result sets are shown.
- Cell edits and row deletes use the primary key to locate rows, and a multi-row delete is
  one transaction. Rows without a primary key cannot be identified safely, so keyless
  tables, views, binary columns, and generated columns stay read-only in the grid; use the
  SQL editor for everything else. MongoDB documents are read-only in the grid.
- A custom browse clause is executed as part of the page query. It runs with the
  connection's own credentials and supports a single statement; if it sets `LIMIT` or
  `OFFSET`, the page controls are disabled because the clause owns paging.
- The Structure view covers MySQL and PostgreSQL tables and views. Search and vector
  sources keep their native schema tree and API consoles instead of a SQL table inspector.
- A PostgreSQL connection is tied to one database; the schema selector switches
  `search_path` within that database. Use separate connections for multiple PostgreSQL
  databases. Cross-database MySQL joins still use explicit `database.table` names.
- Each SQL execution is self-contained. A transaction must be opened and committed in the
  same execution; an open transaction is rolled back when the request ends. Temporary
  objects are not a durable workspace across executions.
- Query history is per-user and pruned by retention. The administrator audit log is kept.
- Deleting a user removes their sessions and query history and transfers their connections
  and grant authorship to the administrator performing the deletion. Accounts can also be
  disabled without removing anything.

## License

MIT. See [LICENSE](LICENSE).
