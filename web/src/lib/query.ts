import { newId } from "@/lib/id";
import type { BrowseState } from "@/lib/browse";
import { nodeDatabase, nodeSchema, quoteIdentifier } from "@/lib/schema";
import type {
  Connection,
  ExecuteKind,
  HistoryEntry,
  QueryResult,
  SchemaNode,
  SourceType,
} from "@/api/types";

export interface SourceMeta {
  label: string;
  abbreviation: string;
  colorVar: string;
  defaultPort: number;
  family: "sql" | "redis" | "document" | "search" | "vector";
  databaseLabel?: string;
  databasePlaceholder?: string;
  usesUsername: boolean;
  secret: "password" | "apiKey" | "token" | "multiple" | "none";
  tls: "sslMode" | "toggle" | "none";
}

export const SOURCE_META: Record<SourceType, SourceMeta> = {
  mysql: {
    label: "MySQL",
    abbreviation: "My",
    colorVar: "--src-mysql",
    defaultPort: 3306,
    family: "sql",
    databaseLabel: "Default database",
    databasePlaceholder: "optional",
    usesUsername: true,
    secret: "password",
    tls: "sslMode",
  },
  postgres: {
    label: "PostgreSQL",
    abbreviation: "Pg",
    colorVar: "--src-postgres",
    defaultPort: 5432,
    family: "sql",
    databaseLabel: "Default database",
    databasePlaceholder: "optional",
    usesUsername: true,
    secret: "password",
    tls: "sslMode",
  },
  redis: {
    label: "Redis",
    abbreviation: "Re",
    colorVar: "--src-redis",
    defaultPort: 6379,
    family: "redis",
    usesUsername: true,
    secret: "password",
    tls: "toggle",
  },
  mongodb: {
    label: "MongoDB",
    abbreviation: "Mo",
    colorVar: "--src-mongodb",
    defaultPort: 27017,
    family: "document",
    databaseLabel: "Default database",
    databasePlaceholder: "admin",
    usesUsername: true,
    secret: "password",
    tls: "toggle",
  },
  elasticsearch: {
    label: "Elasticsearch",
    abbreviation: "Es",
    colorVar: "--src-elasticsearch",
    defaultPort: 9200,
    family: "search",
    databaseLabel: "Default index",
    databasePlaceholder: "optional",
    usesUsername: true,
    secret: "multiple",
    tls: "toggle",
  },
  milvus: {
    label: "Milvus",
    abbreviation: "Mv",
    colorVar: "--src-milvus",
    defaultPort: 19530,
    family: "vector",
    databaseLabel: "Default database",
    databasePlaceholder: "default",
    usesUsername: false,
    secret: "token",
    tls: "toggle",
  },
  qdrant: {
    label: "Qdrant",
    abbreviation: "Qd",
    colorVar: "--src-qdrant",
    defaultPort: 6333,
    family: "vector",
    usesUsername: false,
    secret: "apiKey",
    tls: "toggle",
  },
  weaviate: {
    label: "Weaviate",
    abbreviation: "Wv",
    colorVar: "--src-weaviate",
    defaultPort: 8080,
    family: "vector",
    usesUsername: false,
    secret: "apiKey",
    tls: "toggle",
  },
};

export const SOURCE_TYPES = Object.keys(SOURCE_META) as SourceType[];

export type EditorView =
  | { kind: "sql"; sql: string }
  | { kind: "redis"; commands: string }
  | { kind: "mongo"; command: string; database: string }
  | { kind: "http"; method: string; path: string; body: string };

export type ResultView = "table" | "json" | "raw";

export interface SQLContext {
  database?: string;
  schema?: string;
}

export interface QueryTab {
  id: string;
  title: string;
  connectionId: string;
  sourceType: SourceType;
  view: EditorView;
  context?: SQLContext;
  objectPath?: string;
  limit: number;
  selectedResult: number;
  resultView: ResultView;
  results: QueryResult[] | null;
  // Incremented each time a run replaces the results, so views can tell a new
  // result set from an in-place edit of the current one.
  resultVersion: number;
  execError: import("@/api/types").ExecuteError | null;
  requestError: string | null;
  running: boolean;
  lastRunAt: string | null;
  browse?: BrowseState;
}

