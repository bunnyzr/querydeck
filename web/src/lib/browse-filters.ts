export type BrowseFilterKind = "text" | "number" | "date" | "boolean";

// The data source decides which operator vocabulary the filter rows offer.
// SQL sources speak in SQL operators; MongoDB keeps the substring helpers it
// can express with $regex.
export type BrowseFilterSource = "mysql" | "postgres" | "mongodb";

export type BrowseFilterOperator =
  | "equals"
  | "not_equals"
  | "like"
  | "not_like"
  | "ilike"
  | "not_ilike"
  | "contains"
  | "not_contains"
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
  // Conditions saved before the toggle existed have no flag and stay active.
  enabled?: boolean;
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

const EQUALITY: BrowseFilterOperatorOption[] = [
  { value: "equals", label: "=", needsValue: true },
  { value: "not_equals", label: "≠", needsValue: true },
];

const ORDERING: BrowseFilterOperatorOption[] = [
  { value: "greater_than", label: ">", needsValue: true },
  { value: "greater_or_equal", label: "≥", needsValue: true },
  { value: "less_than", label: "<", needsValue: true },
  { value: "less_or_equal", label: "≤", needsValue: true },
];

const NULL_OPERATORS: BrowseFilterOperatorOption[] = [
  { value: "is_null", label: "IS NULL", needsValue: false },
  { value: "is_not_null", label: "IS NOT NULL", needsValue: false },
];

const SQL_TEXT: BrowseFilterOperatorOption[] = [
  ...EQUALITY,
  { value: "like", label: "LIKE", needsValue: true },
  { value: "not_like", label: "NOT LIKE", needsValue: true },
];

const POSTGRES_TEXT: BrowseFilterOperatorOption[] = [
  ...SQL_TEXT,
  { value: "ilike", label: "ILIKE", needsValue: true },
  { value: "not_ilike", label: "NOT ILIKE", needsValue: true },
];

const MONGO_TEXT: BrowseFilterOperatorOption[] = [
  { value: "contains", label: "contains", needsValue: true },
  { value: "not_contains", label: "does not contain", needsValue: true },
  { value: "starts_with", label: "starts with", needsValue: true },
  { value: "ends_with", label: "ends with", needsValue: true },
  ...EQUALITY,
];

const OPERATOR_LABELS = new Map<BrowseFilterOperator, string>();
for (const option of [
  ...EQUALITY,
  ...ORDERING,
  ...NULL_OPERATORS,
  ...SQL_TEXT,
  ...POSTGRES_TEXT,
  ...MONGO_TEXT,
]) {
  OPERATOR_LABELS.set(option.value, option.label);
}

export function filterOperators(
  kind: BrowseFilterKind,
  source: BrowseFilterSource,
): BrowseFilterOperatorOption[] {
  switch (kind) {
    case "text":
      return source === "mongodb"
        ? [...MONGO_TEXT, ...NULL_OPERATORS]
        : [...(source === "postgres" ? POSTGRES_TEXT : SQL_TEXT), ...NULL_OPERATORS];
    case "number":
    case "date":
      return [...EQUALITY, ...ORDERING, ...NULL_OPERATORS];
    case "boolean":
      return [...EQUALITY, ...NULL_OPERATORS];
  }
}

export function defaultFilterOperator(
  kind: BrowseFilterKind,
  source: BrowseFilterSource,
): BrowseFilterOperator {
  return filterOperators(kind, source)[0].value;
}

export function filterNeedsValue(operator: BrowseFilterOperator): boolean {
  return operator !== "is_null" && operator !== "is_not_null";
}

export function filterOperatorLabel(operator: BrowseFilterOperator): string {
  return OPERATOR_LABELS.get(operator) ?? operator;
}

// Saved text filters used the old contains / starts_with / ends_with labels.
// Rewrite them to the equivalent LIKE pattern so the SQL operator menu can
// display them and so their meaning survives the switch.
export function normalizeFilter(
  filter: BrowseFilter,
  source: BrowseFilterSource,
): BrowseFilter {
  if (source === "mongodb" || filter.kind !== "text") {
    return filter;
  }

  const like = source === "postgres" ? "ilike" : "like";
  const notLike = source === "postgres" ? "not_ilike" : "not_like";
  const pattern = (value: string) => escapeLikeValue(value);

  switch (filter.operator) {
    case "contains":
      return { ...filter, operator: like, value: `%${pattern(filter.value)}%` };
    case "not_contains":
      return { ...filter, operator: notLike, value: `%${pattern(filter.value)}%` };
    case "starts_with":
      return { ...filter, operator: like, value: `${pattern(filter.value)}%` };
    case "ends_with":
      return { ...filter, operator: like, value: `%${pattern(filter.value)}` };
    default:
      return filter;
  }
}

