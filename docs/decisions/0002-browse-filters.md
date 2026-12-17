# Data browser filters

## Context

The data browser's filter panel was a draft editor. Opening it with no applied conditions
showed an empty panel, a condition only appeared after "Add condition", and the only way to
exclude a condition was to delete it. Applying the deletion removed the row from the tab
state, so the next time the user wanted it they had to retype it. The text operator menu
also used labels SQL does not have (`contains`, `starts with`, `ends with`), which hid the
fact that the generated statement uses `LIKE` / `ILIKE`. On PostgreSQL, `contains` was
case-insensitive while `=` stayed case-sensitive, so the same column behaved differently
depending on the operator.

## Decision

- The filter strip is always visible in the data view and starts with one row.
- `BrowseFilter` carries `enabled?: boolean`. Unchecked rows stay in the tab state and are
  skipped by both the SQL and MongoDB builders. Filters saved before the flag existed have
  no value and stay enabled.
- SQL sources offer SQL operators: `=`, `≠`, `>`, `≥`, `<`, `≤`, `LIKE`, `NOT LIKE`,
  `IS NULL`, `IS NOT NULL`; PostgreSQL also offers `ILIKE` / `NOT ILIKE`. `LIKE` takes a raw
  SQL pattern, so `%` and `_` keep their wildcard meaning. MongoDB keeps the
  `contains` / `starts with` / `ends with` helpers it implements with `$regex`.
- Saved text filters using the old labels are rewritten to the equivalent LIKE pattern when
  the editor loads them. The SQL builder keeps the legacy cases, so untouched tab state
  still executes with the same meaning.
- The strip previews the filter clause (`WHERE …` or the Mongo filter document) while the
  user edits. Apply stays explicit; Enter applies and Escape resets to the applied state.
- "Disable all" turns every condition off without deleting it. Deleting a row is the only
  destructive action.
- Generated predicates compare scalar and string columns directly for equality and
  ordering so the database can use the index. Pattern operators (`LIKE` / `ILIKE`) cast
  non-string storage types (`JSON`, arrays, `uuid`, …) because SQL has no text pattern
  operator for them; string types with modifiers such as `VARCHAR(64)` compare directly.
  Type names are normalized before this decision.
- Saved filters reconcile their column type, kind, and operator against the live columns
  when the tab opens. A text filter saved against a numeric column becomes a numeric filter;
  its value is kept, and validation reports it if it no longer fits.
- Temporal values are validated as calendar dates and clock times before Apply. Timestamp
  columns accept a calendar date, SQL-style `YYYY-MM-DD HH:MM:SS`, and ISO 8601 date-times
  with an optional explicit zone; bare date columns accept only a calendar date. Values
  that `Date.parse` tolerates but a database rejects, such as `1`, fail validation with an
  inline message instead of producing a failed query.

## Consequences

- A condition survives toggling, reopening the tab, and switching tabs, because tab state
  is persisted.
- Filters speak the database's language. Case sensitivity is explicit: PostgreSQL `LIKE` is
  case-sensitive and `ILIKE` is not; MySQL's `LIKE` follows the column collation.
- The operator menu depends on the source, so the shared filter UI no longer pretends SQL
  and MongoDB have the same vocabulary.
- A blank default row produces no predicate and does not block Apply.
- The preview is the filter clause only; the toolbar search stays a separate condition and
  is not echoed by the filter strip.
- The toolbar search still casts columns on PostgreSQL because it runs across columns whose
  types are not part of the browse state. Filters, which know their column, do not.

## Rejected

- **Applying on every edit.** A query round trip per keystroke is unnecessary, and partial
  values (a half-typed number) would fail loudly. An explicit Apply keeps the draft
  coherent.
- **Auto-wrapping LIKE values.** Hiding the wildcards makes `%` and `_` in user input
  ambiguous; the pattern belongs to the user.
- **Keeping `contains` for SQL as well.** It duplicates `LIKE` with a different escaping
  rule and cannot express a pattern that starts or ends with a wildcard.
