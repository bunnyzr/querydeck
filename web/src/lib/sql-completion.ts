import type {
  Completion,
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SourceType } from "@/api/types";
import { quoteIdentifier } from "./schema.ts";

export interface SQLCatalogTable {
  name: string;
  kind: "table" | "view";
  columns: string[];
}

/**
 * Names a SQL statement can refer to. `schemas` is keyed by schema name and
 * then by table name; `searchPath` is the order unqualified names resolve in.
 */
export interface SQLCatalog {
  searchPath: string[];
  schemaNames: string[];
  schemas: Map<string, Map<string, SQLCatalogTable>>;
}

export interface SQLCompletionConfig {
  sourceType: SourceType;
  /** Schema unqualified names resolve against for this tab. */
  schema?: string;
  catalog: () => SQLCatalog | undefined;
  /** Ask the catalog cache for a schema, or for the default when omitted. */
  ensureSchema: (schema?: string) => void;
}

interface TreeNode {
  name: string;
  from: number;
  to: number;
  firstChild: TreeNode | null;
  nextSibling: TreeNode | null;
  parent: TreeNode | null;
}

interface RelationRef {
  name: string;
  schema?: string;
  alias?: string;
  from: number;
  to: number;
}

interface ColumnList {
  from: number;
  to: number;
  relation: RelationRef;
}

interface Scope {
  relations: RelationRef[];
  names: Map<string, RelationRef>;
  ctes: Set<string>;
  relationPosition: boolean;
  columnList: RelationRef | null;
}

const IDENTIFIER = /^[a-z_][a-z0-9_$]*$/;
const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;
const WORD = /[A-Za-z_][A-Za-z0-9_$]*$/;
const SPACE = /\s/;

const RELATION_CLAUSES = new Set(["FROM", "JOIN", "INTO", "UPDATE", "TRUNCATE"]);
// `TABLE` follows TRUNCATE and can introduce a relation at the cursor.
const RELATION_PREFIXES = new Set([...RELATION_CLAUSES, "TABLE"]);

// Keywords that start a new clause. The last one before the cursor decides
// whether the user is naming a relation or a value.
const CLAUSE_KEYWORDS = new Set([
  "SELECT",
  "FROM",
  "JOIN",
  "INTO",
  "UPDATE",
  "TRUNCATE",
  "DELETE",
  "INSERT",
  "WHERE",
  "GROUP",
  "ORDER",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "FOR",
  "WINDOW",
  "SET",
  "VALUES",
  "ON",
  "USING",
  "RETURNING",
  "UNION",
  "EXCEPT",
  "INTERSECT",
  "WITH",
]);

// Keywords that end a relation list. Only used while collecting FROM/JOIN
// items.
const CLAUSE_END = new Set([
  "SELECT",
  "WHERE",
  "GROUP",
  "ORDER",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "FOR",
  "WINDOW",
  "SET",
  "VALUES",
  "ON",
  "USING",
  "RETURNING",
  "UNION",
  "EXCEPT",
  "INTERSECT",
  "WITH",
]);

export function sqlCompletionSource(config: SQLCompletionConfig): CompletionSource {
  return (context) => complete(context, config);
}

function complete(
  context: CompletionContext,
  config: SQLCompletionConfig,
): CompletionResult | null {
  if (config.sourceType !== "mysql" && config.sourceType !== "postgres") {
    return null;
  }

  const state = context.state;
  const pos = context.pos;
  const node = syntaxTree(state).resolveInner(pos, -1);
  if (insideLiteral(node)) {
    return null;
  }

  const word = context.matchBefore(WORD);
  const from = word ? word.from : pos;
  const afterDot = word ? false : precededByDot(state, from);

  if (!word && !context.explicit && !afterDot) {
    return null;
  }

  const catalog = config.catalog();
  if (!catalog) {
    config.ensureSchema(config.schema);
    return null;
  }
  config.ensureSchema(config.schema);

  const doc = state.doc.toString();
  const scope = analyzeScope(node, pos, doc);
  const options = completeOptions(config, catalog, scope, collectParents(doc, from), doc, from);
  if (options.length === 0) {
    return null;
  }

  return {
    from,
    options,
    validFor: /^[A-Za-z0-9_$]*$/,
  };
}

