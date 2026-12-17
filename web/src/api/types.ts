export type Role = "admin" | "user";

export type SourceType =
  | "mysql"
  | "postgres"
  | "redis"
  | "mongodb"
  | "elasticsearch"
  | "milvus"
  | "qdrant"
  | "weaviate";

export type Access = "owner" | "granted" | "admin";

export interface User {
  id: string;
  username: string;
  displayName: string;
  hasPassword: boolean;
  role: Role;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUser extends User {
  connectionCount: number;
  lastActiveAt?: string;
}

export interface Connection {
  id: string;
  name: string;
  type: SourceType;
  host: string;
  port: number;
  database: string;
  username: string;
  options: Record<string, unknown>;
  access: Access;
  ownerName?: string;
  ownerUsername?: string;
  grantCount: number;
  hasPassword: boolean;
  hasApiKey: boolean;
  hasToken: boolean;
  canEdit: boolean;
  canManageGrants: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Credentials {
  password?: string;
  apiKey?: string;
  token?: string;
}

export interface ConnectionInput {
  name: string;
  type: SourceType;
  host: string;
  port: number;
  database: string;
  username: string;
  credentials?: Credentials;
  options: Record<string, unknown>;
}

export interface TestConnectionInput {
  id?: string;
  type: SourceType;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  credentials?: Credentials;
  options?: Record<string, unknown>;
}

export interface TestConnectionResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface Grant {
  userId: string;
  username: string;
  displayName: string;
  grantedByName?: string;
  createdAt: string;
}

export interface GrantsResponse {
  owner: {
    id: string;
    username: string;
    displayName: string;
  };
  grants: Grant[];
}

export interface SchemaNode {
  id: string;
  name: string;
  kind:
    | "database"
    | "schema"
    | "table"
    | "view"
    | "collection"
    | "index"
    | "column"
    | "field"
    | "vector"
    | "info";
  detail?: string;
  path?: string;
  expandable: boolean;
  meta?: Record<string, unknown>;
}

export interface QueryColumn {
  name: string;
  type?: string;
}

export type QueryResultKind = "table" | "json" | "text" | "message";

export interface ServerMessage {
  level: string;
  code: number;
  message: string;
}

export interface QueryResult {
  kind: QueryResultKind;
  statement?: string;
  message?: string;
  columns?: QueryColumn[];
  rows?: unknown[][];
  documents?: unknown[];
  raw?: unknown;
  rowCount: number;
  affectedRows: number;
  durationMs: number;
  truncated?: boolean;
  serverMessages?: ServerMessage[];
  status?: number;
}

export interface ExecuteError {
  message: string;
  statementIndex?: number;
  code?: string;
}

export interface ExecuteResponse {
  results: QueryResult[];
  error?: ExecuteError;
}

export type ExecuteKind = "sql" | "redis" | "mongo" | "http";

export interface ExecuteInput {
  kind: ExecuteKind;
  sql?: string;
  command?: string;
  method?: string;
  path?: string;
  body?: string;
  database?: string;
  schema?: string;
  limit?: number;
}

export interface SchemaResponse {
  nodes: SchemaNode[];
}

export interface CatalogTable {
  name: string;
  kind: "table" | "view";
  columns: string[];
}

export interface CatalogSchema {
  name: string;
  tables: CatalogTable[];
}

/** Names a SQL statement can refer to, used by editor completion. */
export interface CatalogResponse {
  searchPath: string[];
  schemaNames: string[];
  schemas: CatalogSchema[];
}

export interface StructureProperty {
  label: string;
  value: string;
}

export interface StructureColumn {
  name: string;
  type: string;
  length?: string;
  unsigned?: boolean;
  zerofill?: boolean;
  binary?: boolean;
  nullable: boolean;
  default: string | null;
  key?: string;
  extra?: string;
  charset?: string;
  collation?: string;
  comment?: string;
}

export interface StructureIndexColumn {
  name: string;
  sequence: number;
  collation?: string;
  cardinality: number | null;
  subPart: number | null;
  packed?: string;
  comment?: string;
}

export interface StructureIndex {
  name: string;
  columns: StructureIndexColumn[];
  unique: boolean;
  primary: boolean;
  type?: string;
}

export interface StructureRelation {
  name: string;
  columns: string[];
  referencedSchema?: string;
  referencedTable: string;
  referencedColumns: string[];
  onUpdate?: string;
  onDelete?: string;
  definition?: string;
}

export interface StructureTrigger {
  name: string;
  timing: string;
  event: string;
  statement: string;
}

export interface StructureDetail {
  name: string;
  kind: string;
  database?: string;
  schema?: string;
  comment?: string;
  definition?: string;
  info: StructureProperty[];
  columns: StructureColumn[];
  indexes: StructureIndex[];
  relations: StructureRelation[];
  triggers: StructureTrigger[];
}

export interface StructureDetailResponse {
  structure: StructureDetail;
}

export interface UpdateRowKey {
  column: string;
  value: unknown;
}

export interface UpdateRowInput {
  database?: string;
  schema?: string;
  table: string;
  key: UpdateRowKey[];
  column: string;
  value: string | null;
}

export interface UpdateRowResponse {
  value: unknown;
}

export interface DeleteRowsInput {
  database?: string;
  schema?: string;
  table: string;
  keys: UpdateRowKey[][];
}

export interface DeleteRowsResponse {
  affectedRows: number;
}

export interface InsertRowValue {
  column: string;
  value: string | null;
}

export interface InsertRowInput {
  database?: string;
  schema?: string;
  table: string;
  values: InsertRowValue[];
}

export interface InsertRowResponse {
  affectedRows: number;
}

export interface RedisKeySummary {
  key: string;
  type: string;
  ttl: number;
}

export interface RedisKeysResponse {
  keys: RedisKeySummary[];
  cursor: string;
}

export interface RedisKeyDetail {
  key: string;
  type: string;
  ttl: number;
  length: number;
  truncated: boolean;
  value: unknown;
}

export type HistoryStatus = "success" | "error" | "canceled";

export interface HistoryEntry {
  id: string;
  connectionId?: string | null;
  connectionName: string;
  sourceType: SourceType;
  database?: string;
  statement: string;
  status: HistoryStatus;
  error?: string;
  rowCount: number;
  durationMs: number;
  requestId?: string;
  createdAt: string;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  hasMore: boolean;
}

export interface AuditEvent {
  id: string;
  actorName: string;
  action: string;
  targetType?: string;
  targetId?: string;
  targetName?: string;
  detail?: unknown;
  ip?: string;
  requestId?: string;
  createdAt: string;
}

export interface AuditPage {
  events: AuditEvent[];
  hasMore: boolean;
}

export interface SourceInfo {
  type: SourceType;
  label: string;
  defaultPort: number;
}

export interface Meta {
  name: string;
  version: string;
  sources: SourceInfo[];
}

export interface LoginInput {
  username: string;
  password: string;
}

export interface SetupInput {
  username: string;
  displayName: string;
  password?: string;
}

export interface RegisterInput {
  username: string;
  displayName: string;
  password: string;
}

export interface CreateUserInput {
  username: string;
  displayName: string;
  password: string;
  role: Role;
}

export interface UpdateUserInput {
  displayName?: string;
  role?: Role;
  active?: boolean;
}
