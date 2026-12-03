export type BrowseFilterKind = "text" | "number" | "date" | "boolean";

export type BrowseFilterOperator =
  | "contains"
  | "not_contains"
  | "equals"
  | "not_equals"
  | "starts_with"
  | "ends_with"
  | "greater_than"
  | "greater_or_equal"
  | "less_than"
  | "less_or_equal"
  | "is_null"
  | "is_not_null";

export type BrowseFilterMode = "all" | "any";

export interface BrowseFilter {
  id: string;
  column: string;
  columnType: string;
  kind: BrowseFilterKind;
  operator: BrowseFilterOperator;
  value: string;
}

export interface BrowseFilterOperatorOption {
  value: BrowseFilterOperator;
  label: string;
  needsValue: boolean;
}

const NULL_OPERATORS: BrowseFilterOperatorOption[] = [
  { value: "is_null", label: "is null", needsValue: false },
  { value: "is_not_null", label: "is not null", needsValue: false },
];

export const BROWSE_FILTER_OPERATORS: Record<
  BrowseFilterKind,
  BrowseFilterOperatorOption[]
> = {
  text: [
    { value: "contains", label: "contains", needsValue: true },
    { value: "not_contains", label: "does not contain", needsValue: true },
    { value: "equals", label: "=", needsValue: true },
    { value: "not_equals", label: "≠", needsValue: true },
    { value: "starts_with", label: "starts with", needsValue: true },
    { value: "ends_with", label: "ends with", needsValue: true },
    ...NULL_OPERATORS,
  ],
  number: [
    { value: "equals", label: "=", needsValue: true },
    { value: "not_equals", label: "≠", needsValue: true },
    { value: "greater_than", label: ">", needsValue: true },
    { value: "greater_or_equal", label: "≥", needsValue: true },
    { value: "less_than", label: "<", needsValue: true },
    { value: "less_or_equal", label: "≤", needsValue: true },
    ...NULL_OPERATORS,
  ],
  date: [
    { value: "equals", label: "=", needsValue: true },
    { value: "not_equals", label: "≠", needsValue: true },
    { value: "greater_than", label: "after", needsValue: true },
    { value: "greater_or_equal", label: "on or after", needsValue: true },
    { value: "less_than", label: "before", needsValue: true },
    { value: "less_or_equal", label: "on or before", needsValue: true },
    ...NULL_OPERATORS,
  ],
  boolean: [
    { value: "equals", label: "is", needsValue: true },
    { value: "not_equals", label: "is not", needsValue: true },
    ...NULL_OPERATORS,
  ],
};

export function filterKindForType(type: string | undefined): BrowseFilterKind {
  const normalized = (type ?? "").toLowerCase();
  if (!normalized) {
    return "text";
  }
  // PostgreSQL names array types with a leading underscore ("_int4"); they need
  // the text comparison path, not the numeric one.
  if (
    normalized.includes("[]") ||
    normalized.startsWith("_") ||
    /\b(array|json|object|map)\b/.test(normalized)
  ) {
    return "text";
  }
  if (normalized.includes("bool")) {
    return "boolean";
  }
  if (
    normalized.includes("date") ||
    normalized.includes("time") ||
    normalized.includes("timestamp")
  ) {
    return "date";
  }
  if (normalized.includes("interval")) {
    return "text";
  }
  if (
    /(^|[^a-z])(bigint|int|integer|mediumint|smallint|tinyint|int2|int4|int8|serial|bigserial|numeric|decimal|float|double|real|money|number)([^a-z]|$)/.test(
      normalized,
    )
  ) {
    return "number";
  }
  return "text";
}

export function filterOperators(
  kind: BrowseFilterKind,
): BrowseFilterOperatorOption[] {
  return BROWSE_FILTER_OPERATORS[kind];
}

export function defaultFilterOperator(kind: BrowseFilterKind): BrowseFilterOperator {
  return BROWSE_FILTER_OPERATORS[kind][0].value;
}

export function filterNeedsValue(operator: BrowseFilterOperator): boolean {
  return operator !== "is_null" && operator !== "is_not_null";
}

export function filterOperatorLabel(
  kind: BrowseFilterKind,
  operator: BrowseFilterOperator,
): string {
  return (
    BROWSE_FILTER_OPERATORS[kind].find((option) => option.value === operator)?.label ??
    operator
  );
}

export function filterValueIsValid(filter: BrowseFilter): boolean {
  if (!filter.column) {
    return false;
  }
  if (!filterNeedsValue(filter.operator)) {
    return true;
  }

  const value = filter.value.trim();
  if (!value) {
    return false;
  }

  if (filter.kind === "number") {
    return isNumericValue(value);
  }
  if (filter.kind === "date") {
    return isDateValue(filter.columnType, value);
  }
  if (filter.kind === "boolean") {
    return value === "true" || value === "false";
  }

  return true;
}

export function isNumericValue(value: string): boolean {
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim());
}

function isDateValue(columnType: string, value: string): boolean {
  const normalized = columnType.toLowerCase();
  if (normalized.startsWith("time") && !normalized.includes("timestamp")) {
    return /^\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value);
  }
  return !Number.isNaN(Date.parse(value));
}
