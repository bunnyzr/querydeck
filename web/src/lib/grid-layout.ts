import type { QueryColumn } from "../api/types.ts";
import { cellAsText } from "./export.ts";
import { displayWidth } from "./text.ts";

export const MIN_COLUMN_WIDTH = 112;
export const MAX_COLUMN_WIDTH = 460;

// These constants mirror the CSS used by the result grid: 13px UI text for the
// column name, 11.5px monospace for the type, 13px monospace for cell values.
// A sort button reserves 16px of padding, two 6px gaps, a 12px sort icon, and
// its border, so the header needs that chrome in addition to the text.
const HEADER_NAME_WIDTH = 7.5;
const HEADER_TYPE_WIDTH = 7;
const HEADER_CHROME_WIDTH = 42;
const CELL_CHAR_WIDTH = 7.85;
const CELL_PADDING_WIDTH = 18;
const MAX_MEASURED_NAME_CHARS = 40;
const MAX_MEASURED_TYPE_CHARS = 14;
const MAX_MEASURED_CELL_CHARS = 64;
const MEASURED_ROWS = 30;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function computeColumnWidths(
  columns: QueryColumn[],
  rows: unknown[][],
): number[] {
  return columns.map((column, index) => {
    let longest = 0;

    for (let row = 0; row < Math.min(rows.length, MEASURED_ROWS); row += 1) {
      const text = cellAsText(rows[row]?.[index]);
      longest = Math.max(
        longest,
        Math.min(displayWidth(text), MAX_MEASURED_CELL_CHARS),
      );
    }

    const nameWidth =
      Math.min(displayWidth(column.name), MAX_MEASURED_NAME_CHARS) *
      HEADER_NAME_WIDTH;
    const typeWidth = column.type
      ? Math.min(displayWidth(column.type), MAX_MEASURED_TYPE_CHARS) *
        HEADER_TYPE_WIDTH
      : 0;
    const headerWidth = nameWidth + typeWidth + HEADER_CHROME_WIDTH;
    const dataWidth = longest * CELL_CHAR_WIDTH + CELL_PADDING_WIDTH;

    return clamp(
      Math.max(headerWidth, dataWidth),
      MIN_COLUMN_WIDTH,
      MAX_COLUMN_WIDTH,
    );
  });
}
