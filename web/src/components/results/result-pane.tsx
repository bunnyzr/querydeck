import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Braces,
  CheckCircle2,
  CircleAlert,
  Copy,
  Download,
  FileText,
  Play,
  SquareTerminal,
  Table2,
  Trash2,
} from "lucide-react";
import type { Connection, ExecuteError, QueryResult } from "@/api/types";
import type { QueryTab } from "@/lib/query";
import { defaultResultView, isDocumentResult, resultLabel } from "@/lib/query";
import type { CellSaveOutcome, RowEditKey, RowEditing } from "@/lib/row-edit";
import { rowKeyFor } from "@/lib/row-edit";
import { formatDuration, formatRows } from "@/lib/format";
import {
  downloadText,
  exportFilename,
  rowsToCsv,
  rowsToObjects,
} from "@/lib/export";
import { runTab } from "@/lib/execution";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/stores/toast";
import { useWorkspace } from "@/stores/workspace";
import { cn } from "@/lib/cn";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingBlock, Spinner } from "@/components/ui/spinner";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { ResultGrid } from "@/components/results/result-grid";
import { JSONView, RawJSON } from "@/components/results/json-view";
import { ConfirmDialog } from "@/components/ui/dialog";

function resultIcon(result: QueryResult) {
  switch (result.kind) {
    case "table":
      return <Table2 className="size-3" aria-hidden="true" />;
    case "json":
      return <Braces className="size-3" aria-hidden="true" />;
    case "text":
      return <FileText className="size-3" aria-hidden="true" />;
    default:
      return <CheckCircle2 className="size-3" aria-hidden="true" />;
  }
}

