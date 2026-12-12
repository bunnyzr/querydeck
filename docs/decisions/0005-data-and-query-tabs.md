# Data tabs and query tabs

## Context

Opening a table in the data browser creates a tab with its own browse state: filters, page
offset, sort, search, hidden columns, selected rows, and the Data/Structure view. The
toolbar's "Open SQL" action replaced that tab in place with a query editor. The generated
statement survived, but the browse state did not: going back meant finding the table again
and rebuilding every filter and page. The same release already had a schema-tree action
that opens a query tab without touching the data tab, so the toolbar action was the
inconsistent path rather than a deliberate model.

## Decision

- A data tab owns browse state. A query tab owns an editor, context, and results. They are
  different tabs, even when they point at the same object.
- "Open SQL" / "Open query" opens a query tab seeded with the statement the data tab is
  currently showing, including its filters, search, sort, and pagination. The data tab
  stays in the tab bar with its state untouched.
- A query tab is reused when one already exists for the same connection and object path.
  Reusing it activates the existing tab and does not overwrite text the user may have
  edited.
- The inline SQL panel in the data toolbar keeps its narrower job: previewing and editing
  the generated clause in place. The two actions are complementary, not two names for the
  same thing.
- The rule applies to MongoDB collections as well ("Open query").

## Consequences

- Returning to the data view is a tab click; filters, sort, page, and selection are still
  there.
- An object can have at most one data tab and one query tab open, which keeps repeated
  clicks from filling the tab bar.
- The query tab starts with the current page's statement, not a generic `SELECT *`. If the
  user changes the data tab afterwards, the query tab is not rewritten; the inline SQL
  panel is the way to carry a newer clause over without touching hand-written SQL.

## Rejected

- **Keeping the in-place conversion.** It makes "back" impossible and silently discards
  browse state. The generated SQL is not worth losing the exploration context.
- **Making SQL a third mode inside the data tab (Data / Structure / SQL).** It would make
  one tab hold two independent editing lifecycles, and complicate restore, close, and
  running states. Separate tabs reuse the existing tab model.
- **Opening a new query tab on every click.** It produces duplicates and orphans edited
  text. Reuse by connection + object path keeps one editor per object.