function completeOptions(
  config: SQLCompletionConfig,
  catalog: SQLCatalog,
  scope: Scope,
  parents: string[],
  doc: string,
  from: number,
): Completion[] {
  if (scope.columnList) {
    return columnOptions(config, catalog, [scope.columnList], scope);
  }

  if (parents.length === 0) {
    if (scope.relationPosition) {
      if (isAliasWord(doc, from)) {
        return [];
      }
      return relationOptions(config, catalog, scope);
    }
    return columnOptions(config, catalog, scope.relations, scope);
  }

  if (parents.length === 1) {
    const name = parents[0];

    const relation = lookupRelation(scope, name);
    if (relation) {
      return columnOptions(config, catalog, [relation], scope);
    }

    if (!scope.ctes.has(name)) {
      const schema = lookupSchema(catalog, name);
      if (schema) {
        if (!catalog.schemas.has(schema.name)) {
          config.ensureSchema(schema.name);
        }
        return tableOptions(config, schema.name, schema.tables);
      }
    }

    return [];
  }

  if (parents.length === 2) {
    const schema = lookupSchema(catalog, parents[0]);
    if (!schema) {
      return [];
    }
    if (!catalog.schemas.has(schema.name)) {
      config.ensureSchema(schema.name);
    }

    const table = lookupTable(schema.tables, parents[1]);
    if (!table) {
      return [];
    }

    return columnOptions(
      config,
      catalog,
      [{ name: table.name, schema: schema.name, from: 0, to: 0 }],
      scope,
    );
  }

  return [];
}

function relationOptions(
  config: SQLCompletionConfig,
  catalog: SQLCatalog,
  scope: Scope,
): Completion[] {
  const searchPath = config.schema ? [config.schema] : catalog.searchPath;
  const options: Completion[] = [];
  const seen = new Set<string>();

  for (const schemaName of searchPath) {
    const tables = catalog.schemas.get(schemaName);
    if (!tables) {
      config.ensureSchema(schemaName);
      continue;
    }

    for (const table of tables.values()) {
      if (seen.has(table.name)) {
        continue;
      }
      seen.add(table.name);
      options.push({
        label: table.name,
        type: table.kind === "view" ? "type" : "class",
        detail: schemaName,
        boost: 1,
        apply: applyFor(table.name, config.sourceType),
      });
    }
  }

  for (const name of catalog.schemaNames) {
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);
    options.push({
      label: name,
      type: "namespace",
      detail: config.sourceType === "mysql" ? "database" : "schema",
      apply: applyFor(name, config.sourceType),
    });
  }

  for (const name of scope.ctes) {
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);
    options.push({
      label: name,
      type: "variable",
      detail: "CTE",
      boost: 2,
      apply: applyFor(name, config.sourceType),
    });
  }

  return options;
}

function tableOptions(
  config: SQLCompletionConfig,
  schemaName: string,
  tables: Map<string, SQLCatalogTable>,
): Completion[] {
  return [...tables.values()].map((table) => ({
    label: table.name,
    type: table.kind === "view" ? "type" : "class",
    detail: schemaName,
    boost: 1,
    apply: applyFor(table.name, config.sourceType),
  }));
}

function columnOptions(
  config: SQLCompletionConfig,
  catalog: SQLCatalog,
  relations: RelationRef[],
  scope: Scope,
): Completion[] {
  const searchPath = config.schema ? [config.schema] : catalog.searchPath;
  const options: Completion[] = [];
  const seen = new Set<string>();

  for (const relation of relations) {
    const detail = relation.alias ?? relation.name;
    for (const column of columnsFor(catalog, relation, searchPath, scope.ctes)) {
      if (seen.has(column)) {
        continue;
      }
      seen.add(column);
      options.push({
        label: column,
        type: "property",
        detail: detail || undefined,
        boost: 1,
        apply: applyFor(column, config.sourceType),
      });
    }
  }

  return options;
}

