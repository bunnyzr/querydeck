import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { FileCode2, ListFilter, Plus, Trash2 } from "lucide-react";
import type { QueryColumn } from "@/api/types";
import type {
  BrowseFilter,
  BrowseFilterMode,
  BrowseFilterSource,
} from "@/lib/browse-filters";
import {
  activeFilters,
  appliedFilterValue,
  defaultFilterOperator,
  filterKindForType,
  filterNeedsValue,
  filterOperatorLabel,
  filterOperators,
  filterValueIsValid,
  normalizeFilter,
  reconcileFilter,
} from "@/lib/browse-filters";
import { buildFilterPreview } from "@/lib/browse";
import { newId } from "@/lib/id";
import { cn } from "@/lib/cn";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/tooltip";

interface BrowseFilterBarProps {
  columns: QueryColumn[];
  initialFilters: BrowseFilter[];
  initialMode: BrowseFilterMode;
  source: BrowseFilterSource;
  onApply: (filters: BrowseFilter[], mode: BrowseFilterMode) => void;
  queryOpen?: boolean;
  onToggleQuery?: () => void;
}

export function BrowseFilterBar({
  columns,
  initialFilters,
  initialMode,
  source,
  onApply,
  queryOpen,
  onToggleQuery,
}: BrowseFilterBarProps) {
  const [draftFilters, setDraftFilters] = useState<BrowseFilter[]>(() => {
    if (initialFilters.length > 0) {
      return initialFilters.map((filter) => normalizeFilter(filter, source));
    }
    return columns.length > 0 ? [newFilter(columns[0], source)] : [];
  });
  const [mode, setMode] = useState<BrowseFilterMode>(initialMode);
  const [dirty, setDirty] = useState(false);
  const pendingFocus = useRef<string | null>(null);
  const valueRefs = useRef(new Map<string, HTMLInputElement | HTMLSelectElement>());

  // Saved filters keep the metadata from when they were created, and the first
  // page can render from remembered column names before the response carries
  // types. Render through the live columns so a stale text predicate on a
  // numeric column becomes the right operator and input instead of a cast.
  const filters = reconcileFilters(draftFilters, columns, source);

  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) {
      return;
    }

    pendingFocus.current = null;
    const element = valueRefs.current.get(id);
    if (element) {
      element.focus();
      if (element instanceof HTMLInputElement) {
        element.select();
      }
    }
  }, [draftFilters]);

  const updateFilter = (id: string, patch: Partial<BrowseFilter>) => {
    setDraftFilters((current) =>
      current.map((filter) => (filter.id === id ? { ...filter, ...patch } : filter)),
    );
    setDirty(true);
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
      operator: defaultFilterOperator(kind, source),
      value: "",
    });
  };

  const removeFilter = (id: string) => {
    setDraftFilters((current) => current.filter((filter) => filter.id !== id));
    setDirty(true);
  };

  const addFilter = () => {
    if (columns.length === 0) {
      return;
    }

    const used = new Set(filters.map((filter) => filter.column));
    const column = columns.find((candidate) => !used.has(candidate.name)) ?? columns[0];
    const filter = newFilter(column, source);
    setDraftFilters((current) => [...current, filter]);
    pendingFocus.current = filter.id;
    setDirty(true);
  };

  const toggleEnabled = (filter: BrowseFilter) => {
    updateFilter(filter.id, { enabled: filter.enabled === false });
  };

  const disableAll = () => {
    setDraftFilters((current) => current.map((filter) => ({ ...filter, enabled: false })));
    setDirty(true);
  };

  const reset = () => {
    const initial =
      initialFilters.length > 0
        ? initialFilters.map((filter) => normalizeFilter(filter, source))
        : columns.length > 0
          ? [newFilter(columns[0], source)]
          : [];
    setDraftFilters(initial);
    pendingFocus.current = null;
    setMode(initialMode);
    setDirty(false);
  };

  const apply = () => {
    const next = filters.map((filter) => ({
      ...filter,
      value: appliedFilterValue(filter),
    }));
    onApply(next, mode);
    setDirty(false);

    // Applying no conditions clears the stored state, so the strip goes back
    // to its default empty row instead of leaving a blank list.
    if (next.length === 0 && columns.length > 0) {
      const filter = newFilter(columns[0], source);
      setDraftFilters([filter]);
      pendingFocus.current = filter.id;
    }
  };

  const showsError = (filter: BrowseFilter) =>
    filter.value.trim() !== "" && !filterValueIsValid(filter);
  const invalid = filters.some(
    (filter) => filter.enabled !== false && showsError(filter),
  );
  // A blank row is a draft, not an active condition.
  const activeCount = activeFilters(filters).length;
  const preview = buildFilterPreview(source, filters, mode);

  const handleValueKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (dirty && !invalid) {
        apply();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      reset();
    }
  };

  const registerValue = (id: string) => (element: HTMLInputElement | HTMLSelectElement | null) => {
    if (element) {
      valueRefs.current.set(id, element);
    } else {
      valueRefs.current.delete(id);
    }
  };

  return (
    <div
      id="browse-filters"
      className="shrink-0 border-b border-line bg-surface px-2 py-1.5"
    >
      <div className="flex flex-wrap items-center gap-1.5 pb-1.5">
        <ListFilter className="size-3.5 text-faint" aria-hidden="true" />
        <span className="text-xs font-medium text-fg">Filters</span>
        {activeCount > 0 ? <Badge tone="neutral">{activeCount}</Badge> : null}
        {activeCount > 1 ? (
          <label className="flex items-center gap-1 text-2xs text-faint">
            <span>Match</span>
            <Select
              aria-label="Filter match mode"
              className="h-6 w-[68px] px-1.5 text-xs"
              value={mode}
              onChange={(event) => {
                setMode(event.target.value as BrowseFilterMode);
                setDirty(true);
              }}
            >
              <option value="all">all</option>
              <option value="any">any</option>
            </Select>
          </label>
        ) : null}

        <div className="flex-1" />

        {onToggleQuery ? (
          <Tooltip label="View the generated SQL or write a custom clause">
            <Button
              size="xs"
              variant="ghost"
              icon={<FileCode2 className="size-3" aria-hidden="true" />}
              aria-expanded={queryOpen}
              className={cn(queryOpen && "text-accent")}
              onClick={onToggleQuery}
            >
              SQL
            </Button>
          </Tooltip>
        ) : null}
        {activeCount > 0 ? (
          <Button size="xs" variant="ghost" onClick={disableAll}>
            Disable all
          </Button>
        ) : null}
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
          variant="primary"
          disabled={!dirty || invalid}
          title={invalid ? "Fix invalid values first." : undefined}
          onClick={apply}
        >
          Apply
        </Button>
      </div>

      {filters.length === 0 ? (
        <p className="text-xs text-faint">No conditions.</p>
      ) : (
        <div className="scroll-thin max-h-40 space-y-1.5 overflow-y-auto pr-1">
          {filters.map((filter, index) => {
            const enabled = filter.enabled !== false;
            const options = filterOperators(filter.kind, source);
            const needsValue = filterNeedsValue(filter.operator);
            const timeOnly =
              /^time/i.test(filter.columnType) && !/timestamp/i.test(filter.columnType);
            const dateOnly =
              filter.kind === "date" &&
              !timeOnly &&
              !/time|timestamp/i.test(filter.columnType);
            const likeOperator =
              filter.operator === "like" ||
              filter.operator === "not_like" ||
              filter.operator === "ilike" ||
              filter.operator === "not_ilike";
            const placeholder = timeOnly
              ? "12:30:00"
              : dateOnly
                ? ""
                : filter.kind === "number"
                  ? "Number"
                  : likeOperator
                    ? "%value%"
                    : filter.kind === "date"
                      ? "2026-01-01 or ISO timestamp"
                      : "Value";

            return (
              <div
                key={filter.id}
                className={cn(
                  "flex flex-wrap items-center gap-1.5 rounded border border-line/70 bg-bg px-1.5 py-1",
                  !enabled && "opacity-60",
                )}
              >
                <input
                  type="checkbox"
                  aria-label={`Use filter ${index + 1}`}
                  checked={enabled}
                  onChange={() => toggleEnabled(filter)}
                  className="size-3.5 shrink-0"
                  style={{ accentColor: "var(--accent)" }}
                />
                <Select
                  aria-label={`Filter ${index + 1} column`}
                  className="h-7 w-[160px] px-1.5 font-mono text-xs"
                  value={filter.column}
                  onChange={(event) => changeColumn(filter, event.target.value)}
                >
                  {columns.some((column) => column.name === filter.column) ? null : (
                    <option value={filter.column}>{filter.column}</option>
                  )}
                  {columns.map((column) => (
                    <option key={column.name} value={column.name}>
                      {column.name}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label={`Filter ${index + 1} operator`}
                  className="h-7 w-[128px] px-1.5 text-xs"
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
                  {options.some((option) => option.value === filter.operator) ? null : (
                    <option value={filter.operator}>
                      {filterOperatorLabel(filter.operator)}
                    </option>
                  )}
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
                    ref={registerValue(filter.id)}
                    aria-label={`Filter ${index + 1} value`}
                    className="h-7 min-w-[140px] flex-1 px-1.5 text-xs"
                    value={filter.value}
                    onKeyDown={handleValueKeyDown}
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
                    ref={registerValue(filter.id)}
                    aria-label={`Filter ${index + 1} value`}
                    className="h-7 min-w-[140px] flex-1 px-1.5 font-mono text-xs placeholder:font-sans"
                    type={dateOnly ? "date" : undefined}
                    inputMode={filter.kind === "number" ? "decimal" : undefined}
                    placeholder={placeholder}
                    title={likeOperator ? "Use % and _ as SQL wildcards." : undefined}
                    value={filter.value}
                    onKeyDown={handleValueKeyDown}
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

      {preview ? (
        <div className="mt-1.5 flex items-baseline gap-1.5 overflow-hidden border-t border-line/60 pt-1.5">
          <span className="shrink-0 text-2xs font-semibold uppercase tracking-[0.08em] text-faint">
            {source === "mongodb" ? "Filter" : "WHERE"}
          </span>
          <code
            className="min-w-0 flex-1 truncate font-mono text-2xs text-muted"
            title={preview}
          >
            {preview}
          </code>
        </div>
      ) : null}
    </div>
  );
}

function reconcileFilters(
  filters: BrowseFilter[],
  columns: QueryColumn[],
  source: BrowseFilterSource,
): BrowseFilter[] {
  if (source === "mongodb") {
    return filters;
  }
  return filters.map((filter) => {
    const column = columns.find((candidate) => candidate.name === filter.column);
    return reconcileFilter(filter, column, source);
  });
}

function newFilter(column: QueryColumn, source: BrowseFilterSource): BrowseFilter {
  const kind = filterKindForType(column.type);
  return {
    id: newId(),
    enabled: true,
    column: column.name,
    columnType: column.type ?? "",
    kind,
    operator: defaultFilterOperator(kind, source),
    value: "",
  };
}
