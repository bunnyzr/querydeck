# SQL completion model

## Context

SQL completion originally came from the sidebar's lazy schema tree. The frontend published
expanded nodes into a client cache and handed them to `@codemirror/lang-sql` as a nested
namespace. Three problems followed from that: names only existed after the user expanded
their parent node, tables sat one level below their database or schema so unqualified
references never matched, and columns resolved only through an alias prefix. Passing
`defaultSchema` would have hidden part of that behind a single-schema assumption without
changing the data source.

## Decision

Completion reads a dedicated catalog and resolves names with the statement's syntax tree.

- `GET /connections/{id}/catalog` returns the search path, every schema name, and the
  tables and columns of the requested schemas (default: the connection's search path).
  MySQL reads `information_schema.columns`; PostgreSQL reads `pg_attribute` and takes the
  default path from `current_schemas(false)`. Other sources answer 501.
- The client caches catalog entries per connection and schema with a 60 second TTL and
  backs off for 15 seconds after a failed load. It never derives names from the sidebar.
- `web/src/lib/sql-completion.ts` walks the Lezer syntax tree to collect relations from
  `FROM`, `JOIN`, `INTO`, `UPDATE`, and `TRUNCATE`, including aliases and CTE names, and
  uses the last clause keyword to decide whether the cursor names a relation or a value.
  Unqualified names resolve through the tab's execution schema and then the server search
  path; qualified names resolve through the catalog.
- `@codemirror/lang-sql` keeps the dialect, parser, and keyword completion. Schema
  completion is supplied by the catalog source above.

## Consequences

- Completion does not depend on what the user browsed. Tables and columns are available as
  soon as a tab opens.
- Completion and execution share one resolution context: the schema stored on the tab is
  the schema sent with the query.
- Only declared names are completed. Columns of CTE bodies and derived tables, and quoted
  identifier prefixes, are not derived; they can be added on top of the same scope model.
- The catalog is a snapshot. DDL issued during a session appears after the TTL expires or
  the tab is reopened.

## Rejected

- **`defaultSchema` and `defaultTable`.** They express one default schema and one default
  table, cannot represent joins, CTEs, or correlated subqueries, and leave the data source
  dependent on tree expansion.
- **A flattened namespace for `@codemirror/lang-sql`.** It fixes unqualified table names
  only and relies on the library's deprecated dotted-key input.
- **A language server such as `sqls`.** It adds a process and a protocol bridge to a
  single-binary deployment.
- **Server-side completion.** `pg_query_go` needs cgo, which breaks the static Linux
  build, and a request per keystroke is slower than parsing locally.
