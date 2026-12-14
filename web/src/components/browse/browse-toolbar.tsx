import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  Code2,
  Columns3,
  Search,
  Table2,
  X,
} from "lucide-react";
import type { Connection } from "@/api/types";
import type { QueryTab } from "@/lib/query";
import { browseColumnNames, browseLocation, type BrowseMode } from "@/lib/browse";
import {
  applyBrowseChange,
  openBrowseQueryTab,
  rememberBrowseColumns,
} from "@/lib/query-actions";
import { formatCount } from "@/lib/format";
import { cn } from "@/lib/cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";

interface BrowseToolbarProps {
  tab: QueryTab;
  connection?: Connection;
  mode: BrowseMode;
  onModeChange?: (mode: BrowseMode) => void;
  clauseActive: boolean;
}

export function BrowseToolbar({
  tab,
  connection,
  mode,
  onModeChange,
  clauseActive,
}: BrowseToolbarProps) {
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
  const failed = Boolean(tab.execError || tab.requestError);
  const noun = browse.kind === "mongo" ? "documents" : "rows";
  const nounTitle = browse.kind === "mongo" ? "Documents" : "Rows";
  const editorLabel = browse.kind === "mongo" ? "Open query" : "Open SQL";
  const location = connection ? browseLocation(connection, browse) : "";
  const allColumns = columnNames.length > 0 ? columnNames : (browse.columns ?? []);
  const searchReady = allColumns.length > 0;
  const searchDirty = searchDraft.trim() !== (browse.search ?? "");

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

  const openSQL = () => {
    if (!browse || !connection) {
      return;
    }

    openBrowseQueryTab(connection, browse, tab.view);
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
      className="flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 bg-surface px-2 py-1"
    >
      <Table2 className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
      <span className="max-w-[220px] shrink-0 truncate text-xs font-medium text-fg">
        {browse.name}
      </span>
      {location ? (
        <span
          className="hidden max-w-[180px] truncate font-mono text-2xs text-faint 2xl:inline"
          title={location}
        >
          {location}
        </span>
      ) : null}
      {onModeChange ? (
        <div
          role="group"
          aria-label="Data and structure view"
          className="ml-1 flex h-7 shrink-0 items-center rounded-md border border-line bg-bg p-0.5"
        >
          {(["data", "structure"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={mode === option}
              title={
                option === "data"
                  ? "Browse the object's rows"
                  : "View columns, indexes, and table metadata"
              }
              onClick={() => onModeChange(option)}
              className={cn(
                "flex h-6 items-center gap-1 rounded px-2 text-xs font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]",
                mode === option
                  ? "bg-[var(--accent-soft)] text-accent"
                  : "text-muted hover:bg-hover hover:text-fg",
              )}
            >
              {option === "data" ? (
                <Table2 className="size-3" aria-hidden="true" />
              ) : (
                <Columns3 className="size-3" aria-hidden="true" />
              )}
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
          "relative ml-1 min-w-[140px] max-w-[280px] flex-1",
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
            "h-7 w-full rounded border border-line bg-bg pl-6 pr-6 text-xs text-fg placeholder:text-placeholder hover:border-line-strong focus:border-[var(--accent-line)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)] disabled:opacity-50",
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

      {mode === "data" && browse.sort ? (
        <button
          type="button"
          onClick={clearSort}
          disabled={!connection || tab.running}
          aria-label={`Clear sort by ${browse.sort.column}`}
          title={`Sorted by ${browse.sort.column} ${
            browse.sort.direction === "asc" ? "ascending" : "descending"
          }. Click to clear.`}
          className="flex h-7 max-w-[170px] shrink-0 items-center gap-1 rounded border border-line bg-bg px-1.5 text-2xs text-muted transition-colors duration-100 hover:border-line-strong hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)] disabled:opacity-50"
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

      <div className="ml-auto flex shrink-0 items-center gap-2">
        {mode === "data" ? (
          <span
            className={cn(
              "text-2xs tabular",
              failed ? "text-danger" : "text-faint",
            )}
            aria-live="polite"
          >
            {status}
          </span>
        ) : (
          <span className="text-2xs text-faint">Read-only metadata</span>
        )}
        <Tooltip label="Open this object in the query editor">
          <Button
            variant="secondary"
            size="sm"
            icon={<Code2 className="size-3" aria-hidden="true" />}
            className="border-[var(--accent-line)] text-accent"
            disabled={!connection}
            onClick={openSQL}
          >
            {editorLabel}
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}
