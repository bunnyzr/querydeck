import type { Connection, QueryColumn, SchemaNode } from "@/api/types";
import type {
  BrowseFilter,
  BrowseFilterMode,
  BrowseFilterOperator,
  BrowseFilterSource,
} from "@/lib/browse-filters";
import {
  activeFilters,
  filterNeedsValue,
  filterValueIsValid,
  isNumericValue,
} from "./browse-filters.ts";
import type { EditorView } from "@/lib/query";
import { nodeDatabase, nodeSchema, quoteIdentifier } from "./schema.ts";

export interface BrowseSort {
  column: string;
  direction: "asc" | "desc";
}

export type BrowseMode = "data" | "structure";

export interface BrowseState {
  kind: "sql" | "mongo";
  name: string;
  path: string;
  database?: string;
  schema?: string;
  offset: number;
  mode?: BrowseMode;
  search?: string;
  sort?: BrowseSort;
  filters?: BrowseFilter[];
  filterMode?: BrowseFilterMode;
  // Free-form SQL between the FROM clause and the pagination. It replaces the
  // search, filters, and sort; the UI keeps the two modes exclusive.
  clause?: string;
  // Display-only state. The query still selects every column so that hiding a
  // column never changes search, filter, or sort semantics.
  hidden?: string[];
  // Columns seen in the last loaded page. Search and filters use this list to
  // build predicates without a second schema request.
  columns?: string[];
}

export function supportsNodeBrowse(connection: Connection, node: SchemaNode): boolean {
  switch (connection.type) {
    case "mysql":
    case "postgres":
      return node.kind === "table" || node.kind === "view";
    case "mongodb":
      return node.kind === "collection";
    default:
      return false;
  }
}

export function createBrowseState(
  connection: Connection,
  node: SchemaNode,
): BrowseState | null {
  if (!supportsNodeBrowse(connection, node)) {
    return null;
  }

  if (connection.type === "mongodb") {
    return {
      kind: "mongo",
      name: node.name,
      path: nodeObjectPath(connection, node),
      database: nodeDatabase(connection, node),
      offset: 0,
    };
  }

  if (connection.type === "mysql") {
    return {
      kind: "sql",
      name: node.name,
      path: nodeObjectPath(connection, node),
      database: nodeDatabase(connection, node),
      offset: 0,
    };
  }

  return {
    kind: "sql",
    name: node.name,
    path: nodeObjectPath(connection, node),
    schema: nodeSchema(node),
    offset: 0,
  };
}

// Mongo collection nodes have no path token on the wire. The browse tab and
// the query tab still need a stable object identity to reuse each other instead
// of appending a duplicate tab on every click.
export function nodeObjectPath(connection: Connection, node: SchemaNode): string {
  if (node.path) {
    return node.path;
  }
  if (connection.type === "mongodb") {
    return mongoObjectPath(nodeDatabase(connection, node), node.name);
  }
  return "";
}

// browseObjectPath covers tabs saved before Mongo collections received a
// synthetic path.
export function browseObjectPath(browse: BrowseState): string | undefined {
  if (browse.path) {
    return browse.path;
  }
  if (browse.kind === "mongo") {
    return mongoObjectPath(browse.database, browse.name);
  }
  return undefined;
}

function mongoObjectPath(database: string | undefined, name: string): string {
  return `mongo:${database ?? ""}.${name}`;
}

export function browseLocation(connection: Connection, browse: BrowseState): string {
  if (browse.kind === "mongo") {
    return browse.database || connection.database || "admin";
  }

  if (connection.type === "mysql") {
    return browse.database || connection.database;
  }

  return browse.schema || "public";
}

export function browseColumnNames(
  columns: ReadonlyArray<Pick<QueryColumn, "name">> | undefined,
): string[] {
  if (!columns?.length) {
    return [];
  }

  const seen = new Set<string>();
  const names: string[] = [];
  for (const column of columns) {
    const name = column.name.trim();
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    names.push(name);
  }
  return names;
}