function columnsFor(
  catalog: SQLCatalog,
  relation: RelationRef,
  searchPath: string[],
  ctes: Set<string>,
): string[] {
  if (!relation.name) {
    return [];
  }
  if (!relation.schema && ctes.has(relation.name)) {
    return [];
  }

  const schemas = relation.schema ? [relation.schema] : searchPath;
  for (const schemaName of schemas) {
    const tables = catalog.schemas.get(schemaName);
    if (!tables) {
      continue;
    }
    const table = lookupTable(tables, relation.name);
    if (table) {
      return table.columns;
    }
  }

  return [];
}

function lookupRelation(scope: Scope, name: string): RelationRef | null {
  const exact = scope.names.get(name);
  if (exact) {
    return exact;
  }

  const folded = name.toLowerCase();
  for (const [key, relation] of scope.names) {
    if (key.toLowerCase() === folded) {
      return relation;
    }
  }

  return null;
}

function lookupSchema(
  catalog: SQLCatalog,
  name: string,
): { name: string; tables: Map<string, SQLCatalogTable> } | null {
  const exact = catalog.schemas.get(name);
  if (exact) {
    return { name, tables: exact };
  }

  const folded = name.toLowerCase();
  for (const [key, tables] of catalog.schemas) {
    if (key.toLowerCase() === folded) {
      return { name: key, tables };
    }
  }

  for (const candidate of catalog.schemaNames) {
    if (candidate.toLowerCase() === folded && !catalog.schemas.has(candidate)) {
      return { name: candidate, tables: new Map() };
    }
  }

  return null;
}

function lookupTable(
  tables: Map<string, SQLCatalogTable>,
  name: string,
): SQLCatalogTable | null {
  const exact = tables.get(name);
  if (exact) {
    return exact;
  }

  const folded = name.toLowerCase();
  for (const [key, table] of tables) {
    if (key.toLowerCase() === folded) {
      return table;
    }
  }

  return null;
}

function analyzeScope(node: TreeNode, pos: number, doc: string): Scope {
  const blocks = enclosingBlocks(node, doc);
  const relations: RelationRef[] = [];
  const names = new Map<string, RelationRef>();
  const ctes = new Set<string>();
  const columnLists: ColumnList[] = [];

  if (blocks.length === 0) {
    return {
      relations,
      names,
      ctes,
      relationPosition: false,
      columnList: null,
    };
  }

  // Blocks run from the innermost subquery outward. Adding inner relations
  // first lets them shadow outer names while correlated references still work.
  for (const block of blocks) {
    collectBlock(block, doc, relations, names, ctes, columnLists);
  }

  const clause = clauseAt(blocks[0], pos, doc);
  const columnList =
    columnLists.find((list) => pos > list.from && pos <= list.to)?.relation ?? null;

  return {
    relations,
    names,
    ctes,
    columnList,
    relationPosition: columnList === null && clause !== null && RELATION_CLAUSES.has(clause),
  };
}

function enclosingBlocks(node: TreeNode, doc: string): TreeNode[] {
  const blocks: TreeNode[] = [];
  let statement: TreeNode | null = null;

  for (let current: TreeNode | null = node; current; current = current.parent) {
    if (current.name === "Parens" && startsQuery(current, doc)) {
      blocks.push(current);
    } else if (current.name === "Statement") {
      statement = current;
      break;
    }
  }

  if (statement) {
    blocks.push(statement);
  }

  return blocks;
}

function startsQuery(node: TreeNode, doc: string): boolean {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name !== "Keyword") {
      continue;
    }
    const keyword = doc.slice(child.from, child.to).toUpperCase();
    if (keyword === "SELECT" || keyword === "WITH") {
      return true;
    }
  }

  return false;
}

