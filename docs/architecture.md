# Architecture

QueryDeck is a single Go service with an embedded React frontend. The service owns
authentication, authorization, platform metadata, and every outbound database connection.
The browser never talks to a database directly and never receives stored credentials.

```
┌────────────────────────────┐
│ Browser SPA                │
│ React, CodeMirror, Query   │
└─────────────┬──────────────┘
              │ JSON + HttpOnly session cookie, same origin
┌─────────────▼──────────────────────────────────────────────┐
│ Go HTTP server (net/http)                                  │
│                                                            │
│  middleware: request ID, recovery, headers, CSRF, logging  │
│  handlers:   auth, users, connections, grants, execute,    │
│              schema, keyspace, history, audit              │
│  policy:     session -> role -> connection access          │
│                                                            │
│  ┌─────────────────────┐   ┌────────────────────────────┐  │
│  │ Driver manager      │   │ SQLite (platform data)     │  │
│  │ cached pools / HTTP │   │ users, sessions,           │  │
│  │ clients per conn    │   │ connections, grants,       │  │
│  └──────┬──────────────┘   │ history, audit             │  │
│         │                  └────────────────────────────┘  │
│  ┌──────▼──────────────────────────────────────────────┐   │
│  │ MySQL / PostgreSQL / Redis / MongoDB               │   │
│  │ Elasticsearch / Milvus / Qdrant / Weaviate          │   │
│  └─────────────────────────────────────────────────────┘   │
│  embedded UI assets (web/dist)                             │
└────────────────────────────────────────────────────────────┘
```

## Repository layout

| Path | Responsibility |
| --- | --- |
| `cmd/querydeck` | Process startup, configuration, signal handling, graceful shutdown. |
| `internal/api` | HTTP routing, middleware, request validation, authorization policy, DTOs. |
| `internal/store` | SQLite access, models, migrations, pagination and retention queries. |
| `internal/drivers` | Source adapters, connection cache, SQL splitting, value normalization. |
| `internal/auth` | Username/password policy and opaque session tokens. |
| `internal/secretbox` | AES-256-GCM credential encryption and key loading. |
| `internal/config` | Environment/flag configuration. |
| `web` | React frontend and embedded production build (`go:embed`). |
| `scripts` | Docker-based driver integration tests. |

## Platform data model

SQLite is opened in WAL mode with foreign keys and an immediate transaction lock.

| Table | Purpose |
| --- | --- |
| `users` | Username, display name, bcrypt hash (empty for passwordless accounts), role, active flag. |
| `sessions` | SHA-256 hashes of session tokens, expiry, last seen, user agent, IP. |
| `connections` | Non-secret endpoint fields, encrypted secret blob, options JSON, owner. |
| `connection_grants` | Many-to-many access grants created by administrators. |
| `query_history` | Per-user statement snapshots, status, error, rows, duration. |
| `audit_events` | Administrator-visible actions with actor snapshot, target, IP, JSON detail. |

IDs are UUIDs. Timestamps are RFC 3339 UTC strings. Migrations are embedded and applied
sequentially in a transaction on startup. Query history is pruned by the janitor; the
audit log is intentionally retained.

## Authentication and authorization

### Sessions

- Passwords are bcrypt hashes (cost 12); username comparisons are case-insensitive.
- An empty password hash marks a passwordless account. It signs in with only the
  username, while an account with a hash rejects an empty password. Registration and
  administrator-created accounts require a real password; clearing a regular user's
  password, or removing your own, is a deliberate separate action.
- Registration is open: `POST /auth/register` creates a regular account and signs it in.
  Registration is rate-limited per IP and refuses to create the first account before setup.
  The first administrator is created by the setup page and starts passwordless.
- On login, a 32-byte random token is generated. Only its SHA-256 hash is stored.
- The token is delivered as `qd_session`: HttpOnly, SameSite=Lax, optionally Secure.
- A session's user is loaded on every request. Disabled users and expired sessions are
  rejected immediately. Password changes/resets revoke sessions at the store level.
- The server keeps the last-seen timestamp fresh without writing on every request.

### Authorization matrix

| Actor | View | Execute / schema | Edit / delete | Manage grants | Users / audit |
| --- | --- | --- | --- | --- | --- |
| Admin | all connections | all | all | yes | yes |
| Owner | own connection | yes | yes | no | no |
| Grantee | shared connection | yes | no | no | no |
| Other user | not found (404) | no | no | no | no |