export function buildBrowseView(
  connection: Connection,
  browse: BrowseState,
  limit: number,
  offset: number,
): EditorView {
  const pageSize = Math.max(1, Math.trunc(limit) || 100);
  const pageOffset = Math.max(0, Math.trunc(offset) || 0);
  const search = browse.search?.trim() ?? "";
  const columns = browse.columns ?? [];
  const filters = activeFilters(browse.filters ?? []);
  const filterMode = browse.filterMode ?? "all";

  if (browse.kind === "mongo") {
    const filter = mongoFilter(search, columns, filters, filterMode);
    const command: Record<string, unknown> = {
      find: browse.name,
      filter,
    };

    if (browse.sort) {
      command.sort = { [browse.sort.column]: browse.sort.direction === "asc" ? 1 : -1 };
    }

    command.skip = pageOffset;
    command.limit = pageSize;

    return {
      kind: "mongo",
      database: browse.database || connection.database || "admin",
      command: JSON.stringify(command, null, 2),
    };
  }

  const source = connection.type === "mysql" ? "mysql" : "postgres";
  const qualified =
    source === "mysql"
      ? browse.database
        ? `${quoteIdentifier(browse.database, "mysql")}.${quoteIdentifier(browse.name, "mysql")}`
        : quoteIdentifier(browse.name, "mysql")
      : `${quoteIdentifier(browse.schema || "public", "postgres")}.${quoteIdentifier(browse.name, "postgres")}`;
  const rawClause = browse.clause?.trim() ?? "";
  const clauseAnalysis = rawClause ? analyzeClause(rawClause, source) : null;
  // Trailing comments would otherwise swallow the appended pagination.
  const clause = clauseAnalysis
    ? rawClause.slice(0, clauseAnalysis.contentEnd).replace(/;+\s*$/, "").trim()
    : "";

  if (clause && clauseAnalysis) {
    const statement = `SELECT *\nFROM ${qualified}\n${clause}`;
    if (clauseAnalysis.hasPagination) {
      return { kind: "sql", sql: `${statement};` };
    }

    return {
      kind: "sql",
      sql: `${statement}\nLIMIT ${pageSize} OFFSET ${pageOffset};`,
    };
  }

  const searchCondition =
    search && columns.length > 0 ? sqlSearchCondition(source, search, columns) : "";
  const filterCondition = sqlFilterGroup(source, filters, filterMode);
  const where = [searchCondition, filterCondition].filter(Boolean).join(" AND ");
  const sort = browse.sort
    ? `\nORDER BY ${quoteIdentifier(browse.sort.column, source)} ${browse.sort.direction.toUpperCase()}`
    : "";

  return {
    kind: "sql",
    sql: `SELECT *\nFROM ${qualified}${where ? `\nWHERE ${where}` : ""}${sort}
LIMIT ${pageSize} OFFSET ${pageOffset};`,
  };
}

export interface ClauseAnalysis {
  // The clause sets its own LIMIT/OFFSET/FETCH, so the browser must not append
  // pagination and the page controls do not apply.
  hasPagination: boolean;
  // A top-level statement separator with content after it. The browse clause is
  // a fragment, not a script.
  hasMultipleStatements: boolean;
  // Offset just past the last token that is neither whitespace nor a comment.
  contentEnd: number;
}

