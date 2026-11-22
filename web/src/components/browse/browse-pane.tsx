import { useState } from "react";
import { ApiError, api, errorMessage } from "@/api/client";
import type { Connection, QueryColumn } from "@/api/types";
import type { BrowseFilter, BrowseFilterMode } from "@/lib/browse-filters";
import { filterNeedsValue, filterOperatorLabel } from "@/lib/browse-filters";
import type { BrowseMode } from "@/lib/browse";
import type { QueryTab } from "@/lib/query";
import { applyBrowseChange } from "@/lib/query-actions";
import { rowEditingConfig, type CellSaveOutcome, type RowEditing } from "@/lib/row-edit";
import { useStructureDetail } from "@/hooks/use-structure-detail";
import { toast } from "@/stores/toast";
import { useWorkspace } from "@/stores/workspace";
import { Button } from "@/components/ui/button";
import { BrowseFilterBar } from "@/components/browse/browse-filter-bar";
import { BrowseInsertDialog } from "@/components/browse/browse-insert-dialog";
import { BrowseQueryPanel } from "@/components/browse/browse-query-panel";
import { BrowseToolbar } from "@/components/browse/browse-toolbar";
import { TableStructure } from "@/components/browse/table-structure";
import { ResultPane } from "@/components/results/result-pane";

interface BrowsePaneProps {
  tab: QueryTab;
  connection?: Connection;
}

type ActivePanel = "filters" | "query" | null;

