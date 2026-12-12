import type {
  AdminUser,
  AuditPage,
  CatalogResponse,
  Connection,
  ConnectionInput,
  CreateUserInput,
  DeleteRowsInput,
  DeleteRowsResponse,
  ExecuteInput,
  ExecuteResponse,
  GrantsResponse,
  HistoryPage,
  InsertRowInput,
  InsertRowResponse,
  LoginInput,
  Meta,
  StructureDetailResponse,
  RedisKeyDetail,
  RedisKeysResponse,
  RegisterInput,
  Role,
  SchemaResponse,
  SetupInput,
  SourceType,
  TestConnectionInput,
  TestConnectionResult,
  UpdateRowInput,
  UpdateRowResponse,
  UpdateUserInput,
  User,
} from "./types";

const API_BASE = "/api/v1";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

type UnauthorizedListener = () => void;
let unauthorizedListener: UnauthorizedListener | null = null;

export function setUnauthorizedListener(listener: UnauthorizedListener | null) {
  unauthorizedListener = listener;
}

interface RequestOptions extends RequestInit {
  query?: Record<string, string | number | undefined | null>;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { query, ...init } = options;

  let url = API_BASE + path;
  if (query) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        params.set(key, String(value));
      }
    }
    const encoded = params.toString();
    if (encoded) {
      url += `?${encoded}`;
    }
  }

  const headers = new Headers(init.headers);
  headers.set("X-QueryDeck-Client", "web");
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers,
  });

  const text = await response.text();
  let payload: unknown = undefined;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = undefined;
    }
  }

  if (!response.ok) {
    const body = payload as { error?: { code?: string; message?: string } } | undefined;
    const code = body?.error?.code ?? "request_failed";
    const message = body?.error?.message ?? `Request failed with status ${response.status}.`;

    if (response.status === 401 && unauthorizedListener) {
      unauthorizedListener();
    }

    throw new ApiError(response.status, code, message);
  }

  return payload as T;
}

function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}

export const api = {
  getMeta: () => request<Meta>("/meta"),

  getSetupStatus: () => request<{ needsSetup: boolean }>("/setup/status"),

  setup: (input: SetupInput) =>
    request<{ user: User }>("/setup", {
      method: "POST",
      body: jsonBody(input),
    }),

  login: (input: LoginInput) =>
    request<{ user: User }>("/auth/login", {
      method: "POST",
      body: jsonBody(input),
    }),

  register: (input: RegisterInput) =>
    request<{ user: User }>("/auth/register", {
      method: "POST",
      body: jsonBody(input),
    }),

  logout: () => request<void>("/auth/logout", { method: "POST" }),

  getMe: () => request<{ user: User }>("/auth/me"),

  updateProfile: (input: { displayName: string }) =>
    request<{ user: User }>("/auth/profile", {
      method: "PATCH",
      body: jsonBody(input),
    }),

  changePassword: (input: { currentPassword: string; newPassword: string }) =>
    request<void>("/auth/password", {
      method: "POST",
      body: jsonBody(input),
    }),

  listUsers: () => request<{ users: AdminUser[] }>("/users"),

  createUser: (input: CreateUserInput) =>
    request<{ user: AdminUser }>("/users", {
      method: "POST",
      body: jsonBody(input),
    }),

  updateUser: (id: string, input: UpdateUserInput) =>
    request<{ user: User }>(`/users/${id}`, {
      method: "PATCH",
      body: jsonBody(input),
    }),

  resetUserPassword: (id: string, password: string) =>
    request<void>(`/users/${id}/password`, {
      method: "POST",
      body: jsonBody({ password }),
    }),

  deleteUser: (id: string) => request<void>(`/users/${id}`, { method: "DELETE" }),

  listConnections: () => request<{ connections: Connection[] }>("/connections"),

  createConnection: (input: ConnectionInput) =>
    request<{ connection: Connection }>("/connections", {
      method: "POST",
      body: jsonBody(input),
    }),

  updateConnection: (id: string, input: ConnectionInput) =>
    request<{ connection: Connection }>(`/connections/${id}`, {
      method: "PATCH",
      body: jsonBody(input),
    }),

  deleteConnection: (id: string) =>
    request<void>(`/connections/${id}`, { method: "DELETE" }),

  testConnection: (input: TestConnectionInput) =>
    request<TestConnectionResult>("/connections/test", {
      method: "POST",
      body: jsonBody(input),
    }),

  listGrants: (connectionId: string) =>
    request<GrantsResponse>(`/connections/${connectionId}/grants`),

  addGrant: (connectionId: string, userId: string) =>
    request<{ granted: boolean }>(`/connections/${connectionId}/grants`, {
      method: "POST",
      body: jsonBody({ userId }),
    }),

  removeGrant: (connectionId: string, userId: string) =>
    request<void>(`/connections/${connectionId}/grants/${userId}`, {
      method: "DELETE",
    }),

  getSchema: (connectionId: string, path?: string) =>
    request<SchemaResponse>(`/connections/${connectionId}/schema`, {
      query: { path },
    }),

  getCatalog: (connectionId: string, schemas?: string[]) =>
    request<CatalogResponse>(`/connections/${connectionId}/catalog`, {
      query: { schemas: schemas?.join(",") },
    }),

  getStructure: (connectionId: string, path: string) =>
    request<StructureDetailResponse>(`/connections/${connectionId}/structure`, {
      query: { path },
    }),

  updateRow: (connectionId: string, input: UpdateRowInput) =>
    request<UpdateRowResponse>(`/connections/${connectionId}/rows`, {
      method: "PATCH",
      body: jsonBody(input),
    }),

  insertRow: (connectionId: string, input: InsertRowInput) =>
    request<InsertRowResponse>(`/connections/${connectionId}/rows`, {
      method: "POST",
      body: jsonBody(input),
    }),

  deleteRows: (connectionId: string, input: DeleteRowsInput) =>
    request<DeleteRowsResponse>(`/connections/${connectionId}/rows`, {
      method: "DELETE",
      body: jsonBody(input),
    }),

  execute: (connectionId: string, input: ExecuteInput, signal?: AbortSignal) =>
    request<ExecuteResponse>(`/connections/${connectionId}/execute`, {
      method: "POST",
      body: jsonBody(input),
      signal,
    }),

  listRedisKeys: (
    connectionId: string,
    params: { pattern: string; cursor?: string; count?: number },
  ) =>
    request<RedisKeysResponse>(`/connections/${connectionId}/redis/keys`, {
      query: params,
    }),

  getRedisKey: (connectionId: string, key: string) =>
    request<RedisKeyDetail>(`/connections/${connectionId}/redis/key`, {
      query: { key },
    }),

  listHistory: (params: { q?: string; limit?: number; offset?: number }) =>
    request<HistoryPage>("/history", { query: params }),

  clearHistory: () =>
    request<{ deleted: number }>("/history", { method: "DELETE" }),

  listAudit: (params: { q?: string; limit?: number; offset?: number }) =>
    request<AuditPage>("/audit", { query: params }),
};

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "Something went wrong.";
}

export type { Role, SourceType };