function clauseAt(block: TreeNode, pos: number, doc: string): string | null {
  let clause: string | null = null;

  for (let child = block.firstChild; child; child = child.nextSibling) {
    if (child.from >= pos) {
      break;
    }
    if (child.name !== "Keyword") {
      continue;
    }
    const keyword = doc.slice(child.from, child.to).toUpperCase();
    if (CLAUSE_KEYWORDS.has(keyword)) {
      clause = keyword;
    }
  }

  return clause;
}

function collectBlock(
  block: TreeNode,
  doc: string,
  relations: RelationRef[],
  names: Map<string, RelationRef>,
  ctes: Set<string>,
  columnLists: ColumnList[],
): void {
  collectCtes(block, doc, ctes);

  let collecting = false;
  let collectingClause = "";
  let expectingAlias = false;
  let last: RelationRef | null = null;
  let derived: RelationRef | null = null;

  for (let child = block.firstChild; child; child = child.nextSibling) {
    if (child.name === "Keyword") {
      const keyword = doc.slice(child.from, child.to).toUpperCase();

      if (RELATION_CLAUSES.has(keyword)) {
        collecting = true;
        collectingClause = keyword;
        expectingAlias = false;
        last = null;
        derived = null;
        continue;
      }
      if (keyword === "AS") {
        expectingAlias = true;
        continue;
      }
      if (CLAUSE_END.has(keyword)) {
        collecting = false;
        collectingClause = "";
        expectingAlias = false;
        last = null;
        derived = null;
      }
      continue;
    }

    if (!collecting) {
      continue;
    }

    if (child.name === "Punctuation") {
      if (doc.slice(child.from, child.to) === ",") {
        last = null;
        expectingAlias = false;
        derived = null;
      }
      continue;
    }

    if (child.name === "Parens") {
      if (last === null) {
        if (collectingClause === "INTO") {
          continue;
        }
        const relation: RelationRef = { name: "", from: child.from, to: child.to };
        addRelation(relations, names, relation);
        derived = relation;
        last = relation;
      } else if (collectingClause === "INTO") {
        columnLists.push({ from: child.from, to: child.to, relation: last });
      }
      continue;
    }

    if (child.name !== "Identifier" && child.name !== "CompositeIdentifier") {
      continue;
    }

    const parts = identifierParts(doc, child);
    if (parts.length === 0) {
      continue;
    }
    const name = parts[parts.length - 1];

    if (derived) {
      derived.alias = name;
      remember(names, derived);
      derived = null;
      last = null;
      continue;
    }

    if (expectingAlias) {
      if (last) {
        last.alias = name;
        remember(names, last);
      }
      expectingAlias = false;
      last = null;
      continue;
    }

    if (last === null) {
      const relation: RelationRef =
        parts.length > 1
          ? {
              name,
              schema: parts[parts.length - 2],
              from: child.from,
              to: child.to,
            }
          : { name: parts[0], from: child.from, to: child.to };
      addRelation(relations, names, relation);
      last = relation;
      continue;
    }

    // A bare identifier after a relation is its alias.
    last.alias = name;
    remember(names, last);
    last = null;
  }
}

function addRelation(
  relations: RelationRef[],
  names: Map<string, RelationRef>,
  relation: RelationRef,
): void {
  relations.push(relation);
  remember(names, relation);
}

function remember(names: Map<string, RelationRef>, relation: RelationRef): void {
  if (relation.name && !names.has(relation.name)) {
    names.set(relation.name, relation);
  }
  if (relation.alias && !names.has(relation.alias)) {
    names.set(relation.alias, relation);
  }
}

