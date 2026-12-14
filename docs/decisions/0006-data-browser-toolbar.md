# Data browser toolbar hierarchy

## Context

The data browser toolbar mixed object identity, the Data/Structure switch, search, a
second row of row actions and pagination, and two differently scoped SQL actions. At
common window widths the action row wrapped and pushed the filters down. The two SQL
actions also read in the opposite order from their scope: the filter/clause panel toggle
sat beside the table name, while "Open SQL" — which opens a separate query tab and
leaves the data tab intact — sat among refresh and paging controls. MySQL table nodes
also carried their storage engine as right-aligned detail, which shortened the space
available for the table name.

## Decision

- The browse header owns the object name, the Data/Structure switch, search, the loaded
  row range, and "Open SQL" / "Open query". "Open SQL" is the tab-level action and uses
  the accent style.
- The filter row owns filters and, on SQL sources, the generated-SQL/custom-clause
  toggle. It is a filter-level action with ghost styling. When a custom clause is active,
  the filter row is replaced by a one-line clause strip with Edit and Clear actions.
- Row actions and pagination live in the result pane header attached to the grid:
  column visibility, insert row, delete selected rows, refresh/stop, page size, and
  previous/next page. The row actions are compact ghost icon buttons matching the result
  header actions; delete is enabled only while rows are selected. The current page is an
  input, so a page can be reached directly.
- MySQL table nodes no longer carry the storage engine as detail. The Structure view
  continues to report it.

## Consequences

- The header does not wrap into a second action row at the supported desktop widths;
  filters stay directly above the table controls that scope them.
- Pagination sits below the filter bar and next to the grid it navigates.
- "Open SQL" and the inline SQL panel are no longer adjacent peers. The former opens a
  query tab; the latter previews or replaces the filter clause.
- Tree rows spend their width on table names, not on a property that is already
  available in Structure.

## Rejected

- **Keeping New row and Refresh as labeled buttons in the header.** They widen the
  header and compete with object identity and Open SQL.
- **A second compact toolbar above the grid.** The result pane already has a header row;
  adding another row spends vertical space without adding grouping.
- **Putting the generated-SQL toggle in the header beside Open SQL.** It reverses the
  scope hierarchy and makes the two actions look interchangeable.