Handlers never infer permission from the UI. Connection routes call
`authorizeConnection`, which loads the record, compares the owner, recognizes admins, and
checks the grants table. Hidden connections return 404 rather than confirming existence.

Grant management is administrator-only. This keeps a connection owner from widening access
beyond what the platform operator intended. Admins can see owner identity and grant counts.

Protective invariants on users:

- The first administrator is created only while the user table is empty.
- An administrator cannot change their own role or active status.
- The final active administrator cannot be demoted, disabled, or deleted.
- Disabling an account deletes its sessions.
- Administrators can clear a regular user's password; another administrator's password can
  only be changed or removed from that administrator's own Settings.
- Deleting a user transfers their connections and grant authorship to the administrator
  performing the deletion, then removes the account (sessions, history, and received
  grants cascade).

### CSRF and browser boundaries

Cookies are same-origin and SameSite=Lax. Mutating `/api/` requests additionally require
`X-QueryDeck-Client: web`; any `Origin` header must match the expected host. Responses set a
strict CSP, `nosniff`, `DENY` framing, no-referrer, and a limited permissions policy. There
is no CORS configuration, so browsers on other origins cannot call the API.

### Secrets

Connection secrets are a JSON object (`password`, `apiKey`, or `token`) encrypted with
AES-256-GCM and stored as `v1:<base64 nonce+ciphertext>`. The key comes from
`QUERYDECK_SECRET_KEY` (32-byte base64/hex, or a passphrase hashed with SHA-256) or from a
generated `secret.key` file with `0600` permissions. API DTOs expose boolean "has secret"
flags only. Driver error messages are redacted against the active credentials before they
reach the client or logs.

## Request lifecycle: execution

1. Session middleware resolves the user and rejects disabled accounts.
2. `POST /connections/{id}/execute` loads the connection and checks access.
3. The source-specific `kind` (`sql`, `redis`, `mongo`, `http`) is checked against the
   connection type. SQL requests may carry a MySQL `database` or PostgreSQL `schema`
   context; other kinds ignore it.
4. The encrypted secret is decrypted and the driver manager returns a cached client for
   that connection. The cache fingerprint includes the decrypted spec, so edits and
   rotations create a new client; idle entries are swept.
5. A context with `query.timeout` bounds connection acquisition and execution.
   Client disconnects cancel the database call.
6. The driver returns an `ExecuteResponse`: one or more results plus an optional statement
   error. Query errors are returned with HTTP 200 so the IDE can display partial results;
   connection acquisition failures return 502.
7. A history row records status, duration, rows, and a bounded statement snapshot.
8. The response is JSON-encoded into a source-neutral result envelope
   (`table | json | text | message`) with columns, rows, documents, raw payload, status,
   truncation, and timing.

Limits: `query.max_rows` caps returned rows/documents; individual cells, HTTP bodies,
and URLs are bounded; response bodies from HTTP sources are capped. These limits protect
the server and the browser from pathological data, not the database.

## Request lifecycle: cell edit

`PATCH /connections/{id}/rows` updates one cell in a browsed table. It uses the same
connection authorization as execution, and the driver re-validates the object rather than
trusting the browser: the table must exist, it must not be a view, it must have a primary
key, and the edited column must not be generated or binary. The browser sends the primary
key that identified the row and the new cell value; the row is updated by that key with
bound parameters, including when the key column itself is edited. A missing row returns
`ErrRowConflict`. PostgreSQL returns the stored value with `RETURNING`; MySQL reads the
column back after the write (using the new key when the edited column is part of it).
Identifiers are quoted by the driver; values never become SQL literals. The write is
recorded in query history without the cell content. Concurrent updates are last-write-wins.

## Request lifecycle: row delete

`DELETE /connections/{id}/rows` removes one or more rows from a browsed table. The body
carries the table reference and one primary-key list per selected row. The handler applies
the same SQL-only, authorization, and name/length checks as a cell update, caps the batch at
1000 rows, and passes the keys to the driver. The driver re-reads the table metadata inside
one transaction, rejects views and keyless tables, binds every key value after casting it to
the column type, and deletes each row. A missing row returns `ErrRowConflict` and rolls back
the whole batch, so a stale selection never produces a partially deleted page. The response
reports the total affected rows, and the browser reloads the current page (stepping back one
page when the whole page was deleted). History records the statement shape and row count
without the key values.

