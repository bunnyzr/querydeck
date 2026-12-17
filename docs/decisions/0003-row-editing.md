# Grid cell editing and row deletion

## Context

The data browser edited cells through two different surfaces. Short values opened an inline
input; long values and temporal columns opened a dialog, and pressing Enter anywhere opened
a second "Save cell change?" dialog. That confirmation showed the new value as read-only,
and Cancel on it returned to the editor with the draft still in place. A user who had typed
over a value had to restore it by hand, and a value that needed a correction at the review
step had to be cancelled and re-edited from the start. Structured JSON values were treated
as text, so a short `jsonb` cell opened the one-line inline input instead of the dialog.

The grid also had no way to remove a row. Cell updates and inserts existed, but a selected
row could only be deleted by writing SQL.

## Decision

- The editor surface follows the value, not the column width alone: temporal columns,
  structured values (objects and arrays), multiline text, and values wider than the column
  open the dialog directly. Short text keeps the inline input.
- There is one dialog. Pressing Enter or Tab in an inline input opens it with the draft
  loaded; clicking Save in the dialog writes the value. Cancel or Escape discards the whole
  edit, closes the dialog, and leaves the original value in the grid. There is no separate
  review dialog and no path where Cancel returns to a half-edited cell.
- The new value stays editable in the dialog, including values that opened it directly.
  Structured values open pretty-printed in the text editor and are saved as the edited
  JSON text.
- NULL is an explicit draft state. An empty text box means an empty string; "Set NULL"
  switches the dialog to a visible NULL state, and "Write a value instead" restores the
  draft. This avoids conflating the two values for text columns. An editor opened and left
  untouched does not write anything, so a NULL text cell stays NULL until the user actually
  edits the field; changing it to empty text writes `''`.
- The New Row dialog uses the same distinction: checking NULL writes SQL NULL, an empty
  text field without a default writes an empty string for string columns, and a blank
  defaulted or non-string field is omitted so the database applies its default. Required
  fields without a default are reported before the request is sent.
- Row deletion is a selection action. The result header shows Delete next to the selected
  count, asks for confirmation, and sends every displayed primary key in one
  `DELETE /connections/{id}/rows` request. The driver deletes the batch in one transaction;
  a missing key rolls the batch back with `row_conflict`. The browser reloads the page and
  steps back one page when the deleted selection covered the whole page.
- Delete obeys the same rules as update: SQL sources only, tables with a primary key
  only, views/keyless tables/binary/generated columns excluded, identifiers quoted, values
  bound. MongoDB documents remain read-only in the grid.

## Consequences

- A quick inline edit takes one extra confirmation step, but the confirmation is where the
  value can still be fixed; Cancel is unambiguous and does not require manual restoration.
- Large and structured values never appear in a one-line input they cannot fit.
- Multi-row delete is atomic from the browser's point of view: it either removes the whole
  selection or reports that a row changed and refreshes the page.
- Deleting every row on page N moves the view to page N-1 instead of showing an empty page
  past the end of the data.

## Rejected

- **Keeping the review dialog.** It duplicated the editor and made the new value read-only
  at exactly the moment a correction was likely. The single dialog is the review.
- **Saving immediately on Enter and removing all confirmation.** It is faster but removes
  the only chance to inspect a value before a destructive write; a second click is cheap
  for a personal tool.
- **Deleting by constructing SQL in the browser.** Row identity already comes from the
  primary key sent to the row handler; building a DELETE statement in the UI would bypass
  the driver's metadata checks and parameter binding.
- **One request per selected row.** It exposes partial failures and leaves the grid in a
  state that depends on request order. One transaction is simpler to reason about.
