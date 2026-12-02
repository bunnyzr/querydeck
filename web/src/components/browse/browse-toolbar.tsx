import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Code2,
  Columns3,
  FileCode2,
  ListFilter,
  Plus,
  RefreshCw,
  Search,
  Square,
  Table2,
  X,
} from "lucide-react";
import type { Connection } from "@/api/types";
import type { QueryTab } from "@/lib/query";
import {
  analyzeClause,
  browseColumnNames,
  browseLocation,
  type BrowseMode,
} from "@/lib/browse";
import {
  applyBrowseChange,
  objectQueryTitle,
  rememberBrowseColumns,
} from "@/lib/query-actions";
import { cancelTabQuery } from "@/lib/execution";
import { formatCount } from "@/lib/format";
import { cn } from "@/lib/cn";
import { useWorkspace } from "@/stores/workspace";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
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
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";

const PAGE_SIZES = [25, 50, 100, 200, 500];

interface BrowseToolbarProps {
  tab: QueryTab;
  connection?: Connection;
  mode: BrowseMode;
  onModeChange?: (mode: BrowseMode) => void;
  filtersOpen: boolean;
  onToggleFilters: () => void;
  filterCount: number;
  queryOpen: boolean;
  onToggleQuery: () => void;
  clauseActive: boolean;
  canInsert: boolean;
  onNewRow: () => void;
}