## Driver layer

Every adapter implements:

```go
type Driver interface {
    Type() SourceType
    Test(context.Context) error
    Execute(context.Context, ExecuteRequest) (*ExecuteResponse, error)
    Schema(context.Context, []string) ([]SchemaNode, error)
    Close() error
}
```

- **SQL** adapters split scripts with a dialect-aware scanner (quotes, comments,
  PostgreSQL dollar quoting) and execute statements in order. MySQL uses `Exec` for
  statements that cannot return rows; PostgreSQL reads command tags for affected counts.
  All statements in one request share a pinned session, so transactions and `SHOW WARNINGS`
  work across the script; multi-result responses are returned as separate result tabs.
  MySQL selects the requested database on that session with a quoted `USE`. Because the Go
  MySQL driver does not expose the protocol-level reset connection command and SQL alone
  cannot clear arbitrary session state, a session that ran user SQL or a row write is
  discarded after execution instead of returned to the pool; read-only metadata queries can
  reuse the driver pool because they do not run user expressions or triggers. PostgreSQL
  acquires one pooled session per request, sets `search_path` for the selected schema on
  execution, and after every execution or row write rolls back, resets role/session
  settings, drops temporary objects, clears advisory locks, prepared statements, and
  listening channels before releasing it; a failed reset discards the physical connection.
  Session variables, temporary objects, trigger side effects, and open transactions
  therefore cannot leak to another request. Transactions need to be completed inside one
  execution.
- **SQL row editing.** MySQL and PostgreSQL implement the optional `RowWriter` capability
  used by the data browser. It updates one row by primary key (including key columns),
  inserts a row from a column/value list where omitted columns keep their defaults, and
  deletes a batch of primary-keyed rows in one transaction.
- **Redis** parses one command per line with redis-cli-style quoting and executes through
  a persistent pooled TCP client. The adapter also implements the optional `RedisExplorer`
  capability for SCAN-based key browsing and typed key previews.
- **MongoDB** parses Extended JSON into BSON, runs `find`/`aggregate` (and other
  cursor-returning commands) through a cursor with a row bound, and converts documents to
  both a table projection and an Extended JSON document list.
- **HTTP sources** share a hardened native-API client: configured host only, relative
  paths, method allowlist, no redirects, capped bodies, source-specific authentication, and
  status-preserving responses. Elasticsearch, Milvus, Qdrant, and Weaviate add lazy schema
  discovery on top of the same client.

Schema discovery is lazy. Each node may carry an opaque path token (base64url JSON). The
frontend requests children with `GET /connections/{id}/schema?path=…`.

SQL completion does not reuse that tree. It reads `GET /connections/{id}/catalog`, which
returns the schemas unqualified names resolve against, every schema name, and the tables
and columns of the requested schemas. The editor resolves identifiers against that catalog
and the statement's syntax tree: `FROM`/`JOIN` positions offer relations, value positions
offer the columns of the relations in scope, and aliases, qualified names, CTEs, and
schema-qualified lookups all follow the same resolution order the server uses. See
[decisions/0001-sql-completion.md](decisions/0001-sql-completion.md).

Driver lifecycle and connection pooling details are in [drivers.md](drivers.md).

## API surface

All routes are under `/api/v1` unless noted. JSON errors use
`{"error":{"code":"…","message":"…"}}`.

| Area | Routes |
| --- | --- |
| Public | `GET /healthz`, `GET /meta`, `GET /setup/status`, `POST /setup`, `POST /auth/login`, `POST /auth/register` |
| Session | `GET /auth/me`, `POST /auth/logout`, `PATCH /auth/profile`, `POST /auth/password` |
| Users (admin) | `GET/POST /users`, `PATCH/DELETE /users/{id}`, `POST /users/{id}/password` |
| Connections | `GET/POST /connections`, `GET/PATCH/DELETE /connections/{id}`, `POST /connections/test` |
| Grants (admin) | `GET/POST /connections/{id}/grants`, `DELETE /connections/{id}/grants/{userId}` |
| Data | `POST /connections/{id}/execute`, `POST/PATCH/DELETE /connections/{id}/rows`, `GET /connections/{id}/schema`, `GET /connections/{id}/catalog`, `GET /connections/{id}/structure` |
| Redis | `GET /connections/{id}/redis/keys`, `GET /connections/{id}/redis/key` |
| Personal | `GET/DELETE /history` |
| Admin | `GET /audit` |