function collectCtes(block: TreeNode, doc: string, ctes: Set<string>): void {
  const children: TreeNode[] = [];
  for (let child = block.firstChild; child; child = child.nextSibling) {
    children.push(child);
  }

  if (children.length === 0 || keywordText(children[0], doc) !== "WITH") {
    return;
  }

  let index = 1;
  while (index < children.length) {
    const child = children[index];
    if (child.name === "Keyword") {
      if (keywordText(child, doc) === "RECURSIVE") {
        index++;
        continue;
      }
      return;
    }
    if (child.name !== "Identifier") {
      index++;
      continue;
    }

    const name = unquoteIdentifier(doc.slice(child.from, child.to));
    index++;

    // Optional column list: WITH name (a, b) AS (...)
    if (children[index]?.name === "Parens") {
      index++;
    }
    if (keywordText(children[index], doc) !== "AS") {
      return;
    }
    index++;
    while (
      keywordText(children[index], doc) === "NOT" ||
      keywordText(children[index], doc) === "MATERIALIZED"
    ) {
      index++;
    }
    if (children[index]?.name !== "Parens") {
      return;
    }
    ctes.add(name);
    index++;

    if (children[index]?.name !== "Punctuation") {
      return;
    }
    if (doc.slice(children[index].from, children[index].to) !== ",") {
      return;
    }
    index++;
  }
}

function keywordText(node: TreeNode | undefined, doc: string): string {
  if (!node || node.name !== "Keyword") {
    return "";
  }
  return doc.slice(node.from, node.to).toUpperCase();
}

function identifierParts(doc: string, node: TreeNode): string[] {
  if (node.name === "Identifier") {
    return [unquoteIdentifier(doc.slice(node.from, node.to))];
  }

  const parts: string[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "Identifier") {
      parts.push(unquoteIdentifier(doc.slice(child.from, child.to)));
    }
  }

  return parts;
}

function unquoteIdentifier(value: string): string {
  const first = value[0];
  if (first !== '"' && first !== "`" && first !== "[") {
    return value;
  }

  const last = value[value.length - 1];
  if (last === '"' || last === "`" || last === "]") {
    return value.slice(1, -1);
  }

  return value;
}

function collectParents(doc: string, from: number): string[] {
  const parts: string[] = [];
  let index = from;

  while (index > 0) {
    let cursor = index;
    while (cursor > 0 && SPACE.test(doc[cursor - 1])) {
      cursor--;
    }
    if (cursor === 0 || doc[cursor - 1] !== ".") {
      break;
    }
    cursor--;
    while (cursor > 0 && SPACE.test(doc[cursor - 1])) {
      cursor--;
    }

    const end = cursor;
    while (cursor > 0 && IDENTIFIER_CHAR.test(doc[cursor - 1])) {
      cursor--;
    }
    if (cursor === end) {
      break;
    }

    parts.unshift(doc.slice(cursor, end));
    index = cursor;
  }

  return parts;
}

function isAliasWord(doc: string, from: number): boolean {
  let index = from;
  while (index > 0 && SPACE.test(doc[index - 1])) {
    index--;
  }
  if (index === 0) {
    return false;
  }

  const previous = doc[index - 1];
  if (previous === "," || previous === "." || previous === "(") {
    return false;
  }
  if (previous === ")") {
    return true;
  }

  let start = index;
  while (start > 0 && IDENTIFIER_CHAR.test(doc[start - 1])) {
    start--;
  }
  if (start === index) {
    return false;
  }

  return !RELATION_PREFIXES.has(doc.slice(start, index).toUpperCase());
}

function precededByDot(state: EditorState, from: number): boolean {
  let index = from;
  while (index > 0 && SPACE.test(state.doc.sliceString(index - 1, index))) {
    index--;
  }

  return index > 0 && state.doc.sliceString(index - 1, index) === ".";
}

function insideLiteral(node: TreeNode | null): boolean {
  for (let current = node; current; current = current.parent) {
    if (current.name === "String" || current.name.endsWith("Comment")) {
      return true;
    }
  }

  return false;
}

function applyFor(name: string, sourceType: SourceType): string | undefined {
  return IDENTIFIER.test(name) ? undefined : quoteIdentifier(name, sourceType);
}