export function BrowsePane({ tab, connection }: BrowsePaneProps) {
  const patchTab = useWorkspace((state) => state.patchTab);
  const [panel, setPanel] = useState<ActivePanel>(null);
  const [insertOpen, setInsertOpen] = useState(false);
  const browse = tab.browse;
  const objectPath = browse?.kind === "sql" ? browse.path : undefined;
  const dataMode = (browse?.mode ?? "data") === "data";
  const structureQuery = useStructureDetail(
    connection?.id,
    objectPath,
    Boolean(connection) && dataMode,
  );

  if (!browse) {
    return null;
  }

  const result = tab.results?.[tab.selectedResult] ?? tab.results?.[0];
  const columns: QueryColumn[] =
    result?.columns && result.columns.length > 0
      ? result.columns
      : (browse.columns ?? []).map((name) => ({ name }));
  const canInspect = browse.kind === "sql" && Boolean(browse.path);
  const mode: BrowseMode = canInspect ? (browse.mode ?? "data") : "data";

  const saveCell = async (request: {
    key: Array<{ column: string; value: unknown }>;
    column: string;
    value: string | null;
    original: unknown;
  }): Promise<CellSaveOutcome> => {
    if (!connection || browse.kind !== "sql") {
      return { ok: false, code: "row_not_editable", message: "Cell editing is unavailable." };
    }

    try {
      const response = await api.updateRow(connection.id, {
        database: browse.database,
        schema: browse.schema,
        table: browse.name,
        key: request.key,
        column: request.column,
        value: request.value,
        original: request.original,
      });
      return { ok: true, value: response.value };
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === "row_conflict") {
          toast.error(error.message);
          applyBrowseChange(tab, connection, {});
        }
        return { ok: false, code: error.code, message: error.message };
      }

      return {
        ok: false,
        code: "request_failed",
        message: errorMessage(error),
      };
    }
  };

  const structure = structureQuery.data?.structure;
  const editConfig =
    connection && browse.kind === "sql" ? rowEditingConfig(structure) : null;
  const editing: RowEditing | undefined =
    editConfig && connection
      ? {
          ...editConfig,
          dialect: connection.type === "mysql" ? "mysql" : "postgres",
          save: saveCell,
        }
      : undefined;
  const canInsert =
    Boolean(connection) && browse.kind === "sql" && structure?.kind === "table";
  const readOnlyHint = (() => {
    if (!connection || browse.kind !== "sql" || !dataMode) {
      return undefined;
    }
    if (structureQuery.isLoading) {
      return "Table metadata is still loading.";
    }
    if (structureQuery.isError) {
      return "Table metadata could not be loaded.";
    }
    if (structure?.kind === "view") {
      return "Views are read-only in the data browser.";
    }
    if (structure && !structure.indexes.some((index) => index.primary)) {
      return "This table has no primary key, so cells can't be edited.";
    }
    return undefined;
  })();

  const setMode = (next: BrowseMode) => {
    setPanel(null);
    if (next === mode) {
      return;
    }
    patchTab(tab.id, { browse: { ...browse, mode: next } });
  };

  const applyFilters = (filters: BrowseFilter[], filterMode: BrowseFilterMode) => {
    if (!connection) {
      return;
    }
    applyBrowseChange(tab, connection, {
      filters: filters.length > 0 ? filters : undefined,
      filterMode,
      offset: 0,
    });
    setPanel(null);
  };

  const changeSort = (column: string, direction: "asc" | "desc" | null) => {
    if (!connection || browse.clause) {
      return;
    }
    applyBrowseChange(tab, connection, {
      sort: direction ? { column, direction } : undefined,
      offset: 0,
    });
  };

  const activeFilters = browse.filters ?? [];
  const clearFilters = () => {
    if (!connection) {
      return;
    }
    applyBrowseChange(tab, connection, { filters: undefined, offset: 0 });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <BrowseToolbar
        key={tab.id}
        tab={tab}
        connection={connection}
        mode={mode}
        onModeChange={canInspect ? setMode : undefined}
        filtersOpen={panel === "filters"}
        onToggleFilters={() => setPanel((current) => (current === "filters" ? null : "filters"))}
        filterCount={browse.filters?.length ?? 0}
        queryOpen={panel === "query"}
        onToggleQuery={() => setPanel((current) => (current === "query" ? null : "query"))}
        clauseActive={Boolean(browse.clause)}
        canInsert={canInsert}
        onNewRow={() => setInsertOpen(true)}
      />
      {mode === "structure" ? (
        <TableStructure tab={tab} connection={connection} />
      ) : (
        <>
          {panel === "filters" ? (
            <BrowseFilterBar
              columns={columns}
              initialFilters={browse.filters ?? []}
              initialMode={browse.filterMode ?? "all"}
              onApply={applyFilters}
              onClose={() => setPanel(null)}
            />
          ) : null}
          {panel === "query" ? (
            <BrowseQueryPanel tab={tab} connection={connection} onClose={() => setPanel(null)} />
          ) : null}
          {panel !== "filters" && panel !== "query" && activeFilters.length > 0 ? (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-surface px-2 py-1">
              <span className="text-[9.5px] font-medium uppercase tracking-[0.08em] text-faint">
                Match {browse.filterMode === "any" ? "any" : "all"}
              </span>
              {activeFilters.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  title="Edit filters"
                  onClick={() => setPanel("filters")}
                  className="flex h-5 max-w-[320px] items-center gap-1 rounded border border-line bg-bg px-1.5 text-[10px] text-muted transition-colors duration-100 hover:border-line-strong hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
                >
                  <span className="truncate font-mono text-fg">{filter.column}</span>
                  <span className="shrink-0">
                    {filterOperatorLabel(filter.kind, filter.operator)}
                  </span>
                  {filterNeedsValue(filter.operator) ? (
                    <span className="max-w-[140px] truncate font-mono text-fg">
                      {filter.value}
                    </span>
                  ) : null}
                </button>
              ))}
              <Button size="xs" variant="ghost" onClick={clearFilters}>
                Clear filters
              </Button>
            </div>
          ) : null}
          <div className="min-h-0 flex-1">
            <ResultPane
              tab={tab}
              connection={connection}
              serverSort={browse.sort}
              onServerSortChange={changeSort}
              hiddenColumns={browse.hidden}
              editing={editing}
              sortable={!browse.clause}
              readOnlyHint={readOnlyHint}
            />
          </div>
        </>
      )}

      {insertOpen && connection && structure && browse.kind === "sql" ? (
        <BrowseInsertDialog
          key={browse.path}
          connection={connection}
          browse={browse}
          detail={structure}
          onClose={() => setInsertOpen(false)}
          onInserted={() => applyBrowseChange(tab, connection, {})}
        />
      ) : null}
    </div>
  );
}