export function executeKindFor(source: SourceType): ExecuteKind {
  switch (source) {
    case "mysql":
    case "postgres":
      return "sql";
    case "redis":
      return "redis";
    case "mongodb":
      return "mongo";
    default:
      return "http";
  }
}

export function defaultView(source: SourceType, database: string): EditorView {
  switch (source) {
    case "mysql":
    case "postgres":
      return { kind: "sql", sql: "" };
    case "redis":
      return { kind: "redis", commands: "" };
    case "mongodb":
      return { kind: "mongo", command: "", database };
    case "elasticsearch":
      return {
        kind: "http",
        method: "GET",
        path: "/_search",
        body: JSON.stringify({ query: { match_all: {} }, size: 50 }, null, 2),
      };
    case "qdrant":
      return { kind: "http", method: "GET", path: "/collections", body: "" };
    case "milvus":
      return {
        kind: "http",
        method: "POST",
        path: "/v2/vectordb/collections/list",
        body: "{}",
      };
    case "weaviate":
      return { kind: "http", method: "GET", path: "/v1/schema", body: "" };
  }
}

export function defaultSQLContext(connection: Connection): SQLContext | undefined {
  if (connection.type === "mysql") {
    return { database: connection.database || undefined };
  }
  if (connection.type === "postgres") {
    return { schema: "public" };
  }
  return undefined;
}

export function createTab(
  connection: Connection,
  options: {
    title: string;
    view?: EditorView;
    limit?: number;
    browse?: BrowseState;
    context?: SQLContext;
    objectPath?: string;
  },
): QueryTab {
  return {
    id: newId(),
    title: options.title,
    connectionId: connection.id,
    sourceType: connection.type,
    view: options.view ?? defaultView(connection.type, connection.database),
    context: options.context,
    objectPath: options.objectPath,
    limit: options.limit ?? 200,
    selectedResult: 0,
    resultView: "table",
    results: null,
    resultVersion: 0,
    execError: null,
    requestError: null,
    running: false,
    lastRunAt: null,
    browse: options.browse,
  };
}

// tabContextLabel is the one-line provenance shown under a tab title: the
// connection plus the database, schema, or object the tab is pointed at.
export function tabContextLabel(tab: QueryTab, connection?: Connection): string {
  const name = connection?.name ?? "Connection unavailable";

  if (tab.browse) {
    const location =
      tab.browse.kind === "mongo"
        ? tab.browse.database
        : tab.browse.database ?? tab.browse.schema;
    return location ? `${name} · ${location}.${tab.browse.name}` : `${name} · ${tab.browse.name}`;
  }

  switch (tab.view.kind) {
    case "sql": {
      const location = tab.context?.database ?? tab.context?.schema;
      return location ? `${name} · ${location}` : name;
    }
    case "mongo":
      return `${name} · ${tab.view.database || connection?.database || "admin"}`;
    default:
      return name;
  }
}

export function nextTabTitle(tabs: QueryTab[]): string {
  let highest = 0;
  for (const tab of tabs) {
    const match = /^Query (\d+)$/.exec(tab.title);
    if (match) {
      highest = Math.max(highest, Number(match[1]));
    }
  }
  return `Query ${highest + 1}`;
}

export function defaultResultView(result: QueryResult): ResultView {
  switch (result.kind) {
    case "json":
      return "json";
    case "text":
      return "raw";
    default:
      return "table";
  }
}

function encoded(value: string): string {
  return encodeURIComponent(value);
}

export interface NodeTemplate {
  title: string;
  view: EditorView;
}

