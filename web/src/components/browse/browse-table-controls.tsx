import { useMemo } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  Plus,
  RefreshCw,
  Square,
  Trash2,
} from "lucide-react";
import type { Connection } from "@/api/types";
import type { QueryTab } from "@/lib/query";
import { analyzeClause, browseColumnNames } from "@/lib/browse";
import { applyBrowseChange } from "@/lib/query-actions";
import { cancelTabQuery } from "@/lib/execution";
import { cn } from "@/lib/cn";
import { useWorkspace } from "@/stores/workspace";
import { IconButton } from "@/components/ui/button";
import {
  Dropdown,
  DropdownCheckboxItem,
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { Select } from "@/components/ui/input";

const PAGE_SIZES = [25, 50, 100, 200, 500];

interface BrowseTableControlsProps {
  tab: QueryTab;
  connection?: Connection;
  canInsert: boolean;
  onNewRow: () => void;
  selectedCount: number;
  canDelete: boolean;
  onDeleteSelected: () => void;
}

// BrowseTableControls keeps the row actions and the pager next to the grid
// they operate on, instead of competing with the table name and search.
export function BrowseTableControls({
  tab,
  connection,
  canInsert,
  onNewRow,
  selectedCount,
  canDelete,
  onDeleteSelected,
}: BrowseTableControlsProps) {
  const patchTab = useWorkspace((state) => state.patchTab);
  const browse = tab.browse;
  const result = tab.results?.[tab.selectedResult] ?? tab.results?.[0];
  const resultColumns = useMemo(
    () => browseColumnNames(result?.columns),
    [result?.columns],
  );

  if (!browse) {
    return null;
  }

  const pageSize = tab.limit;
  const failed = Boolean(tab.execError || tab.requestError);
  const source = connection?.type === "mysql" ? "mysql" : "postgres";
  const clausePagination = browse.clause
    ? analyzeClause(browse.clause, source).hasPagination
    : false;
  const canNavigate = Boolean(connection) && !tab.running && !clausePagination;
  const canPrevious = canNavigate && browse.offset > 0;
  const rowCount = result?.rowCount ?? 0;
  const hasNextPage = Boolean(result?.truncated) || (Boolean(result) && rowCount >= pageSize);
  const canNext = canNavigate && hasNextPage && !failed;
  const page = Math.floor(browse.offset / pageSize) + 1;
  const columns = resultColumns.length > 0 ? resultColumns : (browse.columns ?? []);
  const hiddenColumns = new Set(browse.hidden ?? []);
  const visibleColumnCount = columns.filter((column) => !hiddenColumns.has(column)).length;
  const hasHiddenColumns = hiddenColumns.size > 0;
  const pageSizes = PAGE_SIZES.includes(pageSize)
    ? PAGE_SIZES
    : [...PAGE_SIZES, pageSize].sort((left, right) => left - right);

  const navigate = (nextOffset: number, nextSize = pageSize) => {
    if (!connection || tab.running || clausePagination) {
      return;
    }

    applyBrowseChange(
      tab,
      connection,
      { offset: Math.max(0, Math.trunc(nextOffset)) },
      nextSize,
    );
  };

  const refresh = () => {
    if (!connection || tab.running) {
      return;
    }

    applyBrowseChange(tab, connection, {});
  };

  const commitPage = (input: HTMLInputElement) => {
    const raw = input.value.trim();
    const nextPage = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (
      !canNavigate ||
      !Number.isSafeInteger(nextPage) ||
      nextPage < 1 ||
      nextPage === page
    ) {
      input.value = String(page);
      return;
    }

    const nextOffset = (nextPage - 1) * pageSize;
    if (!Number.isSafeInteger(nextOffset)) {
      input.value = String(page);
      return;
    }

    navigate(nextOffset);
  };

  const toggleColumn = (column: string) => {
    const next = new Set(hiddenColumns);
    if (next.has(column)) {
      next.delete(column);
    } else {
      if (visibleColumnCount <= 1) {
        return;
      }
      next.add(column);
    }

    patchTab(tab.id, {
      browse: { ...browse, hidden: next.size > 0 ? [...next] : undefined },
    });
  };

  const showAllColumns = () => {
    patchTab(tab.id, { browse: { ...browse, hidden: undefined } });
  };

  return (
    <div
      role="group"
      aria-label={`Table controls for ${browse.name}`}
      className="flex min-w-0 items-center gap-0.5"
    >
      <Dropdown>
        <DropdownTrigger asChild>
          <IconButton
            label="Choose columns"
            size="xs"
            disabled={columns.length === 0}
          >
            <Columns3
              className={cn("size-3.5", hasHiddenColumns && "text-accent")}
              aria-hidden="true"
            />
          </IconButton>
        </DropdownTrigger>
        <DropdownContent className="scroll-thin max-h-72 w-56 overflow-y-auto">
          <DropdownLabel>
            Columns · {visibleColumnCount} of {columns.length}
          </DropdownLabel>
          {columns.map((column) => {
            const visible = !hiddenColumns.has(column);
            return (
              <DropdownCheckboxItem
                key={column}
                checked={visible}
                disabled={visible && visibleColumnCount <= 1}
                onCheckedChange={() => toggleColumn(column)}
              >
                {column}
              </DropdownCheckboxItem>
            );
          })}
          {hasHiddenColumns ? (
            <>
              <DropdownSeparator />
              <DropdownItem onSelect={showAllColumns}>Show all columns</DropdownItem>
            </>
          ) : null}
        </DropdownContent>
      </Dropdown>

      <IconButton
        label="New row"
        size="xs"
        disabled={!canInsert || tab.running}
        onClick={onNewRow}
      >
        <Plus className="size-3.5" aria-hidden="true" />
      </IconButton>

      <IconButton
        label={
          selectedCount > 0
            ? `Delete ${selectedCount} selected ${selectedCount === 1 ? "row" : "rows"}`
            : "Delete selected rows"
        }
        size="xs"
        className="hover:bg-[var(--danger-soft)] hover:text-danger"
        disabled={!canDelete || selectedCount === 0 || tab.running}
        onClick={onDeleteSelected}
      >
        <Trash2 className="size-3.5" aria-hidden="true" />
      </IconButton>

      {tab.running ? (
        <IconButton
          label="Stop loading"
          size="xs"
          onClick={() => cancelTabQuery(tab.id)}
        >
          <Square className="size-3 fill-current" aria-hidden="true" />
        </IconButton>
      ) : (
        <IconButton
          label="Refresh rows"
          size="xs"
          disabled={!connection}
          onClick={refresh}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </IconButton>
      )}

      <div className="ml-1 flex items-center gap-1">
        <Select
          aria-label="Rows per page"
          className="h-6 w-[86px] border-transparent bg-transparent px-1 pr-5 text-2xs tabular text-muted hover:border-line hover:bg-hover"
          value={pageSize}
          disabled={!connection || tab.running || clausePagination}
          title={
            clausePagination
              ? "The custom clause sets its own LIMIT/OFFSET"
              : "Rows per page"
          }
          onChange={(event) => navigate(0, Number(event.target.value))}
        >
          {pageSizes.map((size) => (
            <option key={size} value={size}>
              {size} / page
            </option>
          ))}
        </Select>

        <IconButton
          label="Previous page"
          size="xs"
          disabled={!canPrevious}
          onClick={() => navigate(browse.offset - pageSize)}
        >
          <ChevronLeft className="size-3.5" aria-hidden="true" />
        </IconButton>
        <label className="flex items-center gap-1 text-xs text-muted">
          Page
          <input
            key={`${tab.id}:${pageSize}:${page}`}
            type="text"
            inputMode="numeric"
            aria-label="Page number"
            title="Page number. Press Enter to go."
            defaultValue={page}
            disabled={!canNavigate}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={(event) => commitPage(event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitPage(event.currentTarget);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.currentTarget.value = String(page);
                event.currentTarget.blur();
              }
            }}
            className="h-6 w-12 rounded border border-line bg-bg px-1 text-center text-xs tabular text-fg hover:border-line-strong focus:border-[var(--accent-line)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)] disabled:opacity-50"
          />
        </label>
        <IconButton
          label="Next page"
          size="xs"
          disabled={!canNext}
          onClick={() => navigate(browse.offset + pageSize)}
        >
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}
