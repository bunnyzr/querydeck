import { useState } from "react";
import { ListFilter, Plus, Trash2 } from "lucide-react";
import type { QueryColumn } from "@/api/types";
import type { BrowseFilter, BrowseFilterMode } from "@/lib/browse-filters";
import {
  defaultFilterOperator,
  filterKindForType,
  filterNeedsValue,
  filterOperators,
  filterValueIsValid,
} from "@/lib/browse-filters";
import { newId } from "@/lib/id";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";

interface BrowseFilterBarProps {
  columns: QueryColumn[];
  initialFilters: BrowseFilter[];
  initialMode: BrowseFilterMode;
  onApply: (filters: BrowseFilter[], mode: BrowseFilterMode) => void;
  onClose: () => void;
}

export function BrowseFilterBar({
  columns,
  initialFilters,
  initialMode,
  onApply,
  onClose,
}: BrowseFilterBarProps) {
  const [filters, setFilters] = useState<BrowseFilter[]>(() =>
    initialFilters.map((filter) => ({ ...filter })),
  );
  const [mode, setMode] = useState<BrowseFilterMode>(initialMode);

  const updateFilter = (id: string, patch: Partial<BrowseFilter>) => {
    setFilters((current) =>
      current.map((filter) => (filter.id === id ? { ...filter, ...patch } : filter)),
    );
  };

  const changeColumn = (filter: BrowseFilter, columnName: string) => {
    const column = columns.find((candidate) => candidate.name === columnName);
    if (!column) {
      return;
    }

    const kind = filterKindForType(column.type);
    updateFilter(filter.id, {
      column: column.name,
      columnType: column.type ?? "",
      kind,
      operator: defaultFilterOperator(kind),
      value: "",
    });
  };

  const removeFilter = (id: string) => {
    setFilters((current) => current.filter((filter) => filter.id !== id));
  };

  const addFilter = () => {
    const used = new Set(filters.map((filter) => filter.column));
    const nextColumn =
      columns.find((column) => !used.has(column.name)) ?? columns[0];
    if (nextColumn) {
      setFilters((current) => [...current, newFilter(nextColumn)]);
    }
  };

  const apply = () => {
    const cleaned = filters.map((filter) => ({
      ...filter,
      value: filterNeedsValue(filter.operator) ? filter.value.trim() : "",
    }));
    onApply(cleaned, mode);
  };

  const invalid = filters.some((filter) => !filterValueIsValid(filter));
  // A condition that has not been filled in yet is incomplete, not wrong. Only
  // flag values the user actually typed so a fresh condition has no error.
  const showsError = (filter: BrowseFilter) =>
    filter.value.trim() !== "" && !filterValueIsValid(filter);

  return (
    <div
      id="browse-filters"
      className="shrink-0 border-b border-line bg-surface px-2 py-2"
    >
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <ListFilter className="size-3.5 text-faint" aria-hidden="true" />
        <span className="text-xs font-medium text-fg">Filters</span>
        <label className="ml-1 flex items-center gap-1 text-2xs text-faint">
          <span>Match</span>
          <Select
            aria-label="Filter match mode"
            className="h-6 w-[72px] px-1.5 text-xs"
            value={mode}
            onChange={(event) => setMode(event.target.value as BrowseFilterMode)}
          >
            <option value="all">all</option>
            <option value="any">any</option>
          </Select>
        </label>
        {filters.length > 0 ? <Badge tone="neutral">{filters.length}</Badge> : null}

        <div className="flex-1" />

        <Button
          size="xs"
          variant="ghost"
          icon={<Plus className="size-3" aria-hidden="true" />}
          disabled={columns.length === 0}
          onClick={addFilter}
        >
          Add condition
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={filters.length === 0}
          onClick={() => setFilters([])}
        >
          Clear
        </Button>
        <Button size="xs" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          size="xs"
          variant="primary"
          disabled={invalid || columns.length === 0}
          title={invalid ? "Fill in or remove incomplete conditions." : undefined}
          onClick={apply}
        >
          Apply
        </Button>
      </div>

      {columns.length === 0 ? (
        <p className="text-xs text-faint">
          Load a data page before adding filters.
        </p>
      ) : filters.length === 0 ? (
        <p className="text-xs text-faint">
          No conditions. Add a condition or apply to clear the current filters.
        </p>
      ) : (
        <div className="scroll-thin max-h-40 space-y-1.5 overflow-y-auto pr-1">
          {filters.map((filter, index) => {
            const options = filterOperators(filter.kind);
            const needsValue = filterNeedsValue(filter.operator);
            return (
              <div
                key={filter.id}
                className="flex flex-wrap items-center gap-1.5 rounded border border-line/70 bg-bg px-1.5 py-1"
              >
                <Select
                  aria-label={`Filter ${index + 1} column`}
                  className="h-7 w-[160px] px-1.5 font-mono text-xs"
                  value={filter.column}
                  onChange={(event) => changeColumn(filter, event.target.value)}
                >
                  {columns.map((column) => (
                    <option key={column.name} value={column.name}>
                      {column.name}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label={`Filter ${index + 1} operator`}
                  className="h-7 w-[130px] px-1.5 text-xs"
                  value={filter.operator}
                  onChange={(event) =>
                    updateFilter(filter.id, {
                      operator: event.target.value as BrowseFilter["operator"],
                      value: filterNeedsValue(
                        event.target.value as BrowseFilter["operator"],
                      )
                        ? filter.value
                        : "",
                    })
                  }
                >
                  {options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
                {!needsValue ? (
                  <span className="h-7 flex-1 px-1.5 text-xs leading-7 text-faint">
                    No value
                  </span>
                ) : filter.kind === "boolean" ? (
                  <Select
                    aria-label={`Filter ${index + 1} value`}
                    className="h-7 min-w-[140px] flex-1 px-1.5 text-xs"
                    value={filter.value}
                    onChange={(event) =>
                      updateFilter(filter.id, { value: event.target.value })
                    }
                  >
                    <option value="">Choose…</option>
                    <option value="true">true</option>
                    <option value="false">false</option>
                  </Select>
                ) : (
                  <Input
                    aria-label={`Filter ${index + 1} value`}
                    className="h-7 min-w-[140px] flex-1 px-1.5 font-mono text-xs"
                    value={filter.value}
                    inputMode={filter.kind === "number" ? "decimal" : undefined}
                    placeholder={
                      filter.kind === "number"
                        ? "Number"
                        : filter.kind === "date"
                          ? "2026-01-01 or ISO timestamp"
                          : "Value"
                    }
                    onChange={(event) =>
                      updateFilter(filter.id, { value: event.target.value })
                    }
                  />
                )}
                <IconButton
                  label={`Remove filter ${index + 1}`}
                  size="xs"
                  onClick={() => removeFilter(filter.id)}
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                </IconButton>
                {showsError(filter) ? (
                  <span className="w-full text-2xs text-danger">
                    Enter a valid value for {filter.column}.
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function newFilter(column: QueryColumn): BrowseFilter {
  const kind = filterKindForType(column.type);
  return {
    id: newId(),
    column: column.name,
    columnType: column.type ?? "",
    kind,
    operator: defaultFilterOperator(kind),
    value: "",
  };
}
