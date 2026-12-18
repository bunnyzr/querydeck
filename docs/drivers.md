# Adding a data source

This document is for contributors extending QueryDeck with another database or data store.
The goal is to preserve the source's native query model and require no changes to the core
authorization path.

## 1. Register the source type

In `internal/drivers/driver.go`:

1. Add a `SourceType` constant.
2. Add a `SourceInfo` entry (label and default port). The public `/meta` endpoint uses it.
3. Map the type in `ExpectedKind` to the execution payload it accepts:
   - `sql` for SQL-like sources,
   - `redis` for command consoles,
   - `mongo` for document commands,
   - `http` for native REST/GraphQL APIs.
4. Add the constructor to `Open`.
5. Allow the required options in `canonicalOptions` and add type-specific credential
   validation in `NormalizeSpec`. Never trust the frontend for these checks.

## 2. Implement the adapter

Create `internal/drivers/<source>.go`. The interface is deliberately small:

```go
type Driver interface {
    Type() SourceType
    Test(context.Context) error
    Execute(context.Context, ExecuteRequest) (*ExecuteResponse, error)
    Schema(context.Context, []string) ([]SchemaNode, error)
    Close() error
}
```

`Open` should connect and verify connectivity once. It receives a decrypted `ConnSpec`:

```go
type ConnSpec struct {
    Type        SourceType
    Host        string
    Port        int
    Database    string
    Username    string
    Credentials Credentials // Password, APIKey, Token
    Options     map[string]any
}
```

Implementation expectations:

- **Pool or reuse.** SQL drivers use `database/sql` or `pgxpool`; Redis uses a persistent
  pooled TCP client. The manager caches the whole driver per connection, shares one
  in-flight connection attempt per connection ID, and invalidates it when the spec changes.
  A cached driver is retired when the spec changes and closed only after the requests
  using it have released their lease. The database, Redis, and MongoDB pools are capped at
  `driverPoolSize`; the HTTP transport keeps a small bounded idle pool.
- **Honor SQL context safely.** A SQL `ExecuteRequest` may carry `Database` (MySQL) or
  `Schema` (PostgreSQL). Never leak session state through a shared pool: each SQL driver
  pins one session per request and resets or discards it after execution or row writes,
  because they can run user expressions and triggers. MySQL selects the requested database
  with a quoted `USE` and discards the physical session after user SQL or row writes,
  because `go-sql-driver/mysql` does not expose the protocol-level reset connection command
  and SQL cannot clear arbitrary session state; read-only metadata queries can still reuse
  the pool. PostgreSQL sets `search_path` with a parameterized/quoted value, then rolls
  back and resets role/session state, temporary objects, advisory locks, prepared
  statements, and listening channels before release; if a reset fails, discard the
  physical connection rather than returning it to the pool.
- **Respect the context.** Pass `ctx` to every network call. The API layer applies the query
  timeout and client cancellation.
- **Bound results.** Stop reading at `req.Limit` and set `QueryResult.Truncated`. Keep cell
  and payload sizes bounded.
- **Preserve types where possible.** Large integers that cannot survive JavaScript's
  number precision must become strings; decimals may stay strings; timestamps should be
  RFC 3339 UTC. Reuse the helpers in `values.go` (`jsonCell`, `byteCell`, `normalizeJSON`,
  `jsonFallback`) instead of ad-hoc JSON marshalling.
- **No secret leakage.** Do not put passwords, API keys, tokens, or full DSNs into error
  messages. The API redacts known secrets, but drivers should avoid them entirely.
- **Use the shared HTTP console.** For API-shaped stores (`http` kind), build on
  `consoleClient` in `httpclient.go`. It enforces a relative path, method allowlist, no
  redirects, request/response caps, and source-specific auth. Add only the schema
  discovery and open/ping behavior in the source file.
- **Keep native semantics.** A vector database is not SQL. Expose its own routes and bodies,
  then teach the frontend templates. Do not invent a cross-source abstraction unless the
  product requirement genuinely calls for it.

### Execution envelope

`Execute` returns one or more `QueryResult` values plus an optional `ExecuteError` with a
statement index. Kinds:

| Kind | Use |
| --- | --- |
| `table` | Columns and rows. May also include `documents` for a JSON view. |
| `json` | A native JSON response/value (HTTP APIs, Redis replies). |
| `text` | Raw text responses. |
| `message` | No row set, e.g. DDL or DML affected-count. |

Return a top-level error only when the source could not be reached at all; query errors
belong in `ExecuteResponse.Error` so partial results remain visible.

### Row editing

MySQL and PostgreSQL implement the optional `RowWriter` capability used by the data
browser for cell edits, new rows, and row deletion:

```go
type RowWriter interface {
    UpdateRow(ctx context.Context, req UpdateRowRequest) (*UpdateRowResult, error)
    InsertRow(ctx context.Context, req InsertRowRequest) (*InsertRowResult, error)
    DeleteRows(ctx context.Context, req DeleteRowsRequest) (*DeleteRowsResult, error)
}
```