// analyzeClause is a lexical scan: it never interprets SQL, it only needs to
// ignore keywords, quotes, and separators that are inside strings or comments.
export function analyzeClause(
  clause: string,
  source: "mysql" | "postgres",
): ClauseAnalysis {
  let depth = 0;
  let hasPagination = false;
  let sawStatementEnd = false;
  let contentAfterEnd = false;
  let contentEnd = 0;
  let index = 0;

  const markContent = () => {
    if (sawStatementEnd) {
      contentAfterEnd = true;
    }
  };

  while (index < clause.length) {
    const char = clause[index];
    const next = clause[index + 1];

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (char === "'" || char === '"' || (char === "`" && source === "mysql")) {
      markContent();
      index = skipQuoted(
        clause,
        index,
        char,
        backslashEscapes(source, clause, index, char),
      );
      contentEnd = index;
      continue;
    }

    if (source === "postgres" && char === "$") {
      const tag = dollarTagAt(clause, index);
      if (tag) {
        markContent();
        const close = clause.indexOf(tag, index + tag.length);
        index = close < 0 ? clause.length : close + tag.length;
        contentEnd = index;
        continue;
      }
    }

    if (char === "-" && next === "-" && (source !== "mysql" || mysqlDashComment(clause, index))) {
      index = skipLineComment(clause, index + 2);
      continue;
    }

    if (source === "mysql" && char === "#") {
      index = skipLineComment(clause, index + 1);
      continue;
    }

    if (char === "/" && next === "*") {
      index = skipBlockComment(clause, index + 2);
      continue;
    }

    if (char === "(") {
      depth += 1;
      markContent();
      index += 1;
      contentEnd = index;
      continue;
    }

    if (char === ")") {
      depth = Math.max(0, depth - 1);
      markContent();
      index += 1;
      contentEnd = index;
      continue;
    }

    if (char === ";") {
      if (depth === 0) {
        sawStatementEnd = true;
      }
      index += 1;
      contentEnd = index;
      continue;
    }

    if (/[A-Za-z_]/.test(char)) {
      markContent();
      let end = index + 1;
      while (end < clause.length && /[A-Za-z0-9_$]/.test(clause[end])) {
        end += 1;
      }

      const word = clause.slice(index, end).toUpperCase();
      if (depth === 0 && (word === "LIMIT" || word === "OFFSET" || word === "FETCH")) {
        hasPagination = true;
      }

      index = end;
      contentEnd = end;
      continue;
    }

    markContent();
    index += 1;
    contentEnd = index;
  }

  return { hasPagination, hasMultipleStatements: contentAfterEnd, contentEnd };
}

// MySQL treats a backslash as an escape inside any quoted token. PostgreSQL
// only does so in escape strings (E'...' and U&'...'); standard strings keep
// backslashes literally, so the quote after one still closes the literal.
function backslashEscapes(
  source: "mysql" | "postgres",
  text: string,
  index: number,
  quote: string,
): boolean {
  if (source === "mysql") {
    return true;
  }
  if (quote !== "'" || index === 0) {
    return false;
  }

  const prefix = text[index - 1];
  if (prefix === "E" || prefix === "e") {
    return index === 1 || !/[A-Za-z0-9_$]/.test(text[index - 2]);
  }
  if (
    index >= 2 &&
    prefix === "&" &&
    (text[index - 2] === "U" || text[index - 2] === "u")
  ) {
    return index === 2 || !/[A-Za-z0-9_$]/.test(text[index - 3]);
  }

  return false;
}

// MySQL only starts a "--" comment when the dashes are followed by whitespace
// or a control character; "1--2" is arithmetic.
function mysqlDashComment(text: string, index: number): boolean {
  if (index + 2 >= text.length) {
    return true;
  }
  const next = text.charCodeAt(index + 2);
  return next <= 0x20 || next === 0x7f;
}