The frontend adds `X-QueryDeck-Client: web` to every request. API scripts must do the same
for mutating calls. Cookies are same-origin; no API keys exist for external clients.

## Frontend structure

- **React 19 + TypeScript + Vite.** The production build is embedded in the binary.
- **State split:** TanStack Query caches server data (connections, users, schema-adjacent
  lists, structure detail, history, audit). Zustand holds session identity, workspace tabs
  with their SQL database/schema context, editor content, the pinned structure inspector,
  layout sizes, and UI overlays. Tabs are persisted to `localStorage` per authenticated
  user; results are not persisted.
- **Data and query tabs are separate.** A data tab owns the browse state (filters, page,
  sort, selected rows) and a query tab owns an editor and its results. "Open SQL" on a data
  tab builds a query tab from the current generated statement and reuses an existing query
  tab for the same object; the data tab stays in the tab bar with its state intact.
- **IDE surface:** CodeMirror 6 editors (SQL dialects with in-place dialect-aware
  formatting, Extended JSON, a custom Redis mode and command completion), virtualized
  schema tree, a paginated data browser for SQL
  tables/views and MongoDB collections with database-side search, source-aware graphical
  filters that preview their generated predicate, a custom SQL clause with a live
  statement preview, sorting, column visibility, in-place cell editing with typed editors
  (structured and long values open an editor dialog), confirmed multi-row deletion, and a
  Structure view for
  MySQL/PostgreSQL tables and views
  with columns, indexes, relations, triggers, and table metadata; a pinnable right-hand
  structure inspector that survives tab switches; per-SQL-tab database/schema selectors;
  virtualized result grid with sorting, resizing, cell inspection, and CSV/JSON export;
  command palette, resizable panes, query history drawer, and admin tables.
- **Authorization mirrors the API**, but never replaces it. Connection lists contain only
  server-authorized records, and every mutation is still rejected by the server if access
  changed while the page was open.
- **Routing and deep links:** the active connection/tab and history drawer are reflected in
  URL parameters. Admin pages are lazy-loaded.

## Operations

- Graceful shutdown on SIGINT/SIGTERM with a 10-second HTTP drain.
- A janitor runs at startup and hourly: deletes expired sessions, prunes history, and
  closes idle driver connections.
- Health check: `GET /healthz` pings SQLite.
- Logs go to stderr as structured `slog` text; no query bodies, passwords, or API keys are
  logged. Request logging is at debug level, errors at error level.
- The process applies no process-level memory cap; the configured rows/body limits are the
  primary guardrails.

## Testing

- Unit tests cover password policy, session tokens, secret encryption/key loading, SQL
  splitting, normalization, and connection spec validation.
- Frontend unit tests cover the SQL formatter's compact clause layout, browse query and
  filter builders, cell editing and row-edit helpers, grid column sizing, and insert-value
  validation, including multiline strings, dollar-quoted bodies, nested block comments, and
  dialect-specific comment rules.
- API tests exercise setup, login, CSRF, rate limiting, secret redaction, connection test
  spec resolution, credential clearing, visibility grants/revocation, ownership, disabled
  accounts, password resets, audit, and history against a real temporary SQLite database.
- Driver integration tests (Docker) run real queries against Postgres, MySQL, Redis,
  MongoDB, Qdrant, Weaviate, and Elasticsearch. Milvus parsing is pinned with mock HTTP
  contract tests.
- Playwright covers sign-in, navigation, command palette, admin rendering, data browsing,
  server-side search/sort, readable column headers, row selection and export, table
  structure, SQL formatting, and MySQL notes/warnings plus `EXPLAIN` output. The configured
  browser color scheme is light so theme assertions are deterministic. A seed script is not
  required by the Go tests.

## Non-goals

QueryDeck is not a BI or scheduling product. It deliberately omits dashboards, alerts,
scheduled queries, cross-source joins, and a unified query language. New data sources should
retain their native operational semantics.
