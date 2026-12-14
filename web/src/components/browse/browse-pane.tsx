import { useState } from "react";
import { ApiError, api, errorMessage } from "@/api/client";
import type { Connection, QueryColumn } from "@/api/types";
import {
  activeFilters,
  type BrowseFilter,
  type BrowseFilterMode,
  type BrowseFilterSource,
} from "@/lib/browse-filters";
import type { BrowseMode } from "@/lib/browse";
import type { QueryTab } from "@/lib/query";
import { applyBrowseChange } from "@/lib/query-actions";
import {
  rowEditingConfig,
  type CellSaveOutcome,
  type RowDeleteOutcome,
  type RowEditKey,
  type RowEditing,
} from "@/lib/row-edit";
import { useStructureDetail } from "@/hooks/use-structure-detail";
import { toast } from "@/stores/toast";
import { useWorkspace } from "@/stores/workspace";
import { Button } from "@/components/ui/button";
import { BrowseFilterBar } from "@/components/browse/browse-filter-bar";
import { BrowseClauseBar } from "@/components/browse/browse-clause-bar";
import { BrowseInsertDialog } from "@/components/browse/browse-insert-dialog";
import { BrowseQueryPanel } from "@/components/browse/browse-query-panel";
import { BrowseTableControls } from "@/components/browse/browse-table-controls";
import { BrowseToolbar } from "@/components/browse/browse-toolbar";
import { TableStructure } from "@/components/browse/table-structure";
import { ResultPane } from "@/components/results/result-pane";

interface BrowsePaneProps {
  tab: QueryTab;
  connection?: Connection;
}

export function BrowsePane({ tab, connection }: BrowsePaneProps) {
  const patchTab = useWorkspace((state) => state.patchTab);
  const [queryOpen, setQueryOpen] = useState(false);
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

  const removeRows = async (request: {
    keys: RowEditKey[][];
  }): Promise<RowDeleteOutcome> => {
    if (!connection || browse.kind !== "sql") {
      return { ok: false, code: "row_not_editable", message: "Row deletion is unavailable." };
    }

    try {
      const response = await api.deleteRows(connection.id, {
        database: browse.database,
        schema: browse.schema,
        table: browse.name,
        keys: request.keys,
      });

      // Deleting every row on a page would leave the offset past the end.
      const rowsOnPage = result?.rows?.length ?? 0;
      const offset =
        rowsOnPage > 0 && request.keys.length >= rowsOnPage && browse.offset > 0
          ? Math.max(0, browse.offset - tab.limit)
          : browse.offset;
      applyBrowseChange(tab, connection, { offset });
      return { ok: true, affectedRows: response.affectedRows };
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === "row_conflict") {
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

  const editing: RowEditing | undefined =
    editConfig && connection
      ? {
          ...editConfig,
          dialect: connection.type === "mysql" ? "mysql" : "postgres",
          save: saveCell,
          remove: removeRows,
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
    setQueryOpen(false);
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
  };

  const clearClause = () => {
    if (!connection) {
      return;
    }
    applyBrowseChange(tab, connection, { clause: undefined, offset: 0 });
    setQueryOpen(false);
  };

  const disableFilters = () => {
    if (!connection) {
      return;
    }
    const filters = browse.filters ?? [];
    if (!filters.some((filter) => filter.enabled !== false)) {
      return;
    }

    applyBrowseChange(tab, connection, {
      filters: filters.map((filter) => ({ ...filter, enabled: false })),
      filterMode: browse.filterMode,
      offset: 0,
    });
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

  const source: BrowseFilterSource =
    connection?.type === "mongodb"
      ? "mongodb"
      : connection?.type === "mysql"
        ? "mysql"
        : "postgres";
  const filterKey = JSON.stringify([browse.filters ?? [], browse.filterMode ?? "all"]);
  const activeFilterCount = activeFilters(browse.filters ?? []).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <BrowseToolbar
        key={tab.id}
        tab={tab}
        connection={connection}
        mode={mode}
        onModeChange={canInspect ? setMode : undefined}
        clauseActive={Boolean(browse.clause)}
      />
      {mode === "structure" ? (
        <TableStructure tab={tab} connection={connection} />
      ) : (
        <>
          {connection ? (
            browse.clause ? (
              <BrowseClauseBar
                clause={browse.clause}
                queryOpen={queryOpen}
                onEdit={() => setQueryOpen(true)}
                onClear={clearClause}
              />
            ) : columns.length > 0 ? (
              <BrowseFilterBar
                key={filterKey}
                columns={columns}
                initialFilters={browse.filters ?? []}
                initialMode={browse.filterMode ?? "all"}
                source={source}
                onApply={applyFilters}
                queryOpen={browse.kind === "sql" ? queryOpen : undefined}
                onToggleQuery={
                  browse.kind === "sql"
                    ? () => setQueryOpen((current) => !current)
                    : undefined
                }
              />
            ) : (
              <div className="shrink-0 border-b border-line bg-surface px-2 py-1.5 text-xs text-faint">
                Filters load with the first data page.
              </div>
            )
          ) : null}
          {queryOpen && browse.kind === "sql" ? (
            <BrowseQueryPanel
              tab={tab}
              connection={connection}
              onClose={() => setQueryOpen(false)}
            />
          ) : null}
          {activeFilterCount > 0 && result && result.rowCount === 0 ? (
            <div className="flex shrink-0 items-center gap-1.5 border-b border-line bg-surface px-2 py-1 text-2xs text-faint">
              <span>No rows match the current filters.</span>
              <Button size="xs" variant="ghost" onClick={disableFilters}>
                Disable filters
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
              toolbar={({ selectedRows, requestDelete }) => (
                <BrowseTableControls
                  tab={tab}
                  connection={connection}
                  canInsert={canInsert}
                  onNewRow={() => setInsertOpen(true)}
                  selectedCount={selectedRows.length}
                  canDelete={Boolean(editing?.remove)}
                  onDeleteSelected={requestDelete}
                />
              )}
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