export function viewForNode(connection: Connection, node: SchemaNode): NodeTemplate | null {
  if (node.kind === "table" || node.kind === "view") {
    if (connection.type === "mysql") {
      const database = nodeDatabase(connection, node);
      const qualified = database
        ? `${quoteIdentifier(database, "mysql")}.${quoteIdentifier(node.name, "mysql")}`
        : quoteIdentifier(node.name, "mysql");
      return {
        title: node.name,
        view: {
          kind: "sql",
          sql: `SELECT *\nFROM ${qualified}\nLIMIT 200;`,
        },
      };
    }

    if (connection.type === "postgres") {
      const schema = nodeSchema(node);
      const qualified = `${quoteIdentifier(schema, "postgres")}.${quoteIdentifier(node.name, "postgres")}`;
      return {
        title: node.name,
        view: {
          kind: "sql",
          sql: `SELECT *\nFROM ${qualified}\nLIMIT 200;`,
        },
      };
    }

    return null;
  }

  if (node.kind === "collection" && connection.type === "mongodb") {
    const database = nodeDatabase(connection, node);
    return {
      title: node.name,
      view: {
        kind: "mongo",
        database,
        command: JSON.stringify(
          { find: node.name, filter: {}, limit: 50 },
          null,
          2,
        ),
      },
    };
  }

  if (node.kind === "index" && connection.type === "elasticsearch") {
    return {
      title: node.name,
      view: {
        kind: "http",
        method: "GET",
        path: `/${encoded(node.name)}/_search`,
        body: JSON.stringify({ query: { match_all: {} }, size: 50 }, null, 2),
      },
    };
  }

  if (node.kind === "collection" && connection.type === "qdrant") {
    return {
      title: node.name,
      view: {
        kind: "http",
        method: "POST",
        path: `/collections/${encoded(node.name)}/points/scroll`,
        body: JSON.stringify(
          { limit: 50, with_payload: true, with_vector: false },
          null,
          2,
        ),
      },
    };
  }

  if (node.kind === "collection" && connection.type === "milvus") {
    const body: Record<string, unknown> = {
      collectionName: node.name,
      filter: "",
      outputFields: ["*"],
      limit: 50,
    };

    const database = connection.database || (typeof node.meta?.database === "string" ? node.meta.database : "");
    if (database) {
      body.dbName = database;
    }

    return {
      title: node.name,
      view: {
        kind: "http",
        method: "POST",
        path: "/v2/vectordb/entities/query",
        body: JSON.stringify(body, null, 2),
      },
    };
  }

  if (node.kind === "collection" && connection.type === "weaviate") {
    return {
      title: node.name,
      view: {
        kind: "http",
        method: "GET",
        path: `/v1/objects?class=${encoded(node.name)}&limit=50`,
        body: "",
      },
    };
  }

  return null;
}

export function historyView(entry: HistoryEntry): EditorView {
  switch (entry.sourceType) {
    case "mysql":
    case "postgres":
      return { kind: "sql", sql: entry.statement };
    case "redis":
      return { kind: "redis", commands: entry.statement };
    case "mongodb":
      return { kind: "mongo", command: entry.statement, database: entry.database ?? "" };
    default: {
      const [firstLine, ...rest] = entry.statement.split("\n");
      const space = firstLine.indexOf(" ");
      if (space > 0) {
        return {
          kind: "http",
          method: firstLine.slice(0, space).trim().toUpperCase(),
          path: firstLine.slice(space + 1).trim(),
          body: rest.join("\n"),
        };
      }

      return {
        kind: "http",
        method: "GET",
        path: firstLine.trim() || "/",
        body: rest.join("\n"),
      };
    }
  }
}

export function resultLabel(result: QueryResult, index: number): string {
  const statement = result.statement?.trim() ?? "";
  if (statement) {
    const keyword = /^[A-Za-z]+/.exec(statement)?.[0];
    if (keyword) {
      return keyword.toUpperCase();
    }
  }

  return `Result ${index + 1}`;
}

export function isDocumentResult(result: QueryResult): boolean {
  return result.kind === "table" && Array.isArray(result.documents);
}