// Backslash is the default LIKE escape character in MySQL and PostgreSQL.
function escapeLikeValue(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

// Saved filters keep the column metadata from when they were created. Refine
// them against the live column so a filter added before its type was known, or
// one saved by an older build, uses the right kind, value editor, and operator
// vocabulary. The value is kept: if it no longer fits the kind, validation
// reports it instead of discarding what the user typed.
export function reconcileFilter(
  filter: BrowseFilter,
  column: { type?: string } | undefined,
  source: BrowseFilterSource,
): BrowseFilter {
  if (source === "mongodb" || !column?.type) {
    return filter;
  }

  const columnType = column.type;
  const kind = filterKindForType(columnType);
  if (filter.kind === kind && filter.columnType === columnType) {
    return filter;
  }

  const operator = filterOperators(kind, source).some(
    (option) => option.value === filter.operator,
  )
    ? filter.operator
    : defaultFilterOperator(kind, source);
  return { ...filter, columnType, kind, operator };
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

// appliedFilterValue prepares a draft value for the query. Numeric and temporal
// values tolerate surrounding whitespace; text and pattern values are sent
// exactly as typed, because spaces can be part of what the user wants to match.
export function appliedFilterValue(filter: BrowseFilter): string {
  if (!filterNeedsValue(filter.operator)) {
    return "";
  }
  if (filter.kind === "number" || filter.kind === "date" || filter.kind === "boolean") {
    return filter.value.trim();
  }
  return filter.value;
}

// activeFilters are the conditions that produce a predicate: enabled rows with
// a value the operator can use. Blank draft rows and unchecked rows stay in the
// editor but do not reach the query.
export function activeFilters(filters: BrowseFilter[]): BrowseFilter[] {
  return filters.filter(
    (filter) => filter.enabled !== false && filterValueIsValid(filter),
  );
}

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

export function isNumericValue(value: string): boolean {
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim());
}

const DATE_FILTER = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_FILTER = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;
const DATETIME_FILTER =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i;

// Date filter values are pasted into a SQL literal, so they must be valid
// calendar/clock values rather than anything Date.parse happens to accept.
// Date.parse("1") is a valid timestamp in JavaScript, but the database rejects
// the resulting literal, which used to surface as a failed query.
function isDateValue(columnType: string, value: string): boolean {
  const normalized = columnType.toLowerCase();
  const timeOnly = normalized.startsWith("time") && !normalized.includes("timestamp");

  if (timeOnly) {
    const match = TIME_FILTER.exec(value);
    return Boolean(
      match && validClock(match[1], match[2], match[3] ?? "00"),
    );
  }

  const dateOnly = DATE_FILTER.exec(value);
  if (dateOnly) {
    return validDate(dateOnly[1], dateOnly[2], dateOnly[3]);
  }

  // A bare date column only accepts a calendar date; timestamp columns also
  // accept SQL-style and ISO 8601 date-times, with an optional explicit zone.
  // Unknown metadata accepts both, since the source may omit the type.
  const allowsDateTime =
    normalized === "" ||
    normalized.includes("time") ||
    normalized.includes("timestamp");
  if (!allowsDateTime) {
    return false;
  }

  const match = DATETIME_FILTER.exec(value);
  if (!match) {
    return false;
  }
  if (
    !validDate(match[1], match[2], match[3]) ||
    !validClock(match[4], match[5], match[6] ?? "00")
  ) {
    return false;
  }

  const zone = match[8];
  if (zone && zone.toUpperCase() !== "Z") {
    const digits = zone.slice(1).replace(":", "");
    const hours = Number(digits.slice(0, 2));
    const minutes = Number(digits.slice(2));
    if (hours > 23 || minutes > 59) {
      return false;
    }
  }

  return true;
}

function validDate(year: string, month: string, day: string): boolean {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
}

function validClock(hours: string, minutes: string, seconds: string): boolean {
  return (
    Number(hours) >= 0 &&
    Number(hours) <= 23 &&
    Number(minutes) >= 0 &&
    Number(minutes) <= 59 &&
    Number(seconds) >= 0 &&
    Number(seconds) <= 59
  );
}
