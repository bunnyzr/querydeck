import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ArrowUpDown, Copy, Loader2 } from "lucide-react";
import type { QueryColumn } from "@/api/types";
import {
  cellEditNeedsModal,
  cellEditorSpec,
  fromEditorInput,
  isUnchangedCellValue,
  isValidEditorInput,
  toEditorInput,
  type CellEditorSpec,
} from "@/lib/cell-edit";
import type { CellColumnRule, CellSaveOutcome } from "@/lib/row-edit";
import { cellAsText } from "@/lib/export";
import { computeColumnWidths, MIN_COLUMN_WIDTH } from "@/lib/grid-layout";
import { copyText } from "@/lib/clipboard";
import { prettyJSON } from "@/lib/format";
import { cn } from "@/lib/cn";
import { toast } from "@/stores/toast";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";

export interface GridEditConfig {
  dialect: "mysql" | "postgres";
  columnRules: Record<string, CellColumnRule>;
  save: (
    row: number,
    columnName: string,
    value: string | null,
  ) => Promise<CellSaveOutcome>;
}

interface CellEditState {
  row: number;
  column: number;
  spec: CellEditorSpec;
  draft: string;
  original: unknown;
  modal: boolean;
  saving: boolean;
  error: string | null;
  // Set when the user asked for NULL. An empty text box means an empty string,
  // which is a different stored value.
  nullDraft: boolean;
}

const ROW_HEIGHT = 28;
const ROW_NUMBER_WIDTH = 64;

type SortState = { column: number; direction: "asc" | "desc" } | null;
type CellPosition = { row: number; column: number } | null;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function isNumericColumn(column: QueryColumn, rows: unknown[][], index: number): boolean {
  if (
    column.type &&
    /(^|[^a-z])(?:bigint|int|integer|smallint|tinyint|mediumint|int2|int4|int8|serial|bigserial|numeric|decimal|float|double|real|money|number)([^a-z]|$)/i.test(
      column.type,
    )
  ) {
    return true;
  }

  let seen = 0;
  for (const row of rows.slice(0, 25)) {
    const value = row[index];
    if (value === null || value === undefined) {
      continue;
    }
    if (typeof value !== "number") {
      return false;
    }
    seen += 1;
  }

  return seen > 0;
}

function compareValues(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (left === null || left === undefined) return 1;
  if (right === null || right === undefined) return -1;

  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }

  const leftText = typeof left === "object" ? JSON.stringify(left) : String(left);
  const rightText = typeof right === "object" ? JSON.stringify(right) : String(right);
  return leftText.localeCompare(rightText, undefined, { numeric: true, sensitivity: "base" });
}

function renderCellValue(value: unknown, text: string) {
  if (value === null || value === undefined) {
    return <span className="italic text-faint">NULL</span>;
  }
  if (typeof value === "string") {
    return text;
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return <span className="tabular">{text}</span>;
  }
  if (typeof value === "boolean") {
    return <span className="text-[var(--syn-type)]">{text}</span>;
  }
  return <span className="text-muted">{text}</span>;
}

interface ResultGridProps {
  columns: QueryColumn[];
  rows: unknown[][];
  sort?: SortState;
  onSortChange?: (column: number, direction: "asc" | "desc" | null) => void;
  selectedRows?: number[];
  onSelectedRowsChange?: (rows: number[]) => void;
  editing?: GridEditConfig;
  sortable?: boolean;
  // Explains why double-clicking a cell cannot edit it, for example a view or
  // a table without a primary key.
  readOnlyHint?: string;
}