`UpdateRow` resolves the object's primary key itself and returns `ErrRowNotEditable`
(wrapped with a reason) for views, keyless tables, missing columns, generated columns,
and binary columns. It updates the target column using the primary key that was displayed;
if the edited column is part of the key, the new key is used for the MySQL read-back. Only
the target column is written, every identifier is quoted, a nil `Value` becomes `NULL`,
all values are bound parameters, and the stored value is returned for the response
(PostgreSQL uses `RETURNING`; MySQL reads it back after the write). Concurrent edits are
last-write-wins.

`InsertRow` takes a slice of column/value pairs. Columns that are absent use the database
default, and a nil value writes `NULL`. It rejects the same non-writable columns and views,
binds every value, and supports an empty list (an all-defaults row). It does not require a
primary key.

`DeleteRows` takes one primary-key list per selected row and removes them in a single
transaction. A missing row returns `ErrRowConflict`, which rolls back the whole delete, so
the browser cannot report a partial selection as successful. It rejects views and tables
without a primary key for the same reason `UpdateRow` does, and identifiers are always
quoted. The browser sends only the keys it displayed; the driver resolves and re-checks the
object metadata inside the transaction. Row writes run on a pinned session that is reset
(PostgreSQL) or discarded (MySQL) afterward, so trigger or default side effects cannot leak
into later requests.

### Schema paths

`Schema(ctx, path)` receives decoded path segments:

- `nil` → top-level nodes,
- `["public"]` → tables in a schema,
- `["public", "users"]` → columns.

Each expandable node must carry an opaque `Path`. Build it with `EncodePath(parts...)`;
the API decodes it before calling `Schema` again. Nodes need stable IDs, a display kind
(`database`, `schema`, `table`, `view`, `collection`, `index`, `column`, `field`, `vector`,
`info`), and optional detail/meta used by the UI.

Redis is exempt: it returns no tree and implements the optional `RedisExplorer` capability
for SCAN-based keyspace browsing.

## 3. Frontend integration

Add the source to the shared registry in `web/src/lib/query.ts`:

- `SOURCE_META` label, two-letter badge, CSS color variable (`--src-*` in `index.css`),
  default port, family, database label, username/secret/TLS field behavior.
- `defaultView` with a sensible starter console for the source.
- `viewForNode` templates when an object is opened from the query-editor action in the
  schema browser.
- `supportsNodeBrowse`, `createBrowseState`, and `buildBrowseView` to opt into the
  paginated visual data browser. SQL tables/views and MongoDB collections use it now;
  the builder emits a quoted `SELECT … WHERE … ORDER BY … LIMIT/OFFSET` or a `find`
  command with a filter, sort, `skip`, and `limit`. Identifiers are quoted per dialect;
  string values are escaped into plain single-quoted literals (quotes doubled, MySQL
  backslashes escaped, PostgreSQL escape strings only for values that contain a
  backslash), so equality filters compare the column directly and can use its index.
  `LIKE`/`NOT LIKE` (plus `ILIKE`/`NOT ILIKE` on PostgreSQL) send the value as a raw SQL
  pattern, so `%` and `_` keep their wildcard meaning; cross-column search uses
  `LIKE`/`ILIKE` with an explicit `ESCAPE '#'`. Mongo values are regex-escaped or typed.
  Keep any new browse builder injection-safe in the same way.
- `StructureInspector` (optional) to add the Structure view. `InspectStructure` receives
  the decoded schema path and returns table/view info, column flags, detailed indexes,
  foreign-key relations, and triggers. The API exposes it as
  `GET /connections/{id}/structure?path=...`; it is authorized like schema reads.
  Implement it for new SQL sources when table metadata is available.
- Connection dialog fields in `web/src/components/connections/connection-dialog.tsx`
  (`FormState`, `buildOptions`, `buildCredentials`, labels).

Use the existing `SourceIcon`, HTTP console, CodeMirror modes, and result views rather than
building a parallel UI. Keep templates honest: use the source's native paths and payloads.

## 4. Validate

1. Add a real integration test in `internal/drivers/integration_test.go`, gated by
   `QD_TEST_LOCAL=1`, and add the container to `scripts/docker-compose.test.yml`.
   Read any password from a `QD_TEST_*` environment variable set by
   `scripts/test-integration.sh`; do not hardcode credentials. At minimum cover: connect,
   execute a read, execute a write, schema root/children, and cleanup.
2. Add unit tests for parsing/validation unique to the adapter.
3. If a source cannot be run locally (for example Milvus requires a multi-service
   deployment), add a REST-contract test with `httptest` and say so in the docs.
4. Run `make test`, frontend `npm run typecheck && npm run lint`, and the integration suite.

## 5. Security checklist

- The server must authorize every route; never rely on the UI to hide a source.
- Validate host/port/options and credentials in `NormalizeSpec`.
- Row edits must re-check editability and the primary key on the server, and must bind
  values instead of interpolating them.
- Keep secrets out of DTOs; expose only boolean presence flags.
- Bound response sizes and rows.
- Do not follow redirects or accept arbitrary headers for HTTP sources.
- Treat TLS verification as the default; "skip verification" must be an explicit stored
  option.
- Do not log request bodies, query text, or credentials.

`internal/api/api_test.go` is the reference for behavior expected from every connection
type: hidden resources return 404, grantees cannot manage, disabled sessions die, and
responses never contain the stored secret.
