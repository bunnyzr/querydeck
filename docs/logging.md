# Logging and request correlation

QueryDeck writes structured logs to **stderr**. A supervisor owns the file:
systemd forwards stderr to journald, Docker keeps it in the container log, and a
terminal user sees it directly. The process never opens a log file, so rotation
and retention are configured once on the host.

## Output

`log.format` selects the encoding:

- `json` (default): one JSON object per line, suitable for journald, Docker, and
  collectors.
- `text`: `key=value` lines for local development.

Timestamps use `YYYY-MM-DD HH:MM:SS`. Every line has `time`, `level`, `msg`, and
any fields attached to the request. A typical request line:

```json
{"time":"2026-12-05 10:42:07","level":"INFO","msg":"request","request_id":"8f1c0b7a5d2e4f90","method":"POST","path":"/api/v1/connections/…/execute","route":"POST /api/v1/connections/{id}/execute","remote_ip":"127.0.0.1","user_agent":"Mozilla/5.0","user_id":"…","username":"admin","status":200,"duration_ms":14,"response_bytes":842}
```

## Levels

`log.level` is `debug`, `info`, `warn`, or `error` (default `info`). The levels
map to the usual service-log roles:

| QueryDeck | Equivalent role | Use |
| --- | --- | --- |
| `debug` | DEBUG / TRACE | Development detail, static assets, health checks. |
| `info` | NOTICE | One line per API request after it finishes; startup and shutdown. |
| `warn` | WARNING | Recoverable problems, failed sign-ins, rate limits, cleanup failures. |
| `error` | ERROR | An operation could not complete; the request line also gets `pv_lost=true` for 5xx responses. |

A request produces exactly one `info` line. Do not add another request-level
line in handlers; attach fields with `logging.Add` instead, and log an error
once at the point where it happens.

## Request fields

Middleware creates the request context before routing:

| Field | Meaning |
| --- | --- |
| `request_id` | Correlation id; also returned as `X-Request-ID`. |
| `method`, `path` | HTTP method and raw path. |
| `route` | `ServeMux` pattern, e.g. `PATCH /connections/{id}/rows`. |
| `remote_ip` | Client address, honouring `trust_proxy` when enabled. |
| `user_agent` | Truncated to 256 bytes. |
| `user_id`, `username` | Added after session authentication succeeds. |

An incoming `X-Request-ID` is reused when it is 8–128 characters of
`A-Z a-z 0-9 . _ -`; otherwise a new id is generated. This lets a reverse proxy
or an upstream service carry its own id without allowing arbitrary log
injection. The response always contains `X-Request-ID`.

`internal/logging` stores these fields in the request context and merges them
into every line logged with `InfoContext`, `WarnContext`, or `ErrorContext`.
Handler logs use the request context, so an error line and the final request
line share the same id even when they are written by different layers.

## What is not logged

Passwords, API keys, tokens, cookies, authorization headers, request bodies, and
connection credentials are never fields. Driver errors are passed through
`sanitizeSecrets` before being logged or returned. Paths are logged without the
query string; query parameters may contain user data.

## Audit and query history

Both SQLite tables carry `request_id`:

- `query_history`: one row per execution, including failed and cancelled runs.
- `audit_events`: sign-ins, account changes, connection changes, and grants.

The administrator audit view shows the request id in the event dialog. To trace
an action across the process log and the database:

```sh
journalctl -u querydeck | grep '"request_id":"8f1c0b7a5d2e4f90"'
sqlite3 /var/lib/querydeck/querydeck.db \
  "select action, target_name, request_id from audit_events where request_id = '8f1c0b7a5d2e4f90';"
```

Request ids in `query_history` also make it possible to find the log line for a
query from the history table without storing statements in the process log.

## Retention

The process does not rotate logs. On Linux, configure journald persistence and
limits:

```ini
# /etc/systemd/journald.conf
Storage=persistent
SystemMaxUse=1G
```

On Docker, the compose file already uses the `json-file` driver with size and
file limits. On Homebrew/launchd, the formula appends to
`$(brew --prefix)/var/log/querydeck.log`; use the usual log rotation tooling.