function ErrorStrip({
  error,
  title,
  onRetry,
}: {
  error: ExecuteError | string;
  title: string;
  onRetry?: () => void;
}) {
  const message = typeof error === "string" ? error : error.message;
  const statementIndex = typeof error === "string" ? undefined : error.statementIndex;

  const copyError = async () => {
    if (await copyText(message)) {
      toast.success("Error copied.");
    } else {
      toast.error("Could not copy the error.");
    }
  };

  return (
    <div
      role="alert"
      className="flex items-start gap-2 border-b border-[color-mix(in_oklab,var(--danger)_28%,transparent)] bg-[var(--danger-soft)] px-3 py-2"
    >
      <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-danger">
          {title}
          {statementIndex !== undefined ? ` · statement ${statementIndex + 1}` : ""}
        </p>
        <p className="mt-0.5 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-danger/90 scroll-thin">
          {message}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onRetry ? (
          <Button size="xs" variant="ghost" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
        <IconButton label="Copy error" size="xs" onClick={() => void copyError()}>
          <Copy className="size-3" aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}

export function ResultPane({
  tab,
  connection,
  serverSort,
  onServerSortChange,
  hiddenColumns: hiddenColumnNames,
  editing,
  sortable = true,
  readOnlyHint,
  toolbar,
}: {
  tab: QueryTab;
  connection?: Connection;
  serverSort?: { column: string; direction: "asc" | "desc" } | null;
  onServerSortChange?: (column: string, direction: "asc" | "desc" | null) => void;
  hiddenColumns?: string[];
  editing?: RowEditing;
  sortable?: boolean;
  readOnlyHint?: string;
  toolbar?: (state: {
    selectedRows: number[];
    requestDelete: () => void;
  }) => ReactNode;
}) {
  const patchTab = useWorkspace((state) => state.patchTab);
  const [selectedRows, setSelectedRows] = useState<number[]>([]);
  const results = tab.results ?? [];
  const selectedIndex = Math.min(
    Math.max(tab.selectedResult, 0),
    Math.max(results.length - 1, 0),
  );
  const result = results[selectedIndex];
  const supportsDocuments = result ? isDocumentResult(result) : false;
  const hiddenColumns = useMemo(
    () => new Set(hiddenColumnNames ?? []),
    [hiddenColumnNames],
  );
  const gridColumns = useMemo(() => {
    const columns = result?.columns ?? [];
    return hiddenColumns.size === 0
      ? columns
      : columns.filter((column) => !hiddenColumns.has(column.name));
  }, [result, hiddenColumns]);
  const gridRows = useMemo(() => {
    const columns = result?.columns ?? [];
    const rows = result?.rows ?? [];
    if (hiddenColumns.size === 0) {
      return rows;
    }

    const indices: number[] = [];
    columns.forEach((column, index) => {
      if (!hiddenColumns.has(column.name)) {
        indices.push(index);
      }
    });
    return rows.map((row) => indices.map((index) => row[index]));
  }, [result, hiddenColumns]);
  const selectedGridRows = useMemo(
    () => selectedRows.flatMap((index) => (gridRows[index] ? [gridRows[index]] : [])),
    [gridRows, selectedRows],
  );
  const hasSelection = selectedGridRows.length > 0;

  useEffect(() => {
    // Selection belongs to one result set; a new query or tab starts clean.
    // Editing a cell patches the current rows but keeps resultVersion, so the
    // checked rows survive the write.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting local row selection with the result
    setSelectedRows([]);
  }, [tab.id, selectedIndex, tab.resultVersion]);

  const gridSignature = gridColumns.map((column) => column.name).join("\u0000");
  const serverSortIndex = serverSort
    ? gridColumns.findIndex((column) => column.name === serverSort.column)
    : -1;
  const gridSort = useMemo(
    () =>
      serverSort && serverSortIndex >= 0
        ? { column: serverSortIndex, direction: serverSort.direction }
        : null,
    [serverSort, serverSortIndex],
  );

  const handleGridSort = useCallback(
    (index: number, direction: "asc" | "desc" | null) => {
      const column = gridColumns[index]?.name;
      if (column) {
        onServerSortChange?.(column, direction);
      }
    },
    [gridColumns, onServerSortChange],
  );

  // The grid keeps result-row order in the browser: column hiding removes
  // cells, never rows, so a grid row index is the result row index.
  const saveCell = useCallback(async (
    rowIndex: number,
    columnName: string,
    value: string | null,
  ): Promise<CellSaveOutcome> => {
    if (!editing || !result) {
      return { ok: false, code: "row_not_editable", message: "Cell editing is unavailable." };
    }

    const sourceRow = result.rows?.[rowIndex];
    const columnNames = (result.columns ?? []).map((column) => column.name);
    const columnIndex = columnNames.indexOf(columnName);
    const key = sourceRow ? rowKeyFor(sourceRow, columnNames, editing.primaryKey) : null;

    if (!sourceRow || columnIndex < 0 || !key) {
      return {
        ok: false,
        code: "row_not_editable",
        message: "This row's primary key is not part of the result.",
      };
    }

    const outcome = await editing.save({
      key,
      column: columnName,
      value,
    });

    if (outcome.ok) {
      const current = useWorkspace
        .getState()
        .tabs.find((candidate) => candidate.id === tab.id);
      const results = current?.results ?? [];
      const nextResults = results.map((item, index) => {
        if (index !== selectedIndex || !item.rows) {
          return item;
        }

        const row = item.rows[rowIndex];
        if (!row) {
          return item;
        }

        const nextRows = item.rows.slice();
        const nextRow = row.slice();
        nextRow[columnIndex] = outcome.value;
        nextRows[rowIndex] = nextRow;
        return { ...item, rows: nextRows };
      });
      patchTab(tab.id, { results: nextResults });
    }

    return outcome;
  }, [editing, result, selectedIndex, tab.id, patchTab]);

  const gridEditing = useMemo(
    () =>
      editing
        ? {
            dialect: editing.dialect,
            columnRules: editing.columns,
            save: saveCell,
          }
        : undefined,
    [editing, saveCell],
  );

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const deleteSelected = async () => {
    if (!editing?.remove || !result) {
      return;
    }

    const sourceRows = result.rows ?? [];
    const columnNames = (result.columns ?? []).map((column) => column.name);
    const keys: RowEditKey[][] = [];
    for (const index of selectedRows) {
      const row = sourceRows[index];
      const key = row ? rowKeyFor(row, columnNames, editing.primaryKey) : null;
      if (!key) {
        toast.error("A selected row's primary key is not part of the result.");
        return;
      }
      keys.push(key);
    }

    setDeleting(true);
    try {
      const outcome = await editing.remove({ keys });
      if (!outcome.ok) {
        toast.error(outcome.message);
        return;
      }

      setDeleteOpen(false);
      setSelectedRows([]);
      toast.success(
        outcome.affectedRows === 1
          ? "Row deleted."
          : `${outcome.affectedRows} rows deleted.`,
      );
    } finally {
      setDeleting(false);
    }
  };

  const tableView =
    result?.kind === "table" && resultViewFor(tab.resultView, result) === "table";
  const jsonView = result?.kind === "table" && !tableView;
  const rawView = result?.kind === "json" && tab.resultView === "raw";

  const summary = useMemo(() => {
    if (!result) {
      return null;
    }

    const parts: string[] = [];
    if (result.kind === "table") {
      parts.push(formatRows(result.rowCount));
      if (result.columns) {
        parts.push(
          gridColumns.length === result.columns.length
            ? `${gridColumns.length} cols`
            : `${gridColumns.length} of ${result.columns.length} cols`,
        );
      }
    } else if (result.kind === "message") {
      parts.push(result.message ?? "Statement completed");
    } else if (result.message) {
      parts.push(result.message);
    }

    parts.push(formatDuration(result.durationMs));
    return parts.join(" · ");
  }, [gridColumns, result]);

  const copyCurrent = async (
    format: "csv" | "json" | "text",
    scope: "all" | "selected" = "all",
  ) => {
    if (!result) return;

    const rows = scope === "selected" ? selectedGridRows : gridRows;
    if (scope === "selected" && rows.length === 0) {
      toast.info("Select at least one row first.");
      return;
    }

    try {
      let text = "";
      if (format === "text") {
        text =
          typeof result.raw === "string"
            ? result.raw
            : JSON.stringify(result.raw ?? result.documents ?? null, null, 2);
      } else if (format === "csv" && gridColumns.length > 0) {
        text = rowsToCsv(gridColumns, rows);
      } else if (gridColumns.length > 0) {
        text = JSON.stringify(rowsToObjects(gridColumns, rows), null, 2);
      } else {
        text = JSON.stringify(result.raw ?? result.documents ?? null, null, 2);
      }

      if (await copyText(text)) {
        toast.success(
          scope === "selected"
            ? `Copied ${rows.length} selected rows.`
            : "Copied to clipboard.",
        );
      } else {
        toast.error("Could not copy the result.");
      }
    } catch {
      toast.error("Could not copy the result.");
    }
  };

  const downloadCurrent = (format: "csv" | "json", scope: "all" | "selected" = "all") => {
    if (!result) return;

    const rows = scope === "selected" ? selectedGridRows : gridRows;
    if (scope === "selected" && rows.length === 0) {
      toast.info("Select at least one row first.");
      return;
    }

    const base = connection?.name ?? "querydeck";
    if (format === "csv" && gridColumns.length > 0) {
      downloadText(
        exportFilename(base, "csv"),
        "\ufeff" + rowsToCsv(gridColumns, rows),
        "text/csv;charset=utf-8",
      );
      return;
    }

    const content =
      gridColumns.length > 0
        ? JSON.stringify(rowsToObjects(gridColumns, rows), null, 2)
        : JSON.stringify(result.raw ?? result.documents ?? null, null, 2);
    downloadText(exportFilename(base, "json"), content, "application/json");
  };

  const selectResult = (index: number) => {
    const next = results[index];
    patchTab(tab.id, {
      selectedResult: index,
      resultView: next ? defaultResultView(next) : "table",
    });
  };

  const setResultView = (view: "table" | "json" | "raw") => {
    patchTab(tab.id, { resultView: view });
  };

  const hasViewToggle =
    (result?.kind === "table" && supportsDocuments) || result?.kind === "json";
  const serverMessages = result?.serverMessages ?? [];
  const serverMessagesAreErrors = serverMessages.some(
    (message) => message.level.toLowerCase() === "error",
  );
  const serverMessagesAreWarnings = serverMessages.some(
    (message) => message.level.toLowerCase() === "warning",
  );
  const serverMessagesLabel = serverMessagesAreErrors
    ? "Server errors"
    : serverMessagesAreWarnings
      ? "Warnings"
      : "Server notes";
  const serverMessagesClass = serverMessagesAreErrors
    ? "border-b border-line bg-[var(--danger-soft)] px-3 py-1.5 text-danger"
    : serverMessagesAreWarnings
      ? "border-b border-line bg-[color-mix(in_oklab,var(--warning)_7%,transparent)] px-3 py-1.5 text-warning"
      : "border-b border-line bg-[color-mix(in_oklab,var(--fg)_3%,transparent)] px-3 py-1.5 text-muted";
  const serverMessagesListClass = cn(
    "scroll-thin mt-1 max-h-28 space-y-0.5 overflow-auto font-mono text-2xs leading-relaxed",
    serverMessagesAreErrors ? "text-danger/90" : "text-muted",
  );

  return (
    <div className="flex h-full min-h-0 flex-col border-t border-line bg-surface">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2">
        {toolbar ? (
          <div className="flex min-w-0 items-center">
            {toolbar({
              selectedRows,
              requestDelete: () => setDeleteOpen(true),
            })}
          </div>
        ) : results.length > 1 ? (
          <div
            role="tablist"
            aria-label="Result sets"
            className="flex min-w-0 items-center gap-0.5 overflow-x-auto no-scrollbar"
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
                return;
              }
              event.preventDefault();
              const next =
                event.key === "ArrowRight"
                  ? (selectedIndex + 1) % results.length
                  : (selectedIndex - 1 + results.length) % results.length;
              selectResult(next);
            }}
          >
            {results.map((item, index) => (
              <button
                key={`${item.kind}-${index}`}
                type="button"
                role="tab"
                aria-selected={index === selectedIndex}
                tabIndex={index === selectedIndex ? 0 : -1}
                title={item.statement?.trim() || undefined}
                onClick={() => selectResult(index)}
                className={cn(
                  "flex h-6 shrink-0 items-center gap-1.5 rounded px-1.5 text-xs transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]",
                  index === selectedIndex
                    ? "bg-raised text-fg"
                    : "text-muted hover:bg-hover hover:text-fg",
                )}
              >
                {results.length > 1 ? (
                  <span className="tabular text-2xs text-faint">{index + 1}</span>
                ) : null}
                {resultIcon(item)}
                <span className="max-w-[120px] truncate">{resultLabel(item, index)}</span>
              </button>
            ))}
          </div>
        ) : result ? (
          <span className="flex items-center gap-1.5 text-xs text-muted">
            {resultIcon(result)}
            <span className="max-w-[140px] truncate">{resultLabel(result, 0)}</span>
          </span>
        ) : (
          <span className="flex items-center gap-1.5 text-xs text-faint">
            <SquareTerminal className="size-3" aria-hidden="true" />
            Results
          </span>
        )}

        <div className="flex-1" />

        {tab.running ? (
          <span className="flex items-center gap-1.5 text-2xs text-muted" aria-live="polite">
            <Spinner className="size-3" label="Running query" />
            Running…
          </span>
        ) : null}

        {result?.status ? (
          <Badge tone={result.status >= 400 ? "danger" : "success"}>{result.status}</Badge>
        ) : null}

        {result?.truncated ? <Badge tone="warning">Truncated</Badge> : null}

        {hasSelection ? (
          <span className="flex items-center gap-1">
            <Badge tone="accent">{selectedGridRows.length} selected</Badge>
            {editing?.remove && !toolbar ? (
              <Button
                variant="ghost"
                size="xs"
                className="text-danger hover:bg-[var(--danger-soft)] hover:text-danger"
                icon={<Trash2 className="size-3" aria-hidden="true" />}
                disabled={tab.running || deleting}
                onClick={() => setDeleteOpen(true)}
              >
                Delete
              </Button>
            ) : null}
            <button
              type="button"
              onClick={() => setSelectedRows([])}
              className="text-2xs text-faint hover:text-fg"
            >
              Clear
            </button>
          </span>
        ) : null}

        {summary ? (
          <span className="hidden text-2xs text-faint tabular sm:inline" aria-live="polite">
            {summary}
          </span>
        ) : null}

        {hasViewToggle ? (
          <div className="ml-1 flex items-center rounded border border-line bg-bg p-0.5">
            {result.kind === "table" ? (
              <>
                <button
                  type="button"
                  aria-pressed={tableView}
                  onClick={() => setResultView("table")}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-2xs",
                    tableView ? "bg-raised text-fg" : "text-muted hover:text-fg",
                  )}
                >
                  Table
                </button>
                <button
                  type="button"
                  aria-pressed={jsonView}
                  onClick={() => setResultView("json")}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-2xs",
                    jsonView ? "bg-raised text-fg" : "text-muted hover:text-fg",
                  )}
                >
                  JSON
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  aria-pressed={!rawView}
                  onClick={() => setResultView("json")}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-2xs",
                    !rawView ? "bg-raised text-fg" : "text-muted hover:text-fg",
                  )}
                >
                  Tree
                </button>
                <button
                  type="button"
                  aria-pressed={rawView}
                  onClick={() => setResultView("raw")}
                  className={cn(
                    "rounded px-1.5 py-0.5 text-2xs",
                    rawView ? "bg-raised text-fg" : "text-muted hover:text-fg",
                  )}
                >
                  Raw
                </button>
              </>
            )}
          </div>
        ) : null}

        {result ? (
          <Dropdown>
            <DropdownTrigger asChild>
              <IconButton label="Copy or download results" size="xs">
                <Copy className="size-3.5" aria-hidden="true" />
              </IconButton>
            </DropdownTrigger>
            <DropdownContent align="end" className="w-48">
              {result.kind === "table" && result.columns ? (
                <>
                  {hasSelection ? (
                    <>
                      <DropdownItem
                        icon={<Copy className="size-3.5" aria-hidden="true" />}
                        onSelect={() => void copyCurrent("csv", "selected")}
                      >
                        Copy selected as CSV
                      </DropdownItem>
                      <DropdownItem
                        icon={<Copy className="size-3.5" aria-hidden="true" />}
                        onSelect={() => void copyCurrent("json", "selected")}
                      >
                        Copy selected as JSON
                      </DropdownItem>
                      <DropdownSeparator />
                      <DropdownItem
                        icon={<Download className="size-3.5" aria-hidden="true" />}
                        onSelect={() => downloadCurrent("csv", "selected")}
                      >
                        Download selected CSV
                      </DropdownItem>
                      <DropdownItem
                        icon={<Download className="size-3.5" aria-hidden="true" />}
                        onSelect={() => downloadCurrent("json", "selected")}
                      >
                        Download selected JSON
                      </DropdownItem>
                      <DropdownSeparator />
                    </>
                  ) : null}
                  <DropdownItem
                    icon={<Copy className="size-3.5" aria-hidden="true" />}
                    onSelect={() => void copyCurrent("csv")}
                  >
                    Copy all as CSV
                  </DropdownItem>
                  <DropdownItem
                    icon={<Copy className="size-3.5" aria-hidden="true" />}
                    onSelect={() => void copyCurrent("json")}
                  >
                    Copy all as JSON
                  </DropdownItem>
                  <DropdownSeparator />
                  <DropdownItem
                    icon={<Download className="size-3.5" aria-hidden="true" />}
                    onSelect={() => downloadCurrent("csv")}
                  >
                    Download all CSV
                  </DropdownItem>
                  <DropdownItem
                    icon={<Download className="size-3.5" aria-hidden="true" />}
                    onSelect={() => downloadCurrent("json")}
                  >
                    Download all JSON
                  </DropdownItem>
                </>
              ) : (
                <>
                  <DropdownItem
                    icon={<Copy className="size-3.5" aria-hidden="true" />}
                    onSelect={() => void copyCurrent(result.kind === "json" ? "json" : "text")}
                  >
                    Copy result
                  </DropdownItem>
                  {result.kind !== "text" ? (
                    <DropdownItem
                      icon={<Download className="size-3.5" aria-hidden="true" />}
                      onSelect={() => downloadCurrent("json")}
                    >
                      Download JSON
                    </DropdownItem>
                  ) : null}
                </>
              )}
            </DropdownContent>
          </Dropdown>
        ) : null}
      </div>

      {tab.execError ? (
        <ErrorStrip
          error={tab.execError}
          title="Query error"
          onRetry={() => void runTab(tab.id)}
        />
      ) : null}

      {tab.requestError ? (
        <ErrorStrip
          error={tab.requestError}
          title="Request failed"
          onRetry={() => void runTab(tab.id)}
        />
      ) : null}

      {serverMessages.length ? (
        <details className={serverMessagesClass}>
          <summary className="cursor-pointer text-xs font-medium">
            {serverMessagesLabel} ({serverMessages.length})
          </summary>
          <ul className={serverMessagesListClass}>
            {serverMessages.map((message, index) => (
              <li key={`${index}-${message.code}`} className="break-words">
                <span className="font-semibold">
                  {message.level} {message.code}
                </span>{" "}
                {message.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <div className="relative min-h-0 flex-1">
        {result ? (
          result.kind === "message" ? (
            <div className="flex h-full items-center justify-center px-6">
              <div className="text-center">
                <CheckCircle2 className="mx-auto size-5 text-success" aria-hidden="true" />
                <p className="mt-2 text-xs font-medium text-fg">{result.message}</p>
                <p className="mt-0.5 text-2xs text-faint">
                  {formatDuration(result.durationMs)}
                </p>
              </div>
            </div>
          ) : result.kind === "table" ? (
            tableView ? (
              <ResultGrid
                key={`${tab.id}:${selectedIndex}:${tab.resultVersion}:${result.statement ?? ""}:${gridSignature}`}
                columns={gridColumns}
                rows={gridRows}
                sort={gridSort}
                onSortChange={onServerSortChange ? handleGridSort : undefined}
                selectedRows={selectedRows}
                onSelectedRowsChange={setSelectedRows}
                sortable={sortable}
                readOnlyHint={readOnlyHint}
                editing={gridEditing}
              />
            ) : (
              <JSONView value={result.documents ?? []} initialDepth={2} />
            )
          ) : result.kind === "json" ? (
            rawView ? (
              <RawJSON value={result.raw ?? null} />
            ) : (
              <JSONView value={result.raw ?? null} initialDepth={3} />
            )
          ) : (
            <RawJSON value={result.raw ?? ""} />
          )
        ) : tab.running ? (
          <LoadingBlock label="Running query…" />
        ) : tab.requestError || tab.execError ? (
          <div />
        ) : (
          <EmptyState
            icon={
              tab.browse ? (
                <Table2 className="size-4" aria-hidden="true" />
              ) : (
                <Play className="size-4" aria-hidden="true" />
              )
            }
            title={tab.browse ? "No rows loaded" : "No results yet"}
            description={
              tab.browse
                ? "Load this page to browse the object’s rows."
                : "Run the query to see rows, documents, or a response here."
            }
            action={
              <Button
                size="sm"
                variant="secondary"
                icon={
                  tab.browse ? (
                    <Table2 className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Play className="size-3.5" aria-hidden="true" />
                  )
                }
                onClick={() => void runTab(tab.id)}
              >
                {tab.browse ? "Load data" : "Run query"}
              </Button>
            }
          />
        )}
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!deleting) {
            setDeleteOpen(open);
          }
        }}
        title={
          selectedGridRows.length === 1
            ? "Delete this row?"
            : `Delete ${selectedGridRows.length} rows?`
        }
        description={
          <>
            {selectedGridRows.length === 1
              ? "This row will be permanently deleted"
              : `These ${selectedGridRows.length} rows will be permanently deleted`}
            {tab.browse ? ` from ${tab.browse.name}` : ""}. This cannot be undone.
          </>
        }
        confirmLabel={
          selectedGridRows.length === 1
            ? "Delete row"
            : `Delete ${selectedGridRows.length} rows`
        }
        loading={deleting}
        onConfirm={() => void deleteSelected()}
      />
    </div>
  );
}

function resultViewFor(view: string, result: QueryResult): string {
  if (result.kind !== "table") {
    return view;
  }
  if (view === "json" && !isDocumentResult(result)) {
    return "table";
  }
  return view === "raw" ? "table" : view;
}