// Result rows change only on a new run or a cell write. Memoizing the grid
// keeps workspace state changes such as editor keystrokes from re-rendering
// every visible cell.
export const ResultGrid = memo(function ResultGrid({
  columns,
  rows,
  sort,
  onSortChange,
  selectedRows = [],
  onSelectedRowsChange,
  editing,
  sortable = true,
  readOnlyHint,
}: ResultGridProps) {
  const [widths, setWidths] = useState<number[]>(() =>
    computeColumnWidths(columns, rows),
  );
  const [localSort, setLocalSort] = useState<SortState>(null);
  const [selected, setSelected] = useState<CellPosition>(null);
  const [cellEdit, setCellEdit] = useState<CellEditState | null>(null);
  const inlineInputRef = useRef<HTMLInputElement>(null);
  // Where the selection moves after the pending edit saves or is discarded.
  const moveRef = useRef<number | null>(null);
  // The draft lives in a ref rather than state so typing does not re-render the
  // whole grid on every keystroke.
  const draftRef = useRef("");
  // Whether the user changed the draft. An untouched NULL text cell stays NULL;
  // editing it and clearing the box writes an empty string instead.
  const draftTouchedRef = useRef(false);
  // Set when a commit has already moved focus into the edit dialog, so the
  // blur that follows is not treated as the user leaving the cell.
  const commitStartedRef = useRef(false);
  const [inspecting, setInspecting] = useState<{
    value: unknown;
    column: QueryColumn;
    row: number;
  } | null>(null);
  const [resizing, setResizing] = useState<{
    column: number;
    startX: number;
    startWidth: number;
  } | null>(null);

  const gridRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // The header mirrors the body's horizontal scroll. Storing the value the
  // body set keeps the header's own scroll event from feeding back into the
  // body, which would otherwise clamp the body when the header has less
  // scrollable width (for example while a vertical scrollbar is visible).
  const headerScrollTargetRef = useRef<number | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const selectedSet = useMemo(() => new Set(selectedRows), [selectedRows]);
  const numericColumns = useMemo(
    () => columns.map((column, index) => isNumericColumn(column, rows, index)),
    [columns, rows],
  );

  const activeSort = onSortChange ? (sort ?? null) : localSort;

  const sortedEntries = useMemo(() => {
    const decorated = rows.map((row, index) => ({ row, index }));
    if (onSortChange || !localSort) {
      return decorated;
    }

    decorated.sort((left, right) => {
      const comparison = compareValues(
        left.row[localSort.column],
        right.row[localSort.column],
      );
      return localSort.direction === "asc" ? comparison : -comparison;
    });
    return decorated;
  }, [rows, localSort, onSortChange]);
  const sortedRows = useMemo(
    () => sortedEntries.map((entry) => entry.row),
    [sortedEntries],
  );
  const allSelected = rows.length > 0 && selectedSet.size === rows.length;
  const someSelected = selectedSet.size > 0 && !allSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  const emitSelection = (next: Set<number>) => {
    onSelectedRowsChange?.(
      sortedEntries.filter((entry) => next.has(entry.index)).map((entry) => entry.index),
    );
  };

  const toggleRowSelection = (index: number) => {
    const next = new Set(selectedSet);
    if (next.has(index)) {
      next.delete(index);
    } else {
      next.add(index);
    }
    emitSelection(next);
  };

  const toggleAllRows = () => {
    const next = new Set<number>();
    if (!allSelected) {
      for (const entry of sortedEntries) {
        next.add(entry.index);
      }
    }
    onSelectedRowsChange?.(
      sortedEntries.filter((entry) => next.has(entry.index)).map((entry) => entry.index),
    );
  };

  const totalWidth =
    ROW_NUMBER_WIDTH + widths.reduce((total, width) => total + width, 0);

  const virtualizer = useVirtualizer({
    count: sortedRows.length,
    getScrollElement: () => bodyRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  useEffect(() => {
    if (!resizing) {
      return;
    }

    const handleMove = (event: PointerEvent) => {
      const delta = event.clientX - resizing.startX;
      setWidths((current) =>
        current.map((width, index) =>
          index === resizing.column
            ? clamp(resizing.startWidth + delta, MIN_COLUMN_WIDTH, 700)
            : width,
        ),
      );
    };

    const handleUp = () => setResizing(null);

    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);

    return () => {
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [resizing]);

  useEffect(() => {
    if (!selected) {
      return;
    }

    virtualizer.scrollToIndex(selected.row, { align: "auto" });

    const body = bodyRef.current;
    if (!body) {
      return;
    }

    const cellStart =
      ROW_NUMBER_WIDTH +
      widths.slice(0, selected.column).reduce((total, width) => total + width, 0);
    const cellWidth = widths[selected.column] ?? MIN_COLUMN_WIDTH;
    const visibleLeft = body.scrollLeft + ROW_NUMBER_WIDTH;
    const visibleRight = body.scrollLeft + body.clientWidth;

    if (cellStart < visibleLeft) {
      body.scrollLeft = Math.max(0, cellStart - ROW_NUMBER_WIDTH);
    } else if (cellStart + cellWidth > visibleRight) {
      body.scrollLeft = cellStart + cellWidth - body.clientWidth;
    }
  }, [selected, widths, virtualizer]);

  const toggleSort = (column: number) => {
    const next: SortState =
      !activeSort || activeSort.column !== column
        ? { column, direction: "asc" }
        : activeSort.direction === "asc"
          ? { column, direction: "desc" }
          : null;

    if (onSortChange) {
      onSortChange(column, next?.direction ?? null);
    } else {
      setLocalSort(next);
    }
    onSelectedRowsChange?.([]);
    setSelected(null);
  };

  const copyValue = async (value: unknown) => {
    if (await copyText(cellAsText(value))) {
      toast.success("Cell copied.");
    } else {
      toast.error("Could not copy the cell.");
    }
  };

  const openInspector = (position: CellPosition) => {
    if (!position) return;
    const row = sortedRows[position.row];
    const column = columns[position.column];
    if (!row || !column) return;
    setInspecting({
      value: row[position.column] ?? null,
      column,
      row: position.row + 1,
    });
  };

  const ruleFor = (column: QueryColumn | undefined): CellColumnRule | undefined =>
    column && editing ? editing.columnRules[column.name] : undefined;

  const startEdit = (position: CellPosition): boolean => {
    if (!position || !editing) {
      return false;
    }

    const column = columns[position.column];
    const rule = ruleFor(column);
    if (!column || !rule?.editable) {
      return false;
    }

    const value = sortedRows[position.row]?.[position.column] ?? null;
    const spec = cellEditorSpec(column.type, editing.dialect);
    const draft = toEditorInput(spec, value);
    draftRef.current = draft;
    draftTouchedRef.current = false;
    moveRef.current = null;
    commitStartedRef.current = false;

    setCellEdit({
      row: position.row,
      column: position.column,
      spec,
      draft,
      original: value,
      modal: cellEditNeedsModal(spec, value, widths[position.column] ?? MIN_COLUMN_WIDTH),
      saving: false,
      error: null,
      nullDraft: false,
    });
    return true;
  };

  // Returning focus keeps arrow-key navigation working after an editor closes.
  const focusGrid = () => {
    requestAnimationFrame(() => gridRef.current?.focus());
  };

  const closeEdit = (state: CellEditState, move: number | null) => {
    setCellEdit(null);
    draftTouchedRef.current = false;
    moveRef.current = null;
    commitStartedRef.current = false;
    if (move !== null) {
      setSelected({
        row: state.row,
        column: clamp(state.column + move, 0, columns.length - 1),
      });
    }
    focusGrid();
  };

  const resolveEditValue = (
    state: CellEditState,
    rule: CellColumnRule,
  ): { value: string | null } | { error: string } => {
    if (state.nullDraft) {
      return { value: null };
    }

    const draft = draftRef.current;
    if (state.spec.kind === "text") {
      return { value: draft };
    }
    if (draft.trim() === "") {
      return rule.nullable
        ? { value: null }
        : { error: "This column does not allow NULL." };
    }
    if (!isValidEditorInput(state.spec, draft)) {
      return {
        error:
          state.spec.kind === "date"
            ? "Enter a complete date as YYYY-MM-DD."
            : state.spec.kind === "time"
              ? "Enter a complete time as HH:MM:SS."
              : "Enter a complete date and time as YYYY-MM-DD HH:MM:SS.",
      };
    }
    return { value: fromEditorInput(state.spec, draft, state.original) };
  };

  const isUnchanged = (state: CellEditState, value: string | null) =>
    isUnchangedCellValue(
      state.spec,
      state.original,
      value,
      draftTouchedRef.current,
    );

  // An inline edit moves into the same dialog that large values open. The
  // dialog is the last chance to change the value, and Cancel discards the
  // draft instead of leaving an old editor open behind it.
  const requestCommit = (move: number | null = null) => {
    const state = cellEdit;
    if (!state || state.saving || !editing) {
      return;
    }

    const column = columns[state.column];
    const rule = ruleFor(column);
    if (!column || !rule?.editable) {
      return;
    }

    const resolved = resolveEditValue(state, rule);
    if ("error" in resolved) {
      setCellEdit({ ...state, modal: true, error: resolved.error });
      return;
    }
    if (isUnchanged(state, resolved.value)) {
      closeEdit(state, move);
      return;
    }

    commitStartedRef.current = true;
    moveRef.current = move;
    setCellEdit({ ...state, modal: true, error: null });
  };

  const commitEdit = async () => {
    const state = cellEdit;
    if (!state || state.saving || !editing) {
      return;
    }

    const column = columns[state.column];
    const rule = ruleFor(column);
    if (!column || !rule?.editable) {
      return;
    }

    const resolved = resolveEditValue(state, rule);
    if ("error" in resolved) {
      setCellEdit({ ...state, saving: false, error: resolved.error });
      return;
    }
    if (isUnchanged(state, resolved.value)) {
      closeEdit(state, moveRef.current);
      return;
    }

    const move = moveRef.current;
    setCellEdit({ ...state, saving: true, error: null });
    const outcome = await editing.save(state.row, column.name, resolved.value);

    if (!outcome.ok) {
      if (outcome.code === "row_conflict") {
        setCellEdit(null);
        moveRef.current = null;
        focusGrid();
        return;
      }

      setCellEdit((current) =>
        current ? { ...current, saving: false, error: outcome.message } : current,
      );
      return;
    }

    closeEdit(state, move);
  };

  const cancelEdit = () => {
    setCellEdit(null);
    draftTouchedRef.current = false;
    moveRef.current = null;
    commitStartedRef.current = false;
    focusGrid();
  };

  const requestNull = () => {
    const state = cellEdit;
    if (!state || state.saving) {
      return;
    }

    moveRef.current = null;
    commitStartedRef.current = true;
    setCellEdit({ ...state, modal: true, nullDraft: true, error: null });
  };

  const clearNullDraft = () => {
    setCellEdit((current) => (current ? { ...current, nullDraft: false } : current));
  };

  // Leaving the cell closes an untouched editor and asks to confirm anything
  // the user actually typed; without this the inline input would stay open
  // until another cell claimed the edit.
  const handleInlineBlur = () => {
    if (commitStartedRef.current) {
      commitStartedRef.current = false;
      return;
    }
    requestCommit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) {
      return;
    }

    if (!sortedRows.length || !columns.length) {
      return;
    }

    const current = selected ?? { row: 0, column: 0 };

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setSelected({
          row: clamp(current.row + 1, 0, sortedRows.length - 1),
          column: current.column,
        });
        return;
      case "ArrowUp":
        event.preventDefault();
        setSelected({ row: clamp(current.row - 1, 0, sortedRows.length - 1), column: current.column });
        return;
      case "ArrowRight":
        event.preventDefault();
        setSelected({
          row: current.row,
          column: clamp(current.column + 1, 0, columns.length - 1),
        });
        return;
      case "ArrowLeft":
        event.preventDefault();
        setSelected({
          row: current.row,
          column: clamp(current.column - 1, 0, columns.length - 1),
        });
        return;
      case "Home":
        event.preventDefault();
        setSelected({ row: 0, column: 0 });
        return;
      case "End":
        event.preventDefault();
        setSelected({
          row: sortedRows.length - 1,
          column: columns.length - 1,
        });
        return;
      case "PageDown":
        event.preventDefault();
        setSelected({
          row: clamp(current.row + 20, 0, sortedRows.length - 1),
          column: current.column,
        });
        return;
      case "PageUp":
        event.preventDefault();
        setSelected({
          row: clamp(current.row - 20, 0, sortedRows.length - 1),
          column: current.column,
        });
        return;
      case "Enter":
        if (selected) {
          event.preventDefault();
          openInspector(selected);
        }
        return;
      case " ":
        if (selected) {
          event.preventDefault();
          const entry = sortedEntries[selected.row];
          if (entry) {
            toggleRowSelection(entry.index);
          }
        }
        return;
      case "Escape":
        setSelected(null);
        return;
      default:
        break;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c" && selected) {
      event.preventDefault();
      const row = sortedRows[selected.row];
      if (row) {
        void copyValue(row[selected.column]);
      }
    }
  };

  const editColumn = cellEdit ? columns[cellEdit.column] : undefined;
  const editRule = ruleFor(editColumn);

  return (
    <div
      ref={gridRef}
      role="grid"
      aria-label={`Query results: ${rows.length} rows, ${columns.length} columns`}
      aria-rowcount={rows.length + 1}
      aria-colcount={columns.length + 1}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="flex h-full min-h-0 flex-col focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-line)]"
    >
      <div
        className="no-scrollbar h-8 shrink-0 overflow-x-auto border-b border-line bg-surface"
        ref={headerRef}
        onScroll={() => {
          const header = headerRef.current;
          const body = bodyRef.current;
          if (!header || !body) {
            return;
          }
          const target = headerScrollTargetRef.current;
          headerScrollTargetRef.current = null;
          // Ignore the scroll work the body just requested; this event is its
          // echo, not a user scroll.
          if (target !== null && Math.abs(target - header.scrollLeft) < 1) {
            return;
          }
          if (body.scrollLeft !== header.scrollLeft) {
            body.scrollLeft = header.scrollLeft;
          }
        }}
      >
        <div className="flex h-full" style={{ width: totalWidth }} role="row" aria-rowindex={1}>
          <div
            role="columnheader"
            className="sticky left-0 z-[2] flex shrink-0 items-center gap-1.5 border-r border-line bg-surface px-2 text-2xs font-medium text-faint"
            style={{ width: ROW_NUMBER_WIDTH }}
          >
            <input
              ref={selectAllRef}
              type="checkbox"
              aria-label="Select all rows"
              checked={allSelected}
              onChange={toggleAllRows}
              className="size-3 shrink-0"
              style={{ accentColor: "var(--accent)" }}
            />
            <span className="flex-1 text-right">#</span>
          </div>
          {columns.map((column, index) => {
            const columnSort = activeSort?.column === index ? activeSort.direction : null;
            return (
              <div
                key={`${column.name}-${index}`}
                role="columnheader"
                className="group relative flex shrink-0 items-center border-r border-line bg-surface"
                style={{ width: widths[index] }}
              >
                {sortable ? (
                  <button
                    type="button"
                    onClick={() => toggleSort(index)}
                    aria-label={`Sort by ${column.name}${
                      columnSort ? `, currently ${columnSort}ending` : ""
                    }`}
                    title={`Sort by ${column.name}`}
                    className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-line)]"
                  >
                    <span className="min-w-0 flex-1 truncate text-xs font-normal text-fg">
                      {column.name}
                    </span>
                    {column.type ? (
                      <span className="max-w-[45%] shrink-0 truncate font-mono text-2xs text-faint">
                        {column.type}
                      </span>
                    ) : null}
                    {columnSort === "asc" ? (
                      <ArrowUp className="size-3 shrink-0 text-accent" aria-hidden="true" />
                    ) : columnSort === "desc" ? (
                      <ArrowDown className="size-3 shrink-0 text-accent" aria-hidden="true" />
                    ) : (
                      <ArrowUpDown
                        className="size-3 shrink-0 text-faint opacity-0 group-hover:opacity-60"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                ) : (
                  <div
                    className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2"
                    title={column.name}
                  >
                    <span className="min-w-0 flex-1 truncate text-xs font-normal text-fg">
                      {column.name}
                    </span>
                    {column.type ? (
                      <span className="max-w-[45%] shrink-0 truncate font-mono text-2xs text-faint">
                        {column.type}
                      </span>
                    ) : null}
                  </div>
                )}
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`Resize ${column.name} column`}
                  onPointerDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setResizing({
                      column: index,
                      startX: event.clientX,
                      startWidth: widths[index] ?? MIN_COLUMN_WIDTH,
                    });
                  }}
                  className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize touch-none hover:bg-[var(--accent-line)]"
                />
              </div>
            );
          })}
        </div>
      </div>

      <div
        ref={bodyRef}
        onScroll={() => {
          const header = headerRef.current;
          const body = bodyRef.current;
          if (!header || !body) {
            return;
          }
          const target = Math.min(
            body.scrollLeft,
            Math.max(0, header.scrollWidth - header.clientWidth),
          );
          if (Math.abs(target - header.scrollLeft) < 1) {
            return;
          }
          headerScrollTargetRef.current = target;
          header.scrollLeft = target;
        }}
        className="scroll-thin min-h-0 flex-1 overflow-auto"
      >
        {sortedRows.length === 0 ? (
          <>
            {/* Keep the scroll range of the full table so an empty result can
                still scroll horizontally under the header. */}
            <div aria-hidden="true" style={{ width: totalWidth }} />
            <div className="sticky left-0 flex h-full min-h-24 items-center justify-center text-xs text-faint">
              No rows returned.
            </div>
          </>
        ) : (
          <div className="relative" style={{ width: totalWidth, height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const entry = sortedEntries[virtualRow.index];
              if (!entry) {
                return null;
              }
              const row = entry.row;
              return (
                <div
                  key={virtualRow.index}
                  role="row"
                  aria-rowindex={virtualRow.index + 2}
                  className="group absolute left-0 top-0 flex border-b border-line bg-surface hover:bg-hover"
                  style={{
                    width: totalWidth,
                    height: virtualRow.size,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <div
                    role="rowheader"
                    className="sticky left-0 z-[1] flex shrink-0 items-center gap-1.5 border-r border-line bg-surface px-2 font-mono text-2xs text-faint group-hover:bg-hover"
                    style={{ width: ROW_NUMBER_WIDTH }}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select row ${virtualRow.index + 1}`}
                      checked={selectedSet.has(entry.index)}
                      onChange={() => toggleRowSelection(entry.index)}
                      className="size-3 shrink-0"
                      style={{ accentColor: "var(--accent)" }}
                    />
                    <span className="flex-1 text-right">{virtualRow.index + 1}</span>
                  </div>
                  {columns.map((cellColumn, columnIndex) => {
                    const value = row[columnIndex] ?? null;
                    const isSelected =
                      selected?.row === virtualRow.index && selected.column === columnIndex;
                    const rule = ruleFor(cellColumn);
                    const isEditing =
                      cellEdit?.row === virtualRow.index && cellEdit.column === columnIndex;
                    const hint = rule
                      ? rule.reason ?? (rule.editable ? "Double-click to edit" : undefined)
                      : readOnlyHint;
                    // Serialize once: large JSON cells would otherwise be
                    // stringified again for rendering and again for the tooltip.
                    const displayText = cellAsText(value);
                    const title = hint
                      ? `${displayText.slice(0, 480)}\n${hint}`
                      : displayText.slice(0, 500);
                    return (
                      <div
                        key={columnIndex}
                        role="gridcell"
                        aria-colindex={columnIndex + 2}
                        onClick={() => {
                          if (isEditing) {
                            return;
                          }
                          setSelected({ row: virtualRow.index, column: columnIndex });
                          gridRef.current?.focus();
                        }}
                        onDoubleClick={() => {
                          if (isEditing) {
                            return;
                          }
                          setSelected({ row: virtualRow.index, column: columnIndex });
                          if (!startEdit({ row: virtualRow.index, column: columnIndex })) {
                            const reason =
                              ruleFor(cellColumn)?.reason ??
                              readOnlyHint ??
                              (editing ? "This cell is read-only." : undefined);
                            if (reason) {
                              toast.info(reason);
                              return;
                            }
                            openInspector({ row: virtualRow.index, column: columnIndex });
                          }
                        }}
                        title={isEditing ? undefined : title}
                        className={cn(
                          "flex shrink-0 items-center overflow-hidden whitespace-nowrap border-r border-line/60 px-2 font-mono text-xs leading-none",
                          numericColumns[columnIndex] ? "justify-end tabular" : "",
                          // Selection is a background only; the accent ring is
                          // reserved for the inline editor so the two states do
                          // not look alike after an edit closes.
                          isSelected &&
                            "bg-[var(--bg-selected)]",
                        )}
                        style={{ width: widths[columnIndex] }}
                      >
                        {isEditing && cellEdit && !cellEdit.modal ? (
                          <span
                            className="flex h-full w-full min-w-0 items-center gap-1"
                            onClick={(event) => event.stopPropagation()}
                            onDoubleClick={(event) => event.stopPropagation()}
                          >
                            <input
                              ref={inlineInputRef}
                              autoFocus
                              aria-label={`Edit ${cellColumn.name}`}
                              defaultValue={draftRef.current}
                              disabled={cellEdit.saving}
                              placeholder={
                                rule?.nullable
                                  ? cellEdit.spec.kind === "text"
                                    ? "Empty string"
                                    : "NULL"
                                  : ""
                              }
                              onBlur={handleInlineBlur}
                              onChange={(event) => {
                                draftRef.current = event.target.value;
                                draftTouchedRef.current = true;
                                if (cellEdit.error) {
                                  setCellEdit((current) =>
                                    current ? { ...current, error: null } : current,
                                  );
                                }
                              }}
                              onKeyDown={(event) => {
                                event.stopPropagation();
                                // Enter while an IME candidate window is open
                                // belongs to the composition, not the cell.
                                if (event.nativeEvent.isComposing) {
                                  return;
                                }
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  requestCommit();
                                } else if (event.key === "Escape") {
                                  event.preventDefault();
                                  cancelEdit();
                                } else if (event.key === "Tab") {
                                  event.preventDefault();
                                  requestCommit(event.shiftKey ? -1 : 1);
                                }
                              }}
                              className={cn(
                                "h-full min-w-0 flex-1 rounded-sm bg-[var(--editor-bg)] px-1 font-mono text-xs text-fg outline-none ring-1 ring-[var(--accent-line)] placeholder:italic placeholder:text-placeholder",
                                numericColumns[columnIndex] && "text-right tabular",
                              )}
                            />
                            {rule?.nullable ? (
                              <button
                                type="button"
                                aria-label="Set NULL"
                                title="Set NULL"
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={requestNull}
                                className="shrink-0 rounded px-1 text-2xs font-semibold uppercase tracking-wide text-faint hover:bg-raised hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
                              >
                                Null
                              </button>
                            ) : null}
                            {cellEdit.saving ? (
                              <Loader2
                                className="size-3 shrink-0 animate-spin text-accent"
                                aria-hidden="true"
                              />
                            ) : null}
                          </span>
                        ) : (
                          <span className="min-w-0 overflow-hidden text-ellipsis">
                            {renderCellValue(value, displayText)}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Dialog
        open={Boolean(cellEdit?.modal)}
        onOpenChange={(open) => {
          if (!open) {
            cancelEdit();
          }
        }}
        dismissible={!cellEdit?.saving}
        title={editColumn ? `Edit ${editColumn.name}` : "Edit cell"}
        description={
          cellEdit
            ? [
                editColumn?.type,
                `row ${cellEdit.row + 1}`,
                cellEdit.spec.tzAware ? "UTC" : undefined,
              ]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
        width="md"
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={cellEdit?.saving}
              onClick={cancelEdit}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={cellEdit?.saving}
              onClick={() => void commitEdit()}
            >
              Save
            </Button>
          </>
        }
      >
        {cellEdit ? (
          <div className="space-y-3">
            <div>
              <p className="text-xs font-medium text-muted">Current value</p>
              <pre className="scroll-thin mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-[5px] border border-line bg-[var(--editor-bg)] p-2 font-mono text-xs leading-relaxed text-muted">
                {cellEdit.original === null || cellEdit.original === undefined
                  ? "NULL"
                  : typeof cellEdit.original === "string"
                    ? cellEdit.original
                    : prettyJSON(cellEdit.original)}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="cell-edit-input" className="text-xs font-medium text-muted">
                  New value
                </label>
                {editRule?.nullable && !cellEdit.nullDraft ? (
                  <button
                    type="button"
                    onClick={requestNull}
                    disabled={cellEdit.saving}
                    className="rounded px-1 py-0.5 text-2xs text-faint hover:bg-raised hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)] disabled:opacity-50"
                  >
                    Set NULL
                  </button>
                ) : null}
              </div>

              {cellEdit.nullDraft ? (
                <div className="flex h-36 flex-col items-center justify-center gap-1 rounded-[5px] border border-line bg-[var(--editor-bg)] p-2">
                  <span className="font-mono text-xs font-semibold uppercase tracking-wide text-muted">
                    NULL
                  </span>
                  <button
                    type="button"
                    onClick={clearNullDraft}
                    disabled={cellEdit.saving}
                    className="text-2xs text-accent hover:underline disabled:opacity-50"
                  >
                    Write a value instead
                  </button>
                </div>
              ) : cellEdit.spec.kind === "text" ? (
                <Textarea
                  id="cell-edit-input"
                  autoFocus
                  rows={7}
                  defaultValue={draftRef.current}
                  disabled={cellEdit.saving}
                  placeholder={editRule?.nullable ? "Empty string" : ""}
                  onChange={(event) => {
                    draftRef.current = event.target.value;
                    draftTouchedRef.current = true;
                    if (cellEdit.error) {
                      setCellEdit((current) =>
                        current ? { ...current, error: null } : current,
                      );
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) {
                      return;
                    }
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void commitEdit();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      cancelEdit();
                    }
                  }}
                  className="font-mono text-xs"
                />
              ) : (
                <Input
                  id="cell-edit-input"
                  autoFocus
                  type={cellEdit.spec.kind === "date" ? "date" : "text"}
                  defaultValue={draftRef.current}
                  disabled={cellEdit.saving}
                  placeholder={
                    cellEdit.spec.kind === "datetime"
                      ? "YYYY-MM-DD HH:MM:SS"
                      : cellEdit.spec.kind === "time"
                        ? "HH:MM:SS"
                        : undefined
                  }
                  onChange={(event) => {
                    draftRef.current = event.target.value;
                    draftTouchedRef.current = true;
                    if (cellEdit.error) {
                      setCellEdit((current) =>
                        current ? { ...current, error: null } : current,
                      );
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) {
                      return;
                    }
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void commitEdit();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      cancelEdit();
                    }
                  }}
                  className="font-mono text-xs"
                />
              )}
              {cellEdit.spec.kind !== "text" ? (
                <p className="text-2xs text-faint">
                  {cellEdit.spec.kind === "datetime"
                    ? `YYYY-MM-DD HH:MM:SS or ISO 8601${
                        cellEdit.spec.tzAware ? " · UTC" : ""
                      }`
                    : cellEdit.spec.kind === "date"
                      ? "YYYY-MM-DD"
                      : "HH:MM:SS"}
                </p>
              ) : null}

              {cellEdit.error ? (
                <p className="text-xs text-danger" role="alert">
                  {cellEdit.error}
                </p>
              ) : (
                <p className="text-xs text-faint">
                  {cellEdit.nullDraft
                    ? "Saving writes NULL to this column."
                    : cellEdit.spec.kind === "text"
                      ? "The row is identified by its primary key. Save applies this value."
                      : `${cellEdit.spec.tzAware ? "Enter UTC. " : ""}${
                          editRule?.nullable
                            ? "Leave the field empty to write NULL. "
                            : ""
                        }The row is identified by its primary key.`}
                </p>
              )}
            </div>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={Boolean(inspecting)}
        onOpenChange={(open) => {
          if (!open) setInspecting(null);
        }}
        title="Cell value"
        description={
          inspecting
            ? `${inspecting.column.name}${
                inspecting.column.type ? ` · ${inspecting.column.type}` : ""
              } · row ${inspecting.row}`
            : undefined
        }
        width="lg"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setInspecting(null)}>
              Close
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<Copy className="size-3.5" aria-hidden="true" />}
              onClick={() => void copyValue(inspecting?.value)}
            >
              Copy value
            </Button>
          </>
        }
      >
        <pre className="scroll-thin max-h-[52vh] overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-[var(--editor-bg)] p-3 font-mono text-xs leading-relaxed text-fg">
          {inspecting
            ? inspecting.value === null || inspecting.value === undefined
              ? "NULL"
              : typeof inspecting.value === "string"
                ? inspecting.value
                : prettyJSON(inspecting.value)
            : ""}
        </pre>
      </Dialog>
    </div>
  );
});