function skipQuoted(text: string, start: number, quote: string, backslashEscapes: boolean): number {
  let index = start + 1;
  while (index < text.length) {
    if (backslashEscapes && text[index] === "\\") {
      index += 2;
      continue;
    }
    if (text[index] === quote) {
      if (text[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return text.length;
}

function dollarTagAt(text: string, index: number): string | null {
  if (index > 0 && /[\p{L}\p{N}_$]/u.test(text[index - 1])) {
    return null;
  }

  const match = /^\$([^\s$]*)\$/.exec(text.slice(index));
  return match ? match[0] : null;
}

function skipLineComment(text: string, start: number): number {
  let index = start;
  while (index < text.length && text[index] !== "\n") {
    index += 1;
  }
  return index;
}

function skipBlockComment(text: string, start: number): number {
  let index = start;
  let depth = 1;

  while (index < text.length && depth > 0) {
    if (text[index] === "/" && text[index + 1] === "*") {
      depth += 1;
      index += 2;
      continue;
    }
    if (text[index] === "*" && text[index + 1] === "/") {
      depth -= 1;
      index += 2;
      continue;
    }
    index += 1;
  }

  return index;
}

function sqlSearchCondition(
  source: "mysql" | "postgres",
  search: string,
  columns: string[],
): string {
  const pattern = sqlTextLiteral(source, `%${sqlLikePattern(search)}%`);
  const operator = source === "mysql" ? "LIKE" : "ILIKE";
  const matches = columns.map((column) => {
    const identifier = quoteIdentifier(column, source);
    // PostgreSQL needs an explicit text cast before matching non-text columns;
    // MySQL converts them implicitly.
    const target = source === "mysql" ? identifier : `CAST(${identifier} AS TEXT)`;
    return `${target} ${operator} ${pattern} ESCAPE '#'`;
  });

  return `(${matches.join(" OR ")})`;
}

export function buildFilterPreview(
  source: BrowseFilterSource,
  filters: BrowseFilter[],
  mode: BrowseFilterMode,
): string {
  const usable = activeFilters(filters);
  if (usable.length === 0) {
    return "";
  }

  if (source === "mongodb") {
    const filter = mongoFilter("", [], usable, mode);
    return Object.keys(filter).length > 0 ? JSON.stringify(filter) : "";
  }

  return sqlFilterGroup(source, usable, mode);
}

function sqlFilterGroup(
  source: "mysql" | "postgres",
  filters: BrowseFilter[],
  mode: BrowseFilterMode,
): string {
  if (filters.length === 0) {
    return "";
  }

  const conditions = filters
    .map((filter) => sqlFilterCondition(source, filter))
    .filter(Boolean);
  if (conditions.length === 0) {
    return "";
  }

  return `(${conditions.join(mode === "any" ? " OR " : " AND ")})`;
}

function sqlFilterCondition(
  source: "mysql" | "postgres",
  filter: BrowseFilter,
): string {
  const identifier = quoteIdentifier(filter.column, source);
  if (filter.operator === "is_null") {
    return `${identifier} IS NULL`;
  }
  if (filter.operator === "is_not_null") {
    return `${identifier} IS NOT NULL`;
  }
  if (!filterNeedsValue(filter.operator) || !filterValueIsValid(filter)) {
    return "";
  }

  if (filter.kind === "text") {
    return sqlTextFilter(source, identifier, filter);
  }

  if (filter.kind === "number") {
    if (!isNumericValue(filter.value)) {
      return "";
    }
    const comparison = sqlComparison(filter.operator);
    return comparison ? `${identifier} ${comparison} ${filter.value.trim()}` : "";
  }

  if (filter.kind === "date") {
    const comparison = sqlComparison(filter.operator);
    if (!comparison) {
      return "";
    }
    return `${identifier} ${comparison} ${sqlTextLiteral(source, filter.value.trim())}`;
  }

  const boolean = booleanLiteral(filter.value);
  const comparison = sqlComparison(filter.operator);
  if (!boolean || !comparison) {
    return "";
  }
  return `${identifier} ${comparison} ${boolean}`;
}

function sqlTextFilter(
  source: "mysql" | "postgres",
  identifier: string,
  filter: BrowseFilter,
): string {
  // Equality and ordering compare scalar columns directly so the database can
  // use the index. Pattern operators need a text expression, which most
  // non-string storage types (JSON, arrays, uuid, …) do not provide.
  const textColumn =
    needsTextCast(filter.columnType) ||
    (isPatternOperator(filter.operator) && !isTextColumnType(filter.columnType))
      ? source === "mysql"
        ? `CAST(${identifier} AS CHAR)`
        : `CAST(${identifier} AS TEXT)`
      : identifier;
  const like = source === "mysql" ? "LIKE" : "ILIKE";

  switch (filter.operator) {
    case "like":
    case "not_like": {
      const operator = filter.operator === "like" ? "LIKE" : "NOT LIKE";
      // The value is a SQL pattern; % and _ keep their wildcard meaning.
      return `${textColumn} ${operator} ${sqlTextLiteral(source, filter.value)}`;
    }
    case "ilike":
    case "not_ilike": {
      // MySQL has no ILIKE; its LIKE already follows the collation.
      const operator = source === "mysql" ? "LIKE" : "ILIKE";
      return `${textColumn} ${
        filter.operator === "ilike" ? operator : `NOT ${operator}`
      } ${sqlTextLiteral(source, filter.value)}`;
    }
    case "contains":
    case "not_contains": {
      const pattern = sqlTextLiteral(source, `%${sqlLikePattern(filter.value)}%`);
      return `${textColumn} ${filter.operator === "contains" ? like : `NOT ${like}`} ${pattern} ESCAPE '#'`;
    }
    case "starts_with":
      return `${textColumn} ${like} ${sqlTextLiteral(source, `${sqlLikePattern(filter.value)}%`)} ESCAPE '#'`;
    case "ends_with":
      return `${textColumn} ${like} ${sqlTextLiteral(source, `%${sqlLikePattern(filter.value)}`)} ESCAPE '#'`;
    case "equals":
    case "not_equals": {
      const comparison = filter.operator === "equals" ? "=" : "<>";
      return `${textColumn} ${comparison} ${sqlTextLiteral(source, filter.value)}`;
    }
    default:
      return "";
  }
}

// needsTextCast reports storage types that cannot compare with a text
// expression at all (JSON, arrays, bytea, …). Pattern operators additionally
// cast scalar types without LIKE support; see sqlTextFilter.
function needsTextCast(type: string): boolean {
  const base = baseColumnType(type);
  if (!base) {
    return false;
  }
  if (base.endsWith("[]") || base.startsWith("_")) {
    return true;
  }
  switch (base) {
    case "json":
    case "jsonb":
    case "bytea":
    case "xml":
    case "tsvector":
    case "tsquery":
    case "hstore":
      return true;
    default:
      return false;
  }
}

function isPatternOperator(operator: BrowseFilterOperator): boolean {
  switch (operator) {
    case "like":
    case "not_like":
    case "ilike":
    case "not_ilike":
    case "contains":
    case "not_contains":
    case "starts_with":
    case "ends_with":
      return true;
    default:
      return false;
  }
}

// isTextColumnType reports type names with native LIKE support. Pattern
// filters cast everything else, because PostgreSQL has no LIKE operator for
// uuid, inet, interval, or JSON, and an unknown type is safer to cast than to
// fail at execution time.
function isTextColumnType(type: string): boolean {
  const base = baseColumnType(type);
  if (base.endsWith("text")) {
    return true;
  }
  switch (base) {
    case "char":
    case "bpchar":
    case "character":
    case "character varying":
    case "varchar":
    case "nvarchar":
    case "nchar":
    case "name":
    case "citext":
    case "enum":
    case "set":
      return true;
    default:
      return false;
  }
}

function baseColumnType(type: string): string {
  const normalized = type.trim().toLowerCase();
  const open = normalized.indexOf("(");
  return (open >= 0 ? normalized.slice(0, open) : normalized)
    .replace(/\s+(unsigned|zerofill)\b.*$/, "")
    .replace(/\s+(with|without) time zone$/, "")
    .trim();
}

function sqlComparison(operator: BrowseFilterOperator): string {
  switch (operator) {
    case "equals":
      return "=";
    case "not_equals":
      return "<>";
    case "greater_than":
      return ">";
    case "greater_or_equal":
      return ">=";
    case "less_than":
      return "<";
    case "less_or_equal":
      return "<=";
    default:
      return "";
  }
}

function booleanLiteral(value: string): string {
  if (value === "true") {
    return "TRUE";
  }
  if (value === "false") {
    return "FALSE";
  }
  return "";
}

// Values are escaped in the browser, so generated statements stay plain SQL.
// Doubling quotes is valid in every escape mode; backslashes are escaped for
// MySQL and PostgreSQL falls back to an escape string only when the value has
// one, which keeps the literal correct regardless of standard_conforming_strings.
function sqlTextLiteral(source: "mysql" | "postgres", value: string): string {
  if (source === "mysql") {
    return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
  }
  if (value.includes("\\")) {
    return `E'${value.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
  }
  return `'${value.replace(/'/g, "''")}'`;
}

// LIKE wildcards are escaped with '#' and every pattern declares ESCAPE '#'.
function sqlLikePattern(value: string): string {
  return value.replace(/[#%_]/g, (char) => `#${char}`);
}

function mongoFilter(
  search: string,
  columns: string[],
  filters: BrowseFilter[],
  mode: BrowseFilterMode,
): Record<string, unknown> {
  const clauses: Record<string, unknown>[] = [];

  if (search && columns.length > 0) {
    clauses.push({
      $or: columns.map((column) => ({
        [column]: { $regex: escapeRegExp(search), $options: "i" },
      })),
    });
  }

  const conditions = filters
    .map((filter) => mongoFilterCondition(filter))
    .filter((condition): condition is Record<string, unknown> => condition !== null);
  if (conditions.length > 0) {
    clauses.push(
      conditions.length === 1
        ? conditions[0]
        : { [mode === "any" ? "$or" : "$and"]: conditions },
    );
  }

  if (clauses.length === 0) {
    return {};
  }
  if (clauses.length === 1) {
    return clauses[0];
  }
  return { $and: clauses };
}

function mongoFilterCondition(filter: BrowseFilter): Record<string, unknown> | null {
  if (filter.operator === "is_null") {
    return { [filter.column]: null };
  }
  if (filter.operator === "is_not_null") {
    return { [filter.column]: { $ne: null } };
  }
  if (!filterNeedsValue(filter.operator) || !filterValueIsValid(filter)) {
    return null;
  }

  if (filter.kind === "text") {
    const value = filter.value;
    switch (filter.operator) {
      case "contains":
        return { [filter.column]: { $regex: escapeRegExp(value), $options: "i" } };
      case "not_contains":
        return {
          [filter.column]: {
            $not: { $regex: escapeRegExp(value), $options: "i" },
          },
        };
      case "starts_with":
        return {
          [filter.column]: { $regex: `^${escapeRegExp(value)}`, $options: "i" },
        };
      case "ends_with":
        return {
          [filter.column]: { $regex: `${escapeRegExp(value)}$`, $options: "i" },
        };
      case "equals":
        return { [filter.column]: value };
      case "not_equals":
        return { [filter.column]: { $ne: value } };
      default:
        return null;
    }
  }

  const value = mongoTypedValue(filter);
  if (value === null) {
    return null;
  }

  switch (filter.operator) {
    case "equals":
      return { [filter.column]: value };
    case "not_equals":
      return { [filter.column]: { $ne: value } };
    case "greater_than":
      return { [filter.column]: { $gt: value } };
    case "greater_or_equal":
      return { [filter.column]: { $gte: value } };
    case "less_than":
      return { [filter.column]: { $lt: value } };
    case "less_or_equal":
      return { [filter.column]: { $lte: value } };
    default:
      return null;
  }
}

function mongoTypedValue(filter: BrowseFilter): unknown {
  switch (filter.kind) {
    case "number": {
      const value = Number(filter.value);
      return Number.isFinite(value) ? value : null;
    }
    case "boolean":
      return filter.value === "true" ? true : filter.value === "false" ? false : null;
    case "date": {
      const date = new Date(filter.value);
      return Number.isNaN(date.getTime()) ? null : { $date: date.toISOString() };
    }
    default:
      return filter.value;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