export function BrowseToolbar({
  tab,
  connection,
  mode,
  onModeChange,
  filtersOpen,
  onToggleFilters,
  filterCount,
  queryOpen,
  onToggleQuery,
  clauseActive,
  canInsert,
  onNewRow,
}: BrowseToolbarProps) {
  const patchTab = useWorkspace((state) => state.patchTab);
  const setConnectionContext = useWorkspace((state) => state.setConnectionContext);
  const browse = tab.browse;
  const [searchDraft, setSearchDraft] = useState(browse?.search ?? "");

  useEffect(() => {
    if (!clauseActive) {
      return;
    }

    // The clause replaces search, so its draft must not linger when the
    // clause is removed later.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clearing a draft that no longer applies
    setSearchDraft("");
  }, [clauseActive]);

  const result = tab.results?.[tab.selectedResult] ?? tab.results?.[0];
  const resultColumns = result?.columns;
  const columnNames = useMemo(() => browseColumnNames(resultColumns), [resultColumns]);

  useEffect(() => {
    if (!browse || columnNames.length === 0) {
      return;
    }

    rememberBrowseColumns(tab, columnNames);
  }, [browse, columnNames, tab]);

  if (!browse) {
    return null;
  }

  const rowCount = result?.rowCount ?? 0;
  const pageSize = tab.limit;
  const failed = Boolean(tab.execError || tab.requestError);
  const source = connection?.type === "mysql" ? "mysql" : "postgres";
  const clausePagination = browse.clause
    ? analyzeClause(browse.clause, source).hasPagination
    : false;
  const canNavigate = Boolean(connection) && !tab.running && !clausePagination;
  const canPrevious = canNavigate && browse.offset > 0;
  const hasNextPage =
    Boolean(result?.truncated) || Boolean(result) && rowCount >= pageSize;
  const canNext = canNavigate && hasNextPage && !failed;
  const page = Math.floor(browse.offset / pageSize) + 1;
  const noun = browse.kind === "mongo" ? "documents" : "rows";
  const nounTitle = browse.kind === "mongo" ? "Documents" : "Rows";
  const editorLabel = browse.kind === "mongo" ? "Open query" : "Open SQL";
  const location = connection ? browseLocation(connection, browse) : "";
  const allColumns = columnNames.length > 0 ? columnNames : (browse.columns ?? []);
  const hiddenColumns = new Set(browse.hidden ?? []);
  const visibleColumnCount = allColumns.filter((column) => !hiddenColumns.has(column)).length;
  const hasHiddenColumns = hiddenColumns.size > 0;
  const searchReady = allColumns.length > 0;
  const searchDirty = searchDraft.trim() !== (browse.search ?? "");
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

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    if (!connection) {
      return;
    }

    const term = searchDraft.trim();
    if (!term && !browse.search) {
      setSearchDraft("");
      return;
    }

    applyBrowseChange(tab, connection, {
      search: term || undefined,
      columns: allColumns.length > 0 ? allColumns : browse.columns,
      offset: 0,
    });
    setSearchDraft(term);
  };

  const clearSearch = () => {
    setSearchDraft("");
    if (!connection || !browse.search) {
      return;
    }

    applyBrowseChange(tab, connection, { search: undefined, offset: 0 });
  };

  const clearSort = () => {
    if (!connection || tab.running) {
      return;
    }

    applyBrowseChange(tab, connection, { sort: undefined, offset: 0 });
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

  const openSQL = () => {
    if (!browse) {
      return;
    }

    const state = useWorkspace.getState();
    const existing = browse.path
      ? state.tabs.find(
          (candidate) =>
            candidate.id !== tab.id &&
            candidate.connectionId === tab.connectionId &&
            candidate.objectPath === browse.path &&
            !candidate.browse,
        )
      : undefined;
    if (existing) {
      state.setActiveTab(existing.id);
      return;
    }

    const title = objectQueryTitle(tab.sourceType, browse.name);
    if (browse.kind === "sql") {
      const context = { database: browse.database, schema: browse.schema };
      if (connection) {
        setConnectionContext(connection.id, context);
      }
      patchTab(tab.id, {
        title,
        browse: undefined,
        context,
        objectPath: browse.path || undefined,
      });
      return;
    }

    patchTab(tab.id, {
      title,
      browse: undefined,
      objectPath: browse.path || undefined,
    });
  };

  let status = "Not loaded";
  if (tab.running) {
    status = "Loading…";
  } else if (failed) {
    status = "Could not load data";
  } else if (result) {
    status =
      rowCount > 0
        ? `${nounTitle} ${formatCount(browse.offset + 1)}–${formatCount(browse.offset + rowCount)}`
        : `No ${noun}`;
  }

  return (
    <div
      role="toolbar"
      aria-label={`Data browser for ${browse.name}`}
      className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 bg-surface px-2 py-1"
    >
      <Table2 className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
      <span className="max-w-[240px] truncate text-xs font-medium text-fg">
        {browse.name}
      </span>
      {location ? (
        <span
          className="hidden max-w-[200px] truncate font-mono text-2xs text-faint 2xl:inline"
          title={location}
        >
          {location}
        </span>
      ) : null}
      {onModeChange ? (
        <div
          role="group"
          aria-label="Data and structure view"
          className="flex h-6 items-center rounded border border-line bg-bg p-0.5"
        >
          {(["data", "structure"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={mode === option}
              onClick={() => onModeChange(option)}
              className={cn(
                "rounded px-1.5 py-0.5 text-2xs transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]",
                mode === option ? "bg-raised text-fg" : "text-muted hover:text-fg",
              )}
            >
              {option === "data" ? "Data" : "Structure"}
            </button>
          ))}
        </div>
      ) : (
        <Badge tone="accent">Data</Badge>
      )}

      <form
        role="search"
        onSubmit={submitSearch}
        className={cn(
          "relative min-w-[132px] flex-1 sm:max-w-[240px]",
          mode !== "data" && "hidden",
        )}
      >
        <Search
          className="pointer-events-none absolute left-1.5 top-1/2 size-3 -translate-y-1/2 text-faint"
          aria-hidden="true"
        />
        <input
          type="search"
          aria-label="Search data"
          placeholder={
            clauseActive
              ? "Custom clause is active"
              : searchReady
                ? "Search all columns…"
                : "Loading columns…"
          }
          title={
            clauseActive
              ? "Clear the custom clause to use search"
              : searchDirty
                ? "Press Enter to apply search"
                : searchReady
                  ? "Search all columns"
                  : "Search becomes available after the first page loads"
          }
          value={searchDraft}
          maxLength={200}
          disabled={!connection || !searchReady || clauseActive}
          onChange={(event) => setSearchDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setSearchDraft(browse.search ?? "");
            }
          }}
          className={cn(
            "h-6 w-full rounded border border-line bg-bg pl-6 pr-6 text-xs text-fg placeholder:text-faint hover:border-line-strong focus:border-[var(--accent-line)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)] disabled:opacity-50",
            searchDirty && "border-[var(--accent-line)]",
          )}
        />
        {searchDraft ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={clearSearch}
            className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        ) : null}
      </form>

      {mode === "data" ? (
        <Button
          size="sm"
          variant="secondary"
          icon={<ListFilter className="size-3" aria-hidden="true" />}
          aria-expanded={filtersOpen}
          aria-controls="browse-filters"
          disabled={!connection || !searchReady || clauseActive}
          title={clauseActive ? "Clear the custom clause to use filters" : undefined}
          className={cn(filtersOpen && "border-[var(--accent-line)] text-accent")}
          onClick={onToggleFilters}
        >
          Filter
          {filterCount > 0 ? (
            <span className="rounded bg-[var(--accent-soft)] px-1 text-2xs text-accent tabular">
              {filterCount}
            </span>
          ) : null}
        </Button>
      ) : null}

      {mode === "data" && browse.kind === "sql" ? (
        <Tooltip label="View the generated SQL or write a custom clause">
          <Button
            size="sm"
            variant="secondary"
            icon={<FileCode2 className="size-3" aria-hidden="true" />}
            aria-expanded={queryOpen}
            className={cn(
              (queryOpen || clauseActive) && "border-[var(--accent-line)] text-accent",
            )}
            disabled={!connection}
            onClick={onToggleQuery}
          >
            SQL
          </Button>
        </Tooltip>
      ) : null}

      {mode === "data" ? (
        <span
          className={failed ? "text-2xs text-danger" : "text-2xs text-faint tabular"}
          aria-live="polite"
        >
          {status}
        </span>
      ) : (
        <span className="text-2xs text-faint">Read-only metadata</span>
      )}

      {mode === "data" && browse.sort ? (
        <button
          type="button"
          onClick={clearSort}
          disabled={!connection || tab.running}
          aria-label={`Clear sort by ${browse.sort.column}`}
          title={`Sorted by ${browse.sort.column} ${
            browse.sort.direction === "asc" ? "ascending" : "descending"
          }. Click to clear.`}
          className="flex h-6 max-w-[170px] items-center gap-1 rounded border border-line bg-bg px-1.5 text-2xs text-muted transition-colors duration-100 hover:border-line-strong hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)] disabled:opacity-50"
        >
          {browse.sort.direction === "asc" ? (
            <ArrowUp className="size-3 shrink-0 text-accent" aria-hidden="true" />
          ) : (
            <ArrowDown className="size-3 shrink-0 text-accent" aria-hidden="true" />
          )}
          <span className="truncate">{browse.sort.column}</span>
          <X className="size-3 shrink-0" aria-hidden="true" />
        </button>
      ) : null}

      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        {mode === "data" ? (
          <>
            <Dropdown>
              <DropdownTrigger asChild>
                <IconButton
                  label="Choose columns"
                  size="sm"
                  disabled={allColumns.length === 0}
                >
                  <Columns3
                    className={cn("size-3.5", hasHiddenColumns && "text-accent")}
                    aria-hidden="true"
                  />
                </IconButton>
              </DropdownTrigger>
              <DropdownContent className="scroll-thin max-h-72 w-56 overflow-y-auto">
                <DropdownLabel>
                  Columns · {visibleColumnCount} of {allColumns.length}
                </DropdownLabel>
                {allColumns.map((column) => {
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

            <Button
              variant="secondary"
              size="sm"
              icon={<Plus className="size-3" aria-hidden="true" />}
              disabled={!canInsert || tab.running}
              title={
                canInsert
                  ? "Insert a row into this table"
                  : "Rows can only be inserted into a table"
              }
              onClick={onNewRow}
            >
              New row
            </Button>

            {tab.running ? (
              <>
                <Spinner className="size-3" label={`Loading ${noun}`} />
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Square className="size-3 fill-current" aria-hidden="true" />}
                  onClick={() => cancelTabQuery(tab.id)}
                >
                  Stop
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw className="size-3" aria-hidden="true" />}
                disabled={!connection}
                onClick={refresh}
              >
                Refresh
              </Button>
            )}

            <label className="flex items-center gap-1 text-2xs text-faint">
              <span className="hidden md:inline">Page size</span>
              <Select
                aria-label="Rows per page"
                className="h-6 w-[68px] px-1.5 text-xs tabular"
                value={pageSize}
                disabled={!connection || tab.running || clausePagination}
                title={clausePagination ? "The custom clause sets its own LIMIT/OFFSET" : undefined}
                onChange={(event) => navigate(0, Number(event.target.value))}
              >
                {pageSizes.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </Select>
            </label>

            <div className="flex h-6 items-center rounded border border-line bg-bg">
              <button
                type="button"
                aria-label="Previous page"
                disabled={!canPrevious}
                onClick={() => navigate(browse.offset - pageSize)}
                className="flex size-6 items-center justify-center rounded-l text-muted transition-colors duration-100 hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)] disabled:pointer-events-none disabled:opacity-40"
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
              </button>
              <span className="min-w-[54px] px-1 text-center text-2xs text-muted tabular">
                Page {page}
              </span>
              <button
                type="button"
                aria-label="Next page"
                disabled={!canNext}
                onClick={() => navigate(browse.offset + pageSize)}
                className="flex size-6 items-center justify-center rounded-r text-muted transition-colors duration-100 hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)] disabled:pointer-events-none disabled:opacity-40"
              >
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </>
        ) : null}

        <Tooltip label="Open this object in the query editor">
          <Button
            variant="secondary"
            size="sm"
            icon={<Code2 className="size-3" aria-hidden="true" />}
            onClick={openSQL}
          >
            {editorLabel}
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}
